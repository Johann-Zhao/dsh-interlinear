/**
 * Browser test entry: mounts the real Workbench component with an in-page
 * mock RPC connection and the real PDF.js chunk. No Host, vault, network or
 * user file is touched: every response comes from this file, and the only
 * PDF bytes are the generated fixture served by the local test server.
 */
import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { createRecoverableConnection } from '../../src/client/connection-recovery'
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
  errorCode?: string
  /** T09: the Workbench wrapper forwarded an AbortSignal to the connection. */
  signalProvided?: boolean
  /** T09 fixture deliberately finishes the old reply; record whether the caller had aborted it. */
  signalAbortedAtFinish?: boolean
}

/** R05 thumbnail replay: one call of the mocked `renderThumbnails`. */
interface ThumbCall {
  index: number
  pages: number[]
  startedAt: number
  finishedAt?: number
  failed?: boolean
}

interface WorkbenchTestApi {
  snapshot(): {
    ready: boolean
    logs: RpcLogEntry[]
    errors: string[]
    delays: Record<string, number>
    pdfStats: { documentLoads: number; pageRenders: number }
    pdfModuleLoads: number
    connectionOnline: boolean
    thumbs: { calls: ThumbCall[] }
    documents: Record<string, { contentKey: string; contentSha256: string }>
    diagEvents: Array<Record<string, unknown>>
  }
  /** A04 browser replay controls: override one method/paper delay at runtime. */
  setDelay(method: string, paperId: string | null, ms: number): void
  /** L01: toggle the mock connection service for offline/recovery replays. */
  setConnectionOnline(online: boolean): void
  /** Queue deterministic responses (and optional per-call delays) for a method/paper. */
  queue(
    method: string,
    paperId: string | null,
    entries: Array<{ delay?: number; value: unknown }>,
  ): void
  /** D04 replay: switch the mock PDF identity for one paper. */
  rotateDocument(paperId: string, suffix: string): { contentKey: string; contentSha256: string }
  /** D04 replay: rotate after N successful pdfChunk replies for that paper. */
  rotateAfterChunks(paperId: string, count: number, suffix: string): void
  /** D01 replay: current mock summary plus its write intent. */
  summarySnapshot(paperId?: string): {
    markdown: string
    state: 'ai' | 'edited'
    signature: string
    hasContent: boolean
    writeIntent: {
      vaultRoot: string
      paperId: string
      documentKey: string
      sourceFingerprint: string
      baseSignature: string
    }
  }
  /** D01 replay: simulate an external Obsidian summary edit. */
  setSummaryState(paperId: string, markdown: string, state?: 'ai' | 'edited'): void
  /** D03 replay: current mock note metadata. */
  noteMetaSnapshot(paperId?: string): {
    id: string
    tags: string[]
    status: '待读' | '在读' | '已读'
    lastPage: number | null
  }
  /** D03 replay: seed a test's starting metadata before opening. */
  setNoteMetaState(
    paperId: string,
    meta: { tags: string[]; status: '待读' | '在读' | '已读'; lastPage: number | null },
  ): void
  /** D03 replay: simulate an external Obsidian metadata edit. */
  externalNoteChange(
    paperId: string,
    patch: Partial<{ tags: string[]; status: '待读' | '在读' | '已读'; lastPage: number | null }>,
  ): void
}

interface TestWindow {
  __RD_FIXTURE_META__: FixtureMeta
  __RD_TEST__?: WorkbenchTestApi
}

const testWindow = window as unknown as TestWindow
const fixtureMeta = testWindow.__RD_FIXTURE_META__
const params = new URL(location.href).searchParams
const a04Mode = params.get('a04') === '1'
const d04Mode = params.get('d04') === '1'
const d01Mode = params.get('d01') === '1'
const d03Mode = params.get('d03') === '1'
const diagMode = params.get('diag') === '1'
const emptyLibraryMode = params.get('empty') === '1'
const loaderDelayMs = Math.max(0, Number(params.get('loaderDelay') ?? '0') || 0)
// R04 performance fixture: long Markdown answer and optional virtual page count.
const perfMode = params.get('perf') === '1'
const perfStreamMode = perfMode && params.get('perfStream') === '1'
const perfBook = Number(params.get('book') ?? 'NaN')
const perfBookMode = perfMode && Number.isInteger(perfBook) && perfBook > 0
// A03 replay fixture: deterministic search hits and a verified citation that
// really exists in the fixture page text (so the highlight can be painted).
const a03Mode = params.get('a03') === '1'
const protectionMode = d01Mode || d03Mode
const chunkLimitParam = Number(params.get('chunkLimit') ?? '0')
const chunkTestLimit =
  Number.isInteger(chunkLimitParam) && chunkLimitParam > 0 ? chunkLimitParam : undefined
// R05 replay mode: `?thumbs=N` presents an N-page book to the real Workbench
// while the thumbnail renderer is mocked in-page (no N-page PDF is generated).
const thumbsPages = Number(params.get('thumbs') ?? 'NaN')
const thumbsMode = Number.isInteger(thumbsPages) && thumbsPages > 0
// R01/R02 multi-page replay: `?pages=8` serves the opt-in generated PDF and
// presents its real page count. Default stays the original two-page fixture.
const pdfPages = Number(params.get('pages') ?? 'NaN')
const pdfPagesMode = Number.isInteger(pdfPages) && pdfPages >= 3 && pdfPages <= 32
const bookPageCount = thumbsMode
  ? thumbsPages
  : perfBookMode
    ? perfBook
    : pdfPagesMode
      ? pdfPages
      : fixtureMeta.pageCount
const bookMeta: FixtureMeta =
  thumbsMode || perfBookMode || pdfPagesMode
    ? {
        ...fixtureMeta,
        pageCount: bookPageCount,
        pages: Array.from({ length: bookPageCount }, (_, index) => ({
          page: index + 1,
          width: 612,
          height: 792,
        })),
      }
    : fixtureMeta
const resumePage =
  thumbsMode || pdfPagesMode
    ? Math.min(
        bookMeta.pageCount,
        Math.max(1, Math.floor(Number(params.get('lastPage') ?? '1')) || 1),
      )
    : 1
/** 1-based call indexes that reject, e.g. `?thumbsFail=2`. */
const THUMB_FAIL = new Set(
  (params.get('thumbsFail') ?? '')
    .split(',')
    .map((part) => Number(part))
    .filter((value) => Number.isInteger(value) && value > 0),
)
/** Per-call delays in ms; the last entry repeats, e.g. `?thumbsDelay=150,150,800,60`. */
const THUMB_DELAYS = (params.get('thumbsDelay') ?? '')
  .split(',')
  .map((part) => Number(part))
  .filter((value) => Number.isFinite(value) && value >= 0)
const thumbState: { calls: ThumbCall[] } = { calls: [] }
// R01/R02 replay switches: `?tallMirror=1` makes the mocked Chinese translation
// much taller than the source slot (so the right page grows asynchronously), and
// `?hl=1` seeds one saved highlight so the notes/highlights overlay has content.
const tallMirror = params.get('tallMirror') === '1'
const withHighlights = params.get('hl') === '1'
/**
 * R06 Chinese-highlight replay fixtures. The mirror of the 2-page fixture gives
 * block `p1-b468` the text 〔测试占位译文〕We draw the page geometry … and the
 * title block `p1-b0` contains "Re" twice; `?zhhl=` seeds one scenario.
 */
const zhHighlightScenario = params.get('zhhl')
const ZH_ENGLISH_QUOTE =
  'Reading reproducible papers helps us check each claim against the original evidence.'
const ZH_VALID_QUOTE = '位译文〕We draw the pa'
function zhHighlightFixtureEntries(scenario: string): Array<Record<string, unknown>> {
  const base = { quote: ZH_ENGLISH_QUOTE, page: 1 }
  if (scenario === 'valid') {
    return [
      {
        ...base,
        id: 'zh-valid',
        zhQuote: ZH_VALID_QUOTE,
        zhBlockId: 'p1-b468',
        zhStart: 4,
        zhEnd: 22,
      },
    ]
  }
  if (scenario === 'ambiguous') {
    return [{ ...base, id: 'zh-dup', zhQuote: 'Re', zhBlockId: 'p1-b0' }]
  }
  if (scenario === 'stale') {
    return [
      {
        ...base,
        id: 'zh-offsets-shifted',
        zhQuote: ZH_VALID_QUOTE,
        zhBlockId: 'p1-b468',
        zhStart: 5,
        zhEnd: 23,
      },
      {
        ...base,
        id: 'zh-old-quote',
        zhQuote: '上一轮旧译文：这是一句已经不存在的话',
        zhBlockId: 'p1-b468',
      },
      {
        ...base,
        id: 'zh-block-missing',
        zhQuote: '旧译文块里的另一句话',
        zhBlockId: 'p1-missing',
      },
      { ...base, id: 'zh-no-block-id', zhQuote: '只有中文引文没有块位置' },
    ]
  }
  return []
}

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
const methodDelays = new Map<string, number>()
const responseQueues = new Map<string, Array<{ delay?: number; value: unknown }>>()
const state = {
  ready: false,
  bytes: new Uint8Array(),
  connectionOnline: params.get('offline') !== '1',
  pdfModuleLoads: 0,
  rpcSeq: 0,
  logs: [] as RpcLogEntry[],
  errors: [] as string[],
  jobs: new Map<string, { paperId: string; question: string; mode: string }>(),
  jobPolls: new Map<string, number>(),
  jobSeq: 0,
  documents: new Map<string, { suffix: string; contentKey: string; contentSha256: string }>(),
  chunkRotations: [] as Array<{ paperId: string; remaining: number; suffix: string }>,
  summaries: new Map<
    string,
    { markdown: string; state: 'ai' | 'edited'; signature: string; version: number }
  >(),
  summaryDrafts: new Map<string, { paperId: string; markdown: string; baseSignature: string }>(),
  summarySeq: 0,
  noteMeta: new Map<
    string,
    { tags: string[]; status: '待读' | '在读' | '已读'; lastPage: number | null }
  >(),
  diagEvents: [] as Array<Record<string, unknown>>,
}

function documentFor(paperId: string) {
  let document = state.documents.get(paperId)
  if (document === undefined) {
    document = {
      suffix: 'v1',
      contentKey: `fixture-parser:${paperId}-v1`,
      contentSha256: `sha256-${paperId}-v1`,
    }
    state.documents.set(paperId, document)
  }
  return document
}

function rotateDocument(paperId: string, suffix: string) {
  const document = {
    suffix,
    contentKey: `fixture-parser:${paperId}-${suffix}`,
    contentSha256: `sha256-${paperId}-${suffix}`,
  }
  state.documents.set(paperId, document)
  return document
}

const MOCK_VAULT_ROOT = 'fixture-vault'

function summaryFor(paperId: string) {
  let summary = state.summaries.get(paperId)
  if (summary === undefined) {
    const initial =
      paperId === A04_A_ID
        ? 'A_INITIAL_SUMMARY_alpha'
        : paperId === A04_B_ID
          ? 'B_INITIAL_SUMMARY_beta'
          : 'FIXTURE_INITIAL_SUMMARY'
    summary = { markdown: initial, state: 'edited', signature: `summary-${paperId}-v1`, version: 1 }
    state.summaries.set(paperId, summary)
  }
  return summary
}

function summarySnapshot(paperId: string) {
  const summary = summaryFor(paperId)
  const document = documentFor(paperId)
  return {
    markdown: summary.markdown,
    state: summary.state,
    signature: summary.signature,
    hasContent: true,
    writeIntent: {
      vaultRoot: MOCK_VAULT_ROOT,
      paperId,
      documentKey: document.contentKey,
      sourceFingerprint: document.contentSha256,
      baseSignature: summary.signature,
    },
  }
}

function setSummaryState(paperId: string, markdown: string, nextState: 'ai' | 'edited' = 'edited') {
  const previous = summaryFor(paperId)
  const next = {
    markdown,
    state: nextState,
    signature: `summary-${paperId}-v${previous.version + 1}`,
    version: previous.version + 1,
  }
  state.summaries.set(paperId, next)
  return summarySnapshot(paperId)
}

function noteMetaFor(paperId: string) {
  let meta = state.noteMeta.get(paperId)
  if (meta === undefined) {
    meta = { tags: ['fixture'], status: '待读', lastPage: null }
    state.noteMeta.set(paperId, meta)
  }
  return meta
}

function noteMetaDetail(paperId: string) {
  const meta = noteMetaFor(paperId)
  return {
    id: paperId,
    title: paperId === PAPER_ID ? TITLE : (a04PaperById(paperId)?.title ?? paperId),
    authors: AUTHORS,
    year: YEAR,
    tags: [...meta.tags],
    status: meta.status,
    ...(meta.lastPage === null ? {} : { lastPage: meta.lastPage }),
  }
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

/** A tiny valid SVG data URL whose marker `c{call}p{page}` is readable from `img.src`. */
function thumbImage(page: number, call: number): string {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="24">` +
    `<desc>c${call}p${page}</desc><rect width="16" height="24" fill="#e5e9f0"/></svg>`
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}

/**
 * R05 deterministic stand-in for the pdf.js thumbnail renderer: records the
 * page order/timing of every batch, can delay selected calls and reject selected
 * calls, and otherwise returns a tiny inline image per requested page.
 */
async function mockRenderThumbnails(options: {
  bytes: Uint8Array
  width: number
  pages: readonly number[]
}): Promise<Record<number, string>> {
  const index = thumbState.calls.length + 1
  const record: ThumbCall = { index, pages: [...options.pages], startedAt: Date.now() }
  thumbState.calls.push(record)
  const delay =
    THUMB_DELAYS.length === 0
      ? 0
      : (THUMB_DELAYS[Math.min(index - 1, THUMB_DELAYS.length - 1)] ?? 0)
  if (delay > 0) await sleep(delay)
  record.finishedAt = Date.now()
  if (THUMB_FAIL.has(index)) {
    record.failed = true
    throw new Error(`thumbnail batch ${index} failed (R05 fixture)`)
  }
  const rendered: Record<number, string> = {}
  for (const page of options.pages) rendered[page] = thumbImage(page, index)
  return rendered
}

const thumbChunk = thumbsMode
  ? ({ ...pdfChunk, renderThumbnails: mockRenderThumbnails } as typeof pdfChunk)
  : pdfChunk

function base64Of(bytes: Uint8Array): string {
  let binary = ''
  const step = 0x8000
  for (let offset = 0; offset < bytes.length; offset += step) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + step))
  }
  return btoa(binary)
}

const PAPER_ID = 'fixture-paper'
const TITLE = bookMeta.title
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
  pageCount: bookMeta.pageCount,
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
  pageCount: bookMeta.pageCount,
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

function workspacePaperWithNoteMeta() {
  const meta = noteMetaFor(PAPER_ID)
  return {
    ...workspacePaper,
    tags: [...meta.tags],
    status: meta.status,
    lastPage: meta.lastPage ?? workspacePaper.lastPage,
  }
}

function workspacePageResultWithNoteMeta() {
  const paper = workspacePaperWithNoteMeta()
  return {
    ...workspacePageResult,
    items: [paper],
    facets: {
      ...workspacePageResult.facets,
      status: {
        待读: paper.status === '待读' ? 1 : 0,
        在读: paper.status === '在读' ? 1 : 0,
        已读: paper.status === '已读' ? 1 : 0,
      },
      tags: paper.tags.map((tag) => ({ tag, count: 1 })),
    },
  }
}

function workspaceDetailWithNoteMeta() {
  return { ...workspaceDetail, ...workspacePaperWithNoteMeta() }
}

const A04_A_ID = 'paper-a'
const A04_B_ID = 'paper-b'
const A04_A_TITLE = 'A04 Alpha Paper — 慢回包甲'
const A04_B_TITLE = 'A04 Beta Paper — 快回包乙'
const A04_A_ANSWER = 'A_ONLY_ANSWER_alpha_9f3'
const A04_A_QUOTE = 'A_ONLY_CITATION_QUOTE_7c1'
const A04_B_ANSWER = 'B_ONLY_ANSWER_beta_5a2'

// R04: 64-section Markdown answer (same shape/size as the archived R04 probe).
const PERF_SECTIONS = Array.from(
  { length: 64 },
  (_, index) =>
    `### 测量段落 ${index + 1}\n\n这是长回答的第 ${index + 1} 段，用来观察聊天输入时 Markdown 重渲染的开销。**重点**：\`setChatInput\` 在 Workbench 顶层，每次按键都会重建页面与消息树。\n\n- 列表项 A：可读性检查 ${index + 1}\n- 列表项 B：引用与段落\n`,
)
const PERF_LONG_ANSWER = PERF_SECTIONS.join('\n')
const PERF_PARTIAL_ANSWER = `${PERF_SECTIONS.slice(0, 24).join('\n')}\n\n正在继续生成…`

const A03_CITATION_QUOTE = 'A display equation stays as an image'
const A03_CITATION_ANSWER = 'A03_CITATION_ANSWER exact source verified'

function a04Paper(id: string, title: string, index: number) {
  return {
    ...workspacePaper,
    id,
    title,
    added: `2026-01-0${index}`,
    tags: ['fixture', `paper-${index}`],
    notePath: `/isolated/fixture-vault/Research/Papers/${id}/${id}.md`,
    noteRelativePath: `Research/Papers/${id}/${id}.md`,
    pdfPath: `/isolated/fixture-vault/Research/Papers/${id}/${id}.pdf`,
    pdfRelativePath: `Research/Papers/${id}/${id}.pdf`,
  }
}

const a04Papers = [a04Paper(A04_A_ID, A04_A_TITLE, 1), a04Paper(A04_B_ID, A04_B_TITLE, 2)]

function a04PaperById(id: string) {
  return a04Papers.find((paper) => paper.id === id)
}

function a04Detail(paper: (typeof a04Papers)[number]) {
  return {
    ...paper,
    summary: { state: 'none' as const, hasContent: false, markdown: '' },
    highlights: [],
    note: { hasMyNotesSection: false },
    related: [],
    bases: {
      title: paper.title,
      aliases: paper.aliases,
      authors: paper.authors,
      year: paper.year,
      venue: null,
      doi: null,
      tags: paper.tags,
      projects: [],
      status: paper.status,
    },
  }
}

const a04PageResult = {
  ...workspacePageResult,
  items: a04Papers,
  totalMatched: a04Papers.length,
  totalAll: a04Papers.length,
  facets: {
    ...workspacePageResult.facets,
    status: { 待读: a04Papers.length, 在读: 0, 已读: 0 },
    tags: [{ tag: 'fixture', count: a04Papers.length }],
  },
}

function parsedPage(pageNumber: number, paperId?: string): ParsedPage {
  const page = Math.min(Math.max(1, pageNumber), bookMeta.pageCount)
  const size = bookMeta.pages[page - 1] ?? { page, width: 612, height: 792 }
  const paperLabel =
    paperId === A04_A_ID ? 'A04 ALPHA PAPER' : paperId === A04_B_ID ? 'A04 BETA PAPER' : ''
  return {
    page,
    width: size.width,
    height: size.height,
    text:
      page === 1
        ? `${paperLabel ? `${paperLabel}\n` : ''}A Reproducible Reading Fixture\nReading reproducible papers helps us check each claim against the original evidence.`
        : page === 2
          ? 'The second page confirms that pagination works.\nAll text in this fixture was written for this test harness and generated by local code.'
          : `Multi-page Fixture — Page ${page}\nThis is page ${page} of the generated multi-page reading fixture. Generated marker: MULTI-PAGE-${page}.`,
    lines: [],
    blocks: [],
  }
}

type RpcResponse =
  | { ok: true; value: unknown }
  | { ok: false; error: { message: string; code?: string } }

const ok = (value: unknown): RpcResponse => ({ ok: true, value })

type MockWriteIntent = {
  vaultRoot: string
  paperId: string
  documentKey: string
  sourceFingerprint: string
  baseSignature: string
}

function isMockWriteIntent(value: unknown): value is MockWriteIntent {
  if (typeof value !== 'object' || value === null) return false
  const intent = value as Record<string, unknown>
  return (
    typeof intent.vaultRoot === 'string' &&
    typeof intent.paperId === 'string' &&
    typeof intent.documentKey === 'string' &&
    typeof intent.sourceFingerprint === 'string' &&
    typeof intent.baseSignature === 'string'
  )
}

function summaryWriteConflict(
  paperId: string,
  draftMarkdown: string,
  summaryChanged: boolean,
  sourceChanged = false,
) {
  const snapshot = summarySnapshot(paperId)
  const current = {
    markdown: snapshot.markdown,
    state: snapshot.state,
    signature: snapshot.signature,
    hasContent: snapshot.hasContent,
  }
  return ok({
    status: 'conflict',
    conflict: {
      summaryChanged,
      sourceChanged,
      current,
      draftMarkdown,
      baseSignature: snapshot.writeIntent.baseSignature,
      writeIntent: snapshot.writeIntent,
    },
  })
}

function mockIntentMatches(paperId: string, intent: MockWriteIntent): boolean {
  const snapshot = summarySnapshot(paperId)
  return (
    intent.paperId === paperId &&
    intent.vaultRoot === MOCK_VAULT_ROOT &&
    intent.documentKey === snapshot.writeIntent.documentKey &&
    intent.sourceFingerprint === snapshot.writeIntent.sourceFingerprint
  )
}

function handleRpc(method: string, payload: Record<string, unknown>): RpcResponse {
  const expectedDocumentKey = payload.expectedDocumentKey
  if (typeof expectedDocumentKey === 'string') {
    const paperId = typeof payload.id === 'string' ? payload.id : PAPER_ID
    if (expectedDocumentKey !== documentFor(paperId).contentKey) {
      return {
        ok: false,
        error: {
          code: 'ERR_DOCUMENT_CHANGED',
          message: '原文已变化，请从论文库重新打开该篇后再继续。',
        },
      }
    }
  }
  switch (method) {
    case 'ping':
      return ok({
        ok: true,
        version: 'browser-fixture',
        dataRoot: '/isolated/fixture-vault',
        time: '2026-01-01T00:00:00.000Z',
        ...(diagMode ? { diagnostics: true } : {}),
      })
    case 'diagnostics.record': {
      if (!diagMode) return ok({ accepted: 0 })
      const events = Array.isArray(payload.events) ? payload.events : []
      for (const event of events) {
        if (typeof event === 'object' && event !== null && !Array.isArray(event)) {
          state.diagEvents.push(JSON.parse(JSON.stringify(event)) as Record<string, unknown>)
        }
      }
      return ok({ accepted: events.length })
    }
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
      if (emptyLibraryMode) {
        return ok({
          ...workspacePageResult,
          items: [],
          totalMatched: 0,
          totalAll: 0,
          facets: {
            status: { 待读: 0, 在读: 0, 已读: 0 },
            flags: { 'with-summary': 0, 'with-highlights': 0, 'needs-info': 0 },
            tags: [],
            projects: [],
          },
          nextCursor: null,
          snapshotId: 'empty-fixture-snapshot',
        })
      }
      return ok(
        a04Mode
          ? a04PageResult
          : state.noteMeta.has(PAPER_ID)
            ? workspacePageResultWithNoteMeta()
            : workspacePageResult,
      )
    case 'library.detail': {
      if (!a04Mode) {
        return ok(state.noteMeta.has(PAPER_ID) ? workspaceDetailWithNoteMeta() : workspaceDetail)
      }
      const paper = a04PaperById(String(payload.id ?? ''))
      return paper === undefined
        ? { ok: false, error: { message: `missing paper ${String(payload.id ?? '')}` } }
        : ok(a04Detail(paper))
    }
    case 'vault.get':
      return ok({
        vaultRoot: '/isolated/fixture-vault',
        researchRoot: '/isolated/fixture-vault/Research',
        source: 'config',
        candidates: [],
        papers: [vaultSummary],
      })
    case 'paper.open': {
      const id = String(payload.id ?? PAPER_ID)
      const paper = a04Mode ? a04PaperById(id) : undefined
      if (a04Mode && paper === undefined) {
        return { ok: false, error: { message: `missing paper ${id}` } }
      }
      const title = paper?.title ?? TITLE
      const document = documentFor(id)
      return ok({
        record: { id: paper?.id ?? PAPER_ID, title, authors: AUTHORS, year: YEAR },
        pageCount: bookMeta.pageCount,
        page: parsedPage(1, paper?.id),
        pageSizes: bookMeta.pages,
        pdfSize: state.bytes.length,
        contentSha256: document.contentSha256,
        document: {
          paperId: id,
          contentKey: document.contentKey,
          contentSha256: document.contentSha256,
          parserVersion: 'fixture-parser',
        },
      })
    }
    case 'paper.lastPage.get':
      if (d03Mode) return ok(noteMetaFor(String(payload.id ?? PAPER_ID)).lastPage)
      // R05 replay can resume at a chosen page (e.g. `?thumbs=100&lastPage=80`).
      return ok(resumePage)
    case 'paper.lastPage.set': {
      if (!d03Mode) return ok(Number(payload.page ?? 1))
      const paperId = String(payload.id ?? PAPER_ID)
      const meta = noteMetaFor(paperId)
      const page = Number(payload.page ?? 1)
      const hasExpectedStatus = payload.expectedStatus !== undefined
      const hasExpectedLastPage = Object.hasOwn(payload, 'expectedLastPage')
      if (
        (hasExpectedStatus && payload.expectedStatus !== meta.status) ||
        (hasExpectedLastPage && (payload.expectedLastPage ?? null) !== meta.lastPage)
      ) {
        return {
          ok: false,
          error: {
            code: 'ERR_WRITE_CONFLICT',
            message: '阅读进度未保存：其他程序已修改状态或页码，已保留外部修改。',
          },
        }
      }
      meta.lastPage = page
      if (page > 1 && meta.status === '待读') meta.status = '在读'
      return ok({ status: 'saved', page, detail: noteMetaDetail(paperId) })
    }
    case 'note.meta.set':
      if (protectionMode) {
        return {
          ok: false,
          error: {
            code: 'ERR_LEGACY_RPC_DISABLED',
            message: 'note.meta.set 全量覆盖入口已停用，本次没有写入。',
          },
        }
      }
      return ok(undefined)
    case 'paper.page': {
      const requested = Number(payload.page ?? 1)
      const rawId = String(payload.id ?? PAPER_ID)
      const paperId = a04Mode ? rawId : undefined
      const document = documentFor(rawId)
      return ok({
        page: parsedPage(Number.isFinite(requested) ? requested : 1, paperId),
        pageCount: bookMeta.pageCount,
        contentSha256: document.contentSha256,
        document: {
          paperId: rawId,
          contentKey: document.contentKey,
          contentSha256: document.contentSha256,
          parserVersion: 'fixture-parser',
        },
      })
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
          zh: tallMirror
            ? `〔测试占位译文〕${String(unit.text ?? '')} ${'右页异步增高锚点复核 '.repeat(160)}`
            : `〔测试占位译文〕${String(unit.text ?? '')}`,
        })),
        missingIds: [],
        rejected: [],
        cached: false,
        briefStatus: 'ready',
      })
    }
    case 'translate.repair':
      return ok({ page: 1, units: [], missingIds: [], rejected: [], cached: false })
    case 'translate.selection': {
      const text = String(payload.text ?? '')
      return ok({
        translation: `〔测试划词译文〕${text}`,
        termsUsed: [],
        glossaryViolations: [],
        cached: false,
      })
    }
    case 'paper.pdfChunk': {
      const offset = Number(payload.offset ?? 0)
      const length = Number(payload.length ?? 1024 * 1024)
      const paperId = String(payload.id ?? PAPER_ID)
      const from = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0
      const requestedSize = Number.isFinite(length) ? Math.max(0, Math.floor(length)) : 1024 * 1024
      const size =
        chunkTestLimit === undefined ? requestedSize : Math.min(requestedSize, chunkTestLimit)
      const part = state.bytes.subarray(from, Math.min(state.bytes.length, from + size))
      const document = documentFor(paperId)
      const response = {
        base64: base64Of(part),
        bytesRead: part.length,
        documentKey: document.contentKey,
        contentSha256: document.contentSha256,
      }
      const plan = state.chunkRotations.find((entry) => entry.paperId === paperId)
      if (plan !== undefined) {
        plan.remaining -= 1
        if (plan.remaining <= 0) {
          state.chunkRotations = state.chunkRotations.filter((entry) => entry !== plan)
          rotateDocument(paperId, plan.suffix)
        }
      }
      return ok(response)
    }
    case 'highlight.list':
      if (zhHighlightScenario !== null) return ok(zhHighlightFixtureEntries(zhHighlightScenario))
      return ok(
        withHighlights
          ? [
              {
                id: 'hl-fixture-1',
                quote:
                  'Reading reproducible papers helps us check each claim against the original evidence.',
                page: 1,
              },
            ]
          : [],
      )
    case 'highlight.remove':
      return ok([])
    case 'context.prepare':
      if (a04Mode) {
        const paper = a04PaperById(String(payload.id ?? ''))
        if (paper !== undefined) {
          return ok({
            id: paper.id,
            title: paper.title,
            pageCount: bookMeta.pageCount,
            chars: 2300,
            keywords: ['fixture', 'pagination'],
            cached: true,
            coverage: {
              totalPages: bookMeta.pageCount,
              includedPages: Array.from({ length: bookMeta.pageCount }, (_, index) => index + 1),
              omittedPages: [],
              sentChars: 2300,
              totalChars: 2300,
              estimatedTokens: 575,
              truncated: false,
            },
          })
        }
      }
      return ok({
        id: PAPER_ID,
        title: TITLE,
        pageCount: bookMeta.pageCount,
        chars: 2300,
        keywords: ['fixture', 'pagination'],
        cached: true,
        coverage: {
          totalPages: bookMeta.pageCount,
          includedPages: Array.from({ length: bookMeta.pageCount }, (_, index) => index + 1),
          omittedPages: [],
          sentChars: 2300,
          totalChars: 2300,
          estimatedTokens: 575,
          truncated: false,
        },
      })
    case 'summary.get':
      if (!d01Mode) return ok(undefined)
      return ok(summarySnapshot(String(payload.id ?? PAPER_ID)))
    case 'summary.draft': {
      if (!d01Mode) return ok(undefined)
      const paperId = String(payload.id ?? PAPER_ID)
      const snapshot = summarySnapshot(paperId)
      const draftId = `fixture-draft-${++state.summarySeq}`
      const markdown = `AI_DRAFT_PREVIEW_${paperId}`
      state.summaryDrafts.set(draftId, {
        paperId,
        markdown,
        baseSignature: snapshot.signature,
      })
      return ok({ draftId, markdown, writeIntent: snapshot.writeIntent })
    }
    case 'summary.commitDraft': {
      if (!d01Mode) return ok(undefined)
      const paperId = String(payload.id ?? '')
      const draftId = String(payload.draftId ?? '')
      const draft = state.summaryDrafts.get(draftId)
      if (draft === undefined || draft.paperId !== paperId) {
        return {
          ok: false,
          error: { code: 'ERR_NOT_FOUND', message: '摘要草稿已不存在，请重新生成' },
        }
      }
      const current = summarySnapshot(paperId)
      const override = payload.override === true
      const intent = isMockWriteIntent(payload.writeIntent) ? payload.writeIntent : undefined
      if (override) {
        if (intent === undefined || !mockIntentMatches(paperId, intent)) {
          return {
            ok: false,
            error: { code: 'ERR_VALIDATION', message: '覆盖确认缺少有效写入基线，本次没有写入。' },
          }
        }
        if (payload.baseSignature !== undefined && payload.baseSignature !== intent.baseSignature) {
          return {
            ok: false,
            error: { code: 'ERR_VALIDATION', message: 'baseSignature 与 writeIntent 不一致' },
          }
        }
        if (current.signature !== intent.baseSignature) {
          return summaryWriteConflict(paperId, draft.markdown, true)
        }
      } else {
        if (intent !== undefined) {
          if (!mockIntentMatches(paperId, intent)) {
            return {
              ok: false,
              error: { code: 'ERR_DOCUMENT_CHANGED', message: '写入目标已变化，本次没有写入。' },
            }
          }
          if (intent.baseSignature !== draft.baseSignature) {
            return {
              ok: false,
              error: { code: 'ERR_VALIDATION', message: 'baseSignature 与 writeIntent 不一致' },
            }
          }
        }
        if (current.signature !== draft.baseSignature) {
          return summaryWriteConflict(paperId, draft.markdown, true)
        }
      }
      const saved = setSummaryState(paperId, draft.markdown, 'ai')
      state.summaryDrafts.delete(draftId)
      return ok({ status: 'saved', summary: saved })
    }
    case 'summary.saveEdit': {
      if (!d01Mode) return ok(undefined)
      const paperId = String(payload.id ?? '')
      const markdown = String(payload.markdown ?? '')
      const baseSignature = String(payload.baseSignature ?? '')
      const override = payload.override === true
      const current = summarySnapshot(paperId)
      const intent = isMockWriteIntent(payload.writeIntent) ? payload.writeIntent : undefined
      if (override) {
        if (
          intent === undefined ||
          !mockIntentMatches(paperId, intent) ||
          intent.baseSignature !== baseSignature
        ) {
          return {
            ok: false,
            error: { code: 'ERR_VALIDATION', message: '覆盖确认缺少有效写入基线，本次没有写入。' },
          }
        }
        if (current.signature !== intent.baseSignature) {
          return summaryWriteConflict(paperId, markdown, true)
        }
      } else {
        if (intent !== undefined) {
          if (!mockIntentMatches(paperId, intent)) {
            return {
              ok: false,
              error: { code: 'ERR_DOCUMENT_CHANGED', message: '写入目标已变化，本次没有写入。' },
            }
          }
          if (intent.baseSignature !== baseSignature) {
            return {
              ok: false,
              error: { code: 'ERR_VALIDATION', message: 'baseSignature 与 writeIntent 不一致' },
            }
          }
        }
        if (current.signature !== baseSignature) {
          return summaryWriteConflict(paperId, markdown, true)
        }
      }
      return ok({ status: 'saved', summary: setSummaryState(paperId, markdown, 'edited') })
    }
    case 'note.meta.get': {
      if (d03Mode) {
        const paperId = String(payload.id ?? PAPER_ID)
        const meta = noteMetaFor(paperId)
        return ok({
          id: paperId,
          tags: [...meta.tags],
          status: meta.status,
          title: paperId === PAPER_ID ? TITLE : (a04PaperById(paperId)?.title ?? paperId),
          authors: AUTHORS,
          year: YEAR,
        })
      }
      if (a04Mode) {
        const paper = a04PaperById(String(payload.id ?? ''))
        if (paper !== undefined) {
          return ok({
            id: paper.id,
            tags: paper.tags,
            status: '待读',
            title: paper.title,
            authors: paper.authors,
            year: YEAR,
          })
        }
      }
      return ok({
        id: PAPER_ID,
        tags: ['fixture'],
        status: '待读',
        title: TITLE,
        authors: AUTHORS,
        year: YEAR,
      })
    }
    case 'paper.properties.update': {
      if (!d03Mode) return ok(undefined)
      const paperId = String(payload.id ?? PAPER_ID)
      const meta = noteMetaFor(paperId)
      const deltas = Array.isArray(payload.delta)
        ? (payload.delta as Array<Record<string, unknown>>)
        : []
      for (const delta of deltas) {
        if (delta.op !== 'set-status') continue
        const hasExpectedLastPage = Object.hasOwn(delta, 'expectedLastPage')
        if (delta.expectedStatus === undefined || !hasExpectedLastPage) {
          return {
            ok: false,
            error: {
              code: 'ERR_VALIDATION',
              message: '状态修改缺少当前状态或页码基线，本次没有写入。',
            },
          }
        }
        if (
          delta.expectedStatus !== meta.status ||
          (delta.expectedLastPage ?? null) !== meta.lastPage
        ) {
          return ok({
            status: 'conflict',
            conflicts: [
              {
                field: 'status',
                current: meta.status,
                draft: delta.status,
                reason: 'baseline-mismatch',
                currentLastPage: meta.lastPage,
              },
            ],
            detail: noteMetaDetail(paperId),
          })
        }
      }
      let changed = false
      for (const delta of deltas) {
        if (delta.op === 'add-tag') {
          const tag = String(delta.value ?? '').trim()
          if (tag && !meta.tags.includes(tag)) {
            meta.tags.push(tag)
            changed = true
          }
        } else if (delta.op === 'remove-tag') {
          const index = meta.tags.indexOf(String(delta.value ?? '').trim())
          if (index >= 0) {
            meta.tags.splice(index, 1)
            changed = true
          }
        } else if (delta.op === 'set-status') {
          if (meta.status !== delta.status) {
            meta.status = delta.status as '待读' | '在读' | '已读'
            changed = true
          }
          if (delta.status === '待读' && delta.resetLastPage === true) {
            meta.lastPage = null
            changed = true
          }
        }
      }
      return ok({
        status: changed ? 'saved' : 'unchanged',
        detail: noteMetaDetail(paperId),
      })
    }
    case 'paper.search': {
      if (a03Mode) {
        const paperId = String(payload.id ?? PAPER_ID)
        const document = documentFor(paperId)
        const query = String(payload.query ?? '')
          .trim()
          .toLowerCase()
        const hit = (page: number, snippet: string, ordinal = 0) => ({
          page,
          count: 1,
          snippet,
          occurrences: [{ ordinal, snippet }],
          documentKey: document.contentKey,
        })
        if (query === 'page') {
          return ok([hit(1, 'page (fixture page 1)'), hit(2, 'page (fixture page 2)')])
        }
        if (query === 'pagination') return ok([hit(2, 'pagination (fixture page 2)')])
        if (query === A03_CITATION_QUOTE.toLowerCase()) {
          return ok([hit(1, A03_CITATION_QUOTE)])
        }
        return ok([])
      }
      if (!d04Mode) return ok([])
      const paperId = String(payload.id ?? PAPER_ID)
      const document = documentFor(paperId)
      const snippet = `D04 document ${document.suffix} search match`
      return ok([
        {
          page: 1,
          count: 1,
          snippet,
          occurrences: [{ ordinal: 0, snippet }],
          documentKey: document.contentKey,
        },
      ])
    }
    case 'note.preview': {
      if (a04Mode) {
        const paper = a04PaperById(String(payload.id ?? ''))
        if (paper !== undefined) return ok(`# ${paper.title}\n`)
      }
      return ok('# A Reproducible Reading Fixture\n')
    }
    case 'chat.start': {
      const paperId = String(payload.id ?? '')
      const jobId = `a04-job-${++state.jobSeq}`
      state.jobs.set(jobId, {
        paperId,
        question: String(payload.question ?? ''),
        mode: String(payload.mode ?? 'explain'),
      })
      return ok({ jobId })
    }
    case 'chat.poll': {
      const jobId = String(payload.jobId ?? '')
      const job = state.jobs.get(jobId)
      if (job === undefined) return ok(undefined)
      if (perfMode && job.paperId === PAPER_ID && job.question.includes('PERF_LONG')) {
        const polls = (state.jobPolls.get(jobId) ?? 0) + 1
        state.jobPolls.set(jobId, polls)
        const mode = job.mode === 'evidence' ? 'evidence' : 'explain'
        if (perfStreamMode && polls === 1) {
          return ok({ done: false, text: PERF_PARTIAL_ANSWER, mode })
        }
        return ok({
          done: true,
          text: PERF_LONG_ANSWER,
          mode,
          answer: {
            answer: PERF_LONG_ANSWER,
            citations: [],
            contextChars: 120,
            keywords: ['perf'],
            mode,
          },
        })
      }
      if (a03Mode && job.paperId === PAPER_ID && job.mode === 'evidence') {
        return ok({
          done: true,
          text: A03_CITATION_ANSWER,
          mode: 'evidence',
          answer: {
            answer: A03_CITATION_ANSWER,
            citations: [
              {
                id: 'c-a03-1',
                page: 1,
                label: '第 1 页',
                verified: true,
                quote: A03_CITATION_QUOTE,
                matchedText: A03_CITATION_QUOTE,
                claim: 'A03 citation claim',
                tier: 'exact',
              },
            ],
            contextChars: 120,
            keywords: ['a03'],
            mode: 'evidence',
          },
        })
      }
      if (job.paperId === A04_A_ID && job.mode === 'evidence') {
        return ok({
          done: true,
          text: A04_A_ANSWER,
          mode: 'evidence',
          answer: {
            answer: A04_A_ANSWER,
            citations: [
              {
                id: 'c-a04-a1',
                page: 1,
                label: '第 1 页',
                verified: true,
                quote: A04_A_QUOTE,
                matchedText: A04_A_QUOTE,
                claim: 'A04 alpha citation claim',
                tier: 'exact',
              },
            ],
            contextChars: 120,
            keywords: ['a04'],
            mode: 'evidence',
          },
        })
      }
      const answer = job.paperId === A04_B_ID ? A04_B_ANSWER : `A04 answer for ${job.paperId}`
      return ok({
        done: true,
        text: answer,
        mode: job.mode,
        answer: {
          answer,
          citations: [],
          contextChars: 120,
          keywords: ['a04'],
          mode: job.mode === 'evidence' ? 'evidence' : 'explain',
        },
      })
    }
    case 'chat.cancel':
      return ok({ cancelled: true })
    case 'aiExcerpt.save':
      return ok({ created: true, marker: 'd04-fixture-marker' })
    default:
      return ok(undefined)
  }
}

function responseKey(method: string, paperId: string | null): string {
  return paperId === null ? method : `${method}@${paperId}`
}

function payloadPaperId(payload: Record<string, unknown>): string | null {
  return typeof payload.id === 'string' && payload.id.length > 0 ? payload.id : null
}

function takeQueuedResponse(
  method: string,
  payload: Record<string, unknown>,
): { delay?: number; value: unknown } | undefined {
  const paperId = payloadPaperId(payload)
  for (const key of paperId === null ? [method] : [responseKey(method, paperId), method]) {
    const queue = responseQueues.get(key)
    if (queue !== undefined && queue.length > 0) {
      const next = queue.shift()
      if (queue.length === 0) responseQueues.delete(key)
      if (next !== undefined) return next
    }
  }
  return undefined
}

function baseDelay(method: string, payload: Record<string, unknown>): number {
  const paperId = payloadPaperId(payload)
  if (paperId !== null) {
    const override = methodDelays.get(responseKey(method, paperId))
    if (override !== undefined) return override
  }
  return methodDelays.get(method) ?? delays[method] ?? 0
}

async function callRpc(
  method: string,
  payload: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<RpcResponse> {
  const seq = ++state.rpcSeq
  const log: RpcLogEntry = {
    seq,
    method,
    payload,
    startedAt: performance.now(),
    ...(signal === undefined ? {} : { signalProvided: true }),
  }
  state.logs.push(log)
  // Reserve a queued reply at invocation time so two concurrent calls of the
  // same method return/delay independently (slow A1 vs fast A2).
  const queued = takeQueuedResponse(method, payload)
  try {
    const delay = queued?.delay ?? baseDelay(method, payload)
    if (delay > 0) await sleep(delay)
    const queuedMarker = queued?.value as
      | {
          __rdQueuedError?: boolean
          __rdDefault?: boolean
          error?: { code?: string; message: string }
        }
      | undefined
    const response =
      queued === undefined || queuedMarker?.__rdDefault === true
        ? handleRpc(method, payload)
        : queuedMarker?.__rdQueuedError === true
          ? {
              ok: false as const,
              error: queuedMarker.error ?? { message: '模拟 RPC 失败' },
            }
          : ok(queued.value)
    log.finishedAt = performance.now()
    log.durationMs = log.finishedAt - log.startedAt
    log.ok = response.ok
    log.signalAbortedAtFinish = signal?.aborted === true
    if (!response.ok) {
      log.error = response.error.message
      if (response.error.code !== undefined) log.errorCode = response.error.code
    }
    return response
  } catch (error) {
    log.finishedAt = performance.now()
    log.durationMs = log.finishedAt - log.startedAt
    log.ok = false
    log.signalAbortedAtFinish = signal?.aborted === true
    log.error = error instanceof Error ? error.message : String(error)
    throw error
  }
}

type WorkbenchConnection = NonNullable<React.ComponentProps<typeof Workbench>['connection']>

const liveConnection = {
  rpc: {
    call: async (
      _channel: string,
      method: string,
      payload?: Record<string, unknown>,
      signal?: AbortSignal,
    ) => await callRpc(method, payload ?? {}, signal),
  },
} as unknown as WorkbenchConnection
const connection = createRecoverableConnection(
  () => (state.connectionOnline ? liveConnection : undefined),
  '模拟连接不可用',
) as unknown as WorkbenchConnection

const MESSAGES: Record<string, string> = {
  'tab.label': 'Interlinear',
  'page.title': 'Interlinear',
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
    pdfModuleLoads: state.pdfModuleLoads,
    connectionOnline: state.connectionOnline,
    thumbs: {
      calls: thumbState.calls.map((call) => ({ ...call, pages: [...call.pages] })),
    },
    documents: Object.fromEntries(
      [...state.documents.entries()].map(([paperId, document]) => [
        paperId,
        { contentKey: document.contentKey, contentSha256: document.contentSha256 },
      ]),
    ),
    diagEvents: JSON.parse(JSON.stringify(state.diagEvents)) as Array<Record<string, unknown>>,
  }),
  setDelay: (method, paperId, ms) => {
    if (!Number.isFinite(ms) || ms < 0) return
    methodDelays.set(responseKey(method, paperId), ms)
  },
  setConnectionOnline: (online) => {
    state.connectionOnline = online
  },
  queue: (method, paperId, entries) => {
    const key = responseKey(method, paperId)
    const existing = responseQueues.get(key) ?? []
    existing.push(...entries)
    responseQueues.set(key, existing)
  },
  rotateDocument: (paperId, suffix) => rotateDocument(paperId, suffix),
  rotateAfterChunks: (paperId, count, suffix) => {
    if (!Number.isInteger(count) || count < 1) return
    state.chunkRotations.push({ paperId, remaining: count, suffix })
  },
  summarySnapshot: (paperId = PAPER_ID) => summarySnapshot(paperId),
  setSummaryState: (paperId, markdown, nextState) => {
    setSummaryState(paperId, markdown, nextState)
  },
  noteMetaSnapshot: (paperId = PAPER_ID) => ({ id: paperId, ...noteMetaFor(paperId) }),
  setNoteMetaState: (paperId, meta) => {
    state.noteMeta.set(paperId, {
      tags: [...meta.tags],
      status: meta.status,
      lastPage: meta.lastPage,
    })
  },
  externalNoteChange: (paperId, patch) => {
    const meta = noteMetaFor(paperId)
    if (patch.tags !== undefined) meta.tags = [...patch.tags]
    if (patch.status !== undefined) meta.status = patch.status
    if (patch.lastPage !== undefined) meta.lastPage = patch.lastPage
  },
}
testWindow.__RD_TEST__ = api

async function boot(): Promise<void> {
  const fixtureUrl = pdfPagesMode
    ? `/fixtures/reading-fixture-${pdfPages}.pdf`
    : '/fixtures/reading-fixture.pdf'
  const response = await fetch(fixtureUrl, { cache: 'no-store' })
  if (!response.ok) throw new Error(`fixture fetch failed: ${response.status}`)
  state.bytes = new Uint8Array(await response.arrayBuffer())
  globalThis.__RD_LOAD_CHUNK__ = async () => {
    state.pdfModuleLoads += 1
    if (loaderDelayMs > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, loaderDelayMs))
    }
    return thumbChunk
  }
  const rootElement = document.getElementById('root')
  if (rootElement === null) throw new Error('missing #root')
  createRoot(rootElement).render(React.createElement(App))
  state.ready = true
}

void boot()
