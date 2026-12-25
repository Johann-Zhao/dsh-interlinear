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
 * without relying on src/client/generated (gitignored). No local sample PDF
 * module exists any more; an unexpected import fails the bundle loudly.
 */
const generatedAssetsPlugin = {
  name: 'rd-browser-generated-assets',
  setup(builder) {
    builder.onResolve({ filter: /^\.\.\/generated\/(worker-source|pdf-wasm)\.js$/ }, (args) => ({
      path: args.path,
      namespace: 'rd-generated',
    }))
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
const A04_A_ID = 'paper-a'
const A04_B_ID = 'paper-b'
const A04_A_TITLE = 'A04 Alpha Paper — 慢回包甲'
const A04_B_TITLE = 'A04 Beta Paper — 快回包乙'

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
// A04 replay helpers: real Workbench with two fixture papers (paper-a/paper-b)
// and per-call slow/queued RPC replies controlled through __RD_TEST__.
// ---------------------------------------------------------------------------
async function gotoA04Library(page) {
  await page.goto(`${origin}/workbench.html?a04=1`, { waitUntil: 'domcontentloaded' })
  await poll(
    page,
    () => {
      const snapshot = window.__RD_TEST__?.snapshot()
      const a = document.getElementById('lib-row-paper-a')
      const b = document.getElementById('lib-row-paper-b')
      return snapshot?.ready && a && b ? true : null
    },
    undefined,
    { message: 'A04 two-paper library loaded', timeout: 15000 },
  )
}

async function focusA04Paper(page, id, title) {
  await page.locator(`#lib-row-${id}`).click()
  await poll(
    page,
    ({ id, title }) => {
      const row = document.getElementById(`lib-row-${id}`)
      const detail = document.getElementById('lib-detail-pane')
      const open = document.querySelector('button[title="打开阅读器继续阅读"]')
      if (row?.getAttribute('data-focused') !== 'true') return null
      if (!detail?.innerText.includes(title) || open === null) return null
      return true
    },
    { id, title },
    { message: `A04 detail focused for ${id}`, timeout: 10000 },
  )
}

async function openA04Paper(page, id, title) {
  await focusA04Paper(page, id, title)
  await page.locator('button[title="打开阅读器继续阅读"]').first().click()
}

async function waitA04Reader(page, title) {
  await poll(
    page,
    (title) => {
      const back = document.querySelector('[data-rd-reader-back]')
      return back !== null && document.body.innerText.includes(title) ? true : null
    },
    title,
    { message: `A04 reader shows ${title}`, timeout: 15000 },
  )
}

async function backA04ToLibrary(page) {
  await page.locator('[data-rd-reader-back]').click()
  await poll(
    page,
    () =>
      document.querySelector('[data-rd-reader-back]') === null &&
      document.getElementById('lib-row-paper-a') !== null &&
      document.getElementById('lib-row-paper-b') !== null
        ? true
        : null,
    undefined,
    { message: 'A04 returned to library', timeout: 10000 },
  )
}

async function waitA04PagePainted(page) {
  await poll(
    page,
    () => Boolean(document.querySelector('[data-rd-page="1"] canvas[data-painted="1"]')),
    undefined,
    { message: 'A04 page 1 painted', timeout: 30000 },
  )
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

    // L05: the library pane switches from its pre-measure wide fallback to the
    // measured container layout in a layout effect; wait for the worklist
    // region to be painted before sampling the whole page text.
    await poll(page, () => document.body.innerText.includes('工作清单'), undefined, {
      message: 'library worklist pane label becomes visible',
      timeout: 3000,
    })
    const bodyText = await page.locator('body').innerText()
    assert.ok(bodyText.includes(TITLE), 'library list/detail shows the fixture title')
    assert.ok(bodyText.includes('Ada Lovelace'), 'library detail shows fixture authors')
    assert.match(bodyText, /工作清单/, 'library worklist pane label is visible')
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
      expectedDocumentKey: 'fixture-parser:fixture-paper-v1',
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
// T09: stopping and immediately refilling must not overlap two physical
// translation requests or publish the old generation's late reply.
// ---------------------------------------------------------------------------
test('workbench: immediate refill after stop waits for the aborted run and rejects its late reply', async () => {
  await withPage('workbench-t09-cancel-retry', async (page) => {
    await page.goto(
      `${origin}/workbench.html?delay=translate.attempt:1200,paper.open:60,paper.pdfChunk:60`,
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

    const firstCall = await poll(
      page,
      () => {
        const status = document.querySelector('[data-rd-inline-status="1"]')
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!status || !snapshot) return null
        const calls = snapshot.logs.filter((log) => log.method === 'translate.attempt')
        if (calls.length !== 1 || calls[0].finishedAt !== undefined) return null
        if (!/正在翻译 1 段 · 已完成 0\/\d+ 段/.test(status.textContent ?? '')) return null
        return calls[0]
      },
      undefined,
      { message: 'first translation request is in flight', timeout: 10000 },
    )
    assert.equal(
      firstCall.signalProvided,
      true,
      'Workbench passed the AbortSignal to the connection',
    )

    // Queue a distinct response for the successor generation only. The first
    // call is already in flight; its mock reply still resolves normally even
    // though its signal is aborted (to prove the client rejects it by epoch).
    const fresh = await page.evaluate(() => {
      const snapshot = window.__RD_TEST__.snapshot()
      const call = snapshot.logs.find(
        (log) => log.method === 'translate.attempt' && log.finishedAt === undefined,
      )
      const payload = call.payload
      const units = payload.units.map((unit) => ({ ...unit, zh: `T09 新译文 ${unit.id}` }))
      window.__RD_TEST__.queue('translate.attempt', null, [
        {
          delay: 220,
          value: {
            page: payload.page ?? 1,
            units,
            missingIds: [],
            rejected: [],
            cached: false,
            briefStatus: 'ready',
          },
        },
      ])
      return { count: units.length }
    })

    await page.locator('[data-rd-inline-stop="1"]').click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-inline-retry="1"]') === null ? null : true),
      undefined,
      { message: 'stopped status offers immediate refill', timeout: 1000 },
    )
    await page.locator('[data-rd-inline-retry="1"]').click()

    // The retry is queued behind the aborted physical request: still exactly
    // one RPC, the old one, and the toolbar must not claim completion.
    const waiting = await poll(
      page,
      () => {
        const status = document.querySelector('[data-rd-inline-status="1"]')
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!status || !snapshot) return null
        const label = status.textContent ?? ''
        if (!/正在准备翻译|正在翻译/.test(label)) return null
        const calls = snapshot.logs.filter((log) => log.method === 'translate.attempt')
        if (calls.length !== 1 || calls[0].finishedAt !== undefined) return null
        return { label }
      },
      undefined,
      { message: 'immediate retry waits for the aborted runner', timeout: 500 },
    )
    assert.match(waiting.label, /正在准备翻译|正在翻译/)
    assert.doesNotMatch(waiting.label, /已译|可读中文版式|已停止/)

    const serial = await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!snapshot) return null
        const calls = snapshot.logs.filter((log) => log.method === 'translate.attempt')
        if (calls.length !== 2) return null
        if (calls[0].finishedAt === undefined || calls[1].finishedAt !== undefined) return null
        return {
          first: calls[0],
          second: calls[1],
          zhTexts: Array.from(document.querySelectorAll('[data-rd-zh="1"]')).map(
            (node) => node.textContent ?? '',
          ),
        }
      },
      undefined,
      { message: 'successor starts only after the old runner settles', timeout: 5000 },
    )
    assert.ok(
      serial.second.startedAt >= serial.first.finishedAt,
      'the successor request never overlaps the aborted physical request',
    )
    assert.equal(serial.first.ok, true, 'the old mock reply did resolve late')
    assert.equal(serial.first.signalProvided, true)
    assert.equal(
      serial.first.signalAbortedAtFinish,
      true,
      'the old request had been aborted when its late reply arrived',
    )
    assert.equal(serial.second.signalProvided, true)
    assert.notEqual(serial.second.signalAbortedAtFinish, true)
    assert.equal(
      serial.zhTexts.length,
      0,
      'the old generation late reply was not published while the successor is still pending',
    )

    const finished = await poll(
      page,
      () => {
        const status = document.querySelector('[data-rd-inline-status="1"]')
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!status || !snapshot) return null
        const label = status.textContent ?? ''
        if (!/^右页已译 (\d+)\/\1 段 · 可读中文版式$/.test(label)) return null
        const calls = snapshot.logs.filter((log) => log.method === 'translate.attempt')
        if (calls.some((call) => call.finishedAt === undefined)) return null
        return {
          label,
          calls,
          errors: snapshot.errors,
          zhTexts: Array.from(document.querySelectorAll('[data-rd-zh="1"]')).map(
            (node) => node.textContent ?? '',
          ),
        }
      },
      undefined,
      { message: 'new generation completes the page', timeout: 20000 },
    )
    assert.match(finished.label, /^右页已译 10\/10 段/)
    assert.equal(finished.zhTexts.length, 10)
    const freshTexts = finished.zhTexts.filter((text) => text.includes('T09 新译文'))
    const oldPlaceholders = finished.zhTexts.filter((text) => text.includes('〔测试占位译文〕'))
    assert.equal(freshTexts.length, fresh.count, 'the queued fresh generation was published')
    assert.equal(
      oldPlaceholders.length,
      10 - fresh.count,
      'no placeholder from the cancelled first generation leaked into the page',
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
    assert.match(loaded.bodyText, /已加载 50 \/ 共 120 篇/, 'first page reports loaded/total')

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
    assert.match(twoPages.bodyText, /已加载 100 \/ 共 120 篇/, 'both loaded pages remain visible')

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
        if (snapshot.queryCalls.length < expectedQueries + 1) return null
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
    assert.equal(
      refreshed.queryCalls.length,
      returned.queryCalls.length + 1,
      'one fresh range query revalidates all 100 loaded rows',
    )
    assert.equal(
      refreshed.queryCalls[refreshed.queryCalls.length - 1]?.payload.limit,
      100,
      'revalidation asks for the whole loaded range in one request',
    )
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

// ---------------------------------------------------------------------------
// L02: real LibraryWorkspace import feedback, failed-only retry and abort.
// ---------------------------------------------------------------------------
test('library: import reports all selected files and retries only failed uploads', async () => {
  await withPage('library-import-retry', async (page) => {
    await page.goto(`${origin}/library.html`, { waitUntil: 'domcontentloaded' })
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot && snapshot.rows === 50 && snapshot.papersCount === 120 ? snapshot : null
      },
      undefined,
      { message: 'library loaded before import', timeout: 10000 },
    )

    await page.locator('input[type="file"]').setInputFiles([
      {
        name: 'good.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from('%PDF-1.4 good'),
      },
      {
        name: 'duplicate.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from('%PDF-1.4 duplicate'),
      },
      {
        name: 'flaky.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from('%PDF-1.4 flaky'),
      },
      {
        name: 'notes.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('not a pdf'),
      },
    ])

    const first = await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        const summary = document.querySelector('[data-rd-import-summary]')?.textContent ?? ''
        if (!snapshot || !summary.includes('失败 1 篇')) return null
        if (document.querySelector('[data-rd-import-retry]') === null) return null
        return snapshot
      },
      undefined,
      { message: 'initial import result panel shown', timeout: 10000 },
    )
    assert.equal(first.papersCount, 121, 'one created paper; duplicate/failed/skipped add none')
    assert.equal(
      (await page.locator('[data-rd-import-summary]').innerText()).trim(),
      '导入 1 篇，重复 1 篇，失败 1 篇，未处理 1 篇',
      'counts cover all four selected files and sum to the selection',
    )
    assert.match(
      first.bodyText,
      /flaky\.pdf：模拟首次上传失败/,
      'failed file name and reason are visible',
    )
    assert.match(
      first.bodyText,
      /notes\.txt：仅支持 PDF 文件，未上传/,
      'non-PDF is reported as notProcessed instead of silently filtered',
    )
    assert.ok(!first.bodyText.includes('仅失败项可重试'), 'old misleading retry text is gone')
    assert.ok(
      !first.bodyText.includes('导入完成，论文库已刷新'),
      'a batch with failures is not reported as fully successful',
    )
    assert.deepEqual(
      first.uploadStarts.map((entry) => entry.name),
      ['good.pdf', 'duplicate.pdf', 'flaky.pdf'],
      'only PDFs start uploads; the non-PDF is never uploaded',
    )
    assert.equal(first.activeUploads, 0, 'failed finish upload was cleaned by abort')
    assert.ok(first.uploadAborts.length >= 1, 'client called import.uploadAbort after failure')
    // Opening a paper unmounts the library; returning must retain the failed
    // batch and in-memory File objects so failed-only retry still works.
    await page.evaluate(() => window.__RD_LIB_TEST__.unmount())
    await poll(page, () => document.getElementById('lib-paper-list') === null, undefined, {
      message: 'library unmounted after failed import',
      timeout: 5000,
    })
    await page.evaluate(() => window.__RD_LIB_TEST__.mount())
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.rows !== 50) return null
        return document.querySelector('[data-rd-import-retry]') !== null ? snapshot : null
      },
      undefined,
      { message: 'failed import batch retained across remount', timeout: 10000 },
    )
    const retryButton = page.locator('[data-rd-import-retry]')
    assert.equal((await retryButton.innerText()).trim(), '仅重试失败项 1 个')
    assert.ok(
      (await retryButton.getAttribute('class'))?.includes('lib-btn-primary'),
      'failed-only retry is the primary action',
    )

    await retryButton.click()
    const retried = await poll(
      page,
      (beforeStarts) => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.uploadStarts.length <= beforeStarts) return null
        const summary = document.querySelector('[data-rd-import-summary]')?.textContent ?? ''
        if (!summary.includes('导入 2 篇') || !summary.includes('重复 1 篇')) return null
        if (document.querySelector('[data-rd-import-retry]') !== null) return null
        return snapshot
      },
      first.uploadStarts.length,
      { message: 'failed-only retry completed and merged', timeout: 10000 },
    )
    assert.deepEqual(
      retried.uploadStarts.map((entry) => entry.name),
      ['good.pdf', 'duplicate.pdf', 'flaky.pdf', 'flaky.pdf'],
      'retry uploads only the failed file; good and duplicate are not re-sent',
    )
    assert.equal(retried.papersCount, 122, 'retry adds only the retried paper, no duplicate row')
    assert.equal(
      (await page.locator('[data-rd-import-summary]').innerText()).trim(),
      '导入 2 篇，重复 1 篇，未处理 1 篇',
      'merged counts keep the original selection total and drop the resolved failure',
    )
    assert.ok(
      !retried.bodyText.includes('仅重试失败项'),
      'retry action disappears when no failures remain',
    )
    assert.match(
      retried.bodyText,
      /已加载 50 \/ 共 122 篇/,
      'list refresh shows both imported papers',
    )
    assert.equal(retried.activeUploads, 0, 'no mock upload session remains after retry')
    assert.deepEqual(retried.errors, [], 'no runtime errors in import/retry/refresh')
  })
})

test('library: import list refresh failure is separate and "重新刷新" does not reupload', async () => {
  await withPage('library-import-refresh', async (page) => {
    await page.goto(`${origin}/library.html`, { waitUntil: 'domcontentloaded' })
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot && snapshot.rows === 50 && snapshot.papersCount === 120 ? snapshot : null
      },
      undefined,
      { message: 'library loaded before refresh-failure import', timeout: 10000 },
    )
    await page.evaluate(() => window.__RD_LIB_TEST__.failNextQuery(1))
    await page.locator('input[type="file"]').setInputFiles([
      {
        name: 'good2.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from('%PDF-1.4 good2'),
      },
      {
        name: 'corrupt.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from('%PDF-1.4 corrupt'),
      },
    ])

    const failedRefresh = await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot) return null
        const error = document.querySelector('[data-rd-import-refresh-error]')
        const summary = document.querySelector('[data-rd-import-summary]')?.textContent ?? ''
        const refresh = document.querySelector('[data-rd-import-refresh]')
        const retry = document.querySelector('[data-rd-import-retry]')
        if (error === null) return null
        if (!summary.includes('导入 1 篇') || !summary.includes('失败 1 篇')) return null
        if (!(refresh instanceof HTMLButtonElement) || refresh.disabled) return null
        if (!(retry instanceof HTMLButtonElement) || retry.disabled) return null
        return snapshot
      },
      undefined,
      { message: 'list refresh failure shown with a separate refresh action', timeout: 10000 },
    )
    assert.equal(
      failedRefresh.papersCount,
      121,
      'successful upload is stored although list refresh failed',
    )
    assert.match(
      failedRefresh.bodyText,
      /论文列表刷新失败：文件处理已结束，但列表未更新/,
      'refresh failure is stated separately from per-file upload outcomes',
    )
    assert.match(
      failedRefresh.bodyText,
      /corrupt\.pdf：模拟损坏 PDF，未能入库/,
      'failed upload detail remains visible',
    )
    assert.ok(
      !failedRefresh.bodyText.includes('导入失败：'),
      'refresh failure is not labeled as import failure',
    )
    assert.ok(
      !failedRefresh.bodyText.includes('导入完成，论文库已刷新'),
      'refresh failure never claims the list was refreshed',
    )
    const refreshButton = page.locator('[data-rd-import-refresh]')
    const retryButton = page.locator('[data-rd-import-retry]')
    assert.equal((await refreshButton.innerText()).trim(), '重新刷新')
    assert.equal((await retryButton.innerText()).trim(), '仅重试失败项 1 个')
    assert.ok(
      (await retryButton.getAttribute('class'))?.includes('lib-btn-primary'),
      'failed-only retry stays the unique primary action',
    )
    assert.ok(
      !(await refreshButton.getAttribute('class'))?.includes('lib-btn-primary'),
      're-refresh is a secondary action while retries exist',
    )
    assert.equal(failedRefresh.activeUploads, 0)

    await refreshButton.click()
    const refreshed = await poll(
      page,
      (beforeStarts) => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.uploadStarts.length !== beforeStarts) return null
        if (document.querySelector('[data-rd-import-refresh-error]') !== null) return null
        if (document.querySelector('[data-rd-import-refresh]') !== null) return null
        if (!snapshot.bodyText.includes('已加载 50 / 共 121 篇')) return null
        return snapshot
      },
      failedRefresh.uploadStarts.length,
      { message: 'separate re-refresh loaded the updated list', timeout: 10000 },
    )
    assert.equal(
      refreshed.uploadStarts.length,
      failedRefresh.uploadStarts.length,
      're-refresh does not upload files',
    )
    assert.equal(refreshed.uploadAborts.length, failedRefresh.uploadAborts.length)
    assert.equal(
      (await page.locator('[data-rd-import-summary]').innerText()).trim(),
      '导入 1 篇，失败 1 篇',
      'refresh does not change per-file outcomes or counts',
    )
    assert.equal(
      (await page.locator('[data-rd-import-retry]').innerText()).trim(),
      '仅重试失败项 1 个',
    )
    assert.deepEqual(refreshed.errors, [], 'no runtime errors during refresh failure/recovery')
  })
})

// ---------------------------------------------------------------------------
// A04 regressions: real Workbench open-session epoch and cross-paper isolation.
// ---------------------------------------------------------------------------
test('A04: a slow paper.open(A) reply cannot replace the fast paper B that was opened last', async () => {
  await withPage('a04-slow-open-b-fast', async (page) => {
    await gotoA04Library(page)
    await page.evaluate(() => {
      const api = window.__RD_TEST__
      if (!api) throw new Error('missing test api')
      api.setDelay('paper.open', 'paper-a', 1500)
      api.setDelay('paper.open', 'paper-b', 20)
      api.setDelay('paper.pdfChunk', 'paper-b', 60)
    })

    await openA04Paper(page, A04_A_ID, A04_A_TITLE)
    await poll(
      page,
      () => {
        const logs = window.__RD_TEST__?.snapshot().logs ?? []
        const a = logs.find((log) => log.method === 'paper.open' && log.payload.id === 'paper-a')
        return a !== undefined && a.finishedAt === undefined ? { seq: a.seq } : null
      },
      undefined,
      { message: 'slow paper.open(A) is in flight', timeout: 5000 },
    )

    // The library remains interactive while A is pending: choose B next.
    await openA04Paper(page, A04_B_ID, A04_B_TITLE)
    const bFirst = await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!snapshot) return null
        const a = snapshot.logs.find(
          (log) => log.method === 'paper.open' && log.payload.id === 'paper-a',
        )
        const b = snapshot.logs.find(
          (log) => log.method === 'paper.open' && log.payload.id === 'paper-b',
        )
        if (!a || !b || b.finishedAt === undefined || b.ok !== true) return null
        if (a.finishedAt !== undefined) return null
        if (document.querySelector('[data-rd-reader-back]') === null) return null
        if (!document.body.innerText.includes('A04 Beta Paper — 快回包乙')) return null
        return { aSeq: a.seq, bSeq: b.seq, bFinishedAt: b.finishedAt }
      },
      undefined,
      { message: 'fast B became visible while slow A is still pending', timeout: 5000 },
    )
    assert.ok(bFirst.aSeq > 0 && bFirst.bSeq > bFirst.aSeq, 'request order: A then B')

    await poll(
      page,
      () => {
        const logs = window.__RD_TEST__?.snapshot().logs ?? []
        const a = logs.find((log) => log.method === 'paper.open' && log.payload.id === 'paper-a')
        return a !== undefined && a.finishedAt !== undefined ? true : null
      },
      undefined,
      { message: 'slow paper.open(A) reply finally arrived', timeout: 5000 },
    )
    await page.waitForTimeout(300)
    await waitA04PagePainted(page)
    const result = await page.evaluate(() => {
      const snapshot = window.__RD_TEST__.snapshot()
      return {
        body: document.body.innerText,
        logs: snapshot.logs,
        errors: snapshot.errors,
        hasReader: document.querySelector('[data-rd-reader-back]') !== null,
        hasChat: document.querySelector('[data-rd-chat]') !== null,
      }
    })
    assert.equal(result.hasReader, true, 'reader remains open after stale A reply')
    assert.equal(result.hasChat, false, 'stale A must not open any chat dock')
    assert.ok(result.body.includes(A04_B_TITLE), 'last-requested paper B stays visible')
    assert.ok(!result.body.includes(A04_A_TITLE), 'old paper A title never replaces B')
    assert.equal(
      result.logs.filter((log) => log.method === 'paper.pdfChunk' && log.payload.id === 'paper-a')
        .length,
      0,
      'stale A stops before fetching its PDF bytes',
    )
    assert.equal(
      result.logs.filter(
        (log) => log.method === 'paper.lastPage.get' && log.payload.id === 'paper-a',
      ).length,
      0,
      'stale A stops before its last-page lookup',
    )
    assert.deepEqual(result.errors, [], 'no in-page runtime errors')
  })
})

test('A04: B loading window shows no A answer/citation/input and an early B question survives PDF load', async () => {
  await withPage('a04-b-loading-chat', async (page) => {
    await gotoA04Library(page)
    await page.evaluate(() => {
      const api = window.__RD_TEST__
      if (!api) throw new Error('missing test api')
      api.setDelay('paper.open', 'paper-a', 20)
      api.setDelay('paper.open', 'paper-b', 20)
      api.setDelay('paper.pdfChunk', 'paper-a', 40)
      api.setDelay('paper.pdfChunk', 'paper-b', 3000)
      api.setDelay('chat.poll', null, 0)
    })

    // A: complete one evidence-mode answer with a verified citation, then
    // leave an unsent draft in the input.
    await openA04Paper(page, A04_A_ID, A04_A_TITLE)
    await waitA04Reader(page, A04_A_TITLE)
    await waitA04PagePainted(page)
    await page
      .locator('[data-rd-reader-topbar="reader"]')
      .getByRole('button', { name: '问 AI', exact: true })
      .click()
    const dock = page.locator('[data-rd-chat]')
    await dock.waitFor({ state: 'visible', timeout: 10000 })
    await dock.getByRole('button', { name: '原文依据', exact: true }).click()
    await dock.locator('textarea').fill('A 专属问题 alpha-1')
    await dock.getByRole('button', { name: '发送', exact: true }).click()
    await poll(
      page,
      () => {
        const text = document.querySelector('[data-rd-chat]')?.innerText ?? ''
        return text.includes('A_ONLY_ANSWER_alpha_9f3') &&
          text.includes('A_ONLY_CITATION_QUOTE_7c1') &&
          text.includes('已定位引文 1 条')
          ? { text }
          : null
      },
      undefined,
      { message: 'A completed answer with visible verified citation', timeout: 10000 },
    )
    await dock.locator('textarea').fill('A_ONLY_DRAFT_7d2')
    assert.equal(
      await dock.locator('textarea').inputValue(),
      'A_ONLY_DRAFT_7d2',
      'A draft is in the chat input before switching',
    )
    await backA04ToLibrary(page)

    // B: PDF chunk transfer is slow, so the chat dock is usable while the
    // reader is still loading. It must start empty and in the default mode.
    await openA04Paper(page, A04_B_ID, A04_B_TITLE)
    const duringLoad = await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!snapshot) return null
        const chunk = snapshot.logs.find(
          (log) => log.method === 'paper.pdfChunk' && log.payload.id === 'paper-b',
        )
        if (!chunk || chunk.finishedAt !== undefined) return null
        if (document.querySelector('[data-rd-reader-back]') === null) return null
        if (!document.body.innerText.includes('A04 Beta Paper — 快回包乙')) return null
        const dock = document.querySelector('[data-rd-chat]')
        if (dock === null) return null
        const textarea = dock.querySelector('textarea')
        if (!(textarea instanceof HTMLTextAreaElement)) return null
        const pressed = dock.querySelector('[data-rd-chat-modes] button[aria-pressed="true"]')
        return {
          chatText: dock.innerText,
          input: textarea.value,
          mode: pressed?.textContent?.trim() ?? '',
          body: document.body.innerText,
        }
      },
      undefined,
      { message: 'B is visible while its PDF chunks are still pending', timeout: 10000 },
    )
    assert.equal(duringLoad.input, '', 'A chat draft is cleared before B is shown')
    assert.equal(duringLoad.mode, '讲解', 'B starts in the default explain mode')
    assert.ok(
      !duringLoad.chatText.includes('A_ONLY_ANSWER_alpha_9f3') &&
        !duringLoad.chatText.includes('A_ONLY_CITATION_QUOTE_7c1') &&
        !duringLoad.chatText.includes('A_ONLY_DRAFT_7d2') &&
        !duringLoad.chatText.includes('A 专属问题 alpha-1'),
      'B loading window shows no A answer, citation, question or draft',
    )
    assert.ok(
      !duringLoad.chatText.includes('已定位引文') && !duringLoad.chatText.includes('原文已定位'),
      'B loading window carries no A evidence badge',
    )

    // Ask immediately while the PDF is still loading. The mock chat job
    // completes in ~400ms, well before the 3s PDF transfer.
    await dock.locator('textarea').fill('B_EARLY_QUESTION_42')
    await dock.getByRole('button', { name: '发送', exact: true }).click()
    await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!snapshot) return null
        const chunk = snapshot.logs.find(
          (log) => log.method === 'paper.pdfChunk' && log.payload.id === 'paper-b',
        )
        const started = snapshot.logs.some(
          (log) => log.method === 'chat.start' && log.payload.id === 'paper-b',
        )
        if (!chunk || chunk.finishedAt !== undefined || !started) return null
        const text = document.querySelector('[data-rd-chat]')?.innerText ?? ''
        return text.includes('B_EARLY_QUESTION_42') && text.includes('B_ONLY_ANSWER_beta_5a2')
          ? { text }
          : null
      },
      undefined,
      { message: 'early B answer appears while its PDF chunk is pending', timeout: 5000 },
    )
    // After the PDF transfer and openPaper's trailing refreshes finish, the
    // already-visible B conversation must still be there.
    const afterLoad = await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!snapshot) return null
        const chunk = snapshot.logs.find(
          (log) => log.method === 'paper.pdfChunk' && log.payload.id === 'paper-b',
        )
        const tail = snapshot.logs.find(
          (log) =>
            log.method === 'summary.get' &&
            log.payload.id === 'paper-b' &&
            log.finishedAt !== undefined,
        )
        const painted = document.querySelector('[data-rd-page="1"] canvas[data-painted="1"]')
        if (!chunk || chunk.finishedAt === undefined || !tail || painted === null) return null
        const text = document.querySelector('[data-rd-chat]')?.innerText ?? ''
        return text.includes('B_EARLY_QUESTION_42') && text.includes('B_ONLY_ANSWER_beta_5a2')
          ? {
              text,
              snapshot,
              body: document.body.innerText,
            }
          : null
      },
      undefined,
      { message: 'B question/answer survive PDF load completion', timeout: 20000 },
    )
    assert.ok(
      !afterLoad.text.includes('A_ONLY_ANSWER_alpha_9f3') &&
        !afterLoad.text.includes('A_ONLY_CITATION_QUOTE_7c1') &&
        !afterLoad.text.includes('A 专属问题 alpha-1'),
      'A content never returns after B PDF load',
    )
    const starts = afterLoad.snapshot.logs.filter((log) => log.method === 'chat.start')
    assert.equal(starts.length, 2, 'exactly A and B chat tasks were started')
    const bStart = starts.find((log) => log.payload.id === 'paper-b')
    assert.ok(bStart, 'B chat.start logged')
    assert.equal(bStart.payload.question, 'B_EARLY_QUESTION_42')
    const bHistory = bStart.payload.history
    assert.ok(
      bHistory === undefined || (Array.isArray(bHistory) && bHistory.length === 0),
      `B history must not contain A answers (history=${JSON.stringify(bHistory)})`,
    )
    assert.equal(bStart.payload.quoteText, undefined, 'B carries no stale A quote')
    assert.deepEqual(afterLoad.snapshot.errors, [], 'no in-page runtime errors')
  })
})

test('A04: delayed A1 summary/context/meta replies cannot overwrite reopened A2', async () => {
  await withPage('a04-a-b-a-stale', async (page) => {
    const A1_SUMMARY = 'A1_STALE_SUMMARY_4c0b'
    const A2_SUMMARY = 'A2_CURRENT_SUMMARY_5d1e'
    const A1_TAG = 'a1-stale-tag'
    const A2_TAG = 'a2-current-tag'
    const A1_CONTEXT_TITLE = 'A1_STALE_CONTEXT_TITLE_77aa'
    const A2_CONTEXT_TITLE = 'A2_CURRENT_CONTEXT_TITLE_88bb'
    await gotoA04Library(page)
    await page.evaluate(
      ({ A1_SUMMARY, A2_SUMMARY, A1_TAG, A2_TAG, A1_CONTEXT_TITLE, A2_CONTEXT_TITLE }) => {
        const api = window.__RD_TEST__
        if (!api) throw new Error('missing test api')
        api.setDelay('paper.open', 'paper-a', 20)
        api.setDelay('paper.open', 'paper-b', 20)
        api.setDelay('paper.pdfChunk', 'paper-a', 40)
        api.setDelay('paper.pdfChunk', 'paper-b', 40)
        api.queue('summary.get', 'paper-a', [
          {
            delay: 3500,
            value: {
              state: 'edited',
              hasContent: true,
              markdown: A1_SUMMARY,
              signature: 'a1-stale-summary-signature',
            },
          },
          {
            delay: 20,
            value: {
              state: 'edited',
              hasContent: true,
              markdown: A2_SUMMARY,
              signature: 'a2-current-summary-signature',
            },
          },
        ])
        api.queue('note.meta.get', 'paper-a', [
          {
            delay: 3400,
            value: {
              id: 'paper-a',
              tags: [A1_TAG],
              status: '待读',
              title: 'A04 Alpha Paper — 慢回包甲',
              authors: ['Ada Lovelace', 'Alan Turing'],
              year: 2026,
            },
          },
          {
            delay: 20,
            value: {
              id: 'paper-a',
              tags: [A2_TAG],
              status: '在读',
              title: 'A04 Alpha Paper — 慢回包甲',
              authors: ['Ada Lovelace', 'Alan Turing'],
              year: 2026,
            },
          },
        ])
        const context = (title, pages, chars, cached) => ({
          id: 'paper-a',
          title,
          pageCount: pages,
          chars,
          keywords: ['fixture'],
          cached,
          coverage: {
            totalPages: pages,
            includedPages: Array.from({ length: pages }, (_, index) => index + 1),
            omittedPages: [],
            sentChars: chars,
            totalChars: chars,
            estimatedTokens: chars / 4,
            truncated: false,
          },
        })
        api.queue('context.prepare', 'paper-a', [
          { delay: 3600, value: context(A1_CONTEXT_TITLE, 7, 7000, false) },
          { delay: 20, value: context(A2_CONTEXT_TITLE, 2, 2300, true) },
        ])
      },
      { A1_SUMMARY, A2_SUMMARY, A1_TAG, A2_TAG, A1_CONTEXT_TITLE, A2_CONTEXT_TITLE },
    )

    // A1: reach the reader and wait until all three background refreshes are
    // actually in flight, then open the tools drawer and leave.
    await openA04Paper(page, A04_A_ID, A04_A_TITLE)
    await waitA04Reader(page, A04_A_TITLE)
    await poll(
      page,
      () => {
        const logs = window.__RD_TEST__?.snapshot().logs ?? []
        const started = ['summary.get', 'context.prepare', 'note.meta.get'].every((method) =>
          logs.some(
            (log) =>
              log.method === method && log.payload.id === 'paper-a' && log.finishedAt === undefined,
          ),
        )
        return started ? true : null
      },
      undefined,
      { message: 'A1 delayed summary/context/meta calls are in flight', timeout: 10000 },
    )
    await page.locator('button[title="笔记与摘要、只读笔记预览"]').click()
    await page.getByRole('menuitem', { name: '展开笔记与摘要', exact: true }).click()
    await backA04ToLibrary(page)

    // B intervenes and must be clean.
    await openA04Paper(page, A04_B_ID, A04_B_TITLE)
    await waitA04Reader(page, A04_B_TITLE)
    await backA04ToLibrary(page)

    // A2: its fast replies become the visible state.
    await openA04Paper(page, A04_A_ID, A04_A_TITLE)
    await waitA04Reader(page, A04_A_TITLE)
    const a2 = await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!snapshot) return null
        const summaries = snapshot.logs.filter(
          (log) => log.method === 'summary.get' && log.payload.id === 'paper-a',
        )
        const contexts = snapshot.logs.filter(
          (log) => log.method === 'context.prepare' && log.payload.id === 'paper-a',
        )
        const metas = snapshot.logs.filter(
          (log) => log.method === 'note.meta.get' && log.payload.id === 'paper-a',
        )
        if (summaries.length < 2 || contexts.length < 2 || metas.length < 2) return null
        if (
          summaries[1]?.finishedAt === undefined ||
          contexts[1]?.finishedAt === undefined ||
          metas[1]?.finishedAt === undefined
        ) {
          return null
        }
        const body = document.body.innerText
        const tags = document.querySelector('input[placeholder="逗号分隔，最多 5 个"]')
        if (!body.includes('A2_CURRENT_SUMMARY_5d1e')) return null
        if (!(tags instanceof HTMLInputElement) || tags.value !== 'a2-current-tag') return null
        return {
          a1Pending:
            summaries[0]?.finishedAt === undefined &&
            contexts[0]?.finishedAt === undefined &&
            metas[0]?.finishedAt === undefined,
        }
      },
      undefined,
      {
        message: 'A2 current summary/meta visible while A1 replies are still pending',
        timeout: 5000,
      },
    )
    assert.equal(a2.a1Pending, true, 'A1 background replies were genuinely still in flight')

    // Context status becomes visible through the chat dock header; opening it
    // after A2's preheat finishes must not start a duplicate that hides the
    // stale reply check.
    await page
      .locator('[data-rd-reader-topbar="reader"]')
      .getByRole('button', { name: '问 AI', exact: true })
      .click()
    await page.locator('[data-rd-chat]').waitFor({ state: 'visible', timeout: 10000 })
    await page.waitForTimeout(100)
    const beforeLate = await page.locator('[data-rd-chat]').innerText()
    assert.ok(beforeLate.includes('已读入全文 2 页'), 'A2 context status visible in chat dock')
    assert.ok(!beforeLate.includes('7 页'), 'A1 stale context status is not visible')

    // Let every delayed A1 reply land, then verify none changed A2's UI.
    await poll(
      page,
      () => {
        const logs = window.__RD_TEST__?.snapshot().logs ?? []
        for (const method of ['summary.get', 'context.prepare', 'note.meta.get']) {
          const first = logs.find((log) => log.method === method && log.payload.id === 'paper-a')
          if (!first || first.finishedAt === undefined) return null
        }
        return true
      },
      undefined,
      { message: 'all delayed A1 background replies have landed', timeout: 12000 },
    )
    await page.waitForTimeout(250)
    const afterLate = await page.evaluate(() => {
      const snapshot = window.__RD_TEST__.snapshot()
      const tags = document.querySelector('input[placeholder="逗号分隔，最多 5 个"]')
      const status = document.querySelector('[data-rd-chat] header, [data-rd-chat]')
      return {
        body: document.body.innerText,
        chat: document.querySelector('[data-rd-chat]')?.innerText ?? '',
        tags: tags instanceof HTMLInputElement ? tags.value : null,
        errors: snapshot.errors,
        statusText: status?.textContent ?? '',
      }
    })
    assert.ok(afterLate.body.includes('A2_CURRENT_SUMMARY_5d1e'), 'A2 summary is still shown')
    assert.ok(
      !afterLate.body.includes('A1_STALE_SUMMARY_4c0b'),
      'late A1 summary must not overwrite A2',
    )
    assert.equal(afterLate.tags, 'a2-current-tag', 'late A1 tags must not overwrite A2')
    assert.ok(!afterLate.body.includes('a1-stale-tag'), 'stale A1 tag never appears')
    assert.ok(
      afterLate.chat.includes('已读入全文 2 页'),
      'late A1 context must not overwrite A2 context status',
    )
    assert.ok(!afterLate.chat.includes('7 页'), 'stale A1 7-page context is absent')
    assert.ok(
      !afterLate.body.includes('A1_STALE_CONTEXT_TITLE_77aa'),
      'stale A1 context title never enters visible state',
    )
    assert.deepEqual(afterLate.errors, [], 'no in-page runtime errors')
  })
})

test('A04: a late A1 highlight list cannot overwrite reopened A2 highlights', async () => {
  await withPage('a04-a-b-a-stale-highlights', async (page) => {
    const A1_HIGHLIGHT = 'A1_STALE_HIGHLIGHT_marker_3e2f'
    const A2_HIGHLIGHT = 'A2_CURRENT_HIGHLIGHT_marker_6a9c'
    await gotoA04Library(page)
    await page.evaluate(
      ({ A1_HIGHLIGHT, A2_HIGHLIGHT }) => {
        const api = window.__RD_TEST__
        if (!api) throw new Error('missing test api')
        api.setDelay('paper.open', 'paper-a', 20)
        api.setDelay('paper.open', 'paper-b', 20)
        api.setDelay('paper.pdfChunk', 'paper-a', 40)
        api.setDelay('paper.pdfChunk', 'paper-b', 40)
        api.queue('highlight.list', 'paper-a', [
          {
            delay: 3200,
            value: [
              {
                id: 'hl-a1-stale',
                page: 1,
                quote: A1_HIGHLIGHT,
                storage: 'reference',
              },
            ],
          },
          {
            delay: 20,
            value: [
              {
                id: 'hl-a2-current',
                page: 1,
                quote: A2_HIGHLIGHT,
                storage: 'reference',
              },
            ],
          },
        ])
      },
      { A1_HIGHLIGHT, A2_HIGHLIGHT },
    )

    await openA04Paper(page, A04_A_ID, A04_A_TITLE)
    await waitA04Reader(page, A04_A_TITLE)
    // Expand the notes drawer while A1's highlight request is still pending.
    await page.locator('button[title="笔记与摘要、只读笔记预览"]').click()
    await page.getByRole('menuitem', { name: '展开笔记与摘要', exact: true }).click()
    await poll(
      page,
      () => {
        const logs = window.__RD_TEST__?.snapshot().logs ?? []
        const list = logs.find(
          (log) => log.method === 'highlight.list' && log.payload.id === 'paper-a',
        )
        return list !== undefined && list.finishedAt === undefined ? true : null
      },
      undefined,
      { message: 'A1 delayed highlight.list is in flight', timeout: 10000 },
    )
    await backA04ToLibrary(page)

    await openA04Paper(page, A04_B_ID, A04_B_TITLE)
    await waitA04Reader(page, A04_B_TITLE)
    await backA04ToLibrary(page)

    await openA04Paper(page, A04_A_ID, A04_A_TITLE)
    await poll(
      page,
      (currentMarker) => {
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!snapshot) return null
        const lists = snapshot.logs.filter(
          (log) => log.method === 'highlight.list' && log.payload.id === 'paper-a',
        )
        if (lists.length < 2 || lists[1]?.finishedAt === undefined) return null
        const items = [...document.querySelectorAll('[data-rd-highlight-jump]')].map((button) =>
          (button.textContent ?? '').trim(),
        )
        if (!items.some((text) => text.includes(currentMarker))) return null
        return { a1Pending: lists[0]?.finishedAt === undefined, items }
      },
      A2_HIGHLIGHT,
      { message: 'A2 current highlight is visible while A1 is still pending', timeout: 5000 },
    ).then((value) => {
      assert.equal(value.a1Pending, true, 'A1 highlight reply was still in flight')
    })

    await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!snapshot) return null
        const first = snapshot.logs.find(
          (log) => log.method === 'highlight.list' && log.payload.id === 'paper-a',
        )
        return first !== undefined && first.finishedAt !== undefined ? true : null
      },
      undefined,
      { message: 'A1 delayed highlight.list reply landed', timeout: 12000 },
    )
    await page.waitForTimeout(250)
    const afterLate = await page.evaluate(() => {
      const snapshot = window.__RD_TEST__.snapshot()
      return {
        body: document.body.innerText,
        items: [...document.querySelectorAll('[data-rd-highlight-jump]')].map((button) =>
          (button.textContent ?? '').trim(),
        ),
        errors: snapshot.errors,
        summaryCalls: snapshot.logs.filter(
          (log) => log.method === 'summary.get' && log.payload.id === 'paper-a',
        ).length,
      }
    })
    assert.equal(afterLate.items.length, 1, 'exactly A2 highlight remains in the list')
    assert.ok(
      afterLate.items[0]?.includes('A2_CURRENT_HIGHLIGHT_marker_6a9c'),
      'late A1 highlight did not replace A2',
    )
    assert.ok(!afterLate.body.includes('A1_STALE_HIGHLIGHT_marker_3e2f'))
    assert.equal(
      afterLate.summaryCalls,
      1,
      'late A1 openPaper stops after stale highlight and only A2 launches summary.get',
    )
    assert.deepEqual(afterLate.errors, [], 'no in-page runtime errors')
  })
})

test('A04: closing the AI dock preserves a pending question; leaving cancels the Host chat job', async () => {
  await withPage('a04-close-dock-vs-leave', async (page) => {
    await gotoA04Library(page)
    await page.evaluate(() => {
      const api = window.__RD_TEST__
      if (!api) throw new Error('missing test api')
      api.setDelay('paper.open', 'paper-a', 20)
      api.setDelay('paper.pdfChunk', 'paper-a', 40)
      api.setDelay('chat.poll', null, 2200)
    })
    await openA04Paper(page, A04_A_ID, A04_A_TITLE)
    await waitA04Reader(page, A04_A_TITLE)
    await waitA04PagePainted(page)
    await page
      .locator('[data-rd-reader-topbar="reader"]')
      .getByRole('button', { name: '问 AI', exact: true })
      .click()
    const dock = page.locator('[data-rd-chat]')
    await dock.waitFor({ state: 'visible', timeout: 10000 })
    await dock.locator('textarea').fill('A_PENDING_QUESTION_c31')
    await dock.getByRole('button', { name: '发送', exact: true }).click()
    const pollJob = await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!snapshot) return null
        const poll = snapshot.logs.find(
          (log) => log.method === 'chat.poll' && log.finishedAt === undefined,
        )
        if (!poll || typeof poll.payload.jobId !== 'string') return null
        const cancels = snapshot.logs.filter((log) => log.method === 'chat.cancel')
        return { jobId: poll.payload.jobId, cancels: cancels.length }
      },
      undefined,
      { message: 'A chat.poll is in flight while the answer is pending', timeout: 5000 },
    )
    assert.equal(pollJob.cancels, 0, 'no cancellation before closing the dock')

    // Hiding the dock is not stopping/cancelling the question.
    await dock.locator('button[aria-label="关闭 AI"]').click()
    await page.locator('[data-rd-chat]').waitFor({ state: 'detached', timeout: 5000 })
    assert.equal(
      await page.evaluate(
        () =>
          window.__RD_TEST__.snapshot().logs.filter((log) => log.method === 'chat.cancel').length,
      ),
      0,
      'closing the dock sends no chat.cancel',
    )
    await page
      .locator('[data-rd-reader-topbar="reader"]')
      .getByRole('button', { name: '问 AI', exact: true })
      .click()
    await dock.waitFor({ state: 'visible', timeout: 5000 })
    assert.ok(
      (await dock.innerText()).includes('A_PENDING_QUESTION_c31'),
      'reopening the dock still shows the pending question',
    )

    // Legitimately leaving for the library must invalidate and cancel.
    await backA04ToLibrary(page)
    const cancel = await poll(
      page,
      (jobId) => {
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!snapshot) return null
        const found = snapshot.logs.find(
          (log) => log.method === 'chat.cancel' && log.payload.jobId === jobId,
        )
        return found !== undefined && found.finishedAt !== undefined ? { seq: found.seq } : null
      },
      pollJob.jobId,
      { message: 'leaving the paper sends chat.cancel for the pending job', timeout: 5000 },
    )
    assert.ok(cancel.seq > 0)
    await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!snapshot) return null
        return snapshot.logs.some(
          (log) => log.method === 'chat.poll' && log.finishedAt !== undefined,
        )
          ? true
          : null
      },
      undefined,
      { message: 'the delayed poll reply eventually lands', timeout: 6000 },
    )
    await page.waitForTimeout(150)
    const settled = await page.evaluate(() => ({
      reader: document.querySelector('[data-rd-reader-back]') !== null,
      dock: document.querySelector('[data-rd-chat]') !== null,
      body: document.body.innerText,
      errors: window.__RD_TEST__.snapshot().errors,
    }))
    assert.equal(settled.reader, false, 'library stays open after the late poll')
    assert.equal(settled.dock, false, 'late poll does not reopen the dock')
    assert.ok(settled.body.includes('A04 Beta Paper — 快回包乙'), 'library remains visible')
    assert.deepEqual(settled.errors, [], 'no in-page runtime errors')
  })
})

// ---------------------------------------------------------------------------
// R05 thumbnail replay helpers (real Workbench + ThumbnailScheduler + drawer UI;
// `?thumbs=N` presents an N-page virtual book and mocks only renderThumbnails).
// ---------------------------------------------------------------------------
async function waitR05Workbench(page) {
  await poll(page, () => (window.__RD_TEST__?.snapshot().ready === true ? true : null), undefined, {
    message: 'R05 workbench ready',
    timeout: 15000,
  })
}

async function waitReaderAtPage(page, pageNumber, pageCount) {
  await poll(
    page,
    ({ pageNumber, pageCount }) => {
      const jump = document.querySelector('[data-rd-page-jump="1"]')
      const text = jump?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
      return text.includes(`第 ${pageNumber} / ${pageCount} 页`) ? true : null
    },
    { pageNumber, pageCount },
    { message: `reader is at page ${pageNumber} / ${pageCount}`, timeout: 20000 },
  )
}

async function readThumbState(page) {
  return await page.evaluate(() => {
    const snapshot = window.__RD_TEST__?.snapshot()
    const drawer = document.querySelector('[data-rd-thumbs="1"]')
    const imgs = [...document.querySelectorAll('[data-rd-thumbs="1"] img')].map((img) => ({
      alt: Number((img.getAttribute('alt') ?? '').replace(/\D/g, '')),
      src: img.getAttribute('src') ?? '',
    }))
    const items = [...document.querySelectorAll('[data-rd-thumbs="1"] [data-rd-thumb-page]')].map(
      (item) => ({
        page: Number(item.getAttribute('data-rd-thumb-page')),
        state: item.getAttribute('data-rd-thumb-state'),
      }),
    )
    const retry = drawer?.querySelector('[data-rd-thumbs-retry="1"]')
    return {
      calls: (snapshot?.thumbs.calls ?? []).map((call) => ({
        index: call.index,
        pages: [...call.pages],
        finished: call.finishedAt !== undefined,
        failed: call.failed === true,
      })),
      imgs,
      items,
      retry: retry === null || retry === undefined ? null : (retry.textContent ?? '').trim(),
      drawerText: drawer?.innerText ?? '',
      drawerOpen: drawer !== null,
      errors: snapshot?.errors ?? [],
    }
  })
}

const sortedNumbers = (values) => [...values].sort((a, b) => a - b)
const pageRange = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => from + index)

// ---------------------------------------------------------------------------
// R05 Test 16: a 100-page book resumed at page 80 — thumbnail batches start at
// the current page, grow outward, stop after a bounded number of batches, never
// re-queue evicted pages automatically, and a focus change reloads only the
// 24-page retention window around the new page.
// ---------------------------------------------------------------------------
test('R05: 100-page thumbnail drawer starts at page 80, stops in bounded batches and reloads only the new focus window', async () => {
  await withPage('r05-thumbnail-priority', async (page) => {
    await page.goto(`${origin}/workbench.html?thumbs=100&lastPage=80`, {
      waitUntil: 'domcontentloaded',
    })
    await waitR05Workbench(page)
    assert.equal(
      (await readThumbState(page)).calls.length,
      0,
      'no thumbnail batch before the drawer',
    )
    await page.locator('button[title="打开阅读器继续阅读"]').first().click()
    await waitReaderAtPage(page, 80, 100)
    assert.equal(
      (await readThumbState(page)).calls.length,
      0,
      'resuming the reader does not load thumbnails',
    )

    await page.locator('[data-rd-page-jump="1"]').click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-thumbs="1"]') !== null ? true : null),
      undefined,
      {
        message: 'thumbnail drawer opens at page 80',
        timeout: 5000,
      },
    )
    await poll(
      page,
      () => {
        const calls = window.__RD_TEST__?.snapshot().thumbs.calls ?? []
        return calls.length === 25 ? true : null
      },
      undefined,
      { message: '100 pages rendered in 25 four-page batches', timeout: 15000 },
    )
    // The drawer is an in-flow-width change: its anchor restore timers run up to
    // 700 ms. Wait until they are released before scrolling the reader ourselves.
    await page.waitForTimeout(900)
    const first = await readThumbState(page)
    assert.equal(first.calls.length, 25, 'finite: exactly 25 batches, no automatic 26th')
    assert.ok(
      first.calls.every((call) => call.finished && !call.failed),
      'all batches succeeded',
    )
    const pagesByCall = first.calls.map((call) => call.pages)
    assert.deepEqual(
      pagesByCall.slice(0, 3),
      [
        [80, 81, 79, 82],
        [78, 83, 77, 84],
        [76, 85, 75, 86],
      ],
      'first batches start at the current page and grow outward',
    )
    assert.deepEqual(pagesByCall[9], [62, 99, 61, 100])
    assert.deepEqual(pagesByCall[24], [4, 3, 2, 1])
    const flattened = pagesByCall.flat()
    assert.equal(flattened.length, 100, 'each page rendered exactly once')
    assert.deepEqual(
      sortedNumbers(flattened),
      pageRange(1, 100),
      'no page repeated and none missing',
    )
    // The 24 nearest pages to 80 stay cached (smaller page wins the distance-12 tie).
    assert.deepEqual(
      sortedNumbers(first.imgs.map((img) => img.alt)),
      pageRange(68, 91),
      'bounded cache keeps the 24 pages around 80',
    )
    assert.equal(first.items.length, 100, 'drawer still lists all 100 pages')
    assert.equal(first.items.find((item) => item.page === 68)?.state, 'loaded')
    assert.equal(
      first.items.find((item) => item.page === 92)?.state,
      'pending',
      'an evicted page stays a placeholder and is not queued again',
    )
    assert.equal(
      first.drawerText.includes('加载中'),
      false,
      'loading indicator cleared after the pass',
    )
    assert.equal(first.errors.length, 0, 'no in-page runtime errors so far')

    // Jump the real reader to page 20 (same effect as a fast page change): only the
    // 24 pages around the new focus may load again; the other 76 stay attempted.
    await page.evaluate(() => {
      const target = document.querySelector('[data-rd-page="20"]')
      const scroller = document.querySelector('[data-rd-scroll-root="page"]')
      if (target === null || scroller === null)
        throw new Error('missing page 20 wrapper / scroller')
      scroller.scrollTop +=
        target.getBoundingClientRect().top - scroller.getBoundingClientRect().top
    })
    await waitReaderAtPage(page, 20, 100)
    await poll(
      page,
      () => {
        const calls = window.__RD_TEST__?.snapshot().thumbs.calls ?? []
        return calls.length === 31 ? true : null
      },
      undefined,
      { message: 'focus change reloads a 24-page window around page 20', timeout: 15000 },
    )
    await page.waitForTimeout(500)
    const second = await readThumbState(page)
    assert.equal(
      second.calls.length,
      31,
      'exactly 6 more batches (24 pages); no document-wide refill',
    )
    assert.deepEqual(
      second.calls.slice(25).map((call) => call.pages),
      [
        [20, 21, 19, 22],
        [18, 23, 17, 24],
        [16, 25, 15, 26],
        [14, 27, 13, 28],
        [12, 29, 11, 30],
        [10, 31, 9, 8],
      ],
    )
    assert.deepEqual(
      sortedNumbers(second.imgs.map((img) => img.alt)),
      pageRange(8, 31),
      'cache now holds the 24 pages around page 20',
    )
    assert.equal(second.items.find((item) => item.page === 7)?.state, 'pending')
    assert.equal(second.items.find((item) => item.page === 32)?.state, 'pending')
    assert.deepEqual(second.errors, [], 'no in-page runtime errors')
  })
})

// ---------------------------------------------------------------------------
// R05 Test 17: closing the drawer while a batch is in flight cancels that
// generation (its late result is discarded, no next batch is issued) and
// reopening starts a fresh generation from the current page.
// ---------------------------------------------------------------------------
test('R05: closing the drawer cancels the in-flight batch and reopening starts a fresh generation', async () => {
  await withPage('r05-thumbnail-cancel-reopen', async (page) => {
    await page.goto(`${origin}/workbench.html?thumbs=100&lastPage=80&thumbsDelay=150,150,800,500`, {
      waitUntil: 'domcontentloaded',
    })
    await waitR05Workbench(page)
    await page.locator('button[title="打开阅读器继续阅读"]').first().click()
    await waitReaderAtPage(page, 80, 100)
    await page.locator('[data-rd-page-jump="1"]').click()
    await poll(
      page,
      () => {
        const calls = window.__RD_TEST__?.snapshot().thumbs.calls ?? []
        return calls.length === 3 ? true : null
      },
      undefined,
      { message: 'third thumbnail batch is in flight', timeout: 8000 },
    )
    const beforeClose = await readThumbState(page)
    assert.equal(
      beforeClose.calls[2].finished,
      false,
      'third batch is still rendering when the drawer closes',
    )
    assert.equal(beforeClose.imgs.length, 8, 'first two batches (8 pages) are already shown')

    await page.locator('[data-rd-thumbs-close="1"]').click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-thumbs="1"]') === null ? true : null),
      undefined,
      {
        message: 'drawer closes',
        timeout: 5000,
      },
    )
    await page.waitForTimeout(1200) // longer than the 800 ms in-flight batch
    const closed = await readThumbState(page)
    assert.equal(closed.calls.length, 3, 'no further batch was issued after closing')
    assert.equal(
      closed.calls[2].finished,
      true,
      'the in-flight render finished, its result was discarded',
    )
    assert.equal(closed.drawerOpen, false)

    // Reopen: a new generation starts at the current page again. The cancelled
    // generation's third batch (pages 76/85/75/86) must never reach the drawer.
    await page.locator('[data-rd-page-jump="1"]').click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-thumbs="1"]') !== null ? true : null),
      undefined,
      {
        message: 'drawer reopens',
        timeout: 5000,
      },
    )
    const reopened = await readThumbState(page)
    assert.deepEqual(
      sortedNumbers(reopened.imgs.map((img) => img.alt)),
      [77, 78, 79, 80, 81, 82, 83, 84],
      'retained bitmaps from the previous generation stay visible until replaced',
    )
    assert.ok(
      reopened.imgs.every((img) => /c[12]p/.test(img.src)),
      'no bitmap from the cancelled third batch is shown',
    )
    await poll(
      page,
      () => {
        const calls = window.__RD_TEST__?.snapshot().thumbs.calls ?? []
        return calls.length === 4 ? true : null
      },
      undefined,
      { message: 'new generation issues its first batch', timeout: 5000 },
    )
    const fourth = (await readThumbState(page)).calls[3]
    assert.deepEqual(
      fourth.pages,
      [80, 81, 79, 82],
      'new generation queues from the focus page again',
    )
    await page.waitForTimeout(150)
    const mid = await readThumbState(page)
    assert.equal(
      mid.calls.length,
      4,
      'the 500 ms batch is still in flight; no duplicate request for its pages',
    )
    await poll(
      page,
      () => {
        const calls = window.__RD_TEST__?.snapshot().thumbs.calls ?? []
        return calls.length === 5 ? true : null
      },
      undefined,
      { message: 'new generation continues with the next batch', timeout: 8000 },
    )
    assert.deepEqual((await readThumbState(page)).calls[4].pages, [78, 83, 77, 84])
    await poll(
      page,
      () => {
        const calls = window.__RD_TEST__?.snapshot().thumbs.calls ?? []
        return calls.length === 6 ? true : null
      },
      undefined,
      { message: 'second new-generation batch commits', timeout: 8000 },
    )
    const fifth = await readThumbState(page)
    assert.equal(fifth.imgs.length, 8)
    assert.ok(
      fifth.imgs.every((img) => /c[45]p/.test(img.src)),
      'drawer shows only bitmaps produced by the new generation',
    )
    assert.ok(
      fifth.imgs.every((img) => !img.src.includes('c3p')),
      'the cancelled generation result never reached the drawer',
    )
    assert.deepEqual(fifth.errors, [])
  })
})

// ---------------------------------------------------------------------------
// R05 Test 18: switching papers (A → library → B) cancels A's thumbnail
// generation, issues no more batches for A, and B starts clean from its own
// current page without inheriting A's in-flight result.
// ---------------------------------------------------------------------------
test('R05: switching papers cancels the old thumbnail generation and the new paper starts clean at its page 80', async () => {
  await withPage('r05-thumbnail-paper-switch', async (page) => {
    await page.goto(
      `${origin}/workbench.html?a04=1&thumbs=100&lastPage=80&thumbsDelay=300,300,300,600,300`,
      { waitUntil: 'domcontentloaded' },
    )
    await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        return snapshot?.ready === true &&
          document.getElementById('lib-row-paper-a') !== null &&
          document.getElementById('lib-row-paper-b') !== null
          ? true
          : null
      },
      undefined,
      { message: 'A04 two-paper library loaded for R05 replay', timeout: 15000 },
    )
    await openA04Paper(page, A04_A_ID, A04_A_TITLE)
    await waitA04Reader(page, A04_A_TITLE)
    await waitReaderAtPage(page, 80, 100)
    await page.locator('[data-rd-page-jump="1"]').click()
    await poll(
      page,
      () => {
        const calls = window.__RD_TEST__?.snapshot().thumbs.calls ?? []
        return calls.length === 3 ? true : null
      },
      undefined,
      { message: 'paper A drawer is on its third batch', timeout: 10000 },
    )
    const duringA = await readThumbState(page)
    assert.equal(duringA.calls[2].finished, false, 'A third batch is in flight when leaving')

    await backA04ToLibrary(page)
    await page.waitForTimeout(900) // the in-flight A batch resolves while A's scheduler is cancelled
    const afterBack = await readThumbState(page)
    assert.equal(afterBack.calls.length, 3, 'leaving the paper issues no further thumbnail batch')
    assert.equal(afterBack.drawerOpen, false, 'drawer closes with the paper')

    await openA04Paper(page, A04_B_ID, A04_B_TITLE)
    await waitA04Reader(page, A04_B_TITLE)
    await waitReaderAtPage(page, 80, 100)
    assert.equal(
      (await readThumbState(page)).calls.length,
      3,
      'opening paper B reuses no paper A thumbnail work',
    )
    await page.locator('[data-rd-page-jump="1"]').click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-thumbs="1"]') !== null ? true : null),
      undefined,
      {
        message: 'paper B drawer opens',
        timeout: 5000,
      },
    )
    const opened = await readThumbState(page)
    assert.equal(
      opened.imgs.length,
      0,
      'paper B shows no thumbnails before its own first batch lands',
    )
    await poll(
      page,
      () => {
        const calls = window.__RD_TEST__?.snapshot().thumbs.calls ?? []
        return calls.length === 4 ? true : null
      },
      undefined,
      { message: 'paper B issues its first batch', timeout: 5000 },
    )
    const firstOfB = (await readThumbState(page)).calls[3]
    assert.equal(firstOfB.index, 4)
    assert.deepEqual(firstOfB.pages, [80, 81, 79, 82], 'paper B queues from its own focus page')
    await page.waitForTimeout(200)
    const stillWaiting = await readThumbState(page)
    assert.equal(stillWaiting.imgs.length, 0, 'first B batch (600 ms) is still in flight')
    assert.equal(stillWaiting.calls.length, 4, 'no duplicate batch while B renders')
    await poll(
      page,
      () => {
        const calls = window.__RD_TEST__?.snapshot().thumbs.calls ?? []
        return calls.length === 5 ? true : null
      },
      undefined,
      { message: 'paper B first commit lands and the next batch starts', timeout: 8000 },
    )
    const committed = await readThumbState(page)
    assert.deepEqual(
      sortedNumbers(committed.imgs.map((img) => img.alt)),
      [79, 80, 81, 82],
      'B drawer shows only its own first batch',
    )
    assert.ok(
      committed.imgs.every((img) => img.src.includes('c4p')),
      'paper B thumbnails come from B batches only (no A-generation bitmap leaks in)',
    )
    assert.ok(committed.imgs.every((img) => /c[123]p/.test(img.src) === false))
    assert.deepEqual(committed.errors, [])
  })
})

// ---------------------------------------------------------------------------
// R05 Test 19: one failed batch only marks its own pages (the loop continues);
// failed placeholders can be retried individually and the drawer action retries
// exactly the remaining failed pages.
// ---------------------------------------------------------------------------
test('R05: a failed thumbnail batch only marks its own pages; the rest continue and failures retry explicitly', async () => {
  await withPage('r05-thumbnail-failure-retry', async (page) => {
    await page.goto(`${origin}/workbench.html?thumbs=100&lastPage=80&thumbsDelay=15&thumbsFail=2`, {
      waitUntil: 'domcontentloaded',
    })
    await waitR05Workbench(page)
    await page.locator('button[title="打开阅读器继续阅读"]').first().click()
    await waitReaderAtPage(page, 80, 100)
    await page.locator('[data-rd-page-jump="1"]').click()
    await poll(
      page,
      () => {
        const calls = window.__RD_TEST__?.snapshot().thumbs.calls ?? []
        return calls.length === 25 ? true : null
      },
      undefined,
      { message: 'all batches attempted despite one failure', timeout: 15000 },
    )
    await page.waitForTimeout(500)
    const failedPass = await readThumbState(page)
    assert.equal(failedPass.calls.length, 25, 'the loop continued after the failed second batch')
    assert.equal(failedPass.calls[1].failed, true, 'second batch failed')
    assert.deepEqual(failedPass.calls[1].pages, [78, 83, 77, 84])
    assert.deepEqual(
      failedPass.calls[2].pages,
      [76, 85, 75, 86],
      'next batch is dispatched right after the failure',
    )
    const renderedPages = failedPass.calls
      .filter((call) => !call.failed)
      .flatMap((call) => call.pages)
    assert.equal(renderedPages.length, 96, '96 pages rendered; only the failed batch is missing')
    assert.equal(new Set(renderedPages).size, 96, 'no successful page is rendered twice')
    assert.deepEqual(
      sortedNumbers(
        failedPass.items.filter((item) => item.state === 'failed').map((item) => item.page),
      ),
      [77, 78, 83, 84],
    )
    assert.equal(failedPass.retry, '重试失败的 4 页')
    assert.deepEqual(
      sortedNumbers(failedPass.imgs.map((img) => img.alt)),
      [
        66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 79, 80, 81, 82, 85, 86, 87, 88, 89, 90, 91, 92,
        93,
      ],
      'failed pages do not appear in the cache; the 24 nearest rendered pages take their slots',
    )
    assert.ok((await page.locator('[data-rd-thumb-page="77"]').innerText()).includes('加载失败'))

    // Clicking a failed placeholder retries only that page.
    await page.locator('[data-rd-thumb-page="77"]').click()
    await poll(
      page,
      () => {
        const calls = window.__RD_TEST__?.snapshot().thumbs.calls ?? []
        return calls.length === 26 ? true : null
      },
      undefined,
      { message: 'failed placeholder retries its page', timeout: 5000 },
    )
    await page.waitForTimeout(300)
    const oneRetried = await readThumbState(page)
    assert.deepEqual(oneRetried.calls[25].pages, [77], 'only the clicked failed page is requested')
    assert.deepEqual(
      sortedNumbers(
        oneRetried.items.filter((item) => item.state === 'failed').map((item) => item.page),
      ),
      [78, 83, 84],
    )
    assert.deepEqual(
      sortedNumbers(oneRetried.imgs.map((img) => img.alt)),
      [
        67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 79, 80, 81, 82, 85, 86, 87, 88, 89, 90, 91, 92,
        93,
      ],
      'the retried page joins the cache and displaces the farthest retained page',
    )
    assert.equal(oneRetried.retry, '重试失败的 3 页')

    // The drawer action retries exactly the remaining failed pages, in priority order.
    await page.locator('[data-rd-thumbs-retry="1"]').click()
    await poll(
      page,
      () => {
        const calls = window.__RD_TEST__?.snapshot().thumbs.calls ?? []
        return calls.length === 27 ? true : null
      },
      undefined,
      { message: 'retry action loads the remaining failed pages', timeout: 5000 },
    )
    await page.waitForTimeout(500)
    const repaired = await readThumbState(page)
    assert.equal(repaired.calls.length, 27, 'no extra batch after the retries completed')
    assert.deepEqual(repaired.calls[26].pages, [78, 83, 84])
    assert.deepEqual(sortedNumbers(repaired.imgs.map((img) => img.alt)), pageRange(68, 91))
    assert.equal(repaired.items.filter((item) => item.state === 'failed').length, 0)
    assert.equal(repaired.retry, null, 'retry action disappears once nothing failed')
    assert.equal(repaired.imgs.length, 24)
    assert.deepEqual(repaired.errors, [])
  })
})

// ---------------------------------------------------------------------------
// R01/R02 replay helpers (real Workbench + real PDF.js, two-page fixture).
// ---------------------------------------------------------------------------
async function openR01Reader(page, query = '') {
  await page.goto(`${origin}/workbench.html${query}`, { waitUntil: 'domcontentloaded' })
  await poll(page, () => (window.__RD_TEST__?.snapshot().ready === true ? true : null), undefined, {
    message: 'R01/R02 workbench ready',
    timeout: 15000,
  })
  await page.locator('button[title="打开阅读器继续阅读"]').first().click()
  await poll(
    page,
    () =>
      document.querySelector('[data-rd-reader-back]') !== null &&
      document.querySelector('[data-rd-page="1"] canvas[data-painted="1"]') !== null
        ? true
        : null,
    undefined,
    { message: 'fixture reader painted page 1', timeout: 30000 },
  )
}

async function scrollR01To(page, pageNumber, fraction) {
  await page.evaluate(
    ({ pageNumber, fraction }) => {
      const scroller = document.querySelector('[data-rd-scroll-root="page"]')
      const wrapper = document.querySelector(`[data-rd-page="${pageNumber}"]`)
      if (!(scroller instanceof HTMLElement) || !(wrapper instanceof HTMLElement)) {
        throw new Error('missing reader geometry')
      }
      const rect = wrapper.getBoundingClientRect()
      const offset =
        scroller.scrollTop +
        rect.top -
        scroller.getBoundingClientRect().top +
        fraction * rect.height
      scroller.scrollTop = Math.max(0, offset)
    },
    { pageNumber, fraction },
  )
}

async function waitR01AtPage(page, pageNumber) {
  await poll(
    page,
    (pageNumber) => {
      const jump = document.querySelector('[data-rd-page-jump="1"]')
      const text = (jump?.textContent ?? '').replace(/\s+/g, ' ').trim()
      return new RegExp(`第 ${pageNumber} / \\d+ 页`).test(text) ? true : null
    },
    pageNumber,
    { message: `reader reports page ${pageNumber}`, timeout: 8000 },
  )
}

async function waitR01PagePainted(page, pageNumber) {
  await poll(
    page,
    (pageNumber) =>
      document.querySelector(`[data-rd-page="${pageNumber}"] canvas[data-painted="1"]`) !== null
        ? true
        : null,
    pageNumber,
    { message: `page ${pageNumber} painted`, timeout: 30000 },
  )
}

async function measureR01Anchor(page, pageNumber) {
  return await page.evaluate((pageNumber) => {
    const scroller = document.querySelector('[data-rd-scroll-root="page"]')
    const wrapper = document.querySelector(`[data-rd-page="${pageNumber}"]`)
    if (!(scroller instanceof HTMLElement) || !(wrapper instanceof HTMLElement)) {
      throw new Error('missing anchor geometry')
    }
    const rect = wrapper.getBoundingClientRect()
    const px = scroller.getBoundingClientRect().top + 8 - rect.top
    const jump = document.querySelector('[data-rd-page-jump="1"]')?.textContent ?? ''
    return {
      offset: px / Math.max(1, rect.height),
      px,
      height: rect.height,
      scrollTop: scroller.scrollTop,
      currentPage: Number((jump.match(/第\s*(\d+)\s*\//) ?? [])[1] ?? 0),
    }
  }, pageNumber)
}

/** Sample the anchor once per painted frame (rAF + timer) for `durationMs`. */
async function startR01Sampler(page, pageNumber, durationMs) {
  await page.evaluate(
    ({ pageNumber, durationMs }) => {
      const scroller = document.querySelector('[data-rd-scroll-root="page"]')
      const wrapper = document.querySelector(`[data-rd-page="${pageNumber}"]`)
      if (!(scroller instanceof HTMLElement) || !(wrapper instanceof HTMLElement)) {
        throw new Error('missing sampler geometry')
      }
      const state = { samples: [], done: false }
      window.__RD_R01_SAMPLER__ = state
      const startedAt = performance.now()
      const measure = () => {
        const px = scroller.getBoundingClientRect().top + 8 - wrapper.getBoundingClientRect().top
        const height = wrapper.getBoundingClientRect().height
        state.samples.push({
          t: performance.now() - startedAt,
          offset: px / Math.max(1, height),
          px,
          height,
          scrollTop: scroller.scrollTop,
        })
        if (performance.now() - startedAt >= durationMs) state.done = true
      }
      const tick = () => {
        // Measure in a timer after this frame's paint so pre-paint restore rAF
        // ordering is not counted as a visible drift.
        window.setTimeout(() => {
          measure()
          if (!state.done) window.requestAnimationFrame(tick)
        }, 0)
      }
      window.requestAnimationFrame(tick)
    },
    { pageNumber, durationMs },
  )
}

async function collectR01Sampler(page) {
  return await poll(
    page,
    () => {
      const state = window.__RD_R01_SAMPLER__
      return state?.done ? state.samples : null
    },
    undefined,
    { message: 'R01 anchor sampler finished', timeout: 15000 },
  )
}

/**
 * Drift of the anchor from its baseline for samples at/after `fromMs`.
 * mode 'fraction': px error of the same page fraction (correct across re-scaling).
 * mode 'px': absolute px from the page top (correct when the anchor row itself grows).
 */
function r01Drifts(samples, baseline, fromMs, mode, tolerance) {
  let max = 0
  let bad = 0
  let count = 0
  let last = 0
  for (const sample of samples) {
    if (sample.t < fromMs) continue
    const drift =
      mode === 'px'
        ? Math.abs(sample.px - baseline)
        : Math.abs(sample.offset - baseline) * sample.height
    max = Math.max(max, drift)
    last = drift
    count += 1
    if (drift > tolerance) bad += 1
  }
  return { max, bad, count, last }
}

/** Condensed frame trace for assertion messages: t:px/height:fraction:scrollTop. */
function r01Trace(samples) {
  const step = Math.max(1, Math.floor(samples.length / 14))
  return samples
    .filter((_, index) => index % step === 0)
    .map(
      (sample) =>
        `${sample.t.toFixed(0)}:${sample.px.toFixed(0)}/${sample.height.toFixed(0)}:${sample.offset.toFixed(3)}:${sample.scrollTop.toFixed(0)}`,
    )
    .join(' ')
}

// ---------------------------------------------------------------------------
// R01 Test: viewport resize AND outer panel width changes (DSH sidebar style)
// keep the text at the pane top; no transition page is persisted.
// ---------------------------------------------------------------------------
test('R01: viewport and outer-container width changes keep the page-2 reading anchor', async () => {
  await withPage('r01-width-change-anchor', async (page) => {
    await openR01Reader(page)
    // 20% of the last page: this stays inside the scrollable range at the
    // narrowest width too (a deeper position on the last page would be
    // clamped by the browser's maximum scrollTop after narrowing).
    await scrollR01To(page, 2, 0.2)
    await waitR01AtPage(page, 2)
    await waitR01PagePainted(page, 2)
    await page.waitForTimeout(800) // pending last-page save (600 ms) flushes before counting
    const baseline = await measureR01Anchor(page, 2)
    assert.ok(
      baseline.offset > 0.18 && baseline.offset < 0.24,
      `starts in page 2 (${baseline.offset.toFixed(3)})`,
    )
    assert.equal(baseline.currentPage, 2)
    const logAfterSettle = await page.evaluate(() => window.__RD_TEST__.snapshot().logs.length)

    // (a) real viewport resize 1440 → 1100 CSS px: pages shrink, anchor keeps its fraction.
    await startR01Sampler(page, 2, 1500)
    await page.setViewportSize({ width: 1100, height: 1000 })
    let samples = await collectR01Sampler(page)
    let drift = r01Drifts(samples, baseline.offset, 120, 'fraction', 5)
    let after = await measureR01Anchor(page, 2)
    assert.equal(after.currentPage, 2, 'still on page 2 after narrowing the viewport')
    assert.ok(
      Math.abs(after.offset - baseline.offset) < 0.005,
      `viewport resize keeps the anchor fraction (${baseline.offset.toFixed(4)} → ${after.offset.toFixed(4)})`,
    )
    assert.ok(
      drift.bad <= 3 && drift.last <= 5,
      `no sustained drift after viewport resize (bad=${drift.bad}/${drift.count}, max=${drift.max.toFixed(1)}px, last=${drift.last.toFixed(1)}px)`,
    )
    assert.ok(Math.abs(after.height - baseline.height) > 50, 'pages really re-scaled')

    // (b) DSH-sidebar style change without a window resize: the workbench panel
    // narrows from its full 1100 px to 960 px; the pane ResizeObserver must anchor.
    const beforeNarrow = await measureR01Anchor(page, 2)
    await startR01Sampler(page, 2, 1500)
    await page.evaluate(() => {
      const root = document.getElementById('wb-root')
      if (!(root instanceof HTMLElement)) throw new Error('missing wb-root')
      root.style.width = '960px'
    })
    samples = await collectR01Sampler(page)
    drift = r01Drifts(samples, beforeNarrow.offset, 120, 'fraction', 5)
    after = await measureR01Anchor(page, 2)
    assert.ok(
      Math.abs(after.height - beforeNarrow.height) > 30,
      'outer-container resize really reflowed the pages',
    )
    assert.equal(after.currentPage, 2, 'still on page 2 after narrowing the outer panel')
    assert.ok(
      Math.abs(after.offset - beforeNarrow.offset) < 0.005,
      `outer-container resize keeps the anchor fraction (${beforeNarrow.offset.toFixed(4)} → ${after.offset.toFixed(4)}; trace ${r01Trace(samples)})`,
    )
    assert.ok(
      drift.bad <= 3 && drift.last <= 5,
      `no sustained drift after outer-container resize (bad=${drift.bad}/${drift.count}, max=${drift.max.toFixed(1)}px, last=${drift.last.toFixed(1)}px; trace ${r01Trace(samples)})`,
    )

    // (c) widening the outer panel back keeps the anchor as well.
    const beforeWiden = await measureR01Anchor(page, 2)
    await startR01Sampler(page, 2, 1500)
    await page.evaluate(() => {
      const root = document.getElementById('wb-root')
      if (root instanceof HTMLElement) root.style.width = '100%'
    })
    samples = await collectR01Sampler(page)
    drift = r01Drifts(samples, beforeWiden.offset, 120, 'fraction', 5)
    after = await measureR01Anchor(page, 2)
    assert.equal(after.currentPage, 2)
    assert.ok(
      Math.abs(after.offset - beforeWiden.offset) < 0.005,
      `widening back keeps the anchor fraction (${beforeWiden.offset.toFixed(4)} → ${after.offset.toFixed(4)}; trace ${r01Trace(samples)})`,
    )
    assert.ok(
      drift.bad <= 3 && drift.last <= 5,
      `no sustained drift after widening back (bad=${drift.bad}/${drift.count}, max=${drift.max.toFixed(1)}px, last=${drift.last.toFixed(1)}px; trace ${r01Trace(samples)})`,
    )

    // No transition page was persisted during any of the three resizes.
    const saved = await page.evaluate(
      (from) =>
        window.__RD_TEST__
          .snapshot()
          .logs.slice(from)
          .filter((log) => log.method === 'paper.lastPage.set')
          .map((log) => log.payload.page),
      logAfterSettle,
    )
    assert.ok(
      saved.every((pageNumber) => pageNumber === 2),
      `only the reading page (2) may be saved across reflows: ${JSON.stringify(saved)}`,
    )
  })
})

// ---------------------------------------------------------------------------
// R01 Test: Escape closes the in-flow thumbnail rail and restores/keeps the
// anchored paragraph (the Esc path used to bypass captureLayoutTransition).
// ---------------------------------------------------------------------------
test('R01: Escape closes the in-flow thumbnail rail without losing the reading anchor', async () => {
  await withPage('r01-escape-thumbnail-rail', async (page) => {
    await openR01Reader(page)
    await scrollR01To(page, 2, 0.35)
    await waitR01AtPage(page, 2)
    await waitR01PagePainted(page, 2)
    await page.waitForTimeout(400)
    const baseline = await measureR01Anchor(page, 2)

    await page.locator('[data-rd-page-jump="1"]').click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-thumbs="1"]') !== null ? true : null),
      undefined,
      {
        message: 'thumbnail rail opens',
        timeout: 5000,
      },
    )
    await page.waitForTimeout(1000) // 700 ms anchor timeline + settle
    const opened = await measureR01Anchor(page, 2)
    assert.ok(
      opened.height < baseline.height - 50,
      'the rail reserves in-flow width, so the pages really reflowed narrower',
    )
    assert.ok(
      Math.abs(opened.offset - baseline.offset) < 0.005,
      `opening the rail keeps the anchor fraction (${baseline.offset.toFixed(4)} → ${opened.offset.toFixed(4)})`,
    )

    await startR01Sampler(page, 2, 1500)
    await page.keyboard.press('Escape')
    await poll(
      page,
      () => (document.querySelector('[data-rd-thumbs="1"]') === null ? true : null),
      undefined,
      {
        message: 'Escape closes the thumbnail rail',
        timeout: 5000,
      },
    )
    const samples = await collectR01Sampler(page)
    const after = await measureR01Anchor(page, 2)
    const drift = r01Drifts(samples, opened.offset, 120, 'fraction', 5)
    assert.equal(after.currentPage, 2, 'still reading page 2 after closing the rail')
    assert.ok(
      Math.abs(after.offset - opened.offset) < 0.005,
      `Escape close keeps the anchor fraction (${opened.offset.toFixed(4)} → ${after.offset.toFixed(4)})`,
    )
    assert.ok(
      drift.bad <= 3 && drift.last <= 5,
      `no sustained drift after the Escape close (bad=${drift.bad}/${drift.count}, max=${drift.max.toFixed(1)}px, last=${drift.last.toFixed(1)}px)`,
    )
  })
})

// ---------------------------------------------------------------------------
// R01 Test: intentional reader input (wheel) during a layout transition takes
// ownership immediately; the pending anchored write-backs must not pull back.
// ---------------------------------------------------------------------------
test('R01: a wheel gesture during a layout transition takes over and cancels pending restores', async () => {
  await withPage('r01-wheel-takeover', async (page) => {
    await openR01Reader(page)
    await scrollR01To(page, 2, 0.3)
    await waitR01AtPage(page, 2)
    await waitR01PagePainted(page, 2)
    await page.waitForTimeout(400)
    const baseline = await measureR01Anchor(page, 2)

    // Opening the rail starts an anchored restore (timers at 120/320/700 ms).
    await page.locator('[data-rd-page-jump="1"]').click()
    // Wait until the reflow itself settled, but stay inside the restore timeline
    // (the 320/700 ms write-backs are still pending).
    await page.waitForTimeout(220)
    const anchoredBeforeWheel = await measureR01Anchor(page, 2)
    assert.ok(
      Math.abs(anchoredBeforeWheel.offset - baseline.offset) < 0.008,
      `opening the rail already restored the anchor (${baseline.offset.toFixed(4)} → ${anchoredBeforeWheel.offset.toFixed(4)})`,
    )
    const wheel = await page.evaluate(() => {
      const scroller = document.querySelector('[data-rd-scroll-root="page"]')
      if (!(scroller instanceof HTMLElement)) throw new Error('missing scroll root')
      // A deliberate wheel gesture is reader input; it precedes the browser scroll.
      const before = scroller.scrollTop
      window.dispatchEvent(new WheelEvent('wheel', { deltaY: -480, bubbles: true }))
      scroller.scrollTop -= 480
      return { before, set: scroller.scrollTop }
    })
    await page.evaluate(() => {
      const scroller = document.querySelector('[data-rd-scroll-root="page"]')
      const state = { samples: [], done: false }
      window.__RD_R01_WHEEL__ = state
      const startedAt = performance.now()
      const tick = () => {
        state.samples.push({
          t: Math.round(performance.now() - startedAt),
          top: Math.round(scroller.scrollTop),
        })
        if (performance.now() - startedAt > 1150) state.done = true
        else requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    await page.waitForTimeout(1200)
    const series = await page.evaluate(() => window.__RD_R01_WHEEL__.samples ?? [])
    const changes = series
      .filter((sample, index) => index === 0 || sample.top !== series[index - 1].top)
      .map((sample) => `${sample.t}:${sample.top}`)
      .join(' ')
    const after = await measureR01Anchor(page, 2)
    assert.ok(
      Math.abs(after.scrollTop - wheel.set) <= 2,
      `user scroll is never pulled back to the pre-gesture anchor (set ${wheel.set.toFixed(1)}, now ${after.scrollTop.toFixed(1)}; timeline ${changes})`,
    )
    assert.ok(
      wheel.before - wheel.set >= 479,
      `the deliberate wheel gesture moved the viewport itself (${wheel.before.toFixed(1)} → ${wheel.set.toFixed(1)})`,
    )
    assert.equal(after.currentPage, 2, 'the reader still reports page 2 after the takeover scroll')
  })
})

// Content-position drift: the same text stays under the pane top if EITHER its
// pixel distance from the page top is unchanged (anchor row grew) OR its page
// fraction is unchanged (a row above grew / the page re-scaled).
function r01ContentDrifts(samples, baseline, fromMs, tolerance) {
  let max = 0
  let bad = 0
  let count = 0
  let last = 0
  for (const sample of samples) {
    if (sample.t < fromMs) continue
    const drift = Math.min(
      Math.abs(sample.px - baseline.px),
      Math.abs(sample.offset - baseline.offset) * sample.height,
    )
    max = Math.max(max, drift)
    last = drift
    count += 1
    if (drift > tolerance) bad += 1
  }
  return { max, bad, count, last }
}

// ---------------------------------------------------------------------------
// R01 Test: the translated right-hand page grows asynchronously (much taller
// than the source slot) while the 对照 restore transaction is still running.
// The content at the pane top must not jump when the anchor row grows.
// ---------------------------------------------------------------------------
test('R01: async translated-page growth does not jump the anchor row during the restore', async () => {
  await withPage('r01-inline-growth-anchor-row', async (page) => {
    await openR01Reader(page, '?tallMirror=1&delay=translate.attempt:450')
    await scrollR01To(page, 2, 0.42)
    await waitR01AtPage(page, 2)
    await waitR01PagePainted(page, 2)
    await page.waitForTimeout(300)
    const beforeInline = await measureR01Anchor(page, 2)
    assert.ok(
      beforeInline.offset > 0.4 && beforeInline.offset < 0.46,
      `starts in single-column page 2 (${beforeInline.offset.toFixed(3)})`,
    )

    await page
      .locator('[data-rd-reader-topbar="reader"]')
      .getByRole('button', { name: '中英对照', exact: true })
      .click()
    // Trace every frame for 1.9 s: wait until the two-column scale is applied
    // and the anchored restore has put the same page-2 fraction back at the
    // pane top (the 对照 transaction is still running), then measure the px
    // position of that anchor while the translated right page grows far taller.
    const trace = await page.evaluate(
      (fraction) =>
        new Promise((resolve) => {
          const scroller = document.querySelector('[data-rd-scroll-root="page"]')
          const startedAt = performance.now()
          const samples = []
          const tick = () => {
            const wrapper = document.querySelector('[data-rd-page="2"]')
            const paneMode = document
              .querySelector('.rd-reader-pane')
              ?.getAttribute('data-rd-inline-view-mode')
            if (scroller instanceof HTMLElement && wrapper instanceof HTMLElement) {
              const rect = wrapper.getBoundingClientRect()
              const px = scroller.getBoundingClientRect().top + 8 - rect.top
              samples.push({
                t: Math.round(performance.now() - startedAt),
                px,
                height: rect.height,
                offset: px / Math.max(1, rect.height),
                mode: paneMode ?? '',
              })
            }
            if (performance.now() - startedAt >= 1900) {
              resolve({ fraction, samples })
              return
            }
            window.requestAnimationFrame(tick)
          }
          window.requestAnimationFrame(tick)
        }),
      beforeInline.offset,
    )
    const bilingual = trace.samples.filter((sample) => sample.mode === 'bilingual')
    assert.ok(bilingual.length > 30, `traced the bilingual frames (${bilingual.length})`)
    // Two-column source slot height before the translated right page arrives.
    // (At this height the document is too short to put 42% of the LAST page at
    // the pane top, so the pre-growth restore is clamped by the browser; once
    // the right page grows taller the pending restore can place the anchor.)
    const twoColumnHeight = bilingual[0].height
    assert.ok(
      twoColumnHeight < beforeInline.height * 0.7,
      `对照 really re-scaled page 2 to two columns (${beforeInline.height.toFixed(0)} → ${twoColumnHeight.toFixed(0)}px)`,
    )
    const growIndex = bilingual.findIndex((sample) => sample.height > twoColumnHeight * 1.15)
    const after = await measureR01Anchor(page, 2)
    assert.ok(
      growIndex >= 0,
      `the translated page really grew taller (${twoColumnHeight.toFixed(0)} → ${after.height.toFixed(0)}px)`,
    )
    const growth = bilingual[growIndex]
    // The anchored restore must keep the pre-click text position, i.e. the
    // pre-click fraction of the two-column source slot (NOT the same fraction
    // of the much taller grown row, which would jump the text down).
    const expectedPx = beforeInline.offset * twoColumnHeight
    assert.ok(
      growth.t < 900,
      `growth arrived while the 对照 restore timeline was still active (t=${growth.t}ms)`,
    )
    const drift = r01Drifts(
      bilingual.filter((sample) => sample.t >= growth.t),
      expectedPx,
      0,
      'px',
      6,
    )
    assert.ok(
      drift.last <= 6 && Math.abs(after.px - expectedPx) <= 6,
      `the anchor-row text stays at its pre-click pane position after async growth (expected ${expectedPx.toFixed(1)}px, last=${drift.last.toFixed(1)}px, final=${after.px.toFixed(1)}px; stale-fraction would be ${(beforeInline.offset * after.height).toFixed(0)}px; trace: ${trace.samples
        .filter((_, index) => index % 8 === 0)
        .map((sample) => `${sample.t}:${sample.px.toFixed(0)}/${sample.height.toFixed(0)}`)
        .join(' ')})`,
    )
    assert.ok(
      drift.bad <= 2,
      `no sustained px drift while the translated page grows (bad=${drift.bad}/${drift.count}, max=${drift.max.toFixed(1)}px)`,
    )
    assert.equal(after.currentPage, 2, 'still on page 2 after async growth')
    // No transition page was dragged into translation: only the reading page 2.
    const translatedPages = await page.evaluate(() => [
      ...new Set(
        window.__RD_TEST__
          .snapshot()
          .logs.filter((log) => log.method === 'translate.attempt')
          .map((log) => log.payload.page),
      ),
    ])
    assert.deepEqual(
      translatedPages,
      [2],
      `only the reading page was sent for translation (${JSON.stringify(translatedPages)})`,
    )
  })
})

// ---------------------------------------------------------------------------
// R01 Test: page 1's late translation (while the reader already sits in page 2)
// makes a row ABOVE the anchor grow; the page-2 text must be compensated back.
// ---------------------------------------------------------------------------
test('R01: a late translated page above the anchor does not push the reading text down', async () => {
  await withPage('r01-inline-growth-above', async (page) => {
    await openR01Reader(page, '?tallMirror=1&delay=translate.attempt:2000')
    await page
      .locator('[data-rd-reader-topbar="reader"]')
      .getByRole('button', { name: '中英对照', exact: true })
      .click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-inline-toolbar="reader"]') !== null ? true : null),
      undefined,
      { message: 'inline status row appears', timeout: 5000 },
    )
    // Let the 对照 anchor transaction settle (700 ms timeline) before scrolling;
    // page 1's translation RPC stays in flight for 2 s, so scrolling to page 2
    // still happens while its late reply is pending.
    await page.waitForTimeout(950)
    await scrollR01To(page, 2, 0.36)
    await waitR01AtPage(page, 2)
    await waitR01PagePainted(page, 2)
    await page.waitForTimeout(250)
    const baseline = await measureR01Anchor(page, 2)
    const heightsBefore = await page.evaluate(() => ({
      row1: document.querySelector('[data-rd-page="1"]').getBoundingClientRect().height,
      row2: document.querySelector('[data-rd-page="2"]').getBoundingClientRect().height,
    }))
    await startR01Sampler(page, 2, 2400)
    const samples = await collectR01Sampler(page)
    const after = await measureR01Anchor(page, 2)
    const heightsAfter = await page.evaluate(() => ({
      row1: document.querySelector('[data-rd-page="1"]').getBoundingClientRect().height,
      row2: document.querySelector('[data-rd-page="2"]').getBoundingClientRect().height,
    }))
    assert.ok(
      heightsAfter.row1 > heightsBefore.row1 * 1.15,
      `page 1 above the anchor really grew (${heightsBefore.row1.toFixed(0)} → ${heightsAfter.row1.toFixed(0)}px)`,
    )
    const drift = r01ContentDrifts(samples, baseline, 60, 6)
    assert.equal(after.currentPage, 2, 'still reading page 2 after the page above grew')
    assert.ok(
      drift.last <= 6,
      `the page-2 text stays at the pane top after the page above grows (last=${drift.last.toFixed(1)}px, max=${drift.max.toFixed(1)}px; rows ${heightsAfter.row1.toFixed(0)}/${heightsAfter.row2.toFixed(0)}px)`,
    )
    assert.ok(
      drift.bad <= 3,
      `no sustained drift while rows above/at the anchor grow (bad=${drift.bad}/${drift.count}, max=${drift.max.toFixed(1)}px)`,
    )
  })
})

// ---------------------------------------------------------------------------
// R02 Test: focus reading pins the 对照 status row inside the sticky focus
// header; status progress changes never move the page text under it.
// ---------------------------------------------------------------------------
test('R02: focus compare status stays pinned and progress changes never move the page', async () => {
  await withPage('r02-focus-sticky-progress', async (page) => {
    await openR01Reader(page, '?delay=translate.attempt:2600')
    await page
      .locator('[data-rd-reader-topbar="reader"]')
      .getByRole('button', { name: '中英对照', exact: true })
      .click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-inline-toolbar="reader"]') !== null ? true : null),
      undefined,
      { message: 'reader inline status row appears', timeout: 5000 },
    )
    await page
      .locator('[data-rd-reader-topbar="reader"]')
      .getByRole('button', { name: '专注阅读', exact: true })
      .click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-reader-topbar="focus"]') !== null ? true : null),
      undefined,
      { message: 'focus reading opens', timeout: 5000 },
    )
    // Let the 对照-in-focus anchor transaction settle (700 ms timeline) before
    // scrolling; the translation stays in flight for 2.6 s.
    await page.waitForTimeout(900)
    // Scroll the focus section well past one screen.
    await page.evaluate(() => {
      const scroller = document.querySelector('[data-rd-scroll-root="focus"]')
      if (!(scroller instanceof HTMLElement)) throw new Error('missing focus scroller')
      scroller.scrollTop = 420
    })
    await page.waitForTimeout(250)
    await page.evaluate(() => {
      const wrapper = document.querySelector('[data-rd-page="1"]')
      const scroller = document.querySelector('[data-rd-scroll-root="focus"]')
      if (!(wrapper instanceof HTMLElement) || !(scroller instanceof HTMLElement)) {
        throw new Error('missing focus geometry')
      }
      const state = { samples: [], done: false }
      window.__RD_R02_STATUS__ = state
      const startedAt = performance.now()
      const sample = () => {
        const bar = document.querySelector('[data-rd-reader-topbar="focus"]')
        const toolbar = document.querySelector('[data-rd-inline-toolbar="focus"]')
        const barRect = bar?.getBoundingClientRect()
        const toolbarRect = toolbar?.getBoundingClientRect()
        const rootRect = scroller.getBoundingClientRect()
        state.samples.push({
          t: performance.now() - startedAt,
          pageTop: wrapper.getBoundingClientRect().top,
          label: document.querySelector('[data-rd-inline-status]')?.textContent ?? '',
          barTop: barRect?.top ?? -999,
          barBottom: barRect?.bottom ?? -999,
          rootTop: rootRect.top,
          rootBottom: rootRect.bottom,
          toolbarTop: toolbarRect?.top ?? -999,
          toolbarBottom: toolbarRect?.bottom ?? -999,
          viewportHeight: window.innerHeight,
          exitVisible: [
            ...document.querySelectorAll('[data-rd-reader-topbar="focus"] button'),
          ].some(
            (button) =>
              (button.textContent ?? '').includes('退出专注阅读') &&
              button.getBoundingClientRect().bottom > 0 &&
              button.getBoundingClientRect().top < window.innerHeight,
          ),
        })
        if (performance.now() - startedAt >= 2600) state.done = true
        else requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    })
    // Stop the in-flight page batch from the focus bar while sampling: the
    // progress → stopped label change must not move the page text either.
    await page.waitForTimeout(550)
    await page.locator('[data-rd-reader-topbar="focus"] [data-rd-inline-stop]').click()
    const samples = await poll(
      page,
      () => {
        const state = window.__RD_R02_STATUS__
        return state?.done ? state.samples : null
      },
      undefined,
      { message: 'focus/progress sampler finished', timeout: 15000 },
    )
    const labels = [
      ...new Set(samples.map((sample) => sample.label).filter((label) => label.length > 0)),
    ]
    assert.ok(
      labels.length >= 2,
      `status progress changed while sampled: ${JSON.stringify(labels)}`,
    )
    assert.ok(
      labels.some((label) => label.startsWith('已停止')),
      `status reached the stopped state while sampled: ${JSON.stringify(labels)}`,
    )
    const settled = samples.filter((sample) => sample.t >= 200)
    assert.ok(settled.length >= 20, 'enough painted samples were collected')
    const tops = settled.map((sample) => sample.pageTop)
    const spread = Math.max(...tops) - Math.min(...tops)
    assert.ok(
      spread <= 2.5,
      `page text stays put while the status label changes (spread ${spread.toFixed(2)}px)`,
    )
    for (const sample of settled) {
      assert.ok(
        sample.barTop >= sample.rootTop - 2 && sample.barTop <= sample.rootTop + 14,
        `focus header stays pinned to the focus scroller (top ${sample.barTop.toFixed(1)} vs ${sample.rootTop.toFixed(1)})`,
      )
      assert.ok(
        sample.toolbarTop >= sample.barTop - 1 &&
          sample.toolbarBottom <= Math.min(sample.rootBottom, sample.viewportHeight) + 1,
        `compare status row is inside the sticky header and viewport (${sample.toolbarTop.toFixed(1)}–${sample.toolbarBottom.toFixed(1)})`,
      )
      assert.equal(sample.exitVisible, true, '退出专注阅读 stays reachable while scrolled')
    }
    const structure = await page.evaluate(() => {
      const focusBar = document.querySelector('[data-rd-reader-topbar="focus"]')
      const inline = focusBar?.querySelector('[data-rd-inline-toolbar="focus"]')
      const pane = document.querySelector('.rd-reader-pane')
      return {
        inlineInsideBar: inline !== null && inline !== undefined,
        inlineInsidePane:
          pane?.querySelector('[data-rd-inline-toolbar]') !== null &&
          pane?.querySelector('[data-rd-inline-toolbar]') !== undefined,
        barPosition: focusBar instanceof HTMLElement ? getComputedStyle(focusBar).position : '',
        inlinePosition: inline instanceof HTMLElement ? getComputedStyle(inline).position : '',
        scrollTop: document.querySelector('[data-rd-scroll-root="focus"]')?.scrollTop ?? 0,
      }
    })
    assert.equal(
      structure.inlineInsideBar,
      true,
      'focus status row is a child of the sticky focus header',
    )
    assert.equal(
      structure.inlineInsidePane,
      false,
      'focus status row is no longer inside the overflow-hidden pane',
    )
    assert.equal(structure.barPosition, 'sticky')
    assert.notEqual(structure.inlinePosition, 'sticky')
    assert.ok(structure.scrollTop > 300, 'the focus section really scrolled')

    // Leaving focus returns to the normal sticky reader bar with its compare row.
    await page
      .locator('[data-rd-reader-topbar="focus"]')
      .getByRole('button', { name: '退出专注阅读', exact: true })
      .click()
    await poll(
      page,
      () =>
        document.querySelector('[data-rd-reader-topbar="reader"]') !== null &&
        document.querySelector('[data-rd-scroll-root="focus"]') === null
          ? true
          : null,
      undefined,
      { message: 'focus reading exits back to the normal bar', timeout: 5000 },
    )
    const normal = await page.evaluate(() => ({
      compare:
        document
          .querySelector('[data-rd-reader-topbar="reader"]')
          ?.textContent?.includes('退出对照') ?? false,
      inlineRow:
        document.querySelector(
          '[data-rd-reader-topbar="reader"] [data-rd-sticky-inline="1"] [data-rd-inline-toolbar="reader"]',
        ) !== null,
    }))
    assert.equal(normal.compare, true, 'normal sticky bar still offers 退出对照')
    assert.equal(normal.inlineRow, true, 'normal sticky bar still hosts the compare progress row')
    assert.deepEqual(await page.evaluate(() => window.__RD_TEST__.snapshot().errors), [])
  })
})

// ---------------------------------------------------------------------------
// R02 Test: notes / highlights opened from the sticky bar while scrolled deep
// are visible and usable, opening/closing never shifts the page text.
// ---------------------------------------------------------------------------
test('R02: notes and highlights opened from the sticky bar at depth are visible and closable', async () => {
  await withPage('r02-notes-overlay', async (page) => {
    await openR01Reader(page, '?hl=1')
    await scrollR01To(page, 2, 0.45)
    await waitR01AtPage(page, 2)
    await waitR01PagePainted(page, 2)
    await page.waitForTimeout(400)
    const before = await page.evaluate(() => ({
      pageTop: document.querySelector('[data-rd-page="2"]')?.getBoundingClientRect().top ?? 0,
      scrollTop: document.querySelector('[data-rd-scroll-root="page"]')?.scrollTop ?? 0,
    }))
    assert.ok(before.scrollTop > 1500, `reader is scrolled deep (${before.scrollTop.toFixed(0)}px)`)

    await page.locator('button[title="笔记与摘要、只读笔记预览"]').click()
    await page.getByRole('menuitem', { name: '展开笔记与摘要', exact: true }).click()
    await poll(
      page,
      () =>
        document.querySelector('[data-rd-tools-panel="1"] [data-rd-tools-panel-body]') !== null
          ? true
          : null,
      undefined,
      { message: 'notes overlay opens', timeout: 5000 },
    )
    await page.waitForTimeout(300)
    const opened = await page.evaluate(() => {
      const panel = document.querySelector('[data-rd-tools-panel-body]')
      const bar = document.querySelector('[data-rd-reader-topbar="reader"]')
      const page2 = document.querySelector('[data-rd-page="2"]')
      if (
        !(panel instanceof HTMLElement) ||
        !(bar instanceof HTMLElement) ||
        !(page2 instanceof HTMLElement)
      ) {
        throw new Error('missing overlay geometry')
      }
      const rect = panel.getBoundingClientRect()
      const barRect = bar.getBoundingClientRect()
      return {
        top: rect.top,
        bottom: rect.bottom,
        left: rect.left,
        right: rect.right,
        height: rect.height,
        barTop: barRect.top,
        barBottom: barRect.bottom,
        viewportHeight: window.innerHeight,
        viewportWidth: window.innerWidth,
        text: panel.innerText,
        tagButtons: [...panel.querySelectorAll('button')].filter((button) =>
          (button.textContent ?? '').includes('保存标签和状态'),
        ).length,
        highlightJumps: panel.querySelectorAll('[data-rd-highlight-jump]').length,
        pageTop: page2.getBoundingClientRect().top,
        scrollTop: document.querySelector('[data-rd-scroll-root="page"]').scrollTop,
      }
    })
    assert.ok(opened.height > 60, `overlay renders its content (${opened.height.toFixed(0)}px)`)
    assert.ok(
      opened.top >= opened.barBottom - 2,
      `overlay docks right below the sticky bar (top ${opened.top.toFixed(1)} ≥ bar bottom ${opened.barBottom.toFixed(1)})`,
    )
    assert.ok(
      opened.bottom <= opened.viewportHeight + 1,
      `overlay bottom stays in the viewport (${opened.bottom.toFixed(1)} ≤ ${opened.viewportHeight})`,
    )
    assert.ok(
      opened.left >= -1 && opened.right <= opened.viewportWidth + 1,
      'overlay stays inside the horizontal viewport',
    )
    assert.ok(
      opened.barTop >= -2 && opened.barBottom <= opened.viewportHeight,
      'sticky bar stays visible',
    )
    assert.ok(
      opened.text.includes('笔记与摘要') && opened.text.includes('保存标签和状态'),
      'notes/meta panel content is rendered and not hidden',
    )
    assert.equal(opened.tagButtons, 1, 'the tags/status save control is visible in the overlay')
    assert.equal(opened.highlightJumps, 1, 'the seeded saved highlight is listed in the overlay')
    assert.ok(
      Math.abs(opened.pageTop - before.pageTop) < 1.5,
      `opening the overlay does not shift the page text (Δ=${(opened.pageTop - before.pageTop).toFixed(2)}px)`,
    )
    assert.equal(
      opened.scrollTop,
      before.scrollTop,
      'opening the overlay does not scroll the reader',
    )

    // Scroll further: the overlay stays pinned below the sticky bar.
    await page.evaluate(() => {
      const scroller = document.querySelector('[data-rd-scroll-root="page"]')
      if (scroller instanceof HTMLElement) scroller.scrollTop += 220
    })
    await page.waitForTimeout(250)
    const stayed = await page.evaluate(() => {
      const panel = document.querySelector('[data-rd-tools-panel-body]')
      const bar = document.querySelector('[data-rd-reader-topbar="reader"]')
      if (!(panel instanceof HTMLElement) || !(bar instanceof HTMLElement)) {
        throw new Error('missing overlay geometry')
      }
      const rect = panel.getBoundingClientRect()
      const barRect = bar.getBoundingClientRect()
      return {
        top: rect.top,
        bottom: rect.bottom,
        barBottom: barRect.bottom,
        viewportHeight: window.innerHeight,
      }
    })
    assert.ok(
      stayed.top >= stayed.barBottom - 2 && stayed.bottom <= stayed.viewportHeight + 1,
      `overlay stays docked below the bar after scrolling further (top ${stayed.top.toFixed(1)}, bar bottom ${stayed.barBottom.toFixed(1)})`,
    )

    // Close with ×: page text and scroll position do not move.
    const beforeClose = await page.evaluate(() => ({
      pageTop: document.querySelector('[data-rd-page="2"]').getBoundingClientRect().top,
      scrollTop: document.querySelector('[data-rd-scroll-root="page"]').scrollTop,
    }))
    await page.locator('[data-rd-tools-close="1"]').click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-tools-panel="1"]') === null ? true : null),
      undefined,
      { message: 'overlay closes via ×', timeout: 5000 },
    )
    const closed = await page.evaluate(() => ({
      pageTop: document.querySelector('[data-rd-page="2"]').getBoundingClientRect().top,
      scrollTop: document.querySelector('[data-rd-scroll-root="page"]').scrollTop,
    }))
    assert.ok(
      Math.abs(closed.pageTop - beforeClose.pageTop) < 1.5,
      'closing the overlay does not move the page text',
    )
    assert.equal(closed.scrollTop, beforeClose.scrollTop)

    // Reopen and close with Escape; the reader stays on page 2.
    await page.locator('button[title="笔记与摘要、只读笔记预览"]').click()
    await page.getByRole('menuitem', { name: '展开笔记与摘要', exact: true }).click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-tools-panel="1"]') !== null ? true : null),
      undefined,
      { message: 'overlay reopens', timeout: 5000 },
    )
    await page.keyboard.press('Escape')
    await poll(
      page,
      () => (document.querySelector('[data-rd-tools-panel="1"]') === null ? true : null),
      undefined,
      { message: 'Escape closes the overlay', timeout: 5000 },
    )
    const final = await measureR01Anchor(page, 2)
    assert.equal(final.currentPage, 2, 'still on page 2 after closing the overlay')
    assert.deepEqual(await page.evaluate(() => window.__RD_TEST__.snapshot().errors), [])
  })
})

// ---------------------------------------------------------------------------
// D04 replay: pinned document identity across chunks/page/search/chat.
// ---------------------------------------------------------------------------
async function waitD04Postload(page) {
  await poll(
    page,
    () => {
      const snapshot = window.__RD_TEST__?.snapshot()
      if (!snapshot) return null
      const required = ['context.prepare', 'summary.get', 'note.meta.get']
      const done = required.every((method) =>
        snapshot.logs.some((log) => log.method === method && log.finishedAt !== undefined),
      )
      return done ? true : null
    },
    undefined,
    { message: 'D04 post-open note/context reads settled', timeout: 10000 },
  )
}

test('D04: changing the PDF between chunks aborts assembly and a reopen loads the new document', async () => {
  await withPage('workbench-d04-chunks', async (page) => {
    await page.goto(
      `${origin}/workbench.html?d04=1&chunkLimit=1800&delay=paper.open:20,paper.pdfChunk:120`,
      { waitUntil: 'domcontentloaded' },
    )
    await poll(
      page,
      () => (window.__RD_TEST__?.snapshot().ready === true ? true : null),
      undefined,
      { message: 'D04 workbench ready', timeout: 15000 },
    )
    await page.evaluate(() => {
      const api = window.__RD_TEST__
      if (!api) throw new Error('missing test api')
      api.rotateAfterChunks('fixture-paper', 1, 'v2')
    })
    await page.locator('button[title="打开阅读器继续阅读"]').first().click()
    const rejected = await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!snapshot) return null
        const chunks = snapshot.logs.filter((log) => log.method === 'paper.pdfChunk')
        const failedChunk = chunks.find((log) => log.ok === false)
        const body = document.body.innerText
        if (
          failedChunk === undefined ||
          failedChunk.errorCode !== 'ERR_DOCUMENT_CHANGED' ||
          document.querySelector('[data-rd-reader-back]') !== null ||
          document.querySelector('[data-rd-page]') !== null ||
          !body.includes('原文已变化')
        ) {
          return null
        }
        return { chunks, body, errors: snapshot.errors }
      },
      undefined,
      { message: 'D04 chunk mismatch returns to library with recovery notice', timeout: 15000 },
    )
    assert.equal(rejected.chunks.length, 2, 'the second chunk is requested and rejected')
    assert.equal(rejected.chunks[0].ok, true, 'the first chunk was accepted by the mock')
    assert.equal(rejected.chunks[0].payload.expectedDocumentKey, 'fixture-parser:fixture-paper-v1')
    assert.equal(rejected.chunks[1].ok, false, 'the second chunk is rejected')
    assert.equal(
      rejected.chunks[1].payload.expectedDocumentKey,
      'fixture-parser:fixture-paper-v1',
      'the second chunk still carries the old pinned key',
    )
    assert.deepEqual(rejected.errors, [], 'the mismatch is handled, not an unhandled error')

    // Reopen from the library: the new open pins the current (v2) document.
    await page.locator('button[title="打开阅读器继续阅读"]').first().click()
    await poll(
      page,
      () =>
        document.querySelector('[data-rd-reader-back]') !== null &&
        document.querySelector('[data-rd-page="1"] canvas[data-painted="1"]') !== null
          ? true
          : null,
      undefined,
      { message: 'reopened reader paints the new document page 1', timeout: 30000 },
    )
    const reopened = await page.evaluate(() => {
      const snapshot = window.__RD_TEST__?.snapshot()
      return snapshot
    })
    assert.ok(reopened)
    const chunks = reopened.logs.filter((log) => log.method === 'paper.pdfChunk')
    const after = chunks.slice(2)
    assert.ok(after.length >= 2, 'reopen transfers the new document in multiple chunks')
    for (const chunk of after) {
      assert.equal(chunk.payload.expectedDocumentKey, 'fixture-parser:fixture-paper-v2')
      assert.equal(chunk.ok, true)
    }
    assert.equal(reopened.documents['fixture-paper']?.contentKey, 'fixture-parser:fixture-paper-v2')
    assert.deepEqual(reopened.errors, [])
  })
})

test('D04: a page reply carrying a mismatched document key is discarded before a new canvas is published', async () => {
  await withPage('workbench-d04-page', async (page) => {
    await page.goto(
      `${origin}/workbench.html?d04=1&delay=paper.open:20,paper.pdfChunk:20,paper.page:120`,
      { waitUntil: 'domcontentloaded' },
    )
    await poll(
      page,
      () => (window.__RD_TEST__?.snapshot().ready === true ? true : null),
      undefined,
      { message: 'D04 page replay workbench ready', timeout: 15000 },
    )
    // Queue the forged reply before opening: page 2 may be prefetched as soon
    // as page 1 paints, which makes queueing after the reader opens racy.
    await page.evaluate(() => {
      const api = window.__RD_TEST__
      if (!api) throw new Error('missing test api')
      api.queue('paper.page', 'fixture-paper', [
        {
          value: {
            page: {
              page: 2,
              width: 600,
              height: 800,
              text: 'FORGED_DOCUMENT_PAGE',
              lines: [],
              blocks: [],
            },
            pageCount: 2,
            contentSha256: 'sha256-forged-document',
            document: {
              paperId: 'fixture-paper',
              contentKey: 'fixture-parser:fixture-paper-forged',
              contentSha256: 'sha256-forged-document',
            },
          },
        },
      ])
    })
    await page.locator('button[title="打开阅读器继续阅读"]').first().click()
    const next = await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!snapshot) return null
        const pageCalls = snapshot.logs.filter((log) => log.method === 'paper.page')
        const returned = pageCalls.find((log) => log.ok === true && log.finishedAt !== undefined)
        const back = document.querySelector('[data-rd-reader-back]')
        const body = document.body.innerText
        if (returned !== undefined && back === null && body.includes('原文已变化')) return 'left'
        if (back !== null) {
          const wrapper = document.querySelector('[data-rd-page="2"]')
          const scroller = document.querySelector('[data-rd-scroll-root="page"]')
          if (wrapper && scroller) return 'scroll'
        }
        return null
      },
      undefined,
      { message: 'D04 reader is ready to request neighbor page 2', timeout: 15000 },
    )
    if (next === 'scroll') await scrollR01To(page, 2, 0)
    const rejected = await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!snapshot) return null
        const pageCalls = snapshot.logs.filter((log) => log.method === 'paper.page')
        const returned = pageCalls.find((log) => log.ok === true && log.finishedAt !== undefined)
        const body = document.body.innerText
        if (
          returned === undefined ||
          returned.payload.expectedDocumentKey !== 'fixture-parser:fixture-paper-v1' ||
          document.querySelector('[data-rd-reader-back]') !== null ||
          !body.includes('原文已变化')
        ) {
          return null
        }
        return { snapshot, pageCalls }
      },
      undefined,
      { message: 'D04 page mismatch leaves the reader with notice', timeout: 15000 },
    )
    assert.equal(
      rejected.pageCalls.every(
        (log) => log.payload.expectedDocumentKey === 'fixture-parser:fixture-paper-v1',
      ),
      true,
    )
    assert.equal(
      rejected.pageCalls.some((log) => log.ok === true),
      true,
      'the mock returned a successful page RPC with a forged document identity',
    )
    assert.equal(
      await page.locator('[data-rd-page="2"] canvas[data-painted="1"]').count(),
      0,
      'no page-2 canvas is published from the rejected page reply',
    )
    assert.deepEqual(rejected.snapshot.errors, [])
  })
})

test('D04: a search request pinned to the old PDF is rejected and returns to the library', async () => {
  await withPage('workbench-d04-search', async (page) => {
    await openR01Reader(page, '?d04=1&delay=paper.open:20,paper.pdfChunk:20,paper.search:160')
    await waitD04Postload(page)
    // Let the 600ms last-page debounce settle before rotating, so the search
    // RPC is the first request that hits the stale document key.
    await page.waitForTimeout(750)
    await page.evaluate(() => {
      const api = window.__RD_TEST__
      if (!api) throw new Error('missing test api')
      api.rotateDocument('fixture-paper', 'v2')
    })
    await page.locator('input[placeholder="全文搜索…"]').fill('D04 search')
    await page.locator('input[placeholder="全文搜索…"]').press('Enter')
    const rejected = await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!snapshot) return null
        const searchCalls = snapshot.logs.filter((log) => log.method === 'paper.search')
        const failed = searchCalls.find((log) => log.ok === false)
        const body = document.body.innerText
        if (
          failed === undefined ||
          failed.errorCode !== 'ERR_DOCUMENT_CHANGED' ||
          document.querySelector('[data-rd-reader-back]') !== null ||
          !body.includes('原文已变化')
        ) {
          return null
        }
        return { snapshot, searchCalls }
      },
      undefined,
      { message: 'D04 search mismatch returns to library', timeout: 15000 },
    )
    assert.equal(rejected.searchCalls.length, 1)
    assert.equal(
      rejected.searchCalls[0].payload.expectedDocumentKey,
      'fixture-parser:fixture-paper-v1',
    )
    assert.deepEqual(rejected.snapshot.errors, [])
  })
})

test('D04: chat.start for the old PDF is rejected before creating a job or showing an answer', async () => {
  await withPage('workbench-d04-chat', async (page) => {
    await openR01Reader(page, '?d04=1&delay=paper.open:20,paper.pdfChunk:20,chat.start:160')
    await waitD04Postload(page)
    // Settle the last-page debounce before rotating; chat.start is the target.
    await page.waitForTimeout(750)
    await page.evaluate(() => {
      const topbar = document.querySelector('[data-rd-reader-topbar="reader"]')
      const button = Array.from(topbar?.querySelectorAll('button') ?? []).find(
        (item) => item.textContent?.trim() === '问 AI',
      )
      if (!(button instanceof HTMLButtonElement)) throw new Error('missing ask AI button')
      button.click()
    })
    const dock = page.locator('[data-rd-chat]')
    await dock.waitFor({ state: 'visible', timeout: 10000 })
    await dock.locator('textarea').fill('D04_STALE_CHAT_QUESTION')
    await page.evaluate(() => {
      const api = window.__RD_TEST__
      if (!api) throw new Error('missing test api')
      api.rotateDocument('fixture-paper', 'v2')
    })
    await dock.getByRole('button', { name: '发送', exact: true }).click()
    const rejected = await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!snapshot) return null
        const start = snapshot.logs.find((log) => log.method === 'chat.start')
        const body = document.body.innerText
        if (
          !start ||
          start.ok !== false ||
          start.errorCode !== 'ERR_DOCUMENT_CHANGED' ||
          document.querySelector('[data-rd-reader-back]') !== null ||
          document.querySelector('[data-rd-chat]') !== null ||
          !body.includes('原文已变化')
        ) {
          return null
        }
        return { snapshot, start }
      },
      undefined,
      { message: 'D04 chat.start mismatch returns to library', timeout: 15000 },
    )
    assert.equal(rejected.start.payload.expectedDocumentKey, 'fixture-parser:fixture-paper-v1')
    assert.equal(
      rejected.snapshot.logs.some((log) => log.method === 'chat.poll'),
      false,
      'a rejected chat.start never enters polling',
    )
    assert.deepEqual(rejected.snapshot.errors, [])
  })
})

// ---------------------------------------------------------------------------
// D01/D03 replay: summary intent guards and field-level metadata baselines.
// ---------------------------------------------------------------------------
async function gotoD01Library(page) {
  await page.goto(`${origin}/workbench.html?a04=1&d01=1`, { waitUntil: 'domcontentloaded' })
  await poll(
    page,
    () => {
      const snapshot = window.__RD_TEST__?.snapshot()
      return snapshot?.ready &&
        document.getElementById('lib-row-paper-a') &&
        document.getElementById('lib-row-paper-b')
        ? true
        : null
    },
    undefined,
    { message: 'D01 two-paper library loaded', timeout: 15000 },
  )
}

async function openNotesOverlay(page) {
  const alreadyOpen = await page.evaluate(
    () => document.querySelector('[data-rd-tools-panel="1"]') !== null,
  )
  if (alreadyOpen) return
  await page.locator('button[title="笔记与摘要、只读笔记预览"]').click()
  await page.getByRole('menuitem', { name: '展开笔记与摘要', exact: true }).click()
  await poll(
    page,
    () => (document.querySelector('[data-rd-tools-panel-body]') !== null ? true : null),
    undefined,
    { message: 'notes/summary overlay opens', timeout: 5000 },
  )
}

async function closeNotesOverlay(page) {
  if ((await page.locator('[data-rd-tools-close="1"]').count()) === 0) return
  await page.locator('[data-rd-tools-close="1"]').click()
  await poll(
    page,
    () => (document.querySelector('[data-rd-tools-panel="1"]') === null ? true : null),
    undefined,
    { message: 'notes/summary overlay closes', timeout: 5000 },
  )
}

async function waitSummaryPanel(page, present, absent = []) {
  return await poll(
    page,
    ({ present: expected, absent: forbidden }) => {
      const panel = document.querySelector('[data-rd-tools-panel-body]')
      if (!(panel instanceof HTMLElement)) return null
      const text = panel.innerText
      if (!expected.every((item) => text.includes(item))) return null
      if (forbidden.some((item) => text.includes(item))) return null
      return text
    },
    { present, absent },
    { message: `summary panel shows ${present.join(', ')}`, timeout: 12000 },
  )
}

test('D01: A manual draft survives A→B→A without showing or saving on B', async () => {
  await withPage('d01-a-b-a-draft', async (page) => {
    await gotoD01Library(page)
    await openA04Paper(page, A04_A_ID, A04_A_TITLE)
    await waitA04Reader(page, A04_A_TITLE)
    await openNotesOverlay(page)
    await waitSummaryPanel(page, ['A_INITIAL_SUMMARY_alpha'])
    const panel = page.locator('[data-rd-tools-panel-body]')
    await panel.getByRole('button', { name: '编辑', exact: true }).click()
    await panel.locator('textarea').fill('A_MANUAL_DRAFT_DO_NOT_CROSS')
    await closeNotesOverlay(page)
    await backA04ToLibrary(page)

    await openA04Paper(page, A04_B_ID, A04_B_TITLE)
    await waitA04Reader(page, A04_B_TITLE)
    await openNotesOverlay(page)
    const bText = await waitSummaryPanel(
      page,
      ['B_INITIAL_SUMMARY_beta'],
      ['A_MANUAL_DRAFT_DO_NOT_CROSS'],
    )
    assert.ok(!bText.includes('这篇论文有一份未保存的摘要草稿'), 'B has no A draft banner')
    assert.equal(
      await page.evaluate(
        () =>
          window.__RD_TEST__.snapshot().logs.filter((log) => log.method === 'summary.saveEdit')
            .length,
      ),
      0,
      'switching to B sends no summary save request',
    )
    await closeNotesOverlay(page)
    await backA04ToLibrary(page)

    await openA04Paper(page, A04_A_ID, A04_A_TITLE)
    await waitA04Reader(page, A04_A_TITLE)
    await openNotesOverlay(page)
    await waitSummaryPanel(page, ['A_INITIAL_SUMMARY_alpha'])
    const restore = page
      .locator('[data-rd-tools-panel-body]')
      .getByRole('button', { name: '恢复草稿', exact: true })
    await restore.waitFor({ state: 'visible', timeout: 8000 })
    await restore.click()
    await poll(
      page,
      (draft) => {
        const textarea = document.querySelector('[data-rd-tools-panel-body] textarea')
        return textarea instanceof HTMLTextAreaElement && textarea.value === draft ? true : null
      },
      'A_MANUAL_DRAFT_DO_NOT_CROSS',
      { message: 'A draft restored after A→B→A', timeout: 5000 },
    )
    assert.equal(
      await page.evaluate(
        () =>
          window.__RD_TEST__
            .snapshot()
            .logs.filter((log) => log.method === 'summary.saveEdit' && log.payload.id === A04_B_ID)
            .length,
      ),
      0,
      'B never receives an A summary save',
    )
  })
})

test('D01: a late A1 summary reply is ignored on B and A2 shows the current summary', async () => {
  await withPage('d01-late-summary', async (page) => {
    await gotoD01Library(page)
    await page.evaluate(() => {
      const api = window.__RD_TEST__
      if (!api) throw new Error('missing test api')
      api.setSummaryState('paper-a', 'A1_LATE_SUMMARY_OLD')
      const oldSnapshot = api.summarySnapshot('paper-a')
      api.setSummaryState('paper-a', 'A2_CURRENT_SUMMARY_NEW')
      api.queue('summary.get', 'paper-a', [{ delay: 1200, value: oldSnapshot }])
    })
    await openA04Paper(page, A04_A_ID, A04_A_TITLE)
    await waitA04Reader(page, A04_A_TITLE)
    await poll(
      page,
      () => {
        const snap = window.__RD_TEST__?.snapshot()
        return snap?.logs.some(
          (log) =>
            log.method === 'summary.get' &&
            log.payload.id === 'paper-a' &&
            log.finishedAt === undefined,
        )
          ? true
          : null
      },
      undefined,
      { message: 'late A1 summary read is in flight', timeout: 5000 },
    )
    await backA04ToLibrary(page)

    await openA04Paper(page, A04_B_ID, A04_B_TITLE)
    await waitA04Reader(page, A04_B_TITLE)
    await openNotesOverlay(page)
    await waitSummaryPanel(page, ['B_INITIAL_SUMMARY_beta'], ['A1_LATE_SUMMARY_OLD'])
    await poll(
      page,
      () => {
        const snap = window.__RD_TEST__?.snapshot()
        const firstA = snap?.logs.find(
          (log) => log.method === 'summary.get' && log.payload.id === 'paper-a',
        )
        return firstA !== undefined && firstA.finishedAt !== undefined ? true : null
      },
      undefined,
      { message: 'late A1 summary reply finally lands while B is open', timeout: 6000 },
    )
    await page.waitForTimeout(150)
    const onB = await waitSummaryPanel(page, ['B_INITIAL_SUMMARY_beta'], ['A1_LATE_SUMMARY_OLD'])
    assert.ok(!onB.includes('A2_CURRENT_SUMMARY_NEW'), 'A summary never replaces B summary')
    await closeNotesOverlay(page)
    await backA04ToLibrary(page)

    await openA04Paper(page, A04_A_ID, A04_A_TITLE)
    await waitA04Reader(page, A04_A_TITLE)
    await openNotesOverlay(page)
    await waitSummaryPanel(page, ['A2_CURRENT_SUMMARY_NEW'], ['A1_LATE_SUMMARY_OLD'])
    assert.deepEqual(await page.evaluate(() => window.__RD_TEST__.snapshot().errors), [])
  })
})

test('D01: a late A1 summary draft and late conflict reply do not appear or prompt on B', async () => {
  await withPage('d01-late-draft-conflict', async (page) => {
    const dialogs = []
    page.on('dialog', async (dialog) => {
      dialogs.push(dialog.message())
      await dialog.dismiss()
    })
    await gotoD01Library(page)
    await openA04Paper(page, A04_A_ID, A04_A_TITLE)
    await waitA04Reader(page, A04_A_TITLE)
    await openNotesOverlay(page)
    await waitSummaryPanel(page, ['A_INITIAL_SUMMARY_alpha'])
    await page.evaluate(() => {
      const api = window.__RD_TEST__
      if (!api) throw new Error('missing test api')
      const snapshot = api.summarySnapshot('paper-a')
      api.queue('summary.draft', 'paper-a', [
        {
          delay: 1000,
          value: {
            draftId: 'LATE_A1_DRAFT',
            markdown: 'A1_LATE_DRAFT_MARKDOWN',
            writeIntent: snapshot.writeIntent,
          },
        },
      ])
    })
    const panel = page.locator('[data-rd-tools-panel-body]')
    await panel.getByRole('button', { name: '重新生成', exact: true }).click()
    await poll(
      page,
      () => {
        const snap = window.__RD_TEST__?.snapshot()
        return snap?.logs.some(
          (log) =>
            log.method === 'summary.draft' &&
            log.payload.id === 'paper-a' &&
            log.finishedAt === undefined,
        )
          ? true
          : null
      },
      undefined,
      { message: 'late A1 summary draft is in flight', timeout: 5000 },
    )
    await closeNotesOverlay(page)
    await backA04ToLibrary(page)
    await openA04Paper(page, A04_B_ID, A04_B_TITLE)
    await waitA04Reader(page, A04_B_TITLE)
    await openNotesOverlay(page)
    await waitSummaryPanel(page, ['B_INITIAL_SUMMARY_beta'], ['A1_LATE_DRAFT_MARKDOWN'])
    await poll(
      page,
      () => {
        const snap = window.__RD_TEST__?.snapshot()
        const draft = snap?.logs.find(
          (log) => log.method === 'summary.draft' && log.payload.id === 'paper-a',
        )
        return draft !== undefined && draft.finishedAt !== undefined ? true : null
      },
      undefined,
      { message: 'late A1 draft reply lands while B is open', timeout: 6000 },
    )
    await page.waitForTimeout(150)
    const bText = await waitSummaryPanel(
      page,
      ['B_INITIAL_SUMMARY_beta'],
      ['A1_LATE_DRAFT_MARKDOWN'],
    )
    assert.ok(!bText.includes('采用草稿'), 'late A1 draft cannot arm an adopt button on B')
    assert.equal(dialogs.length, 0)

    // Now B edits and saves; A's delayed conflict reply must not prompt or
    // replace B's summary. B's own save succeeds below on a normal response.
    await page.evaluate(() => {
      const api = window.__RD_TEST__
      if (!api) throw new Error('missing test api')
      const snapshot = api.summarySnapshot('paper-b')
      api.queue('summary.saveEdit', 'paper-b', [
        {
          delay: 1000,
          value: {
            status: 'conflict',
            conflict: {
              summaryChanged: true,
              sourceChanged: false,
              current: {
                markdown: 'B_STALE_EXTERNAL_CONFLICT',
                state: 'edited',
                signature: 'summary-paper-b-stale',
                hasContent: true,
              },
              draftMarkdown: 'B_MY_EDIT',
              baseSignature: 'summary-paper-b-stale',
              writeIntent: {
                ...snapshot.writeIntent,
                baseSignature: 'summary-paper-b-stale',
              },
            },
          },
        },
      ])
    })
    await panel.getByRole('button', { name: '编辑', exact: true }).click()
    await panel.locator('textarea').fill('B_MY_EDIT')
    await panel.getByRole('button', { name: '保存到笔记', exact: true }).click()
    await poll(
      page,
      () => {
        const snap = window.__RD_TEST__?.snapshot()
        return snap?.logs.some(
          (log) =>
            log.method === 'summary.saveEdit' &&
            log.payload.id === 'paper-b' &&
            log.finishedAt === undefined,
        )
          ? true
          : null
      },
      undefined,
      { message: 'B summary conflict reply is in flight', timeout: 5000 },
    )
    await closeNotesOverlay(page)
    await backA04ToLibrary(page)
    await openA04Paper(page, A04_A_ID, A04_A_TITLE)
    await waitA04Reader(page, A04_A_TITLE)
    await openNotesOverlay(page)
    await waitSummaryPanel(
      page,
      ['A_INITIAL_SUMMARY_alpha'],
      ['B_STALE_EXTERNAL_CONFLICT', 'B_MY_EDIT'],
    )
    await poll(
      page,
      () => {
        const snap = window.__RD_TEST__?.snapshot()
        const save = snap?.logs.find(
          (log) => log.method === 'summary.saveEdit' && log.payload.id === 'paper-b',
        )
        return save !== undefined && save.finishedAt !== undefined ? true : null
      },
      undefined,
      { message: 'late B conflict reply lands while A is open', timeout: 6000 },
    )
    await page.waitForTimeout(150)
    assert.equal(dialogs.length, 0, 'a late conflict reply never opens a confirm dialog')
    const onA = await waitSummaryPanel(
      page,
      ['A_INITIAL_SUMMARY_alpha'],
      ['B_STALE_EXTERNAL_CONFLICT', 'B_MY_EDIT'],
    )
    assert.ok(!onA.includes('A_MY_EDIT'), 'A summary stays intact')
    assert.deepEqual(await page.evaluate(() => window.__RD_TEST__.snapshot().errors), [])
  })
})

test('D01: manual override uses the confirmed token and re-conflicts after another external rewrite', async () => {
  await withPage('d01-override-lifecycle', async (page) => {
    await gotoD01Library(page)
    await openA04Paper(page, A04_A_ID, A04_A_TITLE)
    await waitA04Reader(page, A04_A_TITLE)
    await openNotesOverlay(page)
    await waitSummaryPanel(page, ['A_INITIAL_SUMMARY_alpha'])
    const panel = page.locator('[data-rd-tools-panel-body]')
    await panel.getByRole('button', { name: '编辑', exact: true }).click()
    await panel.locator('textarea').fill('A_MY_OVERRIDE_EDIT')
    await page.evaluate(() => {
      const api = window.__RD_TEST__
      if (!api) throw new Error('missing test api')
      api.setSummaryState('paper-a', 'A_EXTERNAL_ONE')
      const messages = []
      Object.defineProperty(window, '__D01_CONFIRM_MESSAGES__', {
        value: messages,
        configurable: true,
      })
      window.confirm = (message) => {
        messages.push(String(message))
        if (messages.length === 1) api.setSummaryState('paper-a', 'A_EXTERNAL_TWO')
        return true
      }
    })
    await panel.getByRole('button', { name: '保存到笔记', exact: true }).click()
    const final = await poll(
      page,
      () => {
        const api = window.__RD_TEST__
        if (!api) return null
        const state = api.summarySnapshot('paper-a')
        if (state.markdown !== 'A_MY_OVERRIDE_EDIT') return null
        const calls = api
          .snapshot()
          .logs.filter((log) => log.method === 'summary.saveEdit' && log.finishedAt !== undefined)
        return calls.length >= 3 ? { state, calls } : null
      },
      undefined,
      { message: 'override retry saves only after the fresh confirmation', timeout: 10000 },
    )
    const saveCalls = final.calls.filter((log) => log.method === 'summary.saveEdit')
    assert.equal(saveCalls.length, 3)
    assert.equal(saveCalls[0].payload.override, undefined)
    assert.equal(saveCalls[0].payload.baseSignature, 'summary-paper-a-v1')
    assert.equal(saveCalls[1].payload.override, true)
    assert.equal(saveCalls[1].payload.baseSignature, 'summary-paper-a-v2')
    assert.equal(saveCalls[2].payload.override, true)
    assert.equal(saveCalls[2].payload.baseSignature, 'summary-paper-a-v3')
    for (const call of saveCalls) {
      assert.equal(call.payload.writeIntent.vaultRoot, 'fixture-vault')
      assert.equal(call.payload.writeIntent.paperId, 'paper-a')
      assert.equal(call.payload.writeIntent.documentKey, 'fixture-parser:paper-a-v1')
      assert.equal(call.payload.writeIntent.baseSignature, call.payload.baseSignature)
    }
    const messages = await page.evaluate(() => window.__D01_CONFIRM_MESSAGES__)
    assert.equal(messages.length, 2)
    assert.ok(
      messages[0].includes('A_EXTERNAL_ONE'),
      'first prompt shows the first external version',
    )
    assert.ok(
      messages[1].includes('A_EXTERNAL_TWO'),
      'second prompt shows the newly rewritten version',
    )
    await waitSummaryPanel(
      page,
      ['A_MY_OVERRIDE_EDIT', '已覆盖并保存你的修改'],
      ['A_EXTERNAL_ONE', 'A_EXTERNAL_TWO'],
    )
    assert.deepEqual(await page.evaluate(() => window.__RD_TEST__.snapshot().errors), [])
  })
})

test('D01: a rebind rejects the old document summary save and never sends the restored draft to the new document', async () => {
  await withPage('d01-rebind-summary', async (page) => {
    await gotoD01Library(page)
    await openA04Paper(page, A04_A_ID, A04_A_TITLE)
    await waitA04Reader(page, A04_A_TITLE)
    await openNotesOverlay(page)
    await waitSummaryPanel(page, ['A_INITIAL_SUMMARY_alpha'])
    const panel = page.locator('[data-rd-tools-panel-body]')
    // M6: let the background page-2 render finish before rotating the PDF.
    // Otherwise its in-flight paper.page(2) is legitimately rejected with the
    // old document key and the product leaves the reader mid-click.
    await poll(
      page,
      () => {
        const calls = (window.__RD_TEST__?.snapshot().logs ?? []).filter(
          (log) => log.method === 'paper.page' && log.payload.id === 'paper-a',
        )
        const pending = calls.some((log) => log.finishedAt === undefined)
        const page2Ready = calls.some(
          (log) => log.payload.page === 2 && log.ok === true && log.finishedAt !== undefined,
        )
        return page2Ready && !pending ? true : null
      },
      undefined,
      { message: 'D01 rebind: background page-2 prefetch settled before rotation', timeout: 15000 },
    )
    await panel.getByRole('button', { name: '编辑', exact: true }).click()
    await panel.locator('textarea').fill('A_OLD_DOC_EDIT_MUST_NOT_SAVE')
    await page.evaluate(() => {
      const api = window.__RD_TEST__
      if (!api) throw new Error('missing test api')
      api.rotateDocument('paper-a', 'v2')
    })
    // This click intentionally triggers ERR_DOCUMENT_CHANGED, whose designed
    // handling unmounts the whole reader panel. Use a direct DOM click instead
    // of Playwright's stability-retrying mouse click so detachment is expected
    // rather than treated as a failed actionability check.
    await panel.getByRole('button', { name: '保存到笔记', exact: true }).dispatchEvent('click')
    const rejected = await poll(
      page,
      () => {
        const snap = window.__RD_TEST__?.snapshot()
        if (!snap) return null
        const save = snap.logs.find(
          (log) =>
            log.method === 'summary.saveEdit' &&
            log.payload.id === 'paper-a' &&
            log.ok === false &&
            log.errorCode === 'ERR_DOCUMENT_CHANGED',
        )
        const body = document.body.innerText
        if (
          save === undefined ||
          document.querySelector('[data-rd-reader-back]') !== null ||
          !body.includes('原文已变化')
        ) {
          return null
        }
        return { snap, markdown: window.__RD_TEST__.summarySnapshot('paper-a').markdown }
      },
      undefined,
      { message: 'old-document summary save is rejected and returns to library', timeout: 8000 },
    )
    assert.equal(rejected.markdown, 'A_INITIAL_SUMMARY_alpha', 'the note summary was not written')

    await openA04Paper(page, A04_A_ID, A04_A_TITLE)
    await waitA04Reader(page, A04_A_TITLE)
    await openNotesOverlay(page)
    await waitSummaryPanel(page, ['A_INITIAL_SUMMARY_alpha'], ['A_OLD_DOC_EDIT_MUST_NOT_SAVE'])
    const restore = panel.getByRole('button', { name: '恢复草稿', exact: true })
    await restore.waitFor({ state: 'visible', timeout: 8000 })
    await restore.click()
    await poll(
      page,
      () => {
        const textarea = document.querySelector('[data-rd-tools-panel-body] textarea')
        return textarea instanceof HTMLTextAreaElement &&
          textarea.value === 'A_OLD_DOC_EDIT_MUST_NOT_SAVE'
          ? true
          : null
      },
      undefined,
      { message: 'old-document manual draft is restored for comparison', timeout: 5000 },
    )
    await panel.getByRole('button', { name: '保存到笔记', exact: true }).click()
    const blocked = await poll(
      page,
      () => {
        const text = document.querySelector('[data-rd-tools-panel-body]')?.innerText ?? ''
        return text.includes('这份摘要草稿属于旧原文版本') ? text : null
      },
      undefined,
      { message: 'old-document draft is rejected locally after reopening', timeout: 5000 },
    )
    assert.ok(blocked.includes('本次没有发送保存请求'))
    const saves = await page.evaluate(
      () =>
        window.__RD_TEST__.snapshot().logs.filter((log) => log.method === 'summary.saveEdit')
          .length,
    )
    assert.equal(saves, 1, 'the old-document draft sends no second save request')
    assert.equal(
      await page.evaluate(() => window.__RD_TEST__.summarySnapshot('paper-a').markdown),
      'A_INITIAL_SUMMARY_alpha',
    )
    assert.deepEqual(await page.evaluate(() => window.__RD_TEST__.snapshot().errors), [])
  })
})

test('D03: external tag/status during the 600ms debounce is preserved with visible conflicts', async () => {
  await withPage('d03-status-progress-baseline', async (page) => {
    await page.goto(`${origin}/workbench.html?d03=1`, { waitUntil: 'domcontentloaded' })
    await poll(
      page,
      () => (window.__RD_TEST__?.snapshot().ready === true ? true : null),
      undefined,
      { message: 'D03 workbench ready', timeout: 15000 },
    )
    await page.evaluate(() => {
      const api = window.__RD_TEST__
      if (!api) throw new Error('missing test api')
      api.setNoteMetaState('fixture-paper', {
        tags: ['orig'],
        status: '在读',
        lastPage: 1,
      })
    })
    await page.locator('button[title="打开阅读器继续阅读"]').first().click()
    await poll(
      page,
      () => {
        const log = window.__RD_TEST__
          ?.snapshot()
          .logs.find((entry) => entry.method === 'note.meta.get' && entry.finishedAt !== undefined)
        return document.querySelector('[data-rd-reader-back]') !== null &&
          document.querySelector('[data-rd-page="1"] canvas[data-painted="1"]') !== null &&
          log !== undefined
          ? true
          : null
      },
      undefined,
      { message: 'D03 reader loaded metadata and painted page 1', timeout: 30000 },
    )
    await scrollR01To(page, 2, 0)
    await page.evaluate(() => {
      const api = window.__RD_TEST__
      if (!api) throw new Error('missing test api')
      api.externalNoteChange('fixture-paper', {
        tags: ['orig', 'external'],
        status: '已读',
        lastPage: 1,
      })
    })
    await page.locator('button[title="笔记与摘要、只读笔记预览"]').click()
    await page.getByRole('menuitem', { name: '展开笔记与摘要', exact: true }).click()
    const panel = page.locator('[data-rd-tools-panel-body]')
    await panel.waitFor({ state: 'visible', timeout: 5000 })
    const progressConflict = await poll(
      page,
      () => {
        const snap = window.__RD_TEST__?.snapshot()
        const failed = snap?.logs.find(
          (log) =>
            log.method === 'paper.lastPage.set' &&
            log.finishedAt !== undefined &&
            log.ok === false &&
            log.errorCode === 'ERR_WRITE_CONFLICT',
        )
        if (failed === undefined) return null
        const text = document.querySelector('[data-rd-tools-panel-body]')?.innerText ?? ''
        if (!text.includes('阅读进度未保存')) return null
        const meta = window.__RD_TEST__.noteMetaSnapshot('fixture-paper')
        return { failed, meta, text }
      },
      undefined,
      { message: 'debounced progress save conflicts visibly', timeout: 5000 },
    )
    assert.deepEqual(progressConflict.meta.tags, ['orig', 'external'])
    assert.equal(progressConflict.meta.status, '已读')
    assert.equal(progressConflict.meta.lastPage, 1)
    assert.equal(progressConflict.failed.payload.expectedStatus, '在读')
    assert.equal(progressConflict.failed.payload.expectedLastPage, 1)
    assert.equal(
      progressConflict.failed.payload.expectedDocumentKey,
      'fixture-parser:fixture-paper-v1',
    )

    // The conflict refreshed the client baseline to 已读 / 1 and merged external
    // tags into the input. A second external edit now makes a new status change stale.
    await page.evaluate(() => {
      window.__RD_TEST__.externalNoteChange('fixture-paper', {
        tags: ['orig', 'external', 'external2'],
        status: '待读',
        lastPage: 2,
      })
    })
    const tagsInput = panel.locator('input[placeholder="逗号分隔，最多 5 个"]')
    await panel.locator('select').selectOption('在读')
    await tagsInput.fill('orig, external, external2, reader-new')
    await panel.getByRole('button', { name: '保存标签和状态', exact: true }).click()
    const statusConflict = await poll(
      page,
      () => {
        const snap = window.__RD_TEST__?.snapshot()
        const update = snap?.logs.filter((log) => log.method === 'paper.properties.update').at(-1)
        if (update === undefined || update.finishedAt === undefined) return null
        const text = document.querySelector('[data-rd-tools-panel-body]')?.innerText ?? ''
        if (!text.includes('保存冲突')) return null
        return { update, text, meta: window.__RD_TEST__.noteMetaSnapshot('fixture-paper') }
      },
      undefined,
      { message: 'mark-read conflict is visible and not written', timeout: 6000 },
    )
    assert.deepEqual(statusConflict.meta.tags, ['orig', 'external', 'external2'])
    assert.equal(statusConflict.meta.status, '待读')
    assert.equal(statusConflict.meta.lastPage, 2)
    const firstDelta = statusConflict.update.payload.delta
    assert.ok(
      firstDelta.some(
        (delta) =>
          delta.op === 'set-status' &&
          delta.status === '在读' &&
          delta.expectedStatus === '已读' &&
          delta.expectedLastPage === 1,
      ),
      'status delta carries the reader baseline',
    )
    assert.ok(
      firstDelta.some((delta) => delta.op === 'add-tag' && delta.value === 'external2') &&
        firstDelta.some((delta) => delta.op === 'add-tag' && delta.value === 'reader-new'),
      'tag delta is carried separately',
    )

    // Clearing the local status draft leaves only tag additions.
    await panel.locator('select').selectOption('已读')
    await panel.getByRole('button', { name: '保存标签和状态', exact: true }).click()
    const merged = await poll(
      page,
      () => {
        const snap = window.__RD_TEST__?.snapshot()
        const updates = snap?.logs.filter((log) => log.method === 'paper.properties.update') ?? []
        if (updates.length < 2 || updates[1].finishedAt === undefined) return null
        const meta = window.__RD_TEST__.noteMetaSnapshot('fixture-paper')
        if (!meta.tags.includes('reader-new')) return null
        const text = document.querySelector('[data-rd-tools-panel-body]')?.innerText ?? ''
        return { meta, second: updates[1], text }
      },
      undefined,
      { message: 'tag-only retry merges with external tag/status', timeout: 6000 },
    )
    assert.deepEqual([...merged.meta.tags].sort(), ['external', 'external2', 'orig', 'reader-new'])
    assert.equal(merged.meta.status, '待读')
    assert.equal(merged.meta.lastPage, 2)
    assert.ok(
      merged.second.payload.delta.every((delta) => delta.op === 'add-tag'),
      'retry after clearing the draft status sends tags only',
    )
    assert.ok(merged.text.includes('已保存标签和状态'))
    assert.deepEqual(await page.evaluate(() => window.__RD_TEST__.snapshot().errors), [])
  })
})

test('D03: overlapping progress saves are single-flight and send only the latest page with the refreshed baseline', async () => {
  await withPage('d03-progress-single-flight', async (page) => {
    await page.goto(`${origin}/workbench.html?d03=1&thumbs=3`, {
      waitUntil: 'domcontentloaded',
    })
    await poll(
      page,
      () => (window.__RD_TEST__?.snapshot().ready === true ? true : null),
      undefined,
      { message: 'D03 single-flight workbench ready', timeout: 15000 },
    )
    await page.evaluate(() => {
      const api = window.__RD_TEST__
      if (!api) throw new Error('missing test api')
      api.setNoteMetaState('fixture-paper', {
        tags: ['orig'],
        status: '在读',
        lastPage: 1,
      })
      api.setDelay('paper.lastPage.set', 'fixture-paper', 1300)
    })
    await page.locator('button[title="打开阅读器继续阅读"]').first().click()
    await poll(
      page,
      () => {
        const log = window.__RD_TEST__
          ?.snapshot()
          .logs.find((entry) => entry.method === 'note.meta.get' && entry.finishedAt !== undefined)
        return document.querySelector('[data-rd-reader-back]') !== null &&
          document.querySelector('[data-rd-page="1"] canvas[data-painted="1"]') !== null &&
          log !== undefined
          ? true
          : null
      },
      undefined,
      { message: 'D03 single-flight reader loaded', timeout: 30000 },
    )
    await poll(
      page,
      () =>
        document.querySelector('[data-rd-scroll-root="page"]') !== null &&
        document.querySelector('[data-rd-page="2"]') !== null
          ? true
          : null,
      undefined,
      { message: 'D03 single-flight reader geometry for pages 1 and 2', timeout: 10000 },
    )
    await scrollR01To(page, 2, 0)
    const firstInFlight = await poll(
      page,
      () => {
        const calls = (window.__RD_TEST__?.snapshot().logs ?? []).filter(
          (entry) => entry.method === 'paper.lastPage.set',
        )
        if (calls.length !== 1 || calls[0].finishedAt !== undefined) return null
        return calls[0].payload
      },
      undefined,
      { message: 'page-2 progress RPC is in flight', timeout: 5000 },
    )
    assert.equal(firstInFlight.page, 2)
    assert.equal(firstInFlight.expectedStatus, '在读')
    assert.equal(firstInFlight.expectedLastPage, 1)

    // Page 3 arrives while page 2 is still in flight. Its debounce timer must
    // coalesce into one pending slot, not start a second request with stale refs.
    await scrollR01To(page, 3, 0)
    await page.waitForTimeout(900)
    const duringFlight = await page.evaluate(
      () =>
        window.__RD_TEST__.snapshot().logs.filter((entry) => entry.method === 'paper.lastPage.set')
          .length,
    )
    assert.equal(duringFlight, 1, 'no second progress RPC overlaps the first')

    const settled = await poll(
      page,
      () => {
        const calls = (window.__RD_TEST__?.snapshot().logs ?? []).filter(
          (entry) => entry.method === 'paper.lastPage.set',
        )
        const meta = window.__RD_TEST__?.noteMetaSnapshot('fixture-paper')
        if (calls.length < 2 || calls[1].finishedAt === undefined) return null
        if (meta?.lastPage !== 3) return null
        return { calls, meta }
      },
      undefined,
      { message: 'latest page 3 saved after page-2 request settled', timeout: 12000 },
    )
    assert.equal(settled.calls.length, 2, 'only page 2 then the latest page 3 are sent')
    assert.equal(settled.calls[0].payload.page, 2)
    assert.equal(settled.calls[0].payload.expectedLastPage, 1)
    assert.equal(settled.calls[1].payload.page, 3)
    assert.equal(settled.calls[1].payload.expectedStatus, '在读')
    assert.equal(settled.calls[1].payload.expectedLastPage, 2)
    assert.equal(settled.calls[1].ok, true)
    assert.equal(settled.meta.lastPage, 3)
    assert.equal(settled.meta.status, '在读')
    assert.deepEqual(settled.meta.tags, ['orig'])
    assert.deepEqual(await page.evaluate(() => window.__RD_TEST__.snapshot().errors), [])
  })
})

test('D03: a progress conflict refreshes status/page baselines, stops automatic retry, and the next explicit page uses the external baseline', async () => {
  await withPage('d03-progress-conflict-refresh', async (page) => {
    await page.goto(`${origin}/workbench.html?d03=1&thumbs=3`, {
      waitUntil: 'domcontentloaded',
    })
    await poll(
      page,
      () => (window.__RD_TEST__?.snapshot().ready === true ? true : null),
      undefined,
      { message: 'D03 conflict refresh workbench ready', timeout: 15000 },
    )
    await page.evaluate(() => {
      const api = window.__RD_TEST__
      if (!api) throw new Error('missing test api')
      api.setNoteMetaState('fixture-paper', {
        tags: ['orig'],
        status: '在读',
        lastPage: 1,
      })
      api.setDelay('paper.lastPage.set', 'fixture-paper', 1200)
    })
    await page.locator('button[title="打开阅读器继续阅读"]').first().click()
    await poll(
      page,
      () => {
        const log = window.__RD_TEST__
          ?.snapshot()
          .logs.find((entry) => entry.method === 'note.meta.get' && entry.finishedAt !== undefined)
        return document.querySelector('[data-rd-reader-back]') !== null &&
          document.querySelector('[data-rd-page="1"] canvas[data-painted="1"]') !== null &&
          log !== undefined
          ? true
          : null
      },
      undefined,
      { message: 'D03 conflict refresh reader loaded', timeout: 30000 },
    )
    await poll(
      page,
      () =>
        document.querySelector('[data-rd-scroll-root="page"]') !== null &&
        document.querySelector('[data-rd-page="2"]') !== null
          ? true
          : null,
      undefined,
      { message: 'D03 conflict refresh reader geometry for pages 1 and 2', timeout: 10000 },
    )
    await scrollR01To(page, 2, 0)
    await poll(
      page,
      () => {
        const calls = (window.__RD_TEST__?.snapshot().logs ?? []).filter(
          (entry) => entry.method === 'paper.lastPage.set',
        )
        return calls.length === 1 && calls[0].finishedAt === undefined ? true : null
      },
      undefined,
      { message: 'page-2 progress RPC is in flight before external edit', timeout: 5000 },
    )
    await page.evaluate(() => {
      window.__RD_TEST__.externalNoteChange('fixture-paper', {
        tags: ['orig', 'external'],
        status: '已读',
        lastPage: 1,
      })
    })
    const conflict = await poll(
      page,
      () => {
        const calls = (window.__RD_TEST__?.snapshot().logs ?? []).filter(
          (entry) => entry.method === 'paper.lastPage.set',
        )
        if (calls.length !== 1 || calls[0].finishedAt === undefined) return null
        if (calls[0].ok !== false || calls[0].errorCode !== 'ERR_WRITE_CONFLICT') return null
        return calls[0]
      },
      undefined,
      { message: 'stale page-2 progress conflicts', timeout: 6000 },
    )
    assert.equal(conflict.payload.expectedStatus, '在读')
    assert.equal(conflict.payload.expectedLastPage, 1)
    // Conflict refresh completes (note.meta.get + paper.lastPage.get) before
    // the user does anything else; no automatic retry is issued.
    await poll(
      page,
      () => {
        const snap = window.__RD_TEST__.snapshot()
        const refreshReads = snap.logs.filter((entry) => entry.method === 'paper.lastPage.get')
        return (
          refreshReads.length >= 1 && refreshReads.every((entry) => entry.finishedAt !== undefined)
        )
      },
      undefined,
      { message: 'conflict refreshed metadata and last-page baseline', timeout: 5000 },
    )
    await page.waitForTimeout(900)
    const noRetry = await page.evaluate(
      () =>
        window.__RD_TEST__.snapshot().logs.filter((entry) => entry.method === 'paper.lastPage.set')
          .length,
    )
    assert.equal(noRetry, 1, 'conflict stops automatic retries')

    await page.locator('button[title="笔记与摘要、只读笔记预览"]').click()
    await page.getByRole('menuitem', { name: '展开笔记与摘要', exact: true }).click()
    const conflictText = await page.locator('[data-rd-tools-panel-body]').innerText()
    assert.ok(conflictText.includes('阅读进度未保存'), 'conflict remains visible to the user')

    // Next explicit page change uses the refreshed 已读 / page-1 baseline.
    await page.evaluate(() => window.__RD_TEST__.setDelay('paper.lastPage.set', 'fixture-paper', 0))
    await scrollR01To(page, 3, 0)
    const retried = await poll(
      page,
      () => {
        const calls = (window.__RD_TEST__?.snapshot().logs ?? []).filter(
          (entry) => entry.method === 'paper.lastPage.set',
        )
        const meta = window.__RD_TEST__?.noteMetaSnapshot('fixture-paper')
        if (calls.length < 2 || calls[1].finishedAt === undefined) return null
        if (meta?.lastPage !== 3) return null
        return { call: calls[1], meta }
      },
      undefined,
      { message: 'new page uses the refreshed baseline', timeout: 6000 },
    )
    assert.equal(retried.call.payload.page, 3)
    assert.equal(retried.call.payload.expectedStatus, '已读')
    assert.equal(retried.call.payload.expectedLastPage, 1)
    assert.equal(retried.call.ok, true)
    assert.equal(retried.meta.status, '已读')
    assert.equal(retried.meta.lastPage, 3)
    assert.deepEqual(retried.meta.tags, ['orig', 'external'])
    assert.deepEqual(await page.evaluate(() => window.__RD_TEST__.snapshot().errors), [])
  })
})

test('D03: library quick status, reset and batch send each paper explicit observed baselines', async () => {
  await withPage('d03-library-explicit-baselines', async (page) => {
    await page.goto(`${origin}/library.html`, { waitUntil: 'domcontentloaded' })
    await poll(
      page,
      () => {
        const snap = window.__RD_LIB_TEST__?.snapshot()
        return snap && snap.rows === 50 && snap.papersCount === 120 ? true : null
      },
      undefined,
      { message: 'D03 library fixture loaded', timeout: 10000 },
    )
    await page.evaluate(() => {
      const api = window.__RD_LIB_TEST__
      if (!api) throw new Error('missing library test api')
      api.setReadingState('p120', '在读', 2)
      api.setReadingState('p119', '在读', 3)
      api.setReadingState('p118', '待读', 1)
      api.setReadingState('p117', '在读', 4)
      api.setReadingState('p116', '已读', 7)
    })
    const beforeQueries = await page.evaluate(
      () => window.__RD_LIB_TEST__.snapshot().queryCalls.length,
    )
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await poll(
      page,
      ({ before }) => {
        const snap = window.__RD_LIB_TEST__?.snapshot()
        if (!snap || snap.queryCalls.length <= before) return null
        return snap.queryCalls.every((entry) => entry.finished) ? true : null
      },
      { before: beforeQueries },
      { message: 'D03 library refreshed seeded reading states', timeout: 10000 },
    )
    const updateLogs = async (expectedCount) =>
      await poll(
        page,
        ({ count }) => {
          const updates = (window.__RD_LIB_TEST__?.snapshot().logs ?? []).filter(
            (entry) => entry.method === 'paper.properties.update',
          )
          if (updates.length < count || updates.some((entry) => !entry.finished)) return null
          return updates.map((entry) => ({ payload: entry.payload }))
        },
        { count: expectedCount },
        { message: `D03 library emitted ${expectedCount} property updates`, timeout: 8000 },
      )

    // Quick status: p120 was observed as 在读 / article page 2.
    await page.locator('#lib-row-p120').click()
    await poll(
      page,
      () => document.querySelector('#lib-row-p120')?.getAttribute('data-focused') === 'true',
      undefined,
      { message: 'D03 library focused p120', timeout: 5000 },
    )
    await page
      .getByRole('group', { name: '阅读状态' })
      .getByRole('button', { name: '已读', exact: true })
      .click()
    const quickLogs = await updateLogs(1)
    assert.equal(quickLogs[0].payload.id, 'p120')
    assert.deepEqual(quickLogs[0].payload.delta, [
      { op: 'set-status', status: '已读', expectedStatus: '在读', expectedLastPage: 2 },
    ])

    // Reset confirmation: p119 was observed as 在读 / page 3; the confirmation
    // must keep that same explicit baseline when it sends resetLastPage.
    await page.locator('#lib-row-p119').click()
    await poll(
      page,
      () => document.querySelector('#lib-row-p119')?.getAttribute('data-focused') === 'true',
      undefined,
      { message: 'D03 library focused p119', timeout: 5000 },
    )
    await page
      .getByRole('group', { name: '阅读状态' })
      .getByRole('button', { name: '待读', exact: true })
      .click()
    await page.getByRole('button', { name: '重置页码并标为待读', exact: true }).click()
    const resetLogs = await updateLogs(2)
    assert.equal(resetLogs[1].payload.id, 'p119')
    assert.deepEqual(resetLogs[1].payload.delta, [
      {
        op: 'set-status',
        status: '待读',
        resetLastPage: true,
        expectedStatus: '在读',
        expectedLastPage: 3,
      },
    ])

    // Batch mark-read: each selected paper carries its own observed baseline.
    await page.locator('#lib-row-p118').click()
    await page.locator('#lib-row-p117').click({ modifiers: ['Control'] })
    await page.locator('#lib-row-p116').click({ modifiers: ['Control'] })
    const batchButton = page.getByRole('button', {
      name: '将所选全部标为已读',
      exact: true,
    })
    await batchButton.waitFor({ state: 'visible', timeout: 5000 })
    await batchButton.click()
    const allLogs = await updateLogs(5)
    const byPaper = new Map(allLogs.map((entry) => [entry.payload.id, entry.payload.delta]))
    assert.deepEqual(byPaper.get('p118'), [
      { op: 'set-status', status: '已读', expectedStatus: '待读', expectedLastPage: 1 },
    ])
    assert.deepEqual(byPaper.get('p117'), [
      { op: 'set-status', status: '已读', expectedStatus: '在读', expectedLastPage: 4 },
    ])
    assert.deepEqual(byPaper.get('p116'), [
      { op: 'set-status', status: '已读', expectedStatus: '已读', expectedLastPage: 7 },
    ])
    assert.deepEqual(await page.evaluate(() => window.__RD_LIB_TEST__.snapshot().errors), [])
  })
})

// T01/T05 browser replay additions for tests/browser/run.mjs.
// Paste immediately before `async function main() {` in run.mjs (the runner
// already defines test/withPage/poll/origin). entry-bilingual.tsx supports:
//   ?fixture=two-tables  -> page 8, two aligned tables, 11 final translatable units, graphics: []
//   ?fixture=late-media  -> page 10, graphics initially undefined; __RD_TEST__.setGraphics(rules) supplies rules later
//   ?fixture=continuation -> pages 8 + 9 sharing one memoCache; page 9 repeats bare "Table 2"
// __RD_TEST__ additionally exposes setGraphics(graphics|undefined), unmount(), toolbar().
// Existing snapshot fields/URL parameters are unchanged.

const t01LateGraphics = [
  { x: 98 / 612, y: 120 / 792, width: 210 / 612, height: 1.2 / 792 },
  { x: 98 / 612, y: 174 / 792, width: 210 / 612, height: 1.2 / 792 },
]

test('T01: real MirrorPage sends only two table captions and nine prose blocks for two tables in four batches', async () => {
  await withPage('t01-two-tables', async (page) => {
    await page.goto(`${origin}/bilingual.html?fixture=two-tables`, {
      waitUntil: 'domcontentloaded',
    })
    const done = await poll(
      page,
      () => {
        const api = window.__RD_TEST__
        if (!api) return null
        const snapshot = api.snapshot()
        if (snapshot.errors.length > 0) return null
        const article = document.querySelector('[data-rd-mirror-page="8"]')
        if (!article) return null
        const latest = snapshot.statuses.filter((status) => status.page === 8).at(-1)
        if (
          !latest ||
          latest.state !== 'complete' ||
          latest.translated !== 11 ||
          latest.total !== 11
        ) {
          return null
        }
        const calls = snapshot.rpcLogs.filter(
          (log) => log.endpoint === 'translate.inline' && log.payload.page === 8,
        )
        if (calls.length === 0 || calls.some((log) => log.finishedAt === undefined)) return null
        return {
          batches: calls.map((log) =>
            log.payload.units.map((unit) => ({
              id: unit.id,
              kind: unit.kind,
              text: unit.text,
            })),
          ),
          status: { ...latest },
          toolbar: api.toolbar(),
          tables: article.querySelectorAll('[data-rd-kind="table"]').length,
          captions: article.querySelectorAll('[data-rd-kind="caption"]').length,
          flowItems: article.querySelectorAll('[data-rd-flow-item]').length,
          zh: [...article.querySelectorAll('[data-rd-zh="1"]')].map(
            (element) => element.textContent ?? '',
          ),
          errors: snapshot.errors,
        }
      },
      undefined,
      { message: 'two-table T01 replay completes', timeout: 15000 },
    )
    const units = done.batches.flat()
    assert.equal(done.batches.length, 4, '11 final units pack into four batches')
    for (const batch of done.batches) {
      assert.ok(batch.length >= 1 && batch.length <= 6, 'each batch respects maxUnits=6')
    }
    assert.equal(units.length, 11)
    assert.equal(new Set(units.map((unit) => unit.id)).size, 11, 'no unit id is sent twice')
    assert.equal(units.filter((unit) => unit.kind === 'caption').length, 2)
    assert.equal(units.filter((unit) => unit.kind === 'body').length, 9)
    assert.ok(units.some((unit) => unit.text.startsWith('Table 1.')))
    assert.ok(units.some((unit) => unit.text.startsWith('Table 2.')))
    for (const numeric of [
      '84.10',
      '12.30',
      '70.25',
      '18.40',
      '61.40',
      '21.80',
      '91.20',
      '+2.10',
      '88.40',
      '+0.80',
      '86.10',
      '-1.10',
    ]) {
      assert.ok(
        units.every((unit) => !unit.text.includes(numeric)),
        `table cell value ${numeric} must never be sent for translation`,
      )
    }
    assert.equal(done.tables, 2, 'both original tables stay as cropped art blocks')
    assert.equal(done.captions, 2, 'both captions stay translated prose')
    assert.equal(done.flowItems, 11, 'only the 11 final visible prose/caption blocks render')
    assert.equal(done.zh.length, 11)
    assert.equal(done.status.translated, 11)
    assert.equal(done.status.pending, 0)
    assert.equal(done.status.failed, 0)
    assert.ok(!done.status.mediaFallback, 'ready media never enters the fallback notice state')
    assert.equal(done.toolbar.label, '右页已译 11/11 段 · 可读中文版式')
    assert.deepEqual(done.errors, [])
  })
})

test('T01: fallback translates text first, flags the missing media, then late graphics hide the covered row without another request', async () => {
  await withPage('t01-late-media', async (page) => {
    await page.goto(`${origin}/bilingual.html?fixture=late-media`, {
      waitUntil: 'domcontentloaded',
    })
    await poll(
      page,
      () => {
        const api = window.__RD_TEST__
        return api && document.querySelector('[data-rd-mirror-page="10"]') ? true : null
      },
      undefined,
      { message: 'late-media mirror page mounts', timeout: 15000 },
    )
    await page.waitForTimeout(250)
    const beforeGrace = await page.evaluate(() => {
      const api = window.__RD_TEST__
      const snapshot = api.snapshot()
      return {
        calls: snapshot.rpcLogs.filter((log) => log.endpoint === 'translate.inline').length,
        errors: snapshot.errors,
      }
    })
    assert.equal(beforeGrace.calls, 0, 'no prose is sent while the media grace is still open')
    assert.deepEqual(beforeGrace.errors, [])

    const fallback = await poll(
      page,
      () => {
        const api = window.__RD_TEST__
        if (!api) return null
        const snapshot = api.snapshot()
        const latest = snapshot.statuses.filter((status) => status.page === 10).at(-1)
        if (
          !latest ||
          latest.state !== 'complete' ||
          latest.mediaFallback !== true ||
          latest.translated !== 3 ||
          latest.total !== 3
        ) {
          return null
        }
        const calls = snapshot.rpcLogs.filter((log) => log.endpoint === 'translate.inline')
        if (calls.length !== 1 || calls[0].finishedAt === undefined) return null
        return {
          units: calls[0].payload.units.map((unit) => ({ id: unit.id, text: unit.text })),
          status: { ...latest },
          toolbar: api.toolbar(),
          zh: [...document.querySelectorAll('[data-rd-zh="1"]')].map(
            (element) => element.textContent ?? '',
          ),
          errors: snapshot.errors,
        }
      },
      undefined,
      {
        message: 'bounded media grace falls back to text and completes with notice',
        timeout: 5000,
      },
    )
    assert.equal(fallback.units.length, 3)
    assert.ok(fallback.units.some((unit) => unit.text === '84.10 12.30 70.25'))
    assert.equal(fallback.status.mediaFallback, true)
    assert.ok(fallback.toolbar.label.includes('图像未就绪，先译正文'))
    assert.ok(
      !fallback.toolbar.label.includes('可读中文版式'),
      'fallback is not silent normal completion',
    )
    assert.equal(fallback.zh.length, 3)

    await page.evaluate((rules) => window.__RD_TEST__.setGraphics(rules), t01LateGraphics)
    const refined = await poll(
      page,
      () => {
        const api = window.__RD_TEST__
        if (!api) return null
        const snapshot = api.snapshot()
        const article = document.querySelector('[data-rd-mirror-page="10"]')
        const latest = snapshot.statuses.filter((status) => status.page === 10).at(-1)
        if (!article || !latest) return null
        if (
          latest.state !== 'complete' ||
          latest.mediaFallback === true ||
          latest.translated !== 2 ||
          latest.total !== 2 ||
          latest.pending !== 0 ||
          latest.failed !== 0
        ) {
          return null
        }
        const calls = snapshot.rpcLogs.filter((log) => log.endpoint === 'translate.inline')
        if (calls.length !== 1) return null
        return {
          calls: calls.length,
          firstBatchUnits: calls[0].payload.units.map((unit) => unit.id),
          status: { ...latest },
          toolbar: api.toolbar(),
          tables: article.querySelectorAll('[data-rd-kind="table"]').length,
          captions: article.querySelectorAll('[data-rd-kind="caption"]').length,
          flowItems: article.querySelectorAll('[data-rd-flow-item]').length,
          blockIds: [...article.querySelectorAll('[data-rd-block]')].map(
            (element) => element.getAttribute('data-rd-block') ?? '',
          ),
          zh: [...article.querySelectorAll('[data-rd-zh="1"]')].map(
            (element) => element.textContent ?? '',
          ),
          text: article.innerText,
          errors: snapshot.errors,
        }
      },
      undefined,
      { message: 'late graphics refine the fallback result in place', timeout: 5000 },
    )
    assert.equal(refined.calls, 1, 'late graphics never resend already accepted prose')
    assert.equal(refined.firstBatchUnits.length, 3, 'fallback sent the determinable text blocks')
    assert.equal(refined.status.translated, 2)
    assert.equal(refined.status.total, 2)
    assert.equal(refined.status.pending, 0)
    assert.equal(refined.status.failed, 0)
    assert.ok(!refined.status.mediaFallback)
    assert.equal(refined.toolbar.label, '右页已译 2/2 段 · 可读中文版式')
    assert.equal(refined.tables, 1)
    assert.equal(refined.captions, 1)
    assert.equal(refined.flowItems, 2)
    assert.equal(new Set(refined.blockIds).size, refined.blockIds.length, 'no duplicate block ids')
    assert.equal(refined.zh.length, 2)
    assert.ok(refined.zh.some((text) => text.includes('Table 9')))
    assert.ok(refined.zh.some((text) => text.includes('original table pixels')))
    assert.ok(!refined.zh.join('\n').includes('84.10'), 'covered numeric row stays hidden')
    assert.ok(!refined.text.includes('84.10 12.30 70.25'))
    assert.deepEqual(refined.errors, [])
  })
})

test('T01: media grace timers are cleared on deactivation and unmount', async () => {
  await withPage('t01-grace-cleanup', async (page) => {
    await page.goto(`${origin}/bilingual.html?fixture=late-media`, {
      waitUntil: 'domcontentloaded',
    })
    await poll(
      page,
      () => {
        const api = window.__RD_TEST__
        return api && document.querySelector('[data-rd-mirror-page="10"]') ? true : null
      },
      undefined,
      { message: 'late-media mirror mounts for cleanup check', timeout: 15000 },
    )
    await page.evaluate(() => window.__RD_TEST__.setActive(false))
    await page.waitForTimeout(1000)
    const inactive = await page.evaluate(() => {
      const api = window.__RD_TEST__
      const snapshot = api.snapshot()
      return {
        calls: snapshot.rpcLogs.filter((log) => log.endpoint === 'translate.inline').length,
        errors: snapshot.errors,
      }
    })
    assert.equal(inactive.calls, 0, 'inactive page must not fire a stale grace timer')
    assert.deepEqual(inactive.errors, [])

    await page.evaluate(() => window.__RD_TEST__.setActive(true))
    const resumed = await poll(
      page,
      () => {
        const api = window.__RD_TEST__
        const snapshot = api.snapshot()
        const latest = snapshot.statuses.filter((status) => status.page === 10).at(-1)
        const calls = snapshot.rpcLogs.filter((log) => log.endpoint === 'translate.inline')
        if (!latest || latest.state !== 'complete' || latest.mediaFallback !== true) return null
        if (calls.length !== 1 || calls[0].finishedAt === undefined) return null
        return {
          calls: calls.length,
          units: calls[0].payload.units.length,
          errors: snapshot.errors,
        }
      },
      undefined,
      { message: 'reactivation starts a fresh bounded grace and then falls back', timeout: 5000 },
    )
    assert.equal(resumed.calls, 1)
    assert.equal(resumed.units, 3)
    assert.deepEqual(resumed.errors, [])

    await page.goto(`${origin}/bilingual.html?fixture=late-media`, {
      waitUntil: 'domcontentloaded',
    })
    await poll(
      page,
      () => {
        const api = window.__RD_TEST__
        return api && document.querySelector('[data-rd-mirror-page="10"]') ? true : null
      },
      undefined,
      { message: 'late-media mirror remounts for unmount cleanup check', timeout: 15000 },
    )
    await page.evaluate(() => window.__RD_TEST__.unmount())
    await page.waitForTimeout(1000)
    const unmounted = await page.evaluate(() => {
      const api = window.__RD_TEST__
      const snapshot = api.snapshot()
      return {
        calls: snapshot.rpcLogs.filter((log) => log.endpoint === 'translate.inline').length,
        errors: snapshot.errors,
      }
    })
    assert.equal(unmounted.calls, 0, 'unmount/page switch clears the pending media grace timer')
    assert.deepEqual(unmounted.errors, [])
  })
})

test('T05: real MirrorPage links the cached page-8 table to the page-9 continuation and shows one badge only on the continued table', async () => {
  await withPage('t05-continuation', async (page) => {
    await page.goto(`${origin}/bilingual.html?fixture=continuation`, {
      waitUntil: 'domcontentloaded',
    })
    const result = await poll(
      page,
      () => {
        const api = window.__RD_TEST__
        if (!api) return null
        const snapshot = api.snapshot()
        if (snapshot.errors.length > 0) return null
        const page8 = document.querySelector('[data-rd-mirror-page="8"]')
        const page9 = document.querySelector('[data-rd-mirror-page="9"]')
        if (!page8 || !page9) return null
        const status8 = snapshot.statuses.filter((status) => status.page === 8).at(-1)
        const status9 = snapshot.statuses.filter((status) => status.page === 9).at(-1)
        if (!status8 || !status9) return null
        if (status8.state !== 'complete' || status9.state !== 'complete') return null
        const firstTable = document.querySelector('[data-rd-block="p8-table-1"]')
        const secondTable = document.querySelector('[data-rd-block="p9-table-1"]')
        if (!firstTable || !secondTable) return null
        if (secondTable.getAttribute('data-rd-table-continued') !== '1') return null
        const badges = [...document.querySelectorAll('[data-rd-continuation-badge]')].map(
          (badge) => ({
            text: badge.textContent ?? '',
            owner: badge.closest('[data-rd-block]')?.getAttribute('data-rd-block') ?? null,
          }),
        )
        return {
          status8: { ...status8 },
          status9: { ...status9 },
          firstTable: {
            continued: firstTable.getAttribute('data-rd-table-continued'),
            continuationOf: firstTable.getAttribute('data-rd-table-continuation-of'),
            continuedTo: firstTable.getAttribute('data-rd-table-continued-to'),
          },
          secondTable: {
            continued: secondTable.getAttribute('data-rd-table-continued'),
            continuationOf: secondTable.getAttribute('data-rd-table-continuation-of'),
            continuedTo: secondTable.getAttribute('data-rd-table-continued-to'),
          },
          badges,
          tables: document.querySelectorAll('[data-rd-kind="table"]').length,
          captions: [...document.querySelectorAll('[data-rd-kind="caption"]')].map((caption) => ({
            id: caption.getAttribute('data-rd-block'),
            kind: caption.getAttribute('data-rd-kind'),
            text: caption.textContent ?? '',
          })),
          calls: snapshot.rpcLogs
            .filter((log) => log.endpoint === 'translate.inline')
            .map((log) => ({
              page: log.payload.page,
              finished: log.finishedAt !== undefined,
              units: log.payload.units.map((unit) => ({
                id: unit.id,
                kind: unit.kind,
                text: unit.text,
              })),
            })),
          errors: snapshot.errors,
        }
      },
      undefined,
      { message: 'cross-page continuation badge appears on page 9', timeout: 15000 },
    )
    assert.equal(result.status8.translated, 1)
    assert.equal(result.status9.translated, 1)
    assert.equal(result.tables, 2)
    assert.equal(result.badges.length, 1)
    assert.deepEqual(result.badges[0], { text: '续表', owner: 'p9-table-1' })
    assert.equal(result.firstTable.continued, '0')
    assert.equal(result.firstTable.continuationOf, null)
    assert.equal(result.firstTable.continuedTo, 'p9-table-1')
    assert.equal(result.secondTable.continued, '1')
    assert.equal(result.secondTable.continuationOf, 'p8-table-1')
    assert.equal(result.secondTable.continuedTo, null)
    assert.equal(result.captions.length, 2)
    assert.deepEqual(result.captions.map((caption) => caption.id).sort(), ['p8-b0', 'p9-b0'])
    for (const caption of result.captions) {
      assert.equal(caption.kind, 'caption')
      assert.ok(caption.text.includes('Table 2'))
      assert.ok(!caption.text.includes('续表'), 'the caption itself is not rewritten or upgraded')
    }
    assert.equal(result.calls.length, 2, 'one single-unit batch per page')
    assert.deepEqual(
      result.calls.map((call) => call.page).sort((first, second) => first - second),
      [8, 9],
    )
    for (const call of result.calls) {
      assert.ok(call.finished)
      assert.equal(call.units.length, 1)
      assert.equal(call.units[0].kind, 'caption')
      assert.equal(call.units[0].text, 'Table 2')
    }
    assert.deepEqual(result.errors, [])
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

  // Optional local triage: RD_BROWSER_FILTER="R01|R02" runs matching tests only.
  const nameFilter = process.env.RD_BROWSER_FILTER?.trim() ?? ''
  const selected = nameFilter
    ? tests.filter((entry) => nameFilter.split('|').some((part) => entry.name.includes(part)))
    : tests
  if (nameFilter) {
    console.log(
      `[filter] RD_BROWSER_FILTER=${JSON.stringify(nameFilter)}: ${selected.length}/${tests.length} tests\n`,
    )
  }
  for (const entry of selected) {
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
  if (passed + failed === tests.length && failed === 0 && !setupFailed) {
    rmSync(runDir, { recursive: true, force: true })
  } else {
    console.error(`\nArtifacts kept at: ${runDir}`)
  }
}
