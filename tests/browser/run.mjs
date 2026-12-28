#!/usr/bin/env node
/**
 * Reproducible browser-layer tests for Interlinear.
 *
 * Bundles small test entries (real React 18 + real components + real PDF.js)
 * with esbuild into an isolated OS temp directory, serves them from a local
 * HTTP server, and drives them with headless Playwright Chromium. RPC replies
 * and their latency are mocked in-page; no Host, vault, model or real user
 * PDF is involved.
 *
 * Usage: npm run test:browser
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
    '<title>Interlinear browser fixture</title>',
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
      const multiPageFixture = /^\/fixtures\/reading-fixture-(\d+)\.pdf$/.exec(url.pathname)
      if (multiPageFixture !== null) {
        const pages = Number(multiPageFixture[1])
        if (!Number.isInteger(pages) || pages < 3 || pages > 32) {
          response.writeHead(404, headers)
          response.end('invalid fixture page count')
          return
        }
        response.writeHead(200, { ...headers, 'content-type': 'application/pdf' })
        response.end(buildMiniPdf(pages))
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
      define: {
        'process.env.NODE_ENV': '"production"',
        __RD_PACKAGE_NAME__: '"dsh-interlinear"',
      },
      alias: {
        '@deepseek-ai/dsh-client-ui-primitives': path.join(here, 'primitives-stub.tsx'),
      },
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
        return {
          text: document.body.innerText,
          snapshot,
          view: document.querySelector('[data-rd-view]')?.getAttribute('data-rd-view') ?? null,
          h1Count: document.querySelectorAll('h1').length,
        }
      },
      undefined,
      { message: 'library.query RPC in flight', timeout: 5000 },
    )
    assert.equal(
      early.view,
      'library',
      'L05b: Workbench library view marker renders before the reply',
    )
    assert.equal(early.h1Count, 0, 'L05b: library has no duplicate global h1 page title')
    assert.ok(!early.text.includes('科研工作台'), 'L05b: old global 科研工作台 page header is gone')
    assert.ok(
      !early.text.includes('把一篇论文真正读懂'),
      'L05b: old global subtitle is gone from the library view',
    )
    assert.match(early.text, /论文库/, 'LibraryWorkspace renders its own library name')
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
    const { scopeViewId, ...initialQueryPayload } = firstQuery.payload
    assert.match(
      String(scopeViewId),
      /^[A-Za-z0-9_-]{8,128}$/,
      'initial library query carries a stable scope view id',
    )
    assert.deepEqual(
      initialQueryPayload,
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
    // R06: the notes/summary overlay is now a modal dialog; the background
    // topbar (including ← 论文库) is inert until it is explicitly closed.
    await closeNotesOverlay(page)
    await backA04ToLibrary(page)

    // B intervenes and must be clean.
    await openA04Paper(page, A04_B_ID, A04_B_TITLE)
    await waitA04Reader(page, A04_B_TITLE)
    await backA04ToLibrary(page)

    // A2: its fast replies become the visible state.
    await openA04Paper(page, A04_A_ID, A04_A_TITLE)
    await waitA04Reader(page, A04_A_TITLE)
    // R06: the modal overlay was closed before leaving; reopen it on A2 to
    // inspect the summary/tags panel that A1's stale replies must not replace.
    await page.locator('button[title="笔记与摘要、只读笔记预览"]').click()
    await page.getByRole('menuitem', { name: '展开笔记与摘要', exact: true }).click()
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
    // R06: the modal overlay makes the topbar inert, so close it before using 问 AI.
    await closeNotesOverlay(page)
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
    // R06: reopen the modal overlay to inspect A2's summary/tags after A1 landed.
    await page.locator('button[title="笔记与摘要、只读笔记预览"]').click()
    await page.getByRole('menuitem', { name: '展开笔记与摘要', exact: true }).click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-tools-panel-body]') !== null ? true : null),
      undefined,
      { message: 'A04 notes overlay reopened after A1 replies landed', timeout: 5000 },
    )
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
    // R06: close the modal overlay before navigating back from the inert topbar.
    await closeNotesOverlay(page)
    await backA04ToLibrary(page)

    await openA04Paper(page, A04_B_ID, A04_B_TITLE)
    await waitA04Reader(page, A04_B_TITLE)
    await backA04ToLibrary(page)

    await openA04Paper(page, A04_A_ID, A04_A_TITLE)
    // R06: reopen the modal drawer to inspect A2's highlight list.
    await page.locator('button[title="笔记与摘要、只读笔记预览"]').click()
    await page.getByRole('menuitem', { name: '展开笔记与摘要', exact: true }).click()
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
async function openR01Reader(page, query = '', paintedPage = 1) {
  await page.goto(`${origin}/workbench.html${query}`, { waitUntil: 'domcontentloaded' })
  await poll(page, () => (window.__RD_TEST__?.snapshot().ready === true ? true : null), undefined, {
    message: 'R01/R02 workbench ready',
    timeout: 15000,
  })
  await page.locator('button[title="打开阅读器继续阅读"]').first().click()
  await poll(
    page,
    (expectedPage) =>
      document.querySelector('[data-rd-reader-back]') !== null &&
      document.querySelector(`[data-rd-page="${expectedPage}"] canvas[data-painted="1"]`) !== null
        ? true
        : null,
    paintedPage,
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
    const completed = await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.batchCalls.length < 1) return null
        if (snapshot.batchCalls.some((call) => !call.finished)) return null
        if (snapshot.lastBatchResult === null) return null
        if (snapshot.paperStates.p118.status !== '已读') return null
        return snapshot
      },
      undefined,
      { message: 'D03 library batch finished with per-item baselines', timeout: 8000 },
    )
    assert.equal(completed.updateCalls, 2, 'batch mark-read adds no legacy update calls')
    const batch = completed.batchCalls.at(-1).payload
    assert.deepEqual(batch.selection.ids, ['p118', 'p117', 'p116'])
    assert.equal(batch.delta, undefined, 'D03 baseline batch uses itemDeltas, not shared delta')
    assert.deepEqual(batch.itemDeltas, [
      {
        id: 'p118',
        delta: [{ op: 'set-status', status: '已读', expectedStatus: '待读', expectedLastPage: 1 }],
      },
      {
        id: 'p117',
        delta: [{ op: 'set-status', status: '已读', expectedStatus: '在读', expectedLastPage: 4 }],
      },
      {
        id: 'p116',
        delta: [{ op: 'set-status', status: '已读', expectedStatus: '已读', expectedLastPage: 7 }],
      },
    ])
    assert.deepEqual(
      completed.itemWrites.map((write) => write.id),
      ['p118', 'p117'],
      'already-read p116 is unchanged and not written',
    )
    assert.deepEqual(
      completed.lastBatchResult.items.map((item) => [item.id, item.status]),
      [
        ['p118', 'saved'],
        ['p117', 'saved'],
        ['p116', 'unchanged'],
      ],
    )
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

test('T05: direct jump mounts only page 9 and prefetches page 8 for the continuation badge; jumping back to page 8 shows no badge or contamination', async () => {
  await withPage('t05-jump-page9-only', async (page) => {
    await page.goto(`${origin}/bilingual.html?fixture=continuation-jump&delayPrev=1800`, {
      waitUntil: 'domcontentloaded',
    })
    // The delayed previous-page prefetch must not block page 9's own body.
    const early = await poll(
      page,
      () => {
        const api = window.__RD_TEST__
        if (!api) return null
        const snapshot = api.snapshot()
        if (snapshot.errors.length > 0) return null
        const page9 = document.querySelector('[data-rd-mirror-page="9"]')
        const table = document.querySelector('[data-rd-block="p9-table-1"]')
        const status9 = snapshot.statuses.filter((status) => status.page === 9).at(-1)
        if (!page9 || !table || !status9 || status9.state !== 'complete') return null
        if (document.querySelector('[data-rd-mirror-page="8"]') !== null) return null
        return {
          translated: status9.translated,
          ownBlocks: page9.querySelectorAll('[data-rd-block]').length,
          tableContinuedNow: table.getAttribute('data-rd-table-continued'),
          badgesNow: document.querySelectorAll('[data-rd-continuation-badge]').length,
          prefetchedNow: snapshot.continuation.prefetchedPages,
          extracts: snapshot.extracts.map((entry) => ({ ...entry })),
          rpcCalls: snapshot.rpcLogs
            .filter((log) => log.endpoint === 'translate.inline')
            .map((log) => ({ page: log.payload.page, id: log.payload.id })),
        }
      },
      undefined,
      {
        message: 'T05 page 9 completes translation before delayed page-8 prefetch arrives',
        timeout: 10000,
      },
    )
    assert.ok(early.translated > 0)
    assert.ok(early.ownBlocks > 0, 'page 9 body/blocks rendered without waiting for page 8')
    assert.equal(early.badgesNow, 0, 'no continuation badge until the previous model arrives')
    assert.equal(early.tableContinuedNow, '0')
    assert.deepEqual(early.prefetchedNow, [])
    assert.ok(
      early.rpcCalls.length > 0 && early.rpcCalls.every((call) => call.page === 9),
      'prefetch does not start translation RPCs for page 8',
    )
    assert.ok(
      early.extracts.some(
        (entry) => entry.page === 8 && entry.source === 'prefetch' && entry.paperId === 'paper-a',
      ),
      'parent prefetch for page 8 is in flight while page 9 is already readable',
    )

    const linked = await poll(
      page,
      () => {
        const api = window.__RD_TEST__
        if (!api) return null
        const snapshot = api.snapshot()
        if (snapshot.errors.length > 0) return null
        const page9 = document.querySelector('[data-rd-mirror-page="9"]')
        const table = document.querySelector('[data-rd-block="p9-table-1"]')
        if (!page9 || !table) return null
        if (table.getAttribute('data-rd-table-continued') !== '1') return null
        const badges = [...document.querySelectorAll('[data-rd-continuation-badge]')].map(
          (badge) => ({
            text: badge.textContent ?? '',
            owner: badge.closest('[data-rd-block]')?.getAttribute('data-rd-block') ?? null,
          }),
        )
        if (badges.length !== 1) return null
        return {
          badges,
          tables: document.querySelectorAll('[data-rd-kind="table"]').length,
          mounted: [...document.querySelectorAll('[data-rd-mirror-page]')].map((element) =>
            element.getAttribute('data-rd-mirror-page'),
          ),
          tableContinued: table.getAttribute('data-rd-table-continued'),
          tableContinuationOf: table.getAttribute('data-rd-table-continuation-of'),
          tableContinuedTo: table.getAttribute('data-rd-table-continued-to'),
          continuation: snapshot.continuation,
          extracts: snapshot.extracts.map((entry) => ({ ...entry })),
          rpcPages: snapshot.rpcLogs
            .filter((log) => log.endpoint === 'translate.inline')
            .map((log) => log.payload.page),
        }
      },
      undefined,
      {
        message: 'T05 direct page-9 mount gains its continuation badge when page-8 prefetch lands',
        timeout: 10000,
      },
    )
    assert.deepEqual(linked.mounted, ['9'], 'page 8 was never mounted as a MirrorPage')
    assert.deepEqual(linked.badges, [{ text: '续表', owner: 'p9-table-1' }])
    assert.equal(linked.tables, 1)
    assert.equal(linked.tableContinued, '1')
    assert.equal(linked.tableContinuationOf, 'p8-table-1')
    assert.equal(linked.tableContinuedTo, null)
    assert.equal(
      linked.extracts.filter((entry) => entry.source === 'mirror' && entry.page === 9).length,
      1,
      'the mounted page 9 extracted its own model once',
    )
    assert.equal(
      linked.extracts.filter((entry) => entry.source === 'mirror' && entry.page === 8).length,
      0,
      'no MirrorPage extraction for unmounted page 8',
    )
    assert.equal(
      linked.extracts.filter((entry) => entry.source === 'prefetch' && entry.page === 8).length,
      1,
      'the parent prefetched page 8 once for link metadata',
    )
    assert.ok(
      linked.rpcPages.length > 0 && linked.rpcPages.every((rpcPage) => rpcPage === 9),
      'only the mounted page 9 requested translation',
    )
    assert.ok(linked.continuation.prefetchedPages.includes(8))

    // Jump back to the first table's page: page 8 mounts alone and must not
    // inherit page 9's "continued" badge or incoming link.
    await page.evaluate(() => window.__RD_TEST__.jumpTo(8))
    const previous = await poll(
      page,
      () => {
        const api = window.__RD_TEST__
        if (!api) return null
        const snapshot = api.snapshot()
        if (snapshot.errors.length > 0) return null
        const page8 = document.querySelector('[data-rd-mirror-page="8"]')
        const page9 = document.querySelector('[data-rd-mirror-page="9"]')
        const table = document.querySelector('[data-rd-block="p8-table-1"]')
        if (!page8 || page9 !== null || !table) return null
        const status8 = snapshot.statuses.filter((status) => status.page === 8).at(-1)
        if (!status8 || status8.state !== 'complete') return null
        return {
          mounted: [...document.querySelectorAll('[data-rd-mirror-page]')].map((element) =>
            element.getAttribute('data-rd-mirror-page'),
          ),
          badges: document.querySelectorAll('[data-rd-continuation-badge]').length,
          firstTable: {
            continued: table.getAttribute('data-rd-table-continued'),
            continuationOf: table.getAttribute('data-rd-table-continuation-of'),
            continuedTo: table.getAttribute('data-rd-table-continued-to'),
          },
          extracts: snapshot.extracts.map((entry) => ({ ...entry })),
          errors: snapshot.errors,
        }
      },
      undefined,
      {
        message: 'T05 jump to page 8 mounts first table without continuation badge',
        timeout: 15000,
      },
    )
    assert.deepEqual(previous.mounted, ['8'])
    assert.equal(previous.badges, 0)
    assert.equal(previous.firstTable.continued, '0')
    assert.equal(previous.firstTable.continuationOf, null)
    assert.equal(previous.firstTable.continuedTo, 'p9-table-1')
    assert.equal(
      previous.extracts.filter((entry) => entry.source === 'mirror' && entry.page === 8).length,
      1,
      'mounting page 8 runs its own real MirrorPage extraction path once',
    )
    assert.equal(
      previous.extracts.filter((entry) => entry.source === 'prefetch' && entry.page === 8).length,
      1,
      'the prefetched page-8 table model is reused by the link store, not prefetched twice',
    )

    // Returning to page 9 must still show exactly one continuation badge and
    // reuse its memoized model rather than re-extracting.
    await page.evaluate(() => window.__RD_TEST__.jumpTo(9))
    const remounted = await poll(
      page,
      () => {
        const api = window.__RD_TEST__
        if (!api) return null
        const snapshot = api.snapshot()
        if (snapshot.errors.length > 0) return null
        const page9 = document.querySelector('[data-rd-mirror-page="9"]')
        const table = document.querySelector('[data-rd-block="p9-table-1"]')
        if (!page9 || !table) return null
        if (table.getAttribute('data-rd-table-continued') !== '1') return null
        const badges = [...document.querySelectorAll('[data-rd-continuation-badge]')].map(
          (badge) => ({
            text: badge.textContent ?? '',
            owner: badge.closest('[data-rd-block]')?.getAttribute('data-rd-block') ?? null,
          }),
        )
        if (badges.length !== 1) return null
        return {
          mounted: [...document.querySelectorAll('[data-rd-mirror-page]')].map((element) =>
            element.getAttribute('data-rd-mirror-page'),
          ),
          badges,
          extracts: snapshot.extracts.map((entry) => ({ ...entry })),
        }
      },
      undefined,
      {
        message: 'T05 returning to page 9 restores only page 9 continuation badge',
        timeout: 10000,
      },
    )
    assert.deepEqual(remounted.mounted, ['9'])
    assert.deepEqual(remounted.badges, [{ text: '续表', owner: 'p9-table-1' }])
    assert.equal(
      remounted.extracts.filter((entry) => entry.source === 'mirror' && entry.page === 9).length,
      1,
      'page 9 memoized model reused on remount',
    )
    assert.equal(
      remounted.extracts.filter((entry) => entry.source === 'mirror' && entry.page === 8).length,
      1,
      'mounting page 8 extracted its real MirrorPage model exactly once',
    )
    console.log(
      `[T05] jump replay ok: page9BeforeBadge=${early.badgesNow} page8OnlyBadges=${previous.badges} remountBadges=${remounted.badges.length}`,
    )
  })
})

test('T05: continuation prefetch is isolated across paper/document identity, fails safe to no badge, and stays bounded on remount', async () => {
  await withPage('t05-prefetch-isolation', async (page) => {
    await page.goto(`${origin}/bilingual.html?fixture=continuation-jump`, {
      waitUntil: 'domcontentloaded',
    })
    await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        const table = document.querySelector('[data-rd-block="p9-table-1"]')
        return snapshot &&
          snapshot.errors.length === 0 &&
          table?.getAttribute('data-rd-table-continued') === '1' &&
          snapshot.continuation.prefetchedPages.includes(8)
          ? true
          : null
      },
      undefined,
      { message: 'T05 initial paper-A continuation ready before isolation replay', timeout: 15000 },
    )

    // Opening another paper/document clears the per-paper memo. A failed
    // previous-page extraction must leave page 9 readable with no stale badge.
    await page.evaluate(() =>
      window.__RD_TEST__.switchContinuationScope({
        paperId: 'paper-b',
        documentKey: 'doc-b1',
        bytesKey: 'b',
        failPrev: true,
      }),
    )
    const failed = await poll(
      page,
      () => {
        const api = window.__RD_TEST__
        if (!api) return null
        const snapshot = api.snapshot()
        if (snapshot.errors.length > 0) return null
        const page9 = document.querySelector('[data-rd-mirror-page="9"]')
        const table = document.querySelector('[data-rd-block="p9-table-1"]')
        if (!page9 || !table) return null
        const bFinished = snapshot.rpcLogs.some(
          (log) =>
            log.endpoint === 'translate.inline' &&
            log.payload.id === 'paper-b' &&
            log.payload.page === 9 &&
            log.finishedAt !== undefined &&
            log.ok === true,
        )
        const bPrefetchAttempted = snapshot.extracts.some(
          (entry) => entry.paperId === 'paper-b' && entry.source === 'prefetch' && entry.page === 8,
        )
        if (!bFinished || !bPrefetchAttempted || snapshot.continuation.inFlight !== 0) return null
        return {
          tableContinued: table.getAttribute('data-rd-table-continued'),
          tableContinuationOf: table.getAttribute('data-rd-table-continuation-of'),
          badges: document.querySelectorAll('[data-rd-continuation-badge]').length,
          mounted: [...document.querySelectorAll('[data-rd-mirror-page]')].map((element) =>
            element.getAttribute('data-rd-mirror-page'),
          ),
          continuation: snapshot.continuation,
          extracts: snapshot.extracts.map((entry) => ({ ...entry })),
          rpcCalls: snapshot.rpcLogs
            .filter((log) => log.endpoint === 'translate.inline')
            .map((log) => ({ id: log.payload.id, page: log.payload.page })),
          errors: snapshot.errors,
        }
      },
      undefined,
      {
        message: 'T05 paper-B page 9 readable while failed page-8 prefetch leaves no badge',
        timeout: 10000,
      },
    )
    assert.deepEqual(failed.mounted, ['9'])
    assert.equal(failed.tableContinued, '0')
    assert.equal(failed.tableContinuationOf, null)
    assert.equal(failed.badges, 0, 'failed prefetch safely falls back to no continuation badge')
    assert.deepEqual(failed.continuation.prefetchedPages, [])
    assert.equal(failed.continuation.inFlight, 0)
    assert.deepEqual(failed.errors, [])
    assert.ok(
      failed.rpcCalls.filter((call) => call.id === 'paper-b').every((call) => call.page === 9),
      'paper B only translated its mounted page 9',
    )
    assert.ok(
      failed.extracts.some(
        (entry) =>
          entry.paperId === 'paper-b' &&
          entry.documentKey === 'doc-b1' &&
          entry.page === 9 &&
          entry.source === 'mirror',
      ),
    )

    // A fresh paper/document scope establishes its own prefetched predecessor.
    await page.evaluate(() =>
      window.__RD_TEST__.switchContinuationScope({
        paperId: 'paper-c',
        documentKey: 'doc-c1',
        bytesKey: 'c',
      }),
    )
    const recovered = await poll(
      page,
      () => {
        const api = window.__RD_TEST__
        if (!api) return null
        const snapshot = api.snapshot()
        if (snapshot.errors.length > 0) return null
        const page9 = document.querySelector('[data-rd-mirror-page="9"]')
        const table = document.querySelector('[data-rd-block="p9-table-1"]')
        if (!page9 || !table) return null
        if (table.getAttribute('data-rd-table-continued') !== '1') return null
        const badges = [...document.querySelectorAll('[data-rd-continuation-badge]')].map(
          (badge) => ({
            text: badge.textContent ?? '',
            owner: badge.closest('[data-rd-block]')?.getAttribute('data-rd-block') ?? null,
          }),
        )
        const cFinished = snapshot.rpcLogs.some(
          (log) =>
            log.endpoint === 'translate.inline' &&
            log.payload.id === 'paper-c' &&
            log.payload.page === 9 &&
            log.finishedAt !== undefined,
        )
        if (badges.length !== 1 || !cFinished) return null
        return {
          mounted: [...document.querySelectorAll('[data-rd-mirror-page]')].map((element) =>
            element.getAttribute('data-rd-mirror-page'),
          ),
          badges,
          continuation: snapshot.continuation,
          extracts: snapshot.extracts.map((entry) => ({ ...entry })),
          rpcCalls: snapshot.rpcLogs
            .filter((log) => log.endpoint === 'translate.inline')
            .map((log) => ({ id: log.payload.id, page: log.payload.page })),
        }
      },
      undefined,
      { message: 'T05 paper-C own prefetch restores its continuation badge', timeout: 10000 },
    )
    assert.deepEqual(recovered.mounted, ['9'])
    assert.deepEqual(recovered.badges, [{ text: '续表', owner: 'p9-table-1' }])
    assert.deepEqual(recovered.continuation.prefetchedPages, [8])
    assert.equal(recovered.continuation.prefetchedCount, 1)
    assert.ok(recovered.continuation.prefetchedCount <= 2)
    assert.ok(
      recovered.rpcCalls.filter((call) => call.id === 'paper-c').every((call) => call.page === 9),
      'only mounted paper-C page 9 was translated',
    )
    const paperCExtracts = recovered.extracts.filter((entry) => entry.paperId === 'paper-c')
    assert.equal(
      paperCExtracts.filter((entry) => entry.source === 'prefetch' && entry.page === 8).length,
      1,
    )
    assert.equal(
      paperCExtracts.filter((entry) => entry.source === 'mirror' && entry.page === 9).length,
      1,
    )

    // Remounting page 9 reuses its own memo model and cached prefetch: no
    // duplicate parse and no growth of retained previous-page models.
    await page.evaluate(() => window.__RD_TEST__.remountContinuationPage())
    const afterRemount = await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        const table = document.querySelector('[data-rd-block="p9-table-1"]')
        return snapshot &&
          snapshot.errors.length === 0 &&
          table?.getAttribute('data-rd-table-continued') === '1' &&
          snapshot.continuation.prefetchedPages.includes(8)
          ? snapshot
          : null
      },
      undefined,
      { message: 'T05 remount keeps continuation with bounded cached prefetch', timeout: 10000 },
    )
    const remountExtracts = afterRemount.extracts.filter((entry) => entry.paperId === 'paper-c')
    assert.equal(
      remountExtracts.filter((entry) => entry.source === 'prefetch' && entry.page === 8).length,
      1,
      'cached prefetch was reused instead of parsed again on remount',
    )
    assert.equal(
      remountExtracts.filter((entry) => entry.source === 'mirror' && entry.page === 9).length,
      1,
      'memoized page-9 model was reused on remount',
    )
    assert.ok(afterRemount.continuation.prefetchedCount <= 2)
    assert.deepEqual(afterRemount.errors, [])
    console.log(
      `[T05] isolation replay ok: paper-b badges=${failed.badges} prefetched=${JSON.stringify(failed.continuation.prefetchedPages)}; paper-c prefetched=${JSON.stringify(afterRemount.continuation.prefetchedPages)} extracted=${remountExtracts.length}`,
    )
  })
})

// ---------------------------------------------------------------------------
// R03/R06 fourth-batch replay helpers: unified width planning, reachable docks,
// modal notes dialog focus, selection anchoring and Chinese-highlight notices.
// ---------------------------------------------------------------------------
async function r03OpenReader(page, cfg) {
  await page.setViewportSize({ width: cfg.width, height: cfg.height })
  await page.goto(`${origin}/workbench.html${cfg.query ?? ''}`, { waitUntil: 'domcontentloaded' })
  if (cfg.inset !== undefined && cfg.inset > 0) {
    await page.evaluate((px) => {
      const style = document.createElement('style')
      style.textContent = `#root { margin-left: ${px}px; width: calc(100% - ${px}px); }`
      document.head.appendChild(style)
    }, cfg.inset)
  }
  await poll(page, () => (window.__RD_TEST__?.snapshot().ready === true ? true : null), undefined, {
    message: 'R03 workbench ready',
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
    { message: 'R03 reader page 1 painted', timeout: 30000 },
  )
  await page.waitForTimeout(500)
}

async function measureR03State(page) {
  return await page.evaluate(() => {
    const round = (value) => Math.round(value * 10) / 10
    const rectOf = (element) => {
      if (!(element instanceof HTMLElement)) return null
      const rect = element.getBoundingClientRect()
      return {
        left: round(rect.left),
        right: round(rect.right),
        top: round(rect.top),
        bottom: round(rect.bottom),
        width: round(rect.width),
        height: round(rect.height),
      }
    }
    const scroller = document.querySelector('[data-rd-scroll-root="page"]')
    const topbar = document.querySelector('[data-rd-reader-topbar]')
    const pane = document.querySelector('.rd-reader-pane')
    const page1 = document.querySelector('[data-rd-page="1"]')
    const chat = document.querySelector('[data-rd-chat="1"]')
    const thumbs = document.querySelector('[data-rd-thumbs="1"]')
    const controls = [...(topbar?.querySelectorAll('button, input, select') ?? [])].filter((el) => {
      const rect = el.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== 'hidden'
    })
    const interactives = controls.map((el) => {
      const rect = el.getBoundingClientRect()
      const x = rect.left + rect.width / 2
      const y = rect.top + rect.height / 2
      const hit = document.elementFromPoint(x, y)
      return {
        label: (
          el.getAttribute('aria-label') ??
          el.getAttribute('title') ??
          el.textContent ??
          el.tagName
        )
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 28),
        rect: rectOf(el),
        insideViewport:
          rect.left >= -0.5 &&
          rect.right <= innerWidth + 0.5 &&
          rect.top >= -0.5 &&
          rect.bottom <= innerHeight + 0.5,
        hitSelf: hit !== null && (hit === el || el.contains(hit)),
        hitLabel:
          hit instanceof HTMLElement
            ? hit.closest('[data-rd-chat="1"]')
              ? 'chat-dock'
              : hit.closest('[data-rd-thumbs="1"]')
                ? 'thumbs-rail'
                : (hit.getAttribute('aria-label') ?? hit.textContent ?? hit.tagName)
                    .replace(/\s+/g, ' ')
                    .trim()
                    .slice(0, 24)
            : null,
        hitInTopbar: hit !== null && topbar?.contains(hit) === true,
      }
    })
    return {
      viewport: { width: innerWidth, height: innerHeight },
      docOverX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      bodyOverX: document.body.scrollWidth - document.body.clientWidth,
      pageRootOverX: scroller ? scroller.scrollWidth - scroller.clientWidth : null,
      paneOverX: pane ? pane.scrollWidth - pane.clientWidth : null,
      pageRootRect: rectOf(scroller),
      pane: rectOf(pane),
      page1: rectOf(page1),
      topbar: rectOf(topbar),
      topbarKind: topbar?.getAttribute('data-rd-reader-topbar') ?? null,
      chat: rectOf(chat),
      thumbs: rectOf(thumbs),
      tools: rectOf(document.querySelector('[data-rd-tools-panel-body]')),
      inlineAttr: pane?.getAttribute('data-rd-inline-view-mode') ?? null,
      controls: interactives,
      blockedControls: interactives.filter((item) => !item.hitSelf || !item.insideViewport),
    }
  })
}

function r03OverlapWidth(pageRect, rect) {
  if (rect === null || pageRect === null) return 0
  return Math.max(0, Math.min(pageRect.right, rect.right) - Math.max(pageRect.left, rect.left))
}

function r03ValidateState(errors, label, state, options) {
  const { base = null, expectedDock = null, inlineMode = true } = options
  if (state.pageRootRect === null || state.pane === null || state.page1 === null) {
    errors.push(`${label}: missing reader geometry`)
    return
  }
  if (state.docOverX > 0 || state.bodyOverX > 0 || state.pageRootOverX > 0 || state.paneOverX > 0) {
    errors.push(
      `${label}: horizontal overflow doc=${state.docOverX} body=${state.bodyOverX} pageRoot=${state.pageRootOverX} pane=${state.paneOverX}`,
    )
  }
  if (state.blockedControls.length > 0) {
    errors.push(
      `${label}: blocked topbar controls ${JSON.stringify(
        state.blockedControls.map((item) => ({
          label: item.label,
          hitSelf: item.hitSelf,
          inside: item.insideViewport,
          hitLabel: item.hitLabel,
        })),
      )}`,
    )
  }
  const page = state.page1
  const chatOverlap = r03OverlapWidth(page, state.chat)
  const thumbsOverlap = r03OverlapWidth(page, state.thumbs)
  const intervals = [state.chat, state.thumbs]
    .filter((rect) => rect !== null)
    .map((rect) => [Math.max(page.left, rect.left), Math.min(page.right, rect.right)])
    .filter(([left, right]) => right > left)
    .sort((first, second) => first[0] - second[0])
  let coveredUnion = 0
  let coverStart
  let coverEnd
  for (const [left, right] of intervals) {
    if (coverStart === undefined || coverEnd === undefined) {
      coverStart = left
      coverEnd = right
    } else if (left <= coverEnd) {
      coverEnd = Math.max(coverEnd, right)
    } else {
      coveredUnion += coverEnd - coverStart
      coverStart = left
      coverEnd = right
    }
  }
  if (coverStart !== undefined && coverEnd !== undefined) coveredUnion += coverEnd - coverStart
  const visible = page.width - coveredUnion
  if (visible < 420 - 1) {
    errors.push(
      `${label}: visible reading width ${visible.toFixed(1)} < 420 (page ${page.width}, chat overlap ${chatOverlap}, thumbs overlap ${thumbsOverlap})`,
    )
  }
  const chatExists = state.chat !== null
  const thumbsExists = state.thumbs !== null
  if (chatExists && expectedDock !== null && Math.abs(state.chat.width - expectedDock) > 1) {
    errors.push(`${label}: chat dock width ${state.chat.width} != planned ${expectedDock}`)
  }
  if (chatExists && thumbsExists && (chatOverlap > 0 || thumbsOverlap > 0)) {
    errors.push(
      `${label}: both docks open but one covers text (chat overlap ${chatOverlap}, thumbs overlap ${thumbsOverlap})`,
    )
  }
  if (base !== null) {
    const reserved = base - state.pane.width
    const chatInFlow = chatExists && chatOverlap === 0
    const thumbsInFlow = thumbsExists && thumbsOverlap === 0
    const expectedReserved = (chatInFlow ? (expectedDock ?? 0) : 0) + (thumbsInFlow ? 216 : 0)
    if (Math.abs(reserved - expectedReserved) > 1.5) {
      errors.push(
        `${label}: pane reserved ${reserved.toFixed(1)} (base ${base}, pane ${state.pane.width}) != observed in-flow docks ${expectedReserved} (chatInFlow=${chatInFlow}, thumbsInFlow=${thumbsInFlow})`,
      )
    }
    if (inlineMode && state.inlineAttr !== null) {
      const overlayCover =
        (chatExists && !chatInFlow ? (expectedDock ?? 0) : 0) +
        (thumbsExists && !thumbsInFlow ? 216 : 0)
      const effective = state.pane.width - overlayCover
      const expectSingle = effective < 960
      if ((state.inlineAttr === 'single') !== expectSingle) {
        errors.push(
          `${label}: inline view ${state.inlineAttr} disagrees with effective width ${effective} (pane ${state.pane.width}, overlay cover ${overlayCover})`,
        )
      }
      if (state.inlineAttr === 'single') {
        if (page.width < 420) errors.push(`${label}: single page width ${page.width} < 420`)
      } else {
        const column = (page.width - 12) / 2
        if (column < 470) errors.push(`${label}: bilingual column ${column} < 470`)
      }
    }
  }
}

async function r03WaitGone(page, selector) {
  await poll(page, (sel) => (document.querySelector(sel) === null ? true : null), selector, {
    message: `${selector} closed`,
    timeout: 6000,
  })
}

async function r03CloseDocks(page) {
  if ((await page.locator('[data-rd-thumbs-close="1"]').count()) > 0) {
    await page.locator('[data-rd-thumbs-close="1"]').click()
    await r03WaitGone(page, '[data-rd-thumbs="1"]')
  }
  const closeAi = page
    .locator('[data-rd-reader-topbar]')
    .getByRole('button', { name: '关闭 AI', exact: true })
  if ((await closeAi.count()) > 0) {
    await closeAi.click()
    await r03WaitGone(page, '[data-rd-chat="1"]')
  }
  await page.waitForTimeout(950)
}

async function r03RunConfig(page, cfg, errors) {
  const tag = `${cfg.width}x${cfg.height}${cfg.inset ? `-sidebar${cfg.inset}` : ''}`
  const dockFor = (base) => Math.min(420, Math.max(340, Math.round(base * 0.36)))
  const check = (name, state, options) => {
    const label = `${tag} ${name}`
    r03ValidateState(errors, label, state, options)
    console.log(
      `  [R03] ${label}: pane=${state.pane?.width} page=${state.page1?.width} cols=${state.inlineAttr ?? 'source'} chat=${state.chat?.width ?? '-'} thumbs=${state.thumbs ? 'open' : '-'} controls=${state.controls.length} blocked=${state.blockedControls.length}`,
    )
  }
  await r03OpenReader(page, cfg)
  let state = await measureR03State(page)
  const baseSource = state.pane.width
  check('source', state, { base: baseSource, mode: 'source', inlineMode: false })

  await page.getByRole('button', { name: '中英对照', exact: true }).click()
  await poll(
    page,
    () =>
      document.querySelectorAll('[data-rd-mirror-page] [data-rd-zh="1"]').length > 0 ? true : null,
    undefined,
    { message: `${tag} inline translation`, timeout: 20000 },
  )
  await page.waitForTimeout(1150)
  state = await measureR03State(page)
  const baseInline = state.pane.width
  check('inline', state, { base: baseInline })
  const dockInline = dockFor(baseInline)

  await page
    .locator('[data-rd-reader-topbar]')
    .getByRole('button', { name: '问 AI', exact: true })
    .click()
  await poll(
    page,
    () => (document.querySelector('[data-rd-chat="1"]') !== null ? true : null),
    undefined,
    {
      message: `${tag} AI dock open`,
      timeout: 6000,
    },
  )
  await page.waitForTimeout(1150)
  state = await measureR03State(page)
  check('inline+AI', state, { base: baseInline, expectedDock: dockInline })

  await page.locator('[data-rd-page-jump="1"]').click()
  await poll(
    page,
    () => (document.querySelector('[data-rd-thumbs="1"]') !== null ? true : null),
    undefined,
    {
      message: `${tag} thumbnails open while AI is open`,
      timeout: 6000,
    },
  )
  await page.waitForTimeout(1150)
  state = await measureR03State(page)
  check('AI→thumbs', state, { base: baseInline, expectedDock: dockInline })
  if (state.chat !== null && state.thumbs !== null) {
    if (
      r03OverlapWidth(state.page1, state.chat) > 0 ||
      r03OverlapWidth(state.page1, state.thumbs) > 0
    ) {
      errors.push(`${tag}: both docks stayed open with text overlap`)
    }
  }
  await r03CloseDocks(page)

  await page.locator('[data-rd-page-jump="1"]').click()
  await poll(
    page,
    () => (document.querySelector('[data-rd-thumbs="1"]') !== null ? true : null),
    undefined,
    {
      message: `${tag} thumbnails-only open`,
      timeout: 6000,
    },
  )
  await page.waitForTimeout(1150)
  state = await measureR03State(page)
  check('inline+thumbs', state, { base: baseInline })

  await page
    .locator('[data-rd-reader-topbar]')
    .getByRole('button', { name: '问 AI', exact: true })
    .click()
  await poll(
    page,
    () => (document.querySelector('[data-rd-chat="1"]') !== null ? true : null),
    undefined,
    {
      message: `${tag} AI open while thumbnails are open`,
      timeout: 6000,
    },
  )
  await page.waitForTimeout(1150)
  state = await measureR03State(page)
  check('thumbs→AI', state, { base: baseInline, expectedDock: dockInline })
  await r03CloseDocks(page)

  await page
    .locator('[data-rd-reader-topbar]')
    .getByRole('button', { name: '专注阅读', exact: true })
    .click()
  await poll(
    page,
    () => (document.querySelector('[data-rd-reader-topbar="focus"]') !== null ? true : null),
    undefined,
    { message: `${tag} focus mode`, timeout: 6000 },
  )
  await page.waitForTimeout(1150)
  state = await measureR03State(page)
  const baseFocus = state.pane.width
  check('focus', state, { base: baseFocus })

  await page
    .locator('[data-rd-reader-topbar="focus"]')
    .getByRole('button', { name: '问 AI', exact: true })
    .click()
  await poll(
    page,
    () => (document.querySelector('[data-rd-chat="1"]') !== null ? true : null),
    undefined,
    {
      message: `${tag} focus AI dock open`,
      timeout: 6000,
    },
  )
  await page.waitForTimeout(1150)
  state = await measureR03State(page)
  check('focus+AI', state, { base: baseFocus, expectedDock: dockFor(baseFocus) })
}

test('R03: unified reading width plan keeps 840/1024/1366/1600 layouts, docks and topbar reachable', async () => {
  const errors = []
  await withPage('r03-widths', async (page) => {
    for (const cfg of [
      { width: 840, height: 900 },
      { width: 1024, height: 768 },
      { width: 1366, height: 768 },
      { width: 1600, height: 900 },
    ]) {
      await r03RunConfig(page, cfg, errors)
    }
  })
  assert.deepEqual(errors, [], errors.join('\n'))
})

test('R03: 125 percent zoom-equivalent viewports and DSH sidebars keep text readable and docks coherent', async () => {
  const errors = []
  await withPage('r03-zoom-sidebar', async (page) => {
    for (const cfg of [
      { width: 1093, height: 614 },
      { width: 1280, height: 720 },
      { width: 1536, height: 864 },
      { width: 1366, height: 768, inset: 240 },
      { width: 1024, height: 768, inset: 200 },
    ]) {
      await r03RunConfig(page, cfg, errors)
    }
  })
  assert.deepEqual(errors, [], errors.join('\n'))
})

test('R06: notes dialog starts inside, traps focus, makes the page inert and returns focus at 840 px', async () => {
  await withPage('r06-focus-modal', async (page) => {
    await r03OpenReader(page, { width: 840, height: 900, query: '?hl=1&d01=1' })
    await page.evaluate(() => {
      const scroller = document.querySelector('[data-rd-scroll-root="page"]')
      if (scroller instanceof HTMLElement) scroller.scrollTop = 420
    })
    await page.waitForTimeout(500)
    const scrollBefore = await page.evaluate(
      () => document.querySelector('[data-rd-scroll-root="page"]')?.scrollTop ?? 0,
    )
    const trigger = page.locator('button[title="笔记与摘要、只读笔记预览"]')
    const activeInfo = async () =>
      await page.evaluate(() => {
        const active = document.activeElement
        const dialog = document.querySelector('[data-rd-tools-panel-body]')
        const triggerButton = document.querySelector('button[title="笔记与摘要、只读笔记预览"]')
        return {
          isTrigger: active === triggerButton,
          insideDialog: active instanceof Node && dialog !== null && dialog.contains(active),
          tag: active?.tagName?.toLowerCase() ?? null,
          text: (active?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 24),
          title: active?.getAttribute?.('title') ?? null,
          dialogOpen: dialog !== null,
        }
      })
    await trigger.focus()
    await page.keyboard.press('Enter')
    await poll(
      page,
      () => (document.querySelector('[role="menu"]') !== null ? true : null),
      undefined,
      {
        message: 'R06 reader menu opens via Enter',
        timeout: 4000,
      },
    )
    await page.waitForTimeout(150)
    const menu = await page.evaluate(() => {
      const element = document.querySelector('[role="menu"]')
      const rect = element?.getBoundingClientRect()
      const bar = document
        .querySelector('[data-rd-reader-topbar="reader"]')
        ?.getBoundingClientRect()
      return rect
        ? {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
            barBottom: bar?.bottom ?? 0,
            inside:
              rect.left >= -0.5 &&
              rect.top >= -0.5 &&
              rect.right <= innerWidth + 0.5 &&
              rect.bottom <= innerHeight + 0.5,
            viewport: { width: innerWidth, height: innerHeight },
          }
        : null
    })
    assert.ok(menu !== null, 'notes menu rendered')
    assert.ok(menu.inside, `840 reader menu stays fully in the viewport (${JSON.stringify(menu)})`)
    assert.ok(
      menu.left >= 7.5 && menu.right <= menu.viewport.width - 7.5,
      'menu respects side margins',
    )
    assert.ok(
      menu.top >= menu.barBottom + 3,
      `reader menu opens below the sticky bar (top ${menu.top}, bar bottom ${menu.barBottom})`,
    )
    await page.keyboard.press('Tab')
    const firstItem = await page.evaluate(() => ({
      role: document.activeElement?.getAttribute('role'),
      text: (document.activeElement?.textContent ?? '').trim(),
    }))
    assert.equal(firstItem.role, 'menuitem', 'Tab enters the first menu item')
    assert.ok(firstItem.text.includes('展开笔记与摘要'))
    await page.keyboard.press('Enter')
    await poll(
      page,
      () => (document.querySelector('[data-rd-tools-panel-body]') !== null ? true : null),
      undefined,
      { message: 'R06 notes dialog opens', timeout: 5000 },
    )
    await page.waitForTimeout(260)
    const opened = await page.evaluate(() => {
      const dialog = document.querySelector('[data-rd-tools-panel-body]')
      if (!(dialog instanceof HTMLElement)) throw new Error('missing dialog')
      const active = document.activeElement
      const bar = document.querySelector('[data-rd-reader-topbar="reader"]')
      const pane = document.querySelector('.rd-reader-pane')
      const rect = dialog.getBoundingClientRect()
      const focusables = [
        ...dialog.querySelectorAll(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ].filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0)
      return {
        role: dialog.getAttribute('role'),
        ariaModal: dialog.getAttribute('aria-modal'),
        ariaLabel: dialog.getAttribute('aria-label'),
        activeInside: active instanceof Node && dialog.contains(active),
        activeTag: active?.tagName?.toLowerCase() ?? null,
        activeText: (active?.textContent ?? '').trim(),
        barInert: bar?.hasAttribute('inert') ?? false,
        barHidden: bar?.getAttribute('aria-hidden'),
        paneInert: pane?.hasAttribute('inert') ?? false,
        paneHidden: pane?.getAttribute('aria-hidden'),
        focusables: focusables.length,
        barBottom: bar?.getBoundingClientRect().bottom ?? 0,
        rect: { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right },
        insideViewport:
          rect.top >= -0.5 &&
          rect.bottom <= innerHeight + 0.5 &&
          rect.left >= -0.5 &&
          rect.right <= innerWidth + 0.5,
        belowBar: rect.top >= (bar?.getBoundingClientRect().bottom ?? 0) - 2,
        overflowY: getComputedStyle(dialog).overflowY,
        scrollHeight: dialog.scrollHeight,
        clientHeight: dialog.clientHeight,
        hasEditButton: [...dialog.querySelectorAll('button')].some(
          (button) => (button.textContent ?? '').trim() === '编辑',
        ),
        textareaCount: dialog.querySelectorAll('textarea').length,
      }
    })
    assert.equal(opened.role, 'dialog')
    assert.equal(opened.ariaModal, 'true')
    assert.equal(opened.ariaLabel, '笔记与摘要')
    assert.ok(
      opened.activeInside,
      `focus moves into the dialog (got ${opened.activeTag} "${opened.activeText}")`,
    )
    assert.ok(opened.barInert && opened.barHidden === 'true', 'topbar is inert while modal')
    assert.ok(opened.paneInert && opened.paneHidden === 'true', 'reading pane is inert while modal')
    assert.ok(
      opened.insideViewport && opened.belowBar,
      'dialog stays inside viewport below sticky bar',
    )
    assert.equal(opened.overflowY, 'auto')
    assert.ok(opened.focusables >= 6, `dialog exposes its controls (${opened.focusables})`)

    const walk = []
    for (let index = 0; index < opened.focusables + 4; index += 1) {
      await page.keyboard.press('Tab')
      walk.push(await activeInfo())
    }
    assert.ok(
      walk.every((step) => step.insideDialog && !step.isTrigger && step.tag !== 'body'),
      `Tab never escapes the dialog: ${JSON.stringify(walk)}`,
    )
    const backWalk = []
    for (let index = 0; index < opened.focusables + 3; index += 1) {
      await page.keyboard.press('Shift+Tab')
      backWalk.push(await activeInfo())
    }
    assert.ok(
      backWalk.every((step) => step.insideDialog && !step.isTrigger && step.tag !== 'body'),
      `Shift+Tab never escapes the dialog: ${JSON.stringify(backWalk)}`,
    )

    await page.evaluate(() => {
      const dialog = document.querySelector('[data-rd-tools-panel-body]')
      if (!(dialog instanceof HTMLElement)) return
      const list = [
        ...dialog.querySelectorAll(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ].filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0)
      list[0]?.focus()
    })
    await page.keyboard.press('Shift+Tab')
    const wrappedBack = await page.evaluate(() => {
      const dialog = document.querySelector('[data-rd-tools-panel-body]')
      if (!(dialog instanceof HTMLElement)) return null
      const list = [
        ...dialog.querySelectorAll(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ].filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0)
      return {
        isLast: document.activeElement === list[list.length - 1],
        focusedTag: document.activeElement?.tagName,
      }
    })
    assert.ok(wrappedBack?.isLast, 'Shift+Tab on the first dialog control wraps to the last')
    await page.keyboard.press('Tab')
    const wrappedForward = await page.evaluate(() => {
      const dialog = document.querySelector('[data-rd-tools-panel-body]')
      if (!(dialog instanceof HTMLElement)) return null
      const list = [
        ...dialog.querySelectorAll(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ].filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0)
      return { isFirst: document.activeElement === list[0] }
    })
    assert.ok(wrappedForward?.isFirst, 'Tab on the last dialog control wraps to the first')

    // Real inputs still receive text and selection while the dialog is modal.
    let inputEvidence = null
    if (opened.hasEditButton) {
      await page
        .locator('[data-rd-tools-panel-body]')
        .getByRole('button', { name: '编辑', exact: true })
        .click()
      await poll(
        page,
        () =>
          document.querySelector('[data-rd-tools-panel-body] textarea') !== null ? true : null,
        undefined,
        { message: 'R06 summary editor textarea appears', timeout: 4000 },
      )
      const textarea = page.locator('[data-rd-tools-panel-body] textarea').first()
      await textarea.focus()
      const before = await textarea.inputValue()
      await page.keyboard.type('R06 input')
      const after = await textarea.inputValue()
      inputEvidence = {
        beforeLen: before.length,
        afterLen: after.length,
        appended: after.includes('R06 input'),
      }
      assert.ok(inputEvidence.appended, 'typing into the modal text field edits its value')
      const selection = await page.evaluate(() => {
        const area = document.querySelector('[data-rd-tools-panel-body] textarea')
        if (!(area instanceof HTMLTextAreaElement)) return null
        area.setSelectionRange(0, 3)
        return { start: area.selectionStart, end: area.selectionEnd, text: area.value.slice(0, 3) }
      })
      assert.equal(selection?.start, 0)
      assert.equal(selection?.end, 3)
      assert.ok(selection.text.length === 3)
    }
    const scrollInfo = await page.evaluate(() => {
      const dialog = document.querySelector('[data-rd-tools-panel-body]')
      if (!(dialog instanceof HTMLElement)) return null
      const before = dialog.scrollTop
      if (dialog.scrollHeight > dialog.clientHeight + 2) {
        dialog.scrollTop = 48
      }
      return {
        overflowY: getComputedStyle(dialog).overflowY,
        scrollable: dialog.scrollHeight > dialog.clientHeight + 2,
        before,
        after: dialog.scrollTop,
      }
    })
    assert.equal(scrollInfo?.overflowY, 'auto')
    if (scrollInfo?.scrollable)
      assert.ok(scrollInfo.after > scrollInfo.before, 'dialog panel scrolls')

    await page.keyboard.press('Escape')
    await poll(
      page,
      () => (document.querySelector('[data-rd-tools-panel-body]') === null ? true : null),
      undefined,
      {
        message: 'R06 dialog closes via Escape',
        timeout: 4000,
      },
    )
    await page.waitForTimeout(200)
    const afterEsc = await activeInfo()
    assert.ok(
      afterEsc.isTrigger,
      `Escape returns focus to the topbar trigger: ${JSON.stringify(afterEsc)}`,
    )
    const afterCloseState = await page.evaluate(() => ({
      barInert:
        document.querySelector('[data-rd-reader-topbar="reader"]')?.hasAttribute('inert') ?? null,
      barHidden:
        document.querySelector('[data-rd-reader-topbar="reader"]')?.getAttribute('aria-hidden') ??
        null,
      paneInert: document.querySelector('.rd-reader-pane')?.hasAttribute('inert') ?? null,
      scrollTop: document.querySelector('[data-rd-scroll-root="page"]')?.scrollTop ?? 0,
      menuOpen: document.querySelector('[role="menu"]') !== null,
      expanded: document
        .querySelector('button[title="笔记与摘要、只读笔记预览"]')
        ?.getAttribute('aria-expanded'),
    }))
    assert.equal(afterCloseState.barInert, false)
    assert.equal(afterCloseState.paneInert, false)
    assert.equal(afterCloseState.menuOpen, false)
    assert.equal(afterCloseState.expanded, 'false')
    assert.ok(
      Math.abs(afterCloseState.scrollTop - scrollBefore) < 2,
      `opening/closing the dialog keeps scroll (${scrollBefore} → ${afterCloseState.scrollTop})`,
    )

    // Reopen with the keyboard and close with ×: focus returns to the trigger.
    await page.keyboard.press('Enter')
    await poll(
      page,
      () => (document.querySelector('[role="menu"]') !== null ? true : null),
      undefined,
      {
        message: 'R06 menu reopens from focused trigger',
        timeout: 4000,
      },
    )
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await poll(
      page,
      () => (document.querySelector('[data-rd-tools-panel-body]') !== null ? true : null),
      undefined,
      {
        message: 'R06 dialog reopens',
        timeout: 4000,
      },
    )
    await page.waitForTimeout(200)
    await page.locator('[data-rd-tools-close="1"]').click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-tools-panel-body]') === null ? true : null),
      undefined,
      {
        message: 'R06 dialog closes via ×',
        timeout: 4000,
      },
    )
    await page.waitForTimeout(200)
    const afterCloseX = await activeInfo()
    assert.ok(
      afterCloseX.isTrigger,
      `× returns focus to the topbar trigger: ${JSON.stringify(afterCloseX)}`,
    )

    // Reopen, focus an inner control and press Escape again.
    await page.keyboard.press('Enter')
    await poll(
      page,
      () => (document.querySelector('[role="menu"]') !== null ? true : null),
      undefined,
      {
        message: 'R06 menu reopens again',
        timeout: 4000,
      },
    )
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await poll(
      page,
      () => (document.querySelector('[data-rd-tools-panel-body]') !== null ? true : null),
      undefined,
      {
        message: 'R06 dialog reopens again',
        timeout: 4000,
      },
    )
    await page.waitForTimeout(200)
    const innerFocused = await page.evaluate(() => {
      const dialog = document.querySelector('[data-rd-tools-panel-body]')
      if (!(dialog instanceof HTMLElement)) return false
      const list = [
        ...dialog.querySelectorAll(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled])',
        ),
      ].filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0)
      const target = list.find((el) => el.tagName === 'SELECT') ?? list[list.length - 1]
      target?.focus()
      return document.activeElement === target && dialog.contains(target)
    })
    assert.ok(innerFocused, 'an inner dialog control is focused')
    await page.keyboard.press('Escape')
    await poll(
      page,
      () => (document.querySelector('[data-rd-tools-panel-body]') === null ? true : null),
      undefined,
      {
        message: 'R06 dialog closes via Escape from inner control',
        timeout: 4000,
      },
    )
    await page.waitForTimeout(200)
    const afterInnerEsc = await activeInfo()
    assert.ok(
      afterInnerEsc.isTrigger,
      `Escape from an inner control also returns focus: ${JSON.stringify(afterInnerEsc)}`,
    )
    // The modal panel itself must still scroll with the wheel (no backdrop or
    // inert trap intercepts it). Shrink the viewport so the editor overflows.
    await page.keyboard.press('Enter')
    await poll(
      page,
      () => (document.querySelector('[role="menu"]') !== null ? true : null),
      undefined,
      {
        message: 'R06 menu opens for panel scroll check',
        timeout: 4000,
      },
    )
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await poll(
      page,
      () => (document.querySelector('[data-rd-tools-panel-body]') !== null ? true : null),
      undefined,
      { message: 'R06 dialog opens for panel scroll check', timeout: 4000 },
    )
    await page.setViewportSize({ width: 840, height: 560 })
    await page.waitForTimeout(400)
    const dialogBox = await page.evaluate(() => {
      const dialog = document.querySelector('[data-rd-tools-panel-body]')
      if (!(dialog instanceof HTMLElement)) return null
      const rect = dialog.getBoundingClientRect()
      dialog.scrollTop = 0
      return {
        overflowY: getComputedStyle(dialog).overflowY,
        scrollHeight: dialog.scrollHeight,
        clientHeight: dialog.clientHeight,
        scrollTop: dialog.scrollTop,
        x: rect.left + rect.width / 2,
        y: rect.top + 14,
        activeInside: dialog.contains(document.activeElement),
      }
    })
    assert.ok(dialogBox !== null, 'dialog measured after shrinking')
    assert.equal(dialogBox.overflowY, 'auto')
    assert.ok(dialogBox.activeInside, 'focus stays in the dialog after resize')
    assert.ok(
      dialogBox.scrollHeight > dialogBox.clientHeight + 2,
      `editor content overflows the 560 px viewport panel (${dialogBox.scrollHeight} > ${dialogBox.clientHeight})`,
    )
    await page.mouse.move(dialogBox.x, dialogBox.y)
    await page.mouse.wheel(0, 180)
    await page.waitForTimeout(300)
    const dialogScrolled = await page.evaluate(() => {
      const dialog = document.querySelector('[data-rd-tools-panel-body]')
      return {
        scrollTop: dialog?.scrollTop ?? 0,
        activeInside: dialog !== null && dialog.contains(document.activeElement),
      }
    })
    assert.ok(dialogScrolled.scrollTop > 0, 'wheel scrolls the modal panel while it is open')
    assert.ok(dialogScrolled.activeInside, 'scrolling keeps focus inside the dialog')
    await page.setViewportSize({ width: 840, height: 900 })
    await page.waitForTimeout(250)
    console.log(
      `  [R06] modal: focusables=${opened.focusables} input=${JSON.stringify(inputEvidence)} panelScroll=${JSON.stringify(scrollInfo)} wheelScroll=${dialogScrolled.scrollTop} menu=${JSON.stringify(menu)}`,
    )
  })
})

async function r06OpenTranslated(page, query) {
  await r03OpenReader(page, { width: 1024, height: 768, query })
  await page.getByRole('button', { name: '中英对照', exact: true }).click()
  await poll(
    page,
    () =>
      document.querySelectorAll('[data-rd-mirror-page] [data-rd-zh="1"]').length > 0 ? true : null,
    undefined,
    { message: 'R06 mirror translated', timeout: 20000 },
  )
  await page.waitForTimeout(700)
}

async function r06ReadNotice(page) {
  return await page.evaluate(() => {
    const element = document.querySelector('[data-rd-highlight-status]')
    const rect = element?.getBoundingClientRect()
    return {
      text: (element?.textContent ?? '').trim(),
      role: element?.getAttribute('role') ?? null,
      ariaLive: element?.getAttribute('aria-live') ?? null,
      rect: rect
        ? {
            top: rect.top,
            bottom: rect.bottom,
            left: rect.left,
            right: rect.right,
          }
        : null,
      inViewport:
        rect !== undefined &&
        rect.width > 0 &&
        rect.height > 0 &&
        rect.top >= -0.5 &&
        rect.bottom <= innerHeight + 0.5 &&
        rect.left >= -0.5 &&
        rect.right <= innerWidth + 0.5,
      mirrors: [...document.querySelectorAll('[data-rd-mirror-page]')].map((article) => ({
        matched: article.getAttribute('data-rd-zh-highlights'),
        total: article.getAttribute('data-rd-zh-highlight-total'),
        issues: article.getAttribute('data-rd-zh-highlight-issues'),
      })),
      nativeRanges:
        typeof CSS !== 'undefined' && CSS.highlights?.get('rd-zh-highlights') !== undefined
          ? [...CSS.highlights.get('rd-zh-highlights')].map((range) => ({
              text: String(range).slice(0, 30),
              startOffset: range.startOffset,
              endOffset: range.endOffset,
            }))
          : [],
    }
  })
}

test('R06: Chinese highlight ambiguity stays visible and stale/untraceable highlights explain themselves in a live region', async () => {
  await withPage('r06-zh-live', async (page) => {
    await r06OpenTranslated(page, '?zhhl=valid')
    await poll(
      page,
      () =>
        document.querySelector('[data-rd-mirror-page][data-rd-zh-highlights="1"]') !== null
          ? true
          : null,
      undefined,
      { message: 'R06 valid Chinese highlight painted', timeout: 12000 },
    )
    const valid = await r06ReadNotice(page)
    const validMirror = valid.mirrors.find((mirror) => mirror.matched === '1')
    assert.ok(
      validMirror !== undefined,
      `valid Chinese highlight matched: ${JSON.stringify(valid.mirrors)}`,
    )
    assert.equal(validMirror.total, '1')
    assert.equal(validMirror.issues, '0')
    assert.equal(
      valid.nativeRanges.length,
      1,
      `one native Chinese highlight range (${JSON.stringify(valid.nativeRanges)})`,
    )
    assert.equal(valid.nativeRanges[0].startOffset, 4)
    assert.equal(valid.nativeRanges[0].endOffset, 22)
    assert.ok(
      !valid.text.includes('中文高亮'),
      `valid highlight raises no mismatch notice: ${valid.text}`,
    )
    console.log(`  [R06] valid zh highlight: ${JSON.stringify(valid.nativeRanges)}`)

    await page.goto(`${origin}/workbench.html?zhhl=ambiguous`, { waitUntil: 'domcontentloaded' })
    await poll(
      page,
      () => (window.__RD_TEST__?.snapshot().ready === true ? true : null),
      undefined,
      {
        message: 'R06 ambiguous workbench ready',
        timeout: 15000,
      },
    )
    await page.locator('button[title="打开阅读器继续阅读"]').first().click()
    await poll(
      page,
      () =>
        document.querySelector('[data-rd-page="1"] canvas[data-painted="1"]') !== null
          ? true
          : null,
      undefined,
      { message: 'R06 ambiguous reader ready', timeout: 30000 },
    )
    await page.waitForTimeout(400)
    await page.getByRole('button', { name: '中英对照', exact: true }).click()
    await poll(
      page,
      () =>
        document.querySelector('[data-rd-mirror-page][data-rd-zh-highlights="1"]') !== null
          ? true
          : null,
      undefined,
      { message: 'R06 ambiguous highlight painted at first occurrence', timeout: 20000 },
    )
    await poll(
      page,
      () => {
        const element = document.querySelector('[data-rd-highlight-status]')
        return (element?.textContent ?? '').includes('文本重复') ? true : null
      },
      undefined,
      { message: 'R06 ambiguity notice appears', timeout: 8000 },
    )
    const ambiguous = await r06ReadNotice(page)
    assert.ok(ambiguous.nativeRanges.length === 1, 'legacy duplicate still paints its first match')
    assert.equal(ambiguous.nativeRanges[0].text, 'Re')
    assert.equal(ambiguous.nativeRanges[0].startOffset, 10)
    assert.equal(ambiguous.nativeRanges[0].endOffset, 12)
    assert.equal(ambiguous.role, 'status')
    assert.equal(ambiguous.ariaLive, 'polite')
    assert.ok(
      ambiguous.inViewport,
      `ambiguity notice is visible: ${JSON.stringify(ambiguous.rect)}`,
    )
    assert.ok(
      ambiguous.text.includes('文本重复') && ambiguous.text.includes('暂按第一处'),
      `ambiguity copy: ${ambiguous.text}`,
    )
    const ambiguousMirror = ambiguous.mirrors.find((mirror) => mirror.total === '1')
    assert.equal(ambiguousMirror?.matched, '1')
    assert.equal(ambiguousMirror?.issues, '1')
    // Visible at depth too: the live region is viewport-pinned, not in flow.
    await page.evaluate(() => {
      const scroller = document.querySelector('[data-rd-scroll-root="page"]')
      if (scroller instanceof HTMLElement) scroller.scrollTop += 900
    })
    await page.waitForTimeout(350)
    const ambiguousDeep = await r06ReadNotice(page)
    assert.ok(ambiguousDeep.inViewport, 'ambiguity notice remains visible after scrolling deep')
    assert.ok(ambiguousDeep.text.includes('文本重复'))
    console.log(
      `  [R06] ambiguous zh highlight: ${JSON.stringify(ambiguous.text)} rect=${JSON.stringify(ambiguousDeep.rect)}`,
    )

    await page.goto(`${origin}/workbench.html?zhhl=stale`, { waitUntil: 'domcontentloaded' })
    await poll(
      page,
      () => (window.__RD_TEST__?.snapshot().ready === true ? true : null),
      undefined,
      {
        message: 'R06 stale workbench ready',
        timeout: 15000,
      },
    )
    await page.locator('button[title="打开阅读器继续阅读"]').first().click()
    await poll(
      page,
      () =>
        document.querySelector('[data-rd-page="1"] canvas[data-painted="1"]') !== null
          ? true
          : null,
      undefined,
      { message: 'R06 stale reader ready', timeout: 30000 },
    )
    await page.waitForTimeout(400)
    await page.getByRole('button', { name: '中英对照', exact: true }).click()
    await poll(
      page,
      () =>
        document.querySelector('[data-rd-mirror-page][data-rd-zh-highlight-issues="4"]') !== null
          ? true
          : null,
      undefined,
      { message: 'R06 stale highlights reported', timeout: 20000 },
    )
    await page.waitForTimeout(300)
    const stale = await r06ReadNotice(page)
    const staleMirror = stale.mirrors.find((mirror) => mirror.issues === '4')
    assert.ok(staleMirror !== undefined, `stale report present: ${JSON.stringify(stale.mirrors)}`)
    assert.equal(staleMirror.matched, '0')
    assert.equal(staleMirror.total, '4')
    assert.equal(stale.nativeRanges.length, 0, 'no wrong Chinese tint is painted')
    assert.equal(stale.role, 'status')
    assert.equal(stale.ariaLive, 'polite')
    assert.ok(stale.inViewport, `stale notice visible: ${JSON.stringify(stale.rect)}`)
    for (const phrase of [
      '未定位',
      '原位置不再匹配',
      '引文已变化或缺失',
      '未找到对应译文块',
      '缺少块位置',
    ]) {
      assert.ok(stale.text.includes(phrase), `stale notice explains "${phrase}": ${stale.text}`)
    }
    await page.evaluate(() => {
      const scroller = document.querySelector('[data-rd-scroll-root="page"]')
      if (scroller instanceof HTMLElement) scroller.scrollTop += 700
    })
    await page.waitForTimeout(350)
    const staleDeep = await r06ReadNotice(page)
    assert.ok(staleDeep.inViewport, 'stale notice remains visible when scrolled deep')
    console.log(
      `  [R06] stale zh highlights: ${JSON.stringify(stale.text)} rect=${JSON.stringify(staleDeep.rect)}`,
    )

    // Cross-block Chinese selection must explain itself in the same visible live region.
    await page.goto(`${origin}/workbench.html?zhhl=valid`, { waitUntil: 'domcontentloaded' })
    await poll(
      page,
      () => (window.__RD_TEST__?.snapshot().ready === true ? true : null),
      undefined,
      {
        message: 'R06 cross-block workbench ready',
        timeout: 15000,
      },
    )
    await page.locator('button[title="打开阅读器继续阅读"]').first().click()
    await poll(
      page,
      () =>
        document.querySelector('[data-rd-page="1"] canvas[data-painted="1"]') !== null
          ? true
          : null,
      undefined,
      { message: 'R06 cross-block reader ready', timeout: 30000 },
    )
    await page.waitForTimeout(400)
    await page.getByRole('button', { name: '中英对照', exact: true }).click()
    await poll(
      page,
      () =>
        document.querySelectorAll('[data-rd-mirror-page] [data-rd-zh="1"]').length > 2
          ? true
          : null,
      undefined,
      { message: 'R06 cross-block mirror translated', timeout: 20000 },
    )
    await page.waitForTimeout(500)
    await page.evaluate(() => {
      const scroller = document.querySelector('[data-rd-scroll-root="page"]')
      if (scroller instanceof HTMLElement) scroller.scrollTop = 420
    })
    await page.waitForTimeout(300)
    const cross = await page.evaluate(() => {
      const blocks = [...document.querySelectorAll('[data-rd-mirror-page] [data-rd-zh="1"]')]
      const first = blocks[0]
      const second = blocks[1]
      if (first === undefined || second === undefined) return { ok: false }
      const textNode = (element) =>
        document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode()
      const a = textNode(first)
      const b = textNode(second)
      if (a === null || b === null) return { ok: false }
      const range = document.createRange()
      range.setStart(a, Math.max(0, (a.textContent?.length ?? 0) - 3))
      range.setEnd(b, Math.min(3, b.textContent?.length ?? 0))
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
      return { ok: true, text: range.toString(), selectionRect: range.getBoundingClientRect().top }
    })
    assert.ok(cross.ok, 'cross-block selection created')
    await page.waitForTimeout(700)
    const hint = await r06ReadNotice(page)
    assert.ok(
      hint.text.includes('暂不支持跨段'),
      `cross-block hint shown in live region: ${hint.text}`,
    )
    assert.equal(hint.role, 'status')
    assert.equal(hint.ariaLive, 'polite')
    assert.ok(
      hint.inViewport,
      `cross-block hint is in the viewport even at depth: ${JSON.stringify(hint.rect)}`,
    )
    assert.equal(await page.locator('[data-rd-selection-menu]').count(), 0)
    await page.evaluate(() => {
      const scroller = document.querySelector('[data-rd-scroll-root="page"]')
      if (scroller instanceof HTMLElement) scroller.scrollTop = 0
    })
    await page.waitForTimeout(300)
    const hintTop = await r06ReadNotice(page)
    assert.ok(hintTop.inViewport && hintTop.text.includes('暂不支持跨段'))
    console.log(
      `  [R06] cross-block hint visible deep=${JSON.stringify(hint.inViewport)} rect=${JSON.stringify(hint.rect)}`,
    )
  })
})

test('R06: persistent Chinese-highlight notice stays behind the notes modal and survives closing it', async () => {
  await withPage('r06-live-under-modal', async (page) => {
    await r03OpenReader(page, { width: 1024, height: 768, query: '?zhhl=stale' })
    await page.getByRole('button', { name: '中英对照', exact: true }).click()
    await poll(
      page,
      () =>
        document.querySelector('[data-rd-mirror-page][data-rd-zh-highlight-issues="4"]') !== null
          ? true
          : null,
      undefined,
      { message: 'R06 stale highlights reported before opening the modal', timeout: 20000 },
    )
    await page.waitForTimeout(350)
    const before = await r06ReadNotice(page)
    assert.equal(before.role, 'status')
    assert.equal(before.ariaLive, 'polite')
    assert.ok(
      before.inViewport,
      `persistent notice visible before opening modal: ${JSON.stringify(before.rect)}`,
    )
    for (const phrase of [
      '未定位',
      '原位置不再匹配',
      '引文已变化或缺失',
      '未找到对应译文块',
      '缺少块位置',
    ]) {
      assert.ok(before.text.includes(phrase), `persistent notice carries "${phrase}" before modal`)
    }
    assert.ok((await page.locator('[data-rd-highlight-status]').count()) === 1)

    await page.locator('button[title="笔记与摘要、只读笔记预览"]').click()
    await page.getByRole('menuitem', { name: '展开笔记与摘要', exact: true }).click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-tools-panel-body]') !== null ? true : null),
      undefined,
      { message: 'R06 notes modal opens above the persistent notice', timeout: 5000 },
    )
    await page.waitForTimeout(260)
    const open = await page.evaluate(() => {
      const round = (value) => Math.round(value * 10) / 10
      const box = (element) => {
        if (!(element instanceof HTMLElement)) return null
        const rect = element.getBoundingClientRect()
        return {
          left: round(rect.left),
          top: round(rect.top),
          right: round(rect.right),
          bottom: round(rect.bottom),
          width: round(rect.width),
          height: round(rect.height),
        }
      }
      const dialog = document.querySelector('[data-rd-tools-panel-body]')
      const wrapper = document.querySelector('[data-rd-tools-panel="1"]')
      const live = document.querySelector('[data-rd-highlight-status]')
      if (!(dialog instanceof HTMLElement) || !(live instanceof HTMLElement)) {
        throw new Error('missing modal or live region')
      }
      const dialogRect = box(dialog)
      const liveRect = box(live)
      const overlapLeft = Math.max(dialogRect.left, liveRect.left)
      const overlapRight = Math.min(dialogRect.right, liveRect.right)
      const overlapTop = Math.max(dialogRect.top, liveRect.top)
      const overlapBottom = Math.min(dialogRect.bottom, liveRect.bottom)
      const overlap =
        overlapRight > overlapLeft && overlapBottom > overlapTop
          ? {
              left: round(overlapLeft),
              top: round(overlapTop),
              right: round(overlapRight),
              bottom: round(overlapBottom),
            }
          : null
      const hitInfo = (x, y) => {
        const hit = document.elementFromPoint(x, y)
        return {
          inDialog: hit instanceof Node && dialog.contains(hit),
          inLiveRegion: hit instanceof Node && live.contains(hit),
          inTopbar:
            hit instanceof Node &&
            document.querySelector('[data-rd-reader-topbar]')?.contains(hit) === true,
          tag: hit?.tagName?.toLowerCase() ?? null,
          label:
            hit instanceof HTMLElement
              ? (
                  hit.closest('button')?.getAttribute('aria-label') ??
                  hit.closest('button')?.textContent ??
                  hit.textContent ??
                  ''
                )
                  .replace(/\s+/g, ' ')
                  .trim()
                  .slice(0, 24)
              : null,
        }
      }
      const close = dialog.querySelector('[data-rd-tools-close="1"]')
      const closeRect = close instanceof HTMLElement ? close.getBoundingClientRect() : null
      const heading = [...dialog.querySelectorAll('span')].find(
        (element) => (element.textContent ?? '').trim() === '笔记与摘要',
      )
      const headingRect = heading instanceof HTMLElement ? heading.getBoundingClientRect() : null
      return {
        dialog: dialogRect,
        live: liveRect,
        overlap,
        wrapperZ: wrapper instanceof HTMLElement ? getComputedStyle(wrapper).zIndex : null,
        liveZ: getComputedStyle(live).zIndex,
        dialogZ: getComputedStyle(dialog).zIndex,
        liveText: (live.textContent ?? '').trim(),
        liveRole: live.getAttribute('role'),
        liveAriaLive: live.getAttribute('aria-live'),
        liveInViewport:
          liveRect.top >= -0.5 &&
          liveRect.bottom <= innerHeight + 0.5 &&
          liveRect.left >= -0.5 &&
          liveRect.right <= innerWidth + 0.5,
        closeHit:
          closeRect !== null
            ? hitInfo(closeRect.left + closeRect.width / 2, closeRect.top + closeRect.height / 2)
            : null,
        headingHit:
          headingRect !== null
            ? hitInfo(headingRect.left + 12, headingRect.top + headingRect.height / 2)
            : null,
        overlapHit:
          overlap !== null
            ? hitInfo((overlap.left + overlap.right) / 2, (overlap.top + overlap.bottom) / 2)
            : null,
        activeInside: dialog.contains(document.activeElement),
        barInert:
          document.querySelector('[data-rd-reader-topbar="reader"]')?.hasAttribute('inert') ??
          false,
      }
    })
    // The modal dialog must paint above the pinned notice and every other
    // reader layer it can overlap (topbar 68, live 72, popover 74, menu 76).
    assert.equal(open.wrapperZ, '78', `notes modal wrapper z-index: ${open.wrapperZ}`)
    assert.equal(open.liveZ, '72', `live region keeps its pinned layer: ${open.liveZ}`)
    assert.ok(
      Number(open.wrapperZ) > Number(open.liveZ),
      'modal wrapper stacks above the live region',
    )
    assert.ok(Number(open.wrapperZ) > 76, 'modal stacks above selection UI while open')
    assert.ok(open.activeInside, 'focus is inside the modal dialog')
    assert.ok(open.barInert, 'topbar stays inert while the modal is open')
    assert.ok(
      open.closeHit?.inDialog === true && open.closeHit.inLiveRegion === false,
      `close control is hit-testable: ${JSON.stringify(open.closeHit)}`,
    )
    assert.ok(
      open.headingHit?.inDialog === true && open.headingHit.inLiveRegion === false,
      `dialog header stays readable on top of the notice: ${JSON.stringify(open.headingHit)}`,
    )
    assert.equal(
      open.liveText,
      before.text,
      'the persistent mismatch notice is not swallowed while the modal is open',
    )
    assert.equal(open.liveRole, 'status')
    assert.equal(open.liveAriaLive, 'polite')
    assert.ok(
      open.liveInViewport,
      'the live region remains in the viewport while the modal is open',
    )
    if (open.overlap !== null) {
      assert.ok(
        open.overlapHit?.inDialog === true && open.overlapHit.inLiveRegion === false,
        `where the dialog covers the notice the dialog wins hit-testing: ${JSON.stringify(open.overlapHit)}`,
      )
    }

    await page.keyboard.press('Escape')
    await poll(
      page,
      () => (document.querySelector('[data-rd-tools-panel-body]') === null ? true : null),
      undefined,
      { message: 'R06 notes modal closes above the persistent notice', timeout: 4000 },
    )
    await page.waitForTimeout(260)
    const after = await r06ReadNotice(page)
    const liveLayerAfter = await page.evaluate(() => {
      const live = document.querySelector('[data-rd-highlight-status]')
      if (!(live instanceof HTMLElement)) return null
      const rect = live.getBoundingClientRect()
      const hit = document.elementFromPoint(rect.left + 12, rect.top + rect.height / 2)
      return {
        zIndex: getComputedStyle(live).zIndex,
        pointerEvents: getComputedStyle(live).pointerEvents,
        wrapperPresent: document.querySelector('[data-rd-tools-panel="1"]') !== null,
        modalAtNoticePoint: hit instanceof Element && hit.closest('[data-rd-tools-panel]') !== null,
        triggerFocused:
          document.activeElement ===
          document.querySelector('button[title="笔记与摘要、只读笔记预览"]'),
      }
    })
    assert.equal(after.role, 'status')
    assert.equal(after.ariaLive, 'polite')
    assert.ok(
      after.inViewport,
      `persistent notice visible again after modal closes: ${JSON.stringify(after.rect)}`,
    )
    assert.ok(
      after.text.includes('未定位') && after.text.includes('原位置不再匹配'),
      `stale report survives closing the modal: ${after.text}`,
    )
    for (const phrase of ['引文已变化或缺失', '未找到对应译文块', '缺少块位置']) {
      assert.ok(
        after.text.includes(phrase),
        `stale report still explains "${phrase}" after closing`,
      )
    }
    assert.equal(liveLayerAfter?.zIndex, '72')
    assert.equal(liveLayerAfter?.pointerEvents, 'none', 'the notice still never blocks clicks')
    assert.equal(liveLayerAfter?.wrapperPresent, false)
    assert.equal(
      liveLayerAfter?.modalAtNoticePoint,
      false,
      'the closed modal no longer covers the notice',
    )
    assert.equal(liveLayerAfter?.triggerFocused, true)
    const mirrorAfter = await page.evaluate(() =>
      [...document.querySelectorAll('[data-rd-mirror-page]')].map((article) => ({
        matched: article.getAttribute('data-rd-zh-highlights'),
        total: article.getAttribute('data-rd-zh-highlight-total'),
        issues: article.getAttribute('data-rd-zh-highlight-issues'),
      })),
    )
    assert.ok(
      mirrorAfter.some(
        (mirror) => mirror.issues === '4' && mirror.matched === '0' && mirror.total === '4',
      ),
      `unresolved highlight state persists after the modal closes: ${JSON.stringify(mirrorAfter)}`,
    )
    console.log(
      `  [R06] live-under-modal: wrapperZ=${open.wrapperZ} liveZ=${open.liveZ} overlap=${JSON.stringify(open.overlap)} closeHit=${open.closeHit?.label} afterVisible=${after.inViewport} afterText=${after.text.length}chars`,
    )
  })
})

async function r06ReadFloating(page) {
  return await page.evaluate(() => {
    const round = (value) => Math.round(value * 10) / 10
    const box = (element) => {
      if (!(element instanceof HTMLElement)) return null
      const rect = element.getBoundingClientRect()
      return {
        left: round(rect.left),
        top: round(rect.top),
        right: round(rect.right),
        bottom: round(rect.bottom),
        width: round(rect.width),
        height: round(rect.height),
        insideViewport:
          rect.left >= -0.5 &&
          rect.right <= innerWidth + 0.5 &&
          rect.top >= -0.5 &&
          rect.bottom <= innerHeight + 0.5,
      }
    }
    const selection = window.getSelection()
    const range = selection !== null && selection.rangeCount > 0 ? selection.getRangeAt(0) : null
    const rangeRect = range?.getBoundingClientRect()
    return {
      menu: box(document.querySelector('[data-rd-selection-menu]')),
      popover: box(document.querySelector('[data-rd-popover="1"]')),
      bar: box(document.querySelector('[data-rd-reader-topbar="reader"]')),
      pane: box(document.querySelector('.rd-reader-pane')),
      selectionRect:
        rangeRect !== undefined
          ? {
              left: round(rangeRect.left),
              top: round(rangeRect.top),
              right: round(rangeRect.right),
              bottom: round(rangeRect.bottom),
            }
          : null,
      popoverText: (document.querySelector('[data-rd-popover="1"]')?.textContent ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 60),
      scrollTop: Math.round(document.querySelector('[data-rd-scroll-root="page"]')?.scrollTop ?? 0),
    }
  })
}

test('R06: selection toolbar and translation popover follow a visible anchor, avoid the sticky bar and close when hidden', async () => {
  await withPage('r06-selection-follow', async (page) => {
    await page.setViewportSize({ width: 1366, height: 768 })
    await r03OpenReader(page, { width: 1366, height: 768, query: '?hl=1' })
    await page.getByRole('button', { name: '中英对照', exact: true }).click()
    await poll(
      page,
      () =>
        document.querySelectorAll('[data-rd-mirror-page] [data-rd-zh="1"]').length > 0
          ? true
          : null,
      undefined,
      { message: 'R06 selection mirror translated', timeout: 20000 },
    )
    await page.waitForTimeout(700)
    const pickZh = async () =>
      await page.evaluate(() => {
        const blocks = [...document.querySelectorAll('[data-rd-mirror-page] [data-rd-zh="1"]')]
        const candidates = blocks
          .map((el, index) => ({
            index,
            length: (el.textContent ?? '').length,
            rect: el.getBoundingClientRect(),
          }))
          .filter(
            (item) =>
              item.length > 40 &&
              item.rect.height > 18 &&
              item.rect.top > innerHeight * 0.28 &&
              item.rect.bottom < innerHeight - 140,
          )
        return candidates[0]?.index ?? -1
      })
    /**
     * Select a slice inside one translated block, or (when `right` is given)
     * from the end of block `index` to the start of block `right`.
     */
    const selectZh = async (index, right = null) =>
      await page.evaluate(
        ({ index, right }) => {
          const blocks = [...document.querySelectorAll('[data-rd-mirror-page] [data-rd-zh="1"]')]
          const block = blocks[index]
          if (block === undefined) return { ok: false }
          const textNodes = (element) => {
            const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
            const nodes = []
            for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
              nodes.push(node)
            }
            return nodes
          }
          const a = textNodes(block)
          if (a.length === 0) return { ok: false }
          const total = a.reduce((sum, node) => sum + (node.textContent?.length ?? 0), 0)
          const locate = (nodes, offset) => {
            let acc = 0
            for (const node of nodes) {
              const len = node.textContent?.length ?? 0
              if (offset <= acc + len) return [node, Math.max(0, offset - acc)]
              acc += len
            }
            const last = nodes[nodes.length - 1]
            return [last, last.textContent?.length ?? 0]
          }
          const range = document.createRange()
          if (right === null) {
            const [sn, so] = locate(a, Math.floor(total * 0.15))
            const [en, eo] = locate(a, Math.floor(total * 0.45))
            range.setStart(sn, so)
            range.setEnd(en, Math.max(so + 2, eo))
          } else {
            const b = textNodes(blocks[right])
            if (b.length === 0) return { ok: false }
            const startNode = a[a.length - 1]
            const startOffset = Math.max(0, (startNode.textContent?.length ?? 0) - 4)
            range.setStart(startNode, startOffset)
            range.setEnd(b[0], Math.min(4, b[0].textContent?.length ?? 0))
          }
          const selection = window.getSelection()
          selection?.removeAllRanges()
          selection?.addRange(range)
          document.dispatchEvent(new Event('selectionchange'))
          return { ok: true, text: range.toString().slice(0, 30) }
        },
        { index, right },
      )

    await page.evaluate(() => {
      const scroller = document.querySelector('[data-rd-scroll-root="page"]')
      if (scroller instanceof HTMLElement) scroller.scrollTop = 180
    })
    await page.waitForTimeout(350)
    let blockIndex = await pickZh()
    if (blockIndex < 0) {
      await page.evaluate(() => {
        const scroller = document.querySelector('[data-rd-scroll-root="page"]')
        if (scroller instanceof HTMLElement) scroller.scrollTop = 0
      })
      await page.waitForTimeout(350)
      blockIndex = await pickZh()
    }
    assert.ok(blockIndex >= 0, 'a visible translated block exists for selection')
    const zhSelection = await selectZh(blockIndex)
    assert.ok(zhSelection.ok, 'zh selection created')
    await poll(
      page,
      () => (document.querySelector('[data-rd-selection-menu]') !== null ? true : null),
      undefined,
      {
        message: 'R06 zh selection toolbar opens',
        timeout: 4000,
      },
    )
    await page.waitForTimeout(250)
    const initial = await r06ReadFloating(page)
    assert.ok(initial.menu !== null, 'toolbar rendered')
    assert.ok(
      initial.menu.insideViewport,
      `toolbar inside viewport: ${JSON.stringify(initial.menu)}`,
    )
    assert.ok(initial.bar !== null, 'sticky topbar measured')
    assert.ok(
      initial.menu.top >= initial.bar.bottom - 0.5,
      `toolbar clears the sticky bar (menu top ${initial.menu.top}, bar bottom ${initial.bar.bottom})`,
    )
    assert.ok(initial.menu.left >= 7.5 && initial.menu.right <= 1366 - 7.5)
    assert.equal(initial.popover, null)

    await page.evaluate(() => {
      const scroller = document.querySelector('[data-rd-scroll-root="page"]')
      if (scroller instanceof HTMLElement) scroller.scrollTop += 70
    })
    await page.waitForTimeout(350)
    const followed = await r06ReadFloating(page)
    assert.ok(followed.menu !== null, 'toolbar stays while its selection is still visible')
    assert.ok(followed.scrollTop >= initial.scrollTop + 60)
    assert.ok(
      followed.menu.top < initial.menu.top - 20,
      `toolbar follows the selection upward (${initial.menu.top} → ${followed.menu.top})`,
    )
    assert.ok(
      followed.menu.top >= followed.bar.bottom - 0.5,
      `followed toolbar still clears the sticky bar (${followed.menu.top} ≥ ${followed.bar.bottom})`,
    )
    assert.ok(followed.menu.insideViewport)
    assert.ok(
      followed.selectionRect !== null &&
        (Math.abs(followed.menu.top - (followed.selectionRect.bottom + 8)) < 2 ||
          Math.abs(followed.menu.top - (followed.selectionRect.top - 44 - 8)) < 2 ||
          followed.menu.top >= followed.bar.bottom + 3),
      `toolbar is anchored near the moved selection (${JSON.stringify(followed.selectionRect)} → menu ${followed.menu.top})`,
    )

    await page.evaluate(() => {
      const scroller = document.querySelector('[data-rd-scroll-root="page"]')
      if (scroller instanceof HTMLElement) scroller.scrollTop += 520
    })
    await page.waitForTimeout(400)
    const hidden = await r06ReadFloating(page)
    assert.equal(
      hidden.menu,
      null,
      'toolbar closes once its selection scrolls behind the topbar/out of view',
    )
    assert.equal(await page.locator('[data-rd-selection-menu]').count(), 0)

    // Cross-block selection never shows a floating menu: it writes the pinned live hint.
    await page.evaluate(() => {
      const scroller = document.querySelector('[data-rd-scroll-root="page"]')
      if (scroller instanceof HTMLElement) scroller.scrollTop = 0
    })
    await page.waitForTimeout(400)
    const firstBlock = await pickZh()
    if (firstBlock >= 0) {
      await selectZh(firstBlock, firstBlock + 1)
      await page.waitForTimeout(450)
      assert.equal(await page.locator('[data-rd-selection-menu]').count(), 0)
      const hint = await r06ReadNotice(page)
      assert.ok(hint.text.includes('暂不支持跨段'))
      assert.ok(hint.inViewport)
    }

    // PDF source selection -> translation popover: follow while visible, close when hidden.
    await page.evaluate(() => {
      window.getSelection()?.removeAllRanges()
      document.dispatchEvent(new Event('selectionchange'))
      const scroller = document.querySelector('[data-rd-scroll-root="page"]')
      if (scroller instanceof HTMLElement) scroller.scrollTop = 0
    })
    await page.waitForTimeout(350)
    const pdfSelection = await page.evaluate(() => {
      const layer = document.querySelector('[data-rd-page="1"] .textLayer')
      if (layer === null) return { ok: false, reason: 'no text layer' }
      const spans = [...layer.querySelectorAll('span')]
        .map((span) => ({
          span,
          text: (span.textContent ?? '').trim(),
          rect: span.getBoundingClientRect(),
        }))
        .filter(
          (item) =>
            item.text.length >= 12 &&
            item.rect.height > 0 &&
            item.rect.top > 150 &&
            item.rect.bottom < innerHeight - 140,
        )
      const pick = spans[0]
      if (pick === undefined) return { ok: false, reason: 'no visible span' }
      const walker = document.createTreeWalker(pick.span, NodeFilter.SHOW_TEXT)
      let node = walker.nextNode()
      while (node !== null && (node.textContent ?? '').trim().length < 10) node = walker.nextNode()
      if (node === null) return { ok: false, reason: 'no text node' }
      const length = node.textContent?.length ?? 0
      const start = Math.min(2, Math.max(0, length - 12))
      const end = Math.min(length, start + 12)
      const range = document.createRange()
      range.setStart(node, start)
      range.setEnd(node, end)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
      return { ok: true, text: range.toString(), spanText: pick.text.slice(0, 40) }
    })
    assert.ok(pdfSelection.ok, `PDF text selection created: ${JSON.stringify(pdfSelection)}`)
    await poll(
      page,
      () => (document.querySelector('[data-rd-selection-menu]') !== null ? true : null),
      undefined,
      {
        message: 'R06 PDF selection toolbar opens',
        timeout: 4000,
      },
    )
    const pdfMenu = await r06ReadFloating(page)
    assert.ok(pdfMenu.menu !== null && pdfMenu.menu.insideViewport)
    assert.ok(
      pdfMenu.menu.top >= pdfMenu.bar.bottom - 0.5,
      'PDF toolbar also clears the sticky bar',
    )
    assert.ok((await page.locator('[data-rd-selection-action="translate"]').count()) === 1)
    await page.locator('[data-rd-selection-action="translate"]').click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-popover="1"]') !== null ? true : null),
      undefined,
      {
        message: 'R06 translation popover opens',
        timeout: 5000,
      },
    )
    await page.waitForTimeout(250)
    const popStart = await r06ReadFloating(page)
    assert.ok(popStart.popover !== null, 'translation popover rendered')
    assert.ok(
      popStart.popover.insideViewport,
      `popover inside viewport: ${JSON.stringify(popStart.popover)}`,
    )
    assert.ok(
      popStart.popover.top >= popStart.bar.bottom - 0.5,
      `popover clears sticky topbar (${popStart.popover.top} ≥ ${popStart.bar.bottom})`,
    )
    assert.ok(
      popStart.popover.left >= popStart.pane.left &&
        popStart.popover.right <= popStart.pane.right + 1,
    )
    await page.evaluate(() => {
      const scroller = document.querySelector('[data-rd-scroll-root="page"]')
      if (scroller instanceof HTMLElement) scroller.scrollTop += 80
    })
    await page.waitForTimeout(350)
    const popMoved = await r06ReadFloating(page)
    if (popMoved.popover !== null) {
      assert.ok(
        popMoved.popover.top < popStart.popover.top - 20,
        `popover follows its visible anchor upward (${popStart.popover.top} → ${popMoved.popover.top})`,
      )
      assert.ok(popMoved.popover.top >= popMoved.bar.bottom - 0.5)
      assert.ok(popMoved.popover.insideViewport)
    }
    await page.evaluate(() => {
      const scroller = document.querySelector('[data-rd-scroll-root="page"]')
      if (scroller instanceof HTMLElement) scroller.scrollTop += 1300
    })
    await page.waitForTimeout(400)
    const popHidden = await r06ReadFloating(page)
    assert.equal(
      popHidden.popover,
      null,
      'translation popover closes safely once its anchor is hidden',
    )
    console.log(
      `  [R06] selection follow: menu ${initial.menu.top}→${followed.menu.top} (bar ${followed.bar.bottom}); popover start=${popStart.popover.top} moved=${popMoved.popover?.top ?? 'closed'} hidden=${popHidden.popover === null} pdfMenu=${pdfMenu.menu?.top}`,
    )
  })
})

// D02 browser additions (for a temporary copy of tests/browser/run.mjs).
// Existing assertion at the old initial payload `{ sort, order, limit }` must
// also accept `scopeViewId`; the new client always sends it on first pages.
// The existing D03 library browser test also still counts five calls to the
// legacy paper.properties.update endpoint; with D02 it must expect two legacy
// single-paper updates (quick status + reset confirmation) plus one
// paper.properties.batch carrying three per-item D03 baselines.

async function openD02Library(page) {
  await page.goto(`${origin}/library.html`, { waitUntil: 'domcontentloaded' })
  return await poll(
    page,
    () => {
      const snapshot = window.__RD_LIB_TEST__?.snapshot()
      return snapshot &&
        snapshot.rows === 50 &&
        snapshot.papersCount === 120 &&
        snapshot.queryCalls.length >= 1 &&
        snapshot.lastScope !== null
        ? snapshot
        : null
    },
    undefined,
    { message: 'D02 library fixture ready with selection scope', timeout: 10000 },
  )
}

async function clickD02Row(page, id, modifiers = []) {
  await page.locator(`#lib-row-${id}`).click(modifiers.length > 0 ? { modifiers } : undefined)
}

async function openD02SelectionDetails(page) {
  const details = page.locator('[data-rd-batch-selection="1"]')
  if ((await details.getAttribute('open')) === null) {
    await details.locator('summary').click()
  }
  await poll(
    page,
    () => {
      const element = document.querySelector('[data-rd-batch-selection="1"]')
      return element instanceof HTMLDetailsElement && element.open ? true : null
    },
    undefined,
    { message: 'D02 selected-paper disclosure opened', timeout: 5000 },
  )
  return await details.locator('[data-rd-batch-item]').evaluateAll((items) =>
    items.map((item) => ({
      id: item.getAttribute('data-rd-batch-item'),
      text: item.textContent ?? '',
    })),
  )
}

test('library: D02-1 Ctrl A/B then filter clears stale selection and batch writes only B/C', async () => {
  await withPage('d02-filter-clears-selection', async (page) => {
    const loaded = await openD02Library(page)
    const initialScope = loaded.lastScope
    await clickD02Row(page, 'p120')
    await clickD02Row(page, 'p119', ['Control'])
    await poll(
      page,
      () => (document.body.innerText.includes('已选 2 篇') ? true : null),
      undefined,
      { message: 'D02 selected p120 and p119', timeout: 5000 },
    )
    const initialRows = await openD02SelectionDetails(page)
    assert.deepEqual(
      initialRows.map((row) => row.id),
      ['p120', 'p119'],
      'selection detail order matches explicit selection',
    )
    assert.match(initialRows[0].text, /Fixture Paper 120/)
    assert.match(initialRows[1].text, /Fixture Paper 119/)

    const search = page.locator('input[aria-label="搜索论文"]')
    await search.fill('Paper 11')
    await search.press('Enter')
    const filtered = await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.queryCalls.length < 2) return null
        if (!snapshot.queryCalls.every((call) => call.finished)) return null
        if (!snapshot.bodyText.includes('匹配 10 篇')) return null
        if (document.getElementById('lib-row-p120') !== null) return null
        if (!snapshot.bodyText.includes('筛选条件已更改，已取消多选，仅保留当前论文。')) {
          return null
        }
        return snapshot
      },
      undefined,
      { message: 'D02 search filter committed and multi-select cleared', timeout: 10000 },
    )
    assert.equal(filtered.paperStates.p120.status, '待读')
    assert.equal(filtered.itemWrites.length, 0, 'filtering itself writes nothing')
    assert.ok(!filtered.bodyText.includes('已选 2 篇'), 'stale two-paper selection is gone')

    await clickD02Row(page, 'p118', ['Control'])
    await poll(
      page,
      () => (document.body.innerText.includes('已选 2 篇') ? true : null),
      undefined,
      { message: 'D02 selected filtered p119 and p118', timeout: 5000 },
    )
    const filteredRows = await openD02SelectionDetails(page)
    assert.deepEqual(
      filteredRows.map((row) => row.id),
      ['p119', 'p118'],
      'details list p119 then p118 in explicit order',
    )
    await page.getByRole('button', { name: '将所选全部标为已读', exact: true }).click()
    const completed = await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.itemWrites.length < 2) return null
        if (!snapshot.batchCalls.some((call) => call.finished)) return null
        if (!snapshot.logs.every((entry) => entry.finished)) return null
        if (snapshot.paperStates.p119.status !== '已读') return null
        if (snapshot.paperStates.p118.status !== '已读') return null
        return snapshot
      },
      undefined,
      { message: 'D02 filtered batch finished', timeout: 8000 },
    )
    assert.equal(completed.batchCalls.length, 1, 'one batch endpoint request')
    assert.equal(completed.updateCalls, 0, 'no legacy per-paper update RPC')
    assert.deepEqual(
      completed.batchCalls[0].payload.selection.ids,
      ['p119', 'p118'],
      'batch targets are exactly the explicit filtered selection',
    )
    assert.notEqual(completed.batchCalls[0].payload.selection.token, initialScope.token)
    assert.notEqual(
      completed.batchCalls[0].payload.selection.criteriaHash,
      initialScope.criteriaHash,
    )
    assert.deepEqual(
      completed.itemWrites.map((write) => write.id),
      ['p119', 'p118'],
    )
    assert.equal(completed.paperStates.p120.status, '待读')
    assert.ok(completed.bodyText.includes('Fixture Paper 119'))
    assert.ok(completed.bodyText.includes('Fixture Paper 118'))
    assert.deepEqual(completed.errors, [])

    const writesBeforeStale = completed.itemWrites.length
    const staleResponse = await page.evaluate(
      async ({ scope }) => {
        return await window.__RD_LIB_TEST__.sendBatch(
          { token: scope.token, criteriaHash: scope.criteriaHash, ids: ['p120', 'p119'] },
          { delta: [{ op: 'add-tag', value: 'stale-must-not-write' }] },
        )
      },
      { scope: initialScope },
    )
    assert.equal(staleResponse.ok, false)
    assert.ok(
      ['ERR_SELECTION_STALE', 'ERR_SELECTION_INVALID'].includes(staleResponse.error.code),
      `old token rejected with selection error (got ${staleResponse.error.code})`,
    )
    const afterStale = await page.evaluate(() => window.__RD_LIB_TEST__.snapshot())
    assert.equal(afterStale.itemWrites.length, writesBeforeStale, 'stale token writes nothing')
    assert.equal(afterStale.paperStates.p120.status, '待读')
    assert.deepEqual(afterStale.errors, [])
  })
})

test('library: D02-7 old Host without selectionScope fails closed with zero batch requests', async () => {
  await withPage('d02-old-host-fail-closed', async (page) => {
    await openD02Library(page)
    await page.evaluate(() => window.__RD_LIB_TEST__.setOmitSelectionScope(true))
    const before = await page.evaluate(() => window.__RD_LIB_TEST__.snapshot().queryCalls.length)
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await poll(
      page,
      (count) => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot &&
          snapshot.queryCalls.length > count &&
          snapshot.queryCalls.every((call) => call.finished)
          ? snapshot
          : null
      },
      before,
      { message: 'D02-7 old-Host-style query without scope completed', timeout: 8000 },
    )
    await clickD02Row(page, 'p120')
    await clickD02Row(page, 'p119', ['Control'])
    await page.getByRole('button', { name: '将所选全部标为已读', exact: true }).click()
    const failedClosed = await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot && snapshot.bodyText.includes('不支持安全批量操作') ? snapshot : null
      },
      undefined,
      { message: 'D02-7 batch fails closed visibly on old Host', timeout: 5000 },
    )
    assert.equal(failedClosed.batchCalls.length, 0, 'no batch RPC sent')
    assert.equal(failedClosed.updateCalls, 0, 'never falls back to legacy per-paper writes')
    assert.equal(failedClosed.itemWrites.length, 0)
    assert.equal(failedClosed.paperStates.p120.status, '待读')
    assert.equal(failedClosed.paperStates.p119.status, '待读')
    assert.deepEqual(failedClosed.errors, [])
  })
})

test('library: D02-6 quick status and reset stay single-paper while batch carries each D03 per-item baseline', async () => {
  await withPage('d02-d03-baselines', async (page) => {
    await openD02Library(page)
    await page.evaluate(() => {
      const api = window.__RD_LIB_TEST__
      api.setReadingState('p120', '在读', 2)
      api.setReadingState('p119', '在读', 3)
      api.setReadingState('p118', '待读', 1)
      api.setReadingState('p117', '在读', 4)
      api.setReadingState('p116', '已读', 7)
    })
    const before = await page.evaluate(() => window.__RD_LIB_TEST__.snapshot().queryCalls.length)
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await poll(
      page,
      (count) => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot &&
          snapshot.queryCalls.length > count &&
          snapshot.queryCalls.every((call) => call.finished)
          ? true
          : null
      },
      before,
      { message: 'D02-6 reading states refreshed', timeout: 8000 },
    )
    const legacyUpdates = async (count) =>
      await poll(
        page,
        (expected) => {
          const updates = (window.__RD_LIB_TEST__?.snapshot().logs ?? []).filter(
            (entry) => entry.method === 'paper.properties.update',
          )
          return updates.length === expected && updates.every((entry) => entry.finished)
            ? updates.map((entry) => entry.payload)
            : null
        },
        count,
        { message: `D02-6 expects ${count} legacy single-paper updates`, timeout: 8000 },
      )

    await page.locator('#lib-row-p120').click()
    await poll(
      page,
      () => document.querySelector('#lib-row-p120')?.getAttribute('data-focused') === 'true',
      undefined,
      { message: 'D02-6 focused p120', timeout: 5000 },
    )
    await page
      .getByRole('group', { name: '阅读状态' })
      .getByRole('button', { name: '已读', exact: true })
      .click()
    const afterQuick = await legacyUpdates(1)
    assert.equal(afterQuick[0].id, 'p120')
    assert.deepEqual(afterQuick[0].delta, [
      { op: 'set-status', status: '已读', expectedStatus: '在读', expectedLastPage: 2 },
    ])

    await page.locator('#lib-row-p119').click()
    await poll(
      page,
      () => document.querySelector('#lib-row-p119')?.getAttribute('data-focused') === 'true',
      undefined,
      { message: 'D02-6 focused p119', timeout: 5000 },
    )
    await page
      .getByRole('group', { name: '阅读状态' })
      .getByRole('button', { name: '待读', exact: true })
      .click()
    await page.getByRole('button', { name: '重置页码并标为待读', exact: true }).click()
    const afterReset = await legacyUpdates(2)
    assert.deepEqual(afterReset[1].delta, [
      {
        op: 'set-status',
        status: '待读',
        resetLastPage: true,
        expectedStatus: '在读',
        expectedLastPage: 3,
      },
    ])

    await page.locator('#lib-row-p118').click()
    await page.locator('#lib-row-p117').click({ modifiers: ['Control'] })
    await page.locator('#lib-row-p116').click({ modifiers: ['Control'] })
    await page.getByRole('button', { name: '将所选全部标为已读', exact: true }).click()
    const completed = await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.batchCalls.length < 1) return null
        if (!snapshot.batchCalls.every((call) => call.finished)) return null
        if (snapshot.lastBatchResult === null) return null
        if (snapshot.paperStates.p118.status !== '已读') return null
        return snapshot
      },
      undefined,
      { message: 'D02-6 batch finished with per-item baselines', timeout: 8000 },
    )
    assert.equal(completed.updateCalls, 2, 'batch is not implemented by legacy update calls')
    const batch = completed.batchCalls[0].payload
    assert.deepEqual(batch.selection.ids, ['p118', 'p117', 'p116'])
    assert.deepEqual(batch.itemDeltas, [
      {
        id: 'p118',
        delta: [{ op: 'set-status', status: '已读', expectedStatus: '待读', expectedLastPage: 1 }],
      },
      {
        id: 'p117',
        delta: [{ op: 'set-status', status: '已读', expectedStatus: '在读', expectedLastPage: 4 }],
      },
      {
        id: 'p116',
        delta: [{ op: 'set-status', status: '已读', expectedStatus: '已读', expectedLastPage: 7 }],
      },
    ])
    assert.equal(
      batch.delta,
      undefined,
      'D03 baseline-carrying batch uses itemDeltas, never one shared status baseline',
    )
    assert.deepEqual(
      completed.itemWrites.map((write) => write.id),
      ['p118', 'p117'],
      'already-read p116 is unchanged and not written',
    )
    assert.deepEqual(
      completed.lastBatchResult.items.map((item) => [item.id, item.status]),
      [
        ['p118', 'saved'],
        ['p117', 'saved'],
        ['p116', 'unchanged'],
      ],
    )
    assert.equal(completed.paperStates.p119.status, '待读')
    assert.equal(completed.paperStates.p119.lastPage, 1)
    assert.equal(completed.paperStates.p120.status, '已读')
    assert.deepEqual(completed.errors, [])
  })
})

test('library: D02-2 externally moved-out selected paper is skipped while valid peers save', async () => {
  await withPage('d02-external-move-out', async (page) => {
    const loaded = await openD02Library(page)
    const initial = loaded.lastScope
    await page.locator('button.lib-side-item', { hasText: '#fixture' }).first().click()
    await poll(
      page,
      (oldToken) => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.lastScope === null) return null
        if (snapshot.lastScope.token === oldToken) return null
        if (!snapshot.queryCalls.every((call) => call.finished)) return null
        return snapshot.lastScope
      },
      initial.token,
      { message: 'D02 tag scope issued a new selection token', timeout: 8000 },
    )
    await clickD02Row(page, 'p120')
    await clickD02Row(page, 'p119', ['Control'])
    await page.evaluate(() => {
      window.__RD_LIB_TEST__.mutatePaper('p120', { tags: [] })
    })
    await page.getByRole('button', { name: '将所选全部标为已读', exact: true }).click()
    const completed = await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.lastBatchResult === null) return null
        if (!snapshot.batchCalls.some((call) => call.finished)) return null
        if (snapshot.paperStates.p119.status !== '已读') return null
        return snapshot
      },
      undefined,
      { message: 'D02 external-move-out batch finished', timeout: 8000 },
    )
    assert.equal(completed.batchCalls.length, 1)
    assert.deepEqual(completed.batchCalls[0].payload.selection.ids, ['p120', 'p119'])
    assert.deepEqual(
      completed.itemWrites.map((write) => write.id),
      ['p119'],
      'only the still in-scope paper was written',
    )
    const alpha = completed.lastBatchResult.items.find((item) => item.id === 'p120')
    assert.equal(alpha.status, 'skipped')
    assert.equal(alpha.reason, 'scope-changed')
    assert.equal(completed.paperStates.p120.status, '待读')
    assert.deepEqual(completed.paperStates.p120.tags, [])
    assert.equal(completed.paperStates.p119.status, '已读')
    assert.equal(completed.updateCalls, 0)
    assert.ok(completed.bodyText.includes('Fixture Paper 120'))
    assert.ok(completed.bodyText.includes('未写入'))
    assert.deepEqual(completed.errors, [])
  })
})

test('library: D02-3 partial batch failure reports each item and continues', async () => {
  await withPage('d02-partial-failure', async (page) => {
    await openD02Library(page)
    await clickD02Row(page, 'p120')
    await clickD02Row(page, 'p119', ['Control'])
    await clickD02Row(page, 'p118', ['Control'])
    await page.evaluate(() => {
      window.__RD_LIB_TEST__.failNextBatchItem('p119', {
        code: 'ERR_INTERNAL',
        message: '模拟写入失败',
      })
    })
    await page.getByRole('button', { name: '将所选全部标为已读', exact: true }).click()
    const completed = await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.lastBatchResult === null) return null
        if (!snapshot.batchCalls.some((call) => call.finished)) return null
        if (snapshot.paperStates.p120.status !== '已读') return null
        if (snapshot.paperStates.p118.status !== '已读') return null
        if (!snapshot.bodyText.includes('模拟写入失败')) return null
        if (!snapshot.bodyText.includes('批量完成：成功 2 篇，失败 1 篇')) return null
        return snapshot
      },
      undefined,
      { message: 'D02 partial failure report finished', timeout: 8000 },
    )
    assert.deepEqual(
      completed.lastBatchResult.items.map((item) => [item.id, item.status]),
      [
        ['p120', 'saved'],
        ['p119', 'failed'],
        ['p118', 'saved'],
      ],
    )
    assert.equal(completed.lastBatchResult.items[1].errorCode, 'ERR_INTERNAL')
    assert.deepEqual(
      completed.itemWrites.map((write) => write.id),
      ['p120', 'p118'],
      'failed item has no write log entry',
    )
    assert.equal(completed.paperStates.p119.status, '待读')
    assert.equal(completed.paperStates.p120.status, '已读')
    assert.equal(completed.paperStates.p118.status, '已读')
    assert.equal(completed.batchCalls.length, 1)
    assert.equal(completed.updateCalls, 0)
    assert.ok(completed.bodyText.includes('Fixture Paper 119'))
    assert.deepEqual(completed.errors, [])
  })
})

test('library: D02-4 changing scope during an in-flight batch stops remaining writes', async () => {
  await withPage('d02-mid-batch-scope-change', async (page) => {
    const loaded = await openD02Library(page)
    await page.locator('button.lib-side-item', { hasText: '#fixture' }).first().click()
    await poll(
      page,
      (oldToken) => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.lastScope === null) return null
        if (snapshot.lastScope.token === oldToken) return null
        return snapshot.queryCalls.every((call) => call.finished) ? snapshot : null
      },
      loaded.lastScope.token,
      { message: 'D02 mid-batch tag scope ready', timeout: 8000 },
    )
    await clickD02Row(page, 'p120')
    await clickD02Row(page, 'p119', ['Control'])
    await clickD02Row(page, 'p118', ['Control'])
    const queriesBefore = await page.evaluate(
      () => window.__RD_LIB_TEST__.snapshot().queryCalls.length,
    )
    await page.evaluate(() => window.__RD_LIB_TEST__.setBatchDelay(180))
    await page.getByRole('button', { name: '将所选全部标为已读', exact: true }).click()
    await poll(
      page,
      () => (window.__RD_LIB_TEST__.snapshot().itemWrites.length === 1 ? true : null),
      undefined,
      { message: 'first batch item wrote before scope change', timeout: 8000 },
    )
    await page.locator('button[title="筛选状态为「待读」的论文"]').click()
    await poll(
      page,
      (before) => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.queryCalls.length <= before) return null
        if (!snapshot.queryCalls.every((call) => call.finished)) return null
        return snapshot
      },
      queriesBefore,
      { message: 'new scope query completed after mid-batch filter change', timeout: 8000 },
    )
    await page.waitForTimeout(800)
    const settled = await page.evaluate(() => window.__RD_LIB_TEST__.snapshot())
    assert.deepEqual(
      settled.itemWrites.map((write) => write.id),
      ['p120'],
      'only the already-completed first item remains written',
    )
    assert.equal(settled.paperStates.p120.status, '已读')
    assert.equal(settled.paperStates.p119.status, '待读')
    assert.equal(settled.paperStates.p118.status, '待读')
    assert.equal(settled.batchCalls.length, 1)
    assert.equal(settled.updateCalls, 0)
    assert.ok(
      settled.lastBatchResult.aborted === 'cancelled' ||
        settled.lastBatchResult.aborted === 'scope-changed',
    )
    assert.deepEqual(settled.errors, [])
  })
})

test('library: D02-5 disclosure lists unloaded selected paper after refresh and cross-page batch uses cached baseline', async () => {
  await withPage('d02-expand-unloaded', async (page) => {
    await openD02Library(page)
    await page.getByRole('button', { name: '加载更多', exact: true }).click()
    await poll(
      page,
      () => (window.__RD_LIB_TEST__?.snapshot().rows === 100 ? true : null),
      undefined,
      { message: 'D02 second page loaded for cross-page selection', timeout: 8000 },
    )
    await clickD02Row(page, 'p120')
    const p051 = page.locator('#lib-row-p051')
    await p051.scrollIntoViewIfNeeded()
    await p051.click({ modifiers: ['Control'] })
    await poll(
      page,
      () => (document.body.innerText.includes('已选 2 篇') ? true : null),
      undefined,
      { message: 'D02 selected one loaded page-1 and one loaded page-2 item', timeout: 5000 },
    )
    const queriesBefore = await page.evaluate(
      () => window.__RD_LIB_TEST__.snapshot().queryCalls.length,
    )
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await poll(
      page,
      (before) => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.queryCalls.length <= before) return null
        if (!snapshot.queryCalls.every((call) => call.finished)) return null
        if (snapshot.rows !== 50) return null
        if (!snapshot.bodyText.includes('已选 2 篇')) return null
        return snapshot
      },
      queriesBefore,
      { message: 'D02 refresh kept explicit cross-page selection', timeout: 8000 },
    )
    const rows = await openD02SelectionDetails(page)
    assert.deepEqual(
      rows.map((row) => row.id),
      ['p120', 'p051'],
      'disclosure keeps selected order including the unloaded page-2 paper',
    )
    assert.match(rows[0].text, /Fixture Paper 120/)
    assert.match(rows[1].text, /Fixture Paper 051/)
    assert.ok(rows[1].text.includes('尚未加载'), 'unloaded selected paper is marked explicitly')
    assert.equal(await page.locator('#lib-row-p051').count(), 0, 'page-2 row is not loaded')
    await page.getByRole('button', { name: '将所选全部标为已读', exact: true }).click()
    const completed = await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.itemWrites.length < 2) return null
        if (!snapshot.batchCalls.some((call) => call.finished)) return null
        if (snapshot.paperStates.p051.status !== '已读') return null
        return snapshot
      },
      undefined,
      { message: 'D02 cross-page batch finished with cached explicit baselines', timeout: 8000 },
    )
    assert.deepEqual(completed.batchCalls[0].payload.selection.ids, ['p120', 'p051'])
    assert.deepEqual(
      completed.itemWrites.map((write) => write.id),
      ['p120', 'p051'],
    )
    assert.equal(completed.paperStates.p051.status, '已读')
    assert.equal(completed.updateCalls, 0)
    assert.deepEqual(completed.errors, [])
  })
})

test('library: D02-8 old batch report is cleared by scope change, refresh, clear selection and normal selection change', async () => {
  await withPage('d02-report-clear', async (page) => {
    await openD02Library(page)
    await clickD02Row(page, 'p120')
    await clickD02Row(page, 'p119', ['Control'])
    await page.getByRole('button', { name: '将所选全部标为已读', exact: true }).click()
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot &&
          snapshot.itemWrites.length === 2 &&
          snapshot.batchCalls.some((call) => call.finished) &&
          snapshot.bodyText.includes('批量操作结果')
          ? true
          : null
      },
      undefined,
      { message: 'D02-8 first batch report visible', timeout: 8000 },
    )
    await page.locator('button.lib-side-item', { hasText: '#fixture' }).first().click()
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot &&
          snapshot.queryCalls.length >= 2 &&
          snapshot.queryCalls.every((call) => call.finished) &&
          !snapshot.bodyText.includes('批量操作结果')
          ? true
          : null
      },
      undefined,
      { message: 'D02-8 scope change cleared old report', timeout: 8000 },
    )

    await clickD02Row(page, 'p120', ['Control'])
    await poll(
      page,
      () => (document.body.innerText.includes('已选 2 篇') ? true : null),
      undefined,
      { message: 'D02-8 re-selected two papers in tag scope', timeout: 5000 },
    )
    await page.getByRole('button', { name: '将所选全部标为已读', exact: true }).click()
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot &&
          snapshot.batchCalls.length === 2 &&
          snapshot.batchCalls.every((call) => call.finished) &&
          snapshot.bodyText.includes('批量操作结果') &&
          snapshot.bodyText.includes('未改动')
          ? true
          : null
      },
      undefined,
      { message: 'D02-8 unchanged batch still shows a report', timeout: 8000 },
    )
    const beforeRefresh = await page.evaluate(
      () => window.__RD_LIB_TEST__.snapshot().queryCalls.length,
    )
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await poll(
      page,
      (before) => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot &&
          snapshot.queryCalls.length > before &&
          snapshot.queryCalls.every((call) => call.finished) &&
          !snapshot.bodyText.includes('批量操作结果')
          ? true
          : null
      },
      beforeRefresh,
      { message: 'D02-8 refresh cleared old report', timeout: 8000 },
    )

    await page.getByRole('button', { name: '将所选全部标为已读', exact: true }).click()
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot &&
          snapshot.batchCalls.length === 3 &&
          snapshot.batchCalls.every((call) => call.finished) &&
          snapshot.bodyText.includes('批量操作结果')
          ? true
          : null
      },
      undefined,
      { message: 'D02-8 third batch report visible', timeout: 8000 },
    )
    await page.getByRole('button', { name: '取消选择', exact: true }).click()
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot &&
          !snapshot.bodyText.includes('批量操作结果') &&
          !snapshot.bodyText.includes('已选 2 篇')
          ? true
          : null
      },
      undefined,
      { message: 'D02-8 clear selection cleared old report', timeout: 5000 },
    )

    await clickD02Row(page, 'p120')
    await clickD02Row(page, 'p119', ['Control'])
    await page.getByRole('button', { name: '将所选全部标为已读', exact: true }).click()
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot &&
          snapshot.batchCalls.length === 4 &&
          snapshot.batchCalls.every((call) => call.finished) &&
          snapshot.bodyText.includes('批量操作结果')
          ? true
          : null
      },
      undefined,
      { message: 'D02-8 fourth batch report visible', timeout: 8000 },
    )
    await clickD02Row(page, 'p118')
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot && snapshot.paperStates.p119 && !snapshot.bodyText.includes('批量操作结果')
          ? true
          : null
      },
      undefined,
      { message: 'D02-8 explicit selection change cleared old report', timeout: 5000 },
    )
    assert.deepEqual(await page.evaluate(() => window.__RD_LIB_TEST__.snapshot().errors), [])
  })
})

test('library: D02-9 a late rejection from a cancelled batch cannot clear the newer batch busy state', async () => {
  await withPage('d02-late-reject-busy', async (page) => {
    await openD02Library(page)
    await clickD02Row(page, 'p120')
    await clickD02Row(page, 'p119', ['Control'])
    await page.evaluate(() => {
      window.__RD_LIB_TEST__.rejectNextBatch(650, '模拟旧批次晚到失败')
      window.__RD_LIB_TEST__.setBatchDelay(1000)
    })
    await page.getByRole('button', { name: '将所选全部标为已读', exact: true }).click()
    await page.locator('button.lib-side-item', { hasText: '#fixture' }).first().click()
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot &&
          snapshot.batchCalls.length === 1 &&
          snapshot.queryCalls.length >= 2 &&
          snapshot.queryCalls.every((call) => call.finished)
          ? true
          : null
      },
      undefined,
      { message: 'D02-9 first scope query finished while old batch rejects late', timeout: 8000 },
    )
    await clickD02Row(page, 'p120', ['Control'])
    await poll(
      page,
      () => (document.body.innerText.includes('已选 2 篇') ? true : null),
      undefined,
      { message: 'D02-9 new selection ready for batch 2', timeout: 5000 },
    )
    await page.getByRole('button', { name: '将所选全部标为已读', exact: true }).click()
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot &&
          snapshot.batchCalls.length === 2 &&
          snapshot.batchCalls[0].finished &&
          !snapshot.batchCalls[1].finished
          ? true
          : null
      },
      undefined,
      { message: 'D02-9 second batch in flight before old rejection', timeout: 5000 },
    )
    // The old request rejects at ~650ms; batch 2 takes two 1000ms item delays.
    await page.waitForTimeout(600)
    const during = await page.evaluate(() => window.__RD_LIB_TEST__.snapshot())
    const button = page.getByRole('button', { name: '将所选全部标为已读', exact: true })
    assert.equal(
      await button.isDisabled(),
      true,
      'newer batch remains busy after the cancelled batch late rejection',
    )
    assert.ok(!during.bodyText.includes('模拟旧批次晚到失败'), 'old error is not shown for batch 2')
    const final = await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot &&
          snapshot.batchCalls.length === 2 &&
          snapshot.batchCalls.every((call) => call.finished) &&
          snapshot.paperStates.p119.status === '已读' &&
          snapshot.paperStates.p120.status === '已读'
          ? snapshot
          : null
      },
      undefined,
      { message: 'D02-9 second batch finishes normally', timeout: 8000 },
    )
    assert.equal(final.itemWrites.length, 2, 'only the newer batch wrote both selected papers')
    assert.ok(!final.bodyText.includes('模拟旧批次晚到失败'))
    assert.deepEqual(final.errors, [])
  })
})

function latencyStats(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const pick = (fraction) => {
    if (sorted.length === 0) return 0
    return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1))]
  }
  return {
    mean: Number(
      (values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length)).toFixed(3),
    ),
    p50: Number(pick(0.5).toFixed(3)),
    p95: Number(pick(0.95).toFixed(3)),
    max: Number((sorted[sorted.length - 1] ?? 0).toFixed(3)),
  }
}

const R04_TYPING = '性能输入二十字符用于测量记录性能输入二十'

test('R04: chat draft is isolated in a memo composer; long Markdown and page slots are not re-rendered while typing', async () => {
  await withPage('r04-chat-typing', async (page) => {
    await openR01Reader(page, '?perf=1&perfStream=1&book=100')
    await page.evaluate(() => {
      window.__RD_CHAT_RENDER_PROBE__ = { renders: [] }
    })
    await page
      .locator('[data-rd-reader-topbar="reader"]')
      .getByRole('button', { name: '问 AI', exact: true })
      .click()
    const dock = page.locator('[data-rd-chat]')
    await dock.waitFor({ state: 'visible', timeout: 10000 })
    const textarea = dock.locator('textarea')
    await textarea.waitFor({ state: 'visible' })

    const typeSync = (chars) =>
      page.evaluate((inputChars) => {
        const field = document.querySelector('[data-rd-chat] textarea')
        if (!(field instanceof HTMLTextAreaElement)) throw new Error('missing chat textarea')
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
        if (setter === undefined) throw new Error('missing textarea value setter')
        field.focus()
        const times = []
        for (const ch of inputChars) {
          const started = performance.now()
          setter.call(field, field.value + ch)
          field.dispatchEvent(
            new InputEvent('input', { bubbles: true, inputType: 'insertText', data: ch }),
          )
          times.push(performance.now() - started)
        }
        return {
          times,
          value: field.value,
          focused: document.activeElement === field,
        }
      }, chars)

    // Short-conversation baseline for the same real Workbench instance.
    const shortTyping = await typeSync(R04_TYPING)
    assert.equal(shortTyping.value, R04_TYPING)
    assert.equal(shortTyping.times.length, 20)
    assert.equal(shortTyping.focused, true, 'native input dispatch keeps textarea focus')
    await textarea.fill('')
    const shortStats = latencyStats(shortTyping.times)

    // Send one question; the mock streams a 24-section partial answer first,
    // then the full 64-section Markdown answer on the next poll.
    await page.evaluate(() => {
      window.__RD_CHAT_RENDER_PROBE__.renders.length = 0
    })
    await textarea.fill('PERF_LONG 请详细讲解方法')
    await dock.getByRole('button', { name: '发送', exact: true }).click()
    const finalInfo = await poll(
      page,
      () => {
        const chat = document.querySelector('[data-rd-chat]')
        if (!(chat instanceof HTMLElement)) return null
        const field = chat.querySelector('textarea')
        const save = chat.querySelector('[data-rd-save-excerpt]')
        const h3 = chat.querySelectorAll('.rd-chat-md h3').length
        if (
          h3 !== 64 ||
          save === null ||
          !(field instanceof HTMLTextAreaElement) ||
          field.placeholder.includes('等待回答')
        ) {
          return null
        }
        return {
          h3,
          messageId: save.getAttribute('data-rd-save-excerpt') ?? '',
          chatTextLength: chat.innerText.length,
        }
      },
      undefined,
      { message: 'R04 streamed 64-section answer complete', timeout: 20000 },
    )
    const streamProbe = await page.evaluate(() =>
      window.__RD_CHAT_RENDER_PROBE__.renders.map((entry) => ({ ...entry })),
    )
    const markdownEvents = streamProbe.filter(
      (entry) => entry.component === 'markdown' && entry.messageId === finalInfo.messageId,
    )
    assert.ok(
      markdownEvents.length >= 2,
      `streaming poll updates re-render this one message (markdown events=${markdownEvents.length})`,
    )
    assert.ok(
      markdownEvents[0].chars < markdownEvents[markdownEvents.length - 1].chars,
      'the same assistant message grows from the partial to the full answer',
    )
    assert.ok(
      markdownEvents.some((entry) => entry.chars < 3000) &&
        markdownEvents.some((entry) => entry.chars > 5000),
      `partial/full content lengths observed: ${markdownEvents.map((entry) => entry.chars).join(',')}`,
    )

    const markers = await page.evaluate(() => {
      const chat = document.querySelector('[data-rd-chat]')
      const md = chat?.querySelector('.rd-chat-md')
      if (!(md instanceof HTMLElement)) throw new Error('missing long answer markdown node')
      const walker = document.createTreeWalker(md, NodeFilter.SHOW_TEXT)
      const textNode = walker.nextNode()
      const pageWrappers = [...document.querySelectorAll('[data-rd-page]')]
      window.__R04_MARKERS__ = {
        md,
        title: md.querySelector('h3'),
        textNode,
        textBefore: md.textContent,
        pageWrappers,
      }
      window.__RD_CHAT_RENDER_PROBE__.renders.length = 0
      return {
        pageWrappers: pageWrappers.length,
        h3: md.querySelectorAll('h3').length,
        textLength: md.textContent?.length ?? 0,
        textNodeConnected: textNode?.isConnected ?? false,
      }
    })
    assert.ok(markers.pageWrappers >= 20, `many page slots exist (${markers.pageWrappers})`)
    assert.equal(markers.h3, 64)
    assert.equal(markers.textNodeConnected, true)

    // Same 20-character real input dispatch while the long answer is on screen.
    const longTyping = await typeSync(R04_TYPING)
    const longStats = latencyStats(longTyping.times)
    const afterTyping = await page.evaluate(() => {
      const saved = window.__R04_MARKERS__
      const chat = document.querySelector('[data-rd-chat]')
      const md = chat?.querySelector('.rd-chat-md')
      const field = chat?.querySelector('textarea')
      const wrappers = [...document.querySelectorAll('[data-rd-page]')]
      const counts = {}
      for (const entry of window.__RD_CHAT_RENDER_PROBE__.renders) {
        counts[entry.component] = (counts[entry.component] ?? 0) + 1
      }
      return {
        value: field instanceof HTMLTextAreaElement ? field.value : '',
        focused: document.activeElement === field,
        mdSame: md === saved.md,
        titleSame: saved.title instanceof Element && md?.querySelector('h3') === saved.title,
        textNodeSame:
          saved.textNode !== null &&
          saved.textNode !== undefined &&
          saved.textNode.isConnected === true &&
          md?.contains(saved.textNode) === true,
        textUnchanged: md?.textContent === saved.textBefore,
        pagesSame:
          wrappers.length === saved.pageWrappers.length &&
          wrappers.every((wrapper, index) => wrapper === saved.pageWrappers[index]),
        pageCount: wrappers.length,
        renders: counts,
        totalRenders: window.__RD_CHAT_RENDER_PROBE__.renders.length,
      }
    })
    assert.equal(longTyping.value, R04_TYPING, 'all 20 keystrokes reached the draft')
    assert.equal(longTyping.focused, true, 'typing keeps focus in the chat textarea')
    assert.equal(afterTyping.value, R04_TYPING)
    assert.equal(afterTyping.focused, true)
    assert.equal(afterTyping.mdSame, true, 'long answer DOM node survives typing')
    assert.equal(afterTyping.titleSame, true, 'its first heading element survives typing')
    assert.equal(afterTyping.textNodeSame, true, 'its first text node is not rebuilt')
    assert.equal(afterTyping.textUnchanged, true, 'long answer text is unchanged')
    assert.equal(afterTyping.pagesSame, true, 'every page slot wrapper keeps its DOM identity')
    assert.equal(afterTyping.pageCount, markers.pageWrappers)
    assert.equal(
      afterTyping.renders.message ?? 0,
      0,
      'no message item re-renders for draft keystrokes',
    )
    assert.equal(
      afterTyping.renders.markdown ?? 0,
      0,
      'no Markdown parser/renderer runs for draft keystrokes',
    )
    assert.equal(
      afterTyping.renders['chat-list'] ?? 0,
      0,
      'the conversation list is memoized away from draft state',
    )
    assert.ok(
      (afterTyping.renders.composer ?? 0) >= 20,
      `each keystroke re-renders only the memo composer (renders=${afterTyping.renders.composer ?? 0})`,
    )
    // Generous headless relative thresholds (not a desktop SLA). The archived
    // pre-fix R04 baseline on this machine was 8.62-9.46 ms mean / 12.8-14.8 ms p95.
    assert.ok(
      longStats.mean < 4,
      `long-answer typing mean ${longStats.mean} ms is under 4 ms (pre-fix baseline 8.62-9.46 ms)`,
    )
    assert.ok(
      longStats.p95 < 8,
      `long-answer typing p95 ${longStats.p95} ms is under 8 ms (pre-fix baseline 12.8-14.8 ms)`,
    )
    assert.ok(longStats.max < 25, `long-answer typing max ${longStats.max} ms is under 25 ms`)
    assert.ok(
      longStats.mean <= Math.max(2.5, shortStats.mean * 3),
      `long-answer mean ${longStats.mean} ms stays comparable to short-conversation baseline ${shortStats.mean} ms`,
    )

    // The draft is not lost when the dock unmounts: reopening restores it.
    await dock.getByRole('button', { name: '关闭 AI', exact: true }).click()
    await dock.waitFor({ state: 'detached', timeout: 5000 })
    await page
      .locator('[data-rd-reader-topbar="reader"]')
      .getByRole('button', { name: '问 AI', exact: true })
      .click()
    await dock.waitFor({ state: 'visible', timeout: 10000 })
    assert.equal(
      await dock.locator('textarea').inputValue(),
      R04_TYPING,
      'closing and reopening the AI dock preserves the unsent draft',
    )

    // Real keyboard typing/rAF sampling after clearing the probe draft.
    await textarea.fill('')
    await page.evaluate(() => {
      const sampler = { gaps: [], running: true, prev: 0 }
      window.__R04_RAF__ = sampler
      const tick = (now) => {
        if (sampler.prev > 0) sampler.gaps.push(now - sampler.prev)
        sampler.prev = now
        if (sampler.running) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    await textarea.focus()
    await page.keyboard.type('abcdefghijklmnopqrst', { delay: 18 })
    const rafRaw = await page.evaluate(() => {
      const sampler = window.__R04_RAF__
      sampler.running = false
      const gaps = [...sampler.gaps]
      return {
        value: document.querySelector('[data-rd-chat] textarea')?.value ?? '',
        gaps: gaps.length,
        gapValues: gaps,
        over25: gaps.filter((gap) => gap > 25).length,
        over50: gaps.filter((gap) => gap > 50).length,
      }
    })
    const raf = { ...rafRaw, ...latencyStats(rafRaw.gapValues) }
    assert.equal(raf.value, 'abcdefghijklmnopqrst', 'real keyboard typing fills the draft')
    assert.equal(raf.over50, 0, `no rAF gap over 50 ms while typing (max=${raf.max})`)
    assert.ok(raf.max < 45, `real typing rAF max gap ${raf.max} ms is under 45 ms`)

    // Completed-answer action still works: saving an excerpt through the parent.
    await dock.locator('[data-rd-save-excerpt]').click()
    const saved = await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        const entry = snapshot?.logs.find((log) => log.method === 'aiExcerpt.save')
        if (!entry || entry.finishedAt === undefined) return null
        return {
          question: String(entry.payload.question ?? ''),
          answerLength: String(entry.payload.answer ?? '').length,
          chatText: document.querySelector('[data-rd-chat]')?.innerText ?? '',
        }
      },
      undefined,
      { message: 'R04 excerpt saved', timeout: 5000 },
    )
    assert.ok(saved.question.includes('PERF_LONG'), 'save excerpt keeps the corresponding question')
    assert.ok(saved.answerLength > 5000, `saved full answer (${saved.answerLength} chars)`)
    assert.ok(saved.chatText.includes('已由你主动保存'), 'save excerpt status is visible')
    const savedStats = {
      short: shortStats,
      long: longStats,
      rendersWhileTyping: afterTyping.renders,
      raf: {
        gaps: raf.gaps,
        mean: raf.mean,
        p95: raf.p95,
        max: raf.max,
        over25: raf.over25,
        over50: raf.over50,
      },
      pageSlots: markers.pageWrappers,
      markdownTextLength: markers.textLength,
      streamMarkdownChars: markdownEvents.map((entry) => entry.chars),
      savedAnswerLength: saved.answerLength,
    }
    console.log(`[R04] ${JSON.stringify(savedStats)}`)
  })
})

async function a03OpenCitationAnswer(page) {
  await page
    .locator('[data-rd-reader-topbar="reader"]')
    .getByRole('button', { name: '问 AI', exact: true })
    .click()
  const dock = page.locator('[data-rd-chat]')
  await dock.waitFor({ state: 'visible', timeout: 10000 })
  await dock.getByRole('button', { name: '原文依据', exact: true }).click()
  await dock.locator('textarea').fill('A03 请给出可定位原文的引文')
  await dock.getByRole('button', { name: '发送', exact: true }).click()
  await poll(
    page,
    () => {
      const chat = document.querySelector('[data-rd-chat]')
      const text = chat?.innerText ?? ''
      const button = chat?.querySelector('[data-rd-citations="1"] button[title*="高亮原文"]')
      return button !== null &&
        button !== undefined &&
        text.includes('已定位引文 1 条') &&
        text.includes('A display equation stays as an image')
        ? true
        : null
    },
    undefined,
    { message: 'A03 evidence answer with a verified citation', timeout: 10000 },
  )
}

async function a03SearchState(page) {
  await page.evaluate(() => {
    if (typeof window.__A03_STATE__ === 'function') return
    window.__A03_STATE__ = () => {
      const input = document.querySelector('input[placeholder="全文搜索…"]')
      const row = input instanceof HTMLInputElement ? input.parentElement : null
      const spans = row ? [...row.querySelectorAll('span')] : []
      const counterSpan = spans.find(
        (span) => span.children.length === 0 && /^\d+\/\d+$/.test((span.textContent ?? '').trim()),
      )
      const statusSpan =
        spans.find((span) => span.style.maxWidth === '360px') ??
        spans.find((span) =>
          ['搜索中', '处 ·', '没有找到', '搜索失败', '仍在渲染', '引文临时定位'].some((part) =>
            (span.textContent ?? '').includes(part),
          ),
        )
      const orangeCount = (pageNumber) => {
        const wrapper = document.querySelector(`[data-rd-page="${pageNumber}"]`)
        const layer = wrapper?.querySelector('[data-rd-highlights="1"]')
        if (!layer) return -1
        return [...layer.children].filter((child) =>
          getComputedStyle(child).backgroundColor.includes('255, 140, 0'),
        ).length
      }
      const returnButton = document.querySelector('[data-rd-return-from-citation="1"]')
      const scroller = document.querySelector('[data-rd-scroll-root="page"]')
      const chat = document.querySelector('[data-rd-chat]')
      return {
        input: input instanceof HTMLInputElement ? input.value : null,
        counter: counterSpan?.textContent?.trim() ?? '',
        status: statusSpan?.textContent?.trim() ?? '',
        returnVisible: returnButton !== null,
        returnLabel: returnButton?.textContent?.trim() ?? '',
        orange1: orangeCount(1),
        orange2: orangeCount(2),
        scrollTop:
          scroller instanceof HTMLElement ? Math.round(scroller.scrollTop * 100) / 100 : null,
        chatText: chat?.innerText ?? '',
      }
    }
  })
  return page.evaluate(() => window.__A03_STATE__())
}

async function a03ClickCitation(page) {
  await page
    .locator('[data-rd-chat] [data-rd-citations="1"] button[title*="高亮原文"]')
    .first()
    .click()
}

test('A03: search selection, citation mark, return viewport and next/re-search precedence replay', async () => {
  await withPage('a03-search-citation-return', async (page) => {
    await openR01Reader(page, '?a03=1')
    await a03OpenCitationAnswer(page)
    await a03SearchState(page)
    const searchInput = page.locator('input[placeholder="全文搜索…"]')
    await searchInput.fill('page')
    await searchInput.press('Enter')
    let state = await poll(
      page,
      () => {
        const current = window.__A03_STATE__?.()
        return current &&
          current.counter === '1/2' &&
          current.status.startsWith('第 1/2 处 · 第 1 页：page') &&
          current.orange1 > 0
          ? current
          : null
      },
      undefined,
      { message: 'A03 first search match painted on page 1', timeout: 15000 },
    )
    assert.equal(state.input, 'page')
    assert.equal(state.returnVisible, false)
    const orangeBeforeCitation = state.orange1

    // Leave a non-top viewport anchor on page 1: the citation jump scrolls to
    // the page/highlight, and Return must restore this exact scroll position.
    const anchorTop = await page.evaluate(() => {
      const scroller = document.querySelector('[data-rd-scroll-root="page"]')
      const wrapper = document.querySelector('[data-rd-page="1"]')
      if (!(scroller instanceof HTMLElement) || !(wrapper instanceof HTMLElement)) {
        throw new Error('missing reader scroller or page 1')
      }
      const base =
        scroller.scrollTop +
        wrapper.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top
      scroller.scrollTop = Math.max(
        0,
        Math.min(scroller.scrollHeight - scroller.clientHeight, base + 140),
      )
      return scroller.scrollTop
    })
    await page.waitForTimeout(250)
    const beforeCitation = await a03SearchState(page)
    assert.ok(anchorTop >= 0)
    assert.equal(beforeCitation.counter, '1/2')
    assert.equal(beforeCitation.input, 'page')
    assert.ok(
      beforeCitation.scrollTop !== null && beforeCitation.scrollTop > 0,
      `search viewport has a nonzero anchor (${beforeCitation.scrollTop})`,
    )

    await a03ClickCitation(page)
    state = await poll(
      page,
      () => {
        const current = window.__A03_STATE__?.()
        return current &&
          current.returnVisible &&
          current.status.startsWith('引文临时定位 · 第 1 页 · 用户搜索已保留') &&
          current.orange1 > 0
          ? current
          : null
      },
      undefined,
      { message: 'A03 citation jump highlights its quote on page 1', timeout: 10000 },
    )
    assert.equal(state.returnLabel, '返回搜索')
    assert.equal(state.input, 'page', 'citation jump keeps the search query')
    assert.equal(state.counter, '1/2', 'citation jump keeps search index/results')
    assert.ok(
      state.chatText.includes('已跳到第 1 页并高亮引文'),
      'verified citation jump reports its located status',
    )

    await page.locator('[data-rd-return-from-citation="1"]').click()
    state = await poll(
      page,
      (expected) => {
        const current = window.__A03_STATE__?.()
        return current &&
          !current.returnVisible &&
          current.status === expected.status &&
          Math.abs((current.scrollTop ?? -1) - expected.scrollTop) <= 2 &&
          current.orange1 > 0
          ? current
          : null
      },
      {
        status: beforeCitation.status,
        scrollTop: beforeCitation.scrollTop,
      },
      {
        message: 'A03 return restores search status, viewport and search highlight',
        timeout: 10000,
      },
    )
    assert.equal(state.input, 'page', 'return restores original search text')
    assert.equal(state.counter, '1/2', 'return restores original search ordinal')
    assert.ok(
      Math.abs(state.scrollTop - beforeCitation.scrollTop) <= 2,
      `return restores viewport scrollTop ${beforeCitation.scrollTop} (got ${state.scrollTop})`,
    )

    // Citation is active; next search match is a new explicit user search
    // action, so the temporary citation mark/return anchor must disappear.
    await a03ClickCitation(page)
    await poll(
      page,
      () => {
        const current = window.__A03_STATE__?.()
        return current && current.returnVisible && current.status.startsWith('引文临时定位')
          ? current
          : null
      },
      undefined,
      { message: 'A03 second citation active before next-match click', timeout: 10000 },
    )
    await page.getByRole('button', { name: '▶', exact: true }).click()
    state = await poll(
      page,
      () => {
        const current = window.__A03_STATE__?.()
        return current &&
          !current.returnVisible &&
          current.counter === '2/2' &&
          current.status.startsWith('第 2/2 处 · 第 2 页：page') &&
          current.orange2 > 0 &&
          current.orange1 === 0
          ? current
          : null
      },
      undefined,
      {
        message: 'A03 next match clears the citation mark and paints page 2 search',
        timeout: 20000,
      },
    )
    assert.equal(state.input, 'page')
    assert.equal(state.returnVisible, false, 'temporary citation mode ended on next match')
    assert.equal(state.orange1, 0, 'no temporary citation highlight remains on page 1')
    assert.ok(state.orange2 > 0, 'orange search highlight is present on the next-match page')
    assert.ok(
      state.chatText.includes('已定位引文 1 条'),
      'evidence citations remain available while search navigation wins',
    )

    // Re-running the search from citation mode also clears citation mode.
    await a03ClickCitation(page)
    await poll(
      page,
      () => {
        const current = window.__A03_STATE__?.()
        return current && current.returnVisible && current.status.startsWith('引文临时定位')
          ? current
          : null
      },
      undefined,
      { message: 'A03 citation active before re-search', timeout: 10000 },
    )
    await page.getByRole('button', { name: '搜索', exact: true }).click()
    state = await poll(
      page,
      () => {
        const current = window.__A03_STATE__?.()
        return current &&
          !current.returnVisible &&
          current.counter === '1/2' &&
          current.status.startsWith('第 1/2 处 · 第 1 页：page') &&
          current.orange1 > 0 &&
          current.orange2 === 0
          ? current
          : null
      },
      undefined,
      { message: 'A03 re-search clears citation mode and repaints search match 1', timeout: 15000 },
    )
    assert.equal(state.input, 'page')
    assert.equal(state.returnVisible, false)
    assert.ok(state.orange1 > 0, 're-search paints its selected match on page 1')
    assert.equal(state.orange2, 0, 'old page 2 highlight is cleared by re-search')
    console.log(
      `[A03] primary replay ok: beforeCitationOrange=${orangeBeforeCitation}, restoredScrollTop=${beforeCitation.scrollTop}, reSearchOrange=${state.orange1}`,
    )
  })
})

test('A03: a late old search result never overwrites a citation that won in the meantime', async () => {
  await withPage('a03-slow-search-citation', async (page) => {
    await openR01Reader(page, '?a03=1')
    await a03OpenCitationAnswer(page)
    await a03SearchState(page)
    const contentKey = await page.evaluate(
      () => window.__RD_TEST__?.snapshot().documents['fixture-paper']?.contentKey,
    )
    assert.ok(contentKey, 'fixture-paper document key is available to queued hits')
    await page.evaluate((key) => {
      const hit = (pageNumber, snippet) => ({
        page: pageNumber,
        count: 1,
        snippet,
        occurrences: [{ ordinal: 0, snippet }],
        documentKey: key,
      })
      window.__RD_TEST__.queue('paper.search', 'fixture-paper', [
        {
          delay: 1400,
          value: [hit(1, 'page (fixture page 1)'), hit(2, 'page (fixture page 2)')],
        },
        { delay: 20, value: [hit(1, 'A display equation stays as an image')] },
      ])
    }, contentKey)
    const searchInput = page.locator('input[placeholder="全文搜索…"]')
    await searchInput.fill('page')
    await searchInput.press('Enter')
    await poll(
      page,
      () => {
        const current = window.__A03_STATE__?.()
        return current?.status === '搜索中…' ? current : null
      },
      undefined,
      { message: 'A03 slow old search is in flight', timeout: 3000 },
    )
    await a03ClickCitation(page)
    let state = await poll(
      page,
      () => {
        const current = window.__A03_STATE__?.()
        return current &&
          current.returnVisible &&
          current.status.startsWith('引文临时定位 · 第 1 页 · 用户搜索已保留') &&
          current.orange1 > 0
          ? current
          : null
      },
      undefined,
      { message: 'A03 citation settles while old search is still pending', timeout: 5000 },
    )
    assert.equal(state.input, 'page')
    assert.equal(state.counter, '')
    const snapshot = await poll(
      page,
      () => {
        const snap = window.__RD_TEST__?.snapshot()
        const slow = snap?.logs.find(
          (log) => log.method === 'paper.search' && log.payload.query === 'page',
        )
        return slow && slow.finishedAt !== undefined ? snap : null
      },
      undefined,
      { message: 'A03 delayed old search RPC eventually resolves', timeout: 6000 },
    )
    await page.waitForTimeout(150)
    state = await a03SearchState(page)
    assert.equal(
      state.status.startsWith('引文临时定位 · 第 1 页 · 用户搜索已保留'),
      true,
      `late search cannot change citation status (got ${state.status})`,
    )
    assert.equal(state.returnVisible, true, 'citation return control remains active')
    assert.equal(state.counter, '', 'late old search never populates results/counter')
    assert.equal(state.input, 'page', 'the user query draft is preserved')
    assert.ok(state.orange1 > 0, 'the citation highlight is not overwritten')
    const searchLogs = snapshot.logs.filter((log) => log.method === 'paper.search')
    const lateSearch = searchLogs.find((log) => log.payload.query === 'page')
    const citationSearch = searchLogs.find(
      (log) => log.payload.query === 'A display equation stays as an image',
    )
    assert.ok(lateSearch?.finishedAt !== undefined && citationSearch?.finishedAt !== undefined)
    assert.ok(
      lateSearch.finishedAt > citationSearch.finishedAt,
      'the stale search response arrived after the citation settled',
    )
    console.log(
      `[A03] late old search ignored: staleFinished=${lateSearch.finishedAt} citationFinished=${citationSearch.finishedAt}`,
    )
  })
})

test('A03: slow search A resolving after fast search B cannot overwrite B results or paint', async () => {
  await withPage('a03-slow-a-fast-b', async (page) => {
    await openR01Reader(page, '?a03=1')
    await a03SearchState(page)
    const contentKey = await page.evaluate(
      () => window.__RD_TEST__?.snapshot().documents['fixture-paper']?.contentKey,
    )
    assert.ok(contentKey, 'fixture-paper document key is available')
    await page.evaluate((key) => {
      const hit = (pageNumber, snippet) => ({
        page: pageNumber,
        count: 1,
        snippet,
        occurrences: [{ ordinal: 0, snippet }],
        documentKey: key,
      })
      window.__RD_TEST__.queue('paper.search', 'fixture-paper', [
        {
          delay: 1000,
          value: [hit(1, 'page (fixture page 1)'), hit(2, 'page (fixture page 2)')],
        },
        { delay: 20, value: [hit(2, 'pagination (fixture page 2)')] },
      ])
    }, contentKey)
    const searchInput = page.locator('input[placeholder="全文搜索…"]')
    await searchInput.fill('page')
    await searchInput.press('Enter')
    await searchInput.fill('pagination')
    await searchInput.press('Enter')
    let state = await poll(
      page,
      () => {
        const current = window.__A03_STATE__?.()
        return current &&
          current.input === 'pagination' &&
          current.counter === '1/1' &&
          current.status.startsWith('第 1/1 处 · 第 2 页：pagination') &&
          current.orange2 > 0 &&
          current.orange1 === 0
          ? current
          : null
      },
      undefined,
      { message: 'A03 fast search B settles on page 2', timeout: 20000 },
    )
    const snapshot = await poll(
      page,
      () => {
        const snap = window.__RD_TEST__?.snapshot()
        const slow = snap?.logs.find(
          (log) => log.method === 'paper.search' && log.payload.query === 'page',
        )
        return slow && slow.finishedAt !== undefined ? snap : null
      },
      undefined,
      { message: 'A03 slow search A eventually resolves', timeout: 6000 },
    )
    await page.waitForTimeout(150)
    state = await a03SearchState(page)
    assert.equal(state.input, 'pagination')
    assert.equal(state.counter, '1/1', 'older slow search A does not replace B results')
    assert.equal(
      state.status.startsWith('第 1/1 处 · 第 2 页：pagination'),
      true,
      `newest search status survives (got ${state.status})`,
    )
    assert.equal(state.orange1, 0, 'stale search A never paints its page 1 match')
    assert.ok(state.orange2 > 0, 'search B highlight remains on page 2')
    const searchLogs = snapshot.logs.filter((log) => log.method === 'paper.search')
    const slowA = searchLogs.find((log) => log.payload.query === 'page')
    const fastB = searchLogs.find((log) => log.payload.query === 'pagination')
    assert.ok(slowA?.finishedAt !== undefined && fastB?.finishedAt !== undefined)
    assert.ok(slowA.finishedAt > fastB.finishedAt, 'A resolved after B was already painted')
    console.log(
      `[A03] slow A discarded after fast B: AFinished=${slowA.finishedAt} BFinished=${fastB.finishedAt}`,
    )
  })
})

test('A03: a late in-flight citation jump cannot mark or paint over a newer search step', async () => {
  await withPage('a03-late-citation-next', async (page) => {
    await openR01Reader(page, '?a03=1')
    await a03OpenCitationAnswer(page)
    await a03SearchState(page)
    const searchInput = page.locator('input[placeholder="全文搜索…"]')
    await searchInput.fill('page')
    await searchInput.press('Enter')
    await poll(
      page,
      () => {
        const current = window.__A03_STATE__?.()
        return current &&
          current.counter === '1/2' &&
          current.status.startsWith('第 1/2 处 · 第 1 页：page') &&
          current.orange1 > 0
          ? current
          : null
      },
      undefined,
      { message: 'A03 baseline search result ready before citation race', timeout: 15000 },
    )
    const contentKey = await page.evaluate(
      () => window.__RD_TEST__?.snapshot().documents['fixture-paper']?.contentKey,
    )
    assert.ok(contentKey, 'fixture-paper document key is available')
    await page.evaluate((key) => {
      const snippet = 'A display equation stays as an image'
      window.__RD_TEST__.queue('paper.search', 'fixture-paper', [
        {
          delay: 1100,
          value: [
            {
              page: 1,
              count: 1,
              snippet,
              occurrences: [{ ordinal: 0, snippet }],
              documentKey: key,
            },
          ],
        },
      ])
    }, contentKey)
    await a03ClickCitation(page)
    await page.getByRole('button', { name: '▶', exact: true }).click()
    let state = await poll(
      page,
      () => {
        const current = window.__A03_STATE__?.()
        return current &&
          !current.returnVisible &&
          current.counter === '2/2' &&
          current.status.startsWith('第 2/2 处 · 第 2 页：page') &&
          current.orange2 > 0 &&
          current.orange1 === 0
          ? current
          : null
      },
      undefined,
      { message: 'A03 next search match wins while citation RPC is pending', timeout: 20000 },
    )
    await poll(
      page,
      () => {
        const snap = window.__RD_TEST__?.snapshot()
        const late = snap?.logs.find(
          (log) =>
            log.method === 'paper.search' &&
            log.payload.query === 'A display equation stays as an image',
        )
        return late && late.finishedAt !== undefined ? snap : null
      },
      undefined,
      { message: 'A03 delayed citation search RPC eventually resolves', timeout: 6000 },
    )
    await page.waitForTimeout(150)
    state = await a03SearchState(page)
    assert.equal(
      state.status.startsWith('第 2/2 处 · 第 2 页：page'),
      true,
      `late citation jump cannot overwrite newer search status (got ${state.status})`,
    )
    assert.equal(state.returnVisible, false, 'late citation never enters citation mode')
    assert.equal(state.counter, '2/2')
    assert.equal(state.input, 'page')
    assert.ok(state.orange2 > 0, 'newer search highlight stays on page 2')
    assert.equal(state.orange1, 0, 'late citation never paints its orange mark on page 1')
    assert.equal(
      state.chatText.includes('已跳到第 1 页并高亮引文'),
      false,
      'late citation cannot overwrite chat status either',
    )
    console.log('[A03] late citation jump discarded in favour of next search match')
  })
})

async function t09PickSelectionPhrases(page) {
  return await page.evaluate(() => {
    const layer = document.querySelector('[data-rd-page] .textLayer')
    if (layer === null) return null
    const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
    const phrases = []
    for (;;) {
      const node = walker.nextNode()
      if (node === null) break
      const value = (node.textContent ?? '').replace(/\s+/g, ' ').trim()
      if (value.length >= 24 && !phrases.includes(value.slice(0, 24))) {
        phrases.push(value.slice(0, 24))
      }
      if (phrases.length >= 2) break
    }
    return phrases.length >= 2 ? { a: phrases[0], b: phrases[1] } : null
  })
}

async function t09SelectPhrase(page, phrase) {
  return await page.evaluate((wanted) => {
    const layer = document.querySelector('[data-rd-page] .textLayer')
    if (layer === null) return null
    const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
    for (;;) {
      const node = walker.nextNode()
      if (node === null) break
      const text = node.textContent ?? ''
      const offset = text.indexOf(wanted)
      if (offset < 0) continue
      const range = document.createRange()
      range.setStart(node, offset)
      range.setEnd(node, offset + wanted.length)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
      return selection?.toString().trim() ?? ''
    }
    return null
  }, phrase)
}

async function t09OpenTranslatableWorkbench(page, slug) {
  await page.goto(`${origin}/workbench.html`, { waitUntil: 'domcontentloaded' })
  const openButton = page.locator('button[title="打开阅读器继续阅读"]').first()
  await openButton.waitFor({ state: 'visible', timeout: 15000 })
  await openButton.click()
  const ready = await poll(
    page,
    () => {
      const api = window.__RD_TEST__
      const layer = document.querySelector('[data-rd-page] .textLayer')
      if (!api || !layer) return null
      const snapshot = api.snapshot()
      const text = layer.textContent ?? ''
      if (!snapshot.ready || snapshot.pdfStats.pageRenders < 1 || text.trim().length < 120)
        return null
      return text
    },
    undefined,
    { message: `${slug}: paper PDF text layer is ready`, timeout: 15000 },
  )
  return ready
}

test('T09: slow selection A is superseded by fast B and its late success never overwrites B', async () => {
  await withPage('t09-selection-ab-late-success', async (page) => {
    await t09OpenTranslatableWorkbench(page, 't09-late-success')
    // 从真实文本层的两个独立文本节点取整段短语，避免跨节点空白差异干扰比较。
    const picked = await t09PickSelectionPhrases(page)
    assert.ok(picked !== null, 'two distinct translatable text runs exist in the PDF layer')
    const { a: aText, b: bText } = picked
    assert.ok(aText.length >= 12 && bText.length >= 12 && aText !== bText)

    // 第 1 个 translate.selection 是慢 A；第 2 个是快 B。
    await page.evaluate(() => {
      window.__RD_TEST__.queue('translate.selection', null, [
        {
          delay: 1000,
          value: {
            translation: '选段A的旧译文',
            termsUsed: [],
            glossaryViolations: [],
            cached: false,
          },
        },
        {
          delay: 30,
          value: {
            translation: '选段B的新译文',
            termsUsed: [],
            glossaryViolations: [],
            cached: false,
          },
        },
      ])
    })

    assert.equal(await t09SelectPhrase(page, aText), aText)
    await page.locator('[data-rd-selection-action="translate"]').click()
    const aStarted = await poll(
      page,
      (wanted) => {
        const log = window.__RD_TEST__
          ?.snapshot()
          .logs.find(
            (entry) => entry.method === 'translate.selection' && entry.payload.text === wanted,
          )
        return log ?? null
      },
      aText,
      { message: 'selection A request started', timeout: 5000 },
    )
    assert.equal(aStarted.finishedAt, undefined, 'A is still pending before B is selected')
    assert.ok((await page.locator('[data-rd-popover="1"]').innerText()).includes('翻译中'))

    // 新选择 B 先关闭 A 的弹层并 aborts A 的 AbortSignal；随后发出快请求 B。
    assert.equal(await t09SelectPhrase(page, bText), bText)
    await page.locator('[data-rd-selection-action="translate"]').click()
    const bFinished = await poll(
      page,
      (wanted) => {
        const logs = window.__RD_TEST__
          ?.snapshot()
          .logs.filter((entry) => entry.method === 'translate.selection')
        const b = logs?.find(
          (entry) => entry.payload.text === wanted && entry.finishedAt !== undefined,
        )
        const popover = document.querySelector('[data-rd-popover="1"]')?.textContent ?? ''
        if (!b || !popover.includes('选段B的新译文')) return null
        return { seq: b.seq, finishedAt: b.finishedAt }
      },
      bText,
      { message: 'fast selection B renders while A is still pending', timeout: 5000 },
    )

    // 等慢 A 真正返回；它必须带 aborted 标记，且绝不能把 B 的弹层覆盖成旧译文/失败提示。
    const logsAfterA = await poll(
      page,
      (wanted) => {
        const logs = window.__RD_TEST__
          ?.snapshot()
          .logs.filter((entry) => entry.method === 'translate.selection')
        if (!logs || logs.length !== 2) return null
        const a = logs.find((entry) => entry.payload.text === wanted.aText)
        const b = logs.find((entry) => entry.payload.text === wanted.bText)
        if (!a || !b || a.finishedAt === undefined || b.finishedAt === undefined) return null
        return { logs, a, b }
      },
      { aText, bText },
      { message: 'slow selection A finishes after fast B', timeout: 5000 },
    )
    assert.equal(bFinished.seq > aStarted.seq, true)
    assert.ok(logsAfterA.a.startedAt < logsAfterA.b.startedAt)
    assert.ok(logsAfterA.b.finishedAt < logsAfterA.a.finishedAt, 'B completes before stale A')
    assert.equal(logsAfterA.a.payload.text, aText)
    assert.equal(logsAfterA.b.payload.text, bText)
    assert.equal(logsAfterA.a.signalAbortedAtFinish, true, 'A transport signal is aborted')
    const popoverText = await page.locator('[data-rd-popover="1"]').innerText()
    assert.ok(popoverText.includes('选段B的新译文'), 'B translation stays visible after A returns')
    assert.ok(!popoverText.includes('选段A的旧译文'), 'stale A must not repaint the popover')
    assert.ok(!popoverText.includes('翻译失败'))
    assert.equal(await page.locator('[data-rd-popover-retry="1"]').count(), 0)
  })
})

test('T09: stale selection A failure after fast B success does not replace B or offer its retry', async () => {
  await withPage('t09-selection-ab-late-failure', async (page) => {
    await t09OpenTranslatableWorkbench(page, 't09-late-failure')
    const picked = await t09PickSelectionPhrases(page)
    assert.ok(picked !== null, 'two distinct translatable text runs exist in the PDF layer')
    const { a: aText, b: bText } = picked
    assert.ok(aText.length >= 12 && bText.length >= 12 && aText !== bText)
    // 慢 A 的排队值是 undefined：客户端旧代码路径会生成“翻译失败：RPC 无响应”
    // + 重试按钮；若它晚到且没有 requestSeq 守卫，就会覆盖已成功的 B。
    await page.evaluate(() => {
      window.__RD_TEST__.queue('translate.selection', null, [
        { delay: 900, value: undefined },
        {
          delay: 30,
          value: {
            translation: '选段B的新译文',
            termsUsed: [],
            glossaryViolations: [],
            cached: false,
          },
        },
      ])
    })
    assert.equal(await t09SelectPhrase(page, aText), aText)
    await page.locator('[data-rd-selection-action="translate"]').click()
    await poll(
      page,
      (wanted) => {
        const started = window.__RD_TEST__
          ?.snapshot()
          .logs.some(
            (entry) => entry.method === 'translate.selection' && entry.payload.text === wanted,
          )
        return started ? true : null
      },
      aText,
      { message: 'slow selection A started', timeout: 5000 },
    )
    assert.equal(await t09SelectPhrase(page, bText), bText)
    await page.locator('[data-rd-selection-action="translate"]').click()
    await poll(
      page,
      (wanted) => {
        const popover = document.querySelector('[data-rd-popover="1"]')?.textContent ?? ''
        const logs = window.__RD_TEST__
          ?.snapshot()
          .logs.filter((entry) => entry.method === 'translate.selection')
        const b = logs?.find(
          (entry) => entry.payload.text === wanted && entry.finishedAt !== undefined,
        )
        return b && popover.includes('选段B的新译文') ? true : null
      },
      bText,
      { message: 'fast selection B rendered', timeout: 5000 },
    )
    await poll(
      page,
      (wanted) => {
        const logs = window.__RD_TEST__
          ?.snapshot()
          .logs.filter((entry) => entry.method === 'translate.selection')
        const a = logs?.find((entry) => entry.payload.text === wanted)
        return a && a.finishedAt !== undefined ? true : null
      },
      aText,
      { message: 'stale selection A finished', timeout: 5000 },
    )
    const popover = await page.locator('[data-rd-popover="1"]').innerText()
    assert.ok(popover.includes('选段B的新译文'))
    assert.ok(!popover.includes('翻译失败'))
    assert.ok(!popover.includes('RPC 无响应'))
    assert.equal(await page.locator('[data-rd-popover-retry="1"]').count(), 0)
  })
})

/** R04 helper: create a real DOM text selection inside the painted page-1 text layer. */
async function r04SelectText(page) {
  return await page.evaluate(() => {
    const layer = document.querySelector('[data-rd-page="1"] .textLayer')
    if (layer === null) return null
    const wrapper = layer.closest('[data-rd-page]')
    const pageNumber = Number(wrapper?.getAttribute('data-rd-page') ?? '1') || 1
    const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
    for (;;) {
      const node = walker.nextNode()
      if (node === null) break
      const raw = node.textContent ?? ''
      const trimmed = raw.replace(/\s+/g, ' ').trim()
      if (trimmed.length < 24) continue
      const offset = raw.indexOf(trimmed)
      if (offset < 0) continue
      const range = document.createRange()
      range.setStart(node, offset)
      range.setEnd(node, offset + Math.min(24, trimmed.length))
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
      return {
        phrase: selection?.toString().trim() ?? '',
        pageNumber,
      }
    }
    return null
  })
}

test('R04: Shift+Enter and IME composition never submit early; draft edits leave memoized answers untouched', async () => {
  await withPage('r04-keyboard-ime', async (page) => {
    await openR01Reader(page, '?perf=1&book=100')
    await page.evaluate(() => {
      window.__RD_CHAT_RENDER_PROBE__ = { renders: [] }
    })
    await page
      .locator('[data-rd-reader-topbar="reader"]')
      .getByRole('button', { name: '问 AI', exact: true })
      .click()
    const dock = page.locator('[data-rd-chat]')
    await dock.waitFor({ state: 'visible', timeout: 10000 })
    const textarea = dock.locator('textarea')
    await textarea.waitFor({ state: 'visible', timeout: 10000 })
    const waitIdle = () =>
      poll(
        page,
        () => {
          const chat = document.querySelector('[data-rd-chat]')
          const button = [...(chat?.querySelectorAll('button') ?? [])].find(
            (candidate) => candidate.textContent?.trim() === '发送',
          )
          return button !== undefined && !button.disabled ? true : null
        },
        undefined,
        { message: 'R04 chat idle after submit', timeout: 8000 },
      )
    const chatStarts = () =>
      page.evaluate(() =>
        (window.__RD_TEST__?.snapshot().logs ?? [])
          .filter((entry) => entry.method === 'chat.start')
          .map((entry) => ({ question: String(entry.payload.question ?? '') })),
      )
    const draftProbe = () =>
      page.evaluate(() => {
        const saved = window.__R04_KEY_MARKERS__
        const chat = document.querySelector('[data-rd-chat]')
        const md = chat?.querySelector('.rd-chat-md')
        const field = chat?.querySelector('textarea')
        const wrappers = [...document.querySelectorAll('[data-rd-page]')]
        const counts = {}
        for (const entry of window.__RD_CHAT_RENDER_PROBE__.renders) {
          counts[entry.component] = (counts[entry.component] ?? 0) + 1
        }
        return {
          value: field instanceof HTMLTextAreaElement ? field.value : '',
          focused: document.activeElement === field,
          mdSame: md === saved.md,
          titleSame: saved.title instanceof Element && md?.querySelector('h3') === saved.title,
          textNodeSame:
            saved.textNode !== null &&
            saved.textNode !== undefined &&
            saved.textNode.isConnected === true &&
            md?.contains(saved.textNode) === true,
          textUnchanged: md?.textContent === saved.textBefore,
          pagesSame:
            wrappers.length === saved.pageWrappers.length &&
            wrappers.every((wrapper, index) => wrapper === saved.pageWrappers[index]),
          renders: counts,
        }
      })

    // Seed one long memoized answer so the draft-edit phase proves Markdown and
    // message memoization, not just that the textarea is controlled.
    await textarea.fill('PERF_LONG 键盘交互初稿')
    await dock.getByRole('button', { name: '发送', exact: true }).click()
    await poll(
      page,
      () => {
        const chat = document.querySelector('[data-rd-chat]')
        const field = chat?.querySelector('textarea')
        const save = chat?.querySelector('[data-rd-save-excerpt]')
        return chat !== null &&
          chat.querySelectorAll('.rd-chat-md h3').length === 64 &&
          save !== null &&
          field instanceof HTMLTextAreaElement &&
          !field.placeholder.includes('等待回答')
          ? true
          : null
      },
      undefined,
      { message: 'R04 long answer ready for keyboard replay', timeout: 20000 },
    )
    await waitIdle()
    await page.evaluate(() => {
      const chat = document.querySelector('[data-rd-chat]')
      const md = chat?.querySelector('.rd-chat-md')
      if (!(md instanceof HTMLElement)) throw new Error('missing long answer markdown node')
      const walker = document.createTreeWalker(md, NodeFilter.SHOW_TEXT)
      const textNode = walker.nextNode()
      window.__R04_KEY_MARKERS__ = {
        md,
        title: md.querySelector('h3'),
        textNode,
        textBefore: md.textContent,
        pageWrappers: [...document.querySelectorAll('[data-rd-page]')],
      }
      window.__RD_CHAT_RENDER_PROBE__.renders.length = 0
    })

    // Shift+Enter inserts a newline, never submits. A plain Enter then submits
    // the multiline draft exactly once and clears it.
    await textarea.fill('第一行')
    await textarea.press('Shift+Enter')
    assert.equal(await textarea.inputValue(), '第一行\n', 'Shift+Enter inserts a newline')
    await page.keyboard.insertText('第二行')
    assert.equal(await textarea.inputValue(), '第一行\n第二行')
    assert.deepEqual(await chatStarts(), [{ question: 'PERF_LONG 键盘交互初稿' }])
    const shiftProbe = await draftProbe()
    assert.equal(shiftProbe.value, '第一行\n第二行')
    assert.equal(shiftProbe.focused, true, 'Shift+Enter keeps focus in the textarea')
    assert.equal(shiftProbe.mdSame, true, 'long answer node survives Shift+Enter editing')
    assert.equal(shiftProbe.titleSame, true)
    assert.equal(shiftProbe.textNodeSame, true)
    assert.equal(shiftProbe.textUnchanged, true)
    assert.equal(shiftProbe.pagesSame, true, 'page wrappers are not remounted by draft keys')
    assert.equal(shiftProbe.renders.message ?? 0, 0)
    assert.equal(shiftProbe.renders.markdown ?? 0, 0)
    assert.equal(shiftProbe.renders['chat-list'] ?? 0, 0)
    assert.ok((shiftProbe.renders.composer ?? 0) > 0)

    await textarea.press('Enter')
    const multilineSent = await poll(
      page,
      () => {
        const starts = (window.__RD_TEST__?.snapshot().logs ?? []).filter(
          (entry) => entry.method === 'chat.start',
        )
        if (starts.length !== 2) return null
        return {
          question: String(starts[1].payload.question ?? ''),
          value: document.querySelector('[data-rd-chat] textarea')?.value ?? '',
        }
      },
      undefined,
      { message: 'R04 plain Enter submits the multiline draft once', timeout: 5000 },
    )
    assert.equal(multilineSent.question, '第一行\n第二行')
    assert.equal(multilineSent.value, '', 'accepted submit clears the draft')
    await waitIdle()

    // IME composition: Enter while composition owns the key must not submit.
    // Composition events are DOM-dispatched (Playwright keyboard has no IME);
    // the Enter itself is a real Playwright key press. A second check sends a
    // synthetic keydown with native isComposing:true after compositionend.
    await page.evaluate(() => {
      window.__RD_CHAT_RENDER_PROBE__.renders.length = 0
    })
    await textarea.fill('ni')
    await page.evaluate(() => {
      const field = document.querySelector('[data-rd-chat] textarea')
      if (!(field instanceof HTMLTextAreaElement)) throw new Error('missing chat textarea')
      field.focus()
      field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'ni' }))
    })
    await textarea.press('Enter')
    const duringComposition = await textarea.inputValue()
    assert.ok(
      duringComposition.startsWith('ni') && duringComposition.includes('\n'),
      `Enter during composition inserts a newline instead of submitting (value=${JSON.stringify(duringComposition)})`,
    )
    assert.equal((await chatStarts()).length, 2, 'Enter during composition must not create a job')
    const composed = await page.evaluate(() => {
      const field = document.querySelector('[data-rd-chat] textarea')
      if (!(field instanceof HTMLTextAreaElement)) throw new Error('missing chat textarea')
      field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '你' }))
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
      if (setter === undefined) throw new Error('missing textarea value setter')
      setter.call(field, '你')
      field.dispatchEvent(
        new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', data: '你' }),
      )
      const event = new KeyboardEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        bubbles: true,
        cancelable: true,
        isComposing: true,
      })
      if (!event.isComposing) {
        Object.defineProperty(event, 'isComposing', { value: true })
      }
      const notCancelled = field.dispatchEvent(event)
      return {
        value: field.value,
        isComposing: event.isComposing,
        notCancelled,
        defaultPrevented: event.defaultPrevented,
      }
    })
    assert.equal(composed.value, '你')
    assert.equal(composed.isComposing, true, 'synthetic keydown carries native isComposing:true')
    assert.equal(composed.notCancelled, true)
    assert.equal(composed.defaultPrevented, false, 'IME Enter is not treated as a submit shortcut')
    assert.equal((await chatStarts()).length, 2, 'native isComposing Enter must not create a job')
    const imeProbe = await draftProbe()
    assert.equal(imeProbe.value, '你')
    assert.equal(imeProbe.focused, true, 'composition draft keeps textarea focus')
    assert.equal(imeProbe.mdSame, true, 'long answer node survives IME draft edits')
    assert.equal(imeProbe.titleSame, true)
    assert.equal(imeProbe.textNodeSame, true)
    assert.equal(imeProbe.textUnchanged, true)
    assert.equal(imeProbe.pagesSame, true)
    assert.equal(imeProbe.renders.message ?? 0, 0)
    assert.equal(imeProbe.renders.markdown ?? 0, 0)
    assert.equal(imeProbe.renders['chat-list'] ?? 0, 0)
    assert.ok((imeProbe.renders.composer ?? 0) > 0)

    // Once composition has ended, a normal Enter commits the single draft.
    await textarea.press('Enter')
    const finalSubmit = await poll(
      page,
      () => {
        const starts = (window.__RD_TEST__?.snapshot().logs ?? []).filter(
          (entry) => entry.method === 'chat.start',
        )
        if (starts.length !== 3) return null
        return {
          question: String(starts[2].payload.question ?? ''),
          value: document.querySelector('[data-rd-chat] textarea')?.value ?? '',
        }
      },
      undefined,
      { message: 'R04 Enter after composition submits once', timeout: 5000 },
    )
    assert.equal(finalSubmit.question, '你')
    assert.equal(finalSubmit.value, '')
    await waitIdle()
    assert.deepEqual(
      (await chatStarts()).map((entry) => entry.question),
      ['PERF_LONG 键盘交互初稿', '第一行\n第二行', '你'],
    )
    console.log(
      `[R04-interactions] shiftEnter=${JSON.stringify(shiftProbe.renders)} ime=${JSON.stringify(imeProbe.renders)} starts=3`,
    )
  })
})

test('R04: closing and reopening the dock keeps a non-pending draft and the quote chip still focuses its input', async () => {
  await withPage('r04-quote-chip-focus', async (page) => {
    await openR01Reader(page)
    await poll(
      page,
      () => {
        const layer = document.querySelector('[data-rd-page="1"] .textLayer')
        return layer !== null && (layer.textContent ?? '').trim().length >= 24 ? true : null
      },
      undefined,
      { message: 'R04 page-1 text layer ready for selection', timeout: 15000 },
    )
    const selection = await r04SelectText(page)
    assert.ok(selection !== null && selection.phrase.length >= 12, 'selected real page text')
    const askAi = page.locator('[data-rd-selection-action="ask-ai"]')
    await askAi.waitFor({ state: 'visible', timeout: 5000 })
    await askAi.click()
    const dock = page.locator('[data-rd-chat]')
    await dock.waitFor({ state: 'visible', timeout: 10000 })
    const chipText = `引用 p.${selection.pageNumber}：${selection.phrase}`
    const opened = await poll(
      page,
      (expected) => {
        const chat = document.querySelector('[data-rd-chat]')
        const field = chat?.querySelector('textarea')
        if (!(field instanceof HTMLTextAreaElement)) return null
        const focused = document.activeElement === field
        const caretAtEnd =
          field.selectionStart === field.value.length && field.selectionEnd === field.value.length
        return focused && caretAtEnd && (chat?.innerText ?? '').includes(expected.chip)
          ? { focused, caretAtEnd, value: field.value }
          : null
      },
      { chip: chipText },
      {
        message: 'R04 ask-AI selection opens dock with quote chip and focused caret',
        timeout: 8000,
      },
    )
    assert.equal(opened.focused, true)
    assert.equal(opened.caretAtEnd, true)
    assert.equal(opened.value, '')
    assert.equal(
      (await page.evaluate(() => window.__RD_TEST__?.snapshot().logs ?? [])).filter(
        (entry) => entry.method === 'chat.start',
      ).length,
      0,
      'attaching a quote does not send a question',
    )

    const draft = '引文草稿保持_42'
    const textarea = dock.locator('textarea')
    await textarea.fill(draft)
    assert.equal(await textarea.inputValue(), draft)
    assert.equal(
      (await page.evaluate(() => window.__RD_TEST__?.snapshot().logs ?? [])).filter(
        (entry) => entry.method === 'chat.start',
      ).length,
      0,
      'an unsent draft does not call chat.start',
    )

    await dock.getByRole('button', { name: '关闭 AI', exact: true }).click()
    await dock.waitFor({ state: 'detached', timeout: 5000 })
    await page
      .locator('[data-rd-reader-topbar="reader"]')
      .getByRole('button', { name: '问 AI', exact: true })
      .click()
    await dock.waitFor({ state: 'visible', timeout: 10000 })
    const reopened = await poll(
      page,
      (expected) => {
        const chat = document.querySelector('[data-rd-chat]')
        const field = chat?.querySelector('textarea')
        if (!(field instanceof HTMLTextAreaElement)) return null
        const send = [...(chat?.querySelectorAll('button') ?? [])].find(
          (button) => button.textContent?.trim() === '发送',
        )
        const focused = document.activeElement === field
        const caretAtEnd =
          field.selectionStart === field.value.length && field.selectionEnd === field.value.length
        return field.value === expected.draft &&
          focused &&
          caretAtEnd &&
          send !== undefined &&
          !send.disabled &&
          (chat?.innerText ?? '').includes(expected.chip)
          ? { value: field.value, focused, caretAtEnd, sendEnabled: !send.disabled }
          : null
      },
      { draft, chip: chipText },
      {
        message: 'R04 reopened dock restores non-pending draft, quote chip and focus',
        timeout: 8000,
      },
    )
    assert.equal(reopened.value, draft)
    assert.equal(reopened.focused, true)
    assert.equal(reopened.caretAtEnd, true)
    assert.equal(reopened.sendEnabled, true)
    assert.equal(
      (await page.evaluate(() => window.__RD_TEST__?.snapshot().logs ?? [])).filter(
        (entry) => entry.method === 'chat.start',
      ).length,
      0,
      'close/reopen never sends the preserved draft',
    )
    console.log(
      `[R04-interactions] quoteChip page=${selection.pageNumber} phraseLen=${selection.phrase.length} reopenedDraft=${reopened.value}`,
    )
  })
})

async function l05bInstallSnapshot(page) {
  await page.evaluate(() => {
    if (typeof window.__L05B_SNAPSHOT__ === 'function') return
    window.__L05B_SNAPSHOT__ = () => {
      const root = document.querySelector('.lib-root')
      if (!(root instanceof HTMLElement)) return null
      const wb = document.getElementById('wb-root')
      const scroll = document.querySelector('[data-rd-scroll-root="page"]')
      const grid =
        [...root.children].find(
          (child) => child instanceof HTMLElement && getComputedStyle(child).display === 'grid',
        ) ?? null
      const tracks = grid
        ? getComputedStyle(grid).gridTemplateColumns.split(/\s+/).filter(Boolean).length
        : 0
      const wbSnapshot = window.__RD_TEST__?.snapshot()
      const libSnapshot = window.__RD_LIB_TEST__?.snapshot()
      const buttons = [...root.querySelectorAll('button')]
      const sidebar = document.getElementById('host-sidebar')
      const sidebarRect = sidebar instanceof HTMLElement ? sidebar.getBoundingClientRect() : null
      return {
        view: document.querySelector('[data-rd-view]')?.getAttribute('data-rd-view') ?? null,
        mode: root.getAttribute('data-layout-mode'),
        compact: root.getAttribute('data-layout-compact'),
        rootWidth: Math.round(root.getBoundingClientRect().width * 100) / 100,
        wbWidth: wb ? Math.round(wb.getBoundingClientRect().width * 100) / 100 : null,
        hostPanelWidth:
          document.getElementById('host-panel')?.getBoundingClientRect().width ?? null,
        hostSidebarVisible:
          sidebarRect === null
            ? null
            : sidebarRect.width > 0 &&
              sidebarRect.height > 0 &&
              getComputedStyle(sidebar).display !== 'none',
        docClientWidth: document.documentElement.clientWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        rootClientWidth: root.clientWidth,
        rootScrollWidth: root.scrollWidth,
        scrollClientWidth: scroll instanceof HTMLElement ? scroll.clientWidth : null,
        scrollScrollWidth: scroll instanceof HTMLElement ? scroll.scrollWidth : null,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        trackCount: tracks,
        inlineSidebar: root.querySelector('aside[aria-label="筛选与工作清单"]') !== null,
        filterButton: buttons.some(
          (button) => button.getAttribute('aria-controls') === 'lib-filter-drawer',
        ),
        drawerOpen: document.getElementById('lib-filter-drawer') !== null,
        detailPane: document.getElementById('lib-detail-pane') !== null,
        backToList: buttons.some((button) => (button.textContent ?? '').trim() === '← 返回列表'),
        rows: root.querySelectorAll('[id^="lib-row-"]').length,
        h1Count: document.querySelectorAll('h1').length,
        queryCalls: wbSnapshot
          ? wbSnapshot.logs.filter((log) => log.method === 'library.query').length
          : libSnapshot
            ? libSnapshot.queryCalls.length
            : null,
        errors: wbSnapshot ? [...wbSnapshot.errors] : libSnapshot ? [...libSnapshot.errors] : null,
      }
    }
  })
}

async function l05bSnapshot(page) {
  await l05bInstallSnapshot(page)
  return page.evaluate(() => window.__L05B_SNAPSHOT__())
}

function l05bExpectedMode(rootWidth) {
  const width = Math.floor(rootWidth)
  return width >= 1000 ? 'three' : width >= 760 ? 'two' : 'one'
}

function assertL05bLayout(snapshot, expected = {}) {
  assert.ok(snapshot !== null, 'layout snapshot exists')
  const expectedMode = l05bExpectedMode(snapshot.rootWidth)
  assert.equal(
    snapshot.mode,
    expectedMode,
    `data-layout-mode follows measured .lib-root width ${snapshot.rootWidth}`,
  )
  if (expected.mode !== undefined) {
    assert.equal(
      snapshot.mode,
      expected.mode,
      `expected ${expected.mode} at ${snapshot.rootWidth}px`,
    )
  }
  assert.equal(snapshot.compact, snapshot.mode === 'one' ? 'true' : 'false')
  assert.equal(snapshot.inlineSidebar, snapshot.mode === 'three', 'inline worklist only in three')
  assert.equal(snapshot.filterButton, snapshot.mode !== 'three', 'filter trigger in two/one')
  assert.equal(snapshot.trackCount, snapshot.mode === 'three' ? 3 : snapshot.mode === 'two' ? 2 : 1)
  assert.ok(
    snapshot.docScrollWidth <= snapshot.docClientWidth + 1,
    `document has no horizontal overflow (${snapshot.docScrollWidth} <= ${snapshot.docClientWidth + 1})`,
  )
  assert.ok(
    snapshot.rootScrollWidth <= snapshot.rootClientWidth + 1,
    `.lib-root has no horizontal overflow (${snapshot.rootScrollWidth} <= ${snapshot.rootClientWidth + 1})`,
  )
  if (expected.rootWidth !== undefined) {
    assert.ok(
      Math.abs(snapshot.rootWidth - expected.rootWidth) <= 1.5,
      `lib-root width ${snapshot.rootWidth} is near expected ${expected.rootWidth}`,
    )
  }
  if (expected.rows !== undefined) assert.equal(snapshot.rows, expected.rows)
}

test('workbench: L05b library hides duplicate page title/subtitle and reader keeps its reading title', async () => {
  await withPage('l05b-workbench-title', async (page) => {
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.goto(`${origin}/workbench.html`, { waitUntil: 'domcontentloaded' })
    await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        return snapshot?.ready === true &&
          document.querySelector('.lib-root') !== null &&
          document.getElementById('lib-row-fixture-paper') !== null
          ? true
          : null
      },
      undefined,
      { message: 'L05b Workbench library loaded', timeout: 15000 },
    )
    await page.waitForTimeout(120)
    const library = await l05bSnapshot(page)
    assert.equal(library.view, 'library')
    assert.equal(library.h1Count, 0, 'library view renders no h1 page title')
    const libraryText = await page.locator('body').innerText()
    for (const removed of ['科研工作台', '把一篇论文真正读懂', '而不是囤五十篇']) {
      assert.ok(!libraryText.includes(removed), `library no longer renders "${removed}"`)
    }
    assert.ok(libraryText.includes(TITLE), 'library still shows the paper fixture')
    assert.ok(
      libraryText.includes('工作清单'),
      'library worklist label remains in three-column view',
    )
    const info = await page.evaluate(() => {
      const buttons = [
        ...document.querySelectorAll('.lib-root header button[aria-controls="lib-vault-info"]'),
      ]
      const button = buttons[0]
      return {
        count: buttons.length,
        text: button ? (button.textContent ?? '').trim() : '',
        rect: button instanceof HTMLElement ? button.getBoundingClientRect().width : 0,
      }
    })
    assert.equal(info.count, 1, 'LibraryWorkspace own library name button appears once')
    assert.ok(
      info.text.length > 0 && info.rect > 0,
      'library name remains visible in its own topbar',
    )
    assert.equal(await page.locator('input[placeholder^="搜标题"]').count(), 1)
    assert.ok((await page.getByRole('button', { name: /刷新/ }).count()) >= 1)
    assert.ok((await page.getByRole('button', { name: /导入/ }).count()) >= 1)
    assert.ok((await page.getByRole('button', { name: /继续阅读/ }).count()) >= 1)
    assert.equal(library.queryCalls, 1, 'initial library loads once')

    await page.locator('button[title="打开阅读器继续阅读"]').first().click()
    await poll(
      page,
      () =>
        document.querySelector('[data-rd-view="reader"]') !== null &&
        document.querySelector('[data-rd-page="1"] canvas[data-painted="1"]') !== null
          ? true
          : null,
      undefined,
      { message: 'L05b reader opened and painted', timeout: 30000 },
    )
    const reader = await page.evaluate(() => {
      const headings = [...document.querySelectorAll('h2')].map((heading) => {
        const rect = heading.getBoundingClientRect()
        const style = getComputedStyle(heading)
        return {
          text: (heading.textContent ?? '').trim(),
          width: rect.width,
          height: rect.height,
          display: style.display,
          visible:
            style.display !== 'none' &&
            style.visibility !== 'hidden' &&
            rect.width > 0 &&
            rect.height > 0,
        }
      })
      const back = document.querySelector('[data-rd-reader-back]')
      const backRect = back instanceof HTMLElement ? back.getBoundingClientRect() : null
      return {
        view: document.querySelector('[data-rd-view]')?.getAttribute('data-rd-view') ?? null,
        h1Count: document.querySelectorAll('h1').length,
        headings,
        backText: (back?.textContent ?? '').trim(),
        backVisible:
          backRect !== null &&
          backRect.width > 0 &&
          backRect.height > 0 &&
          getComputedStyle(back).display !== 'none',
      }
    })
    assert.equal(reader.view, 'reader')
    assert.equal(reader.h1Count, 0, 'reader also has no global h1')
    const readingTitle = reader.headings.find((heading) => heading.text.startsWith('阅读：'))
    assert.ok(readingTitle, 'reader owns its own reading title h2')
    assert.ok(
      readingTitle.text.includes(TITLE),
      `reader title shows paper title (${readingTitle.text})`,
    )
    assert.ok(
      readingTitle.visible,
      `reader title visible at 1440 wide (${JSON.stringify(readingTitle)})`,
    )
    assert.equal(reader.backVisible, true)
    assert.ok(reader.backText.includes('论文库'), `back label remains (${reader.backText})`)

    await page.locator('[data-rd-reader-back]').click()
    await poll(
      page,
      () =>
        document.querySelector('[data-rd-view="library"]') !== null &&
        document.getElementById('lib-row-fixture-paper') !== null &&
        document.querySelector('[data-rd-view="reader"]') === null
          ? true
          : null,
      undefined,
      { message: 'L05b returned to library after reading', timeout: 10000 },
    )
    const returned = await l05bSnapshot(page)
    assert.equal(returned.view, 'library')
    assert.equal(returned.h1Count, 0)
    assert.ok(returned.rows > 0, 'returning from reader shows the library rows again')
    const returnedText = await page.locator('body').innerText()
    assert.ok(!returnedText.includes('科研工作台'))
    assert.ok(!returnedText.includes('把一篇论文真正读懂'))
    console.log(
      `[L05b-workbench-title] libraryH1=${library.h1Count} readerH1=${reader.h1Count} reading="${readingTitle.text}" back="${reader.backText}"`,
    )
  })
})

test('workbench: L05b container width follows outer width without window resize across three/two/one modes', async () => {
  await withPage('l05b-workbench-container-width', async (page) => {
    await page.setViewportSize({ width: 1366, height: 1000 })
    await page.goto(`${origin}/workbench.html`, { waitUntil: 'domcontentloaded' })
    await poll(
      page,
      () => {
        const root = document.querySelector('.lib-root')
        const snapshot = window.__RD_TEST__?.snapshot()
        return snapshot?.ready === true &&
          root instanceof HTMLElement &&
          root.dataset.layoutMode !== undefined
          ? true
          : null
      },
      undefined,
      { message: 'L05b Workbench layout ready', timeout: 15000 },
    )
    await l05bInstallSnapshot(page)
    const initial = await poll(
      page,
      () => {
        const snapshot = window.__L05B_SNAPSHOT__?.()
        return snapshot && snapshot.rows > 0 && snapshot.rootWidth > 0 ? snapshot : null
      },
      undefined,
      { message: 'L05b Workbench library rows ready', timeout: 10000 },
    )
    console.log(
      `[L05b-workbench-width] initial ${JSON.stringify({ rootWidth: initial.rootWidth, wbWidth: initial.wbWidth, mode: initial.mode, innerWidth: initial.innerWidth, scrollClient: initial.scrollClientWidth })}`,
    )
    await page.evaluate(() => {
      window.__L05B_RESIZE_EVENTS__ = 0
      window.addEventListener('resize', () => {
        window.__L05B_RESIZE_EVENTS__ += 1
      })
    })
    const initialQueries = initial.queryCalls
    assert.equal(initial.innerWidth, 1366)
    assert.equal(initial.innerHeight, 1000)
    assertL05bLayout(initial, { mode: 'three', rows: 1 })
    assert.equal(initial.queryCalls, 1)

    const setOuterWidth = async (width, mode, expectedRootWidth) => {
      await page.evaluate((nextWidth) => {
        const root = document.getElementById('wb-root')
        if (root !== null) root.style.width = nextWidth === null ? '' : `${nextWidth}px`
      }, width)
      const snapshot = await poll(
        page,
        (expected) => {
          const current = window.__L05B_SNAPSHOT__?.()
          if (!current || current.mode !== expected.mode) return null
          if (current.rows === 0) return null
          if (expected.width !== null && Math.abs(current.rootWidth - expected.width) > 1.75)
            return null
          if (current.queryCalls !== expected.queries) return null
          if (current.errors?.length > 0) return null
          return current
        },
        { mode, width: expectedRootWidth, queries: initialQueries },
        { message: `L05b Workbench expected ${mode} at outer ${width ?? '100%'}`, timeout: 5000 },
      )
      assertL05bLayout(snapshot, {
        mode,
        ...(expectedRootWidth === null ? {} : { rootWidth: expectedRootWidth }),
      })
      assert.equal(snapshot.innerWidth, 1366, 'window resize never fired for outer width change')
      assert.equal(snapshot.innerHeight, 1000)
      assert.equal(snapshot.queryCalls, initialQueries, 'layout resize does not re-query')
      return snapshot
    }

    const threeBoundary = await setOuterWidth(1056, 'three', 1000)
    const twoBoundary = await setOuterWidth(1055, 'two', 999)
    await page.locator('.lib-root button[aria-controls="lib-filter-drawer"]').first().click()
    await poll(
      page,
      () => (document.getElementById('lib-filter-drawer') !== null ? true : null),
      undefined,
      {
        message: 'L05b Workbench two-column filter drawer opens',
        timeout: 3000,
      },
    )
    await page.mouse.click(1350, 500)
    await poll(
      page,
      () => (document.getElementById('lib-filter-drawer') === null ? true : null),
      undefined,
      {
        message: 'L05b Workbench filter drawer closes by backdrop',
        timeout: 3000,
      },
    )
    const twoAt760 = await setOuterWidth(816, 'two', 760)
    const one = await setOuterWidth(815, 'one', 759)
    assert.equal(one.compact, 'true')
    assert.equal(one.filterButton, true)
    await page.locator('#lib-row-fixture-paper').click()
    await poll(
      page,
      () =>
        document.getElementById('lib-detail-pane') !== null &&
        [...document.querySelectorAll('button')].some(
          (button) => (button.textContent ?? '').trim() === '← 返回列表',
        )
          ? true
          : null,
      undefined,
      { message: 'L05b Workbench one-column detail opens with back control', timeout: 5000 },
    )
    await page.getByRole('button', { name: '← 返回列表', exact: true }).click()
    await poll(
      page,
      () =>
        document.getElementById('lib-row-fixture-paper') !== null &&
        document.getElementById('lib-detail-pane') === null
          ? true
          : null,
      undefined,
      { message: 'L05b Workbench back returns to list in one-column mode', timeout: 5000 },
    )
    await setOuterWidth(840, 'two', 784)
    await setOuterWidth(null, 'three', null)
    const restored = await l05bSnapshot(page)
    assert.equal(restored.innerWidth, 1366)
    assert.ok(
      restored.rootWidth >= 1300,
      `restored full-width library root ${restored.rootWidth}px`,
    )
    const resizeEvents = await page.evaluate(() => window.__L05B_RESIZE_EVENTS__)
    assert.equal(resizeEvents, 0, 'no window resize event occurred during container-width replay')
    assert.equal(restored.queryCalls, initialQueries, 'outer width changes never re-query library')
    assert.deepEqual(restored.errors, [])
    console.log(
      `[L05b-workbench-width] ok: initial=${initial.rootWidth}px/${initial.mode}; 1056→${threeBoundary.rootWidth}px/${threeBoundary.mode}; 1055→${twoBoundary.rootWidth}px/${twoBoundary.mode}; 816→${twoAt760.rootWidth}px/${twoAt760.mode}; 815→${one.rootWidth}px/${one.mode} compact=${one.compact}; restored=${restored.rootWidth}px/${restored.mode}; windowResize=${resizeEvents}`,
    )
  })
})

test('library: L05b container ResizeObserver switches three/two/one at exact boundaries and under outer host sidebar changes', async () => {
  await withPage('l05b-library-container', async (page) => {
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.goto(`${origin}/library.html`, { waitUntil: 'domcontentloaded' })
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot && snapshot.rows === 50 && document.querySelector('.lib-root') !== null
          ? true
          : null
      },
      undefined,
      { message: 'L05b standalone library rows ready', timeout: 10000 },
    )
    await l05bInstallSnapshot(page)
    const initial = await l05bSnapshot(page)
    console.log(
      `[L05b-library] initial ${JSON.stringify({ rootWidth: initial.rootWidth, mode: initial.mode, rows: initial.rows })}`,
    )
    assert.equal(initial.rows, 50)
    assert.equal(initial.h1Count, 0)
    assertL05bLayout(initial)
    assert.equal(initial.mode, 'three')
    const standaloneQueries = initial.queryCalls

    const resizeStandalone = async (width, mode, compact, expectedRootWidth) => {
      await page.evaluate((nextWidth) => {
        const root = document.getElementById('root')
        if (root !== null) root.style.width = `${nextWidth}px`
      }, width)
      const snapshot = await poll(
        page,
        (expected) => {
          const current = window.__L05B_SNAPSHOT__?.()
          return current &&
            current.mode === expected.mode &&
            current.compact === expected.compact &&
            current.rows > 0 &&
            current.errors.length === 0 &&
            current.queryCalls === expected.queries &&
            Math.abs(current.rootWidth - expected.width) <= 1.25
            ? current
            : null
        },
        {
          mode,
          compact: compact ? 'true' : 'false',
          queries: standaloneQueries,
          width: expectedRootWidth,
        },
        {
          message: `L05b standalone ${width}px → ${mode}${compact ? ' compact' : ''}`,
          timeout: 5000,
        },
      )
      assertL05bLayout(snapshot, { mode, rootWidth: expectedRootWidth })
      assert.equal(snapshot.h1Count, 0)
      assert.equal(snapshot.queryCalls, standaloneQueries, 'pure container resize never re-queries')
      return snapshot
    }

    await resizeStandalone(1000, 'three', false, 1000)
    const two = await resizeStandalone(999, 'two', false, 999)
    assert.equal(two.filterButton, true)
    await page.locator('.lib-root button[aria-controls="lib-filter-drawer"]').first().click()
    await poll(
      page,
      () => (document.getElementById('lib-filter-drawer') !== null ? true : null),
      undefined,
      {
        message: 'L05b standalone filter drawer opens at 999px',
        timeout: 3000,
      },
    )
    await page.mouse.click(1400, 500)
    await poll(
      page,
      () => (document.getElementById('lib-filter-drawer') === null ? true : null),
      undefined,
      {
        message: 'L05b standalone filter drawer closes by backdrop',
        timeout: 3000,
      },
    )
    await resizeStandalone(760, 'two', false, 760)
    const one = await resizeStandalone(759, 'one', true, 759)
    assert.equal(one.filterButton, true)
    await page.locator('#lib-row-p120').click()
    await poll(
      page,
      () =>
        document.getElementById('lib-detail-pane') !== null &&
        [...document.querySelectorAll('button')].some(
          (button) => (button.textContent ?? '').trim() === '← 返回列表',
        )
          ? true
          : null,
      undefined,
      { message: 'L05b standalone one-column row opens detail', timeout: 5000 },
    )
    await page.getByRole('button', { name: '← 返回列表', exact: true }).click()
    await poll(
      page,
      () =>
        document.getElementById('lib-row-p120') !== null &&
        document.getElementById('lib-detail-pane') === null
          ? true
          : null,
      undefined,
      { message: 'L05b standalone one-column back restores list', timeout: 5000 },
    )
    await resizeStandalone(1000, 'three', false, 1000)
    await resizeStandalone(1440, 'three', false, 1440)

    // Outer host-padding/sidebar fixture: workspace width is driven by the real
    // sibling sidebar and host padding, not by window.innerWidth alone.
    await page.setViewportSize({ width: 1366, height: 768 })
    await page.goto(`${origin}/library.html?host=1&sidebar=320&pad=28`, {
      waitUntil: 'domcontentloaded',
    })
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot &&
          snapshot.rows === 50 &&
          document.getElementById('host-sidebar') !== null &&
          document.getElementById('host-panel') !== null
          ? true
          : null
      },
      undefined,
      { message: 'L05b host-padding library fixture ready', timeout: 10000 },
    )
    await page.evaluate(() => {
      window.__L05B_HOST_RESIZE_EVENTS__ = 0
      window.addEventListener('resize', () => {
        window.__L05B_HOST_RESIZE_EVENTS__ += 1
      })
    })
    await l05bInstallSnapshot(page)
    const hostBase = await l05bSnapshot(page)
    console.log(
      `[L05b-host] base ${JSON.stringify({ innerWidth: hostBase.innerWidth, sidebar: hostBase.hostSidebarVisible, rootWidth: hostBase.rootWidth, mode: hostBase.mode })}`,
    )
    assert.equal(hostBase.innerWidth, 1366)
    assert.equal(hostBase.hostSidebarVisible, true)
    assertL05bLayout(hostBase, { mode: 'two', rootWidth: 990 })
    const hostQueries = hostBase.queryCalls
    assert.equal(hostQueries, 1)

    await page.evaluate(() => {
      const sidebar = document.getElementById('host-sidebar')
      if (sidebar instanceof HTMLElement) sidebar.style.display = 'none'
    })
    let host = await poll(
      page,
      (expected) => {
        const current = window.__L05B_SNAPSHOT__?.()
        return current &&
          current.mode === expected.mode &&
          current.rows > 0 &&
          current.errors.length === 0 &&
          current.queryCalls === expected.queries &&
          current.hostSidebarVisible === false &&
          Math.abs(current.rootWidth - expected.width) <= 1.5
          ? current
          : null
      },
      { mode: 'three', queries: hostQueries, width: 1310 },
      { message: 'L05b hidden outer sidebar expands library to three columns', timeout: 5000 },
    )
    assertL05bLayout(host, { mode: 'three', rootWidth: 1310 })
    assert.equal(host.innerWidth, 1366, 'window stays the same while outer sidebar collapses')

    await page.evaluate(() => {
      const sidebar = document.getElementById('host-sidebar')
      if (sidebar instanceof HTMLElement) {
        sidebar.style.display = ''
        sidebar.style.flexBasis = '320px'
        sidebar.style.width = '320px'
      }
    })
    host = await poll(
      page,
      (expected) => {
        const current = window.__L05B_SNAPSHOT__?.()
        return current &&
          current.mode === expected.mode &&
          current.hostSidebarVisible === true &&
          Math.abs(current.rootWidth - expected.width) <= 1.5
          ? current
          : null
      },
      { mode: 'two', width: 990 },
      { message: 'L05b restored outer sidebar narrows library back to two columns', timeout: 5000 },
    )
    assertL05bLayout(host, { mode: 'two', rootWidth: 990 })

    await page.evaluate(() => {
      const sidebar = document.getElementById('host-sidebar')
      if (sidebar instanceof HTMLElement) {
        sidebar.style.flexBasis = '620px'
        sidebar.style.width = '620px'
      }
    })
    host = await poll(
      page,
      (expected) => {
        const current = window.__L05B_SNAPSHOT__?.()
        return current &&
          current.mode === expected.mode &&
          current.compact === 'true' &&
          Math.abs(current.rootWidth - expected.width) <= 1.5
          ? current
          : null
      },
      { mode: 'one', width: 690 },
      { message: 'L05b wide outer sidebar narrows library to one compact column', timeout: 5000 },
    )
    assertL05bLayout(host, { mode: 'one', rootWidth: 690 })

    await page.evaluate(() => {
      const sidebar = document.getElementById('host-sidebar')
      if (sidebar instanceof HTMLElement) {
        sidebar.style.flexBasis = '320px'
        sidebar.style.width = '320px'
      }
    })
    host = await poll(
      page,
      (expected) => {
        const current = window.__L05B_SNAPSHOT__?.()
        return current &&
          current.mode === expected.mode &&
          current.errors.length === 0 &&
          Math.abs(current.rootWidth - expected.width) <= 1.5
          ? current
          : null
      },
      { mode: 'two', width: 990 },
      { message: 'L05b restoring outer sidebar returns to two columns', timeout: 5000 },
    )
    assertL05bLayout(host, { mode: 'two', rootWidth: 990 })
    const hostResizeEvents = await page.evaluate(() => window.__L05B_HOST_RESIZE_EVENTS__)
    assert.equal(hostResizeEvents, 0, 'real outer sidebar/padding changes fired no window resize')
    assert.equal(host.innerWidth, 1366)
    assert.equal(host.queryCalls, hostQueries, 'outer host changes never re-query library')
    assert.deepEqual(host.errors, [])
    console.log(
      `[L05b-library] ok: standalone 1000/999/760/759→three/two/two/one; host 990→1310→990→690→990 px; windowResize=${hostResizeEvents}`,
    )
  })
})

// L03 residual browser replay additions.
// Merge before `async function main() {` in tests/browser/run.mjs.
// Requires the small tests/browser/entry-library.tsx test-API additions recorded in
// .tmp/l03/entry-library-api.diff (failNextQueryError/deletePaper/setVaultRoot + cloned vault).

async function l03OpenHundred(page) {
  await page.goto(`${origin}/library.html`, { waitUntil: 'domcontentloaded' })
  await poll(
    page,
    () => {
      const snapshot = window.__RD_LIB_TEST__?.snapshot()
      return snapshot && snapshot.rows === 50 && snapshot.queryCalls.length >= 1 ? snapshot : null
    },
    undefined,
    { message: 'L03 initial 50-row library loaded', timeout: 10000 },
  )
  await page.getByRole('button', { name: '加载更多', exact: true }).click()
  await poll(
    page,
    () => (window.__RD_LIB_TEST__?.snapshot().rows === 100 ? true : null),
    undefined,
    { message: 'L03 loaded second page (100 rows)', timeout: 10000 },
  )
}

async function l03SelectWithDraft(page, id, draft) {
  const row = page.locator(`#lib-row-${id}`)
  await row.scrollIntoViewIfNeeded()
  await row.click()
  await poll(
    page,
    (wantedId) => {
      const focused = document.querySelector(`#lib-row-${wantedId}`)?.getAttribute('data-focused')
      return focused === 'true' && document.getElementById('lib-tab-properties') !== null
        ? true
        : null
    },
    id,
    { message: `L03 focused ${id} with detail`, timeout: 10000 },
  )
  await page.locator('#lib-tab-properties').click()
  await page.locator('#lib-prop-title').waitFor({ state: 'visible', timeout: 10000 })
  await poll(
    page,
    () => {
      const input = document.getElementById('lib-prop-title')
      return input instanceof HTMLInputElement && !input.disabled && input.value ? true : null
    },
    undefined,
    { message: 'L03 property form ready', timeout: 10000 },
  )
  await page.locator('#lib-prop-title').fill(draft)
  await poll(
    page,
    (value) => (window.__RD_LIB_TEST__.snapshot().titleValue === value ? true : null),
    draft,
    { message: 'L03 draft entered', timeout: 5000 },
  )
}

async function l03ScrollList(page, desired = 700) {
  return await page.evaluate((wanted) => {
    const list = document.getElementById('lib-paper-list')
    if (!(list instanceof HTMLElement)) throw new Error('missing library list')
    const maximum = Math.max(0, list.scrollHeight - list.clientHeight)
    list.scrollTop = Math.min(wanted, maximum)
    list.dispatchEvent(new Event('scroll'))
    return Math.round(list.scrollTop)
  }, desired)
}

test('L03: saving a property keeps 100 rows, scroll, focus and saved title while refreshing a changed second-page row', async () => {
  await withPage('l03-save-property-range', async (page) => {
    await l03OpenHundred(page)
    await l03SelectWithDraft(page, 'p051', 'L03 已保存标题')
    const scrollBefore = await l03ScrollList(page, 700)
    assert.ok(scrollBefore > 100, `L03 list is scrolled before save (${scrollBefore})`)
    await page.evaluate(() => {
      window.__RD_LIB_TEST__.mutatePaper('p101', {
        title: '外部第二页 p101 新标题',
        status: '已读',
      })
    })
    const queriesBefore = await page.evaluate(
      () => window.__RD_LIB_TEST__.snapshot().queryCalls.length,
    )
    await page.getByRole('button', { name: '保存属性', exact: true }).click()
    const saved = await poll(
      page,
      ({ queries, scrollTop }) => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.updateCalls < 1 || snapshot.rows !== 100) return null
        if (snapshot.queryCalls.length <= queries) return null
        if (!snapshot.queryCalls.every((call) => call.finished)) return null
        if (snapshot.queryCalls.at(-1)?.payload.limit !== 100) return null
        if (snapshot.titleValue !== 'L03 已保存标题') return null
        if (!document.getElementById('lib-row-p051')?.innerText.includes('L03 已保存标题'))
          return null
        const row101 = document.getElementById('lib-row-p101')?.innerText ?? ''
        if (!row101.includes('外部第二页 p101 新标题') || !row101.includes('已读')) return null
        if (document.querySelector('#lib-row-p051')?.getAttribute('data-focused') !== 'true') {
          return null
        }
        if (Math.abs(snapshot.scrollTop - scrollTop) > 2) return null
        return snapshot
      },
      { queries: queriesBefore, scrollTop: scrollBefore },
      { message: 'L03 property save kept 100 rows/draft/scroll and applied p101', timeout: 10000 },
    )
    assert.equal(snapshotTail(saved).payload.cursor, undefined)
    assert.deepEqual(saved.errors, [])
  })
})

function snapshotTail(snapshot) {
  return snapshot.queryCalls[snapshot.queryCalls.length - 1]
}

test('L03: quick status keeps an unsaved title draft and 100 rows; a following property save stays on the full range', async () => {
  await withPage('l03-quick-status-draft', async (page) => {
    await l03OpenHundred(page)
    await l03SelectWithDraft(page, 'p051', 'L03 未保存草稿标题')
    const scrollBefore = await l03ScrollList(page, 660)
    await page.evaluate(() => {
      window.__RD_LIB_TEST__.mutatePaper('p101', {
        title: '外部刷新状态用于第二页',
        status: '在读',
      })
    })
    const beforeQuick = await page.evaluate(
      () => window.__RD_LIB_TEST__.snapshot().queryCalls.length,
    )
    await page
      .getByRole('group', { name: '阅读状态' })
      .getByRole('button', { name: '已读', exact: true })
      .click()
    await poll(
      page,
      ({ queries, scrollTop }) => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.updateCalls < 1 || snapshot.rows !== 100) return null
        if (snapshot.queryCalls.length <= queries) return null
        if (!snapshot.queryCalls.every((call) => call.finished)) return null
        if (snapshot.queryCalls.at(-1)?.payload.limit !== 100) return null
        if (snapshot.titleValue !== 'L03 未保存草稿标题') return null
        const row051 = document.getElementById('lib-row-p051')?.innerText ?? ''
        if (!row051.includes('已读')) return null
        const row101 = document.getElementById('lib-row-p101')?.innerText ?? ''
        if (!row101.includes('外部刷新状态用于第二页') || !row101.includes('在读')) return null
        if (document.querySelector('#lib-row-p051')?.getAttribute('data-focused') !== 'true') {
          return null
        }
        if (Math.abs(snapshot.scrollTop - scrollTop) > 2) return null
        return snapshot
      },
      { queries: beforeQuick, scrollTop: scrollBefore },
      {
        message: 'L03 quick status kept draft/range and applied second-page change',
        timeout: 10000,
      },
    )
    // Saving the still-dirty unsaved title afterward must retain the same range too.
    await page.locator('#lib-prop-title').fill('L03 后续保存标题')
    const beforeSave = await page.evaluate(
      () => window.__RD_LIB_TEST__.snapshot().queryCalls.length,
    )
    await page.getByRole('button', { name: '保存属性', exact: true }).click()
    const saved = await poll(
      page,
      ({ queries, scrollTop }) => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.updateCalls < 2 || snapshot.rows !== 100) return null
        if (snapshot.queryCalls.length <= queries) return null
        if (!snapshot.queryCalls.every((call) => call.finished)) return null
        if (snapshot.queryCalls.at(-1)?.payload.limit !== 100) return null
        if (snapshot.titleValue !== 'L03 后续保存标题') return null
        const row051 = document.getElementById('lib-row-p051')?.innerText ?? ''
        if (!row051.includes('L03 后续保存标题') || !row051.includes('已读')) return null
        const row101 = document.getElementById('lib-row-p101')?.innerText ?? ''
        if (!row101.includes('外部刷新状态用于第二页')) return null
        if (Math.abs(snapshot.scrollTop - scrollTop) > 2) return null
        return snapshot
      },
      { queries: beforeSave, scrollTop: scrollBefore },
      { message: 'L03 subsequent property save kept 100 rows and draft result', timeout: 10000 },
    )
    assert.deepEqual(saved.errors, [])
  })
})

test('L03: remount validation refreshes an external second-page row and keeps 100 rows, scroll and draft', async () => {
  await withPage('l03-remount-validate-second-page', async (page) => {
    await l03OpenHundred(page)
    await l03SelectWithDraft(page, 'p051', 'L03 重挂后台校验草稿')
    const scrollBefore = await l03ScrollList(page, 700)
    const queriesBefore = await page.evaluate(
      () => window.__RD_LIB_TEST__.snapshot().queryCalls.length,
    )
    await page.evaluate(() => window.__RD_LIB_TEST__.unmount())
    await page.evaluate(() => {
      window.__RD_LIB_TEST__.mutatePaper('p101', {
        title: '重挂后外部 p101 标题',
        status: '已读',
      })
    })
    await page.evaluate(() => window.__RD_LIB_TEST__.mount())
    const validated = await poll(
      page,
      ({ queries, scrollTop }) => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.rows !== 100) return null
        if (snapshot.queryCalls.length <= queries) return null
        if (!snapshot.queryCalls.every((call) => call.finished)) return null
        if (snapshot.queryCalls.at(-1)?.payload.limit !== 100) return null
        if (snapshot.titleValue !== 'L03 重挂后台校验草稿') return null
        const row101 = document.getElementById('lib-row-p101')?.innerText ?? ''
        if (!row101.includes('重挂后外部 p101 标题') || !row101.includes('已读')) return null
        if (document.querySelector('#lib-row-p051')?.getAttribute('data-focused') !== 'true') {
          return null
        }
        if (Math.abs(snapshot.scrollTop - scrollTop) > 2) return null
        return snapshot
      },
      { queries: queriesBefore, scrollTop: scrollBefore },
      { message: 'L03 remount validation updated second page and preserved state', timeout: 10000 },
    )
    assert.equal(validated.queryCalls.at(-1)?.payload.cursor, undefined)
    assert.deepEqual(validated.errors, [])
  })
})

test('L03: filter and sort stay intact while saving keeps all 100 loaded rows', async () => {
  await withPage('l03-filter-sort-save', async (page) => {
    await page.goto(`${origin}/library.html`, { waitUntil: 'domcontentloaded' })
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot && snapshot.rows === 50 && snapshot.queryCalls.length >= 1 ? snapshot : null
      },
      undefined,
      { message: 'L03 filter-sort initial rows', timeout: 10000 },
    )
    // Leave 100 fixture papers so the tag filter has exactly 100 matches.
    await page.evaluate(() => {
      const api = window.__RD_LIB_TEST__
      for (let n = 101; n <= 120; n += 1) {
        api.mutatePaper(`p${String(n).padStart(3, '0')}`, { tags: [] })
      }
    })
    await page.locator('button.lib-side-item', { hasText: '#fixture' }).first().click()
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot &&
          snapshot.bodyText.includes('匹配 100 篇') &&
          snapshot.queryCalls.length >= 2 &&
          snapshot.queryCalls.every((call) => call.finished)
          ? snapshot
          : null
      },
      undefined,
      { message: 'L03 tag filter active with 100 matches', timeout: 10000 },
    )
    const sort = page.locator('select[aria-label="排序方式"]')
    await sort.selectOption('title')
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot &&
          snapshot.queryCalls.length >= 3 &&
          snapshot.queryCalls.every((call) => call.finished) &&
          document.querySelector('select[aria-label="排序方式"]')?.value === 'title'
          ? snapshot
          : null
      },
      undefined,
      { message: 'L03 title sort applied', timeout: 10000 },
    )
    await page.getByRole('button', { name: '加载更多', exact: true }).click()
    await poll(
      page,
      () => (window.__RD_LIB_TEST__?.snapshot().rows === 100 ? true : null),
      undefined,
      {
        message: 'L03 100 filtered/sorted rows loaded',
        timeout: 10000,
      },
    )
    await l03SelectWithDraft(page, 'p051', 'L03 筛选排序保存标题')
    const scrollBefore = await l03ScrollList(page, 620)
    await page.evaluate(() => {
      window.__RD_LIB_TEST__.mutatePaper('p099', {
        title: '筛选内 p099 外部新标题',
        status: '已读',
      })
    })
    const beforeSave = await page.evaluate(
      () => window.__RD_LIB_TEST__.snapshot().queryCalls.length,
    )
    await page.getByRole('button', { name: '保存属性', exact: true }).click()
    const saved = await poll(
      page,
      ({ queries, scrollTop }) => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.rows !== 100 || snapshot.updateCalls < 1) return null
        if (snapshot.queryCalls.length <= queries) return null
        if (!snapshot.queryCalls.every((call) => call.finished)) return null
        const tail = snapshot.queryCalls.at(-1)
        if (tail?.payload.limit !== 100 || tail?.payload.sort !== 'title') return null
        if (JSON.stringify(tail?.payload.tags) !== JSON.stringify(['fixture'])) return null
        if (document.querySelector('select[aria-label="排序方式"]')?.value !== 'title') return null
        if (snapshot.titleValue !== 'L03 筛选排序保存标题') return null
        const row099 = document.getElementById('lib-row-p099')?.innerText ?? ''
        if (!row099.includes('筛选内 p099 外部新标题') || !row099.includes('已读')) return null
        if (document.querySelector('#lib-row-p051')?.getAttribute('data-focused') !== 'true') {
          return null
        }
        if (Math.abs(snapshot.scrollTop - scrollTop) > 2) return null
        return snapshot
      },
      { queries: beforeSave, scrollTop: scrollBefore },
      { message: 'L03 save kept filter, sort, 100 rows and refreshed p099', timeout: 10000 },
    )
    assert.deepEqual(saved.errors, [])
  })
})

test('L03: revalidation moves out a loaded filtered row and prunes only that non-focused selection', async () => {
  await withPage('l03-moveout-loaded-selection', async (page) => {
    await page.goto(`${origin}/library.html`, { waitUntil: 'domcontentloaded' })
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot && snapshot.rows === 50 && snapshot.queryCalls.length >= 1 ? snapshot : null
      },
      undefined,
      { message: 'L03 move-out initial rows', timeout: 10000 },
    )
    await page.locator('button.lib-side-item', { hasText: '#fixture' }).first().click()
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot &&
          snapshot.queryCalls.length >= 2 &&
          snapshot.queryCalls.every((call) => call.finished)
          ? snapshot
          : null
      },
      undefined,
      { message: 'L03 move-out fixture filter active', timeout: 10000 },
    )
    await page.getByRole('button', { name: '加载更多', exact: true }).click()
    await poll(
      page,
      () => (window.__RD_LIB_TEST__?.snapshot().rows === 100 ? true : null),
      undefined,
      {
        message: 'L03 move-out 100 rows loaded',
        timeout: 10000,
      },
    )
    const p101 = page.locator('#lib-row-p101')
    await p101.scrollIntoViewIfNeeded()
    await p101.click()
    const p051 = page.locator('#lib-row-p051')
    await p051.scrollIntoViewIfNeeded()
    await p051.click({ modifiers: ['Control'] })
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot?.bodyText.includes('已选 2 篇') &&
          document.querySelector('#lib-row-p051')?.getAttribute('data-focused') === 'true'
          ? true
          : null
      },
      undefined,
      { message: 'L03 focus p051 and multi-select p101', timeout: 5000 },
    )
    const before = await page.evaluate(() => window.__RD_LIB_TEST__.snapshot().queryCalls.length)
    await page.evaluate(() => window.__RD_LIB_TEST__.unmount())
    await page.evaluate(() => window.__RD_LIB_TEST__.mutatePaper('p101', { tags: ['moved-out'] }))
    await page.evaluate(() => window.__RD_LIB_TEST__.mount())
    const verified = await poll(
      page,
      (queriesBefore) => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.rows !== 100) return null
        if (snapshot.queryCalls.length < queriesBefore + 2) return null
        if (!snapshot.queryCalls.every((call) => call.finished)) return null
        if (document.getElementById('lib-row-p101') !== null) return null
        if (document.getElementById('lib-row-p020') === null) return null
        if (document.querySelector('#lib-row-p051')?.getAttribute('data-focused') !== 'true')
          return null
        if (snapshot.bodyText.includes('已选 2 篇')) return null
        if (!snapshot.bodyText.includes('不再属于当前筛选结果')) return null
        const probes = snapshot.queryCalls.filter(
          (call) => call.payload.focusId === 'p101' && call.payload.limit === 1,
        )
        return probes.length === 1 ? snapshot : null
      },
      before,
      { message: 'L03 move-out removed row and pruned stale multi-selection', timeout: 10000 },
    )
    assert.deepEqual(verified.errors, [])
  })
})

test('L03: revalidation handles deletion of a loaded page row and replaces it with the next row', async () => {
  await withPage('l03-delete-loaded-page', async (page) => {
    await l03OpenHundred(page)
    const p101 = page.locator('#lib-row-p101')
    await p101.scrollIntoViewIfNeeded()
    await p101.click()
    const p051 = page.locator('#lib-row-p051')
    await p051.scrollIntoViewIfNeeded()
    await p051.click({ modifiers: ['Control'] })
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot?.bodyText.includes('已选 2 篇') &&
          document.querySelector('#lib-row-p051')?.getAttribute('data-focused') === 'true'
          ? true
          : null
      },
      undefined,
      { message: 'L03 delete scenario selected p101 and focused p051', timeout: 5000 },
    )
    const before = await page.evaluate(() => window.__RD_LIB_TEST__.snapshot().queryCalls.length)
    await page.evaluate(() => window.__RD_LIB_TEST__.unmount())
    await page.evaluate(() => window.__RD_LIB_TEST__.deletePaper('p101'))
    await page.evaluate(() => window.__RD_LIB_TEST__.mount())
    const verified = await poll(
      page,
      (queriesBefore) => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.rows !== 100 || snapshot.papersCount !== 119) return null
        if (snapshot.queryCalls.length < queriesBefore + 2) return null
        if (!snapshot.queryCalls.every((call) => call.finished)) return null
        if (document.getElementById('lib-row-p101') !== null) return null
        if (document.getElementById('lib-row-p020') === null) return null
        if (document.querySelector('#lib-row-p051')?.getAttribute('data-focused') !== 'true')
          return null
        if (snapshot.bodyText.includes('已选 2 篇')) return null
        if (!snapshot.bodyText.includes('不再属于当前筛选结果')) return null
        return snapshot
      },
      before,
      { message: 'L03 deleted loaded row removed and selection pruned', timeout: 10000 },
    )
    assert.deepEqual(verified.errors, [])
  })
})

test('L03: an evicted/expired cursor is rebuilt across loaded rows and load-more succeeds without an error banner', async () => {
  await withPage('l03-stale-cursor-recovery', async (page) => {
    await page.goto(`${origin}/library.html`, { waitUntil: 'domcontentloaded' })
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot && snapshot.rows === 50 && snapshot.queryCalls.length >= 1 ? snapshot : null
      },
      undefined,
      { message: 'L03 stale-cursor initial rows', timeout: 10000 },
    )
    await page.evaluate(() => {
      window.__RD_LIB_TEST__.failNextQueryError(
        'ERR_VALIDATION',
        '分页游标已失效，请回到第一页刷新',
      )
    })
    const before = await page.evaluate(() => window.__RD_LIB_TEST__.snapshot().queryCalls.length)
    await page.getByRole('button', { name: '加载更多', exact: true }).click()
    const recovered = await poll(
      page,
      (queriesBefore) => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.rows !== 100) return null
        if (snapshot.queryCalls.length < queriesBefore + 3) return null
        if (!snapshot.queryCalls.every((call) => call.finished)) return null
        if (snapshot.bodyText.includes('分页游标已失效')) return null
        if (snapshot.bodyText.includes('加载更多失败')) return null
        if (document.getElementById('lib-row-p051') === null) return null
        return snapshot
      },
      before,
      { message: 'L03 stale cursor rebuilt and next page appended', timeout: 10000 },
    )
    assert.deepEqual(recovered.errors, [])
  })
})

test('L03: the same connection switching vault root drops old-library rows/draft and reloads the new root', async () => {
  await withPage('l03-same-connection-root-switch', async (page) => {
    await l03OpenHundred(page)
    await l03SelectWithDraft(page, 'p051', '旧论文库的草稿绝不能带到新库')
    const scrollBefore = await l03ScrollList(page, 650)
    assert.ok(scrollBefore > 100)
    await page.evaluate(() => window.__RD_LIB_TEST__.unmount())
    await page.evaluate(() => window.__RD_LIB_TEST__.setVaultRoot('/isolated/second-vault'))
    await page.evaluate(() => window.__RD_LIB_TEST__.mount())
    const switched = await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.rows !== 100) return null
        if (!snapshot.queryCalls.every((call) => call.finished)) return null
        if (!snapshot.bodyText.includes('论文库已切换')) return null
        if (document.querySelector('#lib-row-p120')?.getAttribute('data-focused') !== 'true')
          return null
        if (snapshot.scrollTop > 2) return null
        return snapshot
      },
      undefined,
      {
        message: 'L03 root switch cleared old state and focused the new first row',
        timeout: 10000,
      },
    )
    await page.locator('#lib-tab-properties').click()
    await page.locator('#lib-prop-title').waitFor({ state: 'visible', timeout: 10000 })
    await poll(
      page,
      () => {
        const input = document.getElementById('lib-prop-title')
        return input instanceof HTMLInputElement && !input.disabled ? true : null
      },
      undefined,
      { message: 'L03 root switch form ready', timeout: 10000 },
    )
    const titleValue = await page.locator('#lib-prop-title').inputValue()
    assert.equal(titleValue, 'Fixture Paper 120')
    assert.ok(!switched.bodyText.includes('旧论文库的草稿'))
    assert.deepEqual(switched.errors, [])
  })
})

test('T07: cached A paints before slow B follow-up and B is requested once', async () => {
  await withPage('t07-browser-partial', async (page) => {
    await page.goto(`${origin}/bilingual.html?fixture=partial-pending&partial=1`, {
      waitUntil: 'domcontentloaded',
    })
    const early = await poll(
      page,
      () => {
        const api = window.__RD_TEST__
        if (!api) return null
        const logs = api.snapshot().rpcLogs.filter((log) => log.endpoint === 'translate.inline')
        const rendered = [
          ...document.querySelectorAll('[data-rd-mirror-page] [data-rd-zh="1"]'),
        ].map((el) => el.textContent ?? '')
        if (logs.length !== 2) return null
        if (logs[1].finishedAt !== undefined) return null
        if (!rendered.some((text) => text.includes('第一段'))) return null
        return { logs, rendered, errors: api.snapshot().errors }
      },
      undefined,
      { message: 'T07 cached A painted while B follow-up pending', timeout: 10000 },
    )
    assert.equal(early.errors.length, 0)
    const firstIds = early.logs[0].payload.units.map((unit) => unit.id)
    const followIds = early.logs[1].payload.units.map((unit) => unit.id)
    assert.equal(firstIds.length, 2)
    assert.deepEqual(followIds, [firstIds[1]], 'follow-up asks only pending B, not accepted A')
    assert.ok(!early.rendered.some((text) => text.includes('第二段')))

    const done = await poll(
      page,
      () => {
        const api = window.__RD_TEST__
        if (!api) return null
        const rendered = [
          ...document.querySelectorAll('[data-rd-mirror-page] [data-rd-zh="1"]'),
        ].map((el) => el.textContent ?? '')
        if (rendered.length < 2 || !rendered.some((text) => text.includes('第二段'))) return null
        const logs = api.snapshot().rpcLogs.filter((log) => log.endpoint === 'translate.inline')
        if (logs.length !== 2 || logs[1].finishedAt === undefined) return null
        return { logs, rendered, errors: api.snapshot().errors }
      },
      undefined,
      { message: 'T07 pending B completes without repaint/requeue loops', timeout: 10000 },
    )
    assert.equal(done.errors.length, 0)
    assert.equal(done.logs.length, 2, 'exactly one initial attempt and one follow-up')
    assert.deepEqual(
      done.logs[1].payload.units.map((unit) => unit.id),
      [firstIds[1]],
    )
  })
})

// L03-fix root-switch concurrency additions. Merge before `async function main() {`.
// The last two tests require the minimal test API described in
// .tmp/l03-fix/entry-library-api.diff (setUpdateDelay / setImportDelay).

test('L03fix: switching root then loading more drops the old cursor instead of appending old-root rows', async () => {
  await withPage('l03fix-loadmore-after-root-switch', async (page) => {
    await l03OpenHundred(page)
    const before = await page.evaluate(() => window.__RD_LIB_TEST__.snapshot().queryCalls.length)
    await page.evaluate(() => window.__RD_LIB_TEST__.setVaultRoot('/isolated/second-vault'))
    await page.getByRole('button', { name: '加载更多', exact: true }).click()
    const switched = await poll(
      page,
      (queriesBefore) => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.rows !== 50) return null
        if (snapshot.queryCalls.length < queriesBefore + 2) return null
        if (!snapshot.queryCalls.every((call) => call.finished)) return null
        if (!snapshot.bodyText.includes('论文库已切换')) return null
        if (snapshot.scrollTop > 2) return null
        return snapshot
      },
      before,
      { message: 'L03fix loadMore detected root switch and reloaded only B', timeout: 10000 },
    )
    const afterSwitch = switched.queryCalls.slice(before)
    assert.ok(
      afterSwitch.some((call) => typeof call.payload.cursor === 'string'),
      'the old cursor request was attempted first',
    )
    const last = afterSwitch.at(-1)
    assert.equal(last?.payload.cursor, undefined, 'recovery reloaded from the new root first page')
    assert.equal(switched.bodyText.includes('已选 2 篇'), false)
    assert.deepEqual(switched.errors, [])
  })
})

test('L03fix: an in-flight old-root property save cannot overwrite the switched root form or saved row', async () => {
  await withPage('l03fix-update-during-root-switch', async (page) => {
    await page.goto(`${origin}/library.html`, { waitUntil: 'domcontentloaded' })
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot && snapshot.rows === 50 && snapshot.queryCalls.length >= 1 ? snapshot : null
      },
      undefined,
      { message: 'L03fix update scenario initial rows', timeout: 10000 },
    )
    await l03SelectWithDraft(page, 'p120', '旧库延迟保存标题')
    await page.evaluate(() => {
      window.__RD_LIB_TEST__.setUpdateDelay(1200)
      window.__RD_LIB_TEST__.setVaultRoot('/isolated/second-vault')
    })
    await page.getByRole('button', { name: '保存属性', exact: true }).click()
    await page.waitForTimeout(80)
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot &&
          snapshot.rows === 50 &&
          snapshot.queryCalls.every((call) => call.finished) &&
          snapshot.bodyText.includes('论文库已切换')
          ? snapshot
          : null
      },
      undefined,
      {
        message: 'L03fix switched root loaded new detail before old save returned',
        timeout: 10000,
      },
    )
    const queriesAtSwitch = await page.evaluate(
      () => window.__RD_LIB_TEST__.snapshot().queryCalls.length,
    )
    await page.locator('#lib-tab-properties').click()
    await page.locator('#lib-prop-title').waitFor({ state: 'visible', timeout: 10000 })
    await page.waitForTimeout(60)
    assert.equal(
      await page.locator('#lib-prop-title').inputValue(),
      'Fixture Paper 120',
      'new root detail/form loaded before the old save returns',
    )
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        const update = snapshot?.logs.filter((call) => call.method === 'paper.properties.update')
        return snapshot && update && update.length === 1 && update[0]?.finished ? snapshot : null
      },
      undefined,
      { message: 'L03fix old-root property save finally returned', timeout: 10000 },
    )
    await page.waitForTimeout(180)
    const settled = await page.evaluate(() => window.__RD_LIB_TEST__.snapshot())
    assert.equal(
      settled.titleValue,
      'Fixture Paper 120',
      'old save must not replace new root form/detail',
    )
    assert.ok(!settled.bodyText.includes('旧库延迟保存标题'), 'old save draft/title must not leak')
    assert.equal(
      settled.queryCalls.length,
      queriesAtSwitch,
      'ignored old save must not trigger another new-root refresh',
    )
    assert.deepEqual(settled.errors, [])
  })
})

test('L03fix: an in-flight old-root import returning after switch cannot write its batch or refresh into the new root', async () => {
  await withPage('l03fix-import-during-root-switch', async (page) => {
    await page.goto(`${origin}/library.html`, { waitUntil: 'domcontentloaded' })
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot && snapshot.rows === 50 && snapshot.queryCalls.length >= 1 ? snapshot : null
      },
      undefined,
      { message: 'L03fix import scenario initial rows', timeout: 10000 },
    )
    await page.evaluate(() => {
      window.__RD_LIB_TEST__.setImportDelay(700)
      window.__RD_LIB_TEST__.setVaultRoot('/isolated/second-vault')
    })
    await page.locator('input[type="file"]').setInputFiles([
      {
        name: 'old-root.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from('%PDF-1.4 old root'),
      },
    ])
    await page.waitForTimeout(90)
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot &&
          snapshot.rows === 50 &&
          snapshot.queryCalls.every((call) => call.finished) &&
          snapshot.bodyText.includes('论文库已切换')
          ? snapshot
          : null
      },
      undefined,
      { message: 'L03fix switched root refreshed during delayed import', timeout: 10000 },
    )
    const queriesAtSwitch = await page.evaluate(
      () => window.__RD_LIB_TEST__.snapshot().queryCalls.length,
    )
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        const finished = snapshot?.logs.some(
          (call) => call.method === 'import.uploadFinish' && call.finished,
        )
        return snapshot && finished ? snapshot : null
      },
      undefined,
      { message: 'L03fix old-root import finally finished', timeout: 10000 },
    )
    await page.waitForTimeout(200)
    const settled = await page.evaluate(() => window.__RD_LIB_TEST__.snapshot())
    assert.equal(
      settled.queryCalls.length,
      queriesAtSwitch,
      'ignored old import must not start another refresh on the new root',
    )
    assert.ok(
      !settled.bodyText.includes('old-root.pdf'),
      'old import batch/files must not appear in new root UI',
    )
    assert.ok(
      !settled.bodyText.includes('导入完成，论文库已刷新'),
      'old import success notice must not leak',
    )
    assert.deepEqual(settled.errors, [])
  })
})

test('E01: Workbench page reading reports click→extract→canvas→first-visible only after a real rAF sees the painted page', async () => {
  await withPage('e01-page-visible-stages', async (page) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(`${origin}/workbench.html?diag=1`, { waitUntil: 'domcontentloaded' })
    await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        return snapshot?.ready === true &&
          document.getElementById('lib-row-fixture-paper') !== null &&
          document.querySelector('button[title="打开阅读器继续阅读"]') !== null
          ? true
          : null
      },
      undefined,
      { message: 'E01 diagnostic Workbench library ready', timeout: 15000 },
    )
    const before = await page.evaluate(() => {
      const snapshot = window.__RD_TEST__?.snapshot()
      return {
        diagEvents: snapshot?.diagEvents ?? [],
        diagCalls: snapshot?.logs.filter((log) => log.method === 'diagnostics.record').length ?? 0,
      }
    })
    assert.deepEqual(before.diagEvents, [], 'no diagnostic events before the user opens a page')
    assert.equal(before.diagCalls, 0)

    await page.evaluate(() => {
      const trace = {
        frames: 0,
        paintedFrame: null,
        firstVisibleFrame: null,
        atPainted: null,
        atFirstVisible: null,
      }
      window.__E01_TRACE__ = trace
      const geometry = () => {
        const canvas = document.querySelector('[data-rd-page="1"] canvas')
        const pane = document.querySelector('[data-rd-scroll-root="page"]')
        if (!(canvas instanceof HTMLCanvasElement)) {
          return { intersects: false, rect: null, canvasWidth: 0, canvasHeight: 0 }
        }
        const rect = canvas.getBoundingClientRect()
        const paneRect = pane instanceof HTMLElement ? pane.getBoundingClientRect() : null
        const top = paneRect === null ? 0 : Math.max(paneRect.top, 0)
        const bottom =
          paneRect === null ? window.innerHeight : Math.min(paneRect.bottom, window.innerHeight)
        return {
          intersects:
            rect.width > 0 &&
            rect.height > 0 &&
            rect.bottom > top &&
            rect.top < bottom &&
            getComputedStyle(canvas).display !== 'none' &&
            getComputedStyle(canvas).visibility !== 'hidden',
          rect: {
            top: Math.round(rect.top * 10) / 10,
            bottom: Math.round(rect.bottom * 10) / 10,
            width: Math.round(rect.width * 10) / 10,
            height: Math.round(rect.height * 10) / 10,
          },
          viewport: { top, bottom, innerHeight: window.innerHeight },
          canvasWidth: canvas.width,
          canvasHeight: canvas.height,
        }
      }
      const step = () => {
        if (trace.stop === true) return
        trace.frames += 1
        const canvas = document.querySelector('[data-rd-page="1"] canvas')
        if (canvas instanceof HTMLCanvasElement && canvas.dataset.painted === '1') {
          if (trace.paintedFrame === null) {
            trace.paintedFrame = trace.frames
            trace.atPainted = geometry()
          }
        }
        const events = window.__RD_TEST__?.snapshot().diagEvents ?? []
        if (
          trace.firstVisibleFrame === null &&
          events.some((event) => event.event === 'page-attempt' && event.stage === 'first-visible')
        ) {
          trace.firstVisibleFrame = trace.frames
          trace.atFirstVisible = {
            canvasPainted: canvas instanceof HTMLCanvasElement && canvas.dataset.painted === '1',
            ...geometry(),
          }
        }
        window.requestAnimationFrame(step)
      }
      window.requestAnimationFrame(step)
    })

    await page.locator('button[title="打开阅读器继续阅读"]').first().click()
    const observed = await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        const trace = window.__E01_TRACE__
        if (!snapshot || !trace || trace.firstVisibleFrame === null) return null
        if (document.querySelector('[data-rd-page="1"] canvas[data-painted="1"]') === null)
          return null
        return {
          events: snapshot.diagEvents,
          trace: {
            frames: trace.frames,
            paintedFrame: trace.paintedFrame,
            firstVisibleFrame: trace.firstVisibleFrame,
            atPainted: trace.atPainted,
            atFirstVisible: trace.atFirstVisible,
          },
          diagnosticCalls: snapshot.logs.filter((log) => log.method === 'diagnostics.record')
            .length,
          errors: snapshot.errors,
        }
      },
      undefined,
      { message: 'E01 click/extract/canvas/first-visible diagnostics observed', timeout: 30000 },
    )
    await page.evaluate(() => {
      if (window.__E01_TRACE__) window.__E01_TRACE__.stop = true
    })

    const events = observed.events.filter((event) => event.event === 'page-attempt')
    const stages = events.map((event) => event.stage)
    assert.deepEqual(stages, [
      'click',
      'extract-start',
      'extract-end',
      'canvas-ready',
      'first-visible',
    ])
    const requestIds = new Set(events.map((event) => event.requestId))
    assert.equal(requestIds.size, 1, 'all stages share one random requestId')
    const requestId = events[0]?.requestId
    assert.match(requestId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    assert.ok(!requestId.includes('fixture'), 'requestId is random, not derived from paper/content')
    assert.equal(observed.diagnosticCalls, events.length, 'one diagnostics.record per opt-in stage')
    for (const event of events.slice(1)) assert.equal(event.page, 1)
    assert.equal(events[1].pageCount, 2)
    assert.equal(events[1].cacheHit, true, 'opened parsed page is reported as a cached extraction')
    assert.equal(events[0].elapsedMs, 0)
    for (let index = 1; index < events.length; index += 1) {
      assert.ok(
        events[index].elapsedMs >= events[index - 1].elapsedMs,
        `elapsedMs monotonic at ${stages[index]}`,
      )
    }
    for (const stage of ['extract-end', 'canvas-ready', 'first-visible']) {
      const event = events.find((entry) => entry.stage === stage)
      assert.equal(typeof event.durationMs, 'number')
      assert.ok(event.durationMs >= 0)
    }
    const allowedKeys = new Set([
      'event',
      'requestId',
      'stage',
      'elapsedMs',
      'durationMs',
      'page',
      'pageCount',
      'cacheHit',
      'status',
      'blocks',
      'attempt',
      'chars',
    ])
    for (const event of events) {
      for (const key of Object.keys(event)) {
        assert.ok(allowedKeys.has(key), `diagnostic event only has allow-listed field ${key}`)
      }
    }
    const serialized = JSON.stringify(observed.events)
    for (const sensitive of [
      TITLE,
      'fixture-paper',
      '/isolated/',
      'A Reproducible',
      'research.pdf',
    ]) {
      assert.ok(!serialized.includes(sensitive), `diagnostic events do not contain ${sensitive}`)
    }
    assert.equal(
      observed.trace.paintedFrame !== null,
      true,
      'page 1 canvas was observed painted in a real frame',
    )
    assert.ok(
      observed.trace.firstVisibleFrame >= observed.trace.paintedFrame,
      `first-visible was observed at frame ${observed.trace.firstVisibleFrame} after painted frame ${observed.trace.paintedFrame}`,
    )
    assert.equal(observed.trace.atFirstVisible?.canvasPainted, true)
    assert.equal(
      observed.trace.atFirstVisible?.intersects,
      true,
      'painted canvas is inside the visible reader/viewport at first-visible',
    )
    assert.ok(
      observed.trace.atFirstVisible?.canvasWidth > 0 &&
        observed.trace.atFirstVisible?.canvasHeight > 0,
    )
    assert.deepEqual(observed.errors, [])
    console.log(
      `[E01] stages=${stages.join('→')} id=${requestId} paintedFrame=${observed.trace.paintedFrame} firstVisibleFrame=${observed.trace.firstVisibleFrame} canvas=${observed.trace.atFirstVisible.canvasWidth}x${observed.trace.atFirstVisible.canvasHeight} intersects=${observed.trace.atFirstVisible.intersects}`,
    )
  })
})

test('E01: diagnostics off keeps page reading free of diagnostic RPCs and stage events', async () => {
  await withPage('e01-page-off-silent', async (page) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(`${origin}/workbench.html`, { waitUntil: 'domcontentloaded' })
    await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        return snapshot?.ready === true &&
          document.getElementById('lib-row-fixture-paper') !== null &&
          document.querySelector('button[title="打开阅读器继续阅读"]') !== null
          ? true
          : null
      },
      undefined,
      { message: 'E01 non-diagnostic Workbench library ready', timeout: 15000 },
    )
    await page.locator('button[title="打开阅读器继续阅读"]').first().click()
    await poll(
      page,
      () => {
        const canvas = document.querySelector('[data-rd-page="1"] canvas[data-painted="1"]')
        return canvas !== null ? true : null
      },
      undefined,
      { message: 'E01 non-diagnostic page painted', timeout: 30000 },
    )
    await page.waitForTimeout(350)
    const silent = await page.evaluate(() => {
      const snapshot = window.__RD_TEST__?.snapshot()
      return {
        diagEvents: snapshot?.diagEvents ?? [],
        diagnosticCalls:
          snapshot?.logs.filter((log) => log.method === 'diagnostics.record').length ?? -1,
        errors: snapshot?.errors ?? [],
      }
    })
    assert.deepEqual(silent.diagEvents, [])
    assert.equal(silent.diagnosticCalls, 0, 'no diagnostics.record RPC is sent while off')
    assert.deepEqual(silent.errors, [])
    console.log('[E01] diagnostics off: diagnostic calls=0 events=0')
  })
})

test('L01: reader tag/status and progress saves stay vault.get-free and returning to library queries fresh state', async () => {
  await withPage('l01-reader-save-vault-free', async (page) => {
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.goto(`${origin}/workbench.html?d03=1`, { waitUntil: 'domcontentloaded' })
    await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        return snapshot?.ready === true &&
          document.getElementById('lib-row-fixture-paper') !== null &&
          document.querySelector('button[title="打开阅读器继续阅读"]') !== null
          ? true
          : null
      },
      undefined,
      { message: 'L01 Workbench library ready', timeout: 15000 },
    )
    const baseline = await page.evaluate(() => {
      window.__RD_TEST__.setNoteMetaState('fixture-paper', {
        tags: ['orig'],
        status: '在读',
        lastPage: 1,
      })
      const snapshot = window.__RD_TEST__.snapshot()
      return {
        vaultGets: snapshot.logs.filter((log) => log.method === 'vault.get').length,
        libraryQueries: snapshot.logs.filter((log) => log.method === 'library.query').length,
      }
    })
    await page.locator('button[title="打开阅读器继续阅读"]').first().click()
    await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        const metaLog = snapshot?.logs.find(
          (log) => log.method === 'note.meta.get' && log.finishedAt !== undefined,
        )
        return document.querySelector('[data-rd-reader-back]') !== null &&
          document.querySelector('[data-rd-page="1"] canvas[data-painted="1"]') !== null &&
          metaLog !== undefined
          ? true
          : null
      },
      undefined,
      { message: 'L01 reader loaded note metadata and painted page 1', timeout: 30000 },
    )
    await page.locator('button[title="笔记与摘要、只读笔记预览"]').click()
    await page.getByRole('menuitem', { name: '展开笔记与摘要', exact: true }).click()
    const panel = page.locator('[data-rd-tools-panel-body]')
    await panel.waitFor({ state: 'visible', timeout: 5000 })
    const tagsInput = panel.locator('input[placeholder="逗号分隔，最多 5 个"]')
    await panel.locator('select').selectOption('已读')
    await tagsInput.fill('orig, l01-saved')
    await panel.getByRole('button', { name: '保存标签和状态', exact: true }).click()
    const saved = await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        const update = snapshot?.logs
          .filter((log) => log.method === 'paper.properties.update')
          .at(-1)
        if (update === undefined || update.finishedAt === undefined) return null
        const meta = window.__RD_TEST__.noteMetaSnapshot('fixture-paper')
        if (!meta.tags.includes('l01-saved') || meta.status !== '已读') return null
        const body = document.querySelector('[data-rd-tools-panel-body]')
        const text = body?.innerText ?? ''
        if (!text.includes('已保存标签和状态')) return null
        const input = body.querySelector('input[placeholder="逗号分隔，最多 5 个"]')
        const select = body.querySelector('select')
        return {
          meta,
          text,
          tagsValue: input instanceof HTMLInputElement ? input.value : null,
          statusValue: select instanceof HTMLSelectElement ? select.value : null,
          updateOk: update.ok,
          vaultGets: snapshot.logs.filter((log) => log.method === 'vault.get').length,
          errors: snapshot.errors,
        }
      },
      undefined,
      { message: 'L01 tag/status save succeeds visibly without vault.get', timeout: 8000 },
    )
    assert.deepEqual(saved.meta.tags, ['orig', 'l01-saved'])
    assert.equal(saved.meta.status, '已读')
    assert.equal(saved.updateOk, true)
    assert.ok(saved.text.includes('已保存标签和状态'))
    assert.ok(saved.tagsValue?.includes('l01-saved'), 'saved tag stays visible in the tags input')
    assert.equal(saved.statusValue, '已读', 'saved reading status stays selected')
    assert.equal(saved.vaultGets, baseline.vaultGets, 'metadata save never calls vault.get')
    assert.equal(saved.vaultGets, 0)
    assert.deepEqual(saved.errors, [])

    // Scroll to page 2: the debounced progress save must not rescan the vault.
    await scrollR01To(page, 2, 0)
    const progressed = await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        const lastPageLog = snapshot?.logs
          .filter((log) => log.method === 'paper.lastPage.set')
          .at(-1)
        if (lastPageLog === undefined || lastPageLog.finishedAt === undefined) return null
        const meta = window.__RD_TEST__.noteMetaSnapshot('fixture-paper')
        if (meta.lastPage !== 2) return null
        const body = document.querySelector('[data-rd-tools-panel-body]')
        return {
          meta,
          text: body?.innerText ?? '',
          statusValue: body?.querySelector('select')?.value ?? null,
          lastPageOk: lastPageLog.ok,
          vaultGets: snapshot.logs.filter((log) => log.method === 'vault.get').length,
          errors: snapshot.errors,
        }
      },
      undefined,
      { message: 'L01 progress save completes without vault.get', timeout: 8000 },
    )
    assert.equal(progressed.meta.lastPage, 2)
    assert.equal(progressed.meta.status, '已读')
    assert.ok(progressed.meta.tags.includes('l01-saved'))
    assert.equal(progressed.statusValue, '已读')
    assert.ok(progressed.text.includes('已保存标签和状态'))
    assert.equal(progressed.lastPageOk, true)
    assert.equal(progressed.vaultGets, 0, 'progress save never calls vault.get')
    assert.deepEqual(progressed.errors, [])

    await page.locator('[data-rd-tools-close]').click()
    await page.locator('[data-rd-reader-back]').click()
    const returned = await poll(
      page,
      (baselineQueries) => {
        const snapshot = window.__RD_TEST__?.snapshot()
        if (document.querySelector('[data-rd-view="library"]') === null) return null
        if (document.getElementById('lib-row-fixture-paper') === null) return null
        const libraryQueries = snapshot.logs.filter((log) => log.method === 'library.query').length
        if (libraryQueries <= baselineQueries) return null
        const row = document.getElementById('lib-row-fixture-paper')
        const rowText = row?.innerText ?? ''
        if (!rowText.includes('已读') || !rowText.includes('上次第 2 / 2 页')) return null
        const sidebarText = Array.from(
          document.querySelectorAll('aside[aria-label="筛选与工作清单"]'),
        )
          .map((node) => node.innerText)
          .join('\n')
        if (!sidebarText.includes('l01-saved')) return null
        return {
          libraryQueries,
          vaultGets: snapshot.logs.filter((log) => log.method === 'vault.get').length,
          view: document.querySelector('[data-rd-view]')?.getAttribute('data-rd-view') ?? null,
          rowText,
          sidebarText,
          errors: snapshot.errors,
        }
      },
      baseline.libraryQueries,
      { message: 'L01 returned to library with fresh library.query', timeout: 10000 },
    )
    assert.equal(returned.view, 'library')
    assert.ok(returned.libraryQueries > baseline.libraryQueries)
    assert.equal(returned.vaultGets, 0, 'neither reader saves nor returning triggers vault.get')
    assert.ok(returned.rowText.includes('已读'), 'returned row shows the saved reading status')
    assert.ok(
      returned.rowText.includes('上次第 2 / 2 页'),
      'returned row shows the saved reading progress',
    )
    assert.ok(
      returned.sidebarText.includes('l01-saved'),
      'returned library tag facets reflect the saved tag, not static seed data',
    )
    assert.deepEqual(returned.errors, [])
    console.log(
      `[L01] tags/status/progress saved; vault.get=${returned.vaultGets} throughout; library.query ${baseline.libraryQueries}→${returned.libraryQueries}; row="${returned.rowText.replace(/\s+/g, ' ')}"; savedTagVisible=${returned.sidebarText.includes('l01-saved')}`,
    )
  })
})
test('L01: empty vault shows the real empty state with one query and zero detail/PDF requests', async () => {
  await withPage('l01-empty-vault', async (page) => {
    await page.goto(`${origin}/workbench.html?empty=1&delay=library.query:260`, {
      waitUntil: 'domcontentloaded',
    })
    const seen = await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!snapshot?.ready) return null
        const query = snapshot.logs.find((log) => log.method === 'library.query')
        if (!query || query.finishedAt === undefined || !query.ok) return null
        const text = document.body.innerText
        if (!text.includes('论文库还是空的')) return null
        return {
          logs: snapshot.logs,
          text,
          errors: snapshot.errors,
          rows: document.querySelectorAll('[id^="lib-row-"]').length,
        }
      },
      undefined,
      { message: 'L01 empty vault rendered', timeout: 10000 },
    )
    const count = (method) => seen.logs.filter((log) => log.method === method).length
    assert.equal(count('library.query'), 1, 'empty startup sends exactly one primary query')
    assert.equal(count('library.detail'), 0, 'empty vault has no detail request')
    assert.equal(count('vault.get'), 0, 'empty startup does not rescan via vault.get')
    assert.equal(count('library.page'), 0, 'empty startup never uses legacy library.page')
    for (const method of ['paper.open', 'paper.page', 'paper.pdfChunk']) {
      assert.equal(count(method), 0, `empty vault sends no ${method}`)
    }
    assert.equal(seen.rows, 0, 'no paper row is rendered')
    assert.ok(seen.text.includes('导入 PDF 开始整理论文。'), 'empty-state hint is visible')
    assert.deepEqual(seen.errors, [], 'no in-page runtime errors')
    console.log(
      `[L01-empty] library.query=${count('library.query')} detail=${count('library.detail')} vault.get=${count('vault.get')} library.page=${count('library.page')} rows=${seen.rows}`,
    )
  })
})
test('L01: offline startup shows bridge and library failures, manual bridge retry recovers and reloads once', async () => {
  await withPage('l01-offline-recovery', async (page) => {
    await page.goto(`${origin}/workbench.html?offline=1`, { waitUntil: 'domcontentloaded' })
    await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        const retry = document.querySelector('[data-rd-bridge-retry="1"]')
        if (!snapshot?.ready || retry === null) return null
        const text = document.body.innerText
        if (!text.includes('插件桥接不可用') || !text.includes('模拟连接不可用')) return null
        if (!text.includes('读取论文库失败')) return null
        const section = retry.closest('section')
        if (section === null || getComputedStyle(section).display === 'none') return null
        return {
          logs: snapshot.logs,
          errors: snapshot.errors,
          text,
        }
      },
      undefined,
      { message: 'L01 offline errors and manual retry are visible', timeout: 10000 },
    )
    const offline = await page.evaluate(() => window.__RD_TEST__.snapshot())
    assert.equal(offline.connectionOnline, false)
    assert.equal(
      offline.logs.filter((log) => log.method === 'library.query').length,
      0,
      'offline transport rejects before a host RPC is issued',
    )
    // Staying offline must not cause an automatic retry storm.
    await page.waitForTimeout(300)
    assert.equal(
      (await page.evaluate(() => window.__RD_TEST__.snapshot())).logs.length,
      0,
      'no background ping/query storm while disconnected',
    )
    await page.evaluate(() => window.__RD_TEST__.setConnectionOnline(true))
    await page.locator('[data-rd-bridge-retry="1"]').click()
    const recovered = await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!snapshot?.ready) return null
        if (document.querySelector('[data-rd-bridge-retry="1"]') !== null) return null
        const text = document.body.innerText
        if (!text.includes('A Reproducible Reading Fixture')) return null
        if (text.includes('读取论文库失败') || text.includes('插件桥接不可用')) return null
        const query = snapshot.logs.find((log) => log.method === 'library.query')
        if (!query || query.finishedAt === undefined || !query.ok) return null
        return {
          logs: snapshot.logs,
          errors: snapshot.errors,
          text,
          rows: document.querySelectorAll('[id^="lib-row-"]').length,
        }
      },
      undefined,
      { message: 'L01 bridge retry recovered bridge and library automatically', timeout: 10000 },
    )
    const count = (method) => recovered.logs.filter((log) => log.method === method).length
    assert.equal(count('ping'), 1, 'manual bridge retry performs exactly one ping')
    assert.equal(count('library.query'), 1, 'recovered library mount sends one primary query')
    assert.equal(count('library.detail'), 1, 'recovered library loads the selected detail once')
    assert.equal(count('vault.get'), 0)
    assert.equal(count('library.page'), 0)
    assert.equal(count('paper.open'), 0)
    assert.equal(recovered.rows, 1)
    assert.deepEqual(recovered.errors, [])
    await page.waitForTimeout(250)
    const settled = await page.evaluate(() => window.__RD_TEST__.snapshot())
    assert.equal(
      settled.logs.filter((log) => log.method === 'library.query').length,
      1,
      'recovery does not start a query loop',
    )
    console.log(
      `[L01-offline] offlineLogs=${offline.logs.length} → ping=${count('ping')} library.query=${count('library.query')} detail=${count('library.detail')} vault.get=${count('vault.get')} rows=${recovered.rows}`,
    )
  })
})
test('L01: a transient library.query failure keeps cached rows and manual Retry restores without legacy scans', async () => {
  await withPage('l01-query-failure-retry', async (page) => {
    await page.goto(`${origin}/workbench.html`, { waitUntil: 'domcontentloaded' })
    await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        const query = snapshot?.logs.find((log) => log.method === 'library.query')
        if (!snapshot?.ready || document.getElementById('lib-row-fixture-paper') === null)
          return null
        if (!query || query.finishedAt === undefined || !query.ok) return null
        if (!document.body.innerText.includes('A Reproducible Reading Fixture')) return null
        return true
      },
      undefined,
      { message: 'L01 baseline library ready', timeout: 15000 },
    )
    const before = await page.evaluate(() => window.__RD_TEST__.snapshot())
    assert.equal(before.logs.filter((log) => log.method === 'library.query').length, 1)
    await page.evaluate(() => {
      window.__RD_TEST__.queue('library.query', null, [
        {
          delay: 30,
          value: {
            __rdQueuedError: true,
            error: { code: 'ERR_INTERNAL', message: '模拟查询暂时失败' },
          },
        },
      ])
    })
    await page.locator('button[title="重新读取当前知识库的磁盘内容"]').click()
    const failed = await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        const queries = snapshot?.logs.filter((log) => log.method === 'library.query') ?? []
        if (queries.length !== 2) return null
        const last = queries[1]
        if (!last || last.finishedAt === undefined || last.ok !== false) return null
        const text = document.body.innerText
        if (!text.includes('读取论文库失败：模拟查询暂时失败（仍显示上次成功读取的内容）')) {
          return null
        }
        return { logs: snapshot.logs, text, errors: snapshot.errors }
      },
      undefined,
      { message: 'L01 failed refresh keeps rows and shows error banner', timeout: 10000 },
    )
    assert.ok(failed.text.includes(TITLE), 'cached paper remains visible after failed query')
    assert.equal(await page.locator('#lib-row-fixture-paper').count(), 1)
    assert.equal(
      await page.locator('[data-rd-bridge-retry="1"]').count(),
      0,
      'bridge stays healthy',
    )
    await page.waitForTimeout(300)
    const idle = await page.evaluate(() => window.__RD_TEST__.snapshot())
    assert.equal(
      idle.logs.filter((log) => log.method === 'library.query').length,
      2,
      'query failure does not auto-retry in a loop',
    )
    await page.locator('button.lib-btn-danger', { hasText: '重试' }).click()
    const retried = await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        const queries = snapshot?.logs.filter((log) => log.method === 'library.query') ?? []
        if (queries.length !== 3) return null
        const last = queries[2]
        if (!last || last.finishedAt === undefined || !last.ok) return null
        const text = document.body.innerText
        if (text.includes('读取论文库失败：')) return null
        if (!text.includes('A Reproducible Reading Fixture')) return null
        return { logs: snapshot.logs, text, errors: snapshot.errors }
      },
      undefined,
      { message: 'L01 manual Retry recovers the query', timeout: 10000 },
    )
    const count = (method) => retried.logs.filter((log) => log.method === method).length
    assert.equal(count('library.query'), 3, 'one initial, one failed refresh, one manual Retry')
    assert.equal(count('library.page'), 0)
    assert.equal(count('vault.get'), 0)
    assert.equal(count('paper.open'), 0)
    assert.ok(retried.text.includes(TITLE), 'recovered rows remain available')
    assert.deepEqual(retried.errors, [])
    console.log(
      `[L01-query-retry] library.query=${count('library.query')} failedKeptRows=true manualRetryOk=true vault.get=${count('vault.get')} library.page=${count('library.page')}`,
    )
  })
})
test('L01: delayed PDF module prewarm and reader open share one load and one chunk without scans', async () => {
  await withPage('l01-pdf-open-warm', async (page) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    // Cover three prewarm timings. With loaderDelay 120 the renderer is ready
    // before open; 450/900 keep the shared import in flight when the reader is
    // opened. The 120 ms idle neighbour timer can legitimately issue one
    // background page-2 request before the test observes the first canvas on a
    // slower machine, so wait for that settled state and assert its exact
    // identity/count instead of racing "paper.page === 0" against it.
    for (const loaderDelay of [120, 450, 900]) {
      await page.goto(`${origin}/workbench.html?loaderDelay=${loaderDelay}`, {
        waitUntil: 'domcontentloaded',
      })
      const warm = await poll(
        page,
        () => {
          const snapshot = window.__RD_TEST__?.snapshot()
          if (!snapshot?.ready || snapshot.pdfModuleLoads !== 1) return null
          if (document.querySelector('button[title="打开阅读器继续阅读"]') === null) return null
          const query = snapshot.logs.find((log) => log.method === 'library.query')
          if (!query || query.finishedAt === undefined || !query.ok) return null
          return { logs: snapshot.logs, pdfModuleLoads: snapshot.pdfModuleLoads }
        },
        undefined,
        {
          message: `L01 idle PDF renderer prewarm started (loaderDelay=${loaderDelay})`,
          timeout: 10000,
        },
      )
      const beforeOpen = warm.logs.length
      await page.locator('button[title="打开阅读器继续阅读"]').first().click()
      const opened = await poll(
        page,
        () => {
          const snapshot = window.__RD_TEST__?.snapshot()
          if (!snapshot?.ready || snapshot.pdfModuleLoads !== 1) return null
          if (document.querySelector('[data-rd-page="1"] canvas[data-painted="1"]') === null)
            return null
          const openLog = snapshot.logs.find((log) => log.method === 'paper.open')
          if (!openLog || openLog.finishedAt === undefined || !openLog.ok) return null
          return {
            logs: snapshot.logs,
            errors: snapshot.errors,
            pdfModuleLoads: snapshot.pdfModuleLoads,
          }
        },
        undefined,
        {
          message: `L01 reader opened after shared PDF renderer load (loaderDelay=${loaderDelay})`,
          timeout: 30000,
        },
      )
      // The idle scheduler may prefetch the adjacent page after 120 ms, before
      // or after the canvas-painted poll above. Wait until its request has
      // settled so every timing yields the same observable request set.
      const settled = await poll(
        page,
        () => {
          const snapshot = window.__RD_TEST__?.snapshot()
          if (!snapshot) return null
          const neighbor = snapshot.logs.find(
            (log) =>
              log.method === 'paper.page' &&
              log.payload.page === 2 &&
              log.finishedAt !== undefined &&
              log.ok === true,
          )
          if (!neighbor) return null
          return {
            logs: snapshot.logs,
            errors: snapshot.errors,
            pdfModuleLoads: snapshot.pdfModuleLoads,
          }
        },
        undefined,
        {
          message: `L01 idle neighbor page-2 prefetch settled (loaderDelay=${loaderDelay})`,
          timeout: 5000,
        },
      )
      const openLogs = settled.logs.slice(beforeOpen)
      const count = (method) => openLogs.filter((log) => log.method === method).length
      const pageRequests = openLogs.filter((log) => log.method === 'paper.page')
      const pageRequestSummary = pageRequests.map((log) => ({
        id: log.payload.id,
        page: log.payload.page,
        ok: log.ok,
        finished: log.finishedAt !== undefined,
      }))
      assert.equal(
        opened.pdfModuleLoads,
        1,
        `prewarm and first read share one renderer module load (loaderDelay=${loaderDelay})`,
      )
      assert.equal(settled.pdfModuleLoads, 1)
      assert.equal(count('paper.open'), 1, 'opening sends one paper.open')
      assert.equal(count('paper.lastPage.get'), 1, 'opening reads saved progress once')
      assert.equal(count('paper.pdfChunk'), 1, 'the small fixture PDF is read in one chunk')
      assert.deepEqual(
        pageRequestSummary,
        [{ id: 'fixture-paper', page: 2, ok: true, finished: true }],
        'first page uses the paper.open payload; only one idle neighbor page-2 prefetch is issued',
      )
      assert.equal(
        openLogs.filter((log) => log.method === 'paper.page' && log.payload.page === 1).length,
        0,
        'the opened first page is never re-requested after cache hit',
      )
      assert.equal(count('paper.lastPage.set'), 0, 'opening does not write progress')
      assert.equal(count('library.query'), 0, 'opening does not re-query the library')
      assert.equal(count('vault.get'), 0, 'opening does not use vault.get')
      assert.equal(count('library.page'), 0, 'opening does not use legacy library.page')
      const openEntry = openLogs.find((log) => log.method === 'paper.open')
      assert.equal(openEntry.payload.id, 'fixture-paper')
      assert.ok(
        openLogs.filter((log) => log.method === 'paper.pdfChunk').every((log) => log.ok === true),
        'no PDF chunk failed or restarted',
      )
      assert.deepEqual(opened.errors, [])
      assert.deepEqual(settled.errors, [])
      console.log(
        `[L01-pdf-open] loaderDelay=${loaderDelay} pdfModuleLoads=${settled.pdfModuleLoads} paper.open=${count('paper.open')} lastPage.get=${count('paper.lastPage.get')} pdfChunk=${count('paper.pdfChunk')} page1RPC=0 neighborPage2=${count('paper.page')} library.query=${count('library.query')} vault.get=${count('vault.get')}`,
      )
    }
  })
})
test('L01: warm library remount keeps cached rows with one validation query and no legacy scans', async () => {
  await withPage('l01-warm-remount', async (page) => {
    await page.goto(`${origin}/library.html`, { waitUntil: 'domcontentloaded' })
    const loaded = await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.rows < 50) return null
        if (snapshot.queryCalls.length < 1) return null
        const last = snapshot.queryCalls[snapshot.queryCalls.length - 1]
        if (!last?.finished) return null
        return {
          queries: snapshot.queryCalls.length,
          rows: snapshot.rows,
          logs: snapshot.logs,
        }
      },
      undefined,
      { message: 'L01 library cold load complete', timeout: 10000 },
    )
    assert.equal(loaded.queries, 1, 'cold library load sends one primary query')
    assert.equal(
      loaded.logs.filter((log) => log.method === 'vault.get' || log.method === 'library.page')
        .length,
      0,
      'cold library load avoids legacy scans',
    )
    await page.evaluate(() => window.__RD_LIB_TEST__.unmount())
    await poll(page, () => document.getElementById('lib-paper-list') === null, undefined, {
      message: 'L01 warm library unmounted',
      timeout: 5000,
    })
    await page.evaluate(() => window.__RD_LIB_TEST__.mount())
    const warm = await poll(
      page,
      (expected) => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.rows < 50) return null
        if (snapshot.queryCalls.length !== expected + 1) return null
        const last = snapshot.queryCalls[snapshot.queryCalls.length - 1]
        if (!last?.finished) return null
        if (!document.body.innerText.includes('Fixture Paper 120')) return null
        return {
          queries: snapshot.queryCalls.length,
          rows: snapshot.rows,
          last,
          logs: snapshot.logs,
          errors: snapshot.errors,
        }
      },
      loaded.queries,
      { message: 'L01 warm remount validated once', timeout: 10000 },
    )
    assert.equal(warm.queries, 2, 'warm remount performs exactly one range validation query')
    assert.equal(warm.rows, loaded.rows, 'all previously loaded rows are restored')
    assert.equal(warm.last.payload.cursor, undefined, 'validation asks for the first range')
    assert.equal(
      warm.logs.filter((log) => log.method === 'vault.get' || log.method === 'library.page').length,
      0,
      'warm remount does not rescan through legacy routes',
    )
    assert.deepEqual(warm.errors, [])
    console.log(
      `[L01-warm] rows=${warm.rows} library.query=${loaded.queries}→${warm.queries} validationLimit=${warm.last.payload.limit} legacyScans=0`,
    )
  })
})
test('E01: Workbench bilingual translation shares one requestId from click through extract/canvas to rAF-confirmed first-visible', async () => {
  await withPage('e01-translation-visible-stages', async (page) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(`${origin}/workbench.html?diag=1&delay=translate.attempt:350`, {
      waitUntil: 'domcontentloaded',
    })
    await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        return snapshot?.ready === true &&
          document.getElementById('lib-row-fixture-paper') !== null &&
          document.querySelector('button[title="打开阅读器继续阅读"]') !== null
          ? true
          : null
      },
      undefined,
      { message: 'E01 translation diagnostic Workbench library ready', timeout: 15000 },
    )
    await page.locator('button[title="打开阅读器继续阅读"]').first().click()
    await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        const canvas = document.querySelector('[data-rd-page="1"] canvas[data-painted="1"]')
        const readingDone = snapshot?.diagEvents.some(
          (event) => event.event === 'page-attempt' && event.stage === 'first-visible',
        )
        return canvas !== null && readingDone === true ? true : null
      },
      undefined,
      { message: 'E01 reading diagnostics finished before translation toggle', timeout: 30000 },
    )
    await page.evaluate(() => {
      const snapshot = window.__RD_TEST__?.snapshot()
      const trace = {
        frames: 0,
        zhFrame: null,
        firstVisibleFrame: null,
        baseline: snapshot?.diagEvents.length ?? 0,
        atFirstVisible: null,
        stop: false,
      }
      window.__E01_TRANSLATION_TRACE__ = trace
      const visibleZh = () => {
        const pane = document.querySelector('[data-rd-scroll-root="page"]')
        const paneRect = pane instanceof HTMLElement ? pane.getBoundingClientRect() : null
        const top = paneRect === null ? 0 : Math.max(paneRect.top, 0)
        const bottom =
          paneRect === null ? window.innerHeight : Math.min(paneRect.bottom, window.innerHeight)
        const left = paneRect === null ? 0 : paneRect.left
        const right = paneRect === null ? window.innerWidth : paneRect.right
        const blocks = [
          ...document.querySelectorAll('[data-rd-page="1"] [data-rd-flow-item] [data-rd-zh="1"]'),
        ]
        let visibleCount = 0
        let firstRect = null
        for (const block of blocks) {
          if (!(block instanceof HTMLElement)) continue
          if ((block.textContent ?? '').trim().length === 0) continue
          const style = getComputedStyle(block)
          if (style.display === 'none' || style.visibility === 'hidden') continue
          const rect = block.getBoundingClientRect()
          if (
            rect.width > 0 &&
            rect.height > 0 &&
            rect.bottom > top &&
            rect.top < bottom &&
            rect.right > left &&
            rect.left < right
          ) {
            visibleCount += 1
            firstRect ??= {
              top: Math.round(rect.top * 10) / 10,
              bottom: Math.round(rect.bottom * 10) / 10,
              width: Math.round(rect.width * 10) / 10,
              height: Math.round(rect.height * 10) / 10,
            }
          }
        }
        const sourceCanvas = document.querySelector('[data-rd-page="1"] canvas')
        return {
          visibleZhBlocks: visibleCount,
          firstRect,
          sourceCanvasPainted:
            sourceCanvas instanceof HTMLCanvasElement && sourceCanvas.dataset.painted === '1',
          viewport: { top, bottom },
        }
      }
      const step = () => {
        if (trace.stop === true) return
        trace.frames += 1
        const zh = visibleZh()
        if (trace.zhFrame === null && zh.visibleZhBlocks > 0) trace.zhFrame = trace.frames
        const events = window.__RD_TEST__?.snapshot().diagEvents ?? []
        const firstVisible = events
          .slice(trace.baseline)
          .find((event) => event.event === 'page-attempt' && event.stage === 'first-visible')
        if (trace.firstVisibleFrame === null && firstVisible !== undefined) {
          trace.firstVisibleFrame = trace.frames
          trace.atFirstVisible = { ...zh, elapsedMs: firstVisible.elapsedMs }
        }
        window.requestAnimationFrame(step)
      }
      window.requestAnimationFrame(step)
    })

    await page.getByRole('button', { name: '中英对照', exact: true }).click()
    const observed = await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        const trace = window.__E01_TRANSLATION_TRACE__
        if (!snapshot || !trace || trace.firstVisibleFrame === null) return null
        const events = snapshot.diagEvents.slice(trace.baseline)
        const firstVisible = events.find(
          (event) => event.event === 'page-attempt' && event.stage === 'first-visible',
        )
        if (firstVisible?.requestId === undefined) return null
        const rpcCalls = snapshot.logs.filter((log) => log.method === 'translate.attempt')
        if (rpcCalls.length === 0 || rpcCalls.some((log) => log.finishedAt === undefined))
          return null
        return {
          batch: snapshot.diagEvents.filter((event) => event.requestId === firstVisible.requestId),
          requestId: firstVisible.requestId,
          trace: {
            frames: trace.frames,
            zhFrame: trace.zhFrame,
            firstVisibleFrame: trace.firstVisibleFrame,
            atFirstVisible: trace.atFirstVisible,
          },
          rpcCalls: rpcCalls.map((log) => ({ id: log.payload.requestId, ok: log.ok })),
          errors: snapshot.errors,
        }
      },
      undefined,
      { message: 'E01 translation click/extract/canvas/first-visible observed', timeout: 30000 },
    )
    await page.evaluate(() => {
      window.__E01_TRANSLATION_TRACE__.stop = true
    })

    const events = observed.batch
    const stages = events.map((event) => event.stage)
    const ordered = [
      'click',
      'request-start',
      'extract-start',
      'extract-end',
      'canvas-ready',
      'layout-ready',
      'first-paint',
      'first-visible',
    ]
    for (const stage of ordered) {
      assert.ok(
        stages.includes(stage),
        `missing translation diagnostic stage ${stage}: ${stages.join('→')}`,
      )
    }
    for (let index = 1; index < ordered.length; index += 1) {
      assert.ok(
        stages.indexOf(ordered[index - 1]) < stages.indexOf(ordered[index]),
        `translation stage order ${ordered[index - 1]} before ${ordered[index]}: ${stages.join('→')}`,
      )
    }
    assert.match(
      observed.requestId,
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    )
    assert.ok(events.every((event) => event.requestId === observed.requestId))
    assert.ok(observed.rpcCalls.length > 0)
    assert.ok(
      observed.rpcCalls.every((call) => call.id === observed.requestId && call.ok === true),
      'translation RPCs carry the same random requestId as the client stages',
    )
    const byStage = Object.fromEntries(events.map((event) => [event.stage, event]))
    assert.equal(byStage.click.elapsedMs, 0)
    assert.equal(byStage['extract-start'].page, 1)
    assert.equal(byStage['extract-end'].page, 1)
    assert.equal(byStage['extract-end'].status, 'ok')
    assert.ok(byStage['extract-start'].elapsedMs >= byStage['request-start'].elapsedMs)
    assert.ok(byStage['extract-end'].elapsedMs >= byStage['extract-start'].elapsedMs)
    assert.ok(byStage['canvas-ready'].elapsedMs >= byStage['extract-end'].elapsedMs)
    assert.ok(byStage['first-paint'].elapsedMs >= byStage['layout-ready'].elapsedMs)
    assert.ok(byStage['first-visible'].elapsedMs >= byStage['first-paint'].elapsedMs)
    for (const stage of ['extract-end', 'canvas-ready', 'first-visible']) {
      assert.equal(typeof byStage[stage].durationMs, 'number')
      assert.ok(byStage[stage].durationMs >= 0)
    }
    const allowedKeys = new Set([
      'event',
      'requestId',
      'stage',
      'elapsedMs',
      'durationMs',
      'page',
      'blocks',
      'chars',
      'batch',
      'status',
      'cacheHit',
      'translatedBlocks',
      'failedBlocks',
      'missingBlocks',
      'attempt',
    ])
    for (const event of events) {
      for (const key of Object.keys(event)) {
        assert.ok(allowedKeys.has(key), `translation diagnostic only has allow-listed field ${key}`)
      }
    }
    const serialized = JSON.stringify(events)
    for (const sensitive of [
      TITLE,
      'fixture-paper',
      '/isolated/',
      '测试占位译文',
      'Reading reproducible',
    ]) {
      assert.ok(!serialized.includes(sensitive), `diagnostic events do not contain ${sensitive}`)
    }
    assert.equal(observed.trace.atFirstVisible?.sourceCanvasPainted, true)
    assert.equal(observed.trace.atFirstVisible?.visibleZhBlocks > 0, true)
    assert.ok(observed.trace.zhFrame !== null)
    assert.ok(observed.trace.firstVisibleFrame >= observed.trace.zhFrame)
    assert.deepEqual(observed.errors, [])
    console.log(
      `[E01-translation] stages=${stages.join('→')} id=${observed.requestId} zhFrame=${observed.trace.zhFrame} firstVisibleFrame=${observed.trace.firstVisibleFrame} visibleZh=${observed.trace.atFirstVisible.visibleZhBlocks} canvasPainted=${observed.trace.atFirstVisible.sourceCanvasPainted} rpc=${observed.rpcCalls.length}`,
    )

    // E01 hot remount: toggling the cached bilingual translation off/on has no
    // fresh request or model work. Old zh must not masquerade as a new
    // request-start/first-paint/first-visible or consume a toggle click.
    const beforeRemount = await page.evaluate(() => {
      const snapshot = window.__RD_TEST__.snapshot()
      return {
        diagEvents: snapshot.diagEvents.length,
        translateCalls: snapshot.logs.filter((log) => log.method === 'translate.attempt').length,
      }
    })
    await page.getByRole('button', { name: '退出对照', exact: true }).click()
    await poll(
      page,
      () =>
        document.querySelector('[data-rd-inline-view-mode="source"]') !== null &&
        document.querySelectorAll('[data-rd-zh="1"]').length === 0
          ? true
          : null,
      undefined,
      { message: 'E01 bilingual toggled back to source', timeout: 5000 },
    )
    await page.getByRole('button', { name: '中英对照', exact: true }).click()
    await poll(
      page,
      () =>
        document.querySelector('[data-rd-inline-view-mode="bilingual"]') !== null &&
        document.querySelectorAll('[data-rd-zh="1"]').length > 0
          ? true
          : null,
      undefined,
      { message: 'E01 cached bilingual translation remounted', timeout: 5000 },
    )
    await page.waitForTimeout(300)
    const afterRemount = await page.evaluate(() => {
      const snapshot = window.__RD_TEST__.snapshot()
      return {
        diagEvents: snapshot.diagEvents.length,
        translateCalls: snapshot.logs.filter((log) => log.method === 'translate.attempt').length,
        newTransitions: snapshot.diagEvents
          .slice(-20)
          .filter(
            (event) =>
              event.stage === 'request-start' ||
              event.stage === 'first-paint' ||
              event.stage === 'first-visible' ||
              event.stage === 'click',
          ).length,
        errors: snapshot.errors,
      }
    })
    assert.equal(
      afterRemount.translateCalls,
      beforeRemount.translateCalls,
      'hot cached remount sends no new translation RPC',
    )
    assert.equal(
      afterRemount.diagEvents,
      beforeRemount.diagEvents,
      'hot cached remount emits no synthetic request-start/first-paint/first-visible',
    )
    assert.deepEqual(afterRemount.errors, [])
    console.log(
      `[E01-translation-remount] events=${beforeRemount.diagEvents}→${afterRemount.diagEvents} rpc=${beforeRemount.translateCalls}→${afterRemount.translateCalls}`,
    )
  })
})

// Round 7 / L03 S4 browser replay additions. Merge before `async function main() {`
// in tests/browser/run.mjs. Requires the two small mock API hooks in
// .tmp/l03s4/entry-library-additions.patch (conflict outcome + query delay).

test('L03 S4: batch success paints only saved/unchanged rows before reload, keeps conflict/failed untouched, draft/report, and survives failed refresh', async () => {
  await withPage('l03-s4-batch-reload-failure', async (page) => {
    await openD02Library(page)
    await clickD02Row(page, 'p120')
    await poll(page, () => document.getElementById('lib-tab-properties') !== null, undefined, {
      message: 'S4 focused p120 detail ready',
      timeout: 8000,
    })
    await page.locator('#lib-tab-properties').click()
    await page.locator('#lib-prop-title').waitFor({ state: 'visible', timeout: 8000 })
    await page.locator('#lib-prop-title').fill('S4 未保存草稿标题')
    await clickD02Row(page, 'p119', ['Control'])
    await clickD02Row(page, 'p118', ['Control'])
    await clickD02Row(page, 'p117', ['Control'])
    await poll(
      page,
      () => (document.body.innerText.includes('已选 4 篇') ? true : null),
      undefined,
      { message: 'S4 selected four papers with focused draft', timeout: 8000 },
    )
    const scrollBefore = await l03ScrollList(page, 620)
    await page.evaluate(() => {
      const api = window.__RD_LIB_TEST__
      api.setBatchDelay(20)
      api.mutatePaper('p118', { status: '已读', lastPage: 7 })
      api.conflictNextBatchItem('p119', {
        code: 'ERR_VALIDATION',
        message: '模拟基线冲突',
      })
      api.failNextBatchItem('p117', { code: 'ERR_WRITE', message: '模拟写入失败' })
      api.failNextQuery(1)
    })
    const failedQueryBaseline = await page.evaluate(
      () =>
        window.__RD_LIB_TEST__.snapshot().logs.filter((entry) => entry.method === 'library.query')
          .length,
    )
    await page.getByRole('button', { name: '将所选全部标为已读', exact: true }).click()
    const failedState = await poll(
      page,
      ({ draft, scrollTop, queryBaseline }) => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot) return null
        const batch = snapshot.batchCalls.at(-1)
        if (!batch || !batch.finished || batch.payload === null) return null
        const queries = snapshot.logs.filter((entry) => entry.method === 'library.query')
        const tail = queries.at(-1)
        if (queries.length <= queryBaseline || !tail?.finished) return null
        if (!snapshot.bodyText.includes('读取论文库失败：模拟论文库读取失败')) return null
        if (!snapshot.bodyText.includes('批量操作结果')) return null
        const row = (id) => document.getElementById(`lib-row-${id}`)?.innerText ?? ''
        if (!row('p120').includes('已读') || !row('p118').includes('已读')) return null
        if (row('p119').includes('已读') || row('p117').includes('已读')) return null
        if (!row('p119').includes('待读') || !row('p117').includes('待读')) return null
        const report = [...document.querySelectorAll('[role="status"]')]
          .map((element) => element.textContent ?? '')
          .filter((text) => text.includes('批量操作结果'))
          .join('\n')
        if (!report.includes('Fixture Paper 120：已标为已读')) return null
        if (!report.includes('Fixture Paper 118：原本已是已读')) return null
        if (!report.includes('Fixture Paper 119：模拟基线冲突')) return null
        if (!report.includes('Fixture Paper 117：ERR_WRITE：模拟写入失败')) return null
        if (snapshot.rows !== 50) return null
        if (Math.abs(snapshot.scrollTop - scrollTop) > 2) return null
        return {
          snapshot,
          report,
          row120: row('p120'),
          row119: row('p119'),
          row118: row('p118'),
          row117: row('p117'),
          selectionText: document.body.innerText.includes('已选 4 篇'),
        }
      },
      { scrollTop: scrollBefore, queryBaseline: failedQueryBaseline },
      {
        message:
          'S4 accepted rows/detail updated locally amid visible report, conflict/failed untouched, draft kept, then failed reload preserved all',
        timeout: 10000,
      },
    )
    const expectedBatch = await page.evaluate(() => window.__RD_LIB_TEST__.snapshot())
    assert.deepEqual(
      expectedBatch.batchCalls.at(-1).payload.itemDeltas.map((entry) => entry.id),
      ['p120', 'p119', 'p118', 'p117'],
    )
    assert.equal(expectedBatch.batchCalls.at(-1).payload.delta, undefined)
    assert.deepEqual(
      expectedBatch.lastBatchResult.items.map((item) => item.status),
      ['saved', 'conflict', 'unchanged', 'failed'],
    )
    assert.deepEqual(
      expectedBatch.itemWrites.map((write) => write.id),
      ['p120'],
      'only the accepted changed p120 was written; conflict/failed/unchanged leave no writes',
    )
    assert.equal(expectedBatch.paperStates.p119.status, '待读')
    assert.equal(expectedBatch.paperStates.p117.status, '待读')
    assert.equal(failedState.snapshot.updateCalls, 0, 'batch does not use single-property updates')
    assert.equal(failedState.selectionText, true)
    assert.equal(failedState.snapshot.rows, 50)

    // Multi-selection intentionally replaces the detail pane with BatchPanel.
    // Returning to the single focused paper proves the accepted status reached
    // detail/form while the unsaved title draft survived the whole batch.
    await clickD02Row(page, 'p119', ['Control'])
    await clickD02Row(page, 'p118', ['Control'])
    await clickD02Row(page, 'p117', ['Control'])
    const restored = await poll(
      page,
      ({ draft }) => {
        const title = document.getElementById('lib-prop-title')
        const status = document.getElementById('lib-prop-status')
        const focused = document.getElementById('lib-row-p120')?.getAttribute('data-focused')
        if (!(title instanceof HTMLInputElement) || title.value !== draft) return null
        if (!(status instanceof HTMLSelectElement) || status.value !== '待读') return null
        if (focused !== 'true') return null
        if (!(document.getElementById('lib-row-p120')?.innerText ?? '').includes('已读'))
          return null
        return { title: title.value, statusSelect: status.value }
      },
      { draft: 'S4 未保存草稿标题' },
      {
        message:
          'S4 single-paper detail restored: row saved status kept, dirty form draft/status untouched',
        timeout: 8000,
      },
    )
    assert.deepEqual(restored, { title: 'S4 未保存草稿标题', statusSelect: '待读' })

    // A later successful refresh is authoritative again: it picks up an
    // external row edit, keeps p120 written and p119 conflict untouched.
    await page.evaluate(() => {
      window.__RD_LIB_TEST__.mutatePaper('p080', {
        title: 'S4 后续刷新外部条目',
        tags: ['external-after-failure'],
      })
      window.__RD_LIB_TEST__.setBatchDelay(0)
    })
    const retry = page.getByRole('button', { name: '重试', exact: true }).first()
    await retry.click()
    const recovered = await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot) return null
        if (snapshot.bodyText.includes('读取论文库失败')) return null
        const row050 = document.getElementById('lib-row-p080')?.innerText ?? ''
        if (!row050.includes('S4 后续刷新外部条目')) return null
        if (!snapshot.paperStates.p080.tags.includes('external-after-failure')) return null
        const row120 = document.getElementById('lib-row-p120')?.innerText ?? ''
        const row119 = document.getElementById('lib-row-p119')?.innerText ?? ''
        if (!row120.includes('已读') || row119.includes('已读')) return null
        return { row050, row120, row119, queryCalls: snapshot.queryCalls.length }
      },
      undefined,
      { message: 'S4 later successful refresh corrected external facets/row', timeout: 8000 },
    )
    assert.ok(recovered.queryCalls >= 2)
    assert.deepEqual(await page.evaluate(() => window.__RD_LIB_TEST__.snapshot().errors), [])
  })
})

test('L03 S4: shared tag batch locally updates accepted rows while delayed reload is pending, then authoritative refresh keeps report/tag', async () => {
  await withPage('l03-s4-batch-delayed-shared-tag', async (page) => {
    await openD02Library(page)
    await clickD02Row(page, 'p120')
    await poll(page, () => document.getElementById('lib-tab-properties') !== null, undefined, {
      message: 'S4 tag batch focused p120 detail ready',
      timeout: 8000,
    })
    await page.locator('#lib-tab-properties').click()
    await page.locator('#lib-prop-tags').waitFor({ state: 'visible', timeout: 8000 })
    await clickD02Row(page, 'p119', ['Control'])
    await poll(
      page,
      () => (document.body.innerText.includes('已选 2 篇') ? true : null),
      undefined,
      { message: 'S4 tag batch selected two papers', timeout: 8000 },
    )
    await page.locator('#lib-batch-tag').fill('s4-shared-tag')
    await page.evaluate(() => {
      window.__RD_LIB_TEST__.setQueryDelay(3000)
    })
    const queryCallsBefore = await page.evaluate(
      () =>
        window.__RD_LIB_TEST__.snapshot().logs.filter((entry) => entry.method === 'library.query')
          .length,
    )
    await page.getByRole('button', { name: '追加标签到所选', exact: true }).click()
    const pending = await poll(
      page,
      ({ queryBaseline }) => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot) return null
        const batch = snapshot.batchCalls.at(-1)
        if (!batch || !batch.finished || batch.payload === null) return null
        const queries = snapshot.logs.filter((entry) => entry.method === 'library.query')
        const pendingQuery = queries.at(-1)
        if (queries.length <= queryBaseline || pendingQuery?.finished !== false) return null
        if (!snapshot.bodyText.includes('批量操作结果')) return null
        const report = [...document.querySelectorAll('[role="status"]')]
          .map((element) => element.textContent ?? '')
          .filter((text) => text.includes('批量操作结果'))
          .join('\n')
        if (!report.includes('Fixture Paper 120：已追加标签')) return null
        if (!report.includes('Fixture Paper 119：已追加标签')) return null
        return {
          rows: snapshot.rows,
          queryCount: queries.length,
          report,
          pendingQueryFinished: pendingQuery.finished,
        }
      },
      { queryBaseline: queryCallsBefore },
      {
        message:
          'S4 shared add-tag report + accepted rows visible while reload query still pending',
        timeout: 8000,
      },
    )
    assert.equal(pending.rows, 50)
    assert.equal(pending.queryCount, queryCallsBefore + 1)
    assert.equal(pending.pendingQueryFinished, false)

    // Multi-selection shows BatchPanel in place of detail; return to p120 while
    // the delayed reload is still pending and inspect the accepted local state.
    await clickD02Row(page, 'p119', ['Control'])
    const localDetail = await poll(
      page,
      () => {
        const value = document.getElementById('lib-prop-tags')
        if (!(value instanceof HTMLTextAreaElement)) return null
        if (!value.value.includes('s4-shared-tag')) return null
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        const queries = snapshot?.logs.filter((entry) => entry.method === 'library.query') ?? []
        const tail = queries.at(-1)
        if (tail?.finished !== false) return null
        const focused = document.getElementById('lib-row-p120')?.getAttribute('data-focused')
        if (focused !== 'true') return null
        return { tags: value.value, pendingQueryFinished: tail.finished }
      },
      undefined,
      {
        message:
          'S4 shared add-tag locally merged focused detail/form before delayed reload finished',
        timeout: 8000,
      },
    )
    assert.equal(localDetail.tags.includes('s4-shared-tag'), true)
    assert.equal(localDetail.pendingQueryFinished, false)

    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot) return null
        const queries = snapshot.logs.filter((entry) => entry.method === 'library.query')
        const tail = queries.at(-1)
        if (!tail?.finished) return null
        if (snapshot.bodyText.includes('读取论文库失败')) return null
        if (snapshot.bodyText.includes('读取论文库失败')) return null
        const row120 = document.getElementById('lib-row-p120')?.innerText ?? ''
        const row119 = document.getElementById('lib-row-p119')?.innerText ?? ''
        if (!row120.includes('Fixture Paper 120') || !row119.includes('Fixture Paper 119')) {
          return null
        }
        const tags = document.getElementById('lib-prop-tags')
        if (!(tags instanceof HTMLTextAreaElement)) return null
        if (!tags.value.includes('s4-shared-tag')) return null
        return snapshot
      },
      undefined,
      { message: 'S4 delayed reload finished and kept accepted tags/detail', timeout: 8000 },
    )
    const done = await page.evaluate(() => window.__RD_LIB_TEST__.snapshot())
    assert.equal(done.queryCalls.length >= 2, true)
    assert.equal(done.paperStates.p120.tags.includes('s4-shared-tag'), true)
    assert.equal(done.paperStates.p119.tags.includes('s4-shared-tag'), true)
    assert.equal(done.paperStates.p118.tags.includes('s4-shared-tag'), false)
    assert.deepEqual(done.errors, [])
  })
})

async function openWorkbenchInlineForT03(page, query = '') {
  await page.goto(`${origin}/workbench.html${query}`, { waitUntil: 'domcontentloaded' })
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
}

async function toolbarView(page) {
  return await page.evaluate(() => {
    const status = document.querySelector('[data-rd-inline-status="1"]')
    return {
      label: status?.textContent ?? '',
      title: status?.getAttribute('title') ?? '',
      ariaBusy: status?.getAttribute('aria-busy') ?? null,
      stop: Boolean(document.querySelector('[data-rd-inline-stop="1"]')),
      retry: Boolean(document.querySelector('[data-rd-inline-retry="1"]')),
      retryLabel: document.querySelector('[data-rd-inline-retry="1"]')?.textContent ?? '',
      redo: Boolean(document.querySelector('[data-rd-inline-redo="1"]')),
      banner: Boolean(document.querySelector('[data-rd-retry-banner="1"]')),
      zhCount: document.querySelectorAll('[data-rd-zh="1"]').length,
      fullText: document.querySelector('[data-rd-inline-toolbar]')?.textContent ?? '',
    }
  })
}

test('workbench T03: opt-in Host waiting phases paint cache, brief and first-batch before the result', async () => {
  await withPage('workbench-t03-waiting-phases', async (page) => {
    // Keep the final real reply pending long enough to observe first-batch;
    // queued phase entries below override this base delay with 300ms.
    await openWorkbenchInlineForT03(page, '?delay=translate.attempt:400')
    await page.evaluate(() => {
      const waiting = (waitingPhase) => ({
        delay: 300,
        value: {
          page: 1,
          units: [],
          missingIds: [],
          cached: false,
          rejected: [],
          waitingPhase,
        },
      })
      window.__RD_TEST__?.queue('translate.attempt', null, [
        waiting('cache'),
        waiting('brief'),
        waiting('first-batch'),
      ])
    })
    await page.getByRole('button', { name: '中英对照', exact: true }).click()

    for (const [label, timeout] of [
      ['正在读取缓存…', 3000],
      ['正在准备简报…', 3000],
      ['正在生成首批译文…', 3000],
    ]) {
      const seen = await poll(
        page,
        (expected) => {
          const status = document.querySelector('[data-rd-inline-status="1"]')
          const text = status?.textContent ?? ''
          if (text !== expected) return null
          return {
            text,
            busy: status?.getAttribute('aria-busy'),
            stop: Boolean(document.querySelector('[data-rd-inline-stop="1"]')),
            retry: Boolean(document.querySelector('[data-rd-inline-retry="1"]')),
            redo: Boolean(document.querySelector('[data-rd-inline-redo="1"]')),
          }
        },
        label,
        { message: `waiting phase label ${label}`, timeout },
      )
      assert.equal(seen.text, label)
      assert.equal(seen.busy, 'true')
      assert.equal(seen.stop, true, 'user may stop during a waiting handshake')
      assert.equal(seen.retry, false)
      assert.equal(seen.redo, false)
    }

    const finished = await poll(
      page,
      () => {
        const status = document.querySelector('[data-rd-inline-status="1"]')
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!status || !snapshot) return null
        const label = status.textContent ?? ''
        if (!/^右页已译 (\d+)\/\1 段 · 可读中文版式$/.test(label)) return null
        const calls = snapshot.logs.filter((log) => log.method === 'translate.attempt')
        if (calls.length < 4 || calls.some((call) => call.finishedAt === undefined)) return null
        return {
          label,
          calls,
          repairCalls: snapshot.logs.filter((log) => log.method === 'translate.repair').length,
          zhCount: document.querySelectorAll('[data-rd-zh="1"]').length,
          errors: snapshot.errors,
        }
      },
      undefined,
      { message: 'waiting handshake settles into real translation', timeout: 15000 },
    )
    assert.equal(finished.zhCount, 10)
    assert.deepEqual(finished.errors, [])
    assert.deepEqual(
      finished.calls.slice(0, 4).map((call) => call.payload.acknowledgedWaitingPhase),
      [undefined, 'cache', 'brief', 'first-batch'],
    )
    assert.ok(finished.calls.every((call) => call.payload.acceptWaitingPhases === true))
    assert.ok(
      finished.calls
        .slice(0, 4)
        .every(
          (call) =>
            JSON.stringify(call.payload.units) === JSON.stringify(finished.calls[0].payload.units),
        ),
      'synthetic phases never drop or change pending batch units',
    )
    assert.equal(finished.repairCalls, 0)
  })
})

test('workbench T03: ERR_MODEL_AUTH shows fixed safe copy and removes all blind retry controls', async () => {
  await withPage('workbench-t03-auth-fixed', async (page) => {
    await openWorkbenchInlineForT03(page)
    await page.evaluate(() => {
      window.__RD_TEST__?.queue('translate.attempt', null, [
        {
          delay: 80,
          value: {
            __rdQueuedError: true,
            error: {
              code: 'ERR_MODEL_AUTH',
              message: 'provider raw auth detail secret sk-live-never-show',
            },
          },
        },
      ])
    })
    await page.getByRole('button', { name: '中英对照', exact: true }).click()
    const failed = await poll(
      page,
      () => {
        const status = document.querySelector('[data-rd-inline-status="1"]')
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!status || !snapshot) return null
        const label = status.textContent ?? ''
        if (!label.includes('翻译模型鉴权或配置有误')) return null
        const calls = snapshot.logs.filter((log) => log.method === 'translate.attempt')
        if (calls.length !== 1 || calls[0].finishedAt === undefined) return null
        return {
          view: {
            label,
            title: status.getAttribute('title') ?? '',
            ariaBusy: status.getAttribute('aria-busy'),
            stop: Boolean(document.querySelector('[data-rd-inline-stop="1"]')),
            retry: Boolean(document.querySelector('[data-rd-inline-retry="1"]')),
            redo: Boolean(document.querySelector('[data-rd-inline-redo="1"]')),
            banner: Boolean(document.querySelector('[data-rd-retry-banner="1"]')),
            fullText: document.querySelector('[data-rd-inline-toolbar]')?.textContent ?? '',
            zhCount: document.querySelectorAll('[data-rd-zh="1"]').length,
          },
          calls,
        }
      },
      undefined,
      { message: 'fixed auth notice', timeout: 5000 },
    )
    assert.match(failed.view.label, /翻译模型鉴权或配置有误/)
    assert.equal(failed.view.ariaBusy, null)
    assert.equal(failed.view.stop, false)
    assert.equal(failed.view.retry, false)
    assert.equal(failed.view.redo, false)
    assert.equal(failed.view.banner, false)
    assert.equal(failed.view.zhCount, 0)
    assert.ok(!failed.view.label.includes('secret'))
    assert.ok(!failed.view.title.includes('secret'))
    assert.ok(!failed.view.title.includes('provider raw'))
    assert.ok(!failed.view.fullText.includes('正在'))
    assert.equal(failed.calls[0].ok, false)
    assert.equal(failed.calls[0].errorCode, 'ERR_MODEL_AUTH')

    // No automatic retry after settling.
    await page.waitForTimeout(500)
    const callsAfter = await page.evaluate(
      () =>
        window.__RD_TEST__.snapshot().logs.filter((log) => log.method === 'translate.attempt')
          .length,
    )
    assert.equal(callsAfter, 1)
  })
})

test('workbench T03: a failed second batch keeps accepted blocks and refills only missing units', async () => {
  await withPage('workbench-t03-partial-refill', async (page) => {
    await openWorkbenchInlineForT03(page)
    await page.evaluate(() => {
      window.__RD_TEST__?.queue('translate.attempt', null, [
        { delay: 80, value: { __rdDefault: true } },
        {
          delay: 80,
          value: {
            __rdQueuedError: true,
            error: { code: 'ERR_MODEL_TIMEOUT', message: '模拟首批后续会话超时' },
          },
        },
      ])
    })
    await page.getByRole('button', { name: '中英对照', exact: true }).click()
    const partial = await poll(
      page,
      () => {
        const status = document.querySelector('[data-rd-inline-status="1"]')
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!status || !snapshot) return null
        const label = status.textContent ?? ''
        const match = /^已保留 (\d+) 段 · 还有 (\d+) 段$/.exec(label)
        if (!match) return null
        const calls = snapshot.logs.filter((log) => log.method === 'translate.attempt')
        if (calls.length !== 2 || calls.some((call) => call.finishedAt === undefined)) return null
        return {
          label,
          kept: Number(match[1]),
          remaining: Number(match[2]),
          busy: status.getAttribute('aria-busy'),
          retry: Boolean(document.querySelector('[data-rd-inline-retry="1"]')),
          retryLabel: document.querySelector('[data-rd-inline-retry="1"]')?.textContent ?? '',
          zhCount: document.querySelectorAll('[data-rd-zh="1"]').length,
          firstUnits: calls[0].payload.units.map((unit) => unit.id),
          calls,
        }
      },
      undefined,
      { message: 'partial failure keeps accepted blocks', timeout: 10000 },
    )
    assert.ok(partial.kept > 0)
    assert.ok(partial.remaining > 0)
    assert.equal(partial.kept + partial.remaining, 10)
    assert.equal(partial.busy, null)
    assert.equal(partial.retry, true)
    assert.equal(partial.retryLabel, `补译剩余 ${partial.remaining} 段`)
    assert.equal(partial.zhCount, partial.kept)
    assert.equal(partial.calls[1].ok, false)
    assert.equal(partial.calls[1].errorCode, 'ERR_MODEL_TIMEOUT')
    assert.ok(
      !partial.calls[0].payload.units.some((unit) =>
        partial.calls[1].payload.units.some((other) => other.id === unit.id),
      ),
    )

    await page.locator('[data-rd-inline-retry="1"]').click()
    const recovered = await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        const label = document.querySelector('[data-rd-inline-status="1"]')?.textContent ?? ''
        if (!snapshot || !/^右页已译 (\d+)\/\1 段 · 可读中文版式$/.test(label)) return null
        const calls = snapshot.logs.filter((log) => log.method === 'translate.attempt')
        if (calls.length !== 3 || calls.some((call) => call.finishedAt === undefined)) return null
        return {
          calls,
          zhCount: document.querySelectorAll('[data-rd-zh="1"]').length,
          errors: snapshot.errors,
        }
      },
      undefined,
      { message: 'refill completes only missing units', timeout: 10000 },
    )
    assert.equal(recovered.zhCount, 10)
    assert.deepEqual(recovered.errors, [])
    const refillUnits = recovered.calls[2].payload.units
    assert.equal(refillUnits.length, partial.remaining)
    assert.ok(refillUnits.every((unit) => !partial.firstUnits.includes(unit.id)))
  })
})

test('workbench T03: failed redo keeps the old draft, shows 重译失败, and retries explicitly', async () => {
  await withPage('workbench-t03-redo-failure', async (page) => {
    await openWorkbenchInlineForT03(page)
    await page.getByRole('button', { name: '中英对照', exact: true }).click()
    await poll(
      page,
      () => {
        const label = document.querySelector('[data-rd-inline-status="1"]')?.textContent ?? ''
        const snapshot = window.__RD_TEST__?.snapshot()
        return (
          /^右页已译 (\d+)\/\1 段 · 可读中文版式$/.test(label) &&
          snapshot?.logs
            .filter((log) => log.method === 'translate.attempt')
            .every((call) => call.finishedAt !== undefined)
        )
      },
      undefined,
      { message: 'initial translation complete', timeout: 15000 },
    )
    const before = await page.evaluate(() => ({
      texts: Array.from(document.querySelectorAll('[data-rd-zh="1"]')).map(
        (node) => node.textContent ?? '',
      ),
      calls: window.__RD_TEST__.snapshot().logs.filter((log) => log.method === 'translate.attempt')
        .length,
    }))
    assert.equal(before.texts.length, 10)

    await page.evaluate(() => {
      window.__RD_TEST__?.queue('translate.attempt', null, [
        {
          delay: 80,
          value: {
            __rdQueuedError: true,
            error: { code: 'ERR_MODEL_RATE_LIMIT', message: '模拟限流：重译失败' },
          },
        },
      ])
    })
    await page.locator('[data-rd-inline-redo="1"]').click()
    const failed = await poll(
      page,
      () => {
        const status = document.querySelector('[data-rd-inline-status="1"]')
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!status || !snapshot) return null
        const label = status.textContent ?? ''
        if (!label.startsWith('重译失败 · 已保留旧稿 10/10 段')) return null
        const calls = snapshot.logs.filter((log) => log.method === 'translate.attempt')
        if (calls[calls.length - 1].finishedAt === undefined) return null
        return {
          label,
          title: status.getAttribute('title') ?? '',
          busy: status.getAttribute('aria-busy'),
          stop: Boolean(document.querySelector('[data-rd-inline-stop="1"]')),
          retry: Boolean(document.querySelector('[data-rd-inline-retry="1"]')),
          retryLabel: document.querySelector('[data-rd-inline-retry="1"]')?.textContent ?? '',
          redo: Boolean(document.querySelector('[data-rd-inline-redo="1"]')),
          texts: Array.from(document.querySelectorAll('[data-rd-zh="1"]')).map(
            (node) => node.textContent ?? '',
          ),
          calls,
        }
      },
      undefined,
      { message: 'failed redo preserves old draft', timeout: 5000 },
    )
    assert.equal(failed.busy, null)
    assert.equal(failed.stop, false)
    assert.equal(failed.redo, false)
    assert.equal(failed.retry, true)
    assert.equal(failed.retryLabel, '重试重译')
    assert.deepEqual(failed.texts, before.texts)
    assert.equal(failed.title, '模拟限流：重译失败')
    assert.equal(failed.calls[failed.calls.length - 1].ok, false)
    assert.equal(failed.calls[failed.calls.length - 1].errorCode, 'ERR_MODEL_RATE_LIMIT')

    await page.locator('[data-rd-inline-retry="1"]').click()
    const recovered = await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        const label = document.querySelector('[data-rd-inline-status="1"]')?.textContent ?? ''
        if (!snapshot || !/^右页已译 (\d+)\/\1 段 · 可读中文版式$/.test(label)) return null
        const calls = snapshot.logs.filter((log) => log.method === 'translate.attempt')
        if (calls.some((call) => call.finishedAt === undefined)) return null
        return {
          zhCount: document.querySelectorAll('[data-rd-zh="1"]').length,
          retryButton: Boolean(document.querySelector('[data-rd-inline-retry="1"]')),
          errors: snapshot.errors,
        }
      },
      undefined,
      { message: 'explicit retry of failed redo completes', timeout: 15000 },
    )
    assert.equal(recovered.zhCount, 10)
    assert.equal(recovered.retryButton, false)
    assert.deepEqual(recovered.errors, [])
  })
})

test('T03: selection auth failure shows fixed notice without retry or raw provider text', async () => {
  await withPage('t03-selection-auth-fixed', async (page) => {
    await t09OpenTranslatableWorkbench(page, 't03-selection-auth')
    const picked = await t09PickSelectionPhrases(page)
    assert.ok(picked !== null, 'two translatable selection phrases exist')
    await page.evaluate(() => {
      window.__RD_TEST__?.queue('translate.selection', null, [
        {
          delay: 40,
          value: {
            __rdQueuedError: true,
            error: {
              code: 'ERR_MODEL_AUTH',
              message: 'provider raw auth detail secret sk-live-never-show',
            },
          },
        },
      ])
    })
    assert.equal(await t09SelectPhrase(page, picked.a), picked.a)
    await page.locator('[data-rd-selection-action="translate"]').click()
    const result = await poll(
      page,
      () => {
        const popover = document.querySelector('[data-rd-popover="1"]')
        const text = popover?.textContent ?? ''
        if (!text.includes('翻译模型鉴权或配置有误')) return null
        const log = window.__RD_TEST__
          ?.snapshot()
          .logs.find(
            (entry) => entry.method === 'translate.selection' && entry.finishedAt !== undefined,
          )
        if (!log || log.errorCode !== 'ERR_MODEL_AUTH') return null
        return {
          text,
          retry: document.querySelectorAll('[data-rd-popover-retry="1"]').length,
          errors: window.__RD_TEST__?.snapshot().errors ?? [],
        }
      },
      undefined,
      { message: 'T03 selection auth failure fixed notice', timeout: 5000 },
    )
    assert.ok(!result.text.includes('provider raw auth detail'))
    assert.ok(!result.text.includes('sk-live-never-show'))
    assert.equal(result.retry, 0, 'non-retryable auth error hides popover retry')
    assert.deepEqual(result.errors, [])
  })
})

test('workbench T03: forced refresh consumes real waiting phases and finishes without looping', async () => {
  await withPage('workbench-t03-redo-waiting', async (page) => {
    await openWorkbenchInlineForT03(page, '?delay=translate.attempt:180')
    await page.getByRole('button', { name: '中英对照', exact: true }).click()
    await poll(
      page,
      () => {
        const label = document.querySelector('[data-rd-inline-status="1"]')?.textContent ?? ''
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!snapshot || !/^右页已译 (\d+)\/\1 段 · 可读中文版式$/.test(label)) return null
        const calls = snapshot.logs.filter((log) => log.method === 'translate.attempt')
        if (calls.length === 0 || calls.some((call) => call.finishedAt === undefined)) return null
        return true
      },
      undefined,
      { message: 'initial translation complete before refresh', timeout: 15000 },
    )
    const allIds = await page.evaluate(() =>
      window.__RD_TEST__
        .snapshot()
        .logs.filter((log) => log.method === 'translate.attempt')
        .flatMap((log) => log.payload.units.map((unit) => unit.id)),
    )
    await page.evaluate((ids) => {
      const waiting = (waitingPhase) => ({
        delay: 180,
        value: {
          page: 1,
          units: [],
          missingIds: ids,
          cached: false,
          rejected: [],
          waitingPhase,
        },
      })
      window.__RD_TEST__.queue('translate.attempt', null, [
        waiting('cache'),
        waiting('brief'),
        waiting('first-batch'),
        { delay: 180, value: { __rdDefault: true } },
      ])
    }, allIds)
    await page.locator('[data-rd-inline-redo="1"]').click()
    const observed = await poll(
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
          busy: status.getAttribute('aria-busy'),
          stop: Boolean(document.querySelector('[data-rd-inline-stop="1"]')),
          retry: Boolean(document.querySelector('[data-rd-inline-retry="1"]')),
          redo: Boolean(document.querySelector('[data-rd-inline-redo="1"]')),
          zhCount: document.querySelectorAll('[data-rd-zh="1"]').length,
          errors: snapshot.errors,
        }
      },
      undefined,
      { message: 'forced refresh with waiting phases completes', timeout: 15000 },
    )
    assert.match(observed.label, /^右页已译 10\/10 段/)
    assert.equal(observed.busy, null)
    assert.equal(observed.stop, false)
    assert.equal(observed.retry, false)
    assert.equal(observed.redo, true)
    assert.equal(observed.zhCount, 10)
    assert.deepEqual(observed.errors, [])
    const acks = observed.calls.map((call) => call.payload.acknowledgedWaitingPhase)
    assert.deepEqual(acks.slice(-5), [undefined, 'cache', 'brief', 'first-batch', undefined])
    assert.ok(
      observed.calls.slice(-5).every((call) => call.payload.force === true),
      'all forced refresh calls carry force:true',
    )
    const total = observed.calls.length
    await page.waitForTimeout(500)
    const callsAfter = await page.evaluate(
      () =>
        window.__RD_TEST__.snapshot().logs.filter((log) => log.method === 'translate.attempt')
          .length,
    )
    assert.equal(callsAfter, total, 'refresh does not keep resending after completion')
  })
})

test('R01: focus, AI dock and exit keep the page-2 reading anchor without drift', async () => {
  await withPage('r01-focus-ai-anchor', async (page) => {
    await openR01Reader(page)
    await scrollR01To(page, 2, 0.2)
    await waitR01AtPage(page, 2)
    await waitR01PagePainted(page, 2)
    await page.waitForTimeout(160)
    const measurePane = async (selector) =>
      await page.evaluate(
        ({ selector }) => {
          const scroller = document.querySelector(selector)
          const wrapper =
            selector === '[data-rd-scroll-root="focus"]'
              ? document.querySelector('[data-rd-scroll-root="focus"] [data-rd-page="2"]')
              : document.querySelector('[data-rd-page="2"]')
          if (!(scroller instanceof HTMLElement) || !(wrapper instanceof HTMLElement)) return null
          const rect = wrapper.getBoundingClientRect()
          const px = scroller.getBoundingClientRect().top + 8 - rect.top
          const jump =
            document.querySelector('[data-rd-page-jump="1"]')?.textContent ??
            document.querySelector('[data-rd-reader-status]')?.textContent ??
            ''
          return {
            offset: px / Math.max(1, rect.height),
            px,
            height: rect.height,
            scrollTop: scroller.scrollTop,
            currentPage: Number((jump.match(/第\s*(\d+)\s*\//) ?? [])[1] ?? 0),
          }
        },
        { selector },
      )
    const baseline = await measurePane('[data-rd-scroll-root="page"]')
    assert.equal(baseline.currentPage, 2)
    assert.ok(baseline.scrollTop > 200, 'starts deep inside page 2')

    await page
      .locator('[data-rd-reader-topbar="reader"]')
      .getByRole('button', { name: '专注阅读', exact: true })
      .click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-reader-topbar="focus"]') !== null ? true : null),
      undefined,
      { message: 'focus reader opens', timeout: 5000 },
    )
    await page.waitForTimeout(850)
    const focused = await measurePane('[data-rd-scroll-root="focus"]')
    assert.ok(focused !== null, 'focus page geometry exists')
    assert.equal(focused.currentPage, 2)
    assert.ok(
      Math.abs(focused.offset - baseline.offset) <= 0.025,
      `focus transition keeps page-2 anchor (${baseline.offset.toFixed(4)} → ${focused.offset.toFixed(4)})`,
    )

    await page
      .locator('[data-rd-reader-topbar="focus"]')
      .getByRole('button', { name: '问 AI', exact: true })
      .click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-chat="1"]') !== null ? true : null),
      undefined,
      { message: 'AI opens in focus', timeout: 5000 },
    )
    await page.waitForTimeout(850)
    const withAi = await measurePane('[data-rd-scroll-root="focus"]')
    assert.ok(withAi !== null)
    assert.equal(withAi.currentPage, 2)
    assert.ok(
      Math.abs(withAi.offset - baseline.offset) <= 0.025,
      `focus AI open keeps page-2 anchor (${baseline.offset.toFixed(4)} → ${withAi.offset.toFixed(4)})`,
    )

    await page
      .locator('[data-rd-reader-topbar="focus"]')
      .getByRole('button', { name: '关闭 AI', exact: true })
      .click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-chat="1"]') === null ? true : null),
      undefined,
      { message: 'AI closes in focus', timeout: 5000 },
    )
    await page.waitForTimeout(850)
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
      { message: 'focus exits back to normal reader', timeout: 5000 },
    )
    await page.waitForTimeout(850)
    const normal = await measurePane('[data-rd-scroll-root="page"]')
    assert.ok(normal !== null)
    assert.equal(normal.currentPage, 2)
    assert.ok(
      Math.abs(normal.offset - baseline.offset) <= 0.025,
      `focus exit keeps page-2 anchor (${baseline.offset.toFixed(4)} → ${normal.offset.toFixed(4)})`,
    )
    assert.deepEqual(await page.evaluate(() => window.__RD_TEST__.snapshot().errors), [])
    console.log(
      `[R01-focus-ai] offset=${baseline.offset.toFixed(4)}→focus ${focused.offset.toFixed(4)} AI ${withAi.offset.toFixed(4)} back ${normal.offset.toFixed(4)}`,
    )
  })
})

test('R02: T03 waiting, redo failure, retry and non-retryable auth stay operable on the last page at depth', async () => {
  await withPage('r02-t03-depth-status', async (page) => {
    await openR01Reader(page)
    await scrollR01To(page, 2, 0.2)
    await waitR01AtPage(page, 2)
    await waitR01PagePainted(page, 2)
    await page.waitForTimeout(150)
    await page.evaluate(() => {
      const waiting = (phase, delay) => ({
        delay,
        value: {
          page: 2,
          units: [],
          missingIds: [],
          cached: false,
          rejected: [],
          waitingPhase: phase,
        },
      })
      window.__RD_TEST__.queue('translate.attempt', null, [
        waiting('cache', 280),
        waiting('brief', 280),
        waiting('first-batch', 280),
        { delay: 100, value: { __rdDefault: true } },
      ])
    })
    await page
      .locator('[data-rd-reader-topbar="reader"]')
      .getByRole('button', { name: '中英对照', exact: true })
      .click()

    const readStatus = async () =>
      await page.evaluate(() => {
        const bar = document.querySelector('[data-rd-reader-topbar="reader"]')
        const toolbar = bar?.querySelector('[data-rd-inline-toolbar="reader"]')
        const status = toolbar?.querySelector('[data-rd-inline-status]')
        const stop = toolbar?.querySelector('[data-rd-inline-stop]')
        const retry = toolbar?.querySelector('[data-rd-inline-retry]')
        const redo = toolbar?.querySelector('[data-rd-inline-redo]')
        const rect = (node) => {
          if (!(node instanceof HTMLElement)) return null
          const r = node.getBoundingClientRect()
          return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }
        }
        return {
          label: status?.textContent ?? '',
          title: status?.getAttribute('title') ?? '',
          value: status?.getAttribute('title') ?? '',
          bar: rect(bar),
          toolbar: rect(toolbar),
          status: rect(status),
          stop: rect(stop),
          retry: rect(retry),
          redo: rect(redo),
          stopText: stop?.textContent ?? '',
          retryText: retry?.textContent ?? '',
          scrollTop: document.querySelector('[data-rd-scroll-root="page"]')?.scrollTop ?? 0,
          currentPageText: document.querySelector('[data-rd-page-jump="1"]')?.textContent ?? '',
          zhCount: document.querySelectorAll('[data-rd-zh="1"]').length,
          zhTexts: [...document.querySelectorAll('[data-rd-zh="1"]')].map(
            (node) => node.textContent ?? '',
          ),
        }
      })
    const insideViewportBar = (view, box) => {
      assert.ok(box !== null, `missing ${view.label} geometry`)
      assert.ok(view.bar !== null, 'sticky reader bar exists')
      assert.ok(
        view.bar.top >= 0 &&
          view.bar.bottom > 0 &&
          view.bar.bottom <= 1000 &&
          view.bar.left >= 0 &&
          view.bar.right <= 1440,
        `sticky reader bar itself stays inside the viewport (${JSON.stringify(view.bar)})`,
      )
      assert.ok(
        box.top >= view.bar.top - 1 && box.bottom <= Math.min(view.bar.bottom + 1, 1000),
        `${view.label} control stays inside sticky bar/viewport`,
      )
      assert.ok(box.left >= 0 && box.right <= 1440, 'control is horizontally within viewport')
    }

    const waitingViews = []
    for (const label of ['正在读取缓存…', '正在准备简报…', '正在生成首批译文…']) {
      const seen = await poll(
        page,
        (expected) => {
          const status = document.querySelector(
            '[data-rd-reader-topbar="reader"] [data-rd-inline-status]',
          )
          return (status?.textContent ?? '') === expected ? true : null
        },
        label,
        { message: `R02 deep waiting label ${label}`, timeout: 4000 },
      )
      assert.equal(seen, true)
      const view = await readStatus()
      assert.equal(view.label, label)
      assert.ok(view.scrollTop > 200, 'still deep in the last page')
      assert.match(view.currentPageText, /第 2 \/ 2 页/)
      insideViewportBar(view, view.toolbar)
      insideViewportBar(view, view.status)
      assert.ok(view.stop !== null, 'stop remains available during waiting phase')
      insideViewportBar(view, view.stop)
      waitingViews.push(view)
    }

    const complete = await poll(
      page,
      () => {
        const status = document.querySelector(
          '[data-rd-reader-topbar="reader"] [data-rd-inline-status]',
        )
        if (!/^右页已译 (\d+)\/\1 段/.test(status?.textContent ?? '')) return null
        return document.querySelectorAll('[data-rd-zh="1"]').length > 0 ? true : null
      },
      undefined,
      { message: 'R02 deep translation completes after waiting phases', timeout: 8000 },
    )
    assert.equal(complete, true)
    const done = await readStatus()
    insideViewportBar(done, done.toolbar)
    insideViewportBar(done, done.status)
    assert.ok(done.redo !== null, 'redo is available at depth')
    insideViewportBar(done, done.redo)
    assert.match(done.currentPageText, /第 2 \/ 2 页/)
    const deepScrollTop = done.scrollTop
    const zhBeforeRedo = done.zhTexts
    assert.ok(
      zhBeforeRedo.length > 0 && zhBeforeRedo.every((text) => text.trim().length > 0),
      'completed translation has nonempty Chinese text before redo',
    )

    await page.evaluate(() => {
      window.__RD_TEST__.queue('translate.attempt', null, [
        {
          delay: 60,
          value: {
            __rdQueuedError: true,
            error: { code: 'ERR_MODEL_RATE_LIMIT', message: '限流：深页重译失败' },
          },
        },
        { delay: 60, value: { __rdDefault: true } },
      ])
    })
    await page.locator('[data-rd-reader-topbar="reader"] [data-rd-inline-redo]').click()
    const redoFailed = await poll(
      page,
      () => {
        const status = document.querySelector(
          '[data-rd-reader-topbar="reader"] [data-rd-inline-status]',
        )
        if (!(status?.textContent ?? '').startsWith('重译失败 · 已保留旧稿')) return null
        return document.querySelector('[data-rd-inline-retry]') !== null ? true : null
      },
      undefined,
      { message: 'R02 deep redo failure keeps old draft and retry', timeout: 6000 },
    )
    assert.equal(redoFailed, true)
    const failed = await readStatus()
    insideViewportBar(failed, failed.toolbar)
    insideViewportBar(failed, failed.status)
    assert.ok(failed.retry !== null, 'retry is visible at depth after redo failure')
    insideViewportBar(failed, failed.retry)
    assert.match(failed.retryText, /重试重译/)
    assert.ok(
      Math.abs(failed.scrollTop - deepScrollTop) <= 2,
      `redo click stays at the deep scroll position (${deepScrollTop} → ${failed.scrollTop})`,
    )
    assert.match(failed.currentPageText, /第 2 \/ 2 页/)
    assert.deepEqual(
      failed.zhTexts,
      zhBeforeRedo,
      'redo failure keeps the exact prior Chinese draft text visible',
    )
    await page.locator('[data-rd-reader-topbar="reader"] [data-rd-inline-retry]').click()
    const recovered = await poll(
      page,
      () => {
        const status = document.querySelector(
          '[data-rd-reader-topbar="reader"] [data-rd-inline-status]',
        )
        return /^右页已译 (\d+)\/\1 段/.test(status?.textContent ?? '') ? true : null
      },
      undefined,
      { message: 'R02 deep retry recovers', timeout: 8000 },
    )
    assert.equal(recovered, true)
    const recoveredView = await readStatus()
    insideViewportBar(recoveredView, recoveredView.toolbar)
    insideViewportBar(recoveredView, recoveredView.redo)
    assert.ok(
      Math.abs(recoveredView.scrollTop - deepScrollTop) <= 2,
      `retry click stays at the deep scroll position (${deepScrollTop} → ${recoveredView.scrollTop})`,
    )
    assert.match(recoveredView.currentPageText, /第 2 \/ 2 页/)
    assert.ok(
      recoveredView.zhTexts.length > 0 &&
        recoveredView.zhTexts.every((text) => text.trim().length > 0),
      'retry recovery renders nonempty Chinese text',
    )
    const zhBeforeAuth = recoveredView.zhTexts

    await page.evaluate(() => {
      window.__RD_TEST__.queue('translate.attempt', null, [
        {
          delay: 50,
          value: {
            __rdQueuedError: true,
            error: {
              code: 'ERR_MODEL_AUTH',
              message: 'provider raw auth secret deep-page-never-show',
            },
          },
        },
      ])
    })
    await page.locator('[data-rd-reader-topbar="reader"] [data-rd-inline-redo]').click()
    const auth = await poll(
      page,
      () => {
        const status = document.querySelector(
          '[data-rd-reader-topbar="reader"] [data-rd-inline-status]',
        )
        return (status?.textContent ?? '').includes('翻译模型鉴权或配置有误') ? true : null
      },
      undefined,
      { message: 'R02 deep auth notice appears', timeout: 6000 },
    )
    assert.equal(auth, true)
    const authView = await readStatus()
    insideViewportBar(authView, authView.toolbar)
    insideViewportBar(authView, authView.status)
    assert.ok(!authView.label.includes('deep-page-never-show'))
    assert.ok(!authView.title.includes('deep-page-never-show'))
    assert.equal(authView.stop, null)
    assert.equal(authView.retry, null)
    assert.equal(authView.redo, null)
    assert.ok(
      authView.zhCount > 0,
      'previous completion remains readable after non-retryable auth failure',
    )
    assert.ok(
      Math.abs(authView.scrollTop - deepScrollTop) <= 2,
      `auth failure click stays at the deep scroll position (${deepScrollTop} → ${authView.scrollTop})`,
    )
    assert.match(authView.currentPageText, /第 2 \/ 2 页/)
    assert.deepEqual(
      authView.zhTexts,
      zhBeforeAuth,
      'non-retryable auth failure keeps the exact prior Chinese draft text visible',
    )
    assert.deepEqual(await page.evaluate(() => window.__RD_TEST__.snapshot().errors), [])
    console.log(
      `[R02-depth-status] scrollTop=${deepScrollTop.toFixed(0)}→${failed.scrollTop.toFixed(0)}→${recoveredView.scrollTop.toFixed(0)}→${authView.scrollTop.toFixed(0)} waiting=${waitingViews.map((view) => view.label).join('→')} redoRetry=ok oldZhPreserved=1 authControlsHidden=ok`,
    )
  })
})

test('R02: Escape closes menu then AI one layer at a time at depth; fixed menu stays inside the viewport', async () => {
  await withPage('r02-escape-layer-menu', async (page) => {
    await openR01Reader(page)
    await scrollR01To(page, 2, 0.2)
    await waitR01AtPage(page, 2)
    await waitR01PagePainted(page, 2)
    await page.waitForTimeout(150)
    const before = await measureR01Anchor(page, 2)
    await page
      .locator('[data-rd-reader-topbar="reader"]')
      .getByRole('button', { name: '问 AI', exact: true })
      .click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-chat="1"]') !== null ? true : null),
      undefined,
      { message: 'AI dock opens at depth', timeout: 5000 },
    )
    await page.waitForTimeout(850)
    const afterAiOpen = await measureR01Anchor(page, 2)
    assert.equal(afterAiOpen.currentPage, 2)
    assert.ok(
      Math.abs(afterAiOpen.offset - before.offset) <= 0.025,
      `opening AI at depth keeps page-2 anchor (${before.offset.toFixed(4)} → ${afterAiOpen.offset.toFixed(4)})`,
    )
    await page.locator('button[title="笔记与摘要、只读笔记预览"]').click()
    const menu = page.locator('[role="menu"][aria-label="笔记与摘要"]')
    await menu.waitFor({ state: 'visible', timeout: 3000 })
    const menuGeometry = await page.evaluate(() => {
      const menuNode = document.querySelector('[role="menu"][aria-label="笔记与摘要"]')
      const bar = document.querySelector('[data-rd-reader-topbar="reader"]')
      if (!(menuNode instanceof HTMLElement) || !(bar instanceof HTMLElement)) return null
      const m = menuNode.getBoundingClientRect()
      const b = bar.getBoundingClientRect()
      return {
        top: m.top,
        bottom: m.bottom,
        left: m.left,
        right: m.right,
        barTop: b.top,
        barBottom: b.bottom,
        barLeft: b.left,
        barRight: b.right,
        style: getComputedStyle(menuNode).position,
        items: [...menuNode.querySelectorAll('[role="menuitem"]')].map(
          (item) => item.textContent ?? '',
        ),
      }
    })
    assert.ok(menuGeometry !== null)
    assert.equal(menuGeometry.style, 'fixed', 'R06 fixed menu remains fixed under R02')
    assert.ok(
      menuGeometry.barTop >= 0 &&
        menuGeometry.barBottom > 0 &&
        menuGeometry.barBottom <= 1000 &&
        menuGeometry.barLeft >= 0 &&
        menuGeometry.barRight <= 1440,
      `sticky bar itself stays inside the viewport (${JSON.stringify(menuGeometry)})`,
    )
    assert.ok(
      menuGeometry.top >= menuGeometry.barBottom - 2,
      'menu docks below sticky bar, not above the first screen',
    )
    assert.ok(
      menuGeometry.top >= 0 && menuGeometry.bottom <= 1000,
      'fixed menu top/bottom stay inside viewport',
    )
    assert.ok(menuGeometry.left >= 0 && menuGeometry.right <= 1440)
    assert.ok(menuGeometry.items.some((item) => item.includes('展开笔记与摘要')))

    await page.keyboard.press('Escape')
    await poll(
      page,
      () =>
        document.querySelector('[role="menu"][aria-label="笔记与摘要"]') === null &&
        document.querySelector('[data-rd-chat="1"]') !== null
          ? true
          : null,
      undefined,
      { message: 'first Escape closes only the reader menu, AI stays open', timeout: 3000 },
    )
    const afterMenu = await measureR01Anchor(page, 2)
    assert.equal(afterMenu.currentPage, 2)
    assert.ok(
      Math.abs(afterMenu.offset - before.offset) <= 0.02,
      `closing fixed menu leaves page-2 anchor (${before.offset.toFixed(4)} → ${afterMenu.offset.toFixed(4)})`,
    )
    await page.keyboard.press('Escape')
    await poll(
      page,
      () => (document.querySelector('[data-rd-chat="1"]') === null ? true : null),
      undefined,
      { message: 'second Escape closes AI dock', timeout: 5000 },
    )
    await page.waitForTimeout(850)
    const afterAi = await measureR01Anchor(page, 2)
    assert.equal(afterAi.currentPage, 2)
    assert.ok(
      Math.abs(afterAi.offset - before.offset) <= 0.025,
      `Esc closing AI keeps page-2 anchor (${before.offset.toFixed(4)} → ${afterAi.offset.toFixed(4)})`,
    )
    assert.deepEqual(await page.evaluate(() => window.__RD_TEST__.snapshot().errors), [])
    console.log(
      `[R02-escape] menuTop=${menuGeometry.top.toFixed(0)} barBottom=${menuGeometry.barBottom.toFixed(0)} menuClosedKeepsAi=1 aiClosedBySecondEsc=1 anchor=${before.offset.toFixed(3)}→${afterAi.offset.toFixed(3)}`,
    )
  })
})
test('E01: redo and retry button clicks start new diagnostic attempts at click time without fake first-visible', async () => {
  await withPage('e01-redo-retry-click', async (page) => {
    await openR01Reader(page, '?diag=1&delay=translate.attempt:120')
    await page
      .locator('[data-rd-reader-topbar="reader"]')
      .getByRole('button', { name: '中英对照', exact: true })
      .click()
    const initial = await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!snapshot) return null
        const events = snapshot.diagEvents ?? []
        const firstVisible = [...events]
          .reverse()
          .find(
            (event) =>
              event.event === 'page-attempt' &&
              event.page === 1 &&
              event.stage === 'first-visible' &&
              typeof event.requestId === 'string',
          )
        const label = document.querySelector('[data-rd-inline-status="1"]')?.textContent ?? ''
        if (!firstVisible || !/^右页已译 \d+\/\d+ 段/.test(label)) return null
        const calls = snapshot.logs.filter((log) => log.method === 'translate.attempt')
        if (calls.length === 0 || calls.some((call) => call.finishedAt === undefined)) return null
        return { requestId: firstVisible.requestId, count: events.length, calls: calls.length }
      },
      undefined,
      { message: 'E01 initial inline attempt first-visible before redo/retry', timeout: 20000 },
    )
    const initialStages = await page.evaluate(
      (requestId) =>
        (window.__RD_TEST__.snapshot().diagEvents ?? [])
          .filter((event) => event.requestId === requestId)
          .map((event) => event.stage),
      initial.requestId,
    )
    for (const stage of ['click', 'request-start', 'first-visible']) {
      assert.ok(
        initialStages.includes(stage),
        `initial attempt has ${stage}: ${initialStages.join('→')}`,
      )
    }
    assert.equal(
      initialStages.filter((stage) => stage === 'click').length,
      1,
      'initial attempt has exactly one click origin',
    )

    await page.evaluate(() => {
      window.__E01_REDO_CLICKS__ = []
      document.addEventListener(
        'pointerdown',
        (event) => {
          const target =
            event.target instanceof Element
              ? event.target.closest(
                  '[data-rd-inline-redo], [data-rd-inline-retry], [data-rd-retry-missing]',
                )
              : null
          if (target === null) return
          window.__E01_REDO_CLICKS__.push({
            kind: target.hasAttribute('data-rd-inline-redo')
              ? 'redo'
              : target.hasAttribute('data-rd-retry-missing')
                ? 'banner'
                : 'retry',
            at: Date.now(),
          })
        },
        true,
      )
      window.__RD_TEST__.queue('translate.attempt', null, [
        {
          delay: 80,
          value: {
            __rdQueuedError: true,
            error: { code: 'ERR_MODEL_RATE_LIMIT', message: '限流：重译失败保留旧稿' },
          },
        },
        { delay: 150, value: { __rdDefault: true } },
      ])
    })
    const baselineRedo = await page.evaluate(
      () => (window.__RD_TEST__.snapshot().diagEvents ?? []).length,
    )
    await page.locator('[data-rd-inline-redo="1"]').click()
    await poll(
      page,
      (minCalls) => {
        const label = document.querySelector('[data-rd-inline-status="1"]')?.textContent ?? ''
        const calls = window.__RD_TEST__
          ?.snapshot()
          .logs.filter((log) => log.method === 'translate.attempt')
        const labelFailed = label.startsWith('重译失败 · 已保留旧稿')
        return labelFailed &&
          calls !== undefined &&
          calls.length >= minCalls &&
          calls.every((call) => call.finishedAt !== undefined)
          ? true
          : null
      },
      initial.calls + 1,
      { message: 'E01 redo failure settles', timeout: 8000 },
    )
    await page.waitForTimeout(180)
    const afterRedo = await page.evaluate(
      ({ baseline }) => {
        const snapshot = window.__RD_TEST__.snapshot()
        const events = (snapshot.diagEvents ?? []).slice(baseline)
        const click = events.find((event) => event.stage === 'click')
        return {
          events,
          requestId: click?.requestId,
          rpcIds: snapshot.logs
            .filter((log) => log.method === 'translate.attempt')
            .map((log) => log.payload.requestId)
            .filter((id) => typeof id === 'string'),
          clicks: window.__E01_REDO_CLICKS__,
          zhCount: document.querySelectorAll('[data-rd-zh="1"]').length,
          wallNow: Date.now(),
        }
      },
      { baseline: baselineRedo },
    )
    const redoClick = afterRedo.events.find((event) => event.stage === 'click')
    assert.ok(redoClick !== undefined, 'redo attempt reports a click stage')
    assert.notEqual(afterRedo.requestId, initial.requestId, 'redo gets a new attempt requestId')
    const redoBatch = afterRedo.events.filter((event) => event.requestId === afterRedo.requestId)
    const redoStages = redoBatch.map((event) => event.stage)
    assert.ok(
      redoStages.includes('request-start'),
      `redo has request-start: ${redoStages.join('→')}`,
    )
    assert.ok(
      redoStages.indexOf('click') < redoStages.indexOf('request-start'),
      `redo click precedes request-start: ${redoStages.join('→')}`,
    )
    assert.equal(
      redoStages.filter((stage) => stage === 'click').length,
      1,
      'redo attempt emits exactly one click origin',
    )
    assert.equal(redoBatch.find((event) => event.stage === 'click')?.elapsedMs, 0)
    assert.ok(
      redoBatch.some((event) => event.stage === 'page-end' && event.status === 'failed'),
      `redo failure closes its own attempt: ${redoStages.join('→')}`,
    )
    assert.ok(
      !redoStages.includes('first-visible') && !redoStages.includes('first-paint'),
      `redo failure must not report old draft as freshly painted/visible: ${redoStages.join('→')}`,
    )
    assert.ok(
      afterRedo.rpcIds.includes(afterRedo.requestId),
      'redo failed RPC carries the same redo requestId',
    )
    assert.equal(afterRedo.clicks.at(-1)?.kind, 'redo')
    assert.ok(afterRedo.zhCount > 0, 'old Chinese draft stays rendered after redo failure')

    const baselineRetry = await page.evaluate(
      () => (window.__RD_TEST__.snapshot().diagEvents ?? []).length,
    )
    await page.locator('[data-rd-inline-retry="1"]').click()
    await poll(
      page,
      (minCalls) => {
        const label = document.querySelector('[data-rd-inline-status="1"]')?.textContent ?? ''
        const calls = window.__RD_TEST__
          ?.snapshot()
          .logs.filter((log) => log.method === 'translate.attempt')
        return /^右页已译 \d+\/\d+ 段/.test(label) &&
          calls !== undefined &&
          calls.length >= minCalls &&
          calls.every((call) => call.finishedAt !== undefined)
          ? true
          : null
      },
      initial.calls + 2,
      { message: 'E01 retry click succeeds', timeout: 10000 },
    )
    await page.waitForTimeout(180)
    const afterRetry = await page.evaluate(
      ({ baseline }) => {
        const snapshot = window.__RD_TEST__.snapshot()
        const events = (snapshot.diagEvents ?? []).slice(baseline)
        const click = events.find((event) => event.stage === 'click')
        return {
          events,
          requestId: click?.requestId,
          rpcIds: snapshot.logs
            .filter((log) => log.method === 'translate.attempt')
            .map((log) => log.payload.requestId)
            .filter((id) => typeof id === 'string'),
          clicks: window.__E01_REDO_CLICKS__,
          errors: snapshot.errors,
          wallNow: Date.now(),
        }
      },
      { baseline: baselineRetry },
    )
    const retryClick = afterRetry.events.find((event) => event.stage === 'click')
    assert.ok(retryClick !== undefined, 'retry attempt reports a click stage')
    assert.notEqual(afterRetry.requestId, initial.requestId)
    assert.notEqual(afterRetry.requestId, afterRedo.requestId)
    const retryBatch = afterRetry.events.filter((event) => event.requestId === afterRetry.requestId)
    const retryStages = retryBatch.map((event) => event.stage)
    assert.ok(
      retryStages.includes('request-start'),
      `retry has request-start: ${retryStages.join('→')}`,
    )
    assert.ok(
      retryStages.indexOf('click') < retryStages.indexOf('request-start'),
      `retry click precedes request-start: ${retryStages.join('→')}`,
    )
    assert.equal(retryBatch.find((event) => event.stage === 'click')?.elapsedMs, 0)
    assert.ok(
      retryStages.some((stage) => stage === 'page-end'),
      `retry closes its own attempt: ${retryStages.join('→')}`,
    )
    assert.ok(
      !retryStages.includes('first-visible') && !retryStages.includes('first-paint'),
      `retry with old draft visible must not fake first-visible: ${retryStages.join('→')}`,
    )
    assert.ok(
      afterRetry.rpcIds.includes(afterRetry.requestId),
      'retry RPC carries the same retry requestId',
    )
    assert.equal(afterRetry.clicks.at(-1)?.kind, 'retry')
    assert.deepEqual(afterRetry.errors, [])

    // The in-flow retry banner's real click goes through the same click-origin
    // capture instead of a synthetic request-time timestamp.
    await page.evaluate(() => {
      window.__RD_TEST__.queue('translate.attempt', null, [
        {
          delay: 60,
          value: {
            __rdQueuedError: true,
            error: { code: 'ERR_MODEL_RATE_LIMIT', message: '限流：页内重试入口' },
          },
        },
        { delay: 140, value: { __rdDefault: true } },
      ])
    })
    await page.locator('[data-rd-inline-redo="1"]').click()
    await poll(
      page,
      (minCalls) => {
        const label = document.querySelector('[data-rd-inline-status="1"]')?.textContent ?? ''
        const calls = window.__RD_TEST__
          ?.snapshot()
          .logs.filter((log) => log.method === 'translate.attempt')
        return label.startsWith('重译失败 · 已保留旧稿') &&
          calls !== undefined &&
          calls.length >= minCalls &&
          calls.every((call) => call.finishedAt !== undefined) &&
          document.querySelector('[data-rd-retry-missing="1"]') !== null
          ? true
          : null
      },
      initial.calls + 3,
      { message: 'E01 in-flow retry banner ready after redo failure', timeout: 8000 },
    )
    const baselineBanner = await page.evaluate(
      () => (window.__RD_TEST__.snapshot().diagEvents ?? []).length,
    )
    await page.locator('[data-rd-retry-missing="1"]').click()
    await poll(
      page,
      (minCalls) => {
        const label = document.querySelector('[data-rd-inline-status="1"]')?.textContent ?? ''
        const calls = window.__RD_TEST__
          ?.snapshot()
          .logs.filter((log) => log.method === 'translate.attempt')
        return /^右页已译 \d+\/\d+ 段/.test(label) &&
          calls !== undefined &&
          calls.length >= minCalls &&
          calls.every((call) => call.finishedAt !== undefined)
          ? true
          : null
      },
      initial.calls + 4,
      { message: 'E01 in-flow retry banner click completes', timeout: 10000 },
    )
    await page.waitForTimeout(180)
    const afterBanner = await page.evaluate(
      ({ baseline }) => {
        const snapshot = window.__RD_TEST__.snapshot()
        const events = (snapshot.diagEvents ?? []).slice(baseline)
        const click = events.find((event) => event.stage === 'click')
        return {
          events,
          requestId: click?.requestId,
          rpcIds: snapshot.logs
            .filter((log) => log.method === 'translate.attempt')
            .map((log) => log.payload.requestId)
            .filter((id) => typeof id === 'string'),
          clicks: window.__E01_REDO_CLICKS__,
          errors: snapshot.errors,
          wallNow: Date.now(),
        }
      },
      { baseline: baselineBanner },
    )
    assert.ok(afterBanner.events.some((event) => event.stage === 'click'))
    assert.notEqual(afterBanner.requestId, afterRetry.requestId)
    const bannerBatch = afterBanner.events.filter(
      (event) => event.requestId === afterBanner.requestId,
    )
    const bannerStages = bannerBatch.map((event) => event.stage)
    assert.ok(
      bannerStages.includes('request-start') &&
        bannerStages.indexOf('click') < bannerStages.indexOf('request-start'),
      `in-flow retry click precedes request-start: ${bannerStages.join('→')}`,
    )
    assert.ok(
      bannerStages.includes('page-end') &&
        !bannerStages.includes('first-visible') &&
        !bannerStages.includes('first-paint'),
      `in-flow retry keeps old draft and closes without fake first-visible: ${bannerStages.join('→')}`,
    )
    assert.ok(afterBanner.rpcIds.includes(afterBanner.requestId))
    assert.equal(afterBanner.clicks.at(-1)?.kind, 'banner')
    assert.deepEqual(afterBanner.errors, [])
    const redoLead = redoBatch.find((event) => event.stage === 'request-start')?.elapsedMs
    const retryLead = retryBatch.find((event) => event.stage === 'request-start')?.elapsedMs
    const bannerLead = bannerBatch.find((event) => event.stage === 'request-start')?.elapsedMs
    const assertTimingBounds = (label, batch, wallNow, clickAt) => {
      const numeric = (name, value, minimum = 0) => {
        assert.equal(typeof value, 'number', `${label} ${name} is numeric`)
        assert.ok(Number.isFinite(value), `${label} ${name} is finite (${String(value)})`)
        assert.ok(value >= minimum, `${label} ${name} >= ${minimum} (got ${value})`)
      }
      for (const event of batch) {
        if (event.elapsedMs !== undefined) numeric(`${event.stage}.elapsedMs`, event.elapsedMs)
        if (event.durationMs !== undefined) {
          numeric(`${event.stage}.durationMs`, event.durationMs)
          if (event.elapsedMs !== undefined) {
            assert.ok(
              event.durationMs <= event.elapsedMs + 2,
              `${label} ${event.stage} duration does not exceed elapsed from click`,
            )
          }
        }
      }
      const start = batch.find((event) => event.stage === 'request-start')
      const end = batch.find((event) => event.stage === 'page-end')
      assert.ok(start !== undefined && end !== undefined)
      assert.ok(start.elapsedMs <= end.elapsedMs)
      const wallSpan = wallNow - clickAt
      numeric(`${label}.wallSpan`, wallSpan)
      assert.ok(
        start.elapsedMs <= wallSpan + 5,
        `${label} request-start elapsed agrees with click wall delta (${start.elapsedMs} <= ${wallSpan}+5)`,
      )
      assert.ok(
        end.elapsedMs <= wallSpan + 20,
        `${label} page-end elapsed stays within observed wall span (${end.elapsedMs} <= ${wallSpan}+20)`,
      )
    }
    assertTimingBounds('redo', redoBatch, afterRedo.wallNow, afterRedo.clicks.at(-1)?.at)
    assertTimingBounds('retry', retryBatch, afterRetry.wallNow, afterRetry.clicks.at(-1)?.at)
    assertTimingBounds('banner', bannerBatch, afterBanner.wallNow, afterBanner.clicks.at(-1)?.at)
    console.log(
      `[E01-redo-retry] initial=${initial.requestId} redo=${afterRedo.requestId} stages=${redoStages.join('→')} lead=${redoLead} retry=${afterRetry.requestId} stages=${retryStages.join('→')} lead=${retryLead} banner=${afterBanner.requestId} stages=${bannerStages.join('→')} lead=${bannerLead}`,
    )
  })
})

test('E01: diagnostics off inline translation, redo and retry allocate zero diagnostic UUIDs', async () => {
  await withPage('e01-disabled-zero-uuid', async (page) => {
    await openR01Reader(page)
    await page.evaluate(() => {
      window.__RD_UUID_SPY__ = { calls: 0 }
      window.__RD_UUID_ORIGINAL__ = Crypto.prototype.randomUUID
      Crypto.prototype.randomUUID = function randomUUIDSpy(...args) {
        window.__RD_UUID_SPY__.calls += 1
        return window.__RD_UUID_ORIGINAL__.apply(this, args)
      }
    })
    await page
      .locator('[data-rd-reader-topbar="reader"]')
      .getByRole('button', { name: '中英对照', exact: true })
      .click()
    await poll(
      page,
      () => {
        const label = document.querySelector('[data-rd-inline-status="1"]')?.textContent ?? ''
        const calls = window.__RD_TEST__
          ?.snapshot()
          .logs.filter((log) => log.method === 'translate.attempt')
        return /^右页已译 \d+\/\d+ 段/.test(label) &&
          calls !== undefined &&
          calls.length >= 1 &&
          calls.every((call) => call.finishedAt !== undefined)
          ? true
          : null
      },
      undefined,
      { message: 'diagnostics-off inline translation completes', timeout: 12000 },
    )
    const firstCalls = await page.evaluate(
      () =>
        window.__RD_TEST__.snapshot().logs.filter((log) => log.method === 'translate.attempt')
          .length,
    )
    await page.locator('[data-rd-inline-redo="1"]').click()
    await poll(
      page,
      (minCalls) => {
        const calls = window.__RD_TEST__
          ?.snapshot()
          .logs.filter((log) => log.method === 'translate.attempt')
        return calls !== undefined &&
          calls.length >= minCalls &&
          calls.every((call) => call.finishedAt !== undefined)
          ? true
          : null
      },
      firstCalls + 1,
      { message: 'diagnostics-off redo completes without diagnostic ids', timeout: 10000 },
    )
    const queueRetryableFailure = async () => {
      await page.evaluate(() => {
        window.__RD_TEST__.queue('translate.attempt', null, [
          {
            delay: 50,
            value: {
              __rdQueuedError: true,
              error: { code: 'ERR_MODEL_RATE_LIMIT', message: '限流：诊断关闭重试' },
            },
          },
          { delay: 80, value: { __rdDefault: true } },
        ])
      })
    }
    const waitCallsAndLabel = async (minCalls, pattern, message) => {
      return await poll(
        page,
        ({ minCalls: required, pattern: expected }) => {
          const label = document.querySelector('[data-rd-inline-status="1"]')?.textContent ?? ''
          const calls = window.__RD_TEST__
            ?.snapshot()
            .logs.filter((log) => log.method === 'translate.attempt')
          return new RegExp(expected).test(label) &&
            calls !== undefined &&
            calls.length >= required &&
            calls.every((call) => call.finishedAt !== undefined)
            ? calls.length
            : null
        },
        { minCalls, pattern },
        { message, timeout: 10000 },
      )
    }
    // Toolbar retry after a real retryable failure.
    await queueRetryableFailure()
    await page.locator('[data-rd-inline-redo="1"]').click()
    const failedForToolbar = await waitCallsAndLabel(
      firstCalls + 2,
      '^重译失败 · 已保留旧稿',
      'diagnostics-off redo failure before toolbar retry',
    )
    await page.locator('[data-rd-inline-retry="1"]').click()
    const retriedByToolbar = await waitCallsAndLabel(
      failedForToolbar + 1,
      '^右页已译 \\d+/\\d+ 段',
      'diagnostics-off toolbar retry completes',
    )
    // Re-flow the in-flow retry banner and click it directly.
    await queueRetryableFailure()
    await page.locator('[data-rd-inline-redo="1"]').click()
    const failedForBanner = await waitCallsAndLabel(
      retriedByToolbar + 1,
      '^重译失败 · 已保留旧稿',
      'diagnostics-off redo failure before banner retry',
    )
    assert.ok(
      await page.locator('[data-rd-retry-missing="1"]').isVisible(),
      'retry banner is visible after the retryable failure',
    )
    await page.locator('[data-rd-retry-missing="1"]').click()
    await waitCallsAndLabel(
      failedForBanner + 1,
      '^右页已译 \\d+/\\d+ 段',
      'diagnostics-off in-flow banner retry completes',
    )
    const spy = await page.evaluate(() => {
      const original = window.__RD_UUID_ORIGINAL__
      if (original !== undefined) Crypto.prototype.randomUUID = original
      return {
        calls: window.__RD_UUID_SPY__.calls,
        diagEvents: window.__RD_TEST__.snapshot().diagEvents ?? [],
        requestIds: window.__RD_TEST__
          .snapshot()
          .logs.filter((log) => log.method === 'translate.attempt')
          .map((log) => log.payload.requestId)
          .filter((id) => id !== undefined),
        errors: window.__RD_TEST__.snapshot().errors,
      }
    })
    assert.equal(spy.calls, 0, 'diagnostics disabled never invokes crypto.randomUUID for attempts')
    assert.deepEqual(spy.diagEvents, [], 'diagnostics disabled sends no page-attempt events')
    assert.deepEqual(spy.requestIds, [], 'diagnostics disabled sends no requestId payload fields')
    assert.deepEqual(spy.errors, [])
    console.log(
      `[E01-disabled-zero-uuid] uuidCalls=${spy.calls} diagEvents=0 requestIds=0 redo/retry/banner=covered`,
    )
  })
})

test('L03 S4 R9: accepted server titles update rows/detail while dirty title draft and conflict/failed rows stay protected through failed reload', async () => {
  await withPage('r9-server-title-draft', async (page) => {
    await openD02Library(page)
    await clickD02Row(page, 'p120')
    await poll(page, () => document.getElementById('lib-tab-properties') !== null, undefined, {
      message: 'R9 focused p120 detail ready',
      timeout: 8000,
    })
    await page.locator('#lib-tab-properties').click()
    await page.locator('#lib-prop-title').waitFor({ state: 'visible', timeout: 8000 })
    await page.locator('#lib-prop-title').fill('R9 本地未保存标题草稿')
    await clickD02Row(page, 'p119', ['Control'])
    await clickD02Row(page, 'p118', ['Control'])
    await clickD02Row(page, 'p117', ['Control'])
    await poll(
      page,
      () => (document.body.innerText.includes('已选 4 篇') ? true : null),
      undefined,
      { message: 'R9 selected four papers with dirty title draft', timeout: 8000 },
    )
    await page.evaluate(() => {
      const api = window.__RD_LIB_TEST__
      api.setBatchDelay(20)
      api.mutatePaper('p120', { title: 'R9 服务器已提交新标题' })
      api.mutatePaper('p118', { title: 'R9 服务器未改动新标题', status: '已读', lastPage: 7 })
      api.mutatePaper('p119', { title: 'R9 冲突标题不应落地' })
      api.mutatePaper('p117', { title: 'R9 失败标题不应落地' })
      api.conflictNextBatchItem('p119', {
        code: 'ERR_VALIDATION',
        message: 'R9 模拟基线冲突',
      })
      api.failNextBatchItem('p117', { code: 'ERR_WRITE', message: 'R9 模拟写入失败' })
      api.failNextQuery(1)
    })
    await page.getByRole('button', { name: '将所选全部标为已读', exact: true }).click()
    const failed = await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot) return null
        const batch = snapshot.batchCalls.at(-1)
        if (!batch || !batch.finished) return null
        if (!snapshot.bodyText.includes('读取论文库失败：模拟论文库读取失败')) return null
        if (!snapshot.bodyText.includes('批量操作结果')) return null
        const row = (id) => document.getElementById(`lib-row-${id}`)?.innerText ?? ''
        if (!row('p120').includes('R9 服务器已提交新标题') || !row('p120').includes('已读')) {
          return null
        }
        if (row('p120').includes('Fixture Paper 120')) return null
        if (!row('p118').includes('R9 服务器未改动新标题') || !row('p118').includes('已读')) {
          return null
        }
        if (!row('p119').includes('Fixture Paper 119') || row('p119').includes('R9 冲突标题')) {
          return null
        }
        if (row('p119').includes('已读')) return null
        if (!row('p117').includes('Fixture Paper 117') || row('p117').includes('R9 失败标题')) {
          return null
        }
        if (row('p117').includes('已读')) return null
        return { snapshot, row120: row('p120'), row119: row('p119') }
      },
      undefined,
      {
        message:
          'R9 accepted server titles painted locally before failed reload while conflict/failed titles untouched',
        timeout: 10000,
      },
    )
    const reported = await page.evaluate(() => ({
      result: window.__RD_LIB_TEST__.snapshot().lastBatchResult,
      writes: window.__RD_LIB_TEST__.snapshot().itemWrites.map((entry) => entry.id),
      state120: window.__RD_LIB_TEST__.snapshot().paperStates.p120,
    }))
    assert.deepEqual(
      reported.result.items.map((item) => [item.id, item.status, item.title]),
      [
        ['p120', 'saved', 'R9 服务器已提交新标题'],
        ['p119', 'conflict', 'R9 冲突标题不应落地'],
        ['p118', 'unchanged', 'R9 服务器未改动新标题'],
        ['p117', 'failed', 'R9 失败标题不应落地'],
      ],
    )
    assert.deepEqual(reported.writes, ['p120'])
    assert.equal(reported.state120.title, 'R9 服务器已提交新标题')

    // Return to single-paper detail. The dirty form draft wins, while the
    // accepted server detail/bases carry the new title.
    await clickD02Row(page, 'p119', ['Control'])
    await clickD02Row(page, 'p118', ['Control'])
    await clickD02Row(page, 'p117', ['Control'])
    const detail = await poll(
      page,
      () => {
        const title = document.getElementById('lib-prop-title')
        const heading = document.querySelector('#lib-detail-pane h3')?.textContent ?? ''
        const focused = document.getElementById('lib-row-p120')?.getAttribute('data-focused')
        if (!(title instanceof HTMLInputElement) || title.value !== 'R9 本地未保存标题草稿')
          return null
        if (heading !== 'R9 服务器已提交新标题') return null
        if (focused !== 'true') return null
        return { titleValue: title.value, heading }
      },
      undefined,
      {
        message:
          'R9 dirty title draft preserved while accepted server title reached detail heading',
        timeout: 8000,
      },
    )
    assert.equal(detail.titleValue, 'R9 本地未保存标题草稿')
    assert.equal(detail.heading, 'R9 服务器已提交新标题')
    assert.deepEqual(await page.evaluate(() => window.__RD_LIB_TEST__.snapshot().errors), [])
    assert.ok(failed.snapshot.rows === 50)
  })
})

test('R9 extracted filter sidebar and active chips drive real query updates/removal', async () => {
  await withPage('r9-filter-sidebar-chips', async (page) => {
    await page.goto(`${origin}/library.html`, { waitUntil: 'domcontentloaded' })
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        return snapshot && snapshot.rows > 0 && snapshot.queryCalls.length >= 1 ? snapshot : null
      },
      undefined,
      { message: 'R9 library ready for sidebar filters', timeout: 10000 },
    )
    const worklist = page.getByRole('group', { name: '工作清单', exact: true })
    await worklist.getByRole('button', { name: /待读/ }).click()
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.queryCalls.length < 2) return null
        const active = [...document.querySelectorAll('[aria-label="工作清单"] button')].find(
          (button) => (button.textContent ?? '').startsWith('待读'),
        )
        if (active?.getAttribute('aria-pressed') !== 'true') return null
        const chips = document.querySelector('[aria-label="已选筛选条件"]')?.textContent ?? ''
        return chips.includes('待读') ? true : null
      },
      undefined,
      { message: 'R9 worklist pending filter and chip active', timeout: 8000 },
    )
    const tags = page.getByRole('group', { name: '标签', exact: true })
    await tags.getByRole('button', { name: /#fixture/ }).click()
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.queryCalls.length < 3) return null
        const chips = document.querySelector('[aria-label="已选筛选条件"]')?.textContent ?? ''
        return chips.includes('待读') && chips.includes('#fixture') ? true : null
      },
      undefined,
      { message: 'R9 selected tag merged into active chips', timeout: 8000 },
    )
    const chips = page.getByRole('group', { name: '已选筛选条件', exact: true })
    await chips.getByRole('button', { name: '移除筛选：待读', exact: true }).click()
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.queryCalls.length < 4) return null
        const active = [...document.querySelectorAll('[aria-label="工作清单"] button')].find(
          (button) => (button.textContent ?? '').startsWith('待读'),
        )
        if (active?.getAttribute('aria-pressed') !== 'false') return null
        const current = document.querySelector('[aria-label="已选筛选条件"]')?.textContent ?? ''
        return !current.includes('待读') && current.includes('#fixture') ? true : null
      },
      undefined,
      { message: 'R9 chip removal toggled status filter off and kept tag', timeout: 8000 },
    )
    await chips.getByRole('button', { name: '清除条件', exact: true }).click()
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.queryCalls.length < 5) return null
        const current = document.querySelector('[aria-label="已选筛选条件"]')
        return current === null ? true : null
      },
      undefined,
      { message: 'R9 clear chips resets all criteria', timeout: 8000 },
    )
    assert.deepEqual(await page.evaluate(() => window.__RD_LIB_TEST__.snapshot().errors), [])
  })
})

test('E01: diagnostics enabled mid-run keeps that run id-free and gives the next refresh run a valid id', async () => {
  await withPage('e01-midrun-diagnostics-toggle', async (page) => {
    await page.goto(`${origin}/bilingual.html?delay=translate.inline:420`, {
      waitUntil: 'domcontentloaded',
    })
    await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!snapshot) return null
        const first = snapshot.rpcLogs.find((log) => log.endpoint === 'translate.inline')
        return first !== undefined &&
          first.finishedAt === undefined &&
          snapshot.diagEvents.length === 0
          ? true
          : null
      },
      undefined,
      {
        message: 'E01 first bilingual translation batch in flight with diagnostics off',
        timeout: 15000,
      },
    )
    // The run started while diagnostics were off. Flip the Host/opt-in flag on
    // while its first batch is still waiting for the response.
    await page.evaluate(() => window.__RD_TEST__.setDiagnosticsEnabled(true))
    const firstRun = await poll(
      page,
      () => {
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!snapshot) return null
        const calls = snapshot.rpcLogs.filter((log) => log.endpoint === 'translate.inline')
        if (calls.length < 2 || calls.some((log) => log.finishedAt === undefined)) return null
        if (snapshot.statuses.at(-1)?.state !== 'complete') return null
        return {
          calls: calls.map((log) => ({ payload: log.payload, ok: log.ok })),
          diagEvents: snapshot.diagEvents,
          errors: snapshot.errors,
          statuses: snapshot.statuses.length,
        }
      },
      undefined,
      { message: 'E01 id-free run completes after mid-run diagnostics enable', timeout: 15000 },
    )
    assert.ok(firstRun.calls.length >= 2, 'mid-run run has multiple batches')
    assert.ok(
      firstRun.calls.every((call) => !Object.hasOwn(call.payload, 'requestId')),
      `old run never sends an empty requestId: ${JSON.stringify(firstRun.calls.map((call) => call.payload.requestId))}`,
    )
    assert.deepEqual(
      firstRun.diagEvents,
      [],
      'old run emits no empty-id or late diagnostic events after mid-run enable',
    )
    assert.deepEqual(firstRun.errors, [])
    const oldCallCount = firstRun.calls.length

    // The next refresh run rotates in a real UUID for every batch and event.
    await page.evaluate(() => window.__RD_TEST__.forceRefresh())
    const nextRun = await poll(
      page,
      (previousCount) => {
        const snapshot = window.__RD_TEST__?.snapshot()
        if (!snapshot) return null
        const calls = snapshot.rpcLogs.filter((log) => log.endpoint === 'translate.inline')
        if (calls.length <= previousCount || calls.some((log) => log.finishedAt === undefined)) {
          return null
        }
        const fresh = calls.slice(previousCount)
        const ids = fresh.map((log) => log.payload.requestId)
        if (
          ids.some(
            (id) =>
              typeof id !== 'string' ||
              !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id),
          ) ||
          new Set(ids).size !== 1
        ) {
          return null
        }
        const requestId = ids[0]
        const events = snapshot.diagEvents.filter((event) => event.requestId === requestId)
        if (events.length === 0) return null
        if (events.some((event) => event.stage === 'page-end')) {
          return {
            calls: fresh.map((log) => ({ payload: log.payload, ok: log.ok })),
            requestId,
            events,
            allEvents: snapshot.diagEvents,
            errors: snapshot.errors,
          }
        }
        return null
      },
      oldCallCount,
      {
        message: 'E01 next refresh run allocates a valid requestId and closes its attempt',
        timeout: 15000,
      },
    )
    const stages = nextRun.events.map((event) => event.stage)
    for (const stage of ['request-start', 'layout-ready', 'queue-start', 'page-end']) {
      assert.ok(stages.includes(stage), `next run missing ${stage}: ${stages.join('→')}`)
    }
    assert.ok(
      nextRun.calls.every((call) => call.payload.requestId === nextRun.requestId),
      'every batch of the next run carries its new request id',
    )
    assert.ok(nextRun.calls.every((call) => call.ok === true))
    assert.ok(
      nextRun.allEvents.every(
        (event) =>
          typeof event.requestId === 'string' &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
            event.requestId,
          ),
      ),
      'no empty requestId diagnostic event is ever recorded',
    )
    assert.deepEqual(nextRun.errors, [])
    console.log(
      `[E01-midrun-toggle] oldRun=${oldCallCount} calls no requestId; nextRun=${nextRun.requestId} calls=${nextRun.calls.length} stages=${stages.join('→')}`,
    )
  })
})

test('R11 chrome: topbar IME composition Enter does not submit library search; composition end + Enter submits once', async () => {
  await withPage('r11-topbar-ime-composition', async (page) => {
    await openD02Library(page)
    const input = page.locator('input[aria-label="搜索论文"]')
    await input.waitFor({ state: 'visible', timeout: 8000 })
    await input.click()
    await input.fill('ni')
    await page.evaluate(() => {
      const field = document.querySelector('input[aria-label="搜索论文"]')
      if (!(field instanceof HTMLInputElement)) throw new Error('missing library search input')
      field.focus()
      field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'ni' }))
    })
    // Real Playwright Enter while searchComposingRef is true.
    await input.press('Enter')
    const during = await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot) return null
        return {
          queries: snapshot.queryCalls.length,
          value: document.querySelector('input[aria-label="搜索论文"]').value,
        }
      },
      undefined,
      { message: 'R11 IME enter state sampled', timeout: 4000 },
    )
    await page.waitForTimeout(180)
    const afterWait = await page.evaluate(() => {
      const snapshot = window.__RD_LIB_TEST__?.snapshot()
      const field = document.querySelector('input[aria-label="搜索论文"]')
      return { queries: snapshot?.queryCalls.length ?? -1, value: field.value }
    })
    assert.equal(during.queries, 1)
    assert.equal(afterWait.queries, 1, 'Enter during composition must not run library.query')
    assert.equal(
      afterWait.value,
      'ni',
      'composition draft stays in the input, not cleared by submit',
    )

    await page.evaluate(() => {
      const field = document.querySelector('input[aria-label="搜索论文"]')
      if (!(field instanceof HTMLInputElement)) throw new Error('missing library search input')
      field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '你' }))
    })
    await input.fill('机器学习')
    await input.press('Enter')
    const submitted = await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.queryCalls.length < 2) return null
        const last = snapshot.queryCalls.at(-1)
        return {
          queries: snapshot.queryCalls.length,
          q: typeof last?.payload.q === 'string' ? last.payload.q : '',
          value: document.querySelector('input[aria-label="搜索论文"]').value,
          errors: snapshot.errors,
        }
      },
      undefined,
      { message: 'R11 compositionend + Enter submits library search once', timeout: 8000 },
    )
    assert.equal(submitted.queries, 2, 'only the post-composition Enter submits one query')
    assert.equal(submitted.q, '机器学习')
    assert.equal(submitted.value, '机器学习')
    assert.deepEqual(submitted.errors, [])
  })
})

test('R11 chrome: InfoPopover opens real nested Base status, recovers via 重新检查, installs via mock, closes notice/panel/backdrop', async () => {
  await withPage('r11-info-popover-base', async (page) => {
    await openD02Library(page)
    await page.evaluate(() => {
      window.__RD_LIB_TEST__.failNextBaseStatus('模拟 Base 检查失败')
    })
    const infoTrigger = page.locator('.lib-root header button[aria-controls="lib-vault-info"]')
    assert.equal(await infoTrigger.getAttribute('aria-expanded'), 'false')
    await infoTrigger.click()
    await poll(
      page,
      () => {
        const panel = document.getElementById('lib-vault-info')
        if (!panel) return null
        const text = panel.innerText
        if (!text.includes('检查论文库 Base 失败：模拟 Base 检查失败')) return null
        const retry = [...panel.querySelectorAll('button')].find(
          (button) => button.textContent === '重新检查',
        )
        return retry ? { text } : null
      },
      undefined,
      { message: 'InfoPopover shows nested Base failure and 重新检查', timeout: 8000 },
    )
    assert.equal(await infoTrigger.getAttribute('aria-expanded'), 'true')
    const panel = page.locator('#lib-vault-info')
    assert.equal(await panel.getAttribute('role'), 'dialog')
    assert.equal(await panel.getAttribute('aria-label'), '论文库信息')
    const initialText = await panel.innerText()
    assert.ok(initialText.includes('实际位置'))
    assert.ok(initialText.includes('总唯一论文数'))

    const logs = async () =>
      await page.evaluate(() =>
        window.__RD_LIB_TEST__
          .snapshot()
          .logs.map((entry) => ({ method: entry.method, finished: entry.finished })),
      )
    assert.deepEqual(
      (await logs())
        .filter((entry) => entry.method.startsWith('obsidian.base.'))
        .map((entry) => [entry.method, entry.finished]),
      [['obsidian.base.status', true]],
    )

    await panel.getByRole('button', { name: '重新检查', exact: true }).click()
    await poll(
      page,
      () => {
        const panel = document.getElementById('lib-vault-info')
        if (!panel) return null
        if (panel.innerText.includes('检查论文库 Base 失败')) return null
        const install = [...panel.querySelectorAll('button')].find(
          (button) => button.textContent === '安装论文库 Base',
        )
        return install ? true : null
      },
      undefined,
      { message: 'nested Base 重新检查 recovers to canInstall status', timeout: 8000 },
    )
    assert.deepEqual(
      (await logs())
        .filter((entry) => entry.method.startsWith('obsidian.base.'))
        .map((entry) => [entry.method, entry.finished]),
      [
        ['obsidian.base.status', true],
        ['obsidian.base.status', true],
      ],
    )

    await panel.getByRole('button', { name: '安装论文库 Base', exact: true }).click()
    const installed = await poll(
      page,
      () => {
        const panel = document.getElementById('lib-vault-info')
        if (!panel) return null
        if (!panel.innerText.includes('已安装，内容与经验证模板一致')) return null
        if (
          [...panel.querySelectorAll('button')].some(
            (button) => button.textContent === '安装论文库 Base',
          )
        )
          return null
        const statuses = [...document.querySelectorAll('.lib-root div[role="status"]')]
        const notice = statuses.find((entry) =>
          (entry.textContent ?? '').includes('已安装论文库 Base 到 Research/论文库.base'),
        )
        if (!notice) return null
        return { noticeText: notice.textContent ?? '' }
      },
      undefined,
      { message: 'nested Base install updates status and shows success notice', timeout: 8000 },
    )
    assert.ok(installed.noticeText.includes('已安装论文库 Base 到 Research/论文库.base'))
    assert.deepEqual(
      (await logs())
        .filter((entry) => entry.method.startsWith('obsidian.base.'))
        .map((entry) => [entry.method, entry.finished]),
      [
        ['obsidian.base.status', true],
        ['obsidian.base.status', true],
        ['obsidian.base.install', true],
      ],
    )
    await panel.getByRole('button', { name: '关闭', exact: true }).click()
    await poll(
      page,
      () => (document.getElementById('lib-vault-info') === null ? true : null),
      undefined,
      {
        message: 'InfoPopover close button closes panel',
        timeout: 4000,
      },
    )
    assert.equal(await infoTrigger.getAttribute('aria-expanded'), 'false')
    const notice = page
      .locator('.lib-root div[role="status"]')
      .filter({ hasText: '已安装论文库 Base 到 Research/论文库.base' })
    await notice.getByRole('button', { name: '关闭', exact: true }).click()
    await poll(
      page,
      () =>
        document.body.innerText.includes('已安装论文库 Base 到 Research/论文库.base') ? null : true,
      undefined,
      { message: 'success notice closed from banner', timeout: 4000 },
    )

    await infoTrigger.click()
    await poll(
      page,
      () => {
        const reopened = document.getElementById('lib-vault-info')
        return reopened && reopened.innerText.includes('已安装，内容与经验证模板一致') ? true : null
      },
      undefined,
      { message: 'InfoPopover reopens with cached installed status after refresh', timeout: 8000 },
    )
    // Backdrop click via the actual previous sibling element's bubbling click event.
    await page.locator('#lib-vault-info').evaluate((panelElement) => {
      const backdrop = panelElement.previousElementSibling
      if (!(backdrop instanceof HTMLElement)) throw new Error('missing info backdrop')
      backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await poll(
      page,
      () => (document.getElementById('lib-vault-info') === null ? true : null),
      undefined,
      {
        message: 'InfoPopover backdrop closes panel',
        timeout: 4000,
      },
    )
    assert.equal(await infoTrigger.getAttribute('aria-expanded'), 'false')
    assert.deepEqual(await page.evaluate(() => window.__RD_LIB_TEST__.snapshot().errors), [])
  })
})

test('R11 chrome Banners: query-error retry, focus notice dismiss, and notice error role/close work through real UI', async () => {
  await withPage('r11-banners-real-actions', async (page) => {
    await openD02Library(page)
    const refresh = page.getByTitle('重新读取当前知识库的磁盘内容')
    await page.evaluate(() => window.__RD_LIB_TEST__.failNextQuery(1))
    await refresh.click()
    await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.rows !== 50) return null
        const alert = [...document.querySelectorAll('.lib-root div[role="alert"]')].find((entry) =>
          (entry.textContent ?? '').includes(
            '读取论文库失败：模拟论文库读取失败（仍显示上次成功读取的内容）',
          ),
        )
        if (!alert) return null
        const button = [...alert.querySelectorAll('button')].find(
          (entry) => entry.textContent === '重试',
        )
        return button ? { rows: snapshot.rows } : null
      },
      undefined,
      { message: 'query-error alert appears while prior 50 rows stay rendered', timeout: 8000 },
    )
    const queryAlert = page
      .locator('.lib-root div[role="alert"]')
      .filter({ hasText: '读取论文库失败：模拟论文库读取失败' })
    await queryAlert.getByRole('button', { name: '重试', exact: true }).click()
    const retried = await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.queryCalls.length < 2) return null
        if (snapshot.bodyText.includes('读取论文库失败：')) return null
        return { rows: snapshot.rows, queries: snapshot.queryCalls.length }
      },
      undefined,
      { message: 'query-error 重试 succeeds and removes alert', timeout: 8000 },
    )
    assert.equal(retried.rows, 50)

    // Focus a row, remove it externally, then refresh: applyFocusOutcome produces
    // a real focusNotice banner; dismiss it with 知道了.
    await page.locator('#lib-row-p120').click()
    await poll(
      page,
      () => {
        const row = document.getElementById('lib-row-p120')
        return row?.getAttribute('data-focused') === 'true' ? true : null
      },
      undefined,
      { message: 'R11 focused p120 before external removal', timeout: 6000 },
    )
    await page.evaluate(() => window.__RD_LIB_TEST__.deletePaper('p120'))
    await refresh.click()
    const focusNotice = await poll(
      page,
      () => {
        const status = document.querySelector('.lib-root div[role="status"]')
        const text = status?.textContent ?? ''
        if (!text.includes('选中的论文已不在当前论文库中，已改选相邻论文。')) return null
        const known = [...(status?.querySelectorAll('button') ?? [])].find(
          (button) => button.textContent === '知道了',
        )
        return known ? { text } : null
      },
      undefined,
      { message: 'focus notice appears after focused paper disappears on refresh', timeout: 8000 },
    )
    assert.ok(focusNotice.text.includes('已改选相邻论文'))
    const focusBanner = page
      .locator('.lib-root div[role="status"]')
      .filter({ hasText: '选中的论文已不在当前论文库中' })
    await focusBanner.getByRole('button', { name: '知道了', exact: true }).click()
    await poll(
      page,
      () => (document.body.innerText.includes('选中的论文已不在当前论文库中') ? null : true),
      undefined,
      { message: 'focus notice dismissed by 知道了', timeout: 4000 },
    )

    // Trigger a real error notice from a failed quick status save; it must be
    // an alert and its 关闭 button must clear only that notice.
    const firstRow = page.locator('[id^="lib-row-"]').first()
    await firstRow.click()
    const readingStatus = page.getByRole('group', { name: '阅读状态', exact: true })
    await readingStatus.waitFor({ state: 'visible', timeout: 8000 })
    await page.evaluate(() => window.__RD_LIB_TEST__.failNextUpdate('模拟快捷状态失败'))
    await readingStatus.getByRole('button', { name: '已读', exact: true }).click()
    const errorNotice = await poll(
      page,
      () => {
        const alert = [...document.querySelectorAll('.lib-root div[role="alert"]')].find((entry) =>
          (entry.textContent ?? '').includes('修改失败：模拟快捷状态失败'),
        )
        if (!alert) return null
        return { role: alert.getAttribute('role'), text: alert.textContent ?? '' }
      },
      undefined,
      { message: 'quick status failure produces notice error alert', timeout: 8000 },
    )
    assert.equal(errorNotice.role, 'alert')
    assert.ok(errorNotice.text.includes('修改失败：模拟快捷状态失败'))
    const errorBanner = page
      .locator('.lib-root div[role="alert"]')
      .filter({ hasText: '修改失败：模拟快捷状态失败' })
    await errorBanner.getByRole('button', { name: '关闭', exact: true }).click()
    await poll(
      page,
      () => (document.body.innerText.includes('修改失败：模拟快捷状态失败') ? null : true),
      undefined,
      { message: 'notice error dismissed with its 关闭 button', timeout: 4000 },
    )
    assert.equal(
      await page.evaluate(() => window.__RD_LIB_TEST__.paperState('p119')?.status),
      '待读',
    )
    assert.deepEqual(await page.evaluate(() => window.__RD_LIB_TEST__.snapshot().errors), [])
  })
})

test('R01: multi-page material-point zoom keeps the anchored page fraction through in/out zoom and resize interleave', async () => {
  await withPage('r01-zoom-multipage', async (page) => {
    await openR01Reader(page, '?pages=8')
    const pageCount = await page.evaluate(
      () => document.querySelectorAll('[data-rd-scroll-root="page"] [data-rd-page]').length,
    )
    assert.equal(pageCount, 8, 'multi-page fixture presents eight real PDF pages')
    await page.waitForTimeout(200)
    await scrollR01To(page, 5, 0.42)
    await waitR01AtPage(page, 5)
    await waitR01PagePainted(page, 5)
    await page.waitForTimeout(180)
    const point = await page.evaluate(() => {
      const wrapper = document.querySelector('[data-rd-scroll-root="page"] [data-rd-page="5"]')
      const row = wrapper?.firstElementChild
      if (!(row instanceof HTMLElement)) throw new Error('missing page-5 row')
      const rect = row.getBoundingClientRect()
      return {
        x: rect.left + rect.width * 0.72,
        y: rect.top + rect.height * 0.62,
        rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      }
    })
    const measureMaterial = async () =>
      await page.evaluate(({ x, y }) => {
        const row = document.querySelector(
          '[data-rd-scroll-root="page"] [data-rd-page="5"]',
        )?.firstElementChild
        if (!(row instanceof HTMLElement)) return null
        const rect = row.getBoundingClientRect()
        const jump = document.querySelector('[data-rd-page-jump="1"]')?.textContent ?? ''
        return {
          fx: (x - rect.left) / rect.width,
          fy: (y - rect.top) / rect.height,
          width: rect.width,
          height: rect.height,
          currentPage: Number((jump.match(/第\s*(\d+)\s*\//) ?? [])[1] ?? 0),
          zoomLabel: document.querySelector('[data-rd-zoom-label="1"]')?.textContent ?? '',
        }
      }, point)
    const baseline = await measureMaterial()
    assert.ok(baseline !== null)
    assert.ok(Math.abs(baseline.fx - 0.72) < 0.02 && Math.abs(baseline.fy - 0.62) < 0.02)
    await page.mouse.move(point.x, point.y)
    await page.keyboard.press('Control+=')
    await poll(
      page,
      () =>
        (document.querySelector('[data-rd-zoom-label="1"]')?.textContent ?? '').includes('125%')
          ? true
          : null,
      undefined,
      { message: 'R01 zoom-in reaches 125%', timeout: 5000 },
    )
    await page.waitForTimeout(420)
    const zoomedIn = await measureMaterial()
    assert.ok(zoomedIn !== null)
    assert.equal(zoomedIn.currentPage, 5)
    assert.ok(
      Math.abs(zoomedIn.fx - baseline.fx) <= 0.025 && Math.abs(zoomedIn.fy - baseline.fy) <= 0.025,
      `zoom-in keeps material point (${JSON.stringify(baseline)} → ${JSON.stringify(zoomedIn)})`,
    )
    // Back to the original fit width: both pointer material fractions return
    // exactly to baseline before zooming out to a multi-page view.
    await page.keyboard.press('Control+-')
    await poll(
      page,
      () =>
        (document.querySelector('[data-rd-zoom-label="1"]')?.textContent ?? '').includes('100%')
          ? true
          : null,
      undefined,
      { message: 'R01 zoom returns to 100%', timeout: 5000 },
    )
    await page.waitForTimeout(420)
    const backAtFit = await measureMaterial()
    assert.ok(backAtFit !== null)
    assert.equal(backAtFit.currentPage, 5)
    assert.ok(
      Math.abs(backAtFit.fx - baseline.fx) <= 0.025 &&
        Math.abs(backAtFit.fy - baseline.fy) <= 0.025,
      `zoom back to 100% keeps material point (${JSON.stringify(baseline)} → ${JSON.stringify(backAtFit)})`,
    )
    // Cross-page zoom-out: several pages now fit. Horizontal scrolling is
    // clamped at zero because the narrower page is centred inside the pane,
    // while the vertical material fraction and page identity must hold.
    await page.keyboard.press('Control+-')
    await poll(
      page,
      () =>
        (document.querySelector('[data-rd-zoom-label="1"]')?.textContent ?? '').includes('75%')
          ? true
          : null,
      undefined,
      { message: 'R01 zoom-out reaches 75%', timeout: 5000 },
    )
    await page.waitForTimeout(450)
    const zoomedOut = await measureMaterial()
    assert.ok(zoomedOut !== null)
    assert.equal(zoomedOut.currentPage, 5)
    assert.ok(
      Math.abs(zoomedOut.fy - baseline.fy) <= 0.025,
      `zoom-out keeps vertical material point (${JSON.stringify(baseline)} → ${JSON.stringify(zoomedOut)})`,
    )
    const horizontalClamp = await page.evaluate(() => {
      const pane = document.querySelector('[data-rd-scroll-root="page"]')
      const row = pane?.querySelector('[data-rd-page="5"]')?.firstElementChild
      if (!(pane instanceof HTMLElement) || !(row instanceof HTMLElement)) return null
      const paneRect = pane.getBoundingClientRect()
      const rowRect = row.getBoundingClientRect()
      return {
        fits: rowRect.width <= pane.clientWidth,
        centeredLeft: rowRect.left - paneRect.left,
        scrollLeft: pane.scrollLeft,
        paneWidth: pane.clientWidth,
      }
    })
    assert.ok(
      horizontalClamp !== null &&
        horizontalClamp.fits &&
        horizontalClamp.scrollLeft === 0 &&
        horizontalClamp.centeredLeft > 0,
      `at 75% the page fits and is centred, so horizontal anchoring clamps at 0 (${JSON.stringify(horizontalClamp)})`,
    )
    console.log(
      '[R01-zoom]',
      JSON.stringify({
        baseline: { fx: baseline.fx, fy: baseline.fy, page: baseline.currentPage },
        in125: { fx: zoomedIn.fx, fy: zoomedIn.fy, page: zoomedIn.currentPage },
        back100: { fx: backAtFit.fx, fy: backAtFit.fy, page: backAtFit.currentPage },
        out75: { fx: zoomedOut.fx, fy: zoomedOut.fy, page: zoomedOut.currentPage },
      }),
    )

    // Reset to fit and prepare the same mid-page point for a simultaneous
    // zoom preview and outer width change (window resize / host sidebar).
    await page.keyboard.press('Control+0')
    await poll(
      page,
      () =>
        (document.querySelector('[data-rd-zoom-label="1"]')?.textContent ?? '').includes('100%')
          ? true
          : null,
      undefined,
      { message: 'R01 zoom reset to 100%', timeout: 5000 },
    )
    await page.waitForTimeout(420)
    await scrollR01To(page, 5, 0.42)
    await page.waitForTimeout(180)
    const beforeInterleave = await measureMaterial()
    assert.ok(beforeInterleave !== null)
    const viewport = page.viewportSize()
    assert.ok(viewport !== null)
    await page.mouse.move(point.x, point.y)
    await page.keyboard.press('Control+=')
    await page.setViewportSize({ width: viewport.width - 160, height: viewport.height })
    await page.waitForTimeout(1100)
    const afterInterleave = await measureMaterial()
    assert.ok(afterInterleave !== null)
    const interleaveTop = await measureR01Anchor(page, 5)
    assert.equal(afterInterleave.currentPage, 5)
    assert.ok(afterInterleave.zoomLabel.includes('125%'))
    assert.ok(
      Math.abs(afterInterleave.fy - beforeInterleave.fy) <= 0.025,
      `zoom+resize interleave keeps page-5 vertical material fraction (${beforeInterleave.fy.toFixed(4)} → ${afterInterleave.fy.toFixed(4)})`,
    )
    assert.equal(interleaveTop.currentPage, 5)
    assert.ok(
      interleaveTop.height > beforeInterleave.height,
      'viewport shrink produced a new zoomed layout',
    )
    console.log(
      '[R01-zoom] in125=' +
        `${baseline.fx.toFixed(4)}/${baseline.fy.toFixed(4)}→${zoomedIn.fx.toFixed(4)}/${zoomedIn.fy.toFixed(4)} ` +
        `back100=${backAtFit.fx.toFixed(4)}/${backAtFit.fy.toFixed(4)} ` +
        `out75=fy ${zoomedOut.fy.toFixed(4)}(page ${zoomedOut.currentPage}, fx clamped ${zoomedOut.fx.toFixed(3)}) ` +
        `interleave=fy ${beforeInterleave.fy.toFixed(4)}→${afterInterleave.fy.toFixed(4)} topAnchor=${interleaveTop.offset.toFixed(3)}`,
    )
  })
})

test('R01/R02 multi-page: first, middle and last pages keep their anchor through AI, compare, focus, thumbnails and Esc', async () => {
  await withPage('r01-multipage-reader-toggles', async (page) => {
    await openR01Reader(page, '?pages=8')
    const measurePage = async (rootKind, pageNumber) =>
      await page.evaluate(
        ({ rootKind, pageNumber }) => {
          const scroller = document.querySelector(`[data-rd-scroll-root="${rootKind}"]`)
          const wrapper =
            rootKind === 'focus'
              ? document.querySelector(
                  `[data-rd-scroll-root="focus"] [data-rd-page="${pageNumber}"]`,
                )
              : document.querySelector(
                  `[data-rd-scroll-root="page"] [data-rd-page="${pageNumber}"]`,
                )
          if (!(scroller instanceof HTMLElement) || !(wrapper instanceof HTMLElement)) return null
          const rect = wrapper.getBoundingClientRect()
          const px = scroller.getBoundingClientRect().top + 8 - rect.top
          const jump =
            document.querySelector('[data-rd-page-jump="1"]')?.textContent ??
            document.querySelector('[data-rd-reader-status]')?.textContent ??
            ''
          return {
            offset: px / Math.max(1, rect.height),
            scrollTop: scroller.scrollTop,
            currentPage: Number((jump.match(/第\s*(\d+)\s*\//) ?? [])[1] ?? 0),
          }
        },
        { rootKind, pageNumber },
      )
    const expectAnchor = (label, before, after) => {
      assert.ok(after !== null, `${label}: anchor geometry exists`)
      assert.equal(
        after.currentPage,
        before.currentPage,
        `${label}: stays on page ${before.currentPage}`,
      )
      assert.ok(
        Math.abs(after.offset - before.offset) <= 0.025,
        `${label}: offset ${before.offset.toFixed(4)} → ${after.offset.toFixed(4)}`,
      )
    }
    const topbar = (kind) => page.locator(`[data-rd-reader-topbar="${kind}"]`)
    const scrollAndWait = async (pageNumber, fraction) => {
      await scrollR01To(page, pageNumber, fraction)
      await waitR01AtPage(page, pageNumber)
      await waitR01PagePainted(page, pageNumber)
      await page.waitForTimeout(180)
      return await measurePage('page', pageNumber)
    }

    // Middle page (5/8): all four layout-changing controls in one session.
    const middle = await scrollAndWait(5, 0.3)
    assert.ok(middle !== null)
    assert.equal(middle.currentPage, 5)
    await topbar('reader').getByRole('button', { name: '问 AI', exact: true }).click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-chat="1"]') !== null ? true : null),
      undefined,
      {
        message: 'multi-page AI dock opens',
        timeout: 5000,
      },
    )
    await page.waitForTimeout(800)
    expectAnchor('page5 AI open', middle, await measurePage('page', 5))
    await topbar('reader').getByRole('button', { name: '关闭 AI', exact: true }).click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-chat="1"]') === null ? true : null),
      undefined,
      {
        message: 'multi-page AI dock closes',
        timeout: 5000,
      },
    )
    await page.waitForTimeout(800)
    expectAnchor('page5 AI close', middle, await measurePage('page', 5))

    await topbar('reader').getByRole('button', { name: '中英对照', exact: true }).click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-zh="1"]') !== null ? true : null),
      undefined,
      {
        message: 'multi-page compare opens translated slot',
        timeout: 10000,
      },
    )
    await page.waitForTimeout(850)
    expectAnchor('page5 compare open', middle, await measurePage('page', 5))
    await topbar('reader').getByRole('button', { name: '退出对照', exact: true }).click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-zh="1"]') === null ? true : null),
      undefined,
      {
        message: 'multi-page compare closes translated slot',
        timeout: 5000,
      },
    )
    await page.waitForTimeout(850)
    expectAnchor('page5 compare close', middle, await measurePage('page', 5))

    await topbar('reader').locator('button[title="打开页面缩略图列表"]').click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-thumbs="1"]') !== null ? true : null),
      undefined,
      {
        message: 'multi-page thumbnail rail opens',
        timeout: 5000,
      },
    )
    await page.waitForTimeout(850)
    expectAnchor('page5 thumbnails open', middle, await measurePage('page', 5))
    await page.keyboard.press('Escape')
    await poll(
      page,
      () => (document.querySelector('[data-rd-thumbs="1"]') === null ? true : null),
      undefined,
      {
        message: 'multi-page thumbnail rail closes with Escape',
        timeout: 5000,
      },
    )
    await page.waitForTimeout(850)
    expectAnchor('page5 Escape closes thumbnails', middle, await measurePage('page', 5))

    await topbar('reader').getByRole('button', { name: '专注阅读', exact: true }).click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-reader-topbar="focus"]') !== null ? true : null),
      undefined,
      {
        message: 'multi-page focus mode opens on page 5',
        timeout: 5000,
      },
    )
    await page.waitForTimeout(850)
    const focused = await measurePage('focus', 5)
    expectAnchor('page5 focus open', middle, focused)
    await topbar('focus').getByRole('button', { name: '退出专注阅读', exact: true }).click()
    await poll(
      page,
      () =>
        document.querySelector('[data-rd-reader-topbar="reader"]') !== null &&
        document.querySelector('[data-rd-scroll-root="focus"]') === null
          ? true
          : null,
      undefined,
      { message: 'multi-page focus exits back to reader', timeout: 5000 },
    )
    await page.waitForTimeout(850)
    expectAnchor('page5 focus exit', middle, await measurePage('page', 5))

    // Final page (8/8): AI and compare still preserve the anchor near the end
    // of the document, where scroll range / clamping is tightest.
    const last = await scrollAndWait(8, 0.32)
    assert.ok(last !== null)
    assert.equal(last.currentPage, 8)
    await topbar('reader').getByRole('button', { name: '问 AI', exact: true }).click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-chat="1"]') !== null ? true : null),
      undefined,
      {
        message: 'last-page AI dock opens',
        timeout: 5000,
      },
    )
    await page.waitForTimeout(850)
    expectAnchor('page8 AI open', last, await measurePage('page', 8))
    await topbar('reader').getByRole('button', { name: '关闭 AI', exact: true }).click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-chat="1"]') === null ? true : null),
      undefined,
      {
        message: 'last-page AI dock closes',
        timeout: 5000,
      },
    )
    await page.waitForTimeout(850)
    expectAnchor('page8 AI close', last, await measurePage('page', 8))
    await topbar('reader').getByRole('button', { name: '中英对照', exact: true }).click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-zh="1"]') !== null ? true : null),
      undefined,
      {
        message: 'last-page compare opens',
        timeout: 10000,
      },
    )
    await page.waitForTimeout(850)
    const page8Compare = await measurePage('page', 8)
    expectAnchor('page8 compare open', last, page8Compare)
    await topbar('reader').getByRole('button', { name: '退出对照', exact: true }).click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-zh="1"]') === null ? true : null),
      undefined,
      {
        message: 'last-page compare closes',
        timeout: 5000,
      },
    )
    await page.waitForTimeout(850)
    expectAnchor('page8 compare close', last, await measurePage('page', 8))

    // First page (1/8): the top boundary must not introduce a negative/zero
    // clamped jump when AI + compare alter the reader width.
    const first = await scrollAndWait(1, 0.16)
    assert.ok(first !== null)
    assert.equal(first.currentPage, 1)
    await topbar('reader').getByRole('button', { name: '中英对照', exact: true }).click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-zh="1"]') !== null ? true : null),
      undefined,
      {
        message: 'first-page compare opens',
        timeout: 10000,
      },
    )
    await page.waitForTimeout(850)
    expectAnchor('page1 compare open', first, await measurePage('page', 1))
    await topbar('reader').getByRole('button', { name: '退出对照', exact: true }).click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-zh="1"]') === null ? true : null),
      undefined,
      {
        message: 'first-page compare closes',
        timeout: 5000,
      },
    )
    await page.waitForTimeout(850)
    expectAnchor('page1 compare close', first, await measurePage('page', 1))
    await topbar('reader').getByRole('button', { name: '问 AI', exact: true }).click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-chat="1"]') !== null ? true : null),
      undefined,
      {
        message: 'first-page AI opens',
        timeout: 5000,
      },
    )
    await page.waitForTimeout(850)
    expectAnchor('page1 AI open', first, await measurePage('page', 1))
    await topbar('reader').getByRole('button', { name: '关闭 AI', exact: true }).click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-chat="1"]') === null ? true : null),
      undefined,
      {
        message: 'first-page AI closes',
        timeout: 5000,
      },
    )
    await page.waitForTimeout(850)
    expectAnchor('page1 AI close', first, await measurePage('page', 1))

    assert.deepEqual(await page.evaluate(() => window.__RD_TEST__.snapshot().errors), [])
    console.log(
      `[R01/R02-multipage] pages=8 page1=${first.offset.toFixed(3)} page5=${middle.offset.toFixed(3)} page8=${last.offset.toFixed(3)} toggles=AI+compare+focus+thumbs+Esc`,
    )
  })
})

test('R01/R02 multi-page: opening directly at the saved final page paints and reports page 8 of 8', async () => {
  await withPage('r01-multipage-direct-last', async (page) => {
    await openR01Reader(page, '?pages=8&lastPage=8', 8)
    await waitR01AtPage(page, 8)
    await waitR01PagePainted(page, 8)
    await page.waitForTimeout(160)
    const geometry = await measureR01Anchor(page, 8)
    assert.equal(geometry.currentPage, 8, 'reader opens directly on the saved final page')
    assert.ok(
      Math.abs(geometry.offset) <= 0.05,
      `direct final-page open lands near the page top (${geometry.offset.toFixed(4)})`,
    )
    const status = await page.evaluate(() => {
      const jump = document.querySelector('[data-rd-page-jump="1"]')?.textContent ?? ''
      return {
        jump: jump.replace(/\s+/g, ' ').trim(),
        errors: window.__RD_TEST__.snapshot().errors,
        totalPages: document.querySelectorAll('[data-rd-scroll-root="page"] [data-rd-page]').length,
      }
    })
    assert.match(status.jump, /第 8 \/ 8 页/)
    assert.equal(status.totalPages, 8)
    assert.deepEqual(status.errors, [])
    console.log(`[R01/R02-direct-last] jump="${status.jump}" offset=${geometry.offset.toFixed(4)}`)
  })
})

test('R02: reader menu Arrow/Home/End/Enter navigation, tools focus trap and Escape focus return at depth', async () => {
  await withPage('r02-menu-keyboard-focus', async (page) => {
    await openR01Reader(page, '?pages=8')
    await scrollR01To(page, 5, 0.3)
    await waitR01AtPage(page, 5)
    await waitR01PagePainted(page, 5)
    await page.waitForTimeout(180)
    const baseline = await measureR01Anchor(page, 5)
    const topbar = page.locator('[data-rd-reader-topbar="reader"]')
    await topbar.getByRole('button', { name: '问 AI', exact: true }).click()
    await poll(
      page,
      () => (document.querySelector('[data-rd-chat="1"]') !== null ? true : null),
      undefined,
      {
        message: 'R02 keyboard test AI opens',
        timeout: 5000,
      },
    )
    await page.waitForTimeout(850)
    const beforeMenu = await measureR01Anchor(page, 5)
    const trigger = topbar.locator('button[title="笔记与摘要、只读笔记预览"]')
    assert.equal(await trigger.getAttribute('aria-haspopup'), 'menu')
    assert.equal(await trigger.getAttribute('aria-expanded'), 'false')
    await trigger.click()
    const menu = page.locator('[role="menu"][aria-label="笔记与摘要"]')
    await menu.waitFor({ state: 'visible', timeout: 3000 })
    assert.equal(await trigger.getAttribute('aria-expanded'), 'true')
    const items = menu.locator('[role="menuitem"]')
    assert.equal(await items.count(), 2, 'reader menu exposes exactly two menuitems')
    assert.deepEqual(
      await items.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('role'))),
      ['menuitem', 'menuitem'],
    )
    const activeState = async () =>
      await page.evaluate(() => {
        const active = document.activeElement
        const triggerNode = document.querySelector('button[title="笔记与摘要、只读笔记预览"]')
        const menuNode = document.querySelector('[role="menu"][aria-label="笔记与摘要"]')
        const panel = document.querySelector('[data-rd-tools-panel-body="1"]')
        if (!(active instanceof HTMLElement)) return null
        return {
          text: (active.textContent ?? '').trim(),
          role: active.getAttribute('role'),
          onTrigger: active === triggerNode,
          inMenu: menuNode !== null && menuNode.contains(active),
          inPanel: panel !== null && panel.contains(active),
          menuOpen: menuNode !== null,
          panelOpen: panel !== null,
          ariaExpanded: triggerNode?.getAttribute('aria-expanded') ?? null,
        }
      })
    assert.deepEqual(
      await activeState(),
      {
        text: '笔记与摘要 ▴',
        role: null,
        onTrigger: true,
        inMenu: false,
        inPanel: false,
        menuOpen: true,
        panelOpen: false,
        ariaExpanded: 'true',
      },
      'opening the menu keeps focus on its trigger',
    )
    await page.keyboard.press('ArrowDown')
    let active = await activeState()
    assert.ok(active?.inMenu && active.role === 'menuitem')
    assert.ok(active.text.includes('展开笔记与摘要'))
    await page.keyboard.press('ArrowDown')
    active = await activeState()
    assert.ok(active?.inMenu && active.text.includes('预览笔记（只读 Markdown）'))
    await page.keyboard.press('End')
    active = await activeState()
    assert.ok(active?.inMenu && active.text.includes('预览笔记（只读 Markdown）'))
    await page.keyboard.press('Home')
    active = await activeState()
    assert.ok(active?.inMenu && active.text.includes('展开笔记与摘要'))
    await page.keyboard.press('ArrowUp')
    active = await activeState()
    assert.ok(
      active?.inMenu && active.text.includes('预览笔记（只读 Markdown）'),
      'ArrowUp wraps to last item',
    )
    await page.keyboard.press('ArrowDown')
    active = await activeState()
    assert.ok(
      active?.inMenu && active.text.includes('展开笔记与摘要'),
      'ArrowDown wraps to first item',
    )
    await page.keyboard.press('ArrowUp')
    active = await activeState()
    assert.ok(active?.inMenu && active.text.includes('预览笔记（只读 Markdown）'))
    await page.keyboard.press('Home')

    // First Escape closes only the menu; AI stays open and focus is returned
    // to the menu trigger, not left on a removed node or moved into AI.
    await page.keyboard.press('Escape')
    await poll(
      page,
      () =>
        document.querySelector('[role="menu"][aria-label="笔记与摘要"]') === null &&
        document.querySelector('[data-rd-chat="1"]') !== null &&
        document.activeElement ===
          document.querySelector('button[title="笔记与摘要、只读笔记预览"]')
          ? true
          : null,
      undefined,
      { message: 'Esc closes menu only, returns focus to trigger, AI stays open', timeout: 3000 },
    )
    active = await activeState()
    assert.ok(active?.onTrigger && active.ariaExpanded === 'false' && !active.menuOpen)
    const afterMenuEsc = await measureR01Anchor(page, 5)
    assert.equal(afterMenuEsc.currentPage, 5)
    assert.ok(
      Math.abs(afterMenuEsc.offset - beforeMenu.offset) <= 0.02,
      `menu Escape keeps page-5 anchor (${beforeMenu.offset.toFixed(4)} → ${afterMenuEsc.offset.toFixed(4)})`,
    )

    // Second Escape closes AI only; the trigger keeps focus.
    await page.keyboard.press('Escape')
    await poll(
      page,
      () =>
        document.querySelector('[data-rd-chat="1"]') === null &&
        document.activeElement ===
          document.querySelector('button[title="笔记与摘要、只读笔记预览"]')
          ? true
          : null,
      undefined,
      { message: 'second Esc closes AI and keeps trigger focus', timeout: 5000 },
    )
    await page.waitForTimeout(850)
    const afterAiEsc = await measureR01Anchor(page, 5)
    assert.equal(afterAiEsc.currentPage, 5)
    assert.ok(Math.abs(afterAiEsc.offset - baseline.offset) <= 0.025)

    // Keyboard Enter on the first menuitem opens the real notes modal. Focus
    // moves into the dialog, Tab/Shift+Tab stay trapped, and Escape closes the
    // single top layer and returns focus to the trigger.
    await trigger.click()
    await menu.waitFor({ state: 'visible', timeout: 3000 })
    await page.keyboard.press('ArrowDown')
    active = await activeState()
    assert.ok(active?.inMenu && active.text.includes('展开笔记与摘要'))
    await page.keyboard.press('Enter')
    await poll(
      page,
      () => {
        const panel = document.querySelector('[data-rd-tools-panel-body="1"]')
        if (!(panel instanceof HTMLElement)) return null
        if (document.querySelector('[role="menu"][aria-label="笔记与摘要"]') !== null) return null
        if (!panel.contains(document.activeElement)) return null
        return {
          role: panel.getAttribute('role'),
          ariaModal: panel.getAttribute('aria-modal'),
          ariaLabel: panel.getAttribute('aria-label'),
          activeClose:
            document.activeElement instanceof HTMLElement &&
            document.activeElement.hasAttribute('data-rd-tools-close'),
        }
      },
      undefined,
      { message: 'Enter opens the notes dialog and moves focus inside', timeout: 4000 },
    )
    const openedPanel = await page.evaluate(() => {
      const panel = document.querySelector('[data-rd-tools-panel-body="1"]')
      if (!(panel instanceof HTMLElement)) return null
      return {
        role: panel.getAttribute('role'),
        ariaModal: panel.getAttribute('aria-modal'),
        ariaLabel: panel.getAttribute('aria-label'),
        activeInside: panel.contains(document.activeElement),
        activeClose:
          document.activeElement instanceof HTMLElement &&
          document.activeElement.hasAttribute('data-rd-tools-close'),
      }
    })
    assert.deepEqual(
      {
        role: openedPanel?.role,
        ariaModal: openedPanel?.ariaModal,
        ariaLabel: openedPanel?.ariaLabel,
        activeInside: openedPanel?.activeInside,
        activeClose: openedPanel?.activeClose,
      },
      {
        role: 'dialog',
        ariaModal: 'true',
        ariaLabel: '笔记与摘要',
        activeInside: true,
        activeClose: true,
      },
    )
    await page.keyboard.press('Shift+Tab')
    let trapped = await activeState()
    assert.ok(
      trapped?.inPanel && trapped.panelOpen,
      'Shift+Tab from first control wraps inside dialog',
    )
    await page.keyboard.press('Tab')
    trapped = await activeState()
    assert.ok(trapped?.inPanel, 'Tab from last control wraps back into dialog')
    await page.keyboard.press('Escape')
    await poll(
      page,
      () =>
        document.querySelector('[data-rd-tools-panel-body="1"]') === null &&
        document.querySelector('[role="menu"][aria-label="笔记与摘要"]') === null &&
        document.querySelector('[data-rd-chat="1"]') === null &&
        document.activeElement ===
          document.querySelector('button[title="笔记与摘要、只读笔记预览"]')
          ? true
          : null,
      undefined,
      { message: 'Esc closes notes dialog only and restores trigger focus', timeout: 5000 },
    )
    await page.waitForTimeout(850)
    const finalAnchor = await measureR01Anchor(page, 5)
    assert.equal(finalAnchor.currentPage, 5)
    assert.ok(
      Math.abs(finalAnchor.offset - baseline.offset) <= 0.025,
      `menu/tools keyboard flow preserves page-5 anchor (${baseline.offset.toFixed(4)} → ${finalAnchor.offset.toFixed(4)})`,
    )
    assert.deepEqual(await page.evaluate(() => window.__RD_TEST__.snapshot().errors), [])
    console.log(
      `[R02-keyboard] items=2 Arrow/Home/End/Enter=ok EscMenuFocus=trigger AiStays=1 EscAiFocus=trigger ToolsDialog=modal Trap=ok EscToolsFocus=trigger anchor=${baseline.offset.toFixed(3)}→${finalAnchor.offset.toFixed(3)}`,
    )
  })
})

test('R12 list view: filter-empty state renders real no-match copy and 清除条件 restores rows', async () => {
  await withPage('r12-list-filter-empty', async (page) => {
    await openD02Library(page)
    const search = page.locator('input[aria-label="搜索论文"]')
    await search.fill('r12-definitely-no-such-paper')
    await search.press('Enter')
    const empty = await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        const list = document.getElementById('lib-paper-list')
        if (!snapshot || !list) return null
        const text = list.innerText
        if (!text.includes('没有匹配的论文') || !text.includes('清除筛选或调整搜索条件。'))
          return null
        if (snapshot.rows !== 0) return null
        const clear = [...list.querySelectorAll('button')].find(
          (button) => button.textContent === '清除条件',
        )
        return clear ? { queries: snapshot.queryCalls.length } : null
      },
      undefined,
      { message: 'R12 filter-empty copy and clear action visible', timeout: 8000 },
    )
    const headerText = await page.locator('.lib-root h2').first().innerText()
    assert.equal(headerText, '论文')
    const clear = page.locator('#lib-paper-list button').filter({ hasText: '清除条件' })
    await clear.click()
    const restored = await poll(
      page,
      () => {
        const snapshot = window.__RD_LIB_TEST__?.snapshot()
        if (!snapshot || snapshot.rows !== 50) return null
        const list = document.getElementById('lib-paper-list')
        if (!list || list.innerText.includes('没有匹配的论文')) return null
        const calls = snapshot.queryCalls
        if (calls.length <= 2) return null
        return {
          queries: calls.length,
          input: document.querySelector('input[aria-label="搜索论文"]')?.value ?? null,
        }
      },
      undefined,
      { message: 'R12 clearing filter-empty restores 50 rows', timeout: 8000 },
    )
    assert.equal(empty.queries, 2)
    assert.ok(restored.queries >= 3)
    assert.deepEqual(await page.evaluate(() => window.__RD_LIB_TEST__.snapshot().errors), [])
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
