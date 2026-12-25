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
import { BILINGUAL_MODEL_VERSION } from '../../src/client/bilingual/model'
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

const state = {
  ready: false,
  bytes: new Uint8Array(),
  sourceCanvas: undefined as HTMLCanvasElement | undefined,
  graphics: [] as Array<{ x: number; y: number; width: number; height: number }>,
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

function App(): React.ReactElement {
  const memoCacheRef = React.useRef<Map<number, BilingualMirrorMemo> | undefined>(undefined)
  const [active, setActive] = React.useState(true)
  setActiveExternal = setActive
  if (memoCacheRef.current === undefined) memoCacheRef.current = new Map()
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
        paperId: 'fixture-paper',
        page: 1,
        active,
        bytes: state.bytes,
        displayWidth: 740,
        sourceWidth: source.width,
        sourceHeight: source.height,
        sourceCanvas: state.sourceCanvas,
        graphics: state.graphics,
        sourceRevision: 0,
        includeReferences: false,
        forceToken: 0,
        rpc,
        extract: extractBilingualPage,
        onHeight,
        onStatus,
        memoCache: memoCacheRef.current,
        diagnostics,
      }),
    ),
  )
}

const api: BilingualTestApi = {
  setActive(next: boolean): void {
    setActiveExternal?.(next)
  },
  snapshot: () => ({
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
    graphicBoxes: state.graphics.length,
    graphics: state.graphics.map((box) => ({ ...box })),
  }),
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
  state.graphics = translationGraphics(overlay)
  const rootElement = document.getElementById('root')
  if (rootElement === null) throw new Error('missing #root')
  createRoot(rootElement).render(React.createElement(App))
  state.ready = true
}

void boot()
