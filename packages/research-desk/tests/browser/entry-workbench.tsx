/**
 * Browser test entry: mounts the real Workbench component with an in-page
 * mock RPC connection and the real PDF.js chunk. No Host, vault, network or
 * user file is touched: every response comes from this file, and the only
 * PDF bytes are the generated fixture served by the local test server.
 */
import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { Workbench } from '../../src/client/index'
import * as pdfChunk from '../../src/client/pdf/entry'
import type { ParsedPage } from '../../src/shared/documents'

interface FixtureMeta {
  title: string
  pageCount: number
  pages: Array<{ page: number; width: number; height: number }>
}

interface RpcLogEntry {
  seq: number
  method: string
  payload: Record<string, unknown>
  startedAt: number
  finishedAt?: number
  durationMs?: number
  ok?: boolean
  error?: string
}

interface WorkbenchTestApi {
  snapshot(): {
    ready: boolean
    logs: RpcLogEntry[]
    errors: string[]
    delays: Record<string, number>
    pdfStats: { documentLoads: number; pageRenders: number }
  }
}

interface TestWindow {
  __RD_FIXTURE_META__: FixtureMeta
  __RD_TEST__?: WorkbenchTestApi
}

const testWindow = window as unknown as TestWindow
const fixtureMeta = testWindow.__RD_FIXTURE_META__
const params = new URL(location.href).searchParams

const DEFAULT_DELAYS: Record<string, number> = {
  'library.page': 180,
  'library.query': 180,
  'library.detail': 80,
  'vault.get': 90,
  'paper.open': 150,
  'paper.lastPage.get': 30,
  'paper.pdfChunk': 140,
}

function parseDelays(): Record<string, number> {
  const delays: Record<string, number> = { ...DEFAULT_DELAYS }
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
const state = {
  ready: false,
  bytes: new Uint8Array(),
  rpcSeq: 0,
  logs: [] as RpcLogEntry[],
  errors: [] as string[],
}

window.addEventListener('error', (event) => {
  state.errors.push(String(event.message))
})
window.addEventListener('unhandledrejection', (event) => {
  state.errors.push(String(event.reason))
})

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    window.setTimeout(resolve, ms)
  })

function base64Of(bytes: Uint8Array): string {
  let binary = ''
  const step = 0x8000
  for (let offset = 0; offset < bytes.length; offset += step) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + step))
  }
  return btoa(binary)
}

const PAPER_ID = 'fixture-paper'
const TITLE = fixtureMeta.title
const AUTHORS = ['Ada Lovelace', 'Alan Turing']
const YEAR = 2026
const NOTE_PATH = '/isolated/fixture-vault/Research/Papers/fixture-paper/fixture-paper.md'

const vaultSummary = {
  id: PAPER_ID,
  title: TITLE,
  authors: AUTHORS,
  year: YEAR,
  tags: ['fixture'],
  status: '待读' as const,
  summary: 'none' as const,
  file: NOTE_PATH,
}

const libraryItem = {
  ...vaultSummary,
  added: '2026-01-01',
  lastPage: 1,
  pageCount: fixtureMeta.pageCount,
  fileSize: state.bytes.length,
  highlightCount: 0,
  hasSummary: false,
}

const libraryCounts = {
  all: 1,
  pending: 1,
  reading: 0,
  read: 0,
  withSummary: 0,
  withHighlights: 0,
}

const workspacePaper = {
  id: PAPER_ID,
  title: TITLE,
  authors: AUTHORS,
  year: YEAR,
  aliases: [],
  tags: ['fixture'],
  projects: [],
  status: '待读' as const,
  added: '2026-01-01',
  lastPage: 1,
  pageCount: fixtureMeta.pageCount,
  summaryState: 'none' as const,
  hasSummary: false,
  highlightCount: 0,
  notePath: NOTE_PATH,
  noteRelativePath: 'Research/Papers/fixture-paper/fixture-paper.md',
  pdfPath: '/isolated/fixture-vault/Research/Papers/fixture-paper/fixture-paper.pdf',
  pdfRelativePath: 'Research/Papers/fixture-paper/fixture-paper.pdf',
  pdfAvailable: true,
  incompatibleFields: [],
  issues: [],
}

const workspacePageResult = {
  items: [workspacePaper],
  totalMatched: 1,
  totalAll: 1,
  facets: {
    status: { 待读: 1, 在读: 0, 已读: 0 },
    flags: { 'with-summary': 0, 'with-highlights': 0, 'needs-info': 0 },
    tags: [{ tag: 'fixture', count: 1 }],
    projects: [],
  },
  nextCursor: null,
  snapshotId: 'fixture-snapshot',
  issues: [],
  projects: [],
  vault: {
    root: '/isolated/fixture-vault',
    researchRoot: '/isolated/fixture-vault/Research',
    source: 'config',
    checkedAt: '2026-01-01T00:00:00.000Z',
  },
}

const workspaceDetail = {
  ...workspacePaper,
  summary: { state: 'none' as const, hasContent: false, markdown: '' },
  highlights: [],
  note: { hasMyNotesSection: false },
  related: [],
  bases: {},
}

function parsedPage(pageNumber: number): ParsedPage {
  const page = Math.min(Math.max(1, pageNumber), fixtureMeta.pageCount)
  const size = fixtureMeta.pages[page - 1] ?? { page, width: 612, height: 792 }
  return {
    page,
    width: size.width,
    height: size.height,
    text:
      page === 1
        ? 'A Reproducible Reading Fixture\nReading reproducible papers helps us check each claim against the original evidence.'
        : 'The second page confirms that pagination works.\nAll text in this fixture was written for this test harness and generated by local code.',
    lines: [],
    blocks: [],
  }
}

type RpcResponse = { ok: true; value: unknown } | { ok: false; error: { message: string } }

const ok = (value: unknown): RpcResponse => ({ ok: true, value })

function handleRpc(method: string, payload: Record<string, unknown>): RpcResponse {
  switch (method) {
    case 'ping':
      return ok({
        ok: true,
        version: 'browser-fixture',
        dataRoot: '/isolated/fixture-vault',
        time: '2026-01-01T00:00:00.000Z',
      })
    case 'library.page': {
      const collection = String(payload.collection ?? 'all')
      const visible = collection === 'all' || collection === 'pending'
      return ok({
        items: visible ? [libraryItem] : [],
        total: visible ? 1 : 0,
        counts: libraryCounts,
      })
    }
    case 'library.query':
      return ok(workspacePageResult)
    case 'library.detail':
      return ok(workspaceDetail)
    case 'vault.get':
      return ok({
        vaultRoot: '/isolated/fixture-vault',
        researchRoot: '/isolated/fixture-vault/Research',
        source: 'config',
        candidates: [],
        papers: [vaultSummary],
      })
    case 'paper.open':
      return ok({
        record: { id: PAPER_ID, title: TITLE, authors: AUTHORS, year: YEAR },
        pageCount: fixtureMeta.pageCount,
        page: parsedPage(1),
        pageSizes: fixtureMeta.pages,
        pdfSize: state.bytes.length,
      })
    case 'paper.lastPage.get':
      return ok(1)
    case 'paper.lastPage.set':
    case 'note.meta.set':
      return ok(undefined)
    case 'paper.page': {
      const requested = Number(payload.page ?? 1)
      return ok({ page: parsedPage(Number.isFinite(requested) ? requested : 1) })
    }
    case 'translate.attempt': {
      const page = Number(payload.page ?? 1)
      const units = Array.isArray(payload.units)
        ? (payload.units as Array<Record<string, unknown>>)
        : []
      return ok({
        page: Number.isFinite(page) ? page : 1,
        units: units.map((unit) => ({
          ...unit,
          zh: `〔测试占位译文〕${String(unit.text ?? '')}`,
        })),
        missingIds: [],
        rejected: [],
        cached: false,
        briefStatus: 'ready',
      })
    }
    case 'translate.repair':
      return ok({ page: 1, units: [], missingIds: [], rejected: [], cached: false })
    case 'paper.pdfChunk': {
      const offset = Number(payload.offset ?? 0)
      const length = Number(payload.length ?? 1024 * 1024)
      const from = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0
      const size = Number.isFinite(length) ? Math.max(0, Math.floor(length)) : 1024 * 1024
      const part = state.bytes.subarray(from, Math.min(state.bytes.length, from + size))
      return ok({ base64: base64Of(part), bytesRead: part.length })
    }
    case 'highlight.list':
    case 'highlight.remove':
      return ok([])
    case 'context.prepare':
      return ok({
        id: PAPER_ID,
        title: TITLE,
        pageCount: fixtureMeta.pageCount,
        chars: 2300,
        keywords: ['fixture', 'pagination'],
        cached: true,
        coverage: {
          totalPages: fixtureMeta.pageCount,
          includedPages: Array.from({ length: fixtureMeta.pageCount }, (_, index) => index + 1),
          omittedPages: [],
          sentChars: 2300,
          totalChars: 2300,
          estimatedTokens: 575,
          truncated: false,
        },
      })
    case 'summary.get':
      return ok(undefined)
    case 'note.meta.get':
      return ok({
        id: PAPER_ID,
        tags: ['fixture'],
        status: '待读',
        title: TITLE,
        authors: AUTHORS,
        year: YEAR,
      })
    case 'paper.search':
      return ok([])
    case 'note.preview':
      return ok('# A Reproducible Reading Fixture\n')
    default:
      return ok(undefined)
  }
}

async function callRpc(method: string, payload: Record<string, unknown>): Promise<RpcResponse> {
  const seq = ++state.rpcSeq
  const log: RpcLogEntry = { seq, method, payload, startedAt: performance.now() }
  state.logs.push(log)
  try {
    const delay = delays[method] ?? 0
    if (delay > 0) await sleep(delay)
    const response = handleRpc(method, payload)
    log.finishedAt = performance.now()
    log.durationMs = log.finishedAt - log.startedAt
    log.ok = response.ok
    if (!response.ok) log.error = response.error.message
    return response
  } catch (error) {
    log.finishedAt = performance.now()
    log.durationMs = log.finishedAt - log.startedAt
    log.ok = false
    log.error = error instanceof Error ? error.message : String(error)
    throw error
  }
}

type WorkbenchConnection = NonNullable<React.ComponentProps<typeof Workbench>['connection']>

const connection = {
  rpc: {
    call: async (_channel: string, method: string, payload?: Record<string, unknown>) =>
      await callRpc(method, payload ?? {}),
  },
} as unknown as WorkbenchConnection

const MESSAGES: Record<string, string> = {
  'tab.label': '科研工作台',
  'page.title': '科研工作台',
  'page.subtitle': '把一篇论文真正读懂，而不是囤五十篇。',
  'bridge.ok': '插件桥接正常',
  'bridge.loading': '正在连接 Host…',
  'bridge.error': '插件桥接不可用',
  'bridge.unavailable': 'DSH 连接服务不可用',
  'field.dataRoot': '数据目录',
  'field.version': '插件版本',
  'field.time': 'Host 时间',
  'library.title': '论文库',
  'library.import': '导入这篇 PDF',
  'library.refresh': '刷新',
  'library.empty': '库还是空的。填入本地 PDF 路径后点「导入」。',
  'library.pathLabel': 'PDF 路径',
  'library.importing': '正在解析、抓元数据、分类并入库…',
  'library.listLoadFailed': '读取论文库失败',
  'library.importFailed': '导入失败',
}
const translate = (key: string): string => MESSAGES[key] ?? key

function App(): React.ReactElement {
  return React.createElement(
    'div',
    {
      id: 'wb-root',
      // Mirror the real DSH panel: a fixed-height host gives Workbench's own
      // [data-rd-scroll-root="page"] the viewport height it expects, so its
      // sticky command bar can be verified against the real scroll container.
      style: { width: '100%', height: '100vh', overflow: 'hidden', background: '#f6f7f9' },
    },
    React.createElement(Workbench, { connection, t: translate }),
  )
}

const api: WorkbenchTestApi = {
  snapshot: () => ({
    ready: state.ready,
    logs: state.logs.map((entry) => ({
      ...entry,
      payload: JSON.parse(JSON.stringify(entry.payload)) as Record<string, unknown>,
    })),
    errors: [...state.errors],
    delays: { ...delays },
    pdfStats: pdfChunk.pdfStats(),
  }),
}
testWindow.__RD_TEST__ = api

async function boot(): Promise<void> {
  const response = await fetch('/fixtures/reading-fixture.pdf', { cache: 'no-store' })
  if (!response.ok) throw new Error(`fixture fetch failed: ${response.status}`)
  state.bytes = new Uint8Array(await response.arrayBuffer())
  globalThis.__RD_LOAD_CHUNK__ = async () => pdfChunk
  const rootElement = document.getElementById('root')
  if (rootElement === null) throw new Error('missing #root')
  createRoot(rootElement).render(React.createElement(App))
  state.ready = true
}

void boot()
