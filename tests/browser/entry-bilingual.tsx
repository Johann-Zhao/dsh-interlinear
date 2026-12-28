/**
 * Browser test entry: mounts the real BilingualMirrorPage over the real PDF.js
 * extraction entry (`extractBilingualPage`). Only the RPC transport is mocked
 * in-page so delays, failures and retries are deterministic and offline.
 */
import * as React from 'react'
import { createRoot } from 'react-dom/client'
import {
  type BilingualMirrorMemo,
  BilingualMirrorPage,
  type BilingualPageStatus,
  clearBilingualMemoCache,
} from '../../src/client/bilingual/mirror-page'
import {
  attachMedia,
  BILINGUAL_MODEL_VERSION,
  type BilingualGraphicBox,
  type BilingualPageModel,
  type BilingualRawItem,
  buildBilingualModel,
} from '../../src/client/bilingual/model'
import {
  prefetchTablePageAttachment,
  type TableContinuationStats,
  tableContinuationStoreStats,
} from '../../src/client/bilingual/table-continuation-store'
import {
  type InlineToolbarModel,
  inlineToolbarModel,
} from '../../src/client/bilingual/toolbar-status'
import {
  type ClientDiagnosticEvent,
  createClientDiagnostics,
} from '../../src/client/client-diagnostics'
import {
  extractBilingualPage,
  pdfStats,
  renderPage,
  translationGraphics,
} from '../../src/client/pdf/entry'
import type { InlineTranslationRequest, InlineTranslationResult } from '../../src/shared/translate'

interface FixtureMeta {
  title: string
  pageCount: number
  pages: Array<{ page: number; width: number; height: number }>
}

interface RpcLogEntry {
  seq: number
  endpoint: string
  payload: Record<string, unknown>
  startedAt: number
  finishedAt?: number
  durationMs?: number
  ok?: boolean
  error?: string
}

interface BilingualTestApi {
  setActive(active: boolean): void
  /** E01 mid-run toggle: flip opt-in diagnostics after the initial render. */
  setDiagnosticsEnabled(enabled: boolean): void
  /** E01: rotate forceToken on the regular bilingual harness for a next run. */
  forceRefresh(): void
  /** T01: supply or withhold recorded drawing bounds after mount. */
  setGraphics(
    graphics: Array<{ x: number; y: number; width: number; height: number }> | undefined,
  ): void
  unmount(): void
  /** T05 continuation-jump parent harness: move the single mounted target page. */
  jumpTo(page: number): void
  /** T05: switch paper/document identity like reopening a paper (clears per-paper memo). */
  switchContinuationScope(scope: {
    paperId: string
    documentKey: string
    bytesKey: string
    failPrev?: boolean
  }): void
  /** T05: remount the current page without changing paper/document/page identity. */
  remountContinuationPage(): void
  continuationStats(): TableContinuationStats
  extractCalls(): Array<{
    page: number
    paperId: string
    documentKey?: string
    source: 'mirror' | 'prefetch'
  }>
  toolbar(): InlineToolbarModel | undefined
  snapshot(): {
    ready: boolean
    modelVersion: string
    rpcLogs: RpcLogEntry[]
    statuses: BilingualPageStatus[]
    heights: Record<number, number>
    errors: string[]
    diagEvents: ClientDiagnosticEvent[]
    pdfStats: { documentLoads: number; pageRenders: number }
    graphicBoxes: number
    graphics: Array<{ x: number; y: number; width: number; height: number }>
    continuation: TableContinuationStats
    extracts: Array<{
      page: number
      paperId: string
      documentKey?: string
      source: 'mirror' | 'prefetch'
    }>
  }
}

interface TestWindow {
  __RD_FIXTURE_META__: FixtureMeta
  __RD_TEST__?: BilingualTestApi
}

const testWindow = window as unknown as TestWindow
const fixtureMeta = testWindow.__RD_FIXTURE_META__
const params = new URL(location.href).searchParams

function parseDelays(): Record<string, number> {
  const delays: Record<string, number> = {}
  const spec = params.get('delay')
  if (spec === null) return delays
  for (const item of spec.split(',')) {
    const [endpoint, rawValue] = item.split(':')
    const value = Number(rawValue)
    if (endpoint !== undefined && endpoint.length > 0 && Number.isFinite(value) && value >= 0) {
      delays[endpoint] = value
    }
  }
  return delays
}

const delays = parseDelays()
const failCall = Number(params.get('failCall') ?? '0')
const fixtureMode = params.get('fixture') ?? 'default'
const partialMode = params.get('partial') === '1'
let partialServed = false

const state = {
  ready: false,
  bytes: new Uint8Array(),
  sourceCanvas: undefined as HTMLCanvasElement | undefined,
  graphics: undefined as Array<{ x: number; y: number; width: number; height: number }> | undefined,
  rpcSeq: 0,
  rpcLogs: [] as RpcLogEntry[],
  statuses: [] as BilingualPageStatus[],
  heights: {} as Record<number, number>,
  errors: [] as string[],
  diagEvents: [] as ClientDiagnosticEvent[],
}

const diagnostics = createClientDiagnostics({
  enabled: params.get('diag') === '1',
  send: (event) => {
    state.diagEvents.push({ ...event })
  },
})

let setActiveExternal: ((active: boolean) => void) | undefined
let setGraphicsExternal:
  | ((graphics: Array<{ x: number; y: number; width: number; height: number }> | undefined) => void)
  | undefined
let setMountedExternal: ((mounted: boolean) => void) | undefined
let setForceTokenExternal: ((update: (current: number) => number) => void) | undefined
let jumpContinuationExternal: ((page: number) => void) | undefined
let switchContinuationExternal:
  | ((scope: {
      paperId: string
      documentKey: string
      bytesKey: string
      failPrev?: boolean
    }) => void)
  | undefined
let remountContinuationExternal: (() => void) | undefined
let activeContinuationCache: Map<number, BilingualMirrorMemo> | undefined

interface ContinuationExtractCall {
  page: number
  paperId: string
  documentKey?: string
  source: 'mirror' | 'prefetch'
}

interface ContinuationScope {
  paperId: string
  documentKey: string
  bytesKey: string
  failPrev?: boolean
}

const continuationExtracts: ContinuationExtractCall[] = []
const EMPTY_CONTINUATION_STATS: TableContinuationStats = {
  mountedPages: [],
  prefetchedPages: [],
  prefetchedCount: 0,
  inFlight: 0,
  generation: 0,
}

function currentContinuationStats(): TableContinuationStats {
  return activeContinuationCache === undefined
    ? { ...EMPTY_CONTINUATION_STATS }
    : tableContinuationStoreStats(activeContinuationCache)
}

window.addEventListener('error', (event) => {
  state.errors.push(String(event.message))
})
window.addEventListener('unhandledrejection', (event) => {
  state.errors.push(String(event.reason))
})

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    const onAbort = (): void => {
      window.clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })

const rpc = async <T,>(
  endpoint: string,
  payload: Record<string, unknown> = {},
  options: { signal?: AbortSignal } = {},
): Promise<T | undefined> => {
  const seq = ++state.rpcSeq
  // Keep the existing delay/failure fixture vocabulary while the product
  // moves from the legacy single-call endpoint to staged translation.
  const logicalEndpoint = endpoint === 'translate.attempt' ? 'translate.inline' : endpoint
  const log: RpcLogEntry = {
    seq,
    endpoint: logicalEndpoint,
    payload,
    startedAt: performance.now(),
  }
  state.rpcLogs.push(log)
  try {
    if (options.signal?.aborted === true) throw new DOMException('Aborted', 'AbortError')
    const delay = delays[logicalEndpoint] ?? 0
    if (delay > 0) await sleep(delay, options.signal)
    if (logicalEndpoint !== 'translate.inline') {
      log.finishedAt = performance.now()
      log.durationMs = log.finishedAt - log.startedAt
      log.ok = true
      return undefined
    }
    if (failCall === seq) throw new Error('模拟翻译服务暂不可用')
    const request = payload as unknown as InlineTranslationRequest
    if (fixtureMode === 'partial-pending' && partialMode) {
      if (!partialServed && request.units.length >= 2) {
        partialServed = true
        const cachedUnit = request.units[0]
        const pendingUnit = request.units[1]
        if (cachedUnit === undefined || pendingUnit === undefined) {
          throw new Error('partial-pending fixture requires two source units')
        }
        const partial: InlineTranslationResult = {
          page: request.page,
          units: [{ ...cachedUnit, zh: '〔测试占位译文〕第一段' }],
          missingIds: [pendingUnit.id],
          pendingIds: [pendingUnit.id],
          cached: true,
          briefStatus: 'ready',
        }
        log.finishedAt = performance.now()
        log.durationMs = log.finishedAt - log.startedAt
        log.ok = true
        return partial as T
      }
      await sleep(350, options.signal)
      const follow: InlineTranslationResult = {
        page: request.page,
        units: request.units.map((unit) => ({
          ...unit,
          zh: '〔测试占位译文〕第二段',
        })),
        missingIds: [],
        cached: false,
        briefStatus: 'ready',
      }
      log.finishedAt = performance.now()
      log.durationMs = log.finishedAt - log.startedAt
      log.ok = true
      return follow as T
    }
    const result: InlineTranslationResult = {
      page: request.page,
      units: request.units.map((unit) => ({
        ...unit,
        zh: `〔测试占位译文〕${unit.text}`,
      })),
      missingIds: [],
      cached: false,
    }
    log.finishedAt = performance.now()
    log.durationMs = log.finishedAt - log.startedAt
    log.ok = true
    return result as T
  } catch (error) {
    if (log.finishedAt === undefined) {
      log.finishedAt = performance.now()
      log.durationMs = log.finishedAt - log.startedAt
      log.ok = false
      log.error = error instanceof Error ? error.message : String(error)
    }
    throw error
  }
}

const onHeight = (page: number, height: number): void => {
  state.heights[page] = height
}

const onStatus = (status: BilingualPageStatus): void => {
  state.statuses.push({ ...status })
}

function syntheticLine(
  str: string,
  x: number,
  baseline: number,
  width: number,
  fontName = 'body',
): BilingualRawItem {
  return { str, transform: [10, 0, 0, 10, x, baseline], width, height: 10, fontName }
}

function syntheticParagraph(index: number, length = 520): string {
  const stem = `Paragraph ${index} reports measured accuracy and latency across the evaluation settings while preserving the original benchmark evidence. `
  let text = stem.repeat(Math.ceil(length / stem.length)).slice(0, length)
  if (!text.endsWith('.')) text = `${text.slice(0, length - 1)}.`
  return text
}

/** T01 replay: two aligned tables, their captions and nine prose blocks (11 units / 4 batches). */
function syntheticTwoTableModel(page: number): BilingualPageModel {
  const items: BilingualRawItem[] = [
    syntheticLine('Table 1. Accuracy and latency on the held-out benchmark.', 110, 100, 330),
    syntheticLine('Model', 100, 130, 25),
    syntheticLine('Acc.', 205, 130, 25),
    syntheticLine('Latency', 265, 130, 35),
    syntheticLine('Fast-RUA', 100, 145, 40),
    syntheticLine('84.10', 205, 145, 25),
    syntheticLine('12.30', 265, 145, 25),
    syntheticLine('Baseline', 100, 160, 40),
    syntheticLine('70.25', 205, 160, 25),
    syntheticLine('18.40', 265, 160, 25),
    syntheticLine('Ablation', 100, 175, 40),
    syntheticLine('61.40', 205, 175, 25),
    syntheticLine('21.80', 265, 175, 25),
    syntheticLine(syntheticParagraph(1), 72, 210, 468),
    syntheticLine(syntheticParagraph(2), 72, 240, 468),
    syntheticLine(syntheticParagraph(3), 72, 270, 468),
    syntheticLine(syntheticParagraph(4), 72, 300, 468),
    syntheticLine('Table 2. Ablation results across evaluation settings.', 110, 335, 330),
    syntheticLine('Model', 100, 365, 25),
    syntheticLine('Score', 205, 365, 30),
    syntheticLine('Delta', 265, 365, 30),
    syntheticLine('Fast-RUA', 100, 380, 40),
    syntheticLine('91.20', 205, 380, 25),
    syntheticLine('+2.10', 265, 380, 25),
    syntheticLine('Baseline', 100, 395, 40),
    syntheticLine('88.40', 205, 395, 25),
    syntheticLine('+0.80', 265, 395, 25),
    syntheticLine('Ablation', 100, 410, 40),
    syntheticLine('86.10', 205, 410, 25),
    syntheticLine('-1.10', 265, 410, 25),
    syntheticLine(syntheticParagraph(5), 72, 445, 468),
    syntheticLine(syntheticParagraph(6), 72, 475, 468),
    syntheticLine(syntheticParagraph(7), 72, 505, 468),
    syntheticLine(syntheticParagraph(8), 72, 535, 468),
    syntheticLine(syntheticParagraph(9), 72, 565, 468),
  ]
  return buildBilingualModel({ page, width: 612, height: 792, items })
}

/** T01 late-media replay: without rules the numeric row is ordinary text. */
function syntheticLateMediaModel(page: number): BilingualPageModel {
  return buildBilingualModel({
    page,
    width: 612,
    height: 792,
    items: [
      syntheticLine('Table 9', 100, 100, 35),
      syntheticLine('84.10 12.30 70.25', 120, 145, 150),
      syntheticLine(
        'The measured values above are preserved as original table pixels.',
        72,
        240,
        340,
      ),
    ],
  })
}

/** T07 partial-pending replay: two prose blocks, first cached, second deferred. */
function syntheticPartialPendingModel(page: number): BilingualPageModel {
  return buildBilingualModel({
    page,
    width: 612,
    height: 792,
    items: [
      syntheticLine('The first paragraph is already translated.', 72, 110, 330),
      syntheticLine('The second paragraph is requested separately.', 72, 150, 330),
    ],
  })
}

function syntheticAlignedRows(startBaseline: number): BilingualRawItem[] {
  return [
    syntheticLine('Model', 100, startBaseline, 25),
    syntheticLine('Acc.', 205, startBaseline, 25),
    syntheticLine('Latency', 265, startBaseline, 35),
    syntheticLine('Fast-RUA', 100, startBaseline + 15, 40),
    syntheticLine('84.10', 205, startBaseline + 15, 25),
    syntheticLine('12.30', 265, startBaseline + 15, 25),
    syntheticLine('Baseline', 100, startBaseline + 30, 40),
    syntheticLine('70.25', 205, startBaseline + 30, 25),
    syntheticLine('18.40', 265, startBaseline + 30, 25),
    syntheticLine('Ablation', 100, startBaseline + 45, 40),
    syntheticLine('61.40', 205, startBaseline + 45, 25),
    syntheticLine('21.80', 265, startBaseline + 45, 25),
  ]
}

/** T05 replay: page 9 repeats the bare "Table 2" label and header of page 8. */
function syntheticContinuationModel(page: number): BilingualPageModel {
  const onFirstPage = page === 8
  return buildBilingualModel({
    page,
    width: 612,
    height: 792,
    items: [
      syntheticLine('Table 2', 183, onFirstPage ? 500 : 80, 35),
      ...syntheticAlignedRows(onFirstPage ? 530 : 110),
    ],
  })
}

async function extractForMirror(input: {
  bytes: Uint8Array
  pageNumber: number
}): Promise<BilingualPageModel> {
  if (fixtureMode === 'two-tables') return syntheticTwoTableModel(input.pageNumber)
  if (fixtureMode === 'late-media') return syntheticLateMediaModel(input.pageNumber)
  if (fixtureMode === 'continuation') return syntheticContinuationModel(input.pageNumber)
  if (fixtureMode === 'partial-pending') return syntheticPartialPendingModel(input.pageNumber)
  return extractBilingualPage(input)
}

/**
 * T05 component replay: only the target page has a mounted real MirrorPage.
 * The parent harness mirrors index.tsx: on open/jump it prefetches the
 * previous page model through the session helper (parsing only, no
 * translation), clears the per-paper memo on paper/document switch, and lets
 * the mounted target page link against the prefetched neighbor. Models are
 * synthetic; MirrorPage, the continuation store, extraction calls and RPC
 * logs are the real product paths.
 */
function ContinuationJumpApp(): React.ReactElement {
  const memoCacheRef = React.useRef<Map<number, BilingualMirrorMemo> | undefined>(undefined)
  if (memoCacheRef.current === undefined) memoCacheRef.current = new Map()
  const memoCache = memoCacheRef.current
  activeContinuationCache = memoCache
  const bytesMapRef = React.useRef(new Map<string, Uint8Array>())
  const delayPrev = Math.max(0, Number(params.get('delayPrev') ?? '0') || 0)
  const [scope, setScope] = React.useState<ContinuationScope>({
    paperId: 'paper-a',
    documentKey: 'doc-a1',
    bytesKey: 'a',
  })
  const [page, setPage] = React.useState(9)
  const [mountToken, setMountToken] = React.useState(0)
  const scopeRef = React.useRef(scope)
  scopeRef.current = scope
  const pageRef = React.useRef(page)
  pageRef.current = page

  jumpContinuationExternal = (next: number): void => {
    if (!Number.isFinite(next)) return
    setPage(Math.max(1, Math.trunc(next)))
  }
  remountContinuationExternal = (): void => {
    setMountToken((current) => current + 1)
  }
  switchContinuationExternal = (next: ContinuationScope): void => {
    // Mirrors opening another paper/document in Workbench: the per-paper memo
    // and its table attachment scope are discarded before the new paper shows.
    clearBilingualMemoCache(memoCache)
    setScope({ ...next })
    setPage(9)
    setMountToken((current) => current + 1)
  }

  const bytesForScope = (wanted: ContinuationScope): Uint8Array => {
    const existing = bytesMapRef.current.get(wanted.bytesKey)
    if (existing !== undefined) return existing
    const next = wanted.bytesKey === 'a' ? state.bytes : state.bytes.slice()
    bytesMapRef.current.set(wanted.bytesKey, next)
    return next
  }
  const bytes = bytesForScope(scope)

  React.useEffect(() => {
    if (page <= 1) return
    let alive = true
    const currentScope = scope
    const wantedPage = page - 1
    const scopeBytes = bytesMapRef.current.get(currentScope.bytesKey)
    if (scopeBytes === undefined) return
    void prefetchTablePageAttachment(memoCache, {
      paperId: currentScope.paperId,
      bytes: scopeBytes,
      page: wantedPage,
      documentKey: currentScope.documentKey,
      load: async () => {
        continuationExtracts.push({
          page: wantedPage,
          paperId: currentScope.paperId,
          documentKey: currentScope.documentKey,
          source: 'prefetch',
        })
        if (currentScope.failPrev === true) throw new Error('模拟上页表格解析失败')
        if (delayPrev > 0) {
          await new Promise((resolve) => {
            window.setTimeout(resolve, delayPrev)
          })
        }
        // Parent-side local table parse (no translation): normalize the raw
        // extracted page into the table/caption model used for link metadata.
        return attachMedia(syntheticContinuationModel(wantedPage), [])
      },
      isCurrent: () =>
        alive &&
        scopeRef.current === currentScope &&
        pageRef.current === page &&
        activeContinuationCache === memoCache,
    })
    return () => {
      alive = false
    }
  }, [delayPrev, memoCache, mountToken, page, scope])

  const extract = React.useCallback(
    async ({
      pageNumber,
    }: {
      bytes: Uint8Array
      pageNumber: number
    }): Promise<BilingualPageModel> => {
      continuationExtracts.push({
        page: pageNumber,
        paperId: scope.paperId,
        documentKey: scope.documentKey,
        source: 'mirror',
      })
      return syntheticContinuationModel(pageNumber)
    },
    [scope],
  )
  const source = fixtureMeta.pages[0] ?? { page: 1, width: 612, height: 792 }
  return React.createElement(
    'div',
    {
      style: {
        minHeight: '100vh',
        padding: '24px',
        background: '#eef0f3',
        boxSizing: 'border-box',
      },
    },
    React.createElement(
      'div',
      { 'data-rd-test-frame': '1', style: { width: '740px', margin: '0 auto' } },
      React.createElement(BilingualMirrorPage, {
        key: `${scope.paperId}:${scope.documentKey}:${page}:${mountToken}`,
        paperId: scope.paperId,
        page,
        documentKey: scope.documentKey,
        active: true,
        bytes,
        displayWidth: 740,
        sourceWidth: source.width,
        sourceHeight: source.height,
        sourceCanvas: state.sourceCanvas,
        graphics: [],
        sourceRevision: 0,
        includeReferences: false,
        forceToken: 0,
        rpc,
        extract,
        onHeight,
        onStatus,
        memoCache,
        diagnostics,
      }),
    ),
  )
}

function App(): React.ReactElement {
  const memoCacheRef = React.useRef<Map<number, BilingualMirrorMemo> | undefined>(undefined)
  const [active, setActive] = React.useState(true)
  const [graphics, setGraphics] = React.useState<BilingualGraphicBox[] | undefined>(
    () => state.graphics,
  )
  const [mounted, setMounted] = React.useState(true)
  const [forceToken, setForceToken] = React.useState(0)
  setActiveExternal = setActive
  setGraphicsExternal = setGraphics
  setMountedExternal = setMounted
  setForceTokenExternal = setForceToken
  if (memoCacheRef.current === undefined) memoCacheRef.current = new Map()
  const memoCache = memoCacheRef.current
  const source = fixtureMeta.pages[0] ?? { page: 1, width: 612, height: 792 }
  const pages =
    fixtureMode === 'two-tables'
      ? [8]
      : fixtureMode === 'late-media'
        ? [10]
        : fixtureMode === 'continuation'
          ? [8, 9]
          : [1]
  return React.createElement(
    'div',
    {
      style: {
        minHeight: '100vh',
        padding: '24px',
        background: '#eef0f3',
        boxSizing: 'border-box',
      },
    },
    React.createElement(
      'div',
      { 'data-rd-test-frame': '1', style: { width: '740px', margin: '0 auto' } },
      mounted
        ? pages.map((page) =>
            React.createElement(BilingualMirrorPage, {
              key: `fixture-page-${page}`,
              paperId: 'fixture-paper',
              page,
              active,
              bytes: state.bytes,
              displayWidth: 740,
              sourceWidth: source.width,
              sourceHeight: source.height,
              sourceCanvas: state.sourceCanvas,
              ...(graphics === undefined ? {} : { graphics }),
              sourceRevision: 0,
              includeReferences: false,
              forceToken,
              rpc,
              extract: extractForMirror,
              onHeight,
              onStatus,
              memoCache,
              diagnostics,
            }),
          )
        : null,
    ),
  )
}

const api: BilingualTestApi = {
  setActive(next: boolean): void {
    setActiveExternal?.(next)
  },
  setDiagnosticsEnabled(enabled: boolean): void {
    diagnostics.setEnabled(enabled)
  },
  forceRefresh(): void {
    setForceTokenExternal?.((current) => current + 1)
  },
  setGraphics(next): void {
    state.graphics = next
    setGraphicsExternal?.(next)
  },
  unmount(): void {
    setMountedExternal?.(false)
  },
  jumpTo(page: number): void {
    jumpContinuationExternal?.(page)
  },
  switchContinuationScope(scope): void {
    switchContinuationExternal?.(scope)
  },
  remountContinuationPage(): void {
    remountContinuationExternal?.()
  },
  continuationStats: currentContinuationStats,
  extractCalls: () => continuationExtracts.map((entry) => ({ ...entry })),
  toolbar: () => inlineToolbarModel(state.statuses.at(-1)),
  snapshot: () => {
    const graphics = state.graphics ?? []
    return {
      ready: state.ready,
      modelVersion: BILINGUAL_MODEL_VERSION,
      rpcLogs: state.rpcLogs.map((entry) => ({
        ...entry,
        payload: JSON.parse(JSON.stringify(entry.payload)) as Record<string, unknown>,
      })),
      statuses: state.statuses.map((status) => ({ ...status })),
      heights: { ...state.heights },
      errors: [...state.errors],
      diagEvents: state.diagEvents.map((event) => ({ ...event })),
      pdfStats: pdfStats(),
      graphicBoxes: graphics.length,
      graphics: graphics.map((box) => ({ ...box })),
      continuation: currentContinuationStats(),
      extracts: continuationExtracts.map((entry) => ({ ...entry })),
    }
  },
}
testWindow.__RD_TEST__ = api

async function boot(): Promise<void> {
  const response = await fetch('/fixtures/reading-fixture.pdf', { cache: 'no-store' })
  if (!response.ok) throw new Error(`fixture fetch failed: ${response.status}`)
  state.bytes = new Uint8Array(await response.arrayBuffer())
  // Paint the real PDF page first (as the reader does) so the mirror page
  // receives genuine source pixels and recorded drawing bounds. Translation
  // is gated on this painted-media contract.
  const sourceCanvas = document.createElement('canvas')
  const overlay = document.createElement('div')
  const host = document.createElement('div')
  host.id = 'rd-source-host'
  host.setAttribute('aria-hidden', 'true')
  host.style.cssText = 'position:absolute;left:-10000px;top:0;visibility:hidden'
  host.appendChild(overlay)
  document.body.appendChild(host)
  await renderPage({
    bytes: state.bytes,
    pageNumber: 1,
    scale: 1.5,
    canvas: sourceCanvas,
    overlay,
    collectGraphics: true,
  })
  state.sourceCanvas = sourceCanvas
  state.graphics =
    fixtureMode === 'late-media'
      ? undefined
      : fixtureMode === 'two-tables' ||
          fixtureMode === 'continuation' ||
          fixtureMode === 'continuation-jump' ||
          fixtureMode === 'partial-pending'
        ? []
        : translationGraphics(overlay)
  const rootElement = document.getElementById('root')
  if (rootElement === null) throw new Error('missing #root')
  createRoot(rootElement).render(
    React.createElement(fixtureMode === 'continuation-jump' ? ContinuationJumpApp : App),
  )
  state.ready = true
}

void boot()
