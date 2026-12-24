#!/usr/bin/env node
/**
 * Reproducible browser-layer tests for Research Desk.
 *
 * Bundles small test entries (real React 18 + real components + real PDF.js)
 * with esbuild into an isolated OS temp directory, serves them from a local
 * HTTP server, and drives them with headless Playwright Chromium. RPC replies
 * and their latency are mocked in-page; no Host, vault, model or real user
 * PDF is involved.
 *
 * Usage: npm run test:browser -w @local/research-desk
 * Env:   RD_BROWSER_CHANNEL=chrome|msedge|chromium  force a browser channel
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { buildMiniPdf, MINI_PDF_META } from '../helpers/mini-pdf.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const requireFromHere = createRequire(import.meta.url)
const pdfjsRoot = path.dirname(requireFromHere.resolve('pdfjs-dist/package.json'))
const pdfjsWorkerSource = readFileSync(path.join(pdfjsRoot, 'build/pdf.worker.min.mjs'), 'utf8')
const pdfjsWasm = {}
for (const name of ['openjpeg.wasm', 'jbig2.wasm', 'qcms_bg.wasm']) {
  const file = path.join(pdfjsRoot, 'wasm', name)
  if (existsSync(file)) pdfjsWasm[name] = readFileSync(file).toString('base64')
}

/**
 * Provide the same generated pdf.js assets the production build inlines,
 * without relying on src/client/generated (gitignored) or the local-only
 * sample paper. The sample base64 is deliberately empty.
 */
const generatedAssetsPlugin = {
  name: 'rd-browser-generated-assets',
  setup(builder) {
    builder.onResolve(
      { filter: /^\.\.\/generated\/(worker-source|pdf-wasm|sample-pdf)\.js$/ },
      (args) => ({
        path: args.path,
        namespace: 'rd-generated',
      }),
    )
    builder.onLoad({ filter: /.*/, namespace: 'rd-generated' }, (args) => {
      const file = args.path.split('/').pop()
      if (file === 'worker-source.js') {
        return {
          contents: `export const PDF_WORKER_SOURCE = ${JSON.stringify(pdfjsWorkerSource)}\n`,
          loader: 'js',
        }
      }
      if (file === 'pdf-wasm.js') {
        return {
          contents: `export const PDF_WASM_ASSETS = ${JSON.stringify(pdfjsWasm)}\n`,
          loader: 'js',
        }
      }
      if (file === 'sample-pdf.js') {
        return {
          contents:
            "export const SAMPLE_PDF_BASE64 = ''\nexport const SAMPLE_PDF_NAME = 'none.pdf'\n",
          loader: 'js',
        }
      }
      throw new Error(`unexpected generated import: ${args.path}`)
    })
  },
}

const runDir = mkdtempSync(path.join(tmpdir(), 'research-desk-browser-'))
const distDir = path.join(runDir, 'dist')
const fixtureDir = path.join(runDir, 'fixtures')
mkdirSync(distDir, { recursive: true })
mkdirSync(fixtureDir, { recursive: true })

const fixtureBytes = buildMiniPdf()
const fixtureSha256 = createHash('sha256').update(fixtureBytes).digest('hex')
const fixtureMeta = {
  title: MINI_PDF_META.title,
  authors: MINI_PDF_META.authors,
  pages: MINI_PDF_META.pages,
  pageCount: MINI_PDF_META.pageCount,
}
writeFileSync(path.join(fixtureDir, 'reading-fixture.pdf'), fixtureBytes)

const TITLE = MINI_PDF_META.title

let browser
let server
let origin = ''
const tests = []
let passed = 0
let failed = 0

function test(name, fn) {
  tests.push({ name, fn })
}

function htmlDocument(suite) {
  return [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>Research Desk browser fixture</title>',
    '<style>',
    'html,body{margin:0;padding:0;background:#eef0f3;color:#1f2937;font-family:"Segoe UI","Microsoft YaHei UI",system-ui,sans-serif}',
    '*,*::before,*::after{box-sizing:border-box}',
    '</style>',
    '</head>',
    '<body>',
    '<div id="root"></div>',
    `<script>window.__RD_FIXTURE_META__ = ${JSON.stringify(fixtureMeta)}</script>`,
    `<script src="/dist/${suite}.js"></script>`,
    '</body>',
    '</html>',
  ].join('\n')
}

function startServer() {
  server = createServer((request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      const headers = { 'cache-control': 'no-store' }
      if (url.pathname === '/favicon.ico') {
        response.writeHead(204, headers)
        response.end()
        return
      }
      if (
        url.pathname === '/workbench.html' ||
        url.pathname === '/bilingual.html' ||
        url.pathname === '/library.html'
      ) {
        const suite =
          url.pathname === '/workbench.html'
            ? 'workbench'
            : url.pathname === '/bilingual.html'
              ? 'bilingual'
              : 'library'
        response.writeHead(200, { ...headers, 'content-type': 'text/html; charset=utf-8' })
        response.end(htmlDocument(suite))
        return
      }
      if (url.pathname === '/fixtures/reading-fixture.pdf') {
        response.writeHead(200, { ...headers, 'content-type': 'application/pdf' })
        response.end(fixtureBytes)
        return
      }
      if (url.pathname.startsWith('/dist/')) {
        const name = path.basename(url.pathname)
        if (name !== 'workbench.js' && name !== 'bilingual.js' && name !== 'library.js') {
          response.writeHead(404, headers)
          response.end('not found')
          return
        }
        response.writeHead(200, { ...headers, 'content-type': 'text/javascript; charset=utf-8' })
        response.end(readFileSync(path.join(distDir, name)))
        return
      }
      response.writeHead(404, headers)
      response.end('not found')
    } catch (error) {
      response.writeHead(500, { ...headers, 'content-type': 'text/plain; charset=utf-8' })
      response.end(error instanceof Error ? error.message : String(error))
    }
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (address === null || typeof address === 'string') {
        reject(new Error('unexpected server address'))
        return
      }
      origin = `http://127.0.0.1:${address.port}`
      resolve()
    })
  })
}

async function buildSuites() {
  for (const suite of [
    { name: 'workbench', entry: 'entry-workbench.tsx' },
    { name: 'bilingual', entry: 'entry-bilingual.tsx' },
    { name: 'library', entry: 'entry-library.tsx' },
  ]) {
    const result = await build({
      entryPoints: [path.join(here, suite.entry)],
      write: false,
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: 'es2022',
      jsx: 'transform',
      jsxFactory: 'React.createElement',
      jsxFragment: 'React.Fragment',
      define: { 'process.env.NODE_ENV': '"production"' },
      logLevel: 'warning',
      sourcemap: false,
      plugins: [generatedAssetsPlugin],
    })
    const output = result.outputFiles[0]
    if (output === undefined) throw new Error(`esbuild produced no output for ${suite.name}`)
    writeFileSync(path.join(distDir, `${suite.name}.js`), output.text)
  }
}

async function launchBrowser() {
  const requested = process.env.RD_BROWSER_CHANNEL?.trim().toLowerCase()
  const candidates = [
    { label: 'bundled-chromium', options: {} },
    { label: 'chrome', options: { channel: 'chrome' } },
    { label: 'msedge', options: { channel: 'msedge' } },
  ]
  const filtered =
    requested === undefined || requested === '' || requested === 'chromium'
      ? candidates
      : candidates.filter((candidate) => candidate.label === requested)
  if (filtered.length === 0) {
    throw new Error(`unknown RD_BROWSER_CHANNEL=${requested} (use chromium, chrome or msedge)`)
  }
  const failures = []
  for (const candidate of filtered) {
    try {
      const launched = await chromium.launch({
        headless: true,
        args: ['--disable-gpu', '--no-first-run', '--no-default-browser-check'],
        ...candidate.options,
      })
      return { browser: launched, label: candidate.label }
    } catch (error) {
      failures.push(`${candidate.label}: ${String(error.message).split('\n')[0]}`)
    }
  }
  throw new Error(
    `unable to launch Playwright browser. Run "npx playwright install chromium" or set RD_BROWSER_CHANNEL=chrome. ${failures.join(' | ')}`,
  )
}

async function poll(page, fn, arg, options = {}) {
  const { timeout = 20000, message = 'browser condition', interval = 50 } = options
  const started = Date.now()
  let lastError
  for (;;) {
    try {
      const value = await page.evaluate(fn, arg)
      if (value) return value
    } catch (error) {
      lastError = error
    }
    if (Date.now() - started > timeout) {
      const suffix = lastError instanceof Error ? ` (last error: ${lastError.message})` : ''
      throw new Error(`Timed out after ${timeout} ms waiting for ${message}${suffix}`)
    }
    await new Promise((resolve) => setTimeout(resolve, interval))
  }
}

async function withPage(slug, fn) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    deviceScaleFactor: 1,
  })
  const page = await context.newPage()
  const diagnostics = { consoleErrors: [], pageErrors: [], externalRequests: [] }
  page.on('pageerror', (error) => diagnostics.pageErrors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') diagnostics.consoleErrors.push(message.text())
  })
  page.on('request', (request) => {
    const url = request.url()
    if (!url.startsWith(origin) && !url.startsWith('blob:') && !url.startsWith('data:')) {
      diagnostics.externalRequests.push(url)
    }
  })
  try {
    const value = await fn(page, diagnostics)
    if (diagnostics.pageErrors.length > 0) {
      throw new Error(`pageerror: ${diagnostics.pageErrors.join(' | ')}`)
    }
    if (diagnostics.consoleErrors.length > 0) {
      throw new Error(`console.error: ${diagnostics.consoleErrors.join(' | ')}`)
    }
    if (diagnostics.externalRequests.length > 0) {
      throw new Error(`external requests attempted: ${diagnostics.externalRequests.join(' | ')}`)
    }
    return value
  } catch (error) {
    try {
      await page.screenshot({ path: path.join(runDir, `${slug}.png`), fullPage: true })
    } catch {
      // best-effort artifact
    }
    try {
      writeFileSync(
        path.join(runDir, `${slug}.txt`),
        await page.locator('body').innerText({ timeout: 2000 }),
        'utf8',
      )
    } catch {
      // best-effort artifact
    }
    const extra = []
    if (diagnostics.pageErrors.length > 0) {
      extra.push(`pageerror: ${diagnostics.pageErrors.join(' | ')}`)
    }
    if (diagnostics.consoleErrors.length > 0) {
      extra.push(`console.error: ${diagnostics.consoleErrors.join(' | ')}`)
    }
    if (diagnostics.externalRequests.length > 0) {
      extra.push(`external requests: ${diagnostics.externalRequests.join(' | ')}`)
    }
    if (extra.length > 0) {
      if (error instanceof Error)
        error.message += `\n  browser diagnostics:\n   - ${extra.join('\n   - ')}`
    }
    throw error
  } finally {
    await context.close()
  }
}

// ---------------------------------------------------------------------------
// Test 1: real Workbench — initial library browsing with delayed RPC replies.
// ---------------------------------------------------------------------------
test('workbench: delayed library.query keeps the shell empty then renders the seeded paper', async () => {
  await withPage('workbench-library', async (page) => {
    await page.goto(`${origin}/workbench.html?delay=library.query:900`, {
      waitUntil: 'domcontentloaded',
    })
    const early = await poll(
      page,
      () => {
        const api = window.__RD_TEST__
        if (!api) return null
        const snapshot = api.snapshot()
        const entry = snapshot.logs.find((log) => log.method === 'library.query')
        if (!snapshot.ready || !entry || entry.finishedAt !== undefined) return null
        return { text: document.body.innerText, snapshot }
      },
      undefined,
      { message: 'library.query RPC in flight', timeout: 5000 },
    )
    assert.match(early.text, /科研工作台/, 'Workbench shell renders before the library reply')
    assert.ok(
      !early.text.includes(TITLE),
      'paper must not appear while the delayed library.query reply is pending',
    )
    assert.ok(
      early.snapshot.logs.some(
        (log) => log.method === 'library.query' && log.finishedAt === undefined,
      ),
      'library.query was requested and is still pending',
    )
    assert.equal(
      early.snapshot.logs.filter((log) => log.method === 'library.page').length,
      0,
      'startup no longer duplicates the old library.page scan',
    )

    const rendered = await poll(
      page,
      (title) => {
        const snapshot = window.__RD_TEST__?.snapshot()
        const entry = snapshot?.logs.find((log) => log.method === 'library.query')
        const detail = snapshot?.logs.find((log) => log.method === 'library.detail')
        if (!snapshot || !entry || entry.finishedAt === undefined) return null
        if (!detail || detail.finishedAt === undefined) return null
        if (!document.body.innerText.includes(title)) return null
        return { snapshot }
      },
      TITLE,
      { message: 'seeded paper rendered after delayed library.query', timeout: 10000 },
    )
    const queryCalls = rendered.snapshot.logs.filter((log) => log.method === 'library.query')
    assert.equal(queryCalls.length, 1, 'startup issues exactly one primary library query')
    const firstQuery = queryCalls[0]
    assert.equal(firstQuery.ok, true)
    assert.ok(
      firstQuery.finishedAt - firstQuery.startedAt >= 850,
      `library.query delay honored (${Math.round(firstQuery.finishedAt - firstQuery.startedAt)} ms)`,
    )
    assert.deepEqual(
      firstQuery.payload,
      { sort: 'added', order: 'desc', limit: 50 },
      'initial WorkspaceQuery payload',
    )
    const detailCall = rendered.snapshot.logs.find((log) => log.method === 'library.detail')
    assert.equal(detailCall.ok, true)
    assert.deepEqual(detailCall.payload, { id: 'fixture-paper' })
    assert.equal(
      rendered.snapshot.logs.filter((log) => log.method === 'library.page').length,
      0,
      'legacy list query is not sent after the new query resolves',
    )
    assert.equal(
      rendered.snapshot.logs.filter((log) => log.method === 'vault.get').length,
      0,
      'startup does not rescan notes through vault.get',
    )
    assert.ok(
      rendered.snapshot.logs.some((log) => log.method === 'ping' && log.finishedAt !== undefined),
      'ping completed',
    )
    assert.deepEqual(rendered.snapshot.errors, [], 'no in-page runtime errors')

    const bodyText = await page.locator('body').innerText()
    assert.ok(bodyText.includes(TITLE), 'library list/detail shows the fixture title')
    assert.ok(bodyText.includes('Ada Lovelace'), 'library detail shows fixture authors')
    assert.match(bodyText, /论文库/, 'library pane label is visible')
    const buttons = await page.locator('button').allTextContents()
    assert.ok(
      buttons.some((text) => text.includes('继续阅读')),
      `reader action button present (buttons: ${buttons.map((text) => text.trim()).join(' | ')})`,
    )
  })
})

// ---------------------------------------------------------------------------
// Test 2: real Workbench — open paper, real PDF.js paints page 1 + text layer.
// ---------------------------------------------------------------------------
test('workbench: opening the fixture uses real PDF.js for the painted canvas and selectable text', async () => {
  await withPage('workbench-reader', async (page) => {
    await page.goto(`${origin}/workbench.html?delay=paper.open:120,paper.pdfChunk:160`, {
      waitUntil: 'domcontentloaded',
    })
    await poll(
      page,
      (title) => {
        const snapshot = window.__RD_TEST__?.snapshot()
        return snapshot?.ready === true && document.body.innerText.includes(title)
      },
      TITLE,
      { message: 'library loaded', timeout: 15000 },
    )
    const openButton = page.locator('button[title="打开阅读器继续阅读"]').first()
    await openButton.waitFor({ state: 'visible', timeout: 10000 })
    await openButton.click()

    await poll(
      page,
      () => Boolean(document.querySelector('[data-rd-page="1"] canvas[data-painted="1"]')),
      undefined,
      { message: 'page 1 canvas painted', timeout: 30000 },
    )
    const result = await poll(
      page,
      () => {
        const pageOne = document.querySelector('[data-rd-page="1"]')
        const canvas = pageOne?.querySelector('canvas[data-painted="1"]')
        const textLayer = pageOne?.querySelector('.textLayer')
        const text = (textLayer?.textContent ?? '').replace(/\s+/g, ' ').trim()
        if (!pageOne || !(canvas instanceof HTMLCanvasElement) || !textLayer) return null
        if (!text.includes('A Reproducible Reading Fixture')) return null
        if (!text.includes('Reading reproducible papers helps us check')) return null
        let darkPixels = 0
        let sampled = 0
        const context = canvas.getContext('2d')
        if (!context || canvas.width < 100 || canvas.height < 100) return null
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
        for (let index = 0; index < pixels.length; index += 16) {
          sampled += 1
          const r = pixels[index]
          const g = pixels[index + 1]
          const b = pixels[index + 2]
          const a = pixels[index + 3]
          if (a > 0 && (r + g + b) / 3 < 220) darkPixels += 1
        }
        return {
          pageCount: document.querySelectorAll('[data-rd-page]').length,
          text,
          canvas: { width: canvas.width, height: canvas.height },
          darkPixels,
          sampled,
          body: document.body.innerText,
          snapshot: window.__RD_TEST__.snapshot(),
        }
      },
      undefined,
      { message: 'real PDF.js first page canvas + text layer ready', timeout: 30000 },
    )

    assert.equal(result.pageCount, 2, 'both fixture page slots are rendered')
    assert.ok(
      result.canvas.width > 100 && result.canvas.height > 100,
      `canvas has painted dimensions (${result.canvas.width}x${result.canvas.height})`,
    )
    assert.ok(
      result.darkPixels > 100,
      `canvas contains drawn ink (${result.darkPixels}/${result.sampled} sampled pixels are dark)`,
    )
    assert.ok(result.text.includes(TITLE), 'first-page text layer exposes the title')
    assert.ok(
      result.text.includes('Reading reproducible papers helps us check'),
      'first-page text layer exposes the first body line',
    )
    assert.ok(result.text.includes('2 Method'), 'first-page text layer exposes the second column')

    const { logs, errors, pdfStats } = result.snapshot
    const openLog = logs.find((log) => log.method === 'paper.open')
    assert.ok(openLog, 'paper.open requested')
    assert.deepEqual(openLog.payload, { id: 'fixture-paper' })
    assert.equal(openLog.ok, true)
    const lastPageLog = logs.find((log) => log.method === 'paper.lastPage.get')
    assert.ok(lastPageLog, 'paper.lastPage.get requested before byte transfer')
    const chunkLogs = logs.filter((log) => log.method === 'paper.pdfChunk')
    assert.equal(chunkLogs.length, 1, 'the tiny fixture is transferred in one chunk')
    assert.deepEqual(chunkLogs[0].payload, {
      id: 'fixture-paper',
      offset: 0,
      length: 1024 * 1024,
    })
    assert.equal(chunkLogs[0].ok, true)
    assert.ok(
      openLog.seq < lastPageLog.seq && lastPageLog.seq < chunkLogs[0].seq,
      'open -> last-page lookup -> PDF chunk request order',
    )
    assert.ok(
      chunkLogs[0].durationMs >= 140,
      `paper.pdfChunk delay honored (${Math.round(chunkLogs[0].durationMs)} ms)`,
    )
    assert.ok(pdfStats.documentLoads >= 1, 'real PDF.js loaded the document')
    assert.ok(pdfStats.pageRenders >= 1, 'real PDF.js rendered at least one page')
    assert.deepEqual(errors, [], 'no in-page runtime errors')
    assert.match(result.body, /共 2 页/, 'reader chrome reports the fixture page count')
  })
})

// ---------------------------------------------------------------------------
// Test 3: real BilingualMirrorPage — two-column extraction + progressive RPC.
// ---------------------------------------------------------------------------
test('bilingual: opt-in diagnostics correlate client stages and stay silent when off', async () => {
  await withPage('bilingual-diagnostics', async (page) => {
    await page.goto(`${origin}/bilingual.html?diag=1`, { waitUntil: 'domcontentloaded' })
    const captured = await poll(
      page,
      () => {
        const api = window.__RD_TEST__
        if (!api) return null
        const snapshot = api.snapshot()
        const attempts = snapshot.rpcLogs.filter((log) => log.endpoint === 'translate.inline')
        const ended = snapshot.diagEvents.some((event) => event.stage === 'page-end')
        if (attempts.length === 0 || !ended) return null
        return {
          diagEvents: snapshot.diagEvents,
          attempts: attempts.map((log) => log.payload),
        }
      },
      undefined,
      { message: 'diagnostics page-end after translation', timeout: 15000 },
    )
    const requestId = captured.attempts[0]?.requestId
    assert.match(
      String(requestId),
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      'client generates a random UUID request id',
    )
    assert.ok(
      captured.attempts.every((payload) => payload.requestId === requestId),
      'all batches of one page attempt share the request id',
    )
    const stages = captured.diagEvents
      .filter((event) => event.requestId === requestId)
      .map((event) => event.stage)
    for (const stage of [
      'request-start',
      'layout-ready',
      'queue-start',
      'first-paint',
      'page-end',
    ]) {
      assert.ok(stages.includes(stage), `missing client stage ${stage}: ${stages.join(',')}`)
    }
    assert.ok(stages.indexOf('request-start') < stages.indexOf('layout-ready'))
    assert.ok(stages.indexOf('layout-ready') < stages.indexOf('queue-start'))
    assert.ok(stages.indexOf('queue-start') < stages.indexOf('first-paint'))
    assert.ok(stages.indexOf('first-paint') < stages.indexOf('page-end'))
    const end = captured.diagEvents.find((event) => event.stage === 'page-end')
    assert.equal(end.status, 'complete')
    assert.ok(end.translatedBlocks > 0 && end.blocks >= end.translatedBlocks)
    const allowed = new Set([
      'event',
      'requestId',
      'stage',
      'elapsedMs',
      'blocks',
      'chars',
      'batch',
      'page',
      'status',
      'cacheHit',
      'translatedBlocks',
      'failedBlocks',
      'missingBlocks',
      'durationMs',
    ])
    for (const event of captured.diagEvents) {
      for (const key of Object.keys(event)) {
        assert.ok(allowed.has(key), `unexpected diagnostic key ${key}`)
      }
      assert.equal(event.event, 'page-attempt')
    }
    const serialized = JSON.stringify(captured.diagEvents)
    assert.ok(!serialized.includes('fixture-paper'))
    assert.ok(!serialized.includes(TITLE))
    assert.ok(!serialized.includes('测试占位译文'))

    await page.goto(`${origin}/bilingual.html`, { waitUntil: 'domcontentloaded' })
    const off = await poll(
      page,
      () => {
        const api = window.__RD_TEST__
        if (!api) return null
        const snapshot = api.snapshot()
        const attempts = snapshot.rpcLogs.filter((log) => log.endpoint === 'translate.inline')
        const done = document.querySelector('[data-rd-mirror-phase="ready"]') !== null
        if (attempts.length === 0 || !done) return null
        return { diagEvents: snapshot.diagEvents, attempts: attempts.map((log) => log.payload) }
      },
      undefined,
      { message: 'translation done with diagnostics off', timeout: 15000 },
    )
    assert.equal(off.diagEvents.length, 0)
    assert.ok(
      off.attempts.every((payload) => !('requestId' in payload)),
      'disabled client adds no diagnostic fields to translation RPCs',
    )
  })
})

test('bilingual: real extraction keeps lanes/formula and renders delayed batches progressively', async () => {
  await withPage('bilingual-progressive', async (page) => {
    await page.goto(`${origin}/bilingual.html?delay=translate.inline:700`, {
      waitUntil: 'domcontentloaded',
    })
    const during = await poll(
      page,
      () => {
        const api = window.__RD_TEST__
        const article = document.querySelector('[data-rd-mirror-page="1"]')
        if (!api || !article) return null
        const snapshot = api.snapshot()
        const calls = snapshot.rpcLogs.filter((log) => log.endpoint === 'translate.inline')
        const pending = document.querySelectorAll('[data-rd-pending="1"]').length
        const formulaCropped =
          document.querySelector('canvas[data-rd-art="formula"][data-cropped="1"]') !== null
        if (calls.length < 1 || calls[0].finishedAt !== undefined || pending === 0) return null
        if (!formulaCropped) return null
        const flow = document.querySelector('[data-rd-flow]')
        return {
          phase: article.getAttribute('data-rd-mirror-phase'),
          zhCount: document.querySelectorAll('[data-rd-zh="1"]').length,
          pendingCount: pending,
          formulaArt: document.querySelector('[data-rd-kind="formula"]') !== null,
          formulaCropped,
          flow: flow?.getAttribute('data-rd-flow'),
          columns: article.getAttribute('data-rd-columns'),
          sourceColumns: flow?.getAttribute('data-rd-source-columns'),
          modelVersion: snapshot.modelVersion,
          graphicBoxes: snapshot.graphicBoxes,
        }
      },
      undefined,
      {
        message:
          'first translate.inline call in flight with pending skeletons and cropped formula art',
        timeout: 15000,
      },
    )
    assert.equal(during.phase, 'translating', 'page is translating while RPC is delayed')
    assert.equal(during.zhCount, 0, 'no translated text before the first reply')
    assert.ok(during.pendingCount >= 1, 'pending skeleton blocks are rendered')
    assert.ok(during.formulaArt, 'display formula stays as an original-art block, not prose')
    assert.ok(during.formulaCropped, 'formula art is cropped from the painted real PDF canvas')
    assert.ok(during.graphicBoxes >= 1, 'real PDF.js drawing bounds were recorded and passed')
    assert.equal(during.flow, 'lanes', 'two-column extraction preserves explicit lanes')
    assert.equal(during.columns, '2', 'mirror page renders two columns at 740 px')
    assert.equal(during.sourceColumns, '2', 'extracted model has two source columns')
    assert.ok(during.modelVersion.length > 0, 'extraction version exposed')

    const partial = await poll(
      page,
      () => {
        const api = window.__RD_TEST__
        if (!api) return null
        const snapshot = api.snapshot()
        const calls = snapshot.rpcLogs.filter((log) => log.endpoint === 'translate.inline')
        if (calls.length < 2 || calls[0].finishedAt === undefined) return null
        if (calls[1].finishedAt !== undefined) return null
        const article = document.querySelector('[data-rd-mirror-page="1"]')
        if (!article) return null
        return {
          phase: article.getAttribute('data-rd-mirror-phase'),
          zhTexts: [...document.querySelectorAll('[data-rd-zh="1"]')].map(
            (el) => el.textContent ?? '',
          ),
          firstBatchUnits: calls[0].payload.units,
        }
      },
      undefined,
      { message: 'first batch rendered while second translate.inline is pending', timeout: 15000 },
    )
    assert.equal(
      partial.phase,
      'translating',
      'still translating while the second batch is pending',
    )
    assert.equal(
      partial.zhTexts.length,
      6,
      'first batch (max 6 units) renders before the second reply',
    )
    const partialExpected = partial.firstBatchUnits
      .map((unit) => `〔测试占位译文〕${unit.text}`)
      .sort()
    assert.deepEqual([...partial.zhTexts].sort(), partialExpected)

    const final = await poll(
      page,
      () => {
        const api = window.__RD_TEST__
        const article = document.querySelector('[data-rd-mirror-page="1"]')
        if (!api || !article) return null
        const snapshot = api.snapshot()
        if (article.getAttribute('data-rd-mirror-phase') !== 'ready') return null
        if (snapshot.statuses.length === 0) return null
        const lastStatus = snapshot.statuses[snapshot.statuses.length - 1]
        if (lastStatus.pending !== 0 || lastStatus.phase !== 'ready') return null
        if (!(snapshot.heights[1] > 0)) return null
        if (document.querySelectorAll('[data-rd-zh="1"]').length === 0) return null
        return {
          modelVersion: snapshot.modelVersion,
          zh: [...document.querySelectorAll('[data-rd-zh="1"]')].map((el) => ({
            kind: el.getAttribute('data-rd-kind'),
            text: el.textContent ?? '',
          })),
          blocks: [...article.querySelectorAll('[data-rd-flow-item]')].map((el) => ({
            id: el.getAttribute('data-rd-flow-item'),
            text: el.textContent ?? '',
          })),
          lanes: [...article.querySelectorAll('[data-rd-lane]')].map((el) => ({
            lane: el.getAttribute('data-rd-lane'),
            ids: [...el.querySelectorAll('[data-rd-flow-item]')].map((item) =>
              item.getAttribute('data-rd-flow-item'),
            ),
            formulaIds: [...el.querySelectorAll('[data-rd-kind="formula"]')].map((item) =>
              item.getAttribute('data-rd-block'),
            ),
            art: [...el.querySelectorAll('canvas[data-rd-art]')].map((canvas) => ({
              kind: canvas.getAttribute('data-rd-art'),
              forBlock: canvas.getAttribute('data-rd-art-for'),
              cropped: canvas.getAttribute('data-cropped') === '1',
              width: canvas.width,
              height: canvas.height,
            })),
          })),
          statuses: snapshot.statuses,
          rpcLogs: snapshot.rpcLogs,
          errors: snapshot.errors,
          pdfStats: snapshot.pdfStats,
          heights: snapshot.heights,
          art: [...article.querySelectorAll('canvas[data-rd-art]')].map((canvas) => ({
            kind: canvas.getAttribute('data-rd-art'),
            forBlock: canvas.getAttribute('data-rd-art-for'),
            cropped: canvas.getAttribute('data-cropped') === '1',
            width: canvas.width,
            height: canvas.height,
          })),
        }
      },
      undefined,
      { message: 'all bilingual batches translated and page ready', timeout: 15000 },
    )

    const calls = final.rpcLogs.filter((log) => log.endpoint === 'translate.inline')
    assert.equal(calls.length, 2, 'ten source units are split into two RPC batches')
    assert.deepEqual(
      calls.map((call) => call.payload.units.length),
      [6, 4],
      'batch sizes follow the component maxUnits=6 rule',
    )
    for (const call of calls) {
      assert.equal(call.ok, true)
      assert.ok(
        call.durationMs >= 650,
        `translate.inline delay honored (${Math.round(call.durationMs)} ms)`,
      )
      assert.equal(call.payload.id, 'fixture-paper')
      assert.equal(call.payload.page, 1)
      assert.equal(call.payload.extractionVersion, final.modelVersion)
      assert.equal(call.payload.includeReferences, false)
      assert.equal(call.payload.force, false)
    }
    const requestedUnits = calls.flatMap((call) => call.payload.units)
    assert.equal(requestedUnits.length, 10)
    assert.equal(new Set(requestedUnits.map((unit) => unit.id)).size, 10, 'unit ids are unique')
    assert.equal(
      calls[0].payload.units[0].kind,
      'body',
      'first request starts with readable body prose, not title/meta',
    )
    assert.ok(
      !requestedUnits.some((unit) => unit.text.includes('E = m c^2')),
      'formula-like display line is excluded from translation requests',
    )
    assert.deepEqual(
      [...new Set(requestedUnits.map((unit) => unit.kind))].sort(),
      ['body', 'caption', 'heading', 'title'],
      'translated unit kinds cover prose, caption, headings and title',
    )

    assert.equal(final.zh.length, 10, 'everything except meta and formula is translated')
    const expectedKinds = {
      title: 'title',
      heading: 'heading',
      body: 'paragraph',
      caption: 'caption',
    }
    const requestedTexts = new Map(requestedUnits.map((unit) => [unit.text, unit.kind]))
    for (const block of final.zh) {
      const text = block.text.replace(/^〔测试占位译文〕/, '')
      assert.ok(requestedTexts.has(text), `translated block came from a requested unit: ${text}`)
      assert.equal(block.kind, expectedKinds[requestedTexts.get(text)])
    }
    const lastStatus = final.statuses[final.statuses.length - 1]
    assert.equal(lastStatus.phase, 'ready')
    assert.equal(lastStatus.total, 10)
    assert.equal(lastStatus.translated, 10)
    assert.equal(lastStatus.pending, 0)
    assert.equal(lastStatus.failed, 0)
    assert.ok(final.statuses.some((status) => status.phase === 'translating'))

    assert.equal(final.lanes.length, 2, 'one grid zone with left and right lanes')
    const leftLane = final.lanes.find((lane) => lane.lane === 'left')
    const rightLane = final.lanes.find((lane) => lane.lane === 'right')
    assert.ok(leftLane && rightLane, 'both lanes contain rendered flow items')
    assert.deepEqual(leftLane.formulaIds, ['p1-formula-1'], 'formula stays in the left lane')
    assert.deepEqual(rightLane.formulaIds, [], 'right lane has no formula block')
    assert.ok(
      final.art.some(
        (art) => art.kind === 'formula' && art.forBlock === 'p1-formula-1' && art.cropped,
      ),
      `cropped formula canvas exists (art=${JSON.stringify(final.art)})`,
    )
    assert.ok(
      leftLane.art.some(
        (art) =>
          art.kind === 'formula' &&
          art.forBlock === 'p1-formula-1' &&
          art.cropped &&
          art.width > 0 &&
          art.height > 0,
      ),
      'formula renders cropped real page pixels rather than machine translation',
    )
    assert.ok(
      rightLane.ids.some((id) =>
        final.blocks.find((block) => block.id === id)?.text.includes('Figure 1:'),
      ),
      'caption stays in the right lane',
    )
    assert.deepEqual(final.errors, [])
    assert.ok(final.pdfStats.documentLoads >= 1, 'real PDF.js parsed the fixture page')
  })
})

// ---------------------------------------------------------------------------
// Test 4: real BilingualMirrorPage — partial failure and retry only missing.
// ---------------------------------------------------------------------------
test('bilingual: a failed second batch keeps completed blocks and retry requests only unfinished units', async () => {
  await withPage('bilingual-retry', async (page) => {
    await page.goto(`${origin}/bilingual.html?delay=translate.inline:120&failCall=2`, {
      waitUntil: 'domcontentloaded',
    })
    const failedState = await poll(
      page,
      () => {
        const api = window.__RD_TEST__
        const banner = document.querySelector('[data-rd-retry-banner="1"]')
        if (!api || !banner) return null
        const snapshot = api.snapshot()
        const calls = snapshot.rpcLogs.filter((log) => log.endpoint === 'translate.inline')
        if (calls.length !== 2 || calls[1].finishedAt === undefined) return null
        return {
          calls,
          zhTexts: [...document.querySelectorAll('[data-rd-zh="1"]')].map(
            (el) => el.textContent ?? '',
          ),
          failedBlocks: [...document.querySelectorAll('[data-rd-failed="1"]')].map((el) => ({
            id: el.getAttribute('data-rd-block'),
            text: el.textContent ?? '',
          })),
          bannerText: banner.textContent ?? '',
          retryButton: banner.querySelector('[data-rd-retry-missing="1"]') !== null,
          statuses: snapshot.statuses,
          errors: snapshot.errors,
        }
      },
      undefined,
      { message: 'second batch failure shows the retry banner', timeout: 15000 },
    )
    assert.equal(failedState.calls[0].ok, true)
    assert.equal(failedState.calls[1].ok, false)
    assert.equal(failedState.calls[1].error, '模拟翻译服务暂不可用')
    assert.equal(
      failedState.zhTexts.length,
      6,
      'first batch stays translated after second batch fails',
    )
    assert.equal(
      failedState.failedBlocks.length,
      4,
      'all four failed units fall back to original text',
    )
    assert.ok(failedState.retryButton, 'retry button is shown')
    assert.match(failedState.bannerText, /4 段译文尚未完成/)
    assert.match(failedState.bannerText, /模拟翻译服务暂不可用/)
    assert.match(failedState.bannerText, /补译剩余 4 段/)
    const failedIds = failedState.calls[1].payload.units.map((unit) => unit.id)
    assert.deepEqual(
      failedState.failedBlocks.map((block) => block.id).sort(),
      [...failedIds].sort(),
      'failed blocks correspond to the failed RPC batch',
    )
    assert.ok(
      failedState.failedBlocks.some((block) => {
        const failedUnit = failedState.calls[1].payload.units.find((unit) => unit.id === block.id)
        return failedUnit !== undefined && block.text.includes(failedUnit.text)
      }),
      'failed units fall back to their original English source',
    )
    const lastFailedStatus = failedState.statuses[failedState.statuses.length - 1]
    assert.equal(lastFailedStatus.translated, 6)
    assert.equal(lastFailedStatus.failed, 4)

    await page.locator('[data-rd-retry-missing="1"]').click()
    const recovered = await poll(
      page,
      () => {
        const api = window.__RD_TEST__
        if (!api) return null
        const snapshot = api.snapshot()
        const calls = snapshot.rpcLogs.filter((log) => log.endpoint === 'translate.inline')
        if (calls.length < 3 || calls[2].finishedAt === undefined) return null
        const article = document.querySelector('[data-rd-mirror-page="1"]')
        if (article?.getAttribute('data-rd-mirror-phase') !== 'ready') return null
        if (document.querySelector('[data-rd-retry-banner="1"]') !== null) return null
        const zhTexts = [...document.querySelectorAll('[data-rd-zh="1"]')].map(
          (el) => el.textContent ?? '',
        )
        if (zhTexts.length !== 10) return null
        return {
          calls,
          zhTexts,
          failedCount: document.querySelectorAll('[data-rd-failed="1"]').length,
          errors: snapshot.errors,
        }
      },
      undefined,
      { message: 'retry completes only unfinished units', timeout: 15000 },
    )
    assert.equal(recovered.calls.length, 3, 'clicking retry issues exactly one additional RPC')
    assert.equal(recovered.calls[2].ok, true)
    const retryIds = recovered.calls[2].payload.units.map((unit) => unit.id)
    assert.deepEqual(retryIds, failedIds, 'retry requests only the failed batch units')
    const retriedUnits = recovered.calls[2].payload.units
    for (const unit of retriedUnits) {
      assert.ok(
        recovered.zhTexts.includes(`〔测试占位译文〕${unit.text}`),
        `retried unit rendered: ${unit.id}`,
      )
    }
    assert.equal(recovered.failedCount, 0, 'no failed blocks remain after retry')
    const requestedIds = recovered.calls.flatMap((call) =>
      call.payload.units.map((unit) => unit.id),
    )
    assert.equal(
      new Set(requestedIds).size,
      10,
      'successful first-batch units were never re-requested',
    )
    assert.deepEqual(recovered.errors, [])
  })
})

// ---------------------------------------------------------------------------
// Test 5: passive page deactivation keeps an in-flight batch; reactivation only asks for the rest.
// ---------------------------------------------------------------------------
test('bilingual: leaving during a batch keeps accepted text and returning skips it', async () => {
  await withPage('bilingual-leave-return', async (page) => {
    await page.goto(`${origin}/bilingual.html?delay=translate.inline:450`, {
      waitUntil: 'domcontentloaded',
    })
    await poll(
      page,
      () => {
        const api = window.__RD_TEST__
        if (!api) return null
        const first = api
          .snapshot()
          .rpcLogs.find(
            (log) => log.endpoint === 'translate.inline' && log.finishedAt === undefined,
          )
        return first === undefined ? null : { seq: first.seq }
      },
      undefined,
      { message: 'first translation batch is in flight', timeout: 10000 },
    )
    await page.evaluate(() => window.__RD_TEST__?.setActive(false))
    const parked = await poll(
      page,
      () => {
        const api = window.__RD_TEST__
        if (!api) return null
        const snapshot = api.snapshot()
        const calls = snapshot.rpcLogs.filter((log) => log.endpoint === 'translate.inline')
        const last = snapshot.statuses[snapshot.statuses.length - 1]
        if (calls.length !== 1 || calls[0].finishedAt === undefined) return null
        if (!last || last.translated !== 6 || last.pending !== 4 || last.state !== 'paused')
          return null
        return { translated: last.translated, pending: last.pending }
      },
      undefined,
      {
        message: 'inactive page retains six accepted blocks without starting batch two',
        timeout: 10000,
      },
    )
    assert.deepEqual(parked, { translated: 6, pending: 4 })
    await page.evaluate(() => window.__RD_TEST__?.setActive(true))
    const resumed = await poll(
      page,
      () => {
        const api = window.__RD_TEST__
        if (!api) return null
        const snapshot = api.snapshot()
        const calls = snapshot.rpcLogs.filter((log) => log.endpoint === 'translate.inline')
        const last = snapshot.statuses[snapshot.statuses.length - 1]
        if (calls.length !== 2 || calls[1].finishedAt === undefined) return null
        if (!last || last.translated !== 10 || last.pending !== 0) return null
        return calls.map((call) => call.payload.units.map((unit) => unit.id))
      },
      undefined,
      { message: 'reactivation requests only the remaining batch', timeout: 15000 },
    )
    assert.equal(resumed.length, 2)
    assert.equal(new Set([...resumed[0], ...resumed[1]]).size, 10)
    assert.equal(resumed[0].filter((id) => resumed[1].includes(id)).length, 0)
  })
})

// ---------------------------------------------------------------------------
// Test 6: T03 toolbar — real in-flight count, a working Stop control, and
// refill of only unfinished blocks in the real Workbench + mirror page.
// ---------------------------------------------------------------------------
test('workbench: inline translation toolbar shows real progress and stops safely', async () => {
  await withPage('workbench-inline-toolbar', async (page) => {
    await page.goto(
      `${origin}/workbench.html?delay=translate.attempt:650,paper.open:60,paper.pdfChunk:60`,
      { waitUntil: 'domcontentloaded' },
    )
    await poll(
      page,
      (title) => {
        const snapshot = window.__RD_TEST__?.snapshot()
        return snapshot?.ready === true && document.body.innerText.includes(title)
      },
      TITLE,
      { message: 'library loaded', timeout: 15000 },
    )
    await page.locator('button[title="打开阅读器继续阅读"]').first().click()
    await poll(
      page,
      () => Boolean(document.querySelector('[data-rd-page="1"] canvas[data-painted="1"]')),
      undefined,
      { message: 'first page painted', timeout: 30000 },
    )
    await page.getByRole('button', { name: '中英对照', exact: true }).click()
    const running = await poll(
      page,
      () => {
        const status = document.querySelector('[data-rd-inline-status="1"]')
        const stop = document.querySelector('[data-rd-inline-stop="1"]')
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!status || !stop || !snapshot) return null
        const label = status.textContent ?? ''
        if (!/正在翻译 1 段 · 已完成 0\/\d+ 段/.test(label)) return null
        if (status.getAttribute('aria-busy') !== 'true') return null
        const calls = snapshot.logs.filter((log) => log.method === 'translate.attempt')
        if (calls.length !== 1 || calls[0].finishedAt !== undefined) return null
        return {
          label,
          busy: status.getAttribute('aria-busy'),
          statusHtml: document.querySelector('[data-rd-inline-toolbar]')?.textContent ?? '',
        }
      },
      undefined,
      { message: 'toolbar reports the actual in-flight batch', timeout: 10000 },
    )
    assert.match(running.label, /正在翻译 1 段 · 已完成 0\/\d+ 段/)
    assert.equal(running.busy, 'true')

    await page.locator('[data-rd-inline-stop="1"]').click()
    const stopped = await poll(
      page,
      () => {
        const status = document.querySelector('[data-rd-inline-status="1"]')
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!status || !snapshot) return null
        const label = status.textContent ?? ''
        if (!/^已停止 · 还有 \d+ 段$/.test(label)) return null
        if (document.querySelector('[data-rd-inline-stop="1"]') !== null) return null
        if (status.getAttribute('aria-busy') !== null) return null
        if (document.querySelector('[data-rd-inline-retry="1"]') === null) return null
        return { label, snapshot, zhCount: document.querySelectorAll('[data-rd-zh="1"]').length }
      },
      undefined,
      { message: 'stop leaves a non-busy stopped status with refill action', timeout: 5000 },
    )
    assert.match(stopped.label, /已停止 · 还有 \d+ 段/)
    assert.equal(stopped.zhCount, 0)
    await poll(
      page,
      () => {
        const calls =
          window.__RD_TEST__?.snapshot().logs.filter((log) => log.method === 'translate.attempt') ??
          []
        return calls.length === 1 && calls[0].finishedAt !== undefined && calls[0].ok === true
          ? true
          : null
      },
      undefined,
      { message: 'cancelled in-flight response finishes', timeout: 5000 },
    )
    // The late response from the stopped run must not appear as accepted text.
    const afterLate = await page.evaluate(() => ({
      zh: document.querySelectorAll('[data-rd-zh="1"]').length,
      label: document.querySelector('[data-rd-inline-status="1"]')?.textContent ?? '',
      html: document.querySelector('[data-rd-inline-toolbar]')?.textContent ?? '',
    }))
    assert.equal(afterLate.zh, 0, 'late cancelled batch was not published')
    assert.match(afterLate.label, /^已停止/)

    const retryButton = page.locator('[data-rd-inline-retry="1"]')
    assert.match(
      (await retryButton.textContent()) ?? '',
      /^补译剩余 \d+ 段$/,
      'the stopped toolbar offers refill of the missing blocks',
    )
    await retryButton.click()
    const finished = await poll(
      page,
      () => {
        const status = document.querySelector('[data-rd-inline-status="1"]')
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!status || !snapshot) return null
        const label = status.textContent ?? ''
        if (!/^右页已译 (\d+)\/\1 段 · 可读中文版式$/.test(label)) return null
        if (status.getAttribute('aria-busy') !== null) return null
        if (document.querySelector('[data-rd-inline-stop="1"]') !== null) return null
        if (document.querySelector('[data-rd-inline-retry="1"]') !== null) return null
        if (document.querySelector('[data-rd-inline-redo="1"]') === null) return null
        const calls = snapshot.logs.filter((log) => log.method === 'translate.attempt')
        if (calls.some((call) => call.finishedAt === undefined)) return null
        return {
          label,
          calls,
          zhCount: document.querySelectorAll('[data-rd-zh="1"]').length,
          errors: snapshot.errors,
        }
      },
      undefined,
      { message: 'refill completes all blocks with a non-busy done state', timeout: 20000 },
    )
    assert.match(finished.label, /^右页已译 (\d+)\/\1 段/)
    assert.equal(finished.zhCount, 10)
    assert.ok(finished.calls.length >= 3, 'cancelled batch plus refill batches were requested')
    assert.ok(
      finished.calls.every((call) => call.ok === true),
      'mock translation RPCs completed',
    )
    assert.deepEqual(finished.errors, [])
  })
})

// ---------------------------------------------------------------------------
// Test 7: R02 — one sticky command bar keeps back, page/zoom, 对照, AI and
// live translation progress reachable while the document is scrolled far.
// ---------------------------------------------------------------------------
test('workbench: sticky reader bar keeps primary actions in view on a scrolled page', async () => {
  await withPage('workbench-sticky-bar', async (page) => {
    await page.goto(
      `${origin}/workbench.html?delay=translate.attempt:1200,paper.open:60,paper.pdfChunk:60`,
      {
        waitUntil: 'domcontentloaded',
      },
    )
    await poll(
      page,
      (title) => {
        const snapshot = window.__RD_TEST__?.snapshot()
        return snapshot?.ready === true && document.body.innerText.includes(title)
      },
      TITLE,
      { message: 'library loaded', timeout: 15000 },
    )
    await page.locator('button[title="打开阅读器继续阅读"]').first().click()
    await poll(
      page,
      () => Boolean(document.querySelector('[data-rd-page="1"] canvas[data-painted="1"]')),
      undefined,
      { message: 'first page painted', timeout: 30000 },
    )
    await page.evaluate(() => {
      const scroller = document.querySelector('[data-rd-scroll-root="page"]')
      if (scroller !== null) scroller.scrollTop = 900
    })
    const scrolled = await poll(
      page,
      () => {
        const bar = document.querySelector('[data-rd-reader-topbar="reader"]')
        const scroller = document.querySelector('[data-rd-scroll-root="page"]')
        if (!bar || !scroller || scroller.scrollTop < 400) return null
        const rootBox = scroller.getBoundingClientRect()
        const box = bar.getBoundingClientRect()
        if (box.top < rootBox.top - 2 || box.top > rootBox.top + 30 || box.bottom <= 30) return null
        const inView = (selector) => {
          const el = bar.querySelector(selector)
          if (!el) return false
          const rect = el.getBoundingClientRect()
          return rect.bottom > 0 && rect.top < window.innerHeight && rect.width > 0
        }
        const labels = [...bar.querySelectorAll('button')].map((button) =>
          (button.textContent ?? '').trim(),
        )
        for (const required of ['← 论文库', '中英对照', '问 AI']) {
          if (!labels.some((label) => label.includes(required))) return null
        }
        if (!inView('[data-rd-page-jump="1"]') || !inView('[data-rd-zoom="fit"]')) return null
        if (!inView('[data-rd-zoom-slider="1"]')) return null
        if (document.querySelectorAll('[data-rd-reader-topbar]').length !== 1) return null
        if (document.querySelectorAll('[data-rd-zoom="in"]').length !== 1) return null
        if (bar.querySelector('[data-rd-zoom="in"]') === null) return null
        return { top: box.top, rootTop: rootBox.top, scrollTop: scroller.scrollTop }
      },
      undefined,
      {
        message: 'sticky bar stays at viewport top with page, zoom, back, compare and AI',
        timeout: 10000,
      },
    )
    assert.ok(scrolled.scrollTop > 400)
    assert.ok(scrolled.top >= scrolled.rootTop - 2 && scrolled.top <= scrolled.rootTop + 30)

    // Enter 对照 from the sticky bar while scrolled; its live progress and
    // Stop control join the same sticky bar instead of scrolling away.
    await page
      .locator('[data-rd-reader-topbar="reader"]')
      .getByRole('button', { name: '中英对照', exact: true })
      .click()
    const inlineSticky = await poll(
      page,
      () => {
        const bar = document.querySelector('[data-rd-reader-topbar="reader"]')
        const scroller = document.querySelector('[data-rd-scroll-root="page"]')
        if (!bar || !scroller || scroller.scrollTop < 400) return null
        const stickyRow = bar.querySelector('[data-rd-sticky-inline="1"]')
        const status = bar.querySelector('[data-rd-inline-status="1"]')
        const stop = bar.querySelector('[data-rd-inline-stop="1"]')
        if (!stickyRow || !status || !stop) return null
        const statusRect = status.getBoundingClientRect()
        const stopRect = stop.getBoundingClientRect()
        if (statusRect.top < 0 || statusRect.bottom > window.innerHeight) return null
        if (stopRect.top < 0 || stopRect.bottom > window.innerHeight) return null
        const label = (status.textContent ?? '').trim()
        if (!label.startsWith('正在翻译')) return null
        return { label, scrollTop: scroller.scrollTop }
      },
      undefined,
      {
        message: 'translation progress and Stop are visible inside the sticky bar',
        timeout: 10000,
      },
    )
    assert.ok(inlineSticky.scrollTop > 400, 'entering 对照 does not lose the long-scroll context')
    assert.match(inlineSticky.label, /^正在翻译 1 段/)

    // Exit 对照 is reachable without returning to the top of the page.
    await page
      .locator('[data-rd-reader-topbar="reader"]')
      .getByRole('button', { name: '退出对照', exact: true })
      .click()
    await poll(
      page,
      () => {
        if (document.querySelector('[data-rd-inline-status="1"]') !== null) return null
        const pane = document.querySelector('.rd-reader-pane')
        return pane?.getAttribute('data-rd-inline-view-mode') === 'source' ? true : null
      },
      undefined,
      { message: '退出对照 works from the sticky bar', timeout: 8000 },
    )

    // At a narrow width the primary actions remain visible (wrapping as needed).
    await page.setViewportSize({ width: 900, height: 900 })
    await page.evaluate(() => {
      const scroller = document.querySelector('[data-rd-scroll-root="page"]')
      if (scroller !== null) scroller.scrollTop = 700
    })
    await poll(
      page,
      () => {
        const bar = document.querySelector('[data-rd-reader-topbar="reader"]')
        const scroller = document.querySelector('[data-rd-scroll-root="page"]')
        if (!bar || !scroller || scroller.scrollTop < 200) return null
        const rootBox = scroller.getBoundingClientRect()
        const box = bar.getBoundingClientRect()
        if (box.top < rootBox.top - 2 || box.top > rootBox.top + 30) return null
        for (const selector of ['button[data-rd-reader-back]', '[data-rd-zoom="fit"]']) {
          const el = bar.querySelector(selector)
          if (!el) return null
          const rect = el.getBoundingClientRect()
          if (rect.width <= 0 || rect.bottom <= 0 || rect.top >= window.innerHeight) return null
        }
        const labels = [...bar.querySelectorAll('button')].map((item) =>
          (item.textContent ?? '').trim(),
        )
        for (const required of ['中英对照', '问 AI']) {
          if (!labels.some((label) => label.includes(required))) return null
        }
        return true
      },
      undefined,
      { message: 'narrow sticky bar keeps back, zoom, 对照 and AI reachable', timeout: 10000 },
    )
    const errors = await page.evaluate(() => window.__RD_TEST__?.snapshot().errors ?? [])
    assert.deepEqual(errors, [])
  })
})

// ---------------------------------------------------------------------------
// Test 8: R03 — a narrow reader shows one full-width page with an explicit
// 原文 / 中文 switch instead of squeezing two columns; the user's choice
// survives widening and narrowing again.
// ---------------------------------------------------------------------------
test('workbench: narrow bilingual reading switches between one full-width page', async () => {
  await withPage('workbench-narrow-inline', async (page) => {
    await page.setViewportSize({ width: 900, height: 900 })
    await page.goto(`${origin}/workbench.html?delay=translate.attempt:500`, {
      waitUntil: 'domcontentloaded',
    })
    await poll(
      page,
      (title) => {
        const snapshot = window.__RD_TEST__?.snapshot()
        return snapshot?.ready === true && document.body.innerText.includes(title)
      },
      TITLE,
      { message: 'library loaded at narrow width', timeout: 15000 },
    )
    await page.locator('button[title="打开阅读器继续阅读"]').first().click()
    await poll(
      page,
      () => Boolean(document.querySelector('[data-rd-page="1"] canvas[data-painted="1"]')),
      undefined,
      { message: 'first page painted at narrow width', timeout: 30000 },
    )
    await page.getByRole('button', { name: '中英对照', exact: true }).click()
    const narrowZh = await poll(
      page,
      () => {
        const pane = document.querySelector('.rd-reader-pane')
        const pageOne = document.querySelector('[data-rd-page="1"]')
        const inner = document.querySelector('[data-rd-page-inner="1"]')
        const paneWidth = pane?.clientWidth ?? 0
        if (pane?.getAttribute('data-rd-inline-view-mode') !== 'single') return null
        if (pageOne?.getAttribute('data-rd-inline-view') !== 'single-zh') return null
        if (!inner || getComputedStyle(inner).display !== 'none') return null
        if (document.querySelector('[data-rd-zh-pane="1"]') === null) return null
        const sourceButton = document.querySelector(
          '[data-rd-inline-view="source"][data-rd-inline-view-placement="sticky"]',
        )
        const zhButton = document.querySelector(
          '[data-rd-inline-view="zh"][data-rd-inline-view-placement="sticky"]',
        )
        if (sourceButton === null || zhButton === null) return null
        if (sourceButton.getAttribute('aria-pressed') !== 'false') return null
        if (zhButton.getAttribute('aria-pressed') !== 'true') return null
        if (pageOne === null) return null
        return { paneWidth, rowWidth: pageOne.getBoundingClientRect().width }
      },
      undefined,
      { message: 'narrow reader shows one translated page with 原文/中文 toggle', timeout: 15000 },
    )
    assert.ok(narrowZh.paneWidth > 0 && narrowZh.paneWidth < 960, 'test viewport is narrow')
    assert.ok(
      narrowZh.rowWidth > narrowZh.paneWidth * 0.6,
      `single page uses the reader width (${narrowZh.rowWidth}/${narrowZh.paneWidth})`,
    )

    await page
      .locator('[data-rd-inline-view="source"][data-rd-inline-view-placement="sticky"]')
      .click()
    const narrowSource = await poll(
      page,
      () => {
        const pageOne = document.querySelector('[data-rd-page="1"]')
        const inner = document.querySelector('[data-rd-page-inner="1"]')
        if (pageOne?.getAttribute('data-rd-inline-view') !== 'single-source') return null
        if (!inner || getComputedStyle(inner).display === 'none') return null
        if (document.querySelector('[data-rd-zh-pane="1"]') !== null) return null
        const sourceButton = document.querySelector(
          '[data-rd-inline-view="source"][data-rd-inline-view-placement="sticky"]',
        )
        if (sourceButton?.getAttribute('aria-pressed') !== 'true') return null
        return { view: pageOne.getAttribute('data-rd-inline-view') }
      },
      undefined,
      { message: '原文 shows the original page and unmounts the translated column', timeout: 8000 },
    )
    assert.equal(narrowSource.view, 'single-source')

    // Widening returns to two side-by-side pages; narrowing again must keep the
    // user's explicit 原文 choice rather than silently resetting to 中文.
    await page.setViewportSize({ width: 1440, height: 1000 })
    const wide = await poll(
      page,
      () => {
        const pane = document.querySelector('.rd-reader-pane')
        const pageOne = document.querySelector('[data-rd-page="1"]')
        if (pane?.getAttribute('data-rd-inline-view-mode') !== 'bilingual') return null
        if (pageOne?.getAttribute('data-rd-inline-view') !== 'bilingual') return null
        if (document.querySelector('[data-rd-zh-pane="1"]') === null) return null
        const inner = document.querySelector('[data-rd-page-inner="1"]')
        if (!inner || getComputedStyle(inner).display === 'none') return null
        return { paneWidth: pane.clientWidth }
      },
      undefined,
      { message: 'wide reader returns to two side-by-side pages', timeout: 15000 },
    )
    assert.ok(wide.paneWidth >= 960, 'wide viewport reaches the two-column threshold')
    await page.setViewportSize({ width: 900, height: 900 })
    const narrowAgain = await poll(
      page,
      () => {
        const pane = document.querySelector('.rd-reader-pane')
        const pageOne = document.querySelector('[data-rd-page="1"]')
        const sourceButton = document.querySelector(
          '[data-rd-inline-view="source"][data-rd-inline-view-placement="sticky"]',
        )
        if (pane?.getAttribute('data-rd-inline-view-mode') !== 'single') return null
        if (pageOne?.getAttribute('data-rd-inline-view') !== 'single-source') return null
        if (sourceButton?.getAttribute('aria-pressed') !== 'true') return null
        return pane.getAttribute('data-rd-inline-side')
      },
      undefined,
      { message: 'narrowing again keeps the explicit 原文 choice', timeout: 15000 },
    )
    assert.equal(narrowAgain, 'source')
    const errors = await page.evaluate(() => window.__RD_TEST__?.snapshot().errors ?? [])
    assert.deepEqual(errors, [], 'no runtime errors while switching narrow/wide views')

    await page.locator('[data-rd-inline-view="zh"][data-rd-inline-view-placement="sticky"]').click()
    const switchedZh = await poll(
      page,
      () => {
        const pageOne = document.querySelector('[data-rd-page="1"]')
        const inner = document.querySelector('[data-rd-page-inner="1"]')
        if (pageOne?.getAttribute('data-rd-inline-view') !== 'single-zh') return null
        if (!inner || getComputedStyle(inner).display !== 'none') return null
        if (document.querySelector('[data-rd-zh-pane="1"]') === null) return null
        return true
      },
      undefined,
      { message: '中文 returns to the single translated page', timeout: 15000 },
    )
    assert.equal(switchedZh, true)
  })
})

// ---------------------------------------------------------------------------
// Test 9: L03 — returning from the reader restores loaded pages, scroll,
// selection and an unsaved property draft before quiet server validation.
// ---------------------------------------------------------------------------
test('library: returning keeps loaded pages, scroll, selection and property draft', async () => {
  await withPage('library-return', async (page) => {
    await page.goto(`${origin}/library.html`, { waitUntil: 'domcontentloaded' })
    const loaded = await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.rows !== 50 || snapshot.queryCalls.length < 1) return null
        if (!document.getElementById('lib-row-p120')) return null
        return snapshot
      },
      undefined,
      { message: 'first library page loaded (50 rows)', timeout: 10000 },
    )
    assert.deepEqual(loaded.errors, [], 'no in-page runtime errors on first load')
    assert.match(loaded.bodyText, /已显示 50 \/ 共 120 篇/, 'first page reports loaded/total')

    await page.getByRole('button', { name: '加载更多' }).click()
    const twoPages = await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot?.rows === 100 ? snapshot : null
      },
      undefined,
      { message: 'second page appended (100 rows)', timeout: 10000 },
    )
    assert.match(twoPages.bodyText, /已显示 100 \/ 共 120 篇/, 'both loaded pages remain visible')

    const row = page.locator('#lib-row-p051')
    await row.scrollIntoViewIfNeeded()
    await row.click()
    await poll(
      page,
      () => {
        const focused = document.querySelector('#lib-row-p051')?.getAttribute('data-focused')
        return focused === 'true' && document.getElementById('lib-tab-properties') !== null
      },
      undefined,
      { message: 'paper p051 selected and its detail loaded', timeout: 10000 },
    )
    await page.locator('#lib-tab-properties').click()
    const titleInput = page.locator('#lib-prop-title')
    await titleInput.waitFor({ state: 'visible', timeout: 10000 })
    await poll(
      page,
      () => {
        const input = document.getElementById('lib-prop-title')
        return input instanceof HTMLInputElement && !input.disabled && input.value ? true : null
      },
      undefined,
      { message: 'property form ready', timeout: 10000 },
    )
    await titleInput.fill('Reader draft title')

    const before = await page.evaluate(() => {
      const list = document.getElementById('lib-paper-list')
      if (list === null) throw new Error('missing list')
      list.scrollTop = Math.max(360, list.scrollTop)
      list.dispatchEvent(new Event('scroll'))
      return {
        scrollTop: list.scrollTop,
        queries: window.__RD_LIB_TEST__.snapshot().queryCalls.length,
      }
    })
    assert.ok(before.scrollTop > 100, 'list is scrolled before leaving the library')
    await poll(
      page,
      (target) => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot.titleValue === 'Reader draft title' &&
          Math.abs(snapshot.scrollTop - target) <= 1
          ? snapshot
          : null
      },
      before.scrollTop,
      { message: 'draft and scroll position saved in the session', timeout: 5000 },
    )

    // Simulate opening the reader: unmount the library, then come back.
    await page.evaluate(() => window.__RD_LIB_TEST__.unmount())
    await poll(page, () => document.getElementById('lib-paper-list') === null, undefined, {
      message: 'library unmounted',
      timeout: 5000,
    })
    await page.evaluate(() => window.__RD_LIB_TEST__.mount())
    const returned = await poll(
      page,
      (expectedQueries) => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        const tab = document.getElementById('lib-tab-properties')
        if (!snapshot || snapshot.rows !== 100) return null
        if (tab?.getAttribute('aria-selected') !== 'true') return null
        if (snapshot.titleValue !== 'Reader draft title') return null
        if (snapshot.queryCalls.length <= expectedQueries) return null
        return snapshot
      },
      before.queries,
      { message: 'cached library restored with 100 rows and draft', timeout: 10000 },
    )
    assert.ok(
      Math.abs(returned.scrollTop - before.scrollTop) <= 2,
      `scroll restored (${returned.scrollTop} vs ${before.scrollTop})`,
    )
    assert.equal(returned.updateCalls, 0, 'returning does not write anything')
    const validation = returned.queryCalls[returned.queryCalls.length - 1]
    assert.equal(validation.payload.cursor, undefined, 'validation queries the first page')
    assert.equal(validation.payload.focusId, 'p051', 'validation asks about the focused paper')
    assert.equal(returned.titleValue, 'Reader draft title', 'unsaved draft text is in the form')

    // A real external change on both pages forces the background refresh path;
    // it must keep all 100 rows, the draft and the scroll position.
    await page.evaluate(() => {
      const api = window.__RD_LIB_TEST__
      api.unmount()
      api.rename('p120', 'External first-page title')
      api.rename('p051', 'External focused title')
      api.mount()
    })
    const refreshed = await poll(
      page,
      (expectedQueries) => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.rows !== 100) return null
        if (snapshot.queryCalls.length < expectedQueries + 2) return null
        if (snapshot.titleValue !== 'Reader draft title') return null
        const rowText = document.getElementById('lib-row-p120')?.innerText ?? ''
        if (!rowText.includes('External first-page title')) return null
        const detailText = document.getElementById('lib-detail-pane')?.innerText ?? ''
        if (!detailText.includes('External focused title')) return null
        return snapshot
      },
      returned.queryCalls.length,
      { message: 'background refresh applied server title without dropping draft', timeout: 10000 },
    )
    assert.match(refreshed.bodyText, /检测到论文库有更新/, 'user is told why the list refreshed')
    assert.ok(
      Math.abs(refreshed.scrollTop - before.scrollTop) <= 2,
      `scroll still restored after refresh (${refreshed.scrollTop} vs ${before.scrollTop})`,
    )
    assert.equal(refreshed.updateCalls, 0, 'background refresh does not save the draft')
    await poll(
      page,
      () => document.querySelector('#lib-row-p051')?.getAttribute('data-focused') === 'true',
      undefined,
      { message: 'p051 still focused after refresh', timeout: 5000 },
    )
    assert.deepEqual(refreshed.errors, [], 'no runtime errors across return/refresh')
    // Keep the server-side detail refresh (triggered by the external title)
    // from overwriting the draft: the form must still show the typed value.
    assert.equal(refreshed.titleValue, 'Reader draft title')

    const focusedText = await page.locator('#lib-detail-pane').innerText()
    assert.match(focusedText, /External focused title/, 'server detail shows the external title')
    assert.equal(refreshed.titleValue, 'Reader draft title', 'the form keeps the user draft')
  })
})

async function main() {
  // Deterministic fixture preflight: a pure function of our own source.
  const secondBuild = buildMiniPdf()
  assert.ok(fixtureBytes.subarray(0, 5).toString('latin1') === '%PDF-')
  assert.ok(
    fixtureBytes.equals(secondBuild),
    'generated fixture PDF must be byte-identical across calls',
  )
  assert.ok(fixtureBytes.length < 20_000, `fixture is tiny (${fixtureBytes.length} bytes)`)
  console.log(
    `[setup] fixture reading-fixture.pdf: ${fixtureBytes.length} bytes, ${fixtureMeta.pageCount} pages, sha256=${fixtureSha256.slice(0, 16)}…`,
  )

  await buildSuites()
  await startServer()
  const launched = await launchBrowser()
  browser = launched.browser
  console.log(`[setup] browser: ${launched.label} ${await browser.version()}`)
  console.log(`[setup] local origin: ${origin}`)
  console.log(`[setup] isolated run dir: ${runDir}`)
  console.log(`[setup] tests: ${tests.length}\n`)

  for (const entry of tests) {
    const startedAt = Date.now()
    try {
      await entry.fn()
      passed += 1
      console.log(`  PASS  ${entry.name} (${Date.now() - startedAt} ms)`)
    } catch (error) {
      failed += 1
      const detail = error instanceof Error ? (error.stack ?? error.message) : String(error)
      console.error(
        `  FAIL  ${entry.name} (${Date.now() - startedAt} ms)\n${detail.replace(/^/gm, '        ')}`,
      )
    }
  }
  console.log(`\n${passed} passed, ${failed} failed, ${tests.length} total`)
  if (failed > 0) process.exitCode = 1
}

let setupFailed = false
try {
  await main()
} catch (error) {
  setupFailed = true
  process.exitCode = 1
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error))
} finally {
  if (browser) {
    try {
      await browser.close()
    } catch {
      // best effort
    }
  }
  if (server) {
    await new Promise((resolve) => server.close(resolve))
  }
  if (passed === tests.length && failed === 0 && !setupFailed) {
    rmSync(runDir, { recursive: true, force: true })
  } else {
    console.error(`\nArtifacts kept at: ${runDir}`)
  }
}
