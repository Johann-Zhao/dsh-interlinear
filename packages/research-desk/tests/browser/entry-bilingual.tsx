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
} from '../../src/client/bilingual/mirror-page'
import {
  BILINGUAL_MODEL_VERSION,
  type BilingualGraphicBox,
  type BilingualPageModel,
  type BilingualRawItem,
  buildBilingualModel,
} from '../../src/client/bilingual/model'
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
  /** T01: supply or withhold recorded drawing bounds after mount. */
  setGraphics(
    graphics: Array<{ x: number; y: number; width: number; height: number }> | undefined,
  ): void
  unmount(): void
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
  return extractBilingualPage(input)
}

function App(): React.ReactElement {
  const memoCacheRef = React.useRef<Map<number, BilingualMirrorMemo> | undefined>(undefined)
  const [active, setActive] = React.useState(true)
  const [graphics, setGraphics] = React.useState<BilingualGraphicBox[] | undefined>(
    () => state.graphics,
  )
  const [mounted, setMounted] = React.useState(true)
  setActiveExternal = setActive
  setGraphicsExternal = setGraphics
  setMountedExternal = setMounted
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
              forceToken: 0,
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
  setGraphics(next): void {
    state.graphics = next
    setGraphicsExternal?.(next)
  },
  unmount(): void {
    setMountedExternal?.(false)
  },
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
      : fixtureMode === 'two-tables' || fixtureMode === 'continuation'
        ? []
        : translationGraphics(overlay)
  const rootElement = document.getElementById('root')
  if (rootElement === null) throw new Error('missing #root')
  createRoot(rootElement).render(React.createElement(App))
  state.ready = true
}

void boot()
