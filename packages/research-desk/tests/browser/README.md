# Browser-layer tests (`tests/browser`)

Deterministic, offline browser smoke/regression tests for the real React 18 components and real PDF.js.
This is the only browser-test layer in the repo (no Vitest browser mode).

## Run

```powershell
# from the repo root (same as: npm run test:browser -w @local/research-desk)
npm run test:browser
```

Exit code is `0` only when every case passes; failures return `1` and print the assertion plus any
browser diagnostics. The Playwright Chromium build is downloaded once with `npx playwright install chromium`
(installed and verified on this machine). If that download is unavailable, use the system browser instead:

```powershell
$env:RD_BROWSER_CHANNEL = 'chrome'   # or 'msedge'; the default order is bundled Chromium -> chrome -> msedge
npm run test:browser
```

## What runs

`run.mjs` uses the existing esbuild to bundle `entry-workbench.tsx` / `entry-bilingual.tsx` with the real
`src/client` components, React 18.3.1, ReactDOM and the real PDF.js chunk (`src/client/pdf/entry.ts`, including
the inlined pdf.js worker/wasm assets) into an OS temp directory. A local `127.0.0.1` HTTP server (ephemeral port)
serves the HTML, bundles and the generated fixture PDF; headless Playwright drives a fresh browser context per case.
The temp directory is removed on success and kept on failure (screenshot + page text) for inspection.

Only the RPC transport is mocked, in-page:

- `tests/helpers/mini-pdf.mjs` — pure-source, deterministic 2-page PDF (4.7 KB): title/authors/abstract,
  two-column prose, a formula-like display line in a separate math face, a vector figure, caption and page-2 prose.
  Standard Type 1 fonts only; no external/copyright PDF is read, committed or served. All prose is written for this fixture.
- `entry-workbench.tsx` — seeds fake vault records and simulates latency per RPC method (`?delay=method:ms,...`).
- `entry-bilingual.tsx` — real `renderPage` + `translationGraphics` paints the source page and records drawing bounds,
  then mounts `BilingualMirrorPage` with real `extractBilingualPage`; `translate.inline` replies are delayed and the
  N-th call can be forced to fail (`?delay=...,failCall=N`). Its returned Chinese is a deterministic test placeholder.

Covered cases (4):

1. **Workbench library browsing** — shell renders while `library.query` is delayed; paper is absent until the reply;
   then the seeded title/authors and reader action appear, with the query/detail payloads and measured delay asserted.
2. **Workbench reader** — clicking the real open button transfers fixture bytes via `paper.pdfChunk`; real PDF.js paints
   page 1 (`canvas[data-painted="1"]`, non-empty dark pixels) and exposes the first-page selectable text layer; request
   order/payloads, page count and PDF.js counters are asserted.
3. **Bilingual mirror, progressive batches** — real PDF.js extraction yields two source columns (10 units); a display
   formula is preserved as cropped original pixels (real source canvas) and excluded from requests; with a delayed
   RPC the first 6-unit batch renders while the second is still pending, and the page settles when both return.
4. **Bilingual mirror, failure/retry** — when the second batch fails, the first batch stays translated, failed blocks fall
   back to source text and the retry banner appears; clicking retry requests only the failed units (no successful
   block is requested twice) and clears failures.

## Boundaries

- Not the real DSH desktop: the plugin loader, Host process, slot/locale services, Obsidian vault, file system side
  effects and real network are not exercised. RPC replies/errors are deterministic in-page mocks; component behavior,
  DOM and PDF.js rendering are real.
- No real model calls and no evaluation of translation/answer quality; placeholder Chinese is not a model output.
- No real user papers, notes, caches or vault paths are touched; paths in the mock are `/isolated/...` labels only.
- Not a pixel-perfect visual baseline, accessibility audit or performance benchmark. The PDF is deliberately tiny.
- These tests are not part of `npm run check` / production builds; `src` does not import anything under `tests/`.

## Adding a regression

1. Add a `test('area: expected behavior', async () => { ... })` case in `run.mjs` using the existing
   `withPage('artifact-name', async (page) => { ... })` and `poll(page, fn, arg, { message, timeout })` helpers.
2. Drive the real component through DOM/Playwright interactions and assert user-visible DOM plus the recorded
   `window.__RD_TEST__.snapshot()` RPC logs. Prefer specific, stable selectors (`data-rd-*`, button title) and
   wait on state, never fixed sleeps.
3. If new RPC methods are needed, add deterministic responses in the relevant entry's `handleRpc` (plus a default
   delay in `DEFAULT_DELAYS`), keeping all values as fixture data. Extend `mini-pdf.mjs` and its `MINI_PDF_META` if a new
   PDF layout is needed; keep it self-generated and deterministic.
4. A new entry/suite also needs registration in `buildSuites()` and `htmlDocument()`/`startServer()` in `run.mjs`.
5. Re-run `npm run test:browser` (and `npm run typecheck`); keep failure artifacts out of git (`tests/browser` has no
   generated output; temp files live under the OS temp directory).
