import * as React from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { newDiagnosticRequestId } from '../shared/diagnostics.js'
import type { ParsedPage } from '../shared/documents.js'
import {
  type ClientConnection,
  ClientRpcError,
  type ClientRpcResult,
  type LibraryImportResult,
  type PingResult,
  RPC_CHANNEL,
} from '../shared/rpc.js'
import { isWordLikeSelection, type MarginRegion, pageMarginRegions } from '../shared/selection.js'
import { SELECTION_TRANSLATE_TIMEOUT_MS } from '../shared/translate.js'
import type {
  ChatAnswer,
  ChatJobStatus,
  ChatMode,
  ChatRequestMode,
  ContextSummary,
  EvidenceCitation,
  HighlightEntry,
  NoteMeta,
  ReadingStatus,
  SearchHit,
  StoredSummary,
  SummaryWriteConflict,
  SummaryWriteIntent,
  SummaryWriteResult,
} from '../shared/vault.js'
import type {
  LastPageUpdateResult,
  PropertyDelta,
  PropertyUpdateResult,
} from '../shared/workspace.js'
import {
  type BilingualMirrorMemo,
  BilingualMirrorPage,
  type BilingualPageStatus,
  clearBilingualMemoCache,
  prefetchTablePageAttachment,
} from './bilingual/mirror-page.js'
import { attachMedia, type BilingualPageModel } from './bilingual/model.js'
import { fixedTranslationErrorNotice, inlineToolbarModel } from './bilingual/toolbar-status.js'
import {
  type ZhHighlightIssueReason,
  type ZhHighlightPaintReport,
  zhSelectionFromDom,
} from './bilingual/zh-text.js'
import { ChatComposer, type ChatComposerHandle } from './chat-composer.js'
import {
  citationSearchQueries,
  collapseWhitespace,
  formatAnswerStatus,
  formatContextSummaryStatus,
  pickCitationMatch,
} from './chat-evidence.js'
import { type ChatMessage, ChatMessageList } from './chat-messages.js'
import { type AssistantMessageStatus, classifyChatPoll } from './chat-session.js'
import {
  type ClientDiagnostics,
  createClientDiagnostics,
  type PageAttemptHandle,
  PageAttemptTracker,
} from './client-diagnostics.js'
import { findMatchingHighlight, findMatchingZhHighlight } from './highlight-match.js'
import { shouldSubmitOnEnter } from './ime.js'
import {
  type ImportBatchOutcome,
  type ImportFileOutcome,
  summarizeImportBatch,
} from './import-feedback.js'
import { inlineStatusBar } from './inline-status-bar.js'
import { LibraryWorkspace } from './library-workspace.js'
import { placeSelectionToolbar, placeTranslationPopover } from './popover-placement.js'
import { FloatingReaderTools, ReaderScrollRail } from './reader-chrome.js'
import {
  fitPageWidth,
  pageAtViewportY,
  pdfFaceLayout,
  restoreAnchorScrollTop,
  visiblePageNumbers,
} from './reader-layout.js'
import {
  planInlineReadingView,
  planReaderLayout,
  READER_PANE_HORIZONTAL_CHROME,
  READER_THUMB_RAIL_WIDTH,
  readerSidePanelsFitTogether,
} from './reader-layout-plan.js'
import {
  clampToolbarWithinBounds,
  placeReaderMenu,
  selectionAnchorVisible,
} from './reader-overlay.js'
import { inlineReadingSwitch, readerZoomControls } from './reader-toolbar-controls.js'
import {
  anchoredScrollPosition,
  clampRenderScale,
  clampZoom,
  nextZoomPreset,
  normalizedZoomPoint,
  ZOOM_SETTLE_MS,
  type ZoomAnchor,
  zoomFromWheel,
} from './reader-zoom.js'
import { RenderScheduler, shouldCancelActiveRender } from './render-scheduler.js'
import {
  beginCitation,
  beginCitationReturn,
  beginUserSearch,
  citationGenerationCurrent,
  createSearchNavigationState,
  highlightForPage,
  resetSearchNavigation,
  searchGenerationCurrent,
} from './search-navigation.js'
import { type SummaryEditDraft, SummaryEditDraftStore } from './summary-edit-draft.js'
import { ThumbnailScheduler } from './thumbnail-queue.js'

const h = React.createElement
/** R04: one stable plugin array so memoized Markdown renderers never re-parse for identity churn. */
const REMARK_PLUGINS = [remarkGfm]

/** Wait between chat polls, waking promptly when the conversation changes. */
function waitForChatPoll(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const finish = (): void => {
      window.clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = window.setTimeout(finish, ms)
    signal.addEventListener('abort', finish, { once: true })
  })
}

const DOCUMENT_CHANGED_MESSAGE = '原文已变化，请从论文库重新打开该篇后再继续。'

function isDocumentChangedError(error: unknown): boolean {
  return error instanceof ClientRpcError && error.code === 'ERR_DOCUMENT_CHANGED'
}

function isWriteConflictError(error: unknown): boolean {
  return error instanceof ClientRpcError && error.code === 'ERR_WRITE_CONFLICT'
}

function documentChangedClientError(): ClientRpcError {
  return new ClientRpcError(DOCUMENT_CHANGED_MESSAGE, 'ERR_DOCUMENT_CHANGED')
}

interface OpenDocumentMeta {
  paperId?: string
  contentKey?: string
  contentSha256?: string
}

interface PinnedDocument {
  paperId: string
  contentKey: string
  contentSha256?: string
}

interface PinnedPageResponse {
  page: ParsedPage
  pageCount?: number
  contentSha256?: string
  document?: OpenDocumentMeta
}

interface PinnedPdfChunkResponse {
  base64: string
  bytesRead: number
  documentKey?: string
  contentSha256?: string
}

type PinnedSearchHit = SearchHit & { documentKey?: string }

function pinnedResponseMatches(
  pin: PinnedDocument | undefined,
  meta: {
    documentKey?: string
    contentSha256?: string
    document?: OpenDocumentMeta
  },
): boolean {
  if (pin === undefined) return true
  if (meta.document?.contentKey !== undefined && meta.document.contentKey !== pin.contentKey) {
    return false
  }
  if (meta.document?.paperId !== undefined && meta.document.paperId !== pin.paperId) return false
  if (meta.documentKey !== undefined && meta.documentKey !== pin.contentKey) return false
  if (
    meta.contentSha256 !== undefined &&
    pin.contentSha256 !== undefined &&
    meta.contentSha256 !== pin.contentSha256
  ) {
    return false
  }
  return true
}

/** Display name / panel id; `main.key` must equal `sidebar.panellist.id`. */
const NS = 'research-desk'
const PANEL_ID = 'research-desk'
const MAX_QUOTE_CHARS = 12000
/** Opt-in developer diagnostics; normal users never see logs, bridge internals or UI self-test. */
const DEVELOPER_MODE_STORAGE_KEY = 'research-desk.developerMode'
/** Typing in the library search should narrow the list without requiring Enter. */
/** Wait until scrolling has settled before eagerly painting neighbouring pages. */
const RENDER_IDLE_DELAY_MS = 120
/** Keep at most this many painted pages; the nearest to the current page win. */
const RENDERED_PAGE_LIMIT = 5
type RenderOutcome = 'painted' | 'cancelled' | 'failed' | 'skipped'
/** Services this Client half asks for before activation (verified against DSH shell). */
export const inject = ['slots', 'locale', 'connection'] as const

const zh = {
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
  'spike.title': 'M1 冒烟：PDF 渲染与划词',
  'library.title': '论文库',
  'library.import': '导入这篇 PDF',
  'library.refresh': '刷新',
  'library.empty': '库还是空的。填入本地 PDF 路径后点「导入」。',
  'library.pathLabel': 'PDF 路径',
  'library.importing': '正在解析、抓元数据、分类并入库…',
  'library.listLoadFailed': '读取论文库失败',
  'library.importFailed': '导入失败',
  'spike.load': '加载示例论文',
  'spike.selection': '划选结果',
  'spike.empty': '尚未加载。点击上方按钮，Host 会返回一页真实论文 PDF 及其文本坐标。',
}

const en = {
  'tab.label': 'Research Desk',
  'page.title': 'Research Desk',
  'page.subtitle': 'Read one paper properly, not fifty badly.',
  'bridge.ok': 'Plugin bridge is working',
  'bridge.loading': 'Connecting to Host…',
  'bridge.error': 'Plugin bridge is unavailable',
  'bridge.unavailable': 'DSH connection service is unavailable',
  'field.dataRoot': 'Data directory',
  'field.version': 'Plugin version',
  'field.time': 'Host time',
  'spike.title': 'M1 spike: PDF rendering and selection',
  'library.title': 'Library',
  'library.import': 'Import this PDF',
  'library.refresh': 'Refresh',
  'library.empty': 'The library is empty. Paste a local PDF path, then Import.',
  'library.pathLabel': 'PDF path',
  'library.importing': 'Parsing, fetching metadata, classifying and filing…',
  'library.listLoadFailed': 'Failed to load the library',
  'library.importFailed': 'Import failed',
  'spike.load': 'Load sample paper',
  'spike.selection': 'Selection',
  'spike.empty':
    'Not loaded yet. The button asks the Host for a real paper page and its text geometry.',
}

interface PdfChunk {
  renderPage(options: {
    bytes: Uint8Array
    pageNumber: number
    scale: number
    canvas: HTMLCanvasElement
    overlay: HTMLElement
    page?: ParsedPage
    signal?: AbortSignal
    collectGraphics?: boolean
    onCanvasPainted?: () => void
    onLinks?: (links: PageLinkBox[]) => void
  }): Promise<{ pageCount: number; width: number; height: number; links: PageLinkBox[] }>
  renderThumbnails(options: {
    bytes: Uint8Array
    width: number
    pages: number[]
  }): Promise<Record<number, string>>
  pageSizes?(options: {
    bytes: Uint8Array
  }): Promise<Array<{ page: number; width: number; height: number }>>
  renderSample(
    canvas: HTMLCanvasElement,
    overlay: HTMLElement,
    scale?: number,
  ): Promise<{ name: string; pageCount: number; width: number; height: number; pageText: string }>
  selectionInfo(
    overlay: HTMLElement,
  ): { text: string; rect: DOMRect; start: number; end: number } | undefined
  findQuoteRects(
    overlay: HTMLElement,
    quote: string,
  ): Array<{ x: number; y: number; width: number; height: number }>
  /** Recorded foreground drawing bounds as page fractions; fixed obstacles only. */
  translationGraphics?(overlay: HTMLElement): Array<{
    x: number
    y: number
    width: number
    height: number
  }>
  paintHighlights(
    overlay: HTMLElement,
    targets: ReadonlyArray<{ quote: string; start?: number; end?: number }>,
  ): number
  paintHighlightsReport?(
    overlay: HTMLElement,
    targets: ReadonlyArray<{ quote: string; start?: number; end?: number }>,
  ): { painted: number; ambiguous: number; missing: number }
  paintSearchMatch(overlay: HTMLElement, quote: string, ordinal: number): number
  pdfStats?(): { documentLoads: number; pageRenders: number }
  releaseDocument?(): Promise<void>
  extractBilingualPage?(input: {
    bytes: Uint8Array
    pageNumber: number
  }): Promise<BilingualPageModel>
}

declare global {
  // biome-ignore lint/style/useConst: installed by the generated bundle wrapper
  var __RD_LOAD_CHUNK__: ((chunkPath: string) => Promise<PdfChunk>) | undefined
}

interface OpenPaperResult {
  record: { id: string; title: string }
  pageCount: number
  page: ParsedPage
  pageSizes?: Array<{ page: number; width: number; height: number }>
  pdfSize: number
  contentSha256?: string
  document?: OpenDocumentMeta
}

/** Clickable PDF link annotation in page-local coordinates. */
interface PageLinkBox {
  page?: number
  url?: string
  x: number
  y: number
  width: number
  height: number
}

interface PageSize {
  page: number
  width: number
  height: number
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/** Highlight the overlay spans that overlap a quoted claim (evidence jump). */
interface SlotOptions {
  name: string
  id?: string
  key?: string
  order?: number
  label?: string | (() => string)
  locale?: string
  inject?: () => Record<string, unknown>
}

interface SlotsService {
  inject(ownerKey: string, register: () => unknown): () => void
  register(options: SlotOptions, component: React.ComponentType<Record<string, unknown>>): unknown
}

interface LocaleService {
  register(
    namespace: string,
    dictionaries: { zh: Record<string, string>; en: Record<string, string> },
  ): () => void
  bind(namespace: string): (key: string) => string
}

interface ClientPluginContext {
  get(name: string): unknown
  effect?: (create: () => void | (() => void), label?: string) => unknown
  slots?: SlotsService
  locale?: LocaleService
}

const colors = {
  fg: 'var(--dsw-alias-label-primary, #1f2328)',
  muted: 'var(--dsw-alias-label-secondary, #57606a)',
  border: 'var(--dsw-alias-border-default, rgba(31, 35, 40, 0.15))',
  surface: 'var(--dsw-alias-bg-surface, rgba(127, 127, 127, 0.06))',
  accent: 'var(--dsw-alias-brand-primary, #1f6feb)',
}

/** Minimal Markdown styles for rendered AI answers (tables/code/lists). */
const CHAT_MD_CSS = `
.rd-chat-md > :first-child { margin-top: 0; }
.rd-chat-md > :last-child { margin-bottom: 0; }
.rd-chat-md p { margin: 0 0 8px; }
.rd-chat-md ul, .rd-chat-md ol { margin: 0 0 8px; padding-left: 20px; }
.rd-chat-md li { margin: 2px 0; }
.rd-chat-md table { border-collapse: collapse; margin: 8px 0; font-size: 12px; }
.rd-chat-md th, .rd-chat-md td { border: 1px solid rgba(127,127,127,0.35); padding: 4px 8px; text-align: left; }
.rd-chat-md th { background: rgba(127,127,127,0.12); }
.rd-chat-md code { background: rgba(127,127,127,0.14); padding: 1px 4px; border-radius: 3px; font-size: 12px; }
.rd-chat-md pre { background: rgba(127,127,127,0.12); padding: 8px; border-radius: 6px; overflow-x: auto; }
.rd-chat-md pre code { background: transparent; padding: 0; }
.rd-chat-md blockquote { margin: 8px 0; padding-left: 10px; border-left: 3px solid rgba(127,127,127,0.4); color: inherit; opacity: 0.85; }
.rd-chat-md h1, .rd-chat-md h2, .rd-chat-md h3 { font-size: 14px; margin: 10px 0 6px; }
.rd-chat-md a { color: #1f6feb; }
/* Page link annotations: visible only on hover/focus (less visual noise). */
.rd-pdf-link { background: transparent; }
.rd-pdf-link:hover, .rd-pdf-link:focus-visible { background: rgba(31,111,235,0.16); outline: none; }
/* Reader pan/hand tool: override the text layer's I-beam while dragging. */
.rd-reader-pane::-webkit-scrollbar { height: 10px; }
.rd-reader-pane::-webkit-scrollbar-track { background: rgba(100,116,139,0.08); border-radius: 6px; }
.rd-reader-pane::-webkit-scrollbar-thumb {
  background: rgba(100,116,139,0.45);
  border: 2px solid transparent;
  border-radius: 6px;
  background-clip: padding-box;
}
.rd-reader-pane::-webkit-scrollbar-thumb:hover { background: rgba(71,85,105,0.68); background-clip: padding-box; }
.rd-reader-pan, .rd-reader-pan * { cursor: grab !important; }
.rd-reader-panning, .rd-reader-panning * { cursor: grabbing !important; user-select: none !important; }
`

let chatMdStyleInjected = false

function ensureChatMarkdownStyle(): void {
  if (chatMdStyleInjected || typeof document === 'undefined') return
  chatMdStyleInjected = true
  const style = document.createElement('style')
  style.dataset.rdChatMd = '1'
  style.textContent = CHAT_MD_CSS
  document.head.appendChild(style)
}

/** Sidebar entry icon. The shell owns the button, tooltip and active state. */
function DeskIcon(props: { size?: number; active?: boolean }): React.ReactElement {
  const size = props.size ?? 18
  return h(
    'svg',
    {
      width: size,
      height: size,
      viewBox: '0 0 24 24',
      fill: 'none',
      'aria-hidden': true,
      style: { display: 'block', color: 'currentColor', opacity: props.active ? 1 : 0.78 },
    },
    h('rect', {
      x: 3,
      y: 4,
      width: 18,
      height: 16,
      rx: 2.5,
      stroke: 'currentColor',
      strokeWidth: 1.6,
    }),
    h('path', {
      d: 'M7 8h6M7 12h10M7 16h8',
      stroke: 'currentColor',
      strokeWidth: 1.6,
      strokeLinecap: 'round',
    }),
    h('circle', { cx: 17.5, cy: 16.5, r: 3, stroke: 'currentColor', strokeWidth: 1.6 }),
  )
}

type BridgeState =
  | { status: 'loading' }
  | { status: 'ok'; ping: PingResult }
  | { status: 'error'; message: string }

function useBridge(
  connection: ClientConnection | undefined,
  t: (key: string) => string,
): BridgeState {
  const [state, setState] = React.useState<BridgeState>({ status: 'loading' })
  React.useEffect(() => {
    let cancelled = false
    if (connection === undefined || typeof connection.rpc?.call !== 'function') {
      setState({ status: 'error', message: t('bridge.unavailable') })
      return
    }
    void (async () => {
      try {
        const response = (await connection.rpc.call(
          RPC_CHANNEL,
          'ping',
          {},
        )) as ClientRpcResult<PingResult>
        if (cancelled) return
        if (response.ok) setState({ status: 'ok', ping: response.value })
        else setState({ status: 'error', message: response.error.message })
      } catch (error) {
        if (cancelled) return
        setState({
          status: 'error',
          message: error instanceof Error ? error.message : String(error),
        })
      }
    })()
    return () => {
      cancelled = true
    }
  }, [connection, t])
  return state
}

interface WorkbenchProps {
  connection?: ClientConnection
  t?: (key: string) => string
}

interface SelectionPopover {
  text: string
  /** Translation (or dictionary sense) shown in the panel. */
  body: string
  /** Failed states can be retried for the same selection without re-selecting. */
  retry?: { text: string; rect: DOMRect | undefined }
  /** R06: viewport rect + scroll position when translation started (follow fallback). */
  anchor?: { rect: DOMRect; scrollTop: number; scroller: 'page' | 'focus' }
  /** Page-margin placement (CSS space relative to the page container). */
  place?:
    | { kind: 'page'; x: number; y: number; width: number; maxHeight: number }
    | { kind: 'fixed'; x: number; y: number; width: number; maxHeight?: number }
}

/** Current DOM selection rect in viewport coordinates. */
function currentSelectionRect(): DOMRect | undefined {
  const selection = window.getSelection()
  if (selection === null || selection.rangeCount === 0) return undefined
  const rect = selection.getRangeAt(0).getBoundingClientRect()
  return rect.width > 0 || rect.height > 0 ? rect : undefined
}

const ZH_HIGHLIGHT_ISSUE_LABEL: Record<ZhHighlightIssueReason, string> = {
  'missing-identity': '高亮记录缺少块位置',
  'empty-quote': '引文为空',
  'block-missing': '未找到对应译文块',
  'offsets-mismatch': '译文已变化，原位置不再匹配',
  'quote-not-found': '译文引文已变化或缺失',
  'ambiguous-quote': '文本重复',
}

/** R06: turn per-page Chinese highlight resolution reports into one polite notice. */
function describeZhHighlightReports(reports: Record<number, ZhHighlightPaintReport>): string {
  const parts: string[] = []
  for (const key of Object.keys(reports)) {
    const page = Number(key)
    const report = reports[page]
    if (report === undefined || report.issues.length === 0) continue
    const counts = new Map<ZhHighlightIssueReason, number>()
    for (const issue of report.issues) {
      counts.set(issue.reason, (counts.get(issue.reason) ?? 0) + 1)
    }
    for (const [reason, count] of counts) {
      const label = ZH_HIGHLIGHT_ISSUE_LABEL[reason]
      parts.push(
        reason === 'ambiguous-quote'
          ? `第 ${page} 页 ${count} 条中文高亮${label}：暂按第一处显示，可重新选择以精确定位`
          : `第 ${page} 页 ${count} 条中文高亮未定位：${label}`,
      )
    }
  }
  return parts.join('；')
}

interface SelectionMenuState {
  /** Text shown in the menu / quote chip (Chinese when selected in translation). */
  text: string
  /** Original English block paired in the PDF for highlight persistence. */
  quote: string
  page: number
  rect: DOMRect
  /** Text-layer offsets: the exact occurrence anchor for the saved highlight. */
  start?: number
  end?: number
  /** Exact Chinese selection and its ink block, used for bilingual sync. */
  zhQuote?: string
  zhBlockId?: string
  /** Exact UTF-16 offsets inside the rendered Chinese block. */
  zhStart?: number
  zhEnd?: number
  source: 'pdf' | 'translation'
  left: number
  top: number
  /** Existing highlight this selection covers; clicking 高亮 then removes it. */
  toggleId?: string
}

interface MirrorTranslationDiagnosticAttempt {
  requestId: string
  page: number
  paperId: string | undefined
  epoch: number
  clickAt: number
  leadMs: number
  extractStartedAt?: number
  extractEndedAt?: number
  canvasReadyReported?: boolean
  firstPaintAt?: number
  firstVisibleReported?: boolean
}

export function Workbench(props: WorkbenchProps): React.ReactElement {
  const t = props.t ?? ((key: string) => key)
  React.useEffect(() => {
    ensureChatMarkdownStyle()
  }, [])
  const bridge = useBridge(props.connection, t)
  const diagnostics = React.useMemo(
    () =>
      createClientDiagnostics({
        send: (event) => {
          const connection = props.connection
          if (connection === undefined || typeof connection.rpc?.call !== 'function') return
          void connection.rpc
            .call(RPC_CHANNEL, 'diagnostics.record', { events: [event] })
            .catch(() => undefined)
        },
      }),
    [props.connection],
  )
  diagnostics.setEnabled(bridge.status === 'ok' && bridge.ping.diagnostics === true)
  const pageDiagnostics = React.useMemo(() => new PageAttemptTracker(diagnostics), [diagnostics])
  const pageAttemptRef = React.useRef<PageAttemptHandle | undefined>(undefined)
  const pageAttemptTargetRef = React.useRef<number | undefined>(undefined)
  const pageAttemptFrameRef = React.useRef<number | undefined>(undefined)
  const mirrorDiagRef = React.useRef<{
    pendingClick?: { at: number; page: number; epoch: number }
    byPage: Map<number, MirrorTranslationDiagnosticAttempt>
  }>({ byPage: new Map() })
  const mirrorDiagFrameRef = React.useRef<number | undefined>(undefined)
  const chunkRef = React.useRef<PdfChunk | undefined>(undefined)
  /** Shared one-shot PDF module load: reused by idle warm-up and the open path. */
  const pdfChunkPromiseRef = React.useRef<Promise<PdfChunk> | undefined>(undefined)
  const [libraryStatus, setLibraryStatus] = React.useState<string>('')
  // --- Library view (M7: Zotero-style three-pane) ------------------------
  const [importProgress, setImportProgress] = React.useState('')
  const [opened, setOpened] = React.useState<OpenPaperResult | undefined>(undefined)
  const [readerStatus, setReaderStatus] = React.useState<string>('')
  const [popover, setPopover] = React.useState<SelectionPopover | undefined>(undefined)
  const popoverRequestSeqRef = React.useRef(0)
  const selectionAbortRef = React.useRef<AbortController | undefined>(undefined)
  const cancelSelectionTranslation = React.useCallback((): void => {
    selectionAbortRef.current?.abort()
    selectionAbortRef.current = undefined
    popoverRequestSeqRef.current += 1
  }, [])
  const closeSelectionPopover = React.useCallback((): void => {
    cancelSelectionTranslation()
    setPopover(undefined)
  }, [cancelSelectionTranslation])
  const [selectionMenu, setSelectionMenu] = React.useState<SelectionMenuState | undefined>(
    undefined,
  )
  const [highlights, setHighlights] = React.useState<HighlightEntry[]>([])
  const [highlightStatus, setHighlightStatus] = React.useState('')
  const [showHighlights, setShowHighlights] = React.useState(true)
  const highlightsRef = React.useRef<HighlightEntry[]>([])

  // --- AI chat panel (FR-CHAT-02..05) -----------------------------------
  const [chatOpen, setChatOpen] = React.useState(false)
  // --- Bilingual reader: per-page lazy translation (no full-paper job) ---
  // Inline translation is the only shipped full-page translation surface.
  // The legacy flags below stay false and are removed with their modules.
  const [inlineMode, setInlineMode] = React.useState(false)
  const [inlineHeights, setInlineHeights] = React.useState<Record<number, number>>({})
  const [inlineStatuses, setInlineStatuses] = React.useState<Record<number, BilingualPageStatus>>(
    {},
  )
  const [inlineForceTokens, setInlineForceTokens] = React.useState<Record<number, number>>({})
  const [inlineRetryTokens, setInlineRetryTokens] = React.useState<Record<number, number>>({})
  const [inlineCancelTokens, setInlineCancelTokens] = React.useState<Record<number, number>>({})
  /** R03: explicit single-page choice in narrow bilingual reading (persists across resizes). */
  const [inlineReadingSide, setInlineReadingSide] = React.useState<'source' | 'zh'>('zh')
  const [pagePaintVersions, setPagePaintVersions] = React.useState<Record<number, number>>({})
  /** Model/translation survives page unload, zoom and React remounts for this paper. */
  const mirrorMemoCacheRef = React.useRef(new Map<number, BilingualMirrorMemo>())
  const reportPagePaint = React.useCallback((pageNumber: number) => {
    setPagePaintVersions((current) => ({
      ...current,
      [pageNumber]: (current[pageNumber] ?? 0) + 1,
    }))
  }, [])
  const reportInlineHeight = React.useCallback((pageNumber: number, nextHeight: number) => {
    setInlineHeights((current) => {
      const previous = current[pageNumber] ?? 0
      const rounded = Math.ceil(nextHeight)
      if (previous === rounded || (previous === 0 && nextHeight === 0)) return current
      if (rounded === 0) {
        const next = { ...current }
        delete next[pageNumber]
        return next
      }
      return { ...current, [pageNumber]: rounded }
    })
  }, [])
  const reportInlineStatus = React.useCallback((status: BilingualPageStatus) => {
    const pending = mirrorDiagRef.current.pendingClick
    if (
      pending !== undefined &&
      pending.page === status.page &&
      !mirrorDiagRef.current.byPage.has(status.page)
    ) {
      // A cached remount can publish status without issuing any new request.
      // Consume its stale toggle click here instead of attributing it later.
      mirrorDiagRef.current.pendingClick = undefined
    }
    setInlineStatuses((current) => {
      const previous = current[status.page]
      if (JSON.stringify(previous) === JSON.stringify(status)) return current
      return { ...current, [status.page]: status }
    })
  }, [])
  /** R06: per-page Chinese highlight resolution reports (never silent mismatches). */
  const [zhHighlightReports, setZhHighlightReports] = React.useState<
    Record<number, ZhHighlightPaintReport>
  >({})
  const reportZhHighlights = React.useCallback(
    (pageNumber: number, report: ZhHighlightPaintReport | undefined) => {
      setZhHighlightReports((current) => {
        if (report === undefined) {
          if (current[pageNumber] === undefined) return current
          const next = { ...current }
          delete next[pageNumber]
          return next
        }
        if (JSON.stringify(current[pageNumber]) === JSON.stringify(report)) return current
        return { ...current, [pageNumber]: report }
      })
    },
    [],
  )
  /** Recorded PDF drawing bounds (page fractions) used only as fixed obstacles. */
  const [translationGraphicsByPage, setTranslationGraphicsByPage] = React.useState<
    Record<number, Array<{ x: number; y: number; width: number; height: number }>>
  >({})
  const [includeReferences, setIncludeReferences] = React.useState(false)
  // --- Reader chrome: custom rail + scrolled-away toolbar bubble -----------
  const [scrollPane, setScrollPane] = React.useState<HTMLElement>()
  const [readerToolsVisible, setReaderToolsVisible] = React.useState(false)
  const [readerToolsOpen, setReaderToolsOpen] = React.useState(false)
  const readerToolsVisibleRef = React.useRef(false)
  /** Developer-only diagnostics. Enable with localStorage[DEVELOPER_MODE_STORAGE_KEY] = '1'. */
  const [developerMode, setDeveloperMode] = React.useState(false)
  /** Responsive reader header overflow menu (Notes & summary / read-only Markdown preview). */
  const [readerMenuOpen, setReaderMenuOpen] = React.useState(false)
  const readerMenuRef = React.useRef<HTMLDivElement | null>(null)
  const readerMenuTriggerRef = React.useRef<HTMLButtonElement | null>(null)
  const [readerMenuPlacement, setReaderMenuPlacement] = React.useState<
    { left: number; top: number } | undefined
  >(undefined)
  /** Right-hand notes area (summary / tags / highlights), collapsed by default (T6). */
  const [toolsOpen, setToolsOpen] = React.useState(false)
  const toolsPanelRef = React.useRef<HTMLDivElement | null>(null)
  const toolsFocusReturnRef = React.useRef(false)
  const [chatPending, setChatPending] = React.useState(false)
  /** R04: the draft lives in ChatComposer; the parent keeps it across dock close and resets it per paper. */
  const chatDraftRef = React.useRef('')
  const chatComposerRef = React.useRef<ChatComposerHandle | null>(null)
  const [chatDraftResetToken, setChatDraftResetToken] = React.useState(0)
  const [chatMode, setChatMode] = React.useState<ChatRequestMode>('explain')
  const [chatStatus, setChatStatus] = React.useState('')
  const [contextSummary, setContextSummary] = React.useState<ContextSummary | undefined>(undefined)
  const [quoteChip, setQuoteChip] = React.useState<
    { text: string; page: number; quoteText?: string } | undefined
  >(undefined)
  const [chatMessages, setChatMessages] = React.useState<ChatMessage[]>([])
  const chatGenerationRef = React.useRef(0)
  const chatAbortRef = React.useRef<AbortController | undefined>(undefined)
  const chatMessageSeqRef = React.useRef(0)
  const chatJobIdRef = React.useRef<string | undefined>(undefined)
  /** True once the current open session has a question/answer or is generating. */
  const chatConversationRef = React.useRef(false)
  /** One in-flight/settled context preheat per open epoch; prevents duplicate stale status updates. */
  const contextPrepRef = React.useRef<
    { paperId: string; epoch: number; promise: Promise<void> } | undefined
  >(undefined)
  const [globalError, setGlobalError] = React.useState('')
  const [debugLog, setDebugLog] = React.useState<string[]>([])
  const [selfTestRunning, setSelfTestRunning] = React.useState(false)
  const [selfTestResults, setSelfTestResults] = React.useState<string[]>([])
  const [readerToolsResetKey, setReaderToolsResetKey] = React.useState(0)

  React.useEffect(() => {
    try {
      setDeveloperMode(window.localStorage.getItem(DEVELOPER_MODE_STORAGE_KEY) === '1')
    } catch {
      setDeveloperMode(false)
    }
  }, [])

  const toggleReaderMenu = React.useCallback(() => {
    if (readerMenuOpen) {
      setReaderMenuOpen(false)
      return
    }
    const trigger = readerMenuTriggerRef.current
    if (trigger !== null) {
      const bar = readerTopbarRef.current?.getBoundingClientRect()
      // R06: initial estimate; the open effect refines it from the measured menu.
      setReaderMenuPlacement(
        placeReaderMenu(
          trigger.getBoundingClientRect(),
          { width: 188, height: 84 },
          { width: window.innerWidth, height: window.innerHeight },
          bar === undefined ? undefined : { belowTop: bar.bottom + 4 },
        ),
      )
    }
    setReaderMenuOpen(true)
  }, [readerMenuOpen])

  React.useEffect(() => {
    if (!readerMenuOpen) return
    const reposition = (): void => {
      const trigger = readerMenuTriggerRef.current
      const menu = readerMenuRef.current?.querySelector<HTMLElement>('[role="menu"]')
      if (trigger === null || menu === null || menu === undefined) return
      const bar = readerTopbarRef.current?.getBoundingClientRect()
      const next = placeReaderMenu(
        trigger.getBoundingClientRect(),
        { width: menu.offsetWidth || 188, height: menu.offsetHeight || 84 },
        { width: window.innerWidth, height: window.innerHeight },
        bar === undefined ? undefined : { belowTop: bar.bottom + 4 },
      )
      setReaderMenuPlacement((current) =>
        current !== undefined &&
        Math.abs(current.left - next.left) < 0.5 &&
        Math.abs(current.top - next.top) < 0.5
          ? current
          : next,
      )
    }
    const onPointerDown = (event: PointerEvent): void => {
      const menu = readerMenuRef.current
      if (menu !== null && event.target instanceof Node && !menu.contains(event.target)) {
        setReaderMenuOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      const trigger = readerMenuTriggerRef.current
      const menu = readerMenuRef.current?.querySelector<HTMLElement>('[role="menu"]')
      if (event.key === 'Escape') {
        setReaderMenuOpen(false)
        trigger?.focus({ preventScroll: true })
        return
      }
      if (
        event.key !== 'ArrowDown' &&
        event.key !== 'ArrowUp' &&
        event.key !== 'Home' &&
        event.key !== 'End'
      ) {
        return
      }
      if (trigger === null || menu === null || menu === undefined) return
      const items = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      if (items.length === 0) return
      const active = document.activeElement
      const index = active instanceof HTMLElement ? items.indexOf(active) : -1
      if (active !== trigger && index < 0) return
      event.preventDefault()
      const nextIndex =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? items.length - 1
            : event.key === 'ArrowUp'
              ? index < 0
                ? items.length - 1
                : (index - 1 + items.length) % items.length
              : index < 0
                ? 0
                : (index + 1) % items.length
      items[nextIndex]?.focus()
    }
    reposition()
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', reposition)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', reposition)
    }
  }, [readerMenuOpen])

  const pushDebug = React.useCallback((message: string) => {
    setDebugLog((current) => [
      ...current.slice(-7),
      `${new Date().toLocaleTimeString()} ${message}`,
    ])
  }, [])

  /**
   * Development self-test: drives the real rendered controls with DOM events
   * (no OS-level input), reports into the diagnostic panel, and restores the
   * reader scroll position and saved bubble position afterwards.
   */
  const runReaderSelfTest = React.useCallback(async () => {
    if (selfTestRunning) return
    setSelfTestRunning(true)
    const results: string[] = []
    const check = (name: string, ok: boolean, detail?: string): void => {
      results.push(`${ok ? '✅' : '❌'} ${name}${detail === undefined ? '' : `：${detail}`}`)
    }
    const wait = (ms: number) =>
      new Promise<void>((resolve) => {
        window.setTimeout(resolve, ms)
      })
    const root = document.querySelector<HTMLElement>(
      '[data-rd-scroll-root="page"], [data-rd-scroll-root="focus"]',
    )
    const originalScroll = root?.scrollTop ?? 0
    const storageKey = 'research-desk.readerToolsPosition'
    const originalPosition = localStorage.getItem(storageKey)
    let bubbleOpen = false
    try {
      if (root !== null) {
        root.scrollTop = Math.min(root.scrollHeight, Math.max(360, root.clientHeight * 0.6))
        root.dispatchEvent(new Event('scroll', { bubbles: true }))
        await wait(220)
      }
      const bubble = document.querySelector<HTMLElement>('[data-rd-reader-tools]')
      check('滚动后出现阅读工具气泡', bubble !== null)
      if (bubble !== null) {
        const expand = bubble.querySelector<HTMLButtonElement>('button[aria-label="展开阅读工具"]')
        check('气泡可点开按钮存在', expand !== null)
        expand?.click()
        await wait(80)
        bubbleOpen = true
        const panel = bubble.querySelector<HTMLElement>('div[title="拖动移动阅读工具"]')
        check('展开面板出现', panel !== null)
        check('页码下拉出现', panel?.querySelector('select') !== null)
        if (panel !== null) {
          const before = panel.getBoundingClientRect()
          const pointer = {
            bubbles: true,
            cancelable: true,
            pointerId: 91,
            isPrimary: true,
            pointerType: 'mouse',
            button: 0,
          }
          panel.dispatchEvent(
            new window.PointerEvent('pointerdown', {
              ...pointer,
              clientX: before.left + 40,
              clientY: before.top + 40,
            }),
          )
          document.dispatchEvent(
            new window.PointerEvent('pointermove', {
              ...pointer,
              clientX: before.left + 70,
              clientY: before.top + 55,
            }),
          )
          document.dispatchEvent(
            new window.PointerEvent('pointerup', {
              ...pointer,
              clientX: before.left + 70,
              clientY: before.top + 55,
            }),
          )
          await wait(80)
          const after = bubble.getBoundingClientRect()
          check(
            '气泡可拖动',
            Math.abs(after.left - before.left) > 8 || Math.abs(after.top - before.top) > 8,
          )
        }
        bubble.querySelector<HTMLButtonElement>('button[aria-label="收起阅读工具"]')?.click()
        await wait(80)
        bubbleOpen = false
        check('气泡可收起', !bubble.querySelector('[title="拖动移动阅读工具"]'))
        const reopened = document.querySelector<HTMLElement>('[data-rd-reader-tools]')
        reopened?.querySelector<HTMLButtonElement>('button[aria-label="展开阅读工具"]')?.click()
        await wait(80)
        bubbleOpen = true
        const activeBubble = document.querySelector<HTMLElement>('[data-rd-reader-tools]') ?? bubble
        const chatWasOpen = document.querySelector('[data-rd-chat]') !== null
        const ask = Array.from(activeBubble.querySelectorAll<HTMLButtonElement>('button')).find(
          (button) => ['问 AI', '关闭 AI'].includes(button.textContent?.trim() ?? ''),
        )
        check('气泡问 AI/关闭按钮存在', ask !== undefined)
        if (!chatWasOpen) ask?.click()
        await wait(180)
        const chat = document.querySelector<HTMLElement>('[data-rd-chat]')
        check('问 AI 侧栏打开', chat !== null)
        if (chat !== null) {
          const closeAi = Array.from(chat.querySelectorAll<HTMLButtonElement>('button')).find(
            (button) => button.textContent?.trim() === '关闭 AI',
          )
          check('AI 侧栏关闭按钮存在', closeAi !== undefined)
          closeAi?.click()
          await wait(100)
          check('AI 侧栏可关闭', document.querySelector('[data-rd-chat]') === null)
        }
        activeBubble.querySelector<HTMLButtonElement>('button[aria-label="收起阅读工具"]')?.click()
        bubbleOpen = false
      }
      check('自检过程中无页面异常', globalError === '')
    } catch (error) {
      check('自检执行异常', false, error instanceof Error ? error.message : String(error))
    } finally {
      if (bubbleOpen) {
        document
          .querySelector<HTMLButtonElement>(
            '[data-rd-reader-tools] button[aria-label="收起阅读工具"]',
          )
          ?.click()
      }
      if (root !== null) root.scrollTop = originalScroll
      if (originalPosition === null) localStorage.removeItem(storageKey)
      else localStorage.setItem(storageKey, originalPosition)
      setReaderToolsResetKey((value) => value + 1)
      setSelfTestResults(results)
      setSelfTestRunning(false)
      pushDebug(
        `界面自检完成：${results.filter((line) => line.startsWith('✅')).length}/${results.length} 通过`,
      )
    }
  }, [globalError, pushDebug, selfTestRunning])

  React.useEffect(() => {
    if (!developerMode) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.altKey && event.shiftKey && event.key.toLowerCase() === 'd') {
        event.preventDefault()
        void runReaderSelfTest()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [developerMode, runReaderSelfTest])

  // Surface silent failures: React swallows exceptions thrown inside event handlers.
  React.useEffect(() => {
    const onError = (event: ErrorEvent) => {
      setGlobalError(`JS 异常：${event.message}`)
    }
    const onRejection = (event: PromiseRejectionEvent) => {
      setGlobalError(`未处理的 Promise 异常：${String(event.reason)}`)
    }
    window.addEventListener('error', onError)
    window.addEventListener('unhandledrejection', onRejection)
    return () => {
      window.removeEventListener('error', onError)
      window.removeEventListener('unhandledrejection', onRejection)
    }
  }, [])

  // --- AI summary (M4) ---------------------------------------------------
  const [summary, setSummary] = React.useState<StoredSummary | undefined>(undefined)
  const [summaryPending, setSummaryPending] = React.useState(false)
  const [summaryEditing, setSummaryEditing] = React.useState(false)
  const [summaryDraft, setSummaryDraft] = React.useState('')
  const [summaryDraftId, setSummaryDraftId] = React.useState<string | undefined>(undefined)
  const [summaryDraftPaperId, setSummaryDraftPaperId] = React.useState<string | undefined>(
    undefined,
  )
  const summaryDraftsRef = React.useRef(new SummaryEditDraftStore())
  const summaryEditRef = React.useRef<SummaryEditDraft | undefined>(undefined)
  /** D01: confirmed baseline for the currently displayed summary of this open. */
  const summaryBaselineRef = React.useRef<SummaryWriteIntent | undefined>(undefined)
  /** D01: source baseline for the current server-side AI summary draft. */
  const summaryDraftIntentRef = React.useRef<SummaryWriteIntent | undefined>(undefined)
  const [summaryStatus, setSummaryStatus] = React.useState('')
  const [notePreview, setNotePreview] = React.useState<string | undefined>(undefined)

  // --- Note metadata (T4.3: tags + reading status) -----------------------
  const [noteMeta, setNoteMeta] = React.useState<NoteMeta | undefined>(undefined)
  const [tagsInput, setTagsInput] = React.useState('')
  const [metaStatusDraft, setMetaStatusDraft] = React.useState<ReadingStatus | undefined>(undefined)
  const [noteLastPage, setNoteLastPage] = React.useState<number | undefined>(undefined)
  const [metaStatus, setMetaStatus] = React.useState('')
  const noteMetaRef = React.useRef<NoteMeta | undefined>(undefined)
  const noteLastPageRef = React.useRef<number | undefined>(undefined)
  noteMetaRef.current = noteMeta
  noteLastPageRef.current = noteLastPage
  const metaStatusDraftRef = React.useRef<ReadingStatus | undefined>(undefined)
  metaStatusDraftRef.current = metaStatusDraft

  // --- Full-text search (FR-READ-04) -------------------------------------
  const [searchQuery, setSearchQuery] = React.useState('')
  const [searchMatches, setSearchMatches] = React.useState<
    Array<{ page: number; ordinal: number; snippet: string }>
  >([])
  const [searchIndex, setSearchIndex] = React.useState(0)
  const [searchStatus, setSearchStatus] = React.useState('')
  const [citationMark, setCitationMark] = React.useState<
    { query: string; page: number; ordinal: number; snippet: string } | undefined
  >(undefined)
  const citationReturnAnchorRef = React.useRef<{
    page: number
    offset: number
    scrollTop: number
    searchStatus: string
  } | null>(null)
  /** A03: generation tickets for user search navigation and temporary citation jumps. */
  const searchNavigationRef = React.useRef(createSearchNavigationState())
  /** Latest committed search/citation highlight state for async page paints. */
  const searchPaintRef = React.useRef({ citationMark, searchMatches, searchIndex, searchQuery })
  searchPaintRef.current = { citationMark, searchMatches, searchIndex, searchQuery }

  const readerPaneRef = React.useRef<HTMLDivElement | null>(null)
  const readerSectionRef = React.useRef<HTMLElement | null>(null)
  /** Continuous reader: per-page DOM, parse data and rendered-page bookkeeping. */
  const pageWrapperRefs = React.useRef(new Map<number, HTMLDivElement>())
  const pageInnerRefs = React.useRef(new Map<number, HTMLDivElement>())
  const pageCanvasRefs = React.useRef(new Map<number, HTMLCanvasElement>())
  const pageOverlayRefs = React.useRef(new Map<number, HTMLDivElement>())
  const pageDataRefs = React.useRef(new Map<number, ParsedPage>())
  const pageRequestTasksRef = React.useRef(new Map<number, Promise<ParsedPage | undefined>>())
  const renderedPagesRef = React.useRef(new Set<number>())
  const renderSchedulerRef = React.useRef<RenderScheduler<RenderOutcome> | null>(null)
  if (renderSchedulerRef.current === null) {
    renderSchedulerRef.current = new RenderScheduler<RenderOutcome>()
  }
  const renderIdleTimerRef = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const idlePagesRef = React.useRef<number[]>([])
  /** Pages the current viewport/explicit jump still wants painted. */
  const neededPagesRef = React.useRef<Set<number>>(new Set())
  /** Stable per-page ref callbacks: inline refs would detach/rebind every page on each React commit. */
  const pageRefSettersRef = React.useRef(new Map<string, (element: HTMLElement | null) => void>())
  const pageRefSetter = React.useCallback(
    (kind: 'wrapper' | 'inner' | 'canvas' | 'overlay', page: number) => {
      const key = `${kind}:${page}`
      const cached = pageRefSettersRef.current.get(key)
      if (cached !== undefined) return cached
      const store: Map<number, HTMLElement> =
        kind === 'wrapper'
          ? (pageWrapperRefs.current as unknown as Map<number, HTMLElement>)
          : kind === 'inner'
            ? (pageInnerRefs.current as unknown as Map<number, HTMLElement>)
            : kind === 'canvas'
              ? (pageCanvasRefs.current as unknown as Map<number, HTMLElement>)
              : (pageOverlayRefs.current as unknown as Map<number, HTMLElement>)
      const setter = (element: HTMLElement | null): void => {
        if (element === null) store.delete(page)
        else store.set(page, element)
      }
      pageRefSettersRef.current.set(key, setter)
      return setter
    },
    [],
  )
  const renderEpochRef = React.useRef(0)
  const scrollRafRef = React.useRef(0)
  const lastPageTimerRef = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  /** D03: one progress request in flight; later writes coalesce to the latest page. */
  const progressSaveRef = React.useRef<{ inFlight: boolean; pending: boolean }>({
    inFlight: false,
    pending: false,
  })
  const openTargetRef = React.useRef<{ page: number; highlightId?: string } | undefined>(undefined)
  const [pageSizes, setPageSizes] = React.useState<PageSize[]>([])
  const [pageLinksByPage, setPageLinksByPage] = React.useState<Record<number, PageLinkBox[]>>({})
  const [readerScale, setReaderScale] = React.useState(1)
  const [chunkReady, setChunkReady] = React.useState(false)
  /** Page to resume at when the note remembers `last_page`. */
  const resumePageRef = React.useRef<number | null>(null)
  const [readerPaneWidth, setReaderPaneWidth] = React.useState(0)
  const pageLayoutRef = React.useRef<{ regions: MarginRegion[] } | undefined>(undefined)
  const pdfBytesRef = React.useRef<Uint8Array | undefined>(undefined)
  const translateTimerRef = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const chatInputRef = React.useRef<HTMLTextAreaElement | null>(null)
  const chatSubmittingRef = React.useRef(false)
  const searchComposingRef = React.useRef(false)
  const [currentPage, setCurrentPage] = React.useState(1)
  const currentPageRef = React.useRef(1)
  const chatAnchorRef = React.useRef<{ page: number; offset: number } | null>(null)
  const layoutRestoreActiveRef = React.useRef(false)
  /** Last measured reading anchor (page + fraction at the pane top), kept fresh on every scroll. */
  const readingAnchorRef = React.useRef<{ page: number; offset: number } | null>(null)
  /** Latest updateVisiblePages callback, for the async restore release (declared later in this component). */
  const updateVisiblePagesRef = React.useRef<(() => void) | undefined>(undefined)
  /** Bumping this re-arms the anchored restore timeline (ResizeObserver / async page growth). */
  const [layoutRestoreTicket, setLayoutRestoreTicket] = React.useState(0)
  /** Set by a deliberate user gesture; suppressed the legacy fallback scroll until the next transition. */
  const layoutUserCancelledRef = React.useRef(false)
  /** Parsed data of the page currently painted (lets us repaint annotations only). */
  const currentPageDataRef = React.useRef<ParsedPage | undefined>(undefined)
  /** Id of the paper currently open, used to drop stale async responses. */
  const activePaperRef = React.useRef<string | undefined>(undefined)
  /** D04: the opened PDF content this reader session is pinned to. */
  const pinnedDocumentRef = React.useRef<PinnedDocument | undefined>(undefined)
  /** Monotonic generation for one open/close of the reader (A04). */
  const openEpochRef = React.useRef(0)
  /** True only for the latest open request and its currently active paper. */
  const isOpenActive = React.useCallback(
    (paperId: string, epoch: number = openEpochRef.current): boolean =>
      epoch === openEpochRef.current && activePaperRef.current === paperId,
    [],
  )
  /** Expected document key for document-derived RPCs of this active session. */
  const expectedDocumentKeyFor = React.useCallback(
    (paperId: string, epoch: number = openEpochRef.current): string | undefined => {
      const pin = pinnedDocumentRef.current
      return epoch === openEpochRef.current &&
        activePaperRef.current === paperId &&
        pin?.paperId === paperId
        ? pin.contentKey
        : undefined
    },
    [],
  )
  /** D01: epoch + current paper + pinned document must all still identify this open. */
  const isPinnedSessionActive = React.useCallback(
    (paperId: string, epoch: number, expectedDocumentKey?: string): boolean => {
      if (!isOpenActive(paperId, epoch)) return false
      return (
        expectedDocumentKey === undefined ||
        expectedDocumentKeyFor(paperId, epoch) === expectedDocumentKey
      )
    },
    [expectedDocumentKeyFor, isOpenActive],
  )
  /** Reader zoom multiplier on top of the fit-to-width scale. */
  const zoomRef = React.useRef(1)
  /** Materialized pdf.js scale target (updated when a zoom gesture settles). */
  const readerScaleRef = React.useRef(1)
  /** Visual layout scale; changes immediately during smooth zoom previews. */
  const displayScaleRef = React.useRef(1)
  /**
   * Page-local scale of each PDF face (canvas + selectable text layer + links).
   * During a zoom preview the face keeps this scale and is CSS-transformed as a
   * whole into the target page slot. A bitmap-only placeholder is promoted to
   * the target scale before a new text layer is generated.
   */
  const pageRenderScaleRef = React.useRef(new Map<number, number>())
  /** Re-render page faces after their committed local scale is promoted. */
  const [, refreshPageFaces] = React.useReducer((value: number) => value + 1, 0)
  const zoomPreviewRef = React.useRef(false)
  const zoomCommitTimerRef = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const zoomAnchorRef = React.useRef<ZoomAnchor | undefined>(undefined)
  const zoomRafRef = React.useRef(0)
  const pendingZoomRef = React.useRef<
    { zoom: number; anchor?: { clientX: number; clientY: number } } | undefined
  >(undefined)
  const lastReaderPointerRef = React.useRef<{ clientX: number; clientY: number } | undefined>(
    undefined,
  )
  const [zoomLabel, setZoomLabel] = React.useState(100)
  const [panMode, setPanMode] = React.useState(false)
  const [spacePan, setSpacePan] = React.useState(false)
  const spacePanRef = React.useRef(false)
  const [panning, setPanning] = React.useState(false)
  const panDragRef = React.useRef<{
    pointerId: number
    startX: number
    startY: number
    scrollLeft: number
    scrollTop: number
  } | null>(null)
  const panMovedRef = React.useRef(false)
  const [focusReading, setFocusReading] = React.useState(false)
  const pageRootRef = React.useRef<HTMLDivElement | null>(null)
  const cancelPageAttempt = React.useCallback((): void => {
    if (pageAttemptFrameRef.current !== undefined) {
      window.cancelAnimationFrame(pageAttemptFrameRef.current)
      pageAttemptFrameRef.current = undefined
    }
    pageAttemptRef.current = undefined
    pageAttemptTargetRef.current = undefined
    pageDiagnostics.cancel()
  }, [pageDiagnostics])
  /**
   * E01: first-visible is only reported after a real rAF tick confirms the
   * painted canvas intersects the reader's visible bounds. A DOM commit or a
   * merely painted offscreen page never satisfies this check.
   */
  const schedulePageFirstVisible = React.useCallback(
    (attempt: PageAttemptHandle, paperId: string, epoch: number, pageNumber: number): void => {
      if (pageAttemptFrameRef.current !== undefined) {
        window.cancelAnimationFrame(pageAttemptFrameRef.current)
        pageAttemptFrameRef.current = undefined
      }
      const check = (frames: number): void => {
        pageAttemptFrameRef.current = undefined
        if (
          pageAttemptRef.current !== attempt ||
          openEpochRef.current !== epoch ||
          activePaperRef.current !== paperId
        ) {
          return
        }
        const canvas = pageCanvasRefs.current.get(pageNumber)
        const wrapper = pageWrapperRefs.current.get(pageNumber)
        const container = focusReading ? readerSectionRef.current : pageRootRef.current
        if (
          canvas === undefined ||
          canvas.dataset.painted !== '1' ||
          wrapper === undefined ||
          container === null
        ) {
          return
        }
        const containerRect = container.getBoundingClientRect()
        const top = focusReading ? containerRect.top : Math.max(containerRect.top, 0)
        const bottom = focusReading
          ? containerRect.bottom
          : Math.min(containerRect.bottom, window.innerHeight)
        const rect = wrapper.getBoundingClientRect()
        const canvasRect = canvas.getBoundingClientRect()
        const wrapperStyle = getComputedStyle(wrapper)
        const canvasStyle = getComputedStyle(canvas)
        const visible =
          top < bottom &&
          rect.width > 0 &&
          rect.height > 0 &&
          rect.bottom > top &&
          rect.top < bottom &&
          canvasRect.width > 0 &&
          canvasRect.height > 0 &&
          wrapperStyle.display !== 'none' &&
          wrapperStyle.visibility !== 'hidden' &&
          canvasStyle.display !== 'none' &&
          canvasStyle.visibility !== 'hidden'
        if (visible) {
          attempt.firstVisible(pageNumber)
          return
        }
        if (frames < 240) {
          pageAttemptFrameRef.current = window.requestAnimationFrame(() => check(frames + 1))
        }
      }
      pageAttemptFrameRef.current = window.requestAnimationFrame(() => check(0))
    },
    [focusReading],
  )
  const notePageExtractStart = React.useCallback(
    (paperId: string, epoch: number, pageNumber: number, cacheHit: boolean): void => {
      const attempt = pageAttemptRef.current
      if (
        attempt === undefined ||
        openEpochRef.current !== epoch ||
        activePaperRef.current !== paperId
      ) {
        return
      }
      attempt.extractStart(pageNumber, { cacheHit })
    },
    [],
  )
  const notePageExtractEnd = React.useCallback(
    (paperId: string, epoch: number, pageNumber: number, ok: boolean): void => {
      const attempt = pageAttemptRef.current
      if (
        attempt === undefined ||
        openEpochRef.current !== epoch ||
        activePaperRef.current !== paperId
      ) {
        return
      }
      attempt.extractEnd(pageNumber, { status: ok ? 'ok' : 'failed' })
    },
    [],
  )
  const notePageCanvasReady = React.useCallback(
    (paperId: string, epoch: number, pageNumber: number): void => {
      const attempt = pageAttemptRef.current
      if (
        attempt === undefined ||
        pageAttemptTargetRef.current !== pageNumber ||
        openEpochRef.current !== epoch ||
        activePaperRef.current !== paperId
      ) {
        return
      }
      attempt.canvasReady(pageNumber)
      schedulePageFirstVisible(attempt, paperId, epoch, pageNumber)
    },
    [schedulePageFirstVisible],
  )
  const cancelMirrorTranslationDiagnostics = React.useCallback((): void => {
    if (mirrorDiagFrameRef.current !== undefined) {
      window.cancelAnimationFrame(mirrorDiagFrameRef.current)
      mirrorDiagFrameRef.current = undefined
    }
    mirrorDiagRef.current.pendingClick = undefined
    mirrorDiagRef.current.byPage.clear()
  }, [])
  /**
   * E01 translation path: MirrorPage already owns a random attempt id and
   * reports DOM first-paint. Confirm that at least one actually rendered
   * Chinese block intersects the visible reader bounds on a real rAF before
   * reporting first-visible under the same request id.
   */
  const scheduleMirrorFirstVisible = React.useCallback(
    (attempt: MirrorTranslationDiagnosticAttempt): void => {
      if (mirrorDiagFrameRef.current !== undefined) {
        window.cancelAnimationFrame(mirrorDiagFrameRef.current)
        mirrorDiagFrameRef.current = undefined
      }
      const check = (frames: number): void => {
        mirrorDiagFrameRef.current = undefined
        if (
          !diagnostics.isEnabled ||
          attempt.firstVisibleReported === true ||
          mirrorDiagRef.current.byPage.get(attempt.page) !== attempt ||
          activePaperRef.current !== attempt.paperId ||
          openEpochRef.current !== attempt.epoch
        ) {
          return
        }
        const sourceCanvas = pageCanvasRefs.current.get(attempt.page)
        if (sourceCanvas?.dataset.painted !== '1') {
          if (frames < 240) {
            mirrorDiagFrameRef.current = window.requestAnimationFrame(() => check(frames + 1))
          }
          return
        }
        const wrapper = pageWrapperRefs.current.get(attempt.page)
        const container = focusReading ? readerSectionRef.current : pageRootRef.current
        if (wrapper === undefined || container === null) return
        const containerRect = container.getBoundingClientRect()
        const top = focusReading ? containerRect.top : Math.max(containerRect.top, 0)
        const bottom = focusReading
          ? containerRect.bottom
          : Math.min(containerRect.bottom, window.innerHeight)
        const left = containerRect.left
        const right = containerRect.right
        const blocks = wrapper.querySelectorAll('[data-rd-flow-item] [data-rd-zh="1"]')
        let visible = sourceCanvas.dataset.painted === '1' && wrapper !== undefined
        if (visible) {
          visible = false
          for (const block of blocks) {
            const element = block instanceof HTMLElement ? block : null
            if (element === null || (element.textContent ?? '').trim().length === 0) continue
            const style = getComputedStyle(element)
            if (style.display === 'none' || style.visibility === 'hidden') continue
            const rect = element.getBoundingClientRect()
            if (
              rect.width > 0 &&
              rect.height > 0 &&
              rect.bottom > top &&
              rect.top < bottom &&
              rect.right > left &&
              rect.left < right
            ) {
              visible = true
              break
            }
          }
        }
        if (visible) {
          const at = Date.now()
          attempt.firstVisibleReported = true
          diagnostics.report('page-attempt', {
            requestId: attempt.requestId,
            page: attempt.page,
            stage: 'first-visible',
            elapsedMs: Math.max(0, at - attempt.clickAt),
            durationMs: Math.max(0, at - (attempt.firstPaintAt ?? attempt.clickAt)),
          })
          return
        }
        if (frames < 240) {
          mirrorDiagFrameRef.current = window.requestAnimationFrame(() => check(frames + 1))
        }
      }
      mirrorDiagFrameRef.current = window.requestAnimationFrame(() => check(0))
    },
    [diagnostics, focusReading],
  )
  const isCurrentMirrorAttempt = React.useCallback(
    (attempt: MirrorTranslationDiagnosticAttempt): boolean =>
      mirrorDiagRef.current.byPage.get(attempt.page) === attempt &&
      activePaperRef.current === attempt.paperId &&
      openEpochRef.current === attempt.epoch,
    [],
  )
  const mirrorDiagnostics = React.useMemo<ClientDiagnostics>(() => {
    const report = (event: string, data: Record<string, unknown>): boolean => {
      if (!diagnostics.isEnabled) return false
      if (event !== 'page-attempt') {
        return diagnostics.report(event, data)
      }
      const requestId = typeof data.requestId === 'string' ? data.requestId : undefined
      const page = typeof data.page === 'number' ? data.page : undefined
      const stage = typeof data.stage === 'string' ? data.stage : undefined
      if (requestId === undefined || page === undefined || stage === undefined) {
        return diagnostics.report(event, data)
      }
      const state = mirrorDiagRef.current
      let attempt = state.byPage.get(page)
      if (attempt === undefined || attempt.requestId !== requestId) {
        const now = Date.now()
        if (
          state.pendingClick !== undefined &&
          (state.pendingClick.epoch !== openEpochRef.current || now - state.pendingClick.at > 5000)
        ) {
          state.pendingClick = undefined
        }
        const pending =
          state.pendingClick !== undefined && state.pendingClick.page === page
            ? state.pendingClick
            : undefined
        attempt = {
          requestId,
          page,
          paperId: activePaperRef.current,
          epoch: openEpochRef.current,
          clickAt: pending?.at ?? now,
          leadMs: pending === undefined ? 0 : Math.max(0, now - pending.at),
        }
        state.byPage.set(page, attempt)
        if (pending !== undefined) {
          state.pendingClick = undefined
          diagnostics.report('page-attempt', {
            requestId,
            page,
            stage: 'click',
            elapsedMs: 0,
          })
        }
      }
      if (stage === 'layout-ready' && attempt.canvasReadyReported !== true) {
        const at = Date.now()
        attempt.canvasReadyReported = true
        diagnostics.report('page-attempt', {
          requestId,
          page,
          stage: 'canvas-ready',
          elapsedMs: Math.max(0, at - attempt.clickAt),
          durationMs:
            attempt.extractEndedAt === undefined ? 0 : Math.max(0, at - attempt.extractEndedAt),
        })
      }
      if (stage === 'first-paint') {
        attempt.firstPaintAt = Date.now()
        const forwarded = diagnostics.report(event, {
          ...data,
          ...(attempt.leadMs > 0 && typeof data.elapsedMs === 'number'
            ? { elapsedMs: data.elapsedMs + attempt.leadMs }
            : {}),
        })
        scheduleMirrorFirstVisible(attempt)
        return forwarded
      }
      return diagnostics.report(event, {
        ...data,
        ...(attempt.leadMs > 0 && typeof data.elapsedMs === 'number'
          ? { elapsedMs: data.elapsedMs + attempt.leadMs }
          : {}),
      })
    }
    return new Proxy(diagnostics, {
      get(target, property) {
        if (property === 'report') return report
        if (property === 'isEnabled') return target.isEnabled
        const value = Reflect.get(target, property, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  }, [diagnostics, scheduleMirrorFirstVisible])
  const extractMirrorWithDiagnostics = React.useCallback(
    async (options: { bytes: Uint8Array; pageNumber: number }): Promise<BilingualPageModel> => {
      const chunk = chunkRef.current
      if (chunk?.extractBilingualPage === undefined) {
        throw new Error('PDF 文本抽取尚不可用')
      }
      if (!diagnostics.isEnabled) return chunk.extractBilingualPage(options)
      const attempt = mirrorDiagRef.current.byPage.get(options.pageNumber)
      if (
        attempt !== undefined &&
        attempt.extractStartedAt === undefined &&
        isCurrentMirrorAttempt(attempt)
      ) {
        attempt.extractStartedAt = Date.now()
        diagnostics.report('page-attempt', {
          requestId: attempt.requestId,
          page: options.pageNumber,
          stage: 'extract-start',
          elapsedMs: Math.max(0, attempt.extractStartedAt - attempt.clickAt),
        })
      }
      try {
        const model = await chunk.extractBilingualPage(options)
        if (
          attempt !== undefined &&
          attempt.extractStartedAt !== undefined &&
          attempt.extractEndedAt === undefined &&
          isCurrentMirrorAttempt(attempt)
        ) {
          attempt.extractEndedAt = Date.now()
          diagnostics.report('page-attempt', {
            requestId: attempt.requestId,
            page: options.pageNumber,
            stage: 'extract-end',
            elapsedMs: Math.max(0, attempt.extractEndedAt - attempt.clickAt),
            durationMs: Math.max(0, attempt.extractEndedAt - attempt.extractStartedAt),
            status: 'ok',
          })
        }
        return model
      } catch (error) {
        if (
          attempt !== undefined &&
          attempt.extractStartedAt !== undefined &&
          attempt.extractEndedAt === undefined &&
          isCurrentMirrorAttempt(attempt)
        ) {
          attempt.extractEndedAt = Date.now()
          diagnostics.report('page-attempt', {
            requestId: attempt.requestId,
            page: options.pageNumber,
            stage: 'extract-end',
            elapsedMs: Math.max(0, attempt.extractEndedAt - attempt.clickAt),
            durationMs: Math.max(0, attempt.extractEndedAt - attempt.extractStartedAt),
            status: 'failed',
          })
        }
        throw error
      }
    },
    [diagnostics, isCurrentMirrorAttempt],
  )
  /** The page + fractional offset at the pane top before a layout transition. */
  const captureReadingAnchor = React.useCallback((): { page: number; offset: number } | null => {
    const pane = focusReading ? readerSectionRef.current : pageRootRef.current
    if (pane === null) return null
    const paneTop = pane.getBoundingClientRect().top + 8
    let fallbackPage = currentPageRef.current
    let fallbackOffset = 0
    for (const [page, wrapper] of pageWrapperRefs.current) {
      const rect = wrapper.getBoundingClientRect()
      if (rect.height <= 0) continue
      if (rect.top <= paneTop && rect.bottom > paneTop) {
        return {
          page,
          offset: Math.max(0, Math.min(1, (paneTop - rect.top) / rect.height)),
        }
      }
      if (page === currentPageRef.current) {
        fallbackPage = page
        fallbackOffset = Math.max(0, Math.min(1, (paneTop - rect.top) / rect.height))
      }
    }
    return { page: fallbackPage, offset: fallbackOffset }
  }, [focusReading])

  const restoreReadingAnchor = React.useCallback(
    (anchor: { page: number; offset: number }): void => {
      const pane = focusReading ? readerSectionRef.current : pageRootRef.current
      const wrapper = pageWrapperRefs.current.get(anchor.page)
      if (pane === null || wrapper === undefined) return
      const paneTop = pane.getBoundingClientRect().top + 8
      const rect = wrapper.getBoundingClientRect()
      pane.scrollTop = restoreAnchorScrollTop({
        scrollTop: pane.scrollTop,
        pageTop: rect.top,
        paneTop,
        offset: anchor.offset,
        pageHeight: rect.height,
      })
    },
    [focusReading],
  )

  const [focusRect, setFocusRect] = React.useState<
    { left: number; top: number; width: number; height: number } | undefined
  >(undefined)
  /** R02: measured height of the sticky reader bar; the notes overlay docks right below it. */
  const readerTopbarRef = React.useRef<HTMLDivElement | null>(null)
  const [readerTopbarHeight, setReaderTopbarHeight] = React.useState(0)
  // PDF page links + page-list thumbnails (M8 reading aids).
  const [thumbsOpen, setThumbsOpen] = React.useState(false)
  // R03/R02: sticky bar height below which overlay docks start. Fixed docks
  // used to assume a 72 px bar and covered its buttons once the bar wrapped.
  const readerTopbarDockTop =
    (focusRect?.top ?? 0) +
    (focusReading && opened !== undefined ? 10 : 40) +
    Math.max(readerTopbarHeight, 42) +
    4
  // R03: plan from the real reading width. The measured pane already excludes
  // any in-flow reservation, so add the current reservation back; this is
  // stable while panels open/close (unlike feeding the reserved pane back in).
  const reservedRightRef = React.useRef(0)
  const readerBaseWidth =
    readerPaneWidth > 0
      ? readerPaneWidth + reservedRightRef.current
      : Math.max(0, (focusRect?.width ?? 0) - READER_PANE_HORIZONTAL_CHROME)
  const readerLayout = React.useMemo(
    () =>
      planReaderLayout({
        availableWidth: readerBaseWidth,
        inlineMode,
        chatOpen,
        thumbsOpen,
      }),
    [chatOpen, inlineMode, readerBaseWidth, thumbsOpen],
  )
  reservedRightRef.current = readerLayout.reservedRight
  // R03: both drawers may stay open only when both can reserve real width.
  const sidePanelsFitTogether = React.useMemo(
    () => readerSidePanelsFitTogether(readerBaseWidth, inlineMode),
    [inlineMode, readerBaseWidth],
  )
  // R03: an overlay drawer covers the right side of the pane; decide columns
  // from the reading width that remains visible, so a two-column spread is
  // never opened underneath a drawer.
  const overlayReaderCover =
    (chatOpen && !readerLayout.chatInFlow ? readerLayout.chatDockWidth : 0) +
    (thumbsOpen && !readerLayout.thumbsInFlow ? READER_THUMB_RAIL_WIDTH : 0)
  const inlineReadingPlan = React.useMemo(
    () => planInlineReadingView(inlineMode, Math.max(0, readerPaneWidth - overlayReaderCover)),
    [inlineMode, overlayReaderCover, readerPaneWidth],
  )
  const narrowInline = inlineReadingPlan.single
  const [thumbs, setThumbs] = React.useState<Record<number, string>>({})
  const [thumbsLoading, setThumbsLoading] = React.useState(false)
  const [thumbsFailedCount, setThumbsFailedCount] = React.useState(0)
  /** R05: single-flight scheduler for the open thumbnail drawer (one generation each). */
  const thumbnailSchedulerRef = React.useRef<ThumbnailScheduler<string> | undefined>(undefined)
  /** Wakes the current scheduler loop (focus change, retry button, placeholder retry). */
  const kickThumbnailsRef = React.useRef<() => void>(() => undefined)
  const thumbsRef = React.useRef<Record<number, string>>({})
  const captureLayoutTransition = React.useCallback((): void => {
    layoutUserCancelledRef.current = false
    chatAnchorRef.current = captureReadingAnchor()
    readingAnchorRef.current = chatAnchorRef.current
    layoutRestoreActiveRef.current = chatAnchorRef.current !== null
    if (chatAnchorRef.current !== null) setLayoutRestoreTicket((ticket) => ticket + 1)
  }, [captureReadingAnchor])

  /**
   * R01: a measured width change (window resize, outer sidebar, viewport) resizes
   * the pane after the browser has already reflowed it, so the pre-change anchor
   * comes from the cached reading position. No anchor transaction may be started
   * while another one is still restoring.
   */
  const beginObservedLayoutRestore = React.useCallback((): void => {
    // Never take over while another transaction is restoring, before the PDF chunk
    // is ready, or while the initial resume scroll is still pending.
    if (layoutRestoreActiveRef.current || !chunkReady || resumePageRef.current !== null) return
    const anchor = readingAnchorRef.current ?? captureReadingAnchor()
    if (anchor === null) return
    layoutUserCancelledRef.current = false
    chatAnchorRef.current = anchor
    readingAnchorRef.current = anchor
    layoutRestoreActiveRef.current = true
    setLayoutRestoreTicket((ticket) => ticket + 1)
  }, [captureReadingAnchor, chunkReady])

  /** Close/open the dock while keeping the same paragraph at the pane top. */
  const updateChatDock = React.useCallback(
    (next: boolean) => {
      if (next === chatOpen) return
      captureLayoutTransition()
      // R03: opening AI closes the thumbnail rail when both cannot fit in-flow.
      if (next && thumbsOpen && !sidePanelsFitTogether) setThumbsOpen(false)
      setChatOpen(next)
    },
    [captureLayoutTransition, chatOpen, sidePanelsFitTogether, thumbsOpen],
  )

  const toggleInlineMode = React.useCallback(() => {
    captureLayoutTransition()
    if (inlineMode) {
      cancelMirrorTranslationDiagnostics()
      setInlineMode(false)
    } else {
      if (diagnostics.isEnabled) {
        mirrorDiagRef.current.pendingClick = {
          at: Date.now(),
          page: currentPageRef.current,
          epoch: openEpochRef.current,
        }
      }
      setInlineMode(true)
    }
    closeSelectionPopover()
    setSelectionMenu(undefined)
  }, [
    captureLayoutTransition,
    cancelMirrorTranslationDiagnostics,
    closeSelectionPopover,
    diagnostics,
    inlineMode,
  ])

  const chooseInlineReadingSide = React.useCallback(
    (side: 'source' | 'zh') => {
      captureLayoutTransition()
      setInlineReadingSide(side)
      closeSelectionPopover()
      setSelectionMenu(undefined)
    },
    [captureLayoutTransition, closeSelectionPopover],
  )

  const updateFocusReading = React.useCallback(
    (next: boolean) => {
      if (next === focusReading) return
      captureLayoutTransition()
      setFocusReading(next)
    },
    [captureLayoutTransition, focusReading],
  )

  const toggleThumbsOpen = React.useCallback(() => {
    const opening = !thumbsOpen
    captureLayoutTransition()
    // R03: opening thumbnails closes AI when both cannot fit in-flow.
    if (opening && chatOpen && !sidePanelsFitTogether) setChatOpen(false)
    setThumbsOpen(opening)
  }, [captureLayoutTransition, chatOpen, sidePanelsFitTogether, thumbsOpen])

  React.useEffect(() => {
    if (!chatOpen || !thumbsOpen || sidePanelsFitTogether) return
    // R03: an outer resize/zoom can make two in-flow panels impossible while
    // both are open. Keep AI and close the rail as the same anchored transition.
    captureLayoutTransition()
    setThumbsOpen(false)
  }, [captureLayoutTransition, chatOpen, sidePanelsFitTogether, thumbsOpen])

  React.useLayoutEffect(() => {
    const anchor = chatAnchorRef.current
    if (anchor === null) return
    let cancelled = false
    let first = 0
    const timers: number[] = []
    const release = (): void => {
      cancelled = true
      if (first !== 0) window.cancelAnimationFrame(first)
      for (const timer of timers) window.clearTimeout(timer)
      if (chatAnchorRef.current === anchor) {
        chatAnchorRef.current = null
        layoutRestoreActiveRef.current = false
      }
    }
    const restore = (): void => {
      if (!cancelled) restoreReadingAnchor(anchor)
    }
    first = window.requestAnimationFrame(() => {
      restore()
      window.requestAnimationFrame(restore)
    })
    timers.push(
      window.setTimeout(restore, 120),
      window.setTimeout(restore, 320),
      window.setTimeout(() => {
        if (cancelled) return
        restore()
        release()
        // Refresh the visible-page window once the transition is over; this is also
        // what records the final anchor and any page/progress save.
        updateVisiblePagesRef.current?.()
      }, 700),
    )
    // Any deliberate reader input takes ownership immediately; a late timer
    // must never pull the viewport away from the user.
    const userTakesOver = (): void => {
      readingAnchorRef.current = captureReadingAnchor() ?? readingAnchorRef.current
      layoutUserCancelledRef.current = true
      release()
    }
    window.addEventListener('wheel', userTakesOver, { passive: true, once: true })
    window.addEventListener('touchstart', userTakesOver, { passive: true, once: true })
    window.addEventListener('pointerdown', userTakesOver, { once: true })
    window.addEventListener('keydown', userTakesOver, { once: true })
    return () => {
      window.removeEventListener('wheel', userTakesOver)
      window.removeEventListener('touchstart', userTakesOver)
      window.removeEventListener('pointerdown', userTakesOver)
      window.removeEventListener('keydown', userTakesOver)
      cancelled = true
      if (first !== 0) window.cancelAnimationFrame(first)
      for (const timer of timers) window.clearTimeout(timer)
    }
  }, [
    chatOpen,
    focusReading,
    inlineMode,
    inlineReadingPlan.single,
    inlineReadingSide,
    layoutRestoreTicket,
    readerLayout.reservedRight,
    readerPaneWidth,
    readerScale,
    captureReadingAnchor,
    restoreReadingAnchor,
    thumbsOpen,
  ])

  // R01: inline translation arrives asynchronously and can make the translated
  // right-hand page taller than the source slot (row grows) after the restore
  // timers have expired. Growing rows ABOVE the anchor push the reading text
  // down: compensate with the stored anchor. Growth of the anchor row itself
  // leaves the content at the pane top where it is; only its fraction changes,
  // so refresh the stored anchor instead of scrolling.
  const inlineHeightsSeenRef = React.useRef(inlineHeights)
  React.useLayoutEffect(() => {
    const previous = inlineHeightsSeenRef.current
    if (previous === inlineHeights) return
    inlineHeightsSeenRef.current = inlineHeights
    if (opened === undefined) return
    const changed = new Set<number>()
    for (const key of Object.keys(previous)) changed.add(Number(key))
    for (const key of Object.keys(inlineHeights)) changed.add(Number(key))
    const deltas = new Map<number, number>()
    for (const page of changed) {
      const entry = pageSizes.find((item) => item.page === page)
      const size = entry ?? { width: opened.page.width, height: opened.page.height }
      const slot = Math.max(100, Math.round(size.height * readerScaleRef.current))
      const before = Math.max(slot, previous[page] ?? 0)
      const after = Math.max(slot, inlineHeights[page] ?? 0)
      if (after !== before) deltas.set(page, after - before)
    }
    if (deltas.size === 0) return
    const current = chatAnchorRef.current ?? readingAnchorRef.current
    if (current === null) return
    let anchor = current
    let above = 0
    for (const [page, delta] of deltas) {
      if (page < anchor.page) above += delta
    }
    const anchorDelta = deltas.get(anchor.page) ?? 0
    if (anchorDelta !== 0) {
      const height = pageWrapperRefs.current.get(anchor.page)?.getBoundingClientRect().height ?? 0
      if (height > 0) {
        anchor = {
          page: anchor.page,
          offset: (anchor.offset * Math.max(0, height - anchorDelta)) / height,
        }
      }
    }
    if (layoutRestoreActiveRef.current) {
      if (anchorDelta !== 0) {
        chatAnchorRef.current = anchor
        readingAnchorRef.current = anchor
        setLayoutRestoreTicket((ticket) => ticket + 1)
      }
      return
    }
    if (above !== 0) {
      layoutUserCancelledRef.current = false
      chatAnchorRef.current = anchor
      readingAnchorRef.current = anchor
      layoutRestoreActiveRef.current = true
      restoreReadingAnchor(anchor)
      setLayoutRestoreTicket((ticket) => ticket + 1)
    } else if (anchorDelta !== 0) {
      readingAnchorRef.current = captureReadingAnchor() ?? readingAnchorRef.current
    }
  }, [inlineHeights, opened, pageSizes, captureReadingAnchor, restoreReadingAnchor])

  const [pdfPath, setPdfPath] = React.useState('')
  const rpc = React.useCallback(
    async <T,>(
      endpoint: string,
      payload: Record<string, unknown> = {},
      options: { signal?: AbortSignal } = {},
    ): Promise<T | undefined> => {
      const connection = props.connection
      if (connection === undefined || typeof connection.rpc?.call !== 'function') return undefined
      if (options.signal?.aborted === true) {
        throw options.signal.reason instanceof Error
          ? options.signal.reason
          : new DOMException('Aborted', 'AbortError')
      }
      const response = (await connection.rpc.call(
        RPC_CHANNEL,
        endpoint,
        payload,
        options.signal,
      )) as ClientRpcResult<T>
      if (!response.ok) throw new ClientRpcError(response.error.message, response.error.code)
      return response.value
    },
    [props.connection],
  )

  const cancelHostChatJob = React.useCallback(
    (jobId: string | undefined): void => {
      if (jobId === undefined) return
      void rpc('chat.cancel', { jobId }).catch(() => undefined)
    },
    [rpc],
  )

  /**
   * A04: detach every paper-scoped view from the previous open before another
   * paper can become visible. Per-paper draft stores are intentionally kept;
   * only the active UI/refs and in-flight chat are reset. Newer async results
   * are rejected by openEpochRef in their own callbacks.
   */
  const resetPaperSessionUi = React.useCallback((): void => {
    cancelPageAttempt()
    cancelMirrorTranslationDiagnostics()
    pinnedDocumentRef.current = undefined
    if (lastPageTimerRef.current !== undefined) clearTimeout(lastPageTimerRef.current)
    lastPageTimerRef.current = undefined
    progressSaveRef.current.pending = false
    chatGenerationRef.current += 1
    chatAbortRef.current?.abort()
    chatAbortRef.current = undefined
    const jobId = chatJobIdRef.current
    chatJobIdRef.current = undefined
    chatSubmittingRef.current = false
    chatConversationRef.current = false
    contextPrepRef.current = undefined
    setChatPending(false)
    setChatMessages([])
    chatDraftRef.current = ''
    setChatDraftResetToken((token) => token + 1)
    setChatMode('explain')
    setQuoteChip(undefined)
    setChatStatus('')
    setContextSummary(undefined)
    if (jobId !== undefined) cancelHostChatJob(jobId)

    closeSelectionPopover()
    setSelectionMenu(undefined)
    setNotePreview(undefined)
    resetSearchNavigation(searchNavigationRef.current)
    citationReturnAnchorRef.current = null
    setCitationMark(undefined)
    setSearchQuery('')
    setSearchMatches([])
    setSearchIndex(0)
    setSearchStatus('')

    setSummary(undefined)
    setSummaryEditing(false)
    setSummaryDraft('')
    setSummaryDraftId(undefined)
    setSummaryDraftPaperId(undefined)
    setSummaryPending(false)
    setSummaryStatus('')
    summaryEditRef.current = undefined
    summaryBaselineRef.current = undefined
    summaryDraftIntentRef.current = undefined

    setNoteMeta(undefined)
    setTagsInput('')
    setMetaStatusDraft(undefined)
    metaStatusDraftRef.current = undefined
    setNoteLastPage(undefined)
    setMetaStatus('')

    highlightsRef.current = []
    setHighlights([])
    setHighlightStatus('')
  }, [
    cancelHostChatJob,
    cancelMirrorTranslationDiagnostics,
    cancelPageAttempt,
    closeSelectionPopover,
  ])

  /**
   * D04: fail closed when the pinned PDF no longer matches. Return to the
   * library with a recovery notice; never keep showing a partial/mixed canvas
   * or leave document-derived writes armed. Draft stores remain untouched.
   */
  const leaveAfterDocumentChange = React.useCallback(
    (error?: unknown): void => {
      const message =
        error instanceof ClientRpcError &&
        error.code === 'ERR_DOCUMENT_CHANGED' &&
        error.message.length > 0
          ? error.message
          : DOCUMENT_CHANGED_MESSAGE
      openEpochRef.current += 1
      activePaperRef.current = undefined
      if (lastPageTimerRef.current !== undefined) clearTimeout(lastPageTimerRef.current)
      lastPageTimerRef.current = undefined
      resumePageRef.current = null
      openTargetRef.current = undefined
      renderEpochRef.current += 1
      renderSchedulerRef.current?.cancelAll()
      resetPaperSessionUi()
      if (renderIdleTimerRef.current !== undefined) {
        clearTimeout(renderIdleTimerRef.current)
        renderIdleTimerRef.current = undefined
      }
      idlePagesRef.current = []
      neededPagesRef.current.clear()
      pageRequestTasksRef.current.clear()
      pageDataRefs.current.clear()
      currentPageDataRef.current = undefined
      renderedPagesRef.current.clear()
      pageRenderScaleRef.current.clear()
      zoomPreviewRef.current = false
      zoomAnchorRef.current = undefined
      pendingZoomRef.current = undefined
      if (zoomCommitTimerRef.current !== undefined) {
        clearTimeout(zoomCommitTimerRef.current)
        zoomCommitTimerRef.current = undefined
      }
      if (zoomRafRef.current !== 0) {
        cancelAnimationFrame(zoomRafRef.current)
        zoomRafRef.current = 0
      }
      lastReaderPointerRef.current = undefined
      setPanMode(false)
      spacePanRef.current = false
      setSpacePan(false)
      setPanning(false)
      panDragRef.current = null
      setPageLinksByPage({})
      setChunkReady(false)
      setPageSizes([])
      setInlineMode(false)
      setInlineHeights({})
      setInlineStatuses({})
      setInlineForceTokens({})
      setInlineRetryTokens({})
      setTranslationGraphicsByPage({})
      clearBilingualMemoCache(mirrorMemoCacheRef.current)
      setPagePaintVersions({})
      setThumbsOpen(false)
      setThumbs({})
      thumbsRef.current = {}
      setFocusReading(false)
      setReaderStatus(message)
      setLibraryStatus(message)
      pdfBytesRef.current = undefined
      setOpened(undefined)
      void chunkRef.current?.releaseDocument?.()
    },
    [resetPaperSessionUi],
  )

  /**
   * D03: progress writes are single-flight. The debounce timer only enqueues a
   * flush; page and baseline are read when the request is actually sent, never
   * captured at scroll time. A page changed during an in-flight save waits for
   * that save's fresh detail baseline before the latest page is sent.
   */
  const runProgressQueue = React.useCallback(async (): Promise<void> => {
    const queue = progressSaveRef.current
    if (queue.inFlight) {
      queue.pending = true
      return
    }
    while (true) {
      const paperId = activePaperRef.current
      if (paperId === undefined) return
      const epoch = openEpochRef.current
      const expectedDocumentKey = expectedDocumentKeyFor(paperId, epoch)
      if (!isPinnedSessionActive(paperId, epoch, expectedDocumentKey)) return
      const page = currentPageRef.current
      const meta = noteMetaRef.current
      if (meta === undefined || meta.id !== paperId) {
        setMetaStatus('阅读进度未保存：尚未读取当前状态基线，请刷新后再试。')
        return
      }
      if (page === (noteLastPageRef.current ?? null)) {
        queue.pending = false
        return
      }
      const baselineStatus = meta.status
      const baselineLastPage = noteLastPageRef.current ?? null
      queue.inFlight = true
      queue.pending = false
      try {
        const result = await rpc<LastPageUpdateResult | number>('paper.lastPage.set', {
          id: paperId,
          page,
          ...(expectedDocumentKey === undefined ? {} : { expectedDocumentKey }),
          expectedStatus: baselineStatus,
          expectedLastPage: baselineLastPage,
        })
        if (!isPinnedSessionActive(paperId, epoch, expectedDocumentKey)) return
        if (typeof result === 'number') {
          noteLastPageRef.current = result
          setNoteLastPage(result)
          const current = noteMetaRef.current
          if (
            result > 1 &&
            current !== undefined &&
            current.id === paperId &&
            current.status === '待读' &&
            metaStatusDraftRef.current === undefined
          ) {
            const next = { ...current, status: '在读' as ReadingStatus }
            noteMetaRef.current = next
            setNoteMeta((state) => (state?.id === paperId ? next : state))
          }
        } else if (result?.detail !== undefined) {
          const detail = result.detail
          const current = noteMetaRef.current
          if (current !== undefined && current.id === paperId) {
            const next = { ...current, tags: [...detail.tags], status: detail.status }
            noteMetaRef.current = next
            setNoteMeta((state) =>
              state === undefined || state.id !== paperId
                ? state
                : { ...state, tags: [...detail.tags], status: detail.status },
            )
          }
          noteLastPageRef.current = detail.lastPage
          setNoteLastPage(detail.lastPage)
        } else {
          noteLastPageRef.current = page
          setNoteLastPage(page)
        }
        if (queue.pending) continue
        return
      } catch (error) {
        if (!isPinnedSessionActive(paperId, epoch, expectedDocumentKey)) return
        if (isDocumentChangedError(error)) {
          leaveAfterDocumentChange(error)
          return
        }
        if (isWriteConflictError(error)) {
          if (lastPageTimerRef.current !== undefined) {
            clearTimeout(lastPageTimerRef.current)
            lastPageTimerRef.current = undefined
          }
          queue.pending = false
          try {
            const [freshMeta, freshLast] = await Promise.all([
              rpc<NoteMeta>('note.meta.get', { id: paperId }),
              rpc<number | null>('paper.lastPage.get', { id: paperId }).catch(() => null),
            ])
            if (!isPinnedSessionActive(paperId, epoch, expectedDocumentKey)) return
            if (freshMeta !== undefined && freshMeta.id === paperId) {
              noteMetaRef.current = freshMeta
              noteLastPageRef.current = typeof freshLast === 'number' ? freshLast : undefined
              setNoteMeta((state) =>
                state === undefined || state.id !== paperId ? state : freshMeta,
              )
              setNoteLastPage(typeof freshLast === 'number' ? freshLast : undefined)
              setTagsInput((current) => {
                const typed = current
                  .split(/[,，]/)
                  .map((tag) => tag.trim())
                  .filter((tag) => tag.length > 0)
                return [...new Set([...freshMeta.tags, ...typed])].join(', ')
              })
            }
          } catch (refreshError) {
            if (
              isDocumentChangedError(refreshError) &&
              isPinnedSessionActive(paperId, epoch, expectedDocumentKey)
            ) {
              leaveAfterDocumentChange(refreshError)
              return
            }
          }
          setMetaStatus(
            '阅读进度未保存：其他程序已修改状态或页码，已保留外部修改并刷新基线；请确认当前页后再继续。',
          )
          return
        }
        setMetaStatus(`阅读进度未保存：${error instanceof Error ? error.message : String(error)}`)
        return
      } finally {
        queue.inFlight = false
      }
    }
  }, [expectedDocumentKeyFor, isPinnedSessionActive, leaveAfterDocumentChange, rpc])

  const scheduleProgressSave = React.useCallback(
    (delayMs = 600): void => {
      if (lastPageTimerRef.current !== undefined) clearTimeout(lastPageTimerRef.current)
      lastPageTimerRef.current = setTimeout(() => {
        lastPageTimerRef.current = undefined
        void runProgressQueue()
      }, delayMs)
    },
    [runProgressQueue],
  )

  const rpcRef = React.useRef(rpc)
  rpcRef.current = rpc
  React.useEffect(
    () => () => {
      // A true unmount is a real close: invalidate the session and best-effort
      // cancel the Host job. Closing only the dock hides it without this.
      openEpochRef.current += 1
      chatGenerationRef.current += 1
      chatAbortRef.current?.abort()
      chatAbortRef.current = undefined
      cancelSelectionTranslation()
      pinnedDocumentRef.current = undefined
      chatSubmittingRef.current = false
      const jobId = chatJobIdRef.current
      chatJobIdRef.current = undefined
      contextPrepRef.current = undefined
      if (jobId !== undefined) {
        void rpcRef.current('chat.cancel', { jobId }).catch(() => undefined)
      }
    },
    [cancelSelectionTranslation],
  )

  /** Upload one PDF in 4MB chunks (renderer cannot read local paths on Electron 44). */
  const uploadPdfFile = React.useCallback(
    async (file: File): Promise<LibraryImportResult> => {
      setImportProgress(`正在上传 ${file.name}…`)
      const started = await rpc<{ uploadId: string; chunkSize: number }>('import.uploadStart', {
        name: file.name,
        size: file.size,
      })
      if (started === undefined) throw new Error('上传通道不可用')
      let finished = false
      try {
        for (let offset = 0; offset < file.size; offset += started.chunkSize) {
          const chunk = await file
            .slice(offset, Math.min(file.size, offset + started.chunkSize))
            .arrayBuffer()
          const bytes = new Uint8Array(chunk)
          let binary = ''
          const windowSize = 0x8000
          for (let index = 0; index < bytes.length; index += windowSize) {
            binary += String.fromCharCode(...bytes.subarray(index, index + windowSize))
          }
          await rpc('import.uploadChunk', {
            uploadId: started.uploadId,
            offset,
            base64: btoa(binary),
          })
          setImportProgress(
            `上传 ${file.name}：${Math.round(((offset + bytes.length) / Math.max(1, file.size)) * 100)}%`,
          )
        }
        if (file.size === 0) throw new Error('PDF 文件为空')
        const result = await rpc<LibraryImportResult>('import.uploadFinish', {
          uploadId: started.uploadId,
        })
        if (result === undefined) throw new Error('导入通道不可用')
        finished = true
        setImportProgress(
          result.status === 'duplicate'
            ? `已在库中：${result.record.title}`
            : `已导入：${result.record.title}（${result.pageCount ?? '?'} 页）`,
        )
        return result
      } catch (error) {
        if (!finished) {
          // File read/upload/finish failures abandon this upload attempt.
          // Abort is best effort and must never hide the original error.
          try {
            await rpc('import.uploadAbort', { uploadId: started.uploadId })
          } catch {
            // Host also sweeps stale temp files if cleanup cannot be reached.
          }
        }
        throw error
      }
    },
    [rpc],
  )

  const importFiles = React.useCallback(
    async (files: FileList | File[]): Promise<ImportBatchOutcome> => {
      const selected = Array.from(files)
      if (selected.length === 0) {
        setImportProgress('没有选择文件')
        return { total: 0, files: [] }
      }
      const outcomes: ImportFileOutcome[] = []
      for (const file of selected) {
        if (!file.name.toLowerCase().endsWith('.pdf')) {
          outcomes.push({
            name: file.name,
            state: 'notProcessed',
            message: '仅支持 PDF 文件，未上传',
          })
          continue
        }
        try {
          const result = await uploadPdfFile(file)
          outcomes.push({
            name: file.name,
            state: result.status === 'duplicate' ? 'duplicate' : 'imported',
          })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          outcomes.push({ name: file.name, state: 'failed', message })
        }
      }
      const batch: ImportBatchOutcome = { total: selected.length, files: outcomes }
      const summary = summarizeImportBatch(batch)
      setImportProgress(summary.message)
      return batch
    },
    [uploadPdfFile],
  )

  const importPaper = React.useCallback(
    async (targetPath: string) => {
      setImportProgress(`正在导入：${targetPath}`)
      try {
        const result = await rpc<LibraryImportResult>('library.import', { pdfPath: targetPath })
        if (result === undefined) {
          setImportProgress(`${t('library.importFailed')}：连接不可用`)
          return
        }
        const labels = result.record.labels.join(' / ') || '未分类'
        setImportProgress(
          result.status === 'duplicate'
            ? `已在库中：${result.record.title}（${labels}）`
            : `已入库：${result.record.title} · ${labels} · ${result.pageCount ?? '?'} 页 · 解析 ${result.quality ?? '?'}`,
        )
      } catch (error) {
        setImportProgress(
          `${t('library.importFailed')}：${error instanceof Error ? error.message : String(error)}`,
        )
        throw error
      }
    },
    [rpc, t],
  )

  /** Scale at which one page column exactly fits the available reader width. */
  const computeFitScale = React.useCallback(() => {
    const width = readerPaneRef.current?.clientWidth ?? 0
    const fallback = opened?.page.width ?? 600
    const maxPageWidth = pageSizes.reduce((max, size) => Math.max(max, size.width), fallback)
    if (width < 120) return 1.15
    const pageWidthPx = fitPageWidth({
      availableWidth: width,
      maxPageWidth,
      // Wide bilingual mode fits the original and its translated page
      // together; narrow bilingual mode and ordinary reading use one page.
      pagesPerRow: inlineReadingPlan.pagesPerRow,
      zoom: 1,
    })
    return clampRenderScale(pageWidthPx / maxPageWidth)
  }, [inlineReadingPlan.pagesPerRow, opened, pageSizes])

  /** Fit-to-width baseline multiplied by the reader's continuous relative zoom. */
  const computeScale = React.useCallback(
    (zoom = zoomRef.current) => clampRenderScale(computeFitScale() * zoom),
    [computeFitScale],
  )

  /**
   * Repaint character-precise highlights for a rendered page. Quotes are
   * anchored inside the pdf.js text layer, so partial-line selections stay
   * partial instead of colouring the whole line.
   */
  const paintPageHighlights = React.useCallback(
    (overlay: HTMLElement, page: ParsedPage, extraQuotes: readonly string[] = []) => {
      const chunk = chunkRef.current
      if (chunk?.paintHighlights === undefined) {
        return { painted: 0, ambiguous: 0, missing: 0 }
      }
      const targets = highlightsRef.current
        .filter((highlight) => highlight.page === page.page)
        .map((highlight) => ({
          quote: highlight.quote,
          ...(highlight.start === undefined || highlight.end === undefined
            ? {}
            : { start: highlight.start, end: highlight.end }),
        }))
      const all = [...targets, ...extraQuotes.map((quote) => ({ quote }))]
      if (chunk.paintHighlightsReport !== undefined) {
        return chunk.paintHighlightsReport(overlay, all)
      }
      return { painted: chunk.paintHighlights(overlay, all), ambiguous: 0, missing: 0 }
    },
    [],
  )

  /**
   * Repaint only the annotation layer of the current page (T1): saving or
   * deleting a highlight must not reload the document, re-render the canvas or
   * move the reader. The active search hit is replayed afterwards.
   */
  const repaintHighlightsOnly = React.useCallback(
    (pageNumber: number = currentPageRef.current) => {
      const overlay = pageOverlayRefs.current.get(pageNumber)
      const page = pageDataRefs.current.get(pageNumber)
      if (overlay === undefined || page === undefined) {
        return { painted: 0, ambiguous: 0, missing: 0 }
      }
      const report = paintPageHighlights(overlay, page)
      const chunk = chunkRef.current
      const mark = highlightForPage(searchPaintRef.current, page.page)
      if (mark.kind !== 'none' && chunk?.paintSearchMatch !== undefined) {
        chunk.paintSearchMatch(overlay, mark.query, mark.ordinal)
      }
      return report
    },
    [paintPageHighlights],
  )

  const refreshHighlights = React.useCallback(
    async (paperId: string, epoch: number = openEpochRef.current): Promise<HighlightEntry[]> => {
      if (!isOpenActive(paperId, epoch)) return []
      const expectedDocumentKey = expectedDocumentKeyFor(paperId, epoch)
      try {
        const list =
          (await rpc<HighlightEntry[]>('highlight.list', {
            id: paperId,
            ...(expectedDocumentKey === undefined ? {} : { expectedDocumentKey }),
          })) ?? []
        if (!isOpenActive(paperId, epoch)) return []
        highlightsRef.current = list
        setHighlights(list)
        return list
      } catch (error) {
        if (isDocumentChangedError(error)) {
          if (isOpenActive(paperId, epoch)) leaveAfterDocumentChange(error)
          return []
        }
        if (isOpenActive(paperId, epoch)) {
          setHighlightStatus(
            `读取高亮失败：${error instanceof Error ? error.message : String(error)}`,
          )
        }
        return []
      }
    },
    [expectedDocumentKeyFor, isOpenActive, leaveAfterDocumentChange, rpc],
  )

  /** Load the stored summary (note `## 摘要`) into state. */
  const refreshSummary = React.useCallback(
    async (paperId: string, epoch: number = openEpochRef.current): Promise<void> => {
      const expectedDocumentKey = expectedDocumentKeyFor(paperId, epoch)
      if (!isPinnedSessionActive(paperId, epoch, expectedDocumentKey)) return
      try {
        const stored = await rpc<StoredSummary>('summary.get', {
          id: paperId,
          ...(expectedDocumentKey === undefined ? {} : { expectedDocumentKey }),
        })
        if (stored === undefined || !isPinnedSessionActive(paperId, epoch, expectedDocumentKey)) {
          return
        }
        const intent = stored.writeIntent
        if (intent !== undefined) {
          if (intent.paperId !== paperId) return
          if (expectedDocumentKey !== undefined && intent.documentKey !== expectedDocumentKey) {
            leaveAfterDocumentChange(documentChangedClientError())
            return
          }
          const previous = summaryBaselineRef.current
          if (previous !== undefined && previous.vaultRoot !== intent.vaultRoot) {
            leaveAfterDocumentChange(documentChangedClientError())
            return
          }
          summaryBaselineRef.current = intent
        }
        setSummary(stored)
      } catch (error) {
        if (isDocumentChangedError(error)) {
          if (isPinnedSessionActive(paperId, epoch, expectedDocumentKey)) {
            leaveAfterDocumentChange(error)
          }
          return
        }
        if (!isPinnedSessionActive(paperId, epoch, expectedDocumentKey)) return
        setSummaryStatus(`读取摘要失败：${error instanceof Error ? error.message : String(error)}`)
      }
    },
    [expectedDocumentKeyFor, isPinnedSessionActive, leaveAfterDocumentChange, rpc],
  )

  const generateSummaryForPaper = React.useCallback(async () => {
    if (opened === undefined) return
    const paperId = opened.record.id
    const epoch = openEpochRef.current
    const expectedDocumentKey = expectedDocumentKeyFor(paperId, epoch)
    if (!isPinnedSessionActive(paperId, epoch, expectedDocumentKey)) return
    const highlightHint =
      highlights.length === 0 ? '（未划高亮，基于全文生成；先划几句关键句会更贴合你的关注点）' : ''
    setSummaryPending(true)
    setSummaryStatus(`正在生成摘要${highlightHint}…`)
    try {
      const draft = await rpc<{
        draftId: string
        markdown: string
        notice?: string
        writeIntent?: SummaryWriteIntent
      }>('summary.draft', {
        id: paperId,
        ...(expectedDocumentKey === undefined ? {} : { expectedDocumentKey }),
      })
      if (!isPinnedSessionActive(paperId, epoch, expectedDocumentKey)) return
      if (draft !== undefined) {
        const intent = draft.writeIntent
        if (intent !== undefined) {
          if (intent.paperId !== paperId) return
          if (expectedDocumentKey !== undefined && intent.documentKey !== expectedDocumentKey) {
            leaveAfterDocumentChange(documentChangedClientError())
            return
          }
          const knownVaultRoot = summaryBaselineRef.current?.vaultRoot
          if (knownVaultRoot !== undefined && knownVaultRoot !== intent.vaultRoot) {
            leaveAfterDocumentChange(documentChangedClientError())
            return
          }
        }
        summaryDraftIntentRef.current = intent
        setSummaryDraftId(draft.draftId)
        setSummary({
          markdown: draft.markdown,
          state: 'ai',
          hasContent: true,
          ...(draft.notice === undefined ? {} : { notice: draft.notice }),
        })
        setSummaryEditing(false)
        setSummaryStatus('AI 草稿已生成，尚未写入笔记。请检查后选择“采用草稿”。')
        pushDebug('summary.draft ok')
      }
    } catch (error) {
      if (isDocumentChangedError(error)) {
        if (isPinnedSessionActive(paperId, epoch, expectedDocumentKey)) {
          leaveAfterDocumentChange(error)
        }
        return
      }
      if (!isPinnedSessionActive(paperId, epoch, expectedDocumentKey)) return
      const message = `生成摘要失败：${error instanceof Error ? error.message : String(error)}`
      setSummaryStatus(message)
      pushDebug(message)
    } finally {
      if (isPinnedSessionActive(paperId, epoch, expectedDocumentKey)) setSummaryPending(false)
    }
  }, [
    expectedDocumentKeyFor,
    highlights.length,
    isPinnedSessionActive,
    leaveAfterDocumentChange,
    opened,
    pushDebug,
    rpc,
  ])

  const adoptSummaryDraft = React.useCallback(
    async (confirmed?: SummaryWriteIntent): Promise<void> => {
      if (opened === undefined || summaryDraftId === undefined) return
      const paperId = opened.record.id
      const draftId = summaryDraftId
      const epoch = openEpochRef.current
      const expectedDocumentKey = expectedDocumentKeyFor(paperId, epoch)
      if (!isPinnedSessionActive(paperId, epoch, expectedDocumentKey)) return
      const draftIntent = summaryDraftIntentRef.current
      let confirmedIntent = confirmed
      while (true) {
        if (!isPinnedSessionActive(paperId, epoch, expectedDocumentKey)) return
        const override = confirmedIntent !== undefined
        try {
          const sentIntent = override ? confirmedIntent : draftIntent
          const result = await rpc<SummaryWriteResult>('summary.commitDraft', {
            id: paperId,
            draftId,
            override,
            ...(expectedDocumentKey === undefined ? {} : { expectedDocumentKey }),
            ...(sentIntent === undefined
              ? {}
              : {
                  writeIntent: sentIntent,
                  baseSignature: sentIntent.baseSignature,
                }),
          })
          if (result === undefined || !isPinnedSessionActive(paperId, epoch, expectedDocumentKey)) {
            return
          }
          if (result.status === 'saved') {
            summaryBaselineRef.current = result.summary.writeIntent ?? summaryBaselineRef.current
            summaryDraftIntentRef.current = undefined
            setSummary(result.summary)
            setSummaryDraftId(undefined)
            setSummaryStatus('已采用 AI 草稿')
            return
          }
          const conflict = result.conflict
          const fresh = conflict.writeIntent
          const previousRoot = summaryBaselineRef.current?.vaultRoot
          if (
            fresh !== undefined &&
            (fresh.paperId !== paperId ||
              (expectedDocumentKey !== undefined && fresh.documentKey !== expectedDocumentKey) ||
              (previousRoot !== undefined && fresh.vaultRoot !== previousRoot))
          ) {
            setSummaryStatus('草稿未写入：写入基线已失效，请重新打开该篇后再操作。')
            return
          }
          const currentSummary =
            fresh === undefined ? conflict.current : { ...conflict.current, writeIntent: fresh }
          setSummary(currentSummary)
          if (fresh !== undefined) summaryBaselineRef.current = fresh
          if (conflict.sourceChanged) {
            setSummaryStatus('草稿未写入：原始 PDF 已变化，AI 草稿仍保留但不会覆盖当前原文。')
            return
          }
          const reasons = [
            conflict.summaryChanged ? '摘要已被修改' : '',
            conflict.sourceChanged ? '原始 PDF 已变化' : '',
          ]
            .filter(Boolean)
            .join('、')
          setSummaryStatus(`草稿未写入：${reasons}。草稿仍保留，可比较后明确覆盖。`)
          if (
            fresh === undefined ||
            (conflict.baseSignature !== undefined &&
              conflict.baseSignature !== fresh.baseSignature) ||
            !isPinnedSessionActive(paperId, epoch, expectedDocumentKey) ||
            !window.confirm(
              `检测到${reasons}，草稿没有写入。\n\n当前磁盘摘要：\n${conflict.current.markdown || '（空）'}\n\n本次草稿：\n${conflict.draftMarkdown}\n\n确认用草稿覆盖当前摘要吗？`,
            )
          ) {
            if (fresh === undefined) {
              setSummaryStatus('草稿未写入：服务器没有返回可确认的写入基线，已拒绝覆盖。')
            }
            return
          }
          confirmedIntent = { ...fresh }
        } catch (error) {
          if (isDocumentChangedError(error)) {
            if (isPinnedSessionActive(paperId, epoch, expectedDocumentKey)) {
              leaveAfterDocumentChange(error)
            }
            return
          }
          if (!isPinnedSessionActive(paperId, epoch, expectedDocumentKey)) return
          setSummaryStatus(
            `采用摘要失败：${error instanceof Error ? error.message : String(error)}`,
          )
          return
        }
      }
    },
    [
      expectedDocumentKeyFor,
      isPinnedSessionActive,
      leaveAfterDocumentChange,
      opened,
      rpc,
      summaryDraftId,
    ],
  )

  /** Load editable note metadata (tags / reading status). */
  const refreshNoteMeta = React.useCallback(
    async (paperId: string, epoch: number = openEpochRef.current): Promise<void> => {
      const expectedDocumentKey = expectedDocumentKeyFor(paperId, epoch)
      if (!isPinnedSessionActive(paperId, epoch, expectedDocumentKey)) return
      try {
        const [meta, lastPage] = await Promise.all([
          rpc<NoteMeta>('note.meta.get', { id: paperId }),
          rpc<number | null>('paper.lastPage.get', { id: paperId }).catch(() => null),
        ])
        if (meta === undefined || !isPinnedSessionActive(paperId, epoch, expectedDocumentKey)) {
          return
        }
        setNoteMeta(meta)
        setTagsInput(meta.tags.join(', '))
        setMetaStatusDraft(undefined)
        setNoteLastPage(typeof lastPage === 'number' ? lastPage : undefined)
      } catch (error) {
        if (!isPinnedSessionActive(paperId, epoch, expectedDocumentKey)) return
        setMetaStatus(`读取元数据失败：${error instanceof Error ? error.message : String(error)}`)
      }
    },
    [expectedDocumentKeyFor, isPinnedSessionActive, rpc],
  )

  const saveNoteMeta = React.useCallback(async () => {
    if (opened === undefined || noteMeta === undefined || noteMeta.id !== opened.record.id) return
    const paperId = opened.record.id
    const epoch = openEpochRef.current
    const expectedDocumentKey = expectedDocumentKeyFor(paperId, epoch)
    if (!isPinnedSessionActive(paperId, epoch, expectedDocumentKey)) return
    const tags = [
      ...new Set(
        tagsInput
          .split(/[,，]/)
          .map((tag) => tag.trim())
          .filter((tag) => tag.length > 0),
      ),
    ]
    if (tags.length > 5) {
      setMetaStatus('标签最多 5 个，未保存')
      return
    }
    const desiredStatus = metaStatusDraft ?? noteMeta.status
    const delta: PropertyDelta[] = []
    for (const tag of noteMeta.tags) {
      if (!tags.includes(tag)) delta.push({ op: 'remove-tag', value: tag })
    }
    for (const tag of tags) {
      if (!noteMeta.tags.includes(tag)) delta.push({ op: 'add-tag', value: tag })
    }
    if (desiredStatus !== noteMeta.status) {
      if (desiredStatus === '待读' && (noteLastPage ?? 0) > 1) {
        const reset = window.confirm(
          '退回待读会清除上次续读页码。\n\n选择“确定”将同时清除页码并退回待读；选择“取消”保持当前阅读状态。',
        )
        if (!reset) {
          setMetaStatusDraft(undefined)
          setMetaStatus('未修改：退回待读需要确认是否清除续读页码。')
          return
        }
        delta.push({
          op: 'set-status',
          status: '待读',
          resetLastPage: true,
          expectedStatus: noteMeta.status,
          expectedLastPage: noteLastPage ?? null,
        })
      } else {
        delta.push({
          op: 'set-status',
          status: desiredStatus,
          expectedStatus: noteMeta.status,
          expectedLastPage: noteLastPage ?? null,
        })
      }
    }
    if (delta.length === 0) {
      setMetaStatus('没有需要保存的改动')
      return
    }
    setMetaStatus('正在保存…')
    try {
      const result = await rpc<PropertyUpdateResult>('paper.properties.update', {
        id: paperId,
        delta,
        ...(expectedDocumentKey === undefined ? {} : { expectedDocumentKey }),
      })
      if (result === undefined || !isPinnedSessionActive(paperId, epoch, expectedDocumentKey)) {
        return
      }
      if (result.status === 'conflict') {
        setMetaStatus(
          '保存冲突：笔记的标签、状态或页码已被其他程序修改，本次没有写入；请重新打开或刷新后再改。',
        )
        return
      }
      const detail = result.detail
      if (detail !== undefined) {
        const current = noteMetaRef.current
        if (current !== undefined && current.id === paperId) {
          const next = {
            ...current,
            tags: [...detail.tags],
            status: detail.status,
          }
          noteMetaRef.current = next
          setNoteMeta((state) => (state === undefined || state.id !== paperId ? state : next))
        }
        setTagsInput(detail.tags.join(', '))
        noteLastPageRef.current = detail.lastPage
        setNoteLastPage(detail.lastPage)
        if (lastPageTimerRef.current !== undefined) {
          clearTimeout(lastPageTimerRef.current)
          lastPageTimerRef.current = undefined
        }
        const savedLastPage = detail.lastPage ?? null
        if (
          (savedLastPage !== null && currentPageRef.current !== savedLastPage) ||
          (savedLastPage === null && currentPageRef.current > 1)
        ) {
          scheduleProgressSave(600)
        }
      }
      setMetaStatusDraft(undefined)
      setMetaStatus(result.status === 'saved' ? '已保存标签和状态' : '没有需要保存的改动')
    } catch (error) {
      if (isDocumentChangedError(error)) {
        if (isPinnedSessionActive(paperId, epoch, expectedDocumentKey)) {
          leaveAfterDocumentChange(error)
        }
        return
      }
      if (!isPinnedSessionActive(paperId, epoch, expectedDocumentKey)) return
      setMetaStatus(`保存失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }, [
    expectedDocumentKeyFor,
    isPinnedSessionActive,
    leaveAfterDocumentChange,
    metaStatusDraft,
    noteLastPage,
    noteMeta,
    opened,
    rpc,
    scheduleProgressSave,
    tagsInput,
  ])

  const saveSummaryEdit = React.useCallback(async () => {
    const edit = summaryEditRef.current
    const epoch = openEpochRef.current
    if (edit === undefined) return
    const expectedDocumentKey = expectedDocumentKeyFor(edit.paperId, epoch)
    if (!isPinnedSessionActive(edit.paperId, epoch, expectedDocumentKey)) return
    const latest = summaryDraftsRef.current.get(edit.paperId) ?? edit
    const paperId = edit.paperId
    const markdown = latest.markdown
    const targetStillActive = (): boolean =>
      isPinnedSessionActive(paperId, epoch, expectedDocumentKey)
    const editIntent = edit.writeIntent ?? latest.writeIntent
    if (editIntent !== undefined) {
      if (
        editIntent.paperId !== paperId ||
        (expectedDocumentKey !== undefined && editIntent.documentKey !== expectedDocumentKey)
      ) {
        setSummaryStatus('这份摘要草稿属于旧原文版本，本次没有发送保存请求。')
        return
      }
      const knownRoot = summaryBaselineRef.current?.vaultRoot
      if (knownRoot !== undefined && knownRoot !== editIntent.vaultRoot) {
        setSummaryStatus('这份摘要草稿属于原来的知识库，当前知识库已切换，未保存。')
        return
      }
    }
    let confirmedIntent: SummaryWriteIntent | undefined
    while (true) {
      if (!targetStillActive()) return
      const override = confirmedIntent !== undefined
      const sentIntent = confirmedIntent ?? editIntent
      const baseSignature = confirmedIntent?.baseSignature ?? edit.baseSignature
      try {
        const result = await rpc<
          | { status: 'saved'; summary: StoredSummary }
          | { status: 'conflict'; conflict: SummaryWriteConflict }
        >('summary.saveEdit', {
          id: paperId,
          markdown,
          baseSignature,
          ...(override ? { override: true } : {}),
          ...(expectedDocumentKey === undefined ? {} : { expectedDocumentKey }),
          ...(sentIntent === undefined ? {} : { writeIntent: sentIntent }),
        })
        if (result === undefined || !targetStillActive()) return
        if (result.status === 'saved') {
          summaryBaselineRef.current = result.summary.writeIntent ?? summaryBaselineRef.current
          summaryDraftsRef.current.discard(paperId)
          summaryEditRef.current = undefined
          setSummary(result.summary)
          setSummaryEditing(false)
          setSummaryDraftPaperId(undefined)
          setSummaryStatus(override ? '已覆盖并保存你的修改' : '已保存你的修改')
          return
        }
        const conflict = result.conflict
        const fresh = conflict.writeIntent
        const knownRoot = summaryBaselineRef.current?.vaultRoot
        if (
          fresh !== undefined &&
          (fresh.paperId !== paperId ||
            (expectedDocumentKey !== undefined && fresh.documentKey !== expectedDocumentKey) ||
            (knownRoot !== undefined && fresh.vaultRoot !== knownRoot))
        ) {
          setSummaryStatus('摘要未写入：写入目标已变化，请重新打开该篇后再操作。')
          return
        }
        const retainedIntent = editIntent
        summaryDraftsRef.current.save({
          paperId,
          baseSignature: edit.baseSignature,
          markdown,
          ...(retainedIntent === undefined ? {} : { writeIntent: retainedIntent }),
        })
        setSummary(
          fresh === undefined ? conflict.current : { ...conflict.current, writeIntent: fresh },
        )
        if (fresh !== undefined) summaryBaselineRef.current = fresh
        setSummaryStatus('摘要已被外部修改，你的编辑仍保留在输入框中。可比较后明确覆盖。')
        if (
          fresh === undefined ||
          conflict.baseSignature !== fresh.baseSignature ||
          !targetStillActive()
        ) {
          if (fresh === undefined) {
            setSummaryStatus('摘要未写入：服务器没有返回可确认的写入基线，已拒绝覆盖。')
          }
          return
        }
        if (
          !window.confirm(
            `摘要已被外部修改，本次没有写入。\n\n当前磁盘摘要：\n${conflict.current.markdown || '（空）'}\n\n你的编辑：\n${markdown}\n\n确认覆盖当前摘要吗？`,
          )
        ) {
          return
        }
        confirmedIntent = { ...fresh }
      } catch (error) {
        if (isDocumentChangedError(error)) {
          if (targetStillActive()) leaveAfterDocumentChange(error)
          return
        }
        if (!targetStillActive()) return
        setSummaryStatus(`保存失败：${error instanceof Error ? error.message : String(error)}`)
        return
      }
    }
  }, [expectedDocumentKeyFor, isPinnedSessionActive, leaveAfterDocumentChange, rpc])

  /** Preheat the whole-paper context so the first question is instant. */
  const prepareChatContext = React.useCallback(
    async (paperId: string, epoch: number = openEpochRef.current): Promise<void> => {
      if (!isOpenActive(paperId, epoch)) return
      const existing = contextPrepRef.current
      if (existing !== undefined && existing.paperId === paperId && existing.epoch === epoch) {
        return existing.promise
      }
      let succeeded = false
      const record: { paperId: string; epoch: number; promise: Promise<void> } = {
        paperId,
        epoch,
        promise: Promise.resolve(),
      }
      const promise = (async () => {
        if (!isOpenActive(paperId, epoch)) return
        const expectedDocumentKey = expectedDocumentKeyFor(paperId, epoch)
        if (!chatConversationRef.current) setChatStatus('正在预读全文…')
        try {
          const summary = await rpc<ContextSummary>('context.prepare', {
            id: paperId,
            ...(expectedDocumentKey === undefined ? {} : { expectedDocumentKey }),
          })
          if (!isOpenActive(paperId, epoch)) return
          if (summary !== undefined) {
            setContextSummary(summary)
            if (!chatConversationRef.current) {
              setChatStatus(formatContextSummaryStatus(summary))
            }
            pushDebug(
              summary.coverage === undefined
                ? `context.prepare ok：${summary.pageCount} 页`
                : `context.prepare ok：${summary.pageCount} 页，附上 ${summary.coverage.includedPages.length} 页${summary.coverage.truncated ? '（受限）' : ''}`,
            )
          }
          succeeded = true
        } catch (error) {
          if (isDocumentChangedError(error)) {
            if (isOpenActive(paperId, epoch)) leaveAfterDocumentChange(error)
            return
          }
          if (!isOpenActive(paperId, epoch)) return
          const message = `预读失败：${error instanceof Error ? error.message : String(error)}`
          if (!chatConversationRef.current) setChatStatus(message)
          pushDebug(message)
        } finally {
          // Keep a successful preheat memoized for this open epoch so a later
          // caller cannot duplicate it and overwrite an active question status.
          // A failure is cleared to allow an explicit retry.
          if (!succeeded && contextPrepRef.current === record) {
            contextPrepRef.current = undefined
          }
        }
      })()
      record.promise = promise
      contextPrepRef.current = record
      return promise
    },
    [expectedDocumentKeyFor, isOpenActive, leaveAfterDocumentChange, pushDebug, rpc],
  )

  const loadPdfBytes = React.useCallback(
    async (
      id: string,
      size: number,
      expectedDocumentKey: string,
      isCurrent?: () => boolean,
    ): Promise<Uint8Array | undefined> => {
      // Host caps one pdfChunk response at 1 MiB; larger requests roughly
      // halve RPC round-trips for typical 6–12 MB papers.
      const chunkSize = 1024 * 1024
      const bytes = new Uint8Array(size)
      let offset = 0
      while (offset < size) {
        if (isCurrent !== undefined && !isCurrent()) return undefined
        const part = await rpc<PinnedPdfChunkResponse>('paper.pdfChunk', {
          id,
          offset,
          length: chunkSize,
          expectedDocumentKey,
        })
        if (isCurrent !== undefined && !isCurrent()) return undefined
        if (part === undefined || part.bytesRead <= 0) throw new Error('读取 PDF 分块失败')
        if (
          (part.documentKey !== undefined && part.documentKey !== expectedDocumentKey) ||
          (part.contentSha256 !== undefined &&
            pinnedDocumentRef.current?.contentSha256 !== undefined &&
            part.contentSha256 !== pinnedDocumentRef.current.contentSha256)
        ) {
          throw documentChangedClientError()
        }
        bytes.set(base64ToBytes(part.base64), offset)
        offset += part.bytesRead
      }
      return bytes
    },
    [rpc],
  )

  /**
   * Load the lazy PDF renderer module once. Shared by the idle warm-up and
   * openPaper so concurrent callers await the same import instead of compiling
   * the 2.8 MB chunk twice. The module itself stays cached for later papers.
   */
  const ensurePdfChunk = React.useCallback((): Promise<PdfChunk> => {
    if (chunkRef.current !== undefined) return Promise.resolve(chunkRef.current)
    if (pdfChunkPromiseRef.current !== undefined) return pdfChunkPromiseRef.current
    const loadChunk = globalThis.__RD_LOAD_CHUNK__
    if (typeof loadChunk !== 'function') {
      return Promise.reject(new Error('PDF 渲染模块加载器不可用'))
    }
    const pending = loadChunk('./client.pdf.js')
      .then((chunk) => {
        chunkRef.current = chunk
        return chunk
      })
      .catch((error: unknown) => {
        pdfChunkPromiseRef.current = undefined
        throw error
      })
    pdfChunkPromiseRef.current = pending
    return pending
  }, [])

  // Warm the heavy, lazy PDF renderer while the user is idle in the library.
  // The first "打开阅读" then skips the ~1 s module fetch/compile wait; if the
  // user clicks first, openPaper simply awaits the same in-flight promise.
  React.useEffect(() => {
    if (
      opened !== undefined ||
      props.connection === undefined ||
      chunkRef.current !== undefined ||
      pdfChunkPromiseRef.current !== undefined
    ) {
      return
    }
    const warm = (): void => {
      if (activePaperRef.current === undefined) void ensurePdfChunk().catch(() => undefined)
    }
    if (typeof window.requestIdleCallback === 'function') {
      const idleId = window.requestIdleCallback(warm, { timeout: 1200 })
      return () => window.cancelIdleCallback(idleId)
    }
    const timer = window.setTimeout(warm, 300)
    return () => window.clearTimeout(timer)
  }, [ensurePdfChunk, opened, props.connection])

  const importFolder = React.useCallback(
    async (targetFolder: string) => {
      setImportProgress('正在扫描文件夹并批量导入（每篇会联网查元数据，请稍候）…')
      try {
        const results = await rpc<
          Array<{ file: string; status: string; id?: string; title?: string; error?: string }>
        >('library.importFolder', { dir: targetFolder })
        if (results === undefined) {
          setImportProgress('批量导入失败：RPC 无响应')
          return
        }
        const created = results.filter((row) => row.status === 'created').length
        const duplicate = results.filter((row) => row.status === 'duplicate').length
        const failed = results.filter((row) => row.status === 'error')
        setImportProgress(
          `批量导入完成：新增 ${created} 篇，重复 ${duplicate} 篇，失败 ${failed.length} 篇${
            failed.length > 0
              ? `（${failed.map((row) => `${row.file.split(/[\\/]/).pop()}: ${row.error ?? '未知错误'}`).join('；')}）`
              : ''
          }`,
        )
      } catch (error) {
        setImportProgress(`批量导入失败：${error instanceof Error ? error.message : String(error)}`)
        throw error
      }
    },
    [rpc],
  )

  const openPaper = React.useCallback(
    async (id: string, target?: { page: number; highlightId?: string }) => {
      openTargetRef.current = target
      // A04: a new open gets a fresh generation before the first await. All
      // paper-scoped view state is detached here, before any B UI can render.
      openEpochRef.current += 1
      const epoch = openEpochRef.current
      activePaperRef.current = undefined
      resetPaperSessionUi()
      pageAttemptRef.current = pageDiagnostics.begin(
        target?.page === undefined ? {} : { page: target.page },
      )
      pageAttemptTargetRef.current = target?.page
      resumePageRef.current = target?.page ?? null
      pushDebug(`openPaper(${id}) 开始`)
      setReaderStatus('正在打开 PDF…')
      setLibraryStatus(`正在打开：${id}…`)
      const isCurrentOpen = (): boolean => openEpochRef.current === epoch
      try {
        const result = await rpc<OpenPaperResult>('paper.open', { id })
        if (!isCurrentOpen()) return
        pushDebug(`paper.open 返回：${result === undefined ? 'undefined' : 'ok'}`)
        if (result === undefined) {
          cancelPageAttempt()
          setLibraryStatus(`打开失败：${id} 的 RPC 无响应`)
          return
        }
        if (result.record.id !== id) {
          cancelPageAttempt()
          const message = `打开失败：返回的论文身份与请求不一致（${result.record.id}）`
          setReaderStatus(message)
          setLibraryStatus(message)
          pushDebug(message)
          return
        }
        const openedDocument = result.document
        const contentKey = openedDocument?.contentKey
        const contentSha256 = openedDocument?.contentSha256 ?? result.contentSha256
        if (
          openedDocument === undefined ||
          typeof contentKey !== 'string' ||
          contentKey.length === 0 ||
          openedDocument.paperId !== result.record.id ||
          (openedDocument.contentSha256 !== undefined &&
            contentSha256 !== undefined &&
            openedDocument.contentSha256 !== contentSha256)
        ) {
          cancelPageAttempt()
          const message = '打开失败：无法确认原始 PDF 的文档身份，请重新从论文库打开该篇。'
          setReaderStatus(message)
          setLibraryStatus(message)
          pushDebug(message)
          return
        }
        pageAttemptRef.current?.setPage(result.page.page, result.pageCount)
        pageAttemptTargetRef.current = result.page.page
        pinnedDocumentRef.current = {
          paperId: result.record.id,
          contentKey,
          ...(contentSha256 === undefined ? {} : { contentSha256 }),
        }
        activePaperRef.current = result.record.id
        setOpened(result)
        // Summary/meta/highlight/chat state was atomically cleared at entry.
        // Only restore the per-paper draft pointer for this new paper here.
        setSummaryDraftPaperId(
          summaryDraftsRef.current.get(result.record.id) === undefined
            ? undefined
            : result.record.id,
        )
        renderEpochRef.current += 1
        renderSchedulerRef.current?.cancelAll()
        if (renderIdleTimerRef.current !== undefined) {
          clearTimeout(renderIdleTimerRef.current)
          renderIdleTimerRef.current = undefined
        }
        idlePagesRef.current = []
        neededPagesRef.current.clear()
        pageRequestTasksRef.current.clear()
        currentPageDataRef.current = result.page
        setCurrentPage(result.page.page)
        currentPageRef.current = result.page.page
        setPageLinksByPage({})
        pageDataRefs.current.clear()
        pageDataRefs.current.set(result.page.page, result.page)
        renderedPagesRef.current.clear()
        pageRenderScaleRef.current.clear()
        zoomPreviewRef.current = false
        zoomAnchorRef.current = undefined
        pendingZoomRef.current = undefined
        if (zoomCommitTimerRef.current !== undefined) {
          clearTimeout(zoomCommitTimerRef.current)
          zoomCommitTimerRef.current = undefined
        }
        if (zoomRafRef.current !== 0) {
          cancelAnimationFrame(zoomRafRef.current)
          zoomRafRef.current = 0
        }
        lastReaderPointerRef.current = undefined
        setPanMode(false)
        spacePanRef.current = false
        setSpacePan(false)
        setPanning(false)
        panDragRef.current = null
        setInlineMode(false)
        setInlineHeights({})
        setInlineStatuses({})
        setInlineForceTokens({})
        setInlineRetryTokens({})
        setTranslationGraphicsByPage({})
        clearBilingualMemoCache(mirrorMemoCacheRef.current)
        setPagePaintVersions({})
        setPageSizes(
          result.pageSizes !== undefined && result.pageSizes.length > 0
            ? result.pageSizes
            : Array.from({ length: result.pageCount }, (_, index) => ({
                page: index + 1,
                width: result.page.width,
                height: result.page.height,
              })),
        )
        setChunkReady(false)
        setThumbs({})
        thumbsRef.current = {}
        try {
          const last = await rpc<number | null>('paper.lastPage.get', { id: result.record.id })
          if (!isCurrentOpen()) return
          resumePageRef.current = target?.page ?? last ?? null
        } catch {
          if (!isCurrentOpen()) return
          resumePageRef.current = target?.page ?? null
        }
        setLibraryStatus(`正在读取 PDF 字节（${Math.round(result.pdfSize / 1024)} KB）…`)
        // Bytes transfer and lazy renderer import are independent: overlap
        // them instead of paying the ~0.6 s transfer + ~1 s module load serially.
        const [bytes, chunk] = await Promise.all([
          loadPdfBytes(result.record.id, result.pdfSize, contentKey, isCurrentOpen),
          ensurePdfChunk(),
        ])
        if (!isCurrentOpen() || bytes === undefined) return
        pushDebug(`PDF 字节读取完成：${bytes.length}`)
        pdfBytesRef.current = bytes
        setChunkReady(true)
        if (
          (result.pageSizes === undefined || result.pageSizes.length === 0) &&
          chunk.pageSizes !== undefined
        ) {
          // Compatibility fallback for an older Host that didn't return
          // pageSizes from parsed metadata: measure them on the worker once.
          void chunk
            .pageSizes({ bytes })
            .then((sizes) => {
              if (!isCurrentOpen() || activePaperRef.current !== result.record.id) return
              if (sizes.length === 0) return
              setPageSizes(sizes)
            })
            .catch(() => undefined)
        }
        const saved = await refreshHighlights(result.record.id, epoch)
        if (!isCurrentOpen() || activePaperRef.current !== result.record.id) return
        if (
          target?.highlightId !== undefined &&
          !saved.some((entry) => entry.id === target.highlightId)
        ) {
          setReaderStatus(`已到第 ${target.page} 页，但未找到对应的原句。`)
        }
        for (const pageNumber of renderedPagesRef.current) {
          const overlay = pageOverlayRefs.current.get(pageNumber)
          const page = pageDataRefs.current.get(pageNumber)
          if (overlay !== undefined && page !== undefined) paintPageHighlights(overlay, page)
        }
        setHighlightStatus(saved.length > 0 ? `已恢复 ${saved.length} 条高亮` : '')
        // A question asked while the PDF bytes were loading belongs to this
        // same open session; never clear chat state after this point.
        void prepareChatContext(result.record.id, epoch)
        void refreshSummary(result.record.id, epoch)
        void refreshNoteMeta(result.record.id, epoch)
        setReaderStatus(`已打开：${result.record.title} · 共 ${result.pageCount} 页`)
        setLibraryStatus('')
        pushDebug('打开完成')
      } catch (error) {
        if (!isCurrentOpen()) return
        if (isDocumentChangedError(error)) {
          leaveAfterDocumentChange(error)
          return
        }
        cancelPageAttempt()
        const message = `打开失败：${error instanceof Error ? error.message : String(error)}`
        setReaderStatus(message)
        setLibraryStatus(message)
        pushDebug(message)
      }
    },
    [
      cancelPageAttempt,
      ensurePdfChunk,
      leaveAfterDocumentChange,
      loadPdfBytes,
      pageDiagnostics,
      paintPageHighlights,
      prepareChatContext,
      pushDebug,
      refreshHighlights,
      refreshNoteMeta,
      refreshSummary,
      resetPaperSessionUi,
      rpc,
    ],
  )

  const pageSizesByPage = React.useMemo(
    () => new Map(pageSizes.map((entry) => [entry.page, entry] as const)),
    [pageSizes],
  )
  const pageSizeOf = React.useCallback(
    (pageNumber: number): { width: number; height: number } => {
      const size = pageSizesByPage.get(pageNumber)
      return size ?? { width: opened?.page.width ?? 600, height: opened?.page.height ?? 800 }
    },
    [opened, pageSizesByPage],
  )

  const updateReaderScale = React.useCallback(() => {
    const scale = computeScale()
    readerScaleRef.current = scale
    displayScaleRef.current = scale
    setReaderScale(scale)
    return scale
  }, [computeScale])

  const clearPageDom = React.useCallback((pageNumber: number, keepBitmap = false) => {
    renderSchedulerRef.current?.cancel(String(pageNumber))
    const canvas = pageCanvasRefs.current.get(pageNumber)
    if (canvas !== undefined && !keepBitmap) {
      delete canvas.dataset.painted
      canvas.width = 0
      canvas.height = 0
    }
    pageOverlayRefs.current.get(pageNumber)?.replaceChildren()
    if (!keepBitmap) pageRenderScaleRef.current.delete(pageNumber)
    renderedPagesRef.current.delete(pageNumber)
    setPageLinksByPage((current) => {
      if (!(pageNumber in current)) return current
      const next = { ...current }
      delete next[pageNumber]
      return next
    })
  }, [])

  /**
   * Leave only unselectable stretched bitmaps while pages are re-rendered at a
   * new scale. Text layers, links and scheduled work from the old geometry are
   * removed before the bitmap placeholder is promoted, so a new-scale text
   * layer can never appear inside an old-scale transformed face.
   */
  const retargetPaintedFaces = React.useCallback(
    (targetScale: number) => {
      const pages = new Set<number>([...renderedPagesRef.current, ...pageCanvasRefs.current.keys()])
      for (const pageNumber of pages) {
        const canvas = pageCanvasRefs.current.get(pageNumber)
        if (canvas?.dataset.painted === '1') {
          clearPageDom(pageNumber, true)
          canvas.style.width = '100%'
          canvas.style.height = '100%'
          pageRenderScaleRef.current.set(pageNumber, targetScale)
        } else {
          clearPageDom(pageNumber, false)
        }
      }
      setSelectionMenu(undefined)
      refreshPageFaces()
    },
    [clearPageDom],
  )

  const loadPageData = React.useCallback(
    (paperId: string, pageNumber: number): Promise<ParsedPage | undefined> => {
      const openEpoch = openEpochRef.current
      if (!isOpenActive(paperId, openEpoch)) return Promise.resolve(undefined)
      const cached = pageDataRefs.current.get(pageNumber)
      if (cached !== undefined) return Promise.resolve(cached)
      if (opened?.record.id === paperId && opened.page.page === pageNumber) {
        pageDataRefs.current.set(pageNumber, opened.page)
        return Promise.resolve(opened.page)
      }
      const running = pageRequestTasksRef.current.get(pageNumber)
      if (running !== undefined) return running
      const expectedDocumentKey = expectedDocumentKeyFor(paperId, openEpoch)
      const pin = pinnedDocumentRef.current
      const task = rpc<PinnedPageResponse>('paper.page', {
        id: paperId,
        page: pageNumber,
        ...(expectedDocumentKey === undefined ? {} : { expectedDocumentKey }),
      })
        .then((response) => {
          if (!isOpenActive(paperId, openEpoch)) return undefined
          if (response !== undefined && !pinnedResponseMatches(pin, response)) {
            leaveAfterDocumentChange(documentChangedClientError())
            return undefined
          }
          const page = response?.page
          if (page !== undefined && isOpenActive(paperId, openEpoch)) {
            pageDataRefs.current.set(pageNumber, page)
          }
          return page
        })
        .catch((error) => {
          if (isOpenActive(paperId, openEpoch) && isDocumentChangedError(error)) {
            leaveAfterDocumentChange(error)
          }
          return undefined
        })
        .finally(() => {
          if (pageRequestTasksRef.current.get(pageNumber) === task) {
            pageRequestTasksRef.current.delete(pageNumber)
          }
        })
      pageRequestTasksRef.current.set(pageNumber, task)
      return task
    },
    [expectedDocumentKeyFor, isOpenActive, leaveAfterDocumentChange, opened, rpc],
  )

  /**
   * Render one page into its own canvas/textLayer. Work goes through the
   * priority scheduler: only one pdf.js page render runs at a time, and
   * scrolling away aborts stale work instead of letting it pile up.
   */
  const renderPageNow = React.useCallback(
    (pageNumber: number, priority: 0 | 1 | 2 = 0): Promise<RenderOutcome> => {
      if (opened === undefined) return Promise.resolve('skipped')
      if (renderedPagesRef.current.has(pageNumber)) return Promise.resolve('painted')
      const scheduler = renderSchedulerRef.current
      if (scheduler === null) return Promise.resolve('skipped')
      const epoch = renderEpochRef.current
      const paperId = opened.record.id
      const openEpoch = openEpochRef.current
      // Explicit jumps (search/citation) ask for a page before the scroll
      // event's viewport update runs; remember it as needed for that window.
      neededPagesRef.current.add(pageNumber)
      const stillWanted = (): boolean =>
        epoch === renderEpochRef.current &&
        activePaperRef.current === paperId &&
        neededPagesRef.current.has(pageNumber) &&
        !renderedPagesRef.current.has(pageNumber)

      const cachedPage =
        pageDataRefs.current.has(pageNumber) ||
        (opened.record.id === paperId && opened.page.page === pageNumber)
      notePageExtractStart(paperId, openEpoch, pageNumber, cachedPage)
      return loadPageData(paperId, pageNumber).then(async (page) => {
        notePageExtractEnd(paperId, openEpoch, pageNumber, page !== undefined)
        if (page === undefined || !stillWanted()) {
          return renderedPagesRef.current.has(pageNumber) ? 'painted' : 'skipped'
        }
        const bytes = pdfBytesRef.current
        const chunk = chunkRef.current
        const canvas = pageCanvasRefs.current.get(pageNumber)
        const overlay = pageOverlayRefs.current.get(pageNumber)
        if (
          bytes === undefined ||
          chunk === undefined ||
          canvas === undefined ||
          overlay === undefined
        ) {
          return 'skipped'
        }
        const task = scheduler.request(String(pageNumber), priority, async (signal) => {
          const relevant = (): boolean =>
            !signal.aborted &&
            epoch === renderEpochRef.current &&
            activePaperRef.current === paperId &&
            pageCanvasRefs.current.get(pageNumber) === canvas &&
            pageOverlayRefs.current.get(pageNumber) === overlay
          let staging: HTMLCanvasElement | undefined
          try {
            // Re-rendering after a scale change keeps the old bitmap on screen
            // while pdf.js paints into a detached canvas.
            staging = canvas.dataset.painted ? document.createElement('canvas') : canvas
            const surface = staging
            // A face with no live text layer may be generated at the current
            // target even during a zoom preview. Record that local scale before
            // layout so canvas, text layer and hit geometry are one box.
            const targetScale = displayScaleRef.current
            if (pageRenderScaleRef.current.get(pageNumber) !== targetScale) {
              pageRenderScaleRef.current.set(pageNumber, targetScale)
              refreshPageFaces()
            }
            const rendered = await chunk.renderPage({
              bytes,
              pageNumber,
              scale: targetScale,
              canvas: surface,
              overlay,
              page,
              signal,
              collectGraphics: true,
              onCanvasPainted: () => {
                // First paint: reveal the visible bitmap as soon as pdf.js has
                // rendered its canvas, without waiting for the (paced) text
                // layer. Re-renders keep the previous bitmap until the staged
                // canvas is copied below. Text-dependent features still wait
                // for the full renderPage promise / renderedPagesRef.
                if (!relevant() || surface !== canvas || canvas.dataset.painted) return
                if (targetScale !== pageRenderScaleRef.current.get(pageNumber)) return
                canvas.style.width = '100%'
                canvas.style.height = '100%'
                canvas.dataset.painted = '1'
                reportPagePaint(pageNumber)
                notePageCanvasReady(paperId, openEpoch, pageNumber)
              },
              onLinks: (links) => {
                if (
                  signal.aborted ||
                  epoch !== renderEpochRef.current ||
                  activePaperRef.current !== paperId ||
                  !renderedPagesRef.current.has(pageNumber)
                ) {
                  return
                }
                setPageLinksByPage((current) => ({ ...current, [pageNumber]: links }))
              },
            })
            if (!relevant()) {
              if (staging !== canvas) {
                staging.width = 0
                staging.height = 0
              }
              return 'skipped'
            }
            if (surface !== canvas) {
              canvas.width = surface.width
              canvas.height = surface.height
              canvas.getContext('2d')?.drawImage(surface, 0, 0)
              surface.width = 0
              surface.height = 0
              staging = undefined
            }
            canvas.style.width = '100%'
            canvas.style.height = '100%'
            canvas.dataset.painted = '1'
            // The face was promoted to this scale when its old overlay was
            // removed. React owns its width/height/transform, so a completed
            // raster only records the scale; it never moves the DOM under a
            // live selection.
            pageRenderScaleRef.current.set(pageNumber, targetScale)
            renderedPagesRef.current.add(pageNumber)
            reportPagePaint(pageNumber)
            notePageCanvasReady(paperId, openEpoch, pageNumber)
            setPageLinksByPage((current) => ({ ...current, [pageNumber]: rendered.links ?? [] }))
            const report = paintPageHighlights(overlay, page)
            if (pageNumber === currentPageRef.current) {
              currentPageDataRef.current = page
              pageLayoutRef.current = { regions: pageMarginRegions(page, targetScale) }
              const unresolved = report.ambiguous + report.missing
              if (unresolved > 0) {
                setHighlightStatus(`${unresolved} 条高亮未定位（引文重复或页面已变化）`)
              }
            }
            // A03: the render task may resolve after a newer search or a
            // citation jump. Paint from the latest committed highlight state
            // (citation only on its own page, otherwise the selected search
            // match) instead of this async closure's stale search snapshot.
            const mark = highlightForPage(searchPaintRef.current, pageNumber)
            if (mark.kind !== 'none' && chunk.paintSearchMatch !== undefined) {
              chunk.paintSearchMatch(overlay, mark.query, mark.ordinal)
            }
            if (chunk.translationGraphics !== undefined) {
              const graphics = chunk.translationGraphics(overlay)
              setTranslationGraphicsByPage((current) => {
                const previous = current[pageNumber]
                if (
                  previous !== undefined &&
                  previous.length === graphics.length &&
                  previous.every(
                    (box, index) =>
                      box.x === graphics[index]?.x &&
                      box.y === graphics[index]?.y &&
                      box.width === graphics[index]?.width &&
                      box.height === graphics[index]?.height,
                  )
                ) {
                  return current
                }
                return { ...current, [pageNumber]: graphics }
              })
            }
            return 'painted'
          } catch (error) {
            // Aborted renders are expected during fast scrolling. Return their
            // backing store immediately instead of waiting for GC pressure.
            if (staging !== undefined && staging !== canvas) {
              staging.width = 0
              staging.height = 0
            } else if (!canvas.dataset.painted) {
              canvas.width = 0
              canvas.height = 0
            }
            if (signal.aborted) return 'cancelled'
            if (error instanceof Error && error.name === 'AbortError') return 'cancelled'
            if (epoch === renderEpochRef.current && activePaperRef.current === paperId) {
              setReaderStatus(
                `第 ${pageNumber} 页渲染失败：${error instanceof Error ? error.message : String(error)}`,
              )
            }
            return 'failed'
          }
        })
        return (await task) ?? 'cancelled'
      })
    },
    [
      opened,
      loadPageData,
      notePageCanvasReady,
      notePageExtractEnd,
      notePageExtractStart,
      paintPageHighlights,
      reportPagePaint,
    ],
  )

  /** Keep memory bounded: unload pages that are far from the viewport. */
  const unloadFarPages = React.useCallback(
    (pageNumber: number, protect: readonly number[]) => {
      const rendered = [...renderedPagesRef.current]
      if (rendered.length <= RENDERED_PAGE_LIMIT) return
      const protectedPages = new Set([pageNumber, ...protect])
      rendered.sort((a, b) => {
        const priority = Number(protectedPages.has(a)) - Number(protectedPages.has(b))
        if (priority !== 0) return -priority
        return Math.abs(a - pageNumber) - Math.abs(b - pageNumber)
      })
      // Never evict a page that is still visible just because several pages
      // share the viewport at a high zoom-out.
      const protectedRendered = rendered.filter((page) => protectedPages.has(page)).length
      const keep = Math.max(RENDERED_PAGE_LIMIT, protectedRendered)
      for (const page of rendered.slice(keep)) clearPageDom(page)
    },
    [clearPageDom],
  )

  const scrollToPage = React.useCallback(
    (pageNumber: number, smooth = false) => {
      const wrapper = pageWrapperRefs.current.get(pageNumber)
      if (wrapper === undefined) return
      const container = focusReading ? readerSectionRef.current : pageRootRef.current
      if (container === null) {
        wrapper.scrollIntoView({ block: 'start' })
        return
      }
      const target =
        container.scrollTop +
        wrapper.getBoundingClientRect().top -
        container.getBoundingClientRect().top -
        8
      container.scrollTo({ top: Math.max(0, target), behavior: smooth ? 'smooth' : 'auto' })
    },
    [focusReading],
  )

  const updateVisiblePages = React.useCallback(() => {
    if (opened === undefined) return
    // R01: while an anchored layout restore is in flight it is the only writer of
    // scrollTop and the only authority for the current page. Do not fork
    // currentPage / translation activity / lastPage saves on transient geometry.
    if (layoutRestoreActiveRef.current) return
    const openEpoch = openEpochRef.current
    const container = focusReading ? readerSectionRef.current : pageRootRef.current
    if (container === null) return
    // Continuous zoom previews stretch the existing bitmaps/text layers with
    // CSS and stay responsive by deferring raster work until the gesture settles.
    if (zoomPreviewRef.current) return
    const containerRect = container.getBoundingClientRect()
    const top = focusReading ? containerRect.top : Math.max(containerRect.top, 0)
    const bottom = focusReading
      ? containerRect.bottom
      : Math.min(containerRect.bottom, window.innerHeight)
    const boxes: Array<{ page: number; top: number; bottom: number }> = []
    for (let page = 1; page <= opened.pageCount; page += 1) {
      const wrapper = pageWrapperRefs.current.get(page)
      if (wrapper === undefined) continue
      const rect = wrapper.getBoundingClientRect()
      boxes.push({ page, top: rect.top, bottom: rect.bottom })
    }
    if (boxes.length === 0) return
    const center = top + Math.max(120, bottom - top) * 0.35
    const page = pageAtViewportY(boxes, center)
    if (page !== undefined && page !== currentPageRef.current) {
      currentPageRef.current = page
      setCurrentPage(page)
      setReaderStatus(`第 ${page} / ${opened.pageCount} 页`)
      const data = pageDataRefs.current.get(page)
      if (data !== undefined) {
        currentPageDataRef.current = data
        pageLayoutRef.current = { regions: pageMarginRegions(data, readerScaleRef.current) }
      }
      scheduleProgressSave(600)
    }
    const visiblePages = visiblePageNumbers(boxes, top, bottom, 0)
    const pagesWithNeighbors = visiblePageNumbers(boxes, top, bottom, 1)
    const scheduler = renderSchedulerRef.current
    if (page !== undefined && scheduler !== null) {
      // The wanted window is visible pages plus one neighbour on each side.
      // Stale work outside it is aborted; an adjacent page already in flight
      // may finish so crossing a page boundary back and forth cannot starve
      // both pages by aborting each new render every frame.
      neededPagesRef.current = new Set(pagesWithNeighbors)
      scheduler.cancelQueued((job) => job.priority > 0)
      const currentKey = String(page)
      const currentMissing = !renderedPagesRef.current.has(page)
      const neededKeys = new Set(pagesWithNeighbors.map(String))
      scheduler.cancelActive((job) =>
        shouldCancelActiveRender(job, { currentKey, neededKeys, currentMissing }),
      )
      if (currentMissing) {
        void renderPageNow(page, 0)
      }
      // Other pages actually intersecting the viewport go next (priority 1);
      // a queued lower-priority entry from the previous tick was cleared above.
      for (const pageNumber of visiblePages) {
        if (pageNumber === page || renderedPagesRef.current.has(pageNumber)) continue
        void renderPageNow(pageNumber, 1)
      }
      idlePagesRef.current = pagesWithNeighbors.filter(
        (pageNumber) => pageNumber !== page && !visiblePages.includes(pageNumber),
      )
      if (renderIdleTimerRef.current !== undefined) clearTimeout(renderIdleTimerRef.current)
      const paperAtSchedule = opened.record.id
      const epochAtSchedule = renderEpochRef.current
      renderIdleTimerRef.current = setTimeout(() => {
        renderIdleTimerRef.current = undefined
        if (activePaperRef.current !== paperAtSchedule) return
        if (renderEpochRef.current !== epochAtSchedule) return
        const activeScheduler = renderSchedulerRef.current
        if (activeScheduler === null) return
        // Scrolling has settled: sequentially warm nearby pages in the
        // background at the lowest priority. A new scroll tick cancels these.
        for (const pageNumber of idlePagesRef.current) {
          if (!renderedPagesRef.current.has(pageNumber)) void renderPageNow(pageNumber, 2)
        }
      }, RENDER_IDLE_DELAY_MS)
    }
    unloadFarPages(page ?? currentPageRef.current, visiblePages)
    // Remember where the reader is: ResizeObserver-driven restores and async
    // inline growth have no synchronous pre-change measurement of their own.
    readingAnchorRef.current = captureReadingAnchor()
  }, [
    captureReadingAnchor,
    focusReading,
    opened,
    renderPageNow,
    scheduleProgressSave,
    unloadFarPages,
  ])

  React.useLayoutEffect(() => {
    updateVisiblePagesRef.current = updateVisiblePages
  })

  const handleReaderScroll = React.useCallback(() => {
    if (layoutRestoreActiveRef.current) return
    if (scrollRafRef.current !== 0) return
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = 0
      const pane = focusReading ? readerSectionRef.current : pageRootRef.current
      const visible = (pane?.scrollTop ?? 0) > 160
      if (visible !== readerToolsVisibleRef.current) {
        readerToolsVisibleRef.current = visible
        setReaderToolsVisible(visible)
        if (!visible) setReaderToolsOpen(false)
      }
      updateVisiblePages()
    })
  }, [focusReading, updateVisiblePages])

  React.useEffect(() => {
    if (opened === undefined || !chunkReady || readerPaneWidth === 0) return
    // The host can scroll ancestors outside the plugin. Coalesce observer
    // bursts through the same rAF path as real scroll events.
    const observer = new IntersectionObserver(() => handleReaderScroll())
    for (const wrapper of pageWrapperRefs.current.values()) observer.observe(wrapper)
    return () => observer.disconnect()
  }, [chunkReady, opened, readerPaneWidth, readerScale, handleReaderScroll])

  React.useEffect(
    () => () => {
      renderSchedulerRef.current?.cancelAll()
      if (renderIdleTimerRef.current !== undefined) {
        clearTimeout(renderIdleTimerRef.current)
        renderIdleTimerRef.current = undefined
      }
      if (zoomCommitTimerRef.current !== undefined) clearTimeout(zoomCommitTimerRef.current)
      if (zoomRafRef.current !== 0) cancelAnimationFrame(zoomRafRef.current)
    },
    [],
  )

  React.useEffect(() => {
    if (opened === undefined) {
      setScrollPane(undefined)
      readerToolsVisibleRef.current = false
      setReaderToolsVisible(false)
      setReaderToolsOpen(false)
      return
    }
    let frame = 0
    const sync = () => {
      frame = 0
      setScrollPane(
        focusReading ? (readerSectionRef.current ?? undefined) : (pageRootRef.current ?? undefined),
      )
    }
    frame = window.requestAnimationFrame(() => {
      sync()
      // The reader section can mount one frame later on a cold open.
      window.setTimeout(sync, 120)
    })
    return () => {
      if (frame !== 0) window.cancelAnimationFrame(frame)
    }
  }, [chunkReady, focusReading, opened])

  React.useEffect(() => {
    if (opened === undefined || !chunkReady || pageSizes.length === 0 || readerPaneWidth === 0) {
      return
    }
    const resuming = resumePageRef.current !== null
    const target = resumePageRef.current ?? currentPageRef.current
    // R01: when an anchored restore owns this reflow its layout effect re-applies
    // the pre-change anchor; this legacy 35% fallback must stay out of the way.
    const transactionOwnsViewport = layoutRestoreActiveRef.current
    const pane = focusReading ? readerSectionRef.current : pageRootRef.current
    const bounds = pageWrapperRefs.current.get(target)?.getBoundingClientRect()
    const offset =
      !resuming && pane && bounds?.height
        ? Math.max(0, Math.min(1, (pane.getBoundingClientRect().top - bounds.top) / bounds.height))
        : 0
    resumePageRef.current = null
    // A structural layout change (open/resize/dock/translation toggle/focus)
    // resets the scale immediately from the current fit width and zoom value.
    if (zoomCommitTimerRef.current !== undefined) {
      clearTimeout(zoomCommitTimerRef.current)
      zoomCommitTimerRef.current = undefined
    }
    if (zoomRafRef.current !== 0) {
      cancelAnimationFrame(zoomRafRef.current)
      zoomRafRef.current = 0
    }
    pendingZoomRef.current = undefined
    zoomPreviewRef.current = false
    zoomAnchorRef.current = undefined
    // Layout/scale changed: abort every old render before starting new work.
    // Old bitmaps stay in place until the new scale is copied in.
    renderSchedulerRef.current?.cancelAll()
    if (renderIdleTimerRef.current !== undefined) {
      clearTimeout(renderIdleTimerRef.current)
      renderIdleTimerRef.current = undefined
    }
    idlePagesRef.current = []
    neededPagesRef.current.clear()
    const generation = ++renderEpochRef.current
    // Keep the old bitmap on screen while the new scale renders: clearing all
    // canvases here caused a white flash when the AI dock opened/closed. The
    // old text layer/links are removed synchronously before the placeholder is
    // promoted, so selectable geometry and the bitmap never use two scales.
    const nextScale = updateReaderScale()
    retargetPaintedFaces(nextScale)
    currentPageRef.current = target
    setCurrentPage(target)
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        if (generation !== renderEpochRef.current) return
        // R01: an anchored restore transaction owns scrollTop (it re-applies the
        // pre-change anchor on every frame and after async growth). This legacy
        // "35% centre page" fallback only runs for an initial resume or when no
        // anchored transaction was started for this reflow — and never after a
        // deliberate user gesture took ownership.
        if (resuming) {
          layoutUserCancelledRef.current = false
          scrollToPage(target)
          const resized = pageWrapperRefs.current.get(target)?.getBoundingClientRect()
          if (pane && resized && offset > 0) pane.scrollTop += resized.height * offset
          updateVisiblePages()
        } else if (!transactionOwnsViewport && !layoutUserCancelledRef.current) {
          scrollToPage(target)
          const resized = pageWrapperRefs.current.get(target)?.getBoundingClientRect()
          if (pane && resized && offset > 0) pane.scrollTop += resized.height * offset
          updateVisiblePages()
        }
      })
    })
  }, [
    chunkReady,
    clearPageDom,
    focusReading,
    opened,
    pageSizes,
    readerPaneWidth,
    retargetPaintedFaces,
    updateReaderScale,
  ])

  /**
   * Remember the page/spread material point under the mouse (or viewport
   * centre for keyboard/buttons without a page pointer). The preview updates
   * layout immediately; this anchor lets us keep that exact spot still so
   * zooming feels like Chrome/PDF.js/Word rather than snapping to the left edge.
   */
  const captureZoomAnchor = React.useCallback(
    (point?: { clientX: number; clientY: number }): ZoomAnchor | undefined => {
      if (opened === undefined) return undefined
      const root = focusReading ? readerSectionRef.current : pageRootRef.current
      const pane = readerPaneRef.current
      if (root === null || pane === null) return undefined
      const rootRect = root.getBoundingClientRect()
      const paneRect = pane.getBoundingClientRect()
      const insideViewport = (p: { clientX: number; clientY: number }): boolean =>
        p.clientX >= Math.max(rootRect.left, paneRect.left) &&
        p.clientX <= Math.min(rootRect.right, paneRect.right) &&
        p.clientY >= rootRect.top &&
        p.clientY <= rootRect.bottom
      let chosen = point !== undefined && insideViewport(point) ? point : undefined
      if (chosen === undefined) {
        const last = lastReaderPointerRef.current
        if (last !== undefined && insideViewport(last)) chosen = last
      }
      const cursor = chosen ?? {
        clientX:
          (Math.max(rootRect.left, paneRect.left) + Math.min(rootRect.right, paneRect.right)) / 2,
        clientY: rootRect.top + rootRect.height * 0.43,
      }
      let targetPage = currentPageRef.current
      let targetRect: DOMRect | undefined
      let bestDistance = Number.POSITIVE_INFINITY
      for (let page = 1; page <= opened.pageCount; page += 1) {
        const row = pageWrapperRefs.current.get(page)?.firstElementChild
        if (!(row instanceof HTMLElement)) continue
        const rect = row.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) continue
        const hit =
          cursor.clientX >= rect.left &&
          cursor.clientX <= rect.right &&
          cursor.clientY >= rect.top &&
          cursor.clientY <= rect.bottom
        if (hit) {
          targetPage = page
          targetRect = rect
          break
        }
        const dx = Math.max(rect.left - cursor.clientX, 0, cursor.clientX - rect.right)
        const dy = Math.max(rect.top - cursor.clientY, 0, cursor.clientY - rect.bottom)
        const distance = dx * dx + dy * dy
        if (distance < bestDistance) {
          bestDistance = distance
          targetPage = page
          targetRect = rect
        }
      }
      if (targetRect === undefined) return undefined
      const normalized = normalizedZoomPoint(targetRect, cursor)
      if (normalized === undefined) return undefined
      return {
        page: targetPage,
        fx: normalized.fx,
        fy: normalized.fy,
        offsetX: cursor.clientX - paneRect.left,
        offsetY: cursor.clientY - rootRect.top,
      }
    },
    [focusReading, opened],
  )

  /**
   * Finish a smooth zoom preview: existing pages are CSS-stretched during the
   * gesture. Once input is quiet, commit the new scale and re-rasterize only
   * visible pages in the background; old bitmaps stay visible until replaced.
   */
  const commitZoom = React.useCallback(() => {
    zoomCommitTimerRef.current = undefined
    if (!zoomPreviewRef.current) return
    zoomPreviewRef.current = false
    const target = displayScaleRef.current
    if (Math.abs(target - readerScaleRef.current) < 0.0001) {
      return
    }
    readerScaleRef.current = target
    renderSchedulerRef.current?.cancelAll()
    if (renderIdleTimerRef.current !== undefined) {
      clearTimeout(renderIdleTimerRef.current)
      renderIdleTimerRef.current = undefined
    }
    idlePagesRef.current = []
    neededPagesRef.current.clear()
    const generation = ++renderEpochRef.current
    // Keep the stretched bitmap on screen; it is replaced as soon as the
    // higher/lower-resolution canvas is ready (no white flash, no blank page).
    // Before promoting it, drop all selectable old-geometry DOM.
    retargetPaintedFaces(target)
    window.requestAnimationFrame(() => {
      if (generation !== renderEpochRef.current) return
      updateVisiblePages()
    })
  }, [retargetPaintedFaces, updateVisiblePages])

  const applyZoom = React.useCallback(
    (next: number, anchorPoint?: { clientX: number; clientY: number }): void => {
      if (opened === undefined) return
      const zoom = clampZoom(next)
      zoomRef.current = zoom
      setZoomLabel(Math.round(zoom * 100))
      const target = computeScale(zoom)
      if (Math.abs(target - displayScaleRef.current) < 0.0005) return
      zoomAnchorRef.current = captureZoomAnchor(anchorPoint)
      zoomPreviewRef.current = true
      displayScaleRef.current = target
      setReaderScale(target)
      // No stale raster work competes with the drag/wheel preview.
      renderSchedulerRef.current?.cancelAll()
      if (renderIdleTimerRef.current !== undefined) {
        clearTimeout(renderIdleTimerRef.current)
        renderIdleTimerRef.current = undefined
      }
      idlePagesRef.current = []
      if (zoomCommitTimerRef.current !== undefined) clearTimeout(zoomCommitTimerRef.current)
      zoomCommitTimerRef.current = setTimeout(() => commitZoom(), ZOOM_SETTLE_MS)
    },
    [captureZoomAnchor, commitZoom, computeScale, opened],
  )

  /** Coalesce continuous wheel/slider input to one visual preview per frame. */
  const scheduleZoom = React.useCallback(
    (zoom: number, anchor?: { clientX: number; clientY: number }): void => {
      pendingZoomRef.current = { zoom, ...(anchor === undefined ? {} : { anchor }) }
      if (zoomRafRef.current !== 0) return
      zoomRafRef.current = window.requestAnimationFrame(() => {
        zoomRafRef.current = 0
        const pending = pendingZoomRef.current
        pendingZoomRef.current = undefined
        if (pending !== undefined) applyZoom(pending.zoom, pending.anchor)
      })
    },
    [applyZoom],
  )

  /**
   * Restore the material anchor after React has committed the new page widths.
   * Runs before paint, so there is no visible jump from the left/top edge.
   */
  React.useLayoutEffect(() => {
    const anchor = zoomAnchorRef.current
    if (anchor === undefined) return
    zoomAnchorRef.current = undefined
    const pane = readerPaneRef.current
    const root = focusReading ? readerSectionRef.current : pageRootRef.current
    const row = pageWrapperRefs.current.get(anchor.page)?.firstElementChild
    if (pane === null || root === null || !(row instanceof HTMLElement)) return
    const paneRect = pane.getBoundingClientRect()
    const rootRect = root.getBoundingClientRect()
    const rect = row.getBoundingClientRect()
    const target = anchoredScrollPosition({
      scrollLeft: pane.scrollLeft,
      scrollTop: root.scrollTop,
      rect,
      anchor,
      viewportLeft: paneRect.left,
      viewportTop: rootRect.top,
      maxScrollLeft: pane.scrollWidth - pane.clientWidth,
      maxScrollTop: root.scrollHeight - root.clientHeight,
    })
    pane.scrollLeft = target.scrollLeft
    root.scrollTop = target.scrollTop
  }, [focusReading, readerScale])

  // Browser-like Ctrl/Cmd+wheel zoom anchored at the pointer, plus Shift+wheel
  // horizontal scrolling when zoomed. Native non-passive listener is required
  // to stop Electron's own page zoom.
  React.useEffect(() => {
    if (opened === undefined) return
    const pane = readerPaneRef.current
    if (pane === null) return
    const onWheel = (event: WheelEvent): void => {
      lastReaderPointerRef.current = { clientX: event.clientX, clientY: event.clientY }
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault()
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 800 : 1
        const next = zoomFromWheel(zoomRef.current, event.deltaY * unit)
        if (Math.abs(next - zoomRef.current) > 0.0001) {
          scheduleZoom(next, { clientX: event.clientX, clientY: event.clientY })
        }
        return
      }
      const horizontalOverflow = pane.scrollWidth - pane.clientWidth > 1
      if (event.shiftKey && horizontalOverflow && event.deltaY !== 0) {
        event.preventDefault()
        const unit = event.deltaMode === 1 ? 24 : event.deltaMode === 2 ? pane.clientWidth : 1
        pane.scrollLeft += event.deltaY * unit
      }
    }
    pane.addEventListener('wheel', onWheel, { passive: false })
    return () => pane.removeEventListener('wheel', onWheel)
  }, [opened, scheduleZoom])

  // Keyboard zoom shortcuts and temporary Space-to-pan (Word/PDF reader norm).
  React.useEffect(() => {
    if (opened === undefined) return
    const isTypingTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false
      return target.isContentEditable || target.closest('input, textarea, select') !== null
    }
    const isInteractive = (target: EventTarget | null): boolean =>
      target instanceof HTMLElement &&
      (isTypingTarget(target) ||
        target.closest('button, a, [role="button"], [role="slider"]') !== null)
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.ctrlKey || event.metaKey) {
        if (isTypingTarget(event.target)) return
        if (event.key === '=' || event.key === '+') {
          event.preventDefault()
          applyZoom(nextZoomPreset(zoomRef.current, 1))
        } else if (event.key === '-') {
          event.preventDefault()
          applyZoom(nextZoomPreset(zoomRef.current, -1))
        } else if (event.key === '0') {
          event.preventDefault()
          applyZoom(1)
        }
        return
      }
      if (event.code === 'Space') {
        if (isInteractive(event.target)) return
        event.preventDefault()
        if (!spacePanRef.current) {
          spacePanRef.current = true
          setSpacePan(true)
        }
      }
    }
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.code !== 'Space' || !spacePanRef.current) return
      event.preventDefault()
      spacePanRef.current = false
      setSpacePan(false)
    }
    const resetSpace = (): void => {
      if (!spacePanRef.current) return
      spacePanRef.current = false
      setSpacePan(false)
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', resetSpace)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', resetSpace)
    }
  }, [applyZoom, opened])

  /** Hand-tool / Space / middle-button panning with pointer capture. */
  const onReaderPointerDown = React.useCallback(
    (event: React.PointerEvent<HTMLDivElement>): void => {
      if (opened === undefined) return
      const middle = event.button === 1
      const leftPan = event.button === 0 && (panMode || spacePan)
      if (!middle && !leftPan) return
      const pane = readerPaneRef.current
      const root = focusReading ? readerSectionRef.current : pageRootRef.current
      if (pane === null || root === null) return
      lastReaderPointerRef.current = { clientX: event.clientX, clientY: event.clientY }
      if (event.pointerType === 'mouse') event.preventDefault()
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        // Synthetic pointers may not support capture; drag still works while over the pane.
      }
      panDragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        scrollLeft: pane.scrollLeft,
        scrollTop: root.scrollTop,
      }
      panMovedRef.current = false
      setPanning(true)
    },
    [focusReading, opened, panMode, spacePan],
  )

  const onReaderPointerMove = React.useCallback(
    (event: React.PointerEvent<HTMLDivElement>): void => {
      lastReaderPointerRef.current = { clientX: event.clientX, clientY: event.clientY }
      const drag = panDragRef.current
      if (drag === null || drag.pointerId !== event.pointerId) return
      const dx = event.clientX - drag.startX
      const dy = event.clientY - drag.startY
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) panMovedRef.current = true
      if (panMovedRef.current) event.preventDefault()
      const pane = readerPaneRef.current
      if (pane === null) return
      const root = focusReading ? readerSectionRef.current : pageRootRef.current
      pane.scrollLeft = drag.scrollLeft - dx
      if (root !== null) root.scrollTop = drag.scrollTop - dy
    },
    [focusReading],
  )

  const finishReaderPan = React.useCallback((event?: React.PointerEvent<HTMLDivElement>): void => {
    const drag = panDragRef.current
    if (drag === null) return
    if (event !== undefined && event.pointerId !== drag.pointerId) return
    if (event !== undefined) {
      try {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId)
        }
      } catch {
        // capture may already be released by the browser
      }
    }
    panDragRef.current = null
    setPanning(false)
    window.setTimeout(() => {
      panMovedRef.current = false
    }, 0)
  }, [])

  const onReaderClickCapture = React.useCallback(
    (event: React.MouseEvent<HTMLDivElement>): void => {
      if (!panMovedRef.current) return
      event.preventDefault()
      event.stopPropagation()
      panMovedRef.current = false
    },
    [],
  )

  const jumpToSearchMatch = React.useCallback(
    async (
      matches: Array<{ page: number; ordinal: number; snippet: string }>,
      index: number,
      ticket: number,
    ) => {
      const match = matches[index]
      if (match === undefined) return
      if (!searchGenerationCurrent(searchNavigationRef.current, ticket)) return
      setSearchIndex(index)
      setSearchStatus(
        `第 ${index + 1}/${matches.length} 处 · 第 ${match.page} 页：${match.snippet.slice(0, 60)}`,
      )
      scrollToPage(match.page)
      const outcome = await renderPageNow(match.page)
      // A03: never let an older search jump paint or update status after a
      // newer search, a step, a clear, a citation jump or a paper switch.
      if (!searchGenerationCurrent(searchNavigationRef.current, ticket)) return
      if (outcome !== 'painted' || !renderedPagesRef.current.has(match.page)) {
        setSearchStatus(`第 ${match.page} 页仍在渲染或已切换页面，请再点一次跳转`)
        return
      }
      const overlay = pageOverlayRefs.current.get(match.page)
      const chunk = chunkRef.current
      const query = searchPaintRef.current.searchQuery.trim()
      if (overlay !== undefined && chunk?.paintSearchMatch !== undefined && query.length > 0) {
        chunk.paintSearchMatch(overlay, query, match.ordinal)
      }
    },
    [renderPageNow, scrollToPage],
  )

  /**
   * Jump to a verified citation and highlight its quote through the existing
   * search-match painter. The page is scrolled/rendered first even when the
   * highlight cannot be located; search or paint failures only degrade to
   * "jumped without highlight" plus a chat status hint. Unverified citations
   * never reach this path.
   */
  const jumpToCitation = React.useCallback(
    async (citation: EvidenceCitation): Promise<void> => {
      if (opened === undefined || citation.verified !== true) return
      const paperId = opened.record.id
      const expectedDocumentKey = expectedDocumentKeyFor(paperId)
      const page = citation.page
      if (!Number.isInteger(page) || page < 1 || page > opened.pageCount) {
        setChatStatus(`无法跳转：第 ${String(page)} 页不在本文范围内`)
        return
      }
      // A citation is a temporary annotation. It cancels any in-flight user
      // search and older citation jump while keeping the current search
      // text/results/selection untouched.
      const ticket = beginCitation(searchNavigationRef.current)
      if (citationReturnAnchorRef.current === null) {
        const anchor = captureReadingAnchor()
        const pane = focusReading ? readerSectionRef.current : pageRootRef.current
        if (anchor !== null && pane !== null) {
          citationReturnAnchorRef.current = {
            ...anchor,
            scrollTop: pane.scrollTop,
            searchStatus,
          }
        }
      }
      setCitationMark(undefined)
      const queries = citationSearchQueries(citation)
      scrollToPage(page)
      const outcome = await renderPageNow(page)
      if (
        !citationGenerationCurrent(searchNavigationRef.current, ticket) ||
        activePaperRef.current !== paperId
      ) {
        return
      }
      if (outcome !== 'painted' || !renderedPagesRef.current.has(page)) {
        setChatStatus(`已跳到第 ${page} 页，但该页尚未渲染完成；请稍候再点一次引用`)
        return
      }
      const overlay = pageOverlayRefs.current.get(page)
      const chunk = chunkRef.current
      if (overlay === undefined || chunk?.paintSearchMatch === undefined) {
        setChatStatus(`已跳到第 ${page} 页，但当前无法在该页高亮原文`)
        return
      }
      if (queries.length === 0) {
        setChatStatus(`已跳到第 ${page} 页（该引用未附带可定位的原文短句）`)
        return
      }
      for (const query of queries) {
        let hits: PinnedSearchHit[] | undefined
        try {
          hits = await rpc<PinnedSearchHit[]>('paper.search', {
            id: paperId,
            query,
            ...(expectedDocumentKey === undefined ? {} : { expectedDocumentKey }),
          })
        } catch (error) {
          if (
            !citationGenerationCurrent(searchNavigationRef.current, ticket) ||
            activePaperRef.current !== paperId
          ) {
            return
          }
          if (isDocumentChangedError(error)) {
            if (activePaperRef.current === paperId) leaveAfterDocumentChange(error)
            return
          }
          pushDebug(
            `citation.search 失败：${error instanceof Error ? error.message : String(error)}`,
          )
          continue
        }
        if (
          !citationGenerationCurrent(searchNavigationRef.current, ticket) ||
          activePaperRef.current !== paperId
        ) {
          return
        }
        if (
          hits !== undefined &&
          hits.some(
            (hit) => expectedDocumentKey !== undefined && hit.documentKey !== expectedDocumentKey,
          )
        ) {
          leaveAfterDocumentChange(documentChangedClientError())
          return
        }
        const match = pickCitationMatch(hits, page)
        if (match === undefined) continue
        // Paint immediately: React state updates are async. The citation mark
        // below lets later repaints (highlight edits, zoom, re-render) replay
        // this same orange quote highlight.
        const painted = chunk.paintSearchMatch(overlay, query, match.ordinal)
        if (painted <= 0) {
          pushDebug(`citation.paint 0：page=${page} ordinal=${match.ordinal}`)
          continue
        }
        setCitationMark({
          query,
          page,
          ordinal: match.ordinal,
          snippet: match.snippet,
        })
        setSearchStatus(`引文临时定位 · 第 ${page} 页 · 用户搜索已保留`)
        setChatStatus(`已跳到第 ${page} 页并高亮引文：${match.snippet.slice(0, 60)}`)
        return
      }
      if (!citationGenerationCurrent(searchNavigationRef.current, ticket)) return
      setChatStatus(`已跳到第 ${page} 页，但未能在该页定位到引文原文，未高亮`)
    },
    [
      captureReadingAnchor,
      expectedDocumentKeyFor,
      focusReading,
      leaveAfterDocumentChange,
      opened,
      pushDebug,
      renderPageNow,
      rpc,
      scrollToPage,
      searchStatus,
    ],
  )

  const returnFromCitation = React.useCallback(() => {
    beginCitationReturn(searchNavigationRef.current)
    setCitationMark(undefined)
    const saved = citationReturnAnchorRef.current
    citationReturnAnchorRef.current = null
    setSearchStatus(saved?.searchStatus ?? '')
    if (saved !== null) {
      const pane = focusReading ? readerSectionRef.current : pageRootRef.current
      if (pane !== null) pane.scrollTop = saved.scrollTop
    }
  }, [focusReading])

  /** Clear both the search input state and any orange match painted on rendered pages. */
  const clearSearch = React.useCallback(() => {
    beginUserSearch(searchNavigationRef.current)
    citationReturnAnchorRef.current = null
    setCitationMark(undefined)
    setSearchQuery('')
    setSearchMatches([])
    setSearchIndex(0)
    setSearchStatus('')
    for (const pageNumber of [...renderedPagesRef.current]) {
      const overlay = pageOverlayRefs.current.get(pageNumber)
      const page = pageDataRefs.current.get(pageNumber)
      if (overlay !== undefined && page !== undefined) paintPageHighlights(overlay, page)
    }
  }, [paintPageHighlights])

  React.useEffect(() => {
    if (opened !== undefined && searchQuery.length === 0) clearSearch()
  }, [clearSearch, opened, searchQuery])

  const runSearch = React.useCallback(async () => {
    if (opened === undefined) return
    const paperId = opened.record.id
    const openEpoch = openEpochRef.current
    if (!isOpenActive(paperId, openEpoch)) return
    const expectedDocumentKey = expectedDocumentKeyFor(paperId, openEpoch)
    // A user-initiated search supersedes temporary citation mode and any
    // earlier search navigation; its ticket gates status, results and paint.
    const ticket = beginUserSearch(searchNavigationRef.current)
    citationReturnAnchorRef.current = null
    setCitationMark(undefined)
    const query = searchQuery.trim()
    if (query.length === 0) {
      clearSearch()
      return
    }
    setSearchStatus('搜索中…')
    try {
      const hits = await rpc<PinnedSearchHit[]>('paper.search', {
        id: paperId,
        query,
        ...(expectedDocumentKey === undefined ? {} : { expectedDocumentKey }),
      })
      if (hits === undefined || !searchGenerationCurrent(searchNavigationRef.current, ticket))
        return
      if (
        hits.some(
          (hit) => expectedDocumentKey !== undefined && hit.documentKey !== expectedDocumentKey,
        )
      ) {
        if (isOpenActive(paperId, openEpoch)) leaveAfterDocumentChange(documentChangedClientError())
        return
      }
      const flat = hits.flatMap((hit) =>
        hit.occurrences.map((occurrence) => ({
          page: hit.page,
          ordinal: occurrence.ordinal,
          snippet: occurrence.snippet,
        })),
      )
      setSearchMatches(flat)
      if (flat.length === 0) {
        setSearchStatus(`没有找到「${query}」`)
        return
      }
      await jumpToSearchMatch(flat, 0, ticket)
    } catch (error) {
      if (!searchGenerationCurrent(searchNavigationRef.current, ticket)) return
      if (isDocumentChangedError(error)) {
        if (isOpenActive(paperId, openEpoch)) leaveAfterDocumentChange(error)
        return
      }
      setSearchStatus(`搜索失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }, [
    clearSearch,
    expectedDocumentKeyFor,
    isOpenActive,
    jumpToSearchMatch,
    leaveAfterDocumentChange,
    opened,
    rpc,
    searchQuery,
  ])

  const stepSearch = React.useCallback(
    (delta: number) => {
      if (searchMatches.length === 0) return
      const next = (searchIndex + delta + searchMatches.length) % searchMatches.length
      // Prev/next is an explicit user search action. It leaves temporary
      // citation mode (dropping its mark/return anchor and cancelling pending
      // citation work) before jumping within the preserved search results.
      const ticket = beginUserSearch(searchNavigationRef.current)
      citationReturnAnchorRef.current = null
      setCitationMark(undefined)
      void jumpToSearchMatch(searchMatches, next, ticket)
    },
    [jumpToSearchMatch, searchMatches, searchIndex],
  )

  React.useEffect(() => {
    for (const pageNumber of renderedPagesRef.current) repaintHighlightsOnly(pageNumber)
    // A03: repaint when the temporary citation mark OR the selected user search
    // match changes; the painter itself reads the latest state through the ref.
  }, [citationMark, repaintHighlightsOnly, searchIndex, searchMatches, searchQuery])

  // Track the reader pane width so the page can be refitted after window resizes.
  // R01: a width change (window resize, outer sidebar, viewport) is a layout
  // transition too. The ResizeObserver fires after reflow, so the pre-change
  // reading anchor comes from the cached position and is restored by the same
  // anchored transaction as the in-app toggles.
  React.useEffect(() => {
    const pane = readerPaneRef.current
    if (pane === null) return
    let lastWidth: number | undefined
    const observer = new ResizeObserver((entries) => {
      const width = Math.round(entries[0]?.contentRect.width ?? 0)
      if (lastWidth === undefined) {
        lastWidth = width
        setReaderPaneWidth(width)
        return
      }
      if (width === lastWidth) return
      lastWidth = width
      if (width > 0) beginObservedLayoutRestore()
      setReaderPaneWidth(width)
    })
    observer.observe(pane)
    return () => observer.disconnect()
  }, [beginObservedLayoutRestore, opened])

  // Measure the workbench panel while a paper is open. Focus mode uses it as a
  // full-panel overlay (keeping the DSH sidebar visible); the AI dock uses its
  // top edge so it starts below the desktop window chrome instead of at y=0.
  // The sidebar can be collapsed/expanded without a window resize, so observe
  // the panel itself instead of relying on `window.resize`.
  React.useLayoutEffect(() => {
    if (opened === undefined) {
      setFocusRect(undefined)
      return
    }
    const el = pageRootRef.current
    if (el === null) return
    const update = (): void => {
      const rect = el.getBoundingClientRect()
      setFocusRect({ left: rect.left, top: rect.top, width: rect.width, height: rect.height })
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    window.addEventListener('resize', update)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [opened])

  // R02: track the sticky reader bar's real height (it changes when the bar wraps
  // or the inline status row appears) so the notes overlay can always dock just
  // below it, at any scroll depth.
  React.useEffect(() => {
    const element = readerTopbarRef.current
    if (element === null) {
      setReaderTopbarHeight(0)
      return
    }
    const update = (): void => {
      const next = Math.ceil(element.getBoundingClientRect().height)
      setReaderTopbarHeight((current) => (current === next ? current : next))
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [opened])

  // R06: the notes/summary/highlights overlay is a real modal dialog. Move
  // focus into it on open, make the background inert, trap Tab/Shift+Tab and
  // return focus to the topbar trigger when it closes (×, Escape or unmount).
  const toolsVisible = toolsOpen && !(focusReading && opened !== undefined)
  const onToolsPanelKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>): void => {
      if (event.key !== 'Tab') return
      const panel = toolsPanelRef.current
      if (panel === null) return
      const focusables = [
        ...panel.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ].filter((element) => element.tabIndex >= 0 && element.getClientRects().length > 0)
      if (focusables.length === 0) {
        event.preventDefault()
        panel.focus({ preventScroll: true })
        return
      }
      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      const active = document.activeElement
      if (first === undefined || last === undefined) return
      if (event.shiftKey) {
        if (
          active === first ||
          active === panel ||
          !(active instanceof Node) ||
          !panel.contains(active)
        ) {
          event.preventDefault()
          last.focus({ preventScroll: true })
        }
      } else if (active === last || !(active instanceof Node) || !panel.contains(active)) {
        event.preventDefault()
        first.focus({ preventScroll: true })
      }
    },
    [],
  )
  React.useEffect(() => {
    if (!toolsVisible) return
    const panel = toolsPanelRef.current
    const section = readerSectionRef.current
    if (panel === null) return
    toolsFocusReturnRef.current = true
    if (!panel.contains(document.activeElement)) {
      const firstControl = panel.querySelector<HTMLElement>('[data-rd-tools-close]')
      ;(firstControl ?? panel).focus({ preventScroll: true })
    }
    const wrapper = panel.parentElement
    const madeInert: HTMLElement[] = []
    const makeInert = (element: Element): void => {
      if (!(element instanceof HTMLElement)) return
      if (element === wrapper || element === panel || element.contains(panel)) return
      element.setAttribute('inert', '')
      element.setAttribute('aria-hidden', 'true')
      madeInert.push(element)
    }
    if (section !== null) {
      for (const child of Array.from(section.children)) {
        if (child !== wrapper && child.getAttribute('data-rd-live-region') !== '1') makeInert(child)
      }
    }
    for (const selector of ['[data-rd-chat="1"]', '[data-rd-thumbs="1"]']) {
      const element = document.querySelector(selector)
      if (element !== null && element !== wrapper && !element.contains(panel)) {
        makeInert(element)
      }
    }
    return () => {
      for (const element of madeInert) {
        element.removeAttribute('inert')
        element.removeAttribute('aria-hidden')
      }
    }
  }, [toolsVisible])
  React.useEffect(() => {
    if (toolsVisible) return
    if (!toolsFocusReturnRef.current) return
    toolsFocusReturnRef.current = false
    const trigger = readerMenuTriggerRef.current
    if (trigger?.isConnected === true) trigger.focus({ preventScroll: true })
  }, [toolsVisible])
  // R06: transient highlight feedback is a non-blocking toast; fade it out after
  // a few seconds instead of leaving a stale message pinned over the text.
  React.useEffect(() => {
    if (highlightStatus === '') return
    const timer = window.setTimeout(() => setHighlightStatus(''), 8000)
    return () => window.clearTimeout(timer)
  }, [highlightStatus])

  // R05: thumbnails run through one bounded ThumbnailScheduler per open
  // generation. It starts at the current page and grows outward in small
  // batches; a page rendered once is never queued again automatically after it
  // leaves the 24-bitmap cache. Closing/switching cancels the generation, so an
  // in-flight batch is rejected and no further batch is issued.
  React.useEffect(() => {
    const chunk = chunkRef.current
    const bytes = pdfBytesRef.current
    if (
      !thumbsOpen ||
      opened === undefined ||
      !chunkReady ||
      chunk === undefined ||
      bytes === undefined
    ) {
      setThumbsLoading(false)
      setThumbsFailedCount(0)
      return
    }
    const scheduler = new ThumbnailScheduler<string>({
      totalPages: opened.pageCount,
      focusPage: currentPageRef.current,
    })
    thumbnailSchedulerRef.current = scheduler
    let disposed = false
    let running = false
    const kick = (): void => {
      if (disposed || running || thumbnailSchedulerRef.current !== scheduler) return
      running = true
      setThumbsLoading(true)
      void (async () => {
        try {
          for (;;) {
            const batch = scheduler.nextBatch()
            if (batch === undefined || disposed) return
            try {
              const rendered = await chunk.renderThumbnails({
                bytes,
                width: 150,
                pages: [...batch.pages],
              })
              const commit = scheduler.completeBatch(batch, rendered)
              if (disposed || !commit.accepted) return
              thumbsRef.current = { ...commit.retained }
              setThumbs(thumbsRef.current)
              setThumbsFailedCount(scheduler.stats().failed)
            } catch {
              const commit = scheduler.failBatch(batch)
              if (disposed || !commit.accepted) return
              // Only this batch is marked failed; keep going for the other pages.
              setThumbsFailedCount(scheduler.stats().failed)
            }
          }
        } finally {
          running = false
          if (!disposed) {
            setThumbsLoading(false)
            // A focus change may have re-armed pages while this loop was winding down.
            if (scheduler.stats().pending > 0 && scheduler.stats().inflight === 0) kick()
          }
        }
      })()
    }
    kickThumbnailsRef.current = kick
    kick()
    return () => {
      disposed = true
      if (kickThumbnailsRef.current === kick) kickThumbnailsRef.current = () => undefined
      if (thumbnailSchedulerRef.current === scheduler) thumbnailSchedulerRef.current = undefined
      scheduler.cancel()
    }
  }, [thumbsOpen, opened, chunkReady])

  // R05: refocusing re-arms the evicted/failed pages around the new page; wake the
  // loop if it had already finished its previous pass. The short debounce keeps a
  // fast scroll / smooth page jump from re-arming every window it passes through.
  React.useEffect(() => {
    const timer = window.setTimeout(() => {
      const scheduler = thumbnailSchedulerRef.current
      if (scheduler === undefined) return
      if (scheduler.setFocus(currentPage)) kickThumbnailsRef.current()
    }, 120)
    return () => window.clearTimeout(timer)
  }, [currentPage])

  const selectionBounds = React.useCallback(() => {
    // R06: bounds come from the live reader geometry (pane, sticky bar and any
    // visible overlay docks), never from a hard-coded 72 px topbar or just the
    // planned AI width. Follows the measured panel when the DSH sidebar shows.
    const viewportWidth = window.innerWidth
    const viewportHeight = window.innerHeight
    const pane = readerPaneRef.current?.getBoundingClientRect()
    const bar = readerTopbarRef.current?.getBoundingClientRect()
    const left = Math.max(8, pane !== undefined ? pane.left + 4 : 8)
    let right = Math.min(viewportWidth - 8, pane !== undefined ? pane.right - 4 : viewportWidth - 8)
    const top = Math.max(8, bar !== undefined ? bar.bottom + 4 : 72)
    const bottom = Math.max(top + 120, viewportHeight - 8)
    for (const selector of ['[data-rd-chat="1"]', '[data-rd-thumbs="1"]']) {
      const element = document.querySelector(selector)
      if (!(element instanceof HTMLElement)) continue
      const rect = element.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) continue
      // Only docks that actually intrude into the reading area narrow it.
      if (rect.left > left && rect.left < right) right = Math.max(left + 80, rect.left - 8)
    }
    return { left, right: Math.max(left + 80, right), top, bottom }
  }, [])

  const placeForSelection = React.useCallback(
    (rect: DOMRect | undefined): SelectionPopover['place'] => {
      if (rect !== undefined) {
        const fixed = placeTranslationPopover(rect, selectionBounds(), 300)
        return {
          kind: 'fixed',
          x: fixed.x,
          y: fixed.y,
          width: fixed.width,
          maxHeight: fixed.maxHeight,
        }
      }
      return { kind: 'fixed', x: 16, y: 80, width: 300 }
    },
    [selectionBounds],
  )

  /**
   * R06: keep fixed selection UI anchored to the live selection while it is
   * visible in the reading region; close it safely once its anchor scrolls
   * behind the sticky bar/out of view or under an overlay dock.
   */
  const selectionLayoutKey = [
    opened?.record.id ?? '',
    readerScale,
    inlineMode ? 'inline' : 'source',
    focusReading ? 'focus' : 'normal',
    readerTopbarHeight,
    readerLayout.reservedRight,
    chatOpen ? 'chat' : '',
    thumbsOpen ? 'thumbs' : '',
  ].join('|')
  const repositionSelectionOverlays = React.useCallback((): void => {
    void selectionLayoutKey
    const bounds = selectionBounds()
    if (selectionMenu !== undefined) {
      let live: DOMRect | undefined
      if (selectionMenu.source === 'pdf') {
        const overlay = pageOverlayRefs.current.get(selectionMenu.page)
        const info = overlay === undefined ? undefined : chunkRef.current?.selectionInfo?.(overlay)
        live = info?.rect ?? currentSelectionRect()
      } else {
        live = currentSelectionRect()
      }
      if (!selectionAnchorVisible(live, bounds)) {
        setSelectionMenu(undefined)
      } else {
        const toolbar = clampToolbarWithinBounds(
          placeSelectionToolbar(live, bounds),
          { width: 224, height: 44 },
          bounds,
        )
        setSelectionMenu((current) => {
          if (current === undefined) return current
          if (
            Math.abs(current.left - toolbar.left) < 0.5 &&
            Math.abs(current.top - toolbar.top) < 0.5 &&
            Math.abs(current.rect.left - live.left) < 0.5 &&
            Math.abs(current.rect.top - live.top) < 0.5 &&
            Math.abs(current.rect.width - live.width) < 0.5 &&
            Math.abs(current.rect.height - live.height) < 0.5
          ) {
            return current
          }
          return { ...current, left: toolbar.left, top: toolbar.top, rect: live }
        })
      }
    }
    if (popover !== undefined && popover.place?.kind === 'fixed') {
      let live = currentSelectionRect()
      if (live === undefined && popover.anchor !== undefined) {
        // The browser may collapse the DOM selection after the toolbar click;
        // follow the saved anchor through the reader's own scroll offset.
        const scroller =
          popover.anchor.scroller === 'focus' ? readerSectionRef.current : pageRootRef.current
        const delta = (scroller?.scrollTop ?? popover.anchor.scrollTop) - popover.anchor.scrollTop
        const base = popover.anchor.rect
        live = new DOMRect(base.x, base.y - delta, base.width, base.height)
      }
      if (live !== undefined) {
        if (!selectionAnchorVisible(live, bounds)) {
          closeSelectionPopover()
        } else {
          const next = placeTranslationPopover(live, bounds, popover.place.width)
          setPopover((current) => {
            if (current === undefined || current.place?.kind !== 'fixed') return current
            if (
              Math.abs(current.place.x - next.x) < 0.5 &&
              Math.abs(current.place.y - next.y) < 0.5 &&
              Math.abs((current.place.maxHeight ?? 0) - next.maxHeight) < 0.5 &&
              Math.abs(current.place.width - next.width) < 0.5
            ) {
              return current
            }
            return {
              ...current,
              place: {
                kind: 'fixed',
                x: next.x,
                y: next.y,
                width: next.width,
                maxHeight: next.maxHeight,
              },
            }
          })
        }
      }
    }
  }, [closeSelectionPopover, popover, selectionBounds, selectionLayoutKey, selectionMenu])

  const autoTranslate = React.useCallback(
    async (text: string, rect: DOMRect | undefined) => {
      const trimmed = text.trim()
      if (trimmed.length < 2) return
      const place = placeForSelection(rect)
      const anchor =
        rect === undefined
          ? undefined
          : {
              rect,
              scrollTop:
                (focusReading ? readerSectionRef.current : pageRootRef.current)?.scrollTop ?? 0,
              scroller: (focusReading ? 'focus' : 'page') as 'focus' | 'page',
            }
      // A new selection request invalidates the previous one both locally and
      // at the transport layer. Its late reply is rejected by requestSeq.
      selectionAbortRef.current?.abort()
      const controller = new AbortController()
      selectionAbortRef.current = controller
      const signal = controller.signal
      const requestSeq = ++popoverRequestSeqRef.current
      const current = (): boolean => requestSeq === popoverRequestSeqRef.current
      const diagOn = diagnostics.isEnabled
      const requestId = diagOn ? newDiagnosticRequestId() : undefined
      const startedAt = diagOn ? Date.now() : 0
      const report = (data: Record<string, unknown>): void => {
        if (!diagOn || requestId === undefined) return
        diagnostics.report('selection-attempt', {
          requestId,
          elapsedMs: Date.now() - startedAt,
          ...data,
        })
      }
      if (diagOn) report({ stage: 'click', chars: trimmed.length })
      let timedOut = false
      const timeoutId = setTimeout(() => {
        timedOut = true
        controller.abort(new DOMException('翻译超时', 'TimeoutError'))
      }, SELECTION_TRANSLATE_TIMEOUT_MS)
      const fail = (message: string): void => {
        setPopover((current) =>
          current === undefined
            ? current
            : { ...current, body: `翻译失败：${message}`, retry: { text: trimmed, rect } },
        )
        report({ stage: 'selection-end', status: 'failed' })
      }
      try {
        // Single words are answered by the bundled offline dictionary: no model call.
        if (isWordLikeSelection(trimmed)) {
          setPopover({
            text: trimmed,
            body: '查词中…',
            place,
            ...(anchor === undefined ? {} : { anchor }),
          })
          try {
            const hit = await rpc<{
              layer: string
              entry: { zh: string; oneLine: string }
            } | null>(
              'lookup.term',
              {
                term: trimmed,
                localOnly: true,
                ...(requestId === undefined ? {} : { requestId }),
              },
              { signal },
            )
            if (!current()) {
              report({ stage: 'selection-end', status: 'cancelled' })
              return
            }
            if (timedOut) {
              fail('翻译超时')
              return
            }
            if (hit !== null && hit !== undefined && hit.layer !== 'model') {
              setPopover((current) =>
                current === undefined ? current : { ...current, body: hit.entry.zh },
              )
              setReaderStatus(`词典命中（${hit.layer}）· 未调用模型`)
              report({
                stage: 'first-paint',
                status: 'offline-dictionary',
                chars: hit.entry.zh.length,
              })
              report({ stage: 'selection-end', status: 'ok', cacheHit: true })
              return
            }
          } catch {
            if (timedOut || signal.aborted) {
              if (current()) fail('翻译超时')
              return
            }
            // Transient dictionary failure: fall through to the model.
          }
        }

        if (!current()) {
          report({ stage: 'selection-end', status: 'cancelled' })
          return
        }
        if (timedOut) {
          fail('翻译超时')
          return
        }
        setPopover({
          text: trimmed,
          body: '翻译中…',
          place,
          ...(anchor === undefined ? {} : { anchor }),
        })
        try {
          const result = await rpc<{
            translation: string
            termsUsed: string[]
            glossaryViolations: string[]
            qualityIssues?: Array<{ message: string }>
            cached: boolean
          }>(
            'translate.selection',
            {
              text: trimmed,
              ...(activePaperRef.current === undefined ? {} : { paperId: activePaperRef.current }),
              ...(requestId === undefined ? {} : { requestId }),
            },
            { signal },
          )
          if (!current()) {
            report({ stage: 'selection-end', status: 'cancelled' })
            return
          }
          if (timedOut) {
            fail('翻译超时')
            return
          }
          if (result === undefined) {
            fail('RPC 无响应')
            return
          }
          setPopover((current) =>
            current === undefined ? current : { ...current, body: result.translation },
          )
          setReaderStatus(
            `已翻译${result.cached ? '（缓存命中）' : ''} · 术语 ${result.termsUsed.length} 个${
              result.glossaryViolations.length > 0
                ? ` · 未按规定译法：${result.glossaryViolations.join('、')}`
                : ''
            }${
              result.qualityIssues !== undefined && result.qualityIssues.length > 0
                ? ` · 有 ${result.qualityIssues.length} 项待核对`
                : ''
            }`,
          )
          report({ stage: 'first-paint', status: 'ok', chars: result.translation.length })
          report({
            stage: 'selection-end',
            status: 'ok',
            cacheHit: result.cached,
            chars: result.translation.length,
          })
        } catch (error) {
          if (!current()) {
            report({ stage: 'selection-end', status: 'cancelled' })
            return
          }
          const code = error instanceof ClientRpcError ? error.code : undefined
          const notice = fixedTranslationErrorNotice(code)
          if (notice !== undefined) {
            setPopover((current) =>
              current === undefined
                ? current
                : {
                    ...current,
                    body: `${notice.label}\n${notice.detail}`,
                    retry: undefined,
                  },
            )
            report({ stage: 'selection-end', status: 'failed', errorCode: code })
            return
          }
          fail(timedOut ? '翻译超时' : error instanceof Error ? error.message : String(error))
        }
      } finally {
        clearTimeout(timeoutId)
        if (selectionAbortRef.current === controller) selectionAbortRef.current = undefined
      }
    },
    [diagnostics, focusReading, placeForSelection, rpc],
  )

  // Dismiss the translation panel when clicking any blank area.
  React.useEffect(() => {
    if (popover === undefined) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof HTMLElement && target.closest('[data-rd-popover="1"]') !== null) return
      closeSelectionPopover()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [closeSelectionPopover, popover])

  React.useEffect(() => {
    if (!readerToolsOpen) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof HTMLElement && target.closest('[data-rd-reader-tools="1"]') !== null) {
        return
      }
      setReaderToolsOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [readerToolsOpen])

  const showSelectionMenu = React.useCallback(
    (selection: {
      text: string
      quote: string
      page: number
      rect: DOMRect
      start?: number
      end?: number
      zhQuote?: string
      zhBlockId?: string
      zhStart?: number
      zhEnd?: number
      source: 'pdf' | 'translation'
    }) => {
      // A fresh selection supersedes any in-flight lookup/translation and its
      // pending result; the old popover must not repaint over the new menu.
      closeSelectionPopover()
      // Chat open: selection becomes a quote chip instead of a toolbar (v2.1 spec).
      if (chatOpen) {
        setQuoteChip({
          text: selection.text.trim().slice(0, MAX_QUOTE_CHARS),
          page: selection.page,
          quoteText: selection.text.trim().slice(0, MAX_QUOTE_CHARS),
        })
        setSelectionMenu(undefined)
        return
      }
      const bounds = selectionBounds()
      const place = clampToolbarWithinBounds(
        placeSelectionToolbar(selection.rect, bounds),
        { width: 224, height: 44 },
        bounds,
      )
      // Same selection as a saved highlight → the toolbar offers "取消高亮".
      // Matching (offset overlap + token fallback) lives in highlight-match.ts.
      const existing =
        selection.source === 'translation'
          ? selection.zhBlockId === undefined || selection.zhQuote === undefined
            ? undefined
            : findMatchingZhHighlight(highlightsRef.current, {
                page: selection.page,
                blockId: selection.zhBlockId,
                quote: selection.zhQuote,
                ...(selection.zhStart === undefined ? {} : { start: selection.zhStart }),
                ...(selection.zhEnd === undefined ? {} : { end: selection.zhEnd }),
              })
          : findMatchingHighlight(highlightsRef.current, {
              page: selection.page,
              text: selection.quote,
              ...(selection.start === undefined ? {} : { start: selection.start }),
              ...(selection.end === undefined ? {} : { end: selection.end }),
            })
      setSelectionMenu({
        ...selection,
        left: place.left,
        top: place.top,
        ...(existing === undefined ? {} : { toggleId: existing.id }),
      })
    },
    [chatOpen, closeSelectionPopover, selectionBounds],
  )

  // R06: the PDF face is CSS-scaled during a zoom preview and layout toggles
  // (inline mode, focus mode, docks, topbar wrap) move the live selection and
  // sticky bar. Re-anchor the fixed toolbar (and translation card) from the
  // live rect after every layout commit, and follow scroll/resize through rAF.
  React.useLayoutEffect(() => {
    if (selectionMenu === undefined && popover === undefined) return
    repositionSelectionOverlays()
  }, [popover, repositionSelectionOverlays, selectionMenu])

  React.useEffect(() => {
    if (selectionMenu === undefined && popover === undefined) return
    let frame = 0
    const schedule = (): void => {
      if (frame !== 0) return
      frame = window.requestAnimationFrame(() => {
        frame = 0
        repositionSelectionOverlays()
      })
    }
    document.addEventListener('scroll', schedule, true)
    window.addEventListener('resize', schedule)
    return () => {
      if (frame !== 0) window.cancelAnimationFrame(frame)
      document.removeEventListener('scroll', schedule, true)
      window.removeEventListener('resize', schedule)
    }
  }, [popover, repositionSelectionOverlays, selectionMenu])

  const openChatPanel = React.useCallback(
    (selection?: SelectionMenuState) => {
      // Keep the Chinese translation visible while asking AI.
      const current = selection ?? selectionMenu
      if (current !== undefined) {
        setQuoteChip({
          text: current.text.trim().slice(0, MAX_QUOTE_CHARS),
          page: current.page,
          quoteText: current.text.trim().slice(0, MAX_QUOTE_CHARS),
        })
        setSelectionMenu(undefined)
      }
      updateChatDock(true)
      if (opened === undefined) return
      if (contextSummary === undefined || contextSummary.id !== opened.record.id) {
        void prepareChatContext(opened.record.id)
      }
    },
    [contextSummary, opened, prepareChatContext, selectionMenu, updateChatDock],
  )

  const sendChatQuestion = React.useCallback(
    async (rawText?: string) => {
      if (opened === undefined) return
      const question = (rawText ?? chatDraftRef.current).trim()
      if (question.length === 0 || chatPending || chatSubmittingRef.current) return
      const paperId = opened.record.id
      if (activePaperRef.current !== paperId) return
      const openEpoch = openEpochRef.current
      if (!isOpenActive(paperId, openEpoch)) return
      const expectedDocumentKey = expectedDocumentKeyFor(paperId, openEpoch)
      chatSubmittingRef.current = true
      chatConversationRef.current = true
      const generation = chatGenerationRef.current
      if (chatAbortRef.current === undefined || chatAbortRef.current.signal.aborted) {
        chatAbortRef.current = new AbortController()
      }
      const controller = chatAbortRef.current
      const isCurrent = (): boolean =>
        generation === chatGenerationRef.current &&
        openEpoch === openEpochRef.current &&
        activePaperRef.current === paperId
      const quote = quoteChip
      const displayContent =
        quote === undefined ? question : `引用 p.${quote.page}：${quote.text}\n\n${question}`
      const assistantId = `assistant-${chatGenerationRef.current}-${++chatMessageSeqRef.current}`
      const userId = `user-${chatGenerationRef.current}-${++chatMessageSeqRef.current}`
      setChatMessages((current) => [
        ...current,
        { role: 'user', content: displayContent, messageId: userId, status: 'completed', paperId },
        {
          role: 'assistant',
          content: '',
          messageId: assistantId,
          status: 'streaming',
          paperId,
        },
      ])
      chatComposerRef.current?.clearDraft()
      chatDraftRef.current = ''
      setQuoteChip(undefined)
      setChatPending(true)
      setChatStatus('助教思考中…')
      const updateAssistant = (patch: {
        content: string
        citations?: ChatAnswer['citations']
        mode?: ChatMode
        status?: AssistantMessageStatus
        error?: string
      }) => {
        if (!isCurrent()) return
        setChatMessages((current) =>
          current.map((message, index) =>
            message.messageId === assistantId ? { ...message, ...patch } : message,
          ),
        )
      }
      try {
        const history = chatMessages
          .filter((message) => message.role === 'user' || message.status === 'completed')
          .slice(-6)
          .map((message) => ({
            role: message.role,
            content: message.content,
          }))
        const job = await rpc<{ jobId: string }>('chat.start', {
          id: paperId,
          question,
          mode: chatMode,
          ...(expectedDocumentKey === undefined ? {} : { expectedDocumentKey }),
          ...(quote === undefined
            ? {}
            : { quoteText: quote.quoteText ?? quote.text, quotePage: quote.page }),
          ...(history.length === 0 ? {} : { history }),
        })
        if (!isCurrent()) {
          // The paper changed (or the user stopped) while chat.start was in
          // flight. The Host job now exists but we never polled it; cancel it.
          if (job !== undefined) cancelHostChatJob(job.jobId)
          return
        }
        if (job === undefined) throw new Error('无法创建问答任务')
        chatJobIdRef.current = job.jobId
        let streamed = ''
        let terminal = false
        for (let attempt = 0; attempt < 900; attempt += 1) {
          await waitForChatPoll(400, controller.signal)
          if (!isCurrent() || controller.signal.aborted) return
          const status = await rpc<ChatJobStatus>('chat.poll', { jobId: job.jobId })
          if (!isCurrent() || controller.signal.aborted) return
          if (status === undefined) {
            terminal = true
            const message = '无法读取问答状态，请稍后重试。'
            updateAssistant({ content: streamed, status: 'failed', error: message })
            setChatStatus(message)
            break
          }
          if (status.text !== streamed) {
            streamed = status.text
            updateAssistant({
              content: streamed,
              status: 'streaming',
              ...(status.mode === undefined ? {} : { mode: status.mode }),
            })
            setChatStatus(
              `${status.mode === 'explain' ? '正在讲解' : '正在生成'}…（${streamed.length} 字符）`,
            )
          }
          const outcome = classifyChatPoll(status)
          if (outcome.kind === 'stream') continue
          terminal = true
          if (outcome.kind === 'failed') {
            updateAssistant({ content: streamed, status: 'failed', error: outcome.message })
            setChatStatus(outcome.message)
            pushDebug(outcome.message)
          } else {
            const answer = outcome.answer
            updateAssistant({
              content: answer.answer,
              citations: answer.citations,
              status: 'completed',
              ...(answer.mode === undefined ? {} : { mode: answer.mode }),
            })
            setChatStatus(formatAnswerStatus(answer))
            pushDebug(`chat.stream ok：${answer.citations.length} cites`)
          }
          break
        }
        if (!terminal && isCurrent()) {
          const message = '等待回答超时，未完成的回答不能保存为 AI 摘录；可以重试。'
          updateAssistant({ content: streamed, status: 'failed', error: message })
          setChatStatus(message)
        }
      } catch (error) {
        if (!isCurrent()) return
        if (isDocumentChangedError(error)) {
          leaveAfterDocumentChange(error)
          return
        }
        const message = `提问失败：${error instanceof Error ? error.message : String(error)}`
        updateAssistant({ content: '', status: 'failed', error: message })
        setChatStatus(message)
        pushDebug(message)
      } finally {
        if (generation === chatGenerationRef.current) {
          chatSubmittingRef.current = false
          setChatPending(false)
          chatJobIdRef.current = undefined
          if (chatAbortRef.current === controller) chatAbortRef.current = undefined
        }
      }
    },
    [
      cancelHostChatJob,
      chatMessages,
      chatMode,
      chatPending,
      expectedDocumentKeyFor,
      isOpenActive,
      leaveAfterDocumentChange,
      opened,
      pushDebug,
      quoteChip,
      rpc,
    ],
  )

  /** Stable bridge for the memoized composer: the latest sender stays behind a ref. */
  const sendChatQuestionRef = React.useRef(sendChatQuestion)
  sendChatQuestionRef.current = sendChatQuestion
  const submitChatDraft = React.useCallback((text: string): void => {
    void sendChatQuestionRef.current(text)
  }, [])

  /** R04: excerpt saving moved out of the message JSX so memoized items receive stable callbacks. */
  const saveAssistantExcerpt = React.useCallback(
    (message: ChatMessage, question: string): void => {
      const paperId = opened?.record.id
      if (
        paperId === undefined ||
        paperId !== message.paperId ||
        activePaperRef.current !== paperId ||
        message.status !== 'completed'
      ) {
        return
      }
      const openEpoch = openEpochRef.current
      if (!isOpenActive(paperId, openEpoch)) return
      const expectedDocumentKey = expectedDocumentKeyFor(paperId, openEpoch)
      if (question.trim() === '') {
        setChatStatus('找不到对应的问题，未保存 AI 摘录。')
        return
      }
      void rpc('aiExcerpt.save', {
        id: paperId,
        question,
        answer: message.content,
        messageId: message.messageId,
        mode: message.mode ?? 'explain',
        citations: message.citations ?? [],
        ...(expectedDocumentKey === undefined ? {} : { expectedDocumentKey }),
      })
        .then((saved) => {
          if (!isOpenActive(paperId, openEpoch)) return
          const result = saved as { created?: boolean } | undefined
          setChatStatus(
            result?.created === false
              ? '这条回答已经保存过，没有重复追加。'
              : '已由你主动保存到笔记的「AI 摘录」；不会混入论文原文或高亮。',
          )
        })
        .catch((error) => {
          if (!isOpenActive(paperId, openEpoch)) return
          if (isDocumentChangedError(error)) {
            leaveAfterDocumentChange(error)
            return
          }
          setChatStatus(
            `保存 AI 摘录失败：${error instanceof Error ? error.message : String(error)}`,
          )
        })
    },
    [expectedDocumentKeyFor, isOpenActive, leaveAfterDocumentChange, opened, rpc],
  )
  const saveAssistantExcerptRef = React.useRef(saveAssistantExcerpt)
  saveAssistantExcerptRef.current = saveAssistantExcerpt
  const handleSaveExcerpt = React.useCallback((message: ChatMessage, question: string): void => {
    saveAssistantExcerptRef.current(message, question)
  }, [])
  const jumpToCitationRef = React.useRef(jumpToCitation)
  jumpToCitationRef.current = jumpToCitation
  const handleJumpCitation = React.useCallback((citation: EvidenceCitation): void => {
    void jumpToCitationRef.current(citation)
  }, [])
  const jumpUnverifiedCitationPage = React.useCallback(
    (pageNumber: number): void => {
      if (opened === undefined) return
      if (pageNumber > opened.pageCount) {
        setChatStatus(`所标第 ${pageNumber} 页超出本文范围（共 ${opened.pageCount} 页）`)
        return
      }
      scrollToPage(pageNumber, true)
    },
    [opened, scrollToPage],
  )

  const stopChatGeneration = React.useCallback(() => {
    if (!chatPending) return
    chatGenerationRef.current += 1
    chatAbortRef.current?.abort()
    chatAbortRef.current = undefined
    chatSubmittingRef.current = false
    const jobId = chatJobIdRef.current
    chatJobIdRef.current = undefined
    setChatPending(false)
    setChatMessages((current) =>
      current.map((message) =>
        message.role === 'assistant' && message.status === 'streaming'
          ? {
              ...message,
              status: 'cancelled',
              error: '已停止生成。这份未完成的回答不能保存为 AI 摘录。',
            }
          : message,
      ),
    )
    setChatStatus('已停止生成。')
    if (jobId !== undefined) cancelHostChatJob(jobId)
  }, [cancelHostChatJob, chatPending])

  // Selecting text and choosing 问 AI opens the existing dock with the quote
  // attached; put the caret in its input so the reader can ask immediately.
  React.useEffect(() => {
    if (!chatOpen || quoteChip === undefined) return
    const input = chatInputRef.current
    if (input === null) return
    input.focus({ preventScroll: true })
    try {
      input.setSelectionRange(input.value.length, input.value.length)
    } catch {
      // focusing alone is enough if a browser rejects selection range writes
    }
  }, [chatOpen, quoteChip])

  const selectionTranslate = React.useCallback(() => {
    if (selectionMenu === undefined || selectionMenu.source === 'translation') return
    const { text, rect } = selectionMenu
    setSelectionMenu(undefined)
    void autoTranslate(text, rect)
  }, [autoTranslate, selectionMenu])

  const addHighlightFromSelection = React.useCallback(async () => {
    if (selectionMenu === undefined || opened === undefined) return
    const quote = selectionMenu.quote.trim()
    if (quote.length === 0) return
    const paperId = opened.record.id
    const openEpoch = openEpochRef.current
    if (!isOpenActive(paperId, openEpoch)) return
    const expectedDocumentKey = expectedDocumentKeyFor(paperId, openEpoch)
    const toggleId = selectionMenu.toggleId
    // Second click on the same sentence removes the existing highlight.
    if (toggleId !== undefined) {
      setHighlightStatus('正在取消高亮…')
      try {
        const list = await rpc<HighlightEntry[]>('highlight.remove', {
          id: paperId,
          highlightId: toggleId,
          ...(expectedDocumentKey === undefined ? {} : { expectedDocumentKey }),
        })
        if (list !== undefined) {
          if (!isOpenActive(paperId, openEpoch)) return
          highlightsRef.current = list
          setHighlights(list)
          const report = repaintHighlightsOnly(selectionMenu.page)
          const unresolved = report.ambiguous + report.missing
          setHighlightStatus(
            `已取消高亮（剩 ${list.length} 条）${unresolved > 0 ? ` · ${unresolved} 条未定位` : ''}`,
          )
          pushDebug(`highlight.toggle remove：${toggleId}，剩 ${list.length} 条`)
        }
      } catch (error) {
        if (!isOpenActive(paperId, openEpoch)) return
        if (isDocumentChangedError(error)) {
          leaveAfterDocumentChange(error)
          return
        }
        const message = `取消高亮失败：${error instanceof Error ? error.message : String(error)}`
        setHighlightStatus(message)
        pushDebug(message)
      } finally {
        if (isOpenActive(paperId, openEpoch)) setSelectionMenu(undefined)
      }
      return
    }
    setHighlightStatus('正在写入高亮…')
    try {
      const zhQuote = selectionMenu.zhQuote
      const zhBlockId = selectionMenu.zhBlockId
      const zhStart = selectionMenu.zhStart
      const zhEnd = selectionMenu.zhEnd
      const list = await rpc<HighlightEntry[]>('highlight.add', {
        id: paperId,
        quote,
        page: selectionMenu.page,
        ...(expectedDocumentKey === undefined ? {} : { expectedDocumentKey }),
        ...(selectionMenu.start === undefined || selectionMenu.end === undefined
          ? {}
          : { start: selectionMenu.start, end: selectionMenu.end }),
        ...(zhQuote === undefined ? {} : { zhQuote }),
        ...(zhBlockId === undefined ? {} : { zhBlockId }),
        ...(zhStart === undefined ? {} : { zhStart }),
        ...(zhEnd === undefined ? {} : { zhEnd }),
      })
      if (list !== undefined) {
        if (!isOpenActive(paperId, openEpoch)) return
        highlightsRef.current = list
        setHighlights(list)
        // T1: repaint the annotation layer only — no page re-render, no jump.
        const report = repaintHighlightsOnly(selectionMenu.page)
        const unresolved = report.ambiguous + report.missing
        setHighlightStatus(
          `已高亮（共 ${list.length} 条，已写入笔记）${unresolved > 0 ? ` · ${unresolved} 条未定位（重复引文）` : ''}`,
        )
        const stats = chunkRef.current?.pdfStats?.()
        pushDebug(
          `highlight.add ok：${list.length} 条（仅重绘批注层；pageRender=${stats?.pageRenders ?? '?'} docLoad=${stats?.documentLoads ?? '?'}）`,
        )
      }
    } catch (error) {
      if (!isOpenActive(paperId, openEpoch)) return
      if (isDocumentChangedError(error)) {
        leaveAfterDocumentChange(error)
        return
      }
      const message = `高亮失败：${error instanceof Error ? error.message : String(error)}`
      setHighlightStatus(message)
      pushDebug(message)
    } finally {
      if (isOpenActive(paperId, openEpoch)) setSelectionMenu(undefined)
    }
  }, [
    expectedDocumentKeyFor,
    isOpenActive,
    leaveAfterDocumentChange,
    opened,
    pushDebug,
    repaintHighlightsOnly,
    rpc,
    selectionMenu,
  ])

  const removeHighlightEntry = React.useCallback(
    async (highlightId: string) => {
      if (opened === undefined) return
      const paperId = opened.record.id
      const openEpoch = openEpochRef.current
      if (!isOpenActive(paperId, openEpoch)) return
      const expectedDocumentKey = expectedDocumentKeyFor(paperId, openEpoch)
      const highlightPage = highlightsRef.current.find((entry) => entry.id === highlightId)?.page
      setHighlightStatus('正在删除高亮…')
      try {
        const list = await rpc<HighlightEntry[]>('highlight.remove', {
          id: paperId,
          highlightId,
          ...(expectedDocumentKey === undefined ? {} : { expectedDocumentKey }),
        })
        if (list !== undefined) {
          if (!isOpenActive(paperId, openEpoch)) return
          highlightsRef.current = list
          setHighlights(list)
          const report = repaintHighlightsOnly(highlightPage ?? currentPageRef.current)
          const unresolved = report.ambiguous + report.missing
          setHighlightStatus(
            `已删除 1 条高亮（剩 ${list.length} 条）${unresolved > 0 ? ` · ${unresolved} 条未定位` : ''}`,
          )
        }
      } catch (error) {
        if (!isOpenActive(paperId, openEpoch)) return
        if (isDocumentChangedError(error)) {
          leaveAfterDocumentChange(error)
          return
        }
        setHighlightStatus(`删除失败：${error instanceof Error ? error.message : String(error)}`)
      }
    },
    [
      expectedDocumentKeyFor,
      isOpenActive,
      leaveAfterDocumentChange,
      opened,
      repaintHighlightsOnly,
      rpc,
    ],
  )

  // Dismiss the selection toolbar on outside click.
  React.useEffect(() => {
    if (selectionMenu === undefined) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof HTMLElement && target.closest('[data-rd-selection-menu="1"]') !== null)
        return
      setSelectionMenu(undefined)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [selectionMenu])

  // Esc closes only the topmost panel (selection menu → translation → preview →
  // page list → AI), so it never closes more than the user expects.
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (selectionMenu !== undefined) {
        setSelectionMenu(undefined)
        return
      }
      if (popover !== undefined) {
        closeSelectionPopover()
        return
      }
      if (notePreview !== undefined) {
        setNotePreview(undefined)
        return
      }
      if (thumbsOpen) {
        // R01: closing the in-flow thumbnail rail widens the reader again; keep
        // the anchored paragraph like the other layout toggles do.
        captureLayoutTransition()
        setThumbsOpen(false)
        return
      }
      if (readerMenuOpen) {
        setReaderMenuOpen(false)
        return
      }
      if (toolsOpen) {
        setToolsOpen(false)
        return
      }
      if (readerToolsOpen) {
        setReaderToolsOpen(false)
        return
      }
      if (chatOpen) {
        updateChatDock(false)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [
    chatOpen,
    captureLayoutTransition,
    closeSelectionPopover,
    notePreview,
    popover,
    readerMenuOpen,
    readerToolsOpen,
    selectionMenu,
    thumbsOpen,
    toolsOpen,
    updateChatDock,
  ])

  // Selection → small toolbar (高亮 / 翻译). Also covers double-click and keyboard
  // selections: mouseup alone fires before the browser finalises a dblclick range.
  // T4: one debounced entry for every selection gesture; a single character or
  // symbol is a valid selection.
  React.useEffect(() => {
    if (opened === undefined) return
    const onChange = () => {
      if (translateTimerRef.current !== undefined) clearTimeout(translateTimerRef.current)
      translateTimerRef.current = setTimeout(() => {
        const chunk = chunkRef.current
        if (chunk === undefined) return
        const selection = window.getSelection()
        if (selection === null || selection.rangeCount === 0) {
          setSelectionMenu(undefined)
          return
        }
        const range = selection.getRangeAt(0)
        const startNode =
          range.startContainer instanceof Element
            ? range.startContainer
            : range.startContainer.parentElement
        // Right-hand Chinese page: selection endpoints must belong to one
        // rendered translation block, so its id + local offsets are an exact
        // anchor. The paired English block remains the original-page anchor.
        const zhArticle = startNode?.closest<HTMLElement>('[data-rd-mirror-page]')
        if (zhArticle !== null && zhArticle !== undefined) {
          const zh = zhSelectionFromDom(selection, zhArticle)
          const sourceBlock =
            zh === undefined
              ? undefined
              : mirrorMemoCacheRef.current
                  .get(zh.page)
                  ?.model?.blocks.find((block) => block.id === zh.blockId)
          if (zh === undefined || sourceBlock === undefined || sourceBlock.text.trim() === '') {
            setSelectionMenu(undefined)
            setHighlightStatus(
              '暂不支持跨段或跨区域选择：请在同一段有效译文内选择文字后再高亮、翻译或提问。',
            )
            return
          }
          showSelectionMenu({
            text: zh.text,
            quote: sourceBlock.text,
            page: zh.page,
            rect: zh.rect,
            zhQuote: zh.text,
            zhBlockId: zh.blockId,
            zhStart: zh.start,
            zhEnd: zh.end,
            source: 'translation',
          })
          return
        }
        const pageEl = startNode?.closest<HTMLElement>('[data-rd-page]')
        const pageNumber = Number(pageEl?.dataset.rdPage ?? currentPageRef.current)
        const overlay = pageOverlayRefs.current.get(pageNumber)
        const info = overlay === undefined ? undefined : chunk.selectionInfo(overlay)
        if (info !== undefined && info.text.trim().length > 0) {
          showSelectionMenu({
            text: info.text,
            quote: info.text,
            page: pageNumber,
            rect: info.rect,
            start: info.start,
            end: info.end,
            source: 'pdf',
          })
          return
        }
        setSelectionMenu(undefined)
      }, 220)
    }
    document.addEventListener('selectionchange', onChange)
    return () => document.removeEventListener('selectionchange', onChange)
  }, [opened, showSelectionMenu])

  /**
   * E01: redo/retry are real user clicks too. Capture their origin in the event
   * handler (before React effects move the token) so the next MirrorPage
   * attempt reports click → request-start with the elapsed lead instead of a
   * synthetic zero elapsed at request time. Off diagnostics: no clock, no id.
   */
  const requestInlineRetry = React.useCallback(
    (pageNumber?: number) => {
      const page = pageNumber ?? currentPageRef.current
      if (diagnostics.isEnabled) {
        mirrorDiagRef.current.pendingClick = {
          at: Date.now(),
          page,
          epoch: openEpochRef.current,
        }
      }
      setInlineRetryTokens((current) => ({
        ...current,
        [page]: (current[page] ?? 0) + 1,
      }))
    },
    [diagnostics],
  )
  const requestInlineRedo = React.useCallback(
    (pageNumber?: number) => {
      const page = pageNumber ?? currentPageRef.current
      if (diagnostics.isEnabled) {
        mirrorDiagRef.current.pendingClick = {
          at: Date.now(),
          page,
          epoch: openEpochRef.current,
        }
      }
      setInlineForceTokens((current) => ({
        ...current,
        [page]: (current[page] ?? 0) + 1,
      }))
    },
    [diagnostics],
  )

  const renderInlineToolbar = (inFocus: boolean) => {
    if (!inlineMode) return null
    const status = inlineStatuses[currentPage]
    const model = inlineToolbarModel(status)
    return inlineStatusBar({
      inFocus,
      colors,
      currentPage,
      model,
      hasReferences: status?.hasReferences === true,
      includeReferences,
      readingSwitch: {
        visible: inlineMode && narrowInline,
        activeSide: inlineReadingSide,
        onChooseSide: chooseInlineReadingSide,
      },
      onStop: () =>
        setInlineCancelTokens((current) => ({
          ...current,
          [currentPage]: (current[currentPage] ?? 0) + 1,
        })),
      onToggleReferences: () => setIncludeReferences((value) => !value),
      onRetry: () => requestInlineRetry(currentPage),
      onRedo: () => requestInlineRedo(currentPage),
    })
  }
  const statusText =
    bridge.status === 'ok'
      ? t('bridge.ok')
      : bridge.status === 'loading'
        ? t('bridge.loading')
        : t('bridge.error')
  const bridgePing = bridge.status === 'ok' ? bridge.ping : undefined

  // T05: prefetch only the previous page's parsed table model for a translated
  // target page whose previous page is not mounted. This is local model
  // extraction for continuation link metadata: it creates no translation
  // session, sends no RPC and never auto-translates the previous page.
  React.useEffect(() => {
    if (!inlineMode || opened === undefined) return
    // Mirrors only exist when the translated face is actually shown.
    if (narrowInline && inlineReadingSide !== 'zh') return
    const paperId = opened.record.id
    const openEpoch = openEpochRef.current
    const bytes = pdfBytesRef.current
    const extract = chunkRef.current?.extractBilingualPage
    if (bytes === undefined || extract === undefined) return
    const documentKey = expectedDocumentKeyFor(paperId, openEpoch)
    const memoCache = mirrorMemoCacheRef.current
    const targets = new Set<number>([currentPage, ...renderedPagesRef.current])
    for (const target of targets) {
      if (target <= 1) continue
      const previous = target - 1
      // A rendered previous page already mounts its own MirrorPage and owns
      // attachment registration. Prefetch only a missing previous neighbor.
      if (renderedPagesRef.current.has(previous)) continue
      void prefetchTablePageAttachment(memoCache, {
        paperId,
        bytes,
        page: previous,
        ...(documentKey === undefined ? {} : { documentKey }),
        // Local table parsing only: attachMedia derives table regions/blocks
        // from the extracted page without media cropping or any translation.
        load: async () => attachMedia(await extract({ bytes, pageNumber: previous }), []),
        isCurrent: () =>
          isOpenActive(paperId, openEpoch) &&
          mirrorMemoCacheRef.current === memoCache &&
          pdfBytesRef.current === bytes &&
          expectedDocumentKeyFor(paperId, openEpoch) === documentKey,
      })
    }
  }, [
    chunkReady,
    currentPage,
    expectedDocumentKeyFor,
    inlineMode,
    inlineReadingSide,
    isOpenActive,
    narrowInline,
    opened,
    pagePaintVersions,
  ])

  /** Focus mode: full-viewport reader that hides everything except the paper. */
  const inFocus = focusReading && opened !== undefined
  /** Library has no duplicate global page title; the reader owns its title bar. */
  const inReading = opened !== undefined
  const inlineDocumentKey =
    opened === undefined
      ? undefined
      : expectedDocumentKeyFor(opened.record.id, openEpochRef.current)
  // R06: highlight actions, Chinese-highlight mismatches and cross-block
  // selection hints all surface in one viewport-pinned polite live region.
  const zhHighlightNoticeText = describeZhHighlightReports(zhHighlightReports)
  const liveNoticeText =
    highlightStatus.length === 0
      ? zhHighlightNoticeText
      : zhHighlightNoticeText.length === 0
        ? highlightStatus
        : `${highlightStatus} · ${zhHighlightNoticeText}`

  return h(
    'div',
    {
      ref: pageRootRef,
      'data-rd-scroll-root': 'page',
      'data-rd-view': inReading ? 'reader' : 'library',
      onScroll: opened !== undefined ? handleReaderScroll : undefined,
      style: {
        padding: '24px 28px 64px',
        width: '100%',
        maxWidth: 1600,
        margin: '0 auto',
        boxSizing: 'border-box',
        height: '100%',
        overflowY: 'auto',
        overflowX: 'hidden',
        color: colors.fg,
        fontFamily: 'inherit',
      },
    },
    globalError.length > 0
      ? h(
          'div',
          {
            style: {
              marginBottom: 12,
              padding: '8px 12px',
              borderRadius: 8,
              border: `1px solid ${colors.accent}`,
              color: colors.accent,
              fontSize: 13,
              display: 'flex',
              gap: 12,
              alignItems: 'flex-start',
            },
          },
          h('span', { style: { flex: 1, whiteSpace: 'pre-wrap' } }, globalError),
          h(
            'button',
            {
              type: 'button',
              onClick: () => setGlobalError(''),
              style: {
                border: 'none',
                background: 'transparent',
                color: colors.muted,
                cursor: 'pointer',
              },
            },
            '×',
          ),
        )
      : null,
    developerMode && debugLog.length > 0 && !inReading
      ? h(
          'details',
          {
            style: {
              marginBottom: 12,
              fontSize: 11,
              color: colors.muted,
              fontFamily: 'Consolas, monospace',
            },
          },
          h('summary', null, `调试日志（${debugLog.length}）`),
          ...debugLog.map((line, index) => h('div', { key: `${index}-${line}` }, line)),
        )
      : null,
    h(
      'section',
      {
        style: {
          // Normal users only see a visible message when the connection actually failed.
          // Healthy bridge internals are developer diagnostics, not library content.
          display: inReading || (!developerMode && bridge.status !== 'error') ? 'none' : 'block',
          border: `1px solid ${colors.border}`,
          borderRadius: 10,
          padding: '16px 20px',
          background: colors.surface,
          marginBottom: 24,
        },
      },
      h('h2', { style: { fontSize: 16, margin: '0 0 12px' } }, statusText),
      bridge.status === 'ok'
        ? h(
            'dl',
            {
              style: {
                display: 'grid',
                gridTemplateColumns: '120px 1fr',
                gap: '8px 16px',
                margin: 0,
              },
            },
            h('dt', { style: { color: colors.muted } }, t('field.dataRoot')),
            h('dd', { style: { margin: 0, wordBreak: 'break-all' } }, bridge.ping.dataRoot),
            h('dt', { style: { color: colors.muted } }, t('field.version')),
            h('dd', { style: { margin: 0 } }, bridge.ping.version),
            h('dt', { style: { color: colors.muted } }, t('field.time')),
            h('dd', { style: { margin: 0 } }, bridge.ping.time),
          )
        : h(
            'p',
            {
              style: {
                margin: 0,
                color: bridge.status === 'error' ? colors.accent : colors.muted,
              },
            },
            bridge.status === 'error' ? bridge.message : '…',
          ),
    ),
    opened === undefined
      ? h(LibraryWorkspace, {
          connection: props.connection,
          onOpen: (id: string, target?: { page: number; highlightId?: string }) => {
            void openPaper(id, target)
          },
          onOpenObsidian: (file: string) => {
            const anchor = document.createElement('a')
            anchor.href = `obsidian://open?path=${encodeURIComponent(file)}`
            anchor.click()
          },
          onImportFiles: (files: FileList | File[]) => importFiles(files),
          onImportPath: (targetPath: string) => importPaper(targetPath),
          onImportFolder: (targetFolder: string) => importFolder(targetFolder),
          importProgress,
        })
      : null,
    opened === undefined && readerStatus.length > 0
      ? h(
          'section',
          {
            style: {
              border: `1px solid ${colors.border}`,
              borderRadius: 10,
              padding: '12px 20px',
              marginBottom: 24,
              fontSize: 13,
              color: colors.muted,
            },
          },
          readerStatus,
        )
      : null,
    opened !== undefined
      ? h(
          'section',
          {
            ref: readerSectionRef,
            'data-rd-scroll-root': inFocus ? 'focus' : undefined,
            onScroll: inFocus ? handleReaderScroll : undefined,
            style: inFocus
              ? {
                  position: 'fixed',
                  left: focusRect?.left ?? 0,
                  top: focusRect?.top ?? 0,
                  width: (focusRect?.width ?? window.innerWidth) - readerLayout.reservedRight,
                  height: focusRect?.height ?? '100vh',
                  zIndex: 60,
                  margin: 0,
                  padding: '10px 24px 0',
                  borderRadius: 0,
                  border: 'none',
                  background: 'var(--dsw-alias-bg-base, #fff)',
                  overflowY: 'auto',
                  boxSizing: 'border-box',
                  transition: 'width 0.2s ease',
                }
              : {
                  border: `1px solid ${colors.border}`,
                  borderRadius: 10,
                  padding: '16px 20px',
                  marginBottom: 24,
                  scrollMarginTop: 12,
                  // Reserve room for the chat panel so the PDF refits instead of being covered.
                  marginRight: readerLayout.reservedRight,
                  transition: 'margin-right 0.2s ease',
                },
          },
          h(
            'div',
            {
              'data-rd-reader-topbar': inFocus ? 'focus' : 'reader',
              ref: readerTopbarRef,
              style: inFocus
                ? {
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                    marginBottom: 8,
                    flexWrap: 'wrap',
                    // Keep title / exit / ask-AI reachable while scrolling a long page.
                    position: 'sticky',
                    top: 0,
                    zIndex: 5,
                    padding: '6px 0 8px',
                    background: 'var(--dsw-alias-bg-base, #fff)',
                  }
                : {
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    margin: '0 -20px 6px',
                    padding: '8px 20px',
                    position: 'sticky',
                    top: 0,
                    // R03: the bar stays clickable above overlay AI/thumbnail drawers
                    // (65/66) and below selection UI (76) / self-test (80).
                    zIndex: 68,
                    background: 'var(--dsw-alias-bg-base, #fff)',
                    borderBottom: `1px solid ${colors.border}`,
                    flexWrap: 'wrap',
                  },
            },
            inFocus
              ? null
              : h(
                  'button',
                  {
                    type: 'button',
                    'data-rd-reader-back': '1',
                    onClick: () => {
                      const paperId = opened.record.id
                      const page = currentPageRef.current
                      const epoch = openEpochRef.current
                      const expectedDocumentKey = expectedDocumentKeyFor(paperId, epoch)
                      const baselineStatus = noteMetaRef.current?.status
                      const baselineLastPage = noteLastPageRef.current ?? null
                      if (lastPageTimerRef.current !== undefined) {
                        clearTimeout(lastPageTimerRef.current)
                        lastPageTimerRef.current = undefined
                      }
                      void (async () => {
                        try {
                          await rpc('paper.lastPage.set', {
                            id: paperId,
                            page,
                            ...(expectedDocumentKey === undefined ? {} : { expectedDocumentKey }),
                            ...(baselineStatus === undefined
                              ? {}
                              : {
                                  expectedStatus: baselineStatus,
                                  expectedLastPage: baselineLastPage,
                                }),
                          })
                        } catch (error) {
                          if (!isOpenActive(paperId, epoch)) return
                          if (isDocumentChangedError(error)) {
                            leaveAfterDocumentChange(error)
                            return
                          }
                          setReaderStatus(
                            `页码未保存：${error instanceof Error ? error.message : String(error)}。请重试返回，或先保持本页。`,
                          )
                          return
                        }
                        if (!isOpenActive(paperId, epoch)) return
                        // A04: leaving is a real close. Invalidate all pending
                        // reader work and best-effort cancel the Host chat job.
                        openEpochRef.current += 1
                        activePaperRef.current = undefined
                        resetPaperSessionUi()
                        setOpened(undefined)
                        currentPageDataRef.current = undefined
                        resumePageRef.current = null
                        openTargetRef.current = undefined
                        renderEpochRef.current += 1
                        renderSchedulerRef.current?.cancelAll()
                        if (renderIdleTimerRef.current !== undefined) {
                          clearTimeout(renderIdleTimerRef.current)
                          renderIdleTimerRef.current = undefined
                        }
                        idlePagesRef.current = []
                        pageRenderScaleRef.current.clear()
                        zoomPreviewRef.current = false
                        zoomAnchorRef.current = undefined
                        pendingZoomRef.current = undefined
                        if (zoomCommitTimerRef.current !== undefined) {
                          clearTimeout(zoomCommitTimerRef.current)
                          zoomCommitTimerRef.current = undefined
                        }
                        if (zoomRafRef.current !== 0) {
                          cancelAnimationFrame(zoomRafRef.current)
                          zoomRafRef.current = 0
                        }
                        lastReaderPointerRef.current = undefined
                        setPanMode(false)
                        spacePanRef.current = false
                        setSpacePan(false)
                        setPanning(false)
                        panDragRef.current = null
                        neededPagesRef.current.clear()
                        pageRequestTasksRef.current.clear()
                        for (const renderedPage of [...renderedPagesRef.current])
                          clearPageDom(renderedPage)
                        renderedPagesRef.current.clear()
                        setPageLinksByPage({})
                        setChunkReady(false)
                        setPageSizes([])
                        setInlineMode(false)
                        setInlineHeights({})
                        setInlineStatuses({})
                        setInlineForceTokens({})
                        setInlineRetryTokens({})
                        setTranslationGraphicsByPage({})
                        clearBilingualMemoCache(mirrorMemoCacheRef.current)
                        setPagePaintVersions({})
                        setThumbsOpen(false)
                        setThumbs({})
                        thumbsRef.current = {}
                        setReaderStatus('')
                        setSelectionMenu(undefined)
                        closeSelectionPopover()
                        setFocusReading(false)
                        pdfBytesRef.current = undefined
                        void chunkRef.current?.releaseDocument?.()
                      })()
                    },
                    style: {
                      padding: '3px 10px',
                      borderRadius: 6,
                      border: `1px solid ${colors.border}`,
                      background: 'transparent',
                      color: colors.muted,
                      cursor: 'pointer',
                      fontSize: 12,
                      whiteSpace: 'nowrap',
                      flexShrink: 0,
                    },
                  },
                  '← 论文库',
                ),
            h(
              'h2',
              {
                style: {
                  fontSize: inFocus ? 15 : 14,
                  margin: 0,
                  flex: '0 1 220px',
                  minWidth: 0,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  // Narrow readers keep every primary control on one line and
                  // rely on the library/notes for the full title.
                  display:
                    !inFocus && readerPaneWidth > 0 && readerPaneWidth < 1150 ? 'none' : undefined,
                },
              },
              `阅读：${opened.record.title}`,
            ),
            inFocus
              ? null
              : readerZoomControls({
                  colors,
                  currentPage,
                  pageCount: opened?.pageCount ?? 0,
                  thumbsOpen,
                  zoomLabel,
                  getZoom: () => zoomRef.current,
                  onToggleThumbs: toggleThumbsOpen,
                  onApplyZoom: applyZoom,
                  onScheduleZoom: scheduleZoom,
                }),
            inFocus
              ? null
              : h(
                  'button',
                  {
                    type: 'button',
                    onClick: () => updateFocusReading(!focusReading),
                    style: {
                      padding: '3px 10px',
                      borderRadius: 6,
                      border: `1px solid ${colors.border}`,
                      background: focusReading ? colors.accent : 'transparent',
                      color: focusReading ? '#fff' : colors.muted,
                      cursor: 'pointer',
                      fontSize: 12,
                      whiteSpace: 'nowrap',
                      flexShrink: 0,
                    },
                  },
                  focusReading ? '退出专注' : '专注阅读',
                ),
            inFocus
              ? h(
                  'button',
                  {
                    type: 'button',
                    onClick: () => updateFocusReading(false),
                    style: {
                      padding: '3px 10px',
                      borderRadius: 6,
                      border: `1px solid ${colors.border}`,
                      background: 'transparent',
                      color: colors.muted,
                      cursor: 'pointer',
                      fontSize: 12,
                      flexShrink: 0,
                      whiteSpace: 'nowrap',
                    },
                  },
                  '退出专注阅读',
                )
              : null,
            h(
              'button',
              {
                type: 'button',
                onClick: toggleInlineMode,
                title: inlineMode
                  ? '退出左右对照，只保留原始 PDF'
                  : '左侧原始 PDF，右侧原位中文译页',
                style: {
                  padding: '3px 12px',
                  borderRadius: 6,
                  border: `1px solid ${colors.border}`,
                  background: inlineMode ? colors.accent : 'transparent',
                  color: inlineMode ? '#fff' : colors.fg,
                  cursor: 'pointer',
                  fontSize: 12,
                  fontWeight: inlineMode ? 600 : 400,
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                },
              },
              inlineMode ? '退出对照' : '中英对照',
            ),
            inFocus
              ? null
              : inlineReadingSwitch({
                  visible: inlineMode && narrowInline,
                  placement: 'sticky',
                  activeSide: inlineReadingSide,
                  colors,
                  onChooseSide: chooseInlineReadingSide,
                }),
            h(
              'button',
              {
                type: 'button',
                onClick: () => {
                  if (chatOpen) {
                    updateChatDock(false)
                    return
                  }
                  openChatPanel()
                },
                style: {
                  padding: '3px 12px',
                  borderRadius: 6,
                  border: 'none',
                  background: chatOpen ? colors.accent : colors.fg,
                  color: '#fff',
                  cursor: 'pointer',
                  fontSize: 12,
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                },
              },
              chatOpen ? '关闭 AI' : '问 AI',
            ),
            inFocus
              ? null
              : h(
                  'div',
                  { ref: readerMenuRef, style: { position: 'relative', flexShrink: 0 } },
                  h(
                    'button',
                    {
                      type: 'button',
                      ref: readerMenuTriggerRef,
                      onClick: toggleReaderMenu,
                      'aria-haspopup': 'menu',
                      'aria-expanded': readerMenuOpen,
                      title: '笔记与摘要、只读笔记预览',
                      style: {
                        padding: '3px 12px',
                        borderRadius: 6,
                        border: `1px solid ${colors.border}`,
                        background: readerMenuOpen ? colors.surface : 'transparent',
                        color: colors.fg,
                        cursor: 'pointer',
                        fontSize: 12,
                        whiteSpace: 'nowrap',
                      },
                    },
                    `笔记与摘要 ${readerMenuOpen ? '▴' : '▾'}`,
                  ),
                  readerMenuOpen
                    ? h(
                        'div',
                        {
                          role: 'menu',
                          'aria-label': '笔记与摘要',
                          style: {
                            // R06: fixed + viewport-clamped (840×900 wrapped bar used
                            // to push the right-aligned menu 40 px off-screen).
                            position: 'fixed',
                            left: readerMenuPlacement?.left ?? 8,
                            top: readerMenuPlacement?.top ?? 8,
                            zIndex: 50,
                            minWidth: 188,
                            padding: 6,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 4,
                            background: '#fff',
                            border: `1px solid ${colors.border}`,
                            borderRadius: 8,
                            boxShadow: '0 8px 24px rgba(0, 0, 0, 0.14)',
                          },
                        },
                        h(
                          'button',
                          {
                            type: 'button',
                            role: 'menuitem',
                            onClick: () => {
                              setToolsOpen((value) => !value)
                              setReaderMenuOpen(false)
                            },
                            style: {
                              padding: '7px 10px',
                              borderRadius: 6,
                              border: 'none',
                              background: toolsOpen ? colors.surface : 'transparent',
                              color: colors.fg,
                              cursor: 'pointer',
                              fontSize: 12,
                              textAlign: 'left',
                              whiteSpace: 'nowrap',
                            },
                          },
                          toolsOpen ? '收起笔记与摘要' : '展开笔记与摘要',
                        ),
                        h(
                          'button',
                          {
                            type: 'button',
                            role: 'menuitem',
                            onClick: () => {
                              setReaderMenuOpen(false)
                              if (opened === undefined) return
                              const paperId = opened.record.id
                              const openEpoch = openEpochRef.current
                              if (!isOpenActive(paperId, openEpoch)) return
                              void rpc<string>('note.preview', { id: paperId })
                                .then((markdown) => {
                                  if (markdown !== undefined && isOpenActive(paperId, openEpoch)) {
                                    setNotePreview(markdown)
                                  }
                                })
                                .catch((error: unknown) => {
                                  if (!isOpenActive(paperId, openEpoch)) return
                                  setGlobalError(
                                    `预览笔记失败：${error instanceof Error ? error.message : String(error)}`,
                                  )
                                })
                            },
                            style: {
                              padding: '7px 10px',
                              borderRadius: 6,
                              border: 'none',
                              background: 'transparent',
                              color: colors.fg,
                              cursor: 'pointer',
                              fontSize: 12,
                              textAlign: 'left',
                              whiteSpace: 'nowrap',
                            },
                          },
                          '预览笔记（只读 Markdown）',
                        ),
                      )
                    : null,
                ),
            inlineMode
              ? h(
                  'div',
                  {
                    key: 'sticky-inline-toolbar',
                    'data-rd-sticky-inline': inFocus ? 'focus' : '1',
                    style: { flexBasis: '100%', minWidth: 0 },
                  },
                  renderInlineToolbar(inFocus),
                )
              : null,
          ),
          // R02: fixed one-line slots — page labels, progress hints and highlight
          // status text change while reading and must never change the height
          // above the pages (that would shift the text under the reader's eyes).
          h(
            'p',
            {
              'data-rd-reader-status': '1',
              title: readerStatus,
              style: {
                margin: '0 0 8px',
                fontSize: 13,
                color: colors.muted,
                display: inFocus ? 'none' : 'block',
                height: 20,
                lineHeight: '20px',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              },
            },
            readerStatus.length > 0 ? readerStatus : '\u00a0',
          ),
          // R06: replaces the in-flow status slot (which scrolled off-screen at
          // depth). A fixed polite live region below the sticky bar is visible
          // at any scroll position and never changes document height.
          liveNoticeText.length > 0
            ? h(
                'div',
                {
                  'data-rd-highlight-status': '1',
                  'data-rd-live-region': '1',
                  role: 'status',
                  'aria-live': 'polite',
                  'aria-atomic': 'true',
                  style: {
                    position: 'fixed',
                    left: Math.max(8, (focusRect?.left ?? 0) + 16),
                    top: readerTopbarDockTop,
                    zIndex: 72,
                    maxWidth: Math.max(
                      220,
                      (focusRect?.width ?? window.innerWidth) -
                        32 -
                        (chatOpen && !readerLayout.chatInFlow ? readerLayout.chatDockWidth : 0) -
                        (thumbsOpen && !readerLayout.thumbsInFlow ? 188 : 0),
                    ),
                    padding: '6px 10px',
                    borderRadius: 8,
                    border: `1px solid ${colors.border}`,
                    background: 'rgba(255, 255, 255, 0.97)',
                    boxShadow: '0 4px 14px rgba(15, 23, 42, 0.14)',
                    color: colors.fg,
                    fontSize: 12,
                    lineHeight: 1.5,
                    pointerEvents: 'none',
                    whiteSpace: 'normal',
                  },
                },
                liveNoticeText,
              )
            : null,
          h(
            'div',
            {
              style: {
                display: inFocus ? 'none' : 'flex',
                alignItems: 'center',
                gap: 10,
                marginBottom: 8,
                flexWrap: 'wrap',
                rowGap: 6,
                // R02: secondary search/hand controls. Page navigation, zoom,
                // 对照, AI and translation progress live in the sticky bar now;
                // only search and the hand tool remain in this quiet row.
                padding: '2px 2px 4px',
              },
            },
            chatPending
              ? h(
                  'button',
                  {
                    type: 'button',
                    'data-rd-chat-stop': '1',
                    onClick: () => stopChatGeneration(),
                    style: {
                      padding: '6px 10px',
                      borderRadius: 8,
                      border: `1px solid ${colors.border}`,
                      background: 'transparent',
                      color: colors.fg,
                      cursor: 'pointer',
                    },
                  },
                  '停止',
                )
              : null,
            h(
              'button',
              {
                type: 'button',
                'aria-pressed': panMode,
                onClick: () => setPanMode((value) => !value),
                title: '抓手拖动模式：开启后按住页面左键拖动；也可随时按住空格或用鼠标中键临时拖动',
                style: {
                  padding: '3px 9px',
                  borderRadius: 6,
                  border: `1px solid ${panMode ? colors.accent : colors.border}`,
                  background: panMode ? colors.accent : 'transparent',
                  color: panMode ? '#fff' : colors.fg,
                  cursor: 'pointer',
                  fontSize: 12,
                },
              },
              '✋ 抓手',
            ),
            h('span', { style: { flex: 1 } }),
            h('input', {
              value: searchQuery,
              onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
                setSearchQuery(event.target.value),
              onCompositionStart: () => {
                searchComposingRef.current = true
              },
              onCompositionEnd: () => {
                searchComposingRef.current = false
              },
              onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
                if (shouldSubmitOnEnter(event.nativeEvent, searchComposingRef.current)) {
                  event.preventDefault()
                  void runSearch()
                }
              },
              placeholder: '全文搜索…',
              style: {
                width: 150,
                padding: '3px 8px',
                borderRadius: 6,
                border: `1px solid ${colors.border}`,
                background: 'transparent',
                color: colors.fg,
                fontSize: 12,
              },
            }),
            h(
              'button',
              {
                type: 'button',
                onClick: () => {
                  void runSearch()
                },
                style: {
                  padding: '3px 10px',
                  borderRadius: 6,
                  border: `1px solid ${colors.border}`,
                  background: 'transparent',
                  color: colors.fg,
                  cursor: 'pointer',
                  fontSize: 12,
                },
              },
              '搜索',
            ),
            searchQuery.length > 0 || searchMatches.length > 0 || searchStatus.length > 0
              ? h(
                  'button',
                  {
                    type: 'button',
                    onClick: clearSearch,
                    title: '清除搜索词、结果与页面上的橙色定位高亮',
                    style: {
                      padding: '3px 9px',
                      borderRadius: 6,
                      border: `1px solid ${colors.border}`,
                      background: 'transparent',
                      color: colors.muted,
                      cursor: 'pointer',
                      fontSize: 12,
                    },
                  },
                  '清除',
                )
              : null,
            searchMatches.length > 0
              ? h(
                  'span',
                  { style: { display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 } },
                  h(
                    'button',
                    {
                      type: 'button',
                      onClick: () => stepSearch(-1),
                      style: {
                        padding: '2px 8px',
                        borderRadius: 6,
                        border: `1px solid ${colors.border}`,
                        background: 'transparent',
                        color: colors.fg,
                        cursor: 'pointer',
                        fontSize: 12,
                      },
                    },
                    '◀',
                  ),
                  h(
                    'span',
                    { style: { color: colors.muted } },
                    `${searchIndex + 1}/${searchMatches.length}`,
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      onClick: () => stepSearch(1),
                      style: {
                        padding: '2px 8px',
                        borderRadius: 6,
                        border: `1px solid ${colors.border}`,
                        background: 'transparent',
                        color: colors.fg,
                        cursor: 'pointer',
                        fontSize: 12,
                      },
                    },
                    '▶',
                  ),
                )
              : null,
            citationMark !== undefined
              ? h(
                  'button',
                  {
                    type: 'button',
                    'data-rd-return-from-citation': '1',
                    onClick: returnFromCitation,
                    style: {
                      padding: '2px 8px',
                      borderRadius: 6,
                      border: `1px solid ${colors.border}`,
                      background: 'transparent',
                      color: colors.fg,
                      cursor: 'pointer',
                      fontSize: 12,
                    },
                  },
                  searchQuery.trim().length > 0 ? '返回搜索' : '返回引文前位置',
                )
              : null,
            searchStatus.length > 0
              ? h(
                  'span',
                  {
                    style: {
                      fontSize: 12,
                      color: colors.muted,
                      maxWidth: 360,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    },
                  },
                  searchStatus,
                )
              : null,
          ),
          toolsOpen && !inFocus
            ? h(
                'div',
                {
                  'data-rd-tools-panel': '1',
                  style: {
                    position: 'sticky',
                    top: readerTopbarHeight + 4,
                    height: 0,
                    // R06 review: the modal notes dialog sits above the pinned
                    // highlight/toast live region (72), selection UI (74/76)
                    // and docks so a persistent Chinese-highlight notice can
                    // never paint over its header; note preview/self-test (80)
                    // remain higher. The notice itself stays mounted and
                    // reappears unchanged once this modal closes.
                    zIndex: 78,
                    overflow: 'visible',
                  },
                },
                h(
                  'div',
                  {
                    role: 'dialog',
                    'aria-label': '笔记与摘要',
                    'aria-modal': 'true',
                    ref: toolsPanelRef,
                    tabIndex: -1,
                    onKeyDown: onToolsPanelKeyDown,
                    'data-rd-tools-panel-body': '1',
                    style: {
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      right: 0,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                      padding: '8px 10px 10px',
                      background: '#fff',
                      border: `1px solid ${colors.border}`,
                      borderRadius: 10,
                      boxShadow: '0 14px 36px rgba(15, 23, 42, 0.22)',
                      maxHeight: 'min(62vh, 560px)',
                      overflowY: 'auto',
                      boxSizing: 'border-box',
                      fontSize: 12,
                      outline: 'none',
                    },
                  },
                  h(
                    'div',
                    {
                      style: {
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        paddingBottom: 2,
                      },
                    },
                    h(
                      'span',
                      { style: { fontWeight: 600, fontSize: 13, color: colors.fg } },
                      '笔记与摘要',
                    ),
                    h(
                      'span',
                      { style: { fontSize: 11, color: colors.muted } },
                      '摘要 · 标签 · 高亮',
                    ),
                    h('span', { style: { flex: 1 } }),
                    h(
                      'button',
                      {
                        type: 'button',
                        'data-rd-tools-close': '1',
                        title: '收起笔记与摘要',
                        'aria-label': '收起笔记与摘要',
                        onClick: () => setToolsOpen(false),
                        style: {
                          border: `1px solid ${colors.border}`,
                          background: '#fff',
                          borderRadius: 6,
                          color: colors.fg,
                          cursor: 'pointer',
                          fontSize: 13,
                          lineHeight: 1,
                          padding: '4px 8px',
                        },
                      },
                      '×',
                    ),
                  ),
                  summary !== undefined
                    ? h(
                        'div',
                        {
                          style: {
                            display: inFocus ? 'none' : 'block',
                            marginBottom: 10,
                            padding: '8px 12px',
                            border: `1px solid ${colors.border}`,
                            borderRadius: 8,
                            background: 'rgba(255,214,0,0.06)',
                            fontSize: 12,
                          },
                        },
                        h(
                          'div',
                          {
                            style: {
                              display: 'flex',
                              alignItems: 'center',
                              gap: 8,
                              marginBottom: 4,
                            },
                          },
                          h('span', { style: { fontWeight: 600 } }, '摘要'),
                          h(
                            'span',
                            { style: { color: colors.muted } },
                            summary.state === 'ai'
                              ? 'AI 草稿'
                              : summary.state === 'edited'
                                ? '你已修改'
                                : '还没有摘要',
                          ),
                          h('span', { style: { flex: 1 } }),
                          summaryDraftId !== undefined && !summaryEditing
                            ? h(
                                React.Fragment,
                                null,
                                h(
                                  'button',
                                  {
                                    type: 'button',
                                    onClick: () => {
                                      void adoptSummaryDraft()
                                    },
                                    style: {
                                      padding: '2px 10px',
                                      borderRadius: 6,
                                      border: 'none',
                                      background: colors.accent,
                                      color: '#fff',
                                      cursor: 'pointer',
                                      fontSize: 12,
                                    },
                                  },
                                  '采用草稿',
                                ),
                                h(
                                  'button',
                                  {
                                    type: 'button',
                                    onClick: () => {
                                      setSummaryDraftId(undefined)
                                      summaryDraftIntentRef.current = undefined
                                      setSummaryStatus('已丢弃草稿，笔记未变化。')
                                      void refreshSummary(opened?.record.id ?? '')
                                    },
                                    style: {
                                      padding: '2px 10px',
                                      borderRadius: 6,
                                      border: `1px solid ${colors.border}`,
                                      background: 'transparent',
                                      color: colors.muted,
                                      cursor: 'pointer',
                                      fontSize: 12,
                                    },
                                  },
                                  '丢弃草稿',
                                ),
                              )
                            : null,
                          summaryEditing || summaryDraftId !== undefined
                            ? null
                            : h(
                                'button',
                                {
                                  type: 'button',
                                  onClick: () => {
                                    const paperId = opened?.record.id
                                    if (paperId === undefined || paperId !== activePaperRef.current)
                                      return
                                    const epoch = openEpochRef.current
                                    const expectedDocumentKey = expectedDocumentKeyFor(
                                      paperId,
                                      epoch,
                                    )
                                    if (
                                      !isPinnedSessionActive(paperId, epoch, expectedDocumentKey)
                                    ) {
                                      return
                                    }
                                    // For an empty summary the note body holds a helper placeholder, not user text.
                                    const text =
                                      summary.hasContent === false ||
                                      (summary.hasContent === undefined && summary.state === 'none')
                                        ? ''
                                        : summary.markdown
                                    const draft: SummaryEditDraft = {
                                      paperId,
                                      baseSignature: summary.signature ?? '',
                                      markdown: text,
                                      ...(summary.writeIntent === undefined
                                        ? {}
                                        : { writeIntent: summary.writeIntent }),
                                    }
                                    summaryEditRef.current = draft
                                    summaryDraftsRef.current.save(draft)
                                    setSummaryDraft(text)
                                    setSummaryDraftPaperId(undefined)
                                    setSummaryDraftId(undefined)
                                    setSummaryEditing(true)
                                    setSummaryStatus('')
                                  },
                                  style: {
                                    padding: '2px 10px',
                                    borderRadius: 6,
                                    border: `1px solid ${colors.border}`,
                                    background: 'transparent',
                                    color: colors.fg,
                                    cursor: 'pointer',
                                    fontSize: 12,
                                  },
                                },
                                '编辑',
                              ),
                          summaryEditing || summaryDraftId !== undefined
                            ? null
                            : h(
                                'button',
                                {
                                  type: 'button',
                                  onClick: () => {
                                    void generateSummaryForPaper()
                                  },
                                  disabled: summaryPending,
                                  style: {
                                    padding: '2px 10px',
                                    borderRadius: 6,
                                    border: `1px solid ${colors.border}`,
                                    background: 'transparent',
                                    color: colors.fg,
                                    cursor: summaryPending ? 'default' : 'pointer',
                                    fontSize: 12,
                                    opacity: summaryPending ? 0.6 : 1,
                                  },
                                },
                                summaryPending
                                  ? '生成中…'
                                  : summary.state === 'none'
                                    ? '生成摘要'
                                    : '重新生成',
                              ),
                        ),
                        summaryDraftPaperId !== undefined &&
                          summaryDraftPaperId === opened?.record.id &&
                          !summaryEditing &&
                          summaryDraftsRef.current.get(summaryDraftPaperId) !== undefined
                          ? h(
                              'div',
                              {
                                'data-rd-summary-draft': summaryDraftPaperId,
                                role: 'status',
                                style: {
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 8,
                                  marginBottom: 6,
                                  padding: '6px 8px',
                                  borderRadius: 6,
                                  background: '#fff8dd',
                                  color: '#6b4e00',
                                },
                              },
                              h('span', { style: { flex: 1 } }, '这篇论文有一份未保存的摘要草稿。'),
                              h(
                                'button',
                                {
                                  type: 'button',
                                  onClick: () => {
                                    const paperId = opened?.record.id
                                    if (paperId === undefined || paperId !== activePaperRef.current)
                                      return
                                    const draft = summaryDraftsRef.current.get(paperId)
                                    if (draft === undefined) return
                                    summaryEditRef.current = draft
                                    setSummaryDraft(draft.markdown)
                                    setSummaryDraftPaperId(undefined)
                                    setSummaryDraftId(undefined)
                                    setSummaryEditing(true)
                                    setSummaryStatus('已恢复草稿；保存前不会写入笔记。')
                                  },
                                  style: {
                                    padding: '2px 8px',
                                    borderRadius: 6,
                                    border: `1px solid ${colors.border}`,
                                    background: '#fff',
                                    cursor: 'pointer',
                                  },
                                },
                                '恢复草稿',
                              ),
                              h(
                                'button',
                                {
                                  type: 'button',
                                  onClick: () => {
                                    const paperId = opened?.record.id
                                    if (paperId === undefined || paperId !== activePaperRef.current)
                                      return
                                    summaryDraftsRef.current.discard(paperId)
                                    setSummaryDraftPaperId(undefined)
                                    setSummaryDraft('')
                                    setSummaryStatus('已丢弃未保存的摘要草稿，笔记未变化。')
                                  },
                                  style: {
                                    padding: '2px 8px',
                                    borderRadius: 6,
                                    border: `1px solid ${colors.border}`,
                                    background: 'transparent',
                                    cursor: 'pointer',
                                  },
                                },
                                '丢弃草稿',
                              ),
                            )
                          : null,
                        summaryEditing
                          ? h(
                              'div',
                              null,
                              h('textarea', {
                                value: summaryDraft,
                                onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => {
                                  const text = event.target.value
                                  setSummaryDraft(text)
                                  const edit = summaryEditRef.current
                                  if (edit === undefined) return
                                  summaryDraftsRef.current.update(edit.paperId, text)
                                  setSummaryDraftPaperId(edit.paperId)
                                },
                                rows: 10,
                                style: {
                                  width: '100%',
                                  boxSizing: 'border-box',
                                  fontFamily: 'inherit',
                                  fontSize: 12,
                                  padding: 8,
                                  borderRadius: 6,
                                  border: `1px solid ${colors.border}`,
                                },
                              }),
                              h(
                                'div',
                                { style: { display: 'flex', gap: 8, marginTop: 6 } },
                                h(
                                  'button',
                                  {
                                    type: 'button',
                                    onClick: () => {
                                      void saveSummaryEdit()
                                    },
                                    style: {
                                      padding: '2px 12px',
                                      borderRadius: 6,
                                      border: 'none',
                                      background: colors.accent,
                                      color: '#fff',
                                      cursor: 'pointer',
                                      fontSize: 12,
                                    },
                                  },
                                  '保存到笔记',
                                ),
                                h(
                                  'button',
                                  {
                                    type: 'button',
                                    onClick: () => {
                                      const edit = summaryEditRef.current
                                      if (edit !== undefined) {
                                        summaryDraftsRef.current.update(edit.paperId, summaryDraft)
                                        setSummaryDraftPaperId(edit.paperId)
                                      }
                                      summaryEditRef.current = undefined
                                      setSummaryEditing(false)
                                      setSummaryStatus('草稿已暂存，可稍后恢复或丢弃。')
                                    },
                                    style: {
                                      padding: '2px 10px',
                                      borderRadius: 6,
                                      border: `1px solid ${colors.border}`,
                                      background: 'transparent',
                                      color: colors.muted,
                                      cursor: 'pointer',
                                      fontSize: 12,
                                    },
                                  },
                                  '取消',
                                ),
                              ),
                            )
                          : h(
                              'div',
                              { className: 'rd-chat-md', style: { lineHeight: 1.8 } },
                              h(ReactMarkdown, { remarkPlugins: REMARK_PLUGINS }, summary.markdown),
                            ),
                        summaryStatus.length > 0
                          ? h(
                              'div',
                              { style: { marginTop: 4, color: colors.muted } },
                              summaryStatus,
                            )
                          : null,
                        summary.notice !== undefined &&
                          collapseWhitespace(summary.notice).length > 0 &&
                          !summaryStatus.includes(collapseWhitespace(summary.notice))
                          ? h(
                              'div',
                              { style: { marginTop: 4, color: colors.muted } },
                              collapseWhitespace(summary.notice),
                            )
                          : null,
                      )
                    : null,
                  noteMeta !== undefined
                    ? h(
                        'div',
                        {
                          style: {
                            display: inFocus ? 'none' : 'flex',
                            alignItems: 'center',
                            gap: 8,
                            marginBottom: 8,
                            fontSize: 12,
                            flexWrap: 'wrap',
                          },
                        },
                        h('span', { style: { color: colors.muted } }, '标签'),
                        h('input', {
                          value: tagsInput,
                          onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
                            setTagsInput(event.target.value),
                          placeholder: '逗号分隔，最多 5 个',
                          style: {
                            flex: '0 1 320px',
                            padding: '3px 8px',
                            borderRadius: 6,
                            border: `1px solid ${colors.border}`,
                            fontSize: 12,
                          },
                        }),
                        h('span', { style: { color: colors.muted } }, '状态'),
                        h(
                          'select',
                          {
                            value: metaStatusDraft ?? noteMeta.status,
                            onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
                              setMetaStatusDraft(event.target.value as NoteMeta['status']),
                            style: {
                              padding: '3px 6px',
                              borderRadius: 6,
                              border: `1px solid ${colors.border}`,
                              fontSize: 12,
                              background: 'transparent',
                              color: colors.fg,
                            },
                          },
                          ...(['待读', '在读', '已读'] as const).map((status) =>
                            h('option', { key: status, value: status }, status),
                          ),
                        ),
                        h(
                          'button',
                          {
                            type: 'button',
                            onClick: () => {
                              void saveNoteMeta()
                            },
                            style: {
                              padding: '3px 10px',
                              borderRadius: 6,
                              border: `1px solid ${colors.border}`,
                              background: 'transparent',
                              color: colors.fg,
                              cursor: 'pointer',
                              fontSize: 12,
                            },
                          },
                          '保存标签和状态',
                        ),
                        metaStatus.length > 0
                          ? h('span', { style: { color: colors.muted } }, metaStatus)
                          : null,
                      )
                    : null,
                  highlights.length > 0 || highlightStatus.length > 0
                    ? h(
                        'div',
                        {
                          style: {
                            marginBottom: 8,
                            fontSize: 12,
                            display: inFocus ? 'none' : 'block',
                          },
                        },
                        h(
                          'div',
                          {
                            style: {
                              display: 'flex',
                              alignItems: 'center',
                              gap: 8,
                              marginBottom: 4,
                            },
                          },
                          h(
                            'button',
                            {
                              type: 'button',
                              onClick: () => setShowHighlights((value) => !value),
                              style: {
                                padding: '2px 10px',
                                borderRadius: 6,
                                border: `1px solid ${colors.border}`,
                                background: 'transparent',
                                color: colors.fg,
                                cursor: 'pointer',
                                fontSize: 12,
                              },
                            },
                            `${showHighlights ? '收起' : '展开'}高亮`,
                          ),
                          h(
                            'span',
                            { style: { color: colors.muted } },
                            `共 ${highlights.length} 条`,
                          ),
                        ),
                        showHighlights && highlights.length > 0
                          ? h(
                              'ul',
                              {
                                style: {
                                  margin: 0,
                                  paddingLeft: 4,
                                  listStyle: 'none',
                                  lineHeight: 1.7,
                                },
                              },
                              ...highlights.map((highlight) =>
                                h(
                                  'li',
                                  { key: highlight.id, style: { marginBottom: 2 } },
                                  h(
                                    'span',
                                    { style: { color: colors.accent, marginRight: 6 } },
                                    `[p${highlight.page}]`,
                                  ),
                                  h(
                                    'button',
                                    {
                                      type: 'button',
                                      'data-rd-highlight-jump': highlight.id,
                                      onClick: () => {
                                        const paperId = opened.record.id
                                        const openEpoch = openEpochRef.current
                                        scrollToPage(highlight.page, true)
                                        setHighlightStatus(
                                          `已定位到第 ${highlight.page} 页的高亮：${(highlight.zhQuote ?? highlight.quote).slice(0, 24)}`,
                                        )
                                        if (highlight.zhBlockId === undefined) return
                                        const targetId = highlight.zhBlockId
                                        let attempts = 0
                                        const reveal = (): void => {
                                          if (!isOpenActive(paperId, openEpoch)) return
                                          // R06: only translated Chinese blocks of this page
                                          // count; never jump to an untranslated English source
                                          // block or a same-id block from another page.
                                          const pageBlocks = [
                                            ...document.querySelectorAll<HTMLElement>(
                                              `[data-rd-mirror-page="${highlight.page}"] [data-rd-zh="1"][data-rd-block]`,
                                            ),
                                          ]
                                          const target =
                                            pageBlocks.find(
                                              (element) => element.dataset.rdBlock === targetId,
                                            ) ??
                                            [
                                              ...document.querySelectorAll<HTMLElement>(
                                                '[data-rd-zh="1"][data-rd-block]',
                                              ),
                                            ].find(
                                              (element) => element.dataset.rdBlock === targetId,
                                            )
                                          if (target === undefined) {
                                            attempts += 1
                                            if (attempts < 24) window.setTimeout(reveal, 100)
                                            else
                                              setHighlightStatus(
                                                `已到第 ${highlight.page} 页，但未找到对应中文译文块（可能未开启对照、已重译或译文尚未完成）`,
                                              )
                                            return
                                          }
                                          const previousOutline = target.style.outline
                                          const previousOffset = target.style.outlineOffset
                                          target.style.outline = `2px solid ${colors.accent}`
                                          target.style.outlineOffset = '4px'
                                          target.scrollIntoView({
                                            block: 'center',
                                            behavior: 'smooth',
                                          })
                                          // While the modal notes dialog is open the page behind
                                          // it is inert: keep focus on the dialog's jump button
                                          // so Escape/× still return focus to the topbar trigger.
                                          if (!toolsOpen) {
                                            target.tabIndex = -1
                                            target.focus({ preventScroll: true })
                                          }
                                          window.setTimeout(() => {
                                            target.style.outline = previousOutline
                                            target.style.outlineOffset = previousOffset
                                          }, 1800)
                                        }
                                        window.setTimeout(reveal, 60)
                                      },
                                      title: '跳到该页',
                                      'aria-label': `跳到第 ${highlight.page} 页的高亮：${(highlight.zhQuote ?? highlight.quote).slice(0, 60)}`,
                                      style: {
                                        cursor: 'pointer',
                                        border: 'none',
                                        background: 'transparent',
                                        color: colors.accent,
                                        padding: 0,
                                        font: 'inherit',
                                        textAlign: 'left',
                                      },
                                    },
                                    (highlight.zhQuote ?? highlight.quote).slice(0, 60),
                                  ),
                                  h(
                                    'button',
                                    {
                                      type: 'button',
                                      onClick: () => {
                                        void removeHighlightEntry(highlight.id)
                                      },
                                      style: {
                                        marginLeft: 8,
                                        padding: '2px 10px',
                                        minWidth: 40,
                                        borderRadius: 4,
                                        border: `1px solid ${colors.border}`,
                                        background: 'transparent',
                                        color: colors.muted,
                                        cursor: 'pointer',
                                        fontSize: 11,
                                      },
                                    },
                                    '删除',
                                  ),
                                ),
                              ),
                            )
                          : null,
                      )
                    : null,
                ),
              )
            : null,
          h(
            'div',
            {
              ref: readerPaneRef,
              className: `rd-reader-pane${panning ? ' rd-reader-panning' : panMode || spacePan ? ' rd-reader-pan' : ''}`,
              'data-rd-inline-view-mode': inlineMode
                ? narrowInline
                  ? 'single'
                  : 'bilingual'
                : 'source',
              ...(narrowInline ? { 'data-rd-inline-side': inlineReadingSide } : {}),
              onScroll: handleReaderScroll,
              onPointerDown: onReaderPointerDown,
              onPointerMove: onReaderPointerMove,
              onPointerUp: finishReaderPan,
              onPointerCancel: finishReaderPan,
              onClickCapture: onReaderClickCapture,
              style: {
                position: 'relative',
                width: '100%',
                border: `1px solid ${colors.border}`,
                background: '#eef0f3',
                padding: '4px 0 12px',
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
                overflowX: 'auto',
                overflowY: 'hidden',
                overscrollBehaviorX: 'contain',
                cursor: panning ? 'grabbing' : panMode || spacePan ? 'grab' : undefined,
                userSelect: panning ? 'none' : undefined,
              },
            },
            ...Array.from({ length: opened.pageCount }, (_, index) => {
              const page = index + 1
              const size = pageSizeOf(page)
              const width = Math.max(80, Math.round(size.width * readerScale))
              const height = Math.max(100, Math.round(size.height * readerScale))
              // The outer slot always follows the target zoom. The generated
              // PDF face keeps its own local scale and is transformed as one
              // box (canvas + native text layer + highlights + links), so a
              // live browser selection scales together with its glyphs.
              const contentWidth = width
              const contentHeight = height
              const faceScale = pageRenderScaleRef.current.get(page) ?? readerScale
              const faceLayout = pdfFaceLayout({
                pageWidth: size.width,
                pageHeight: size.height,
                faceScale,
                targetWidth: width,
                targetHeight: height,
              })
              const rendered =
                renderedPagesRef.current.has(page) ||
                Boolean(pageCanvasRefs.current.get(page)?.dataset.painted)
              const inlineBytes = pdfBytesRef.current
              const inlineChunk = chunkRef.current
              const extractBilingual = inlineChunk?.extractBilingualPage
              const sourceCanvas = pageCanvasRefs.current.get(page)
              const twoColumns = inlineMode && !narrowInline
              const showTranslatedSide = inlineMode && (twoColumns || inlineReadingSide === 'zh')
              const hideSourceSide = narrowInline && inlineReadingSide === 'zh'
              const mirrorHeight = showTranslatedSide
                ? Math.max(contentHeight, inlineHeights[page] ?? contentHeight)
                : contentHeight
              const bilingualWidth = twoColumns ? contentWidth * 2 + 12 : contentWidth
              const translatedFace =
                showTranslatedSide &&
                rendered &&
                inlineBytes !== undefined &&
                extractBilingual !== undefined
                  ? h(
                      'div',
                      {
                        'data-rd-translated-page': page,
                        'data-rd-zh-pane': page,
                        style: {
                          position: 'absolute',
                          left: twoColumns ? contentWidth + 12 : 0,
                          top: 0,
                          width: contentWidth,
                        },
                      },
                      h(BilingualMirrorPage, {
                        key: `${opened.record.id}:${page}`,
                        paperId: opened.record.id,
                        page,
                        ...(inlineDocumentKey === undefined
                          ? {}
                          : { documentKey: inlineDocumentKey }),
                        active: page === currentPage,
                        bytes: inlineBytes,
                        displayWidth: contentWidth,
                        sourceWidth: size.width,
                        sourceHeight: size.height,
                        ...(sourceCanvas === undefined ? {} : { sourceCanvas }),
                        sourceRevision: pagePaintVersions[page] ?? 0,
                        highlights,
                        includeReferences,
                        forceToken: inlineForceTokens[page] ?? 0,
                        retryToken: inlineRetryTokens[page] ?? 0,
                        cancelToken: inlineCancelTokens[page] ?? 0,
                        ...(translationGraphicsByPage[page] === undefined
                          ? {}
                          : { graphics: translationGraphicsByPage[page] }),
                        rpc,
                        extract: diagnostics.isEnabled
                          ? extractMirrorWithDiagnostics
                          : extractBilingual,
                        onHeight: reportInlineHeight,
                        onStatus: reportInlineStatus,
                        onRetryRequested: requestInlineRetry,
                        onZhHighlightReport: reportZhHighlights,
                        memoCache: mirrorMemoCacheRef.current,
                        diagnostics: diagnostics.isEnabled ? mirrorDiagnostics : diagnostics,
                      }),
                    )
                  : null
              const links = pageLinksByPage[page] ?? []
              const rowHeight = mirrorHeight
              return h(
                'div',
                {
                  key: page,
                  'data-rd-page': page,
                  'data-rd-row-height': rowHeight,
                  'data-rd-inline-view': inlineMode
                    ? twoColumns
                      ? 'bilingual'
                      : inlineReadingSide === 'zh'
                        ? 'single-zh'
                        : 'single-source'
                    : 'source',
                  ref: pageRefSetter('wrapper', page),
                  style: { margin: '0 auto', width: bilingualWidth, flex: '0 0 auto' },
                },
                h(
                  'div',
                  {
                    style: {
                      position: 'relative',
                      width: bilingualWidth,
                      height: rowHeight,
                      flex: '0 0 auto',
                    },
                  },
                  h(
                    'div',
                    {
                      'data-rd-page-inner': page,
                      'data-rd-face-scale': faceScale,
                      'data-rd-face-transformed': faceLayout.transformed ? '1' : '0',
                      style: {
                        position: 'absolute',
                        left: 0,
                        top: 0,
                        width: faceLayout.width,
                        height: faceLayout.height,
                        transform: faceLayout.transformed
                          ? `scale(${faceLayout.scaleX}, ${faceLayout.scaleY})`
                          : undefined,
                        transformOrigin: '0 0',
                        background: '#fff',
                        boxShadow: '0 1px 4px rgba(0,0,0,0.18)',
                        display: hideSourceSide ? 'none' : undefined,
                      },
                      ref: pageRefSetter('inner', page),
                    },
                    h('canvas', {
                      'data-rd-canvas': page,
                      ref: pageRefSetter('canvas', page),
                      style: { display: 'block', width: '100%', height: '100%' },
                    }),
                    h('div', {
                      'data-rd-overlay': page,
                      ref: pageRefSetter('overlay', page),
                      style: {
                        position: 'absolute',
                        inset: 0,
                        overflow: 'hidden',
                      },
                    }),
                    rendered
                      ? null
                      : h(
                          'div',
                          {
                            style: {
                              position: 'absolute',
                              inset: 0,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              color: colors.muted,
                              fontSize: 12,
                              background: '#fafafa',
                              pointerEvents: 'none',
                            },
                          },
                          page === currentPage ? `第 ${page} 页 · 正在载入…` : `第 ${page} 页`,
                        ),
                    links.length > 0
                      ? h(
                          'div',
                          {
                            style: {
                              position: 'absolute',
                              inset: 0,
                              zIndex: 4,
                              pointerEvents: 'none',
                            },
                          },
                          ...links.map((link, linkIndex) =>
                            h('button', {
                              key: `${linkIndex}-${link.page ?? link.url ?? ''}`,
                              type: 'button',
                              className: 'rd-pdf-link',
                              title:
                                link.page === undefined
                                  ? `打开链接：${link.url ?? ''}`
                                  : `跳到第 ${link.page} 页`,
                              onClick: () => {
                                if (link.page !== undefined) {
                                  scrollToPage(link.page, true)
                                } else if (link.url !== undefined) {
                                  window.open(link.url, '_blank', 'noopener')
                                }
                              },
                              style: {
                                position: 'absolute',
                                left: link.x,
                                top: link.y,
                                width: link.width,
                                height: link.height,
                                padding: 0,
                                border: 'none',
                                borderRadius: 2,
                                background: 'transparent',
                                cursor: 'pointer',
                                pointerEvents: 'auto',
                              },
                            }),
                          ),
                        )
                      : null,
                  ),
                  translatedFace,
                ),
              )
            }),
            popover !== undefined && popover.place?.kind === 'page'
              ? h(
                  'div',
                  {
                    'data-rd-popover': '1',
                    style: {
                      position: 'absolute',
                      left: popover.place.x,
                      top: popover.place.y,
                      width: popover.place.width,
                      maxHeight: popover.place.maxHeight,
                      overflowY: 'auto',
                      zIndex: 20,
                      background: 'rgba(255,255,255,0.94)',
                      border: `1px solid ${colors.border}`,
                      borderRadius: 8,
                      padding: '8px 10px',
                      boxShadow: '0 4px 14px rgba(0,0,0,0.12)',
                      fontSize: 13,
                      lineHeight: 1.5,
                      color: colors.fg,
                    },
                  },
                  h(
                    'button',
                    {
                      type: 'button',
                      onClick: closeSelectionPopover,
                      style: {
                        position: 'absolute',
                        right: 4,
                        top: 2,
                        border: 'none',
                        background: 'transparent',
                        color: colors.muted,
                        cursor: 'pointer',
                        fontSize: 14,
                        lineHeight: 1,
                        padding: 2,
                      },
                    },
                    '×',
                  ),
                  h('div', { style: { whiteSpace: 'pre-wrap', paddingRight: 12 } }, popover.body),
                  popover.retry === undefined
                    ? null
                    : h(
                        'button',
                        {
                          type: 'button',
                          'data-rd-popover-retry': '1',
                          onClick: () => {
                            const retry = popover.retry
                            if (retry !== undefined) void autoTranslate(retry.text, retry.rect)
                          },
                          style: {
                            marginTop: 8,
                            padding: '3px 10px',
                            borderRadius: 6,
                            border: `1px solid ${colors.border}`,
                            background: 'transparent',
                            color: colors.fg,
                            cursor: 'pointer',
                            fontSize: 12,
                          },
                        },
                        '重试',
                      ),
                )
              : null,
          ),
          // Page navigation lives at the bottom of the page for every mode (T6).
          h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 16,
                padding: inFocus ? '14px 0 28px' : '10px 0 14px',
                fontSize: inFocus ? 14 : 13,
              },
            },
            h(
              'button',
              {
                type: 'button',
                disabled: currentPage <= 1,
                onClick: () => {
                  scrollToPage(currentPage - 1, true)
                },
                style: {
                  padding: '6px 18px',
                  borderRadius: 8,
                  border: `1px solid ${colors.border}`,
                  background: 'transparent',
                  color: colors.fg,
                  cursor: currentPage <= 1 ? 'default' : 'pointer',
                  opacity: currentPage <= 1 ? 0.4 : 1,
                },
              },
              '◀ 上一页',
            ),
            h(
              'button',
              {
                type: 'button',
                onClick: toggleThumbsOpen,
                title: '打开页面缩略图列表',
                style: {
                  padding: '5px 14px',
                  borderRadius: 8,
                  border: `1px solid ${colors.border}`,
                  background: thumbsOpen ? colors.surface : 'transparent',
                  color: colors.muted,
                  cursor: 'pointer',
                  minWidth: 120,
                  textAlign: 'center',
                  fontSize: 13,
                },
              },
              `第 ${currentPage} / ${opened.pageCount} 页 ${thumbsOpen ? '▴' : '▾'}`,
            ),
            h(
              'button',
              {
                type: 'button',
                disabled: currentPage >= opened.pageCount,
                onClick: () => {
                  scrollToPage(currentPage + 1, true)
                },
                style: {
                  padding: '6px 18px',
                  borderRadius: 8,
                  border: `1px solid ${colors.border}`,
                  background: 'transparent',
                  color: colors.fg,
                  cursor: currentPage >= opened.pageCount ? 'default' : 'pointer',
                  opacity: currentPage >= opened.pageCount ? 0.4 : 1,
                },
              },
              '下一页 ▶',
            ),
          ),
          developerMode
            ? h(
                'details',
                {
                  style: {
                    marginTop: 6,
                    fontSize: 11,
                    color: colors.muted,
                    fontFamily: 'Consolas, monospace',
                  },
                },
                h('summary', { style: { cursor: 'pointer' } }, '诊断'),
                h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: 8, margin: '6px 0' } },
                  h(
                    'button',
                    {
                      type: 'button',
                      disabled: selfTestRunning,
                      onClick: () => {
                        void runReaderSelfTest()
                      },
                      style: {
                        padding: '3px 10px',
                        borderRadius: 6,
                        border: `1px solid ${colors.border}`,
                        background: '#fff',
                        color: colors.fg,
                        cursor: selfTestRunning ? 'default' : 'pointer',
                        fontSize: 11,
                      },
                    },
                    selfTestRunning ? '界面自检中…' : '运行界面自检',
                  ),
                  h(
                    'span',
                    null,
                    selfTestResults.length > 0
                      ? `${selfTestResults.filter((line) => line.startsWith('✅')).length}/${selfTestResults.length} 通过`
                      : '不操作系统鼠标键盘，只触发页面内控件',
                  ),
                ),
                ...selfTestResults.map((line, index) =>
                  h(
                    'div',
                    {
                      key: `self-test-${index}-${line}`,
                      style: { color: line.startsWith('❌') ? '#b91c1c' : colors.muted },
                    },
                    line,
                  ),
                ),
                h('div', null, `数据目录：${bridgePing?.dataRoot ?? '(未连接)'}`),
                h(
                  'div',
                  null,
                  `插件 ${bridgePing?.version ?? '?'} · Host ${bridgePing?.time ?? '?'}`,
                ),
                h(
                  'div',
                  null,
                  `PDF pageRender=${chunkRef.current?.pdfStats?.().pageRenders ?? '?'} · documentLoad=${chunkRef.current?.pdfStats?.().documentLoads ?? '?'}`,
                ),
                readerStatus.length > 0 ? h('div', null, `阅读器：${readerStatus}`) : null,
                libraryStatus.length > 0 ? h('div', null, `论文库：${libraryStatus}`) : null,
                ...debugLog.map((line, index) => h('div', { key: `${index}-${line}` }, line)),
              )
            : null,
        )
      : null,
    thumbsOpen && opened !== undefined
      ? h(
          'aside',
          {
            'data-rd-thumbs': '1',
            style: {
              position: 'fixed',
              right: chatOpen ? readerLayout.chatDockWidth + 12 : 16,
              // R03: start below the measured sticky bar so the rail never sits over
              // the topbar controls at any wall/zoom width.
              top: readerTopbarDockTop,
              bottom: 16,
              width: 204,
              zIndex: 66,
              display: 'flex',
              flexDirection: 'column',
              background: '#fff',
              border: `1px solid ${colors.border}`,
              borderRadius: 12,
              boxShadow: '0 10px 30px rgba(0,0,0,0.18)',
              overflow: 'hidden',
              fontSize: 12,
            },
          },
          h(
            'div',
            {
              style: {
                padding: '8px 10px',
                borderBottom: `1px solid ${colors.border}`,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
              },
            },
            h('span', { style: { fontWeight: 600 } }, '页面'),
            h('span', { style: { color: colors.muted } }, `${currentPage} / ${opened.pageCount}`),
            thumbsLoading
              ? h('span', { style: { color: colors.muted, fontSize: 11 } }, '加载中…')
              : null,
            h('span', { style: { flex: 1 } }),
            h(
              'button',
              {
                type: 'button',
                'data-rd-thumbs-close': '1',
                title: '关闭页面缩略图',
                'aria-label': '关闭页面缩略图',
                onClick: () => {
                  captureLayoutTransition()
                  setThumbsOpen(false)
                },
                style: {
                  border: 'none',
                  background: 'transparent',
                  color: colors.muted,
                  cursor: 'pointer',
                  fontSize: 14,
                },
              },
              '×',
            ),
          ),
          h(
            'div',
            {
              style: {
                flex: 1,
                overflowY: 'auto',
                padding: 8,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              },
            },
            thumbsFailedCount > 0
              ? h(
                  'button',
                  {
                    type: 'button',
                    'data-rd-thumbs-retry': '1',
                    title: '只重新加载失败的缩略图；已成功加载的页不会重发',
                    onClick: () => {
                      const scheduler = thumbnailSchedulerRef.current
                      if (scheduler === undefined) return
                      scheduler.retryFailed()
                      setThumbsFailedCount(scheduler.stats().failed)
                      kickThumbnailsRef.current()
                    },
                    style: {
                      padding: '5px 8px',
                      borderRadius: 6,
                      border: `1px solid ${colors.border}`,
                      background: '#fff',
                      color: colors.accent,
                      cursor: 'pointer',
                      fontSize: 12,
                    },
                  },
                  `重试失败的 ${thumbsFailedCount} 页`,
                )
              : null,
            ...Array.from({ length: opened.pageCount }, (_, index) => index + 1).map((page) => {
              const scheduler = thumbnailSchedulerRef.current
              const failed = thumbs[page] === undefined && scheduler?.statusOf(page) === 'failed'
              return h(
                'div',
                {
                  key: page,
                  'data-rd-thumb-page': page,
                  'data-rd-thumb-state':
                    thumbs[page] !== undefined ? 'loaded' : failed ? 'failed' : 'pending',
                  onClick: () => {
                    const active = thumbnailSchedulerRef.current
                    if (thumbs[page] === undefined && active?.statusOf(page) === 'failed') {
                      if (active.requestPage(page)) {
                        setThumbsFailedCount(active.stats().failed)
                        kickThumbnailsRef.current()
                      }
                      return
                    }
                    scrollToPage(page, true)
                  },
                  title: failed ? `第 ${page} 页缩略图加载失败，点击重试` : `跳到第 ${page} 页`,
                  style: {
                    cursor: 'pointer',
                    borderRadius: 6,
                    padding: 2,
                    border:
                      page === currentPage
                        ? `2px solid ${colors.accent}`
                        : `1px solid ${colors.border}`,
                    background: '#fff',
                  },
                },
                thumbs[page] === undefined
                  ? h(
                      'div',
                      {
                        style: {
                          height: 180,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: failed ? '#b42318' : colors.muted,
                          background: 'rgba(127,127,127,0.06)',
                          borderRadius: 4,
                          fontSize: 12,
                        },
                      },
                      failed ? '加载失败 · 点击重试' : '…',
                    )
                  : h('img', {
                      src: thumbs[page],
                      alt: `第 ${page} 页`,
                      style: { width: '100%', display: 'block', borderRadius: 4 },
                    }),
                h(
                  'div',
                  {
                    style: {
                      textAlign: 'center',
                      fontSize: 11,
                      marginTop: 2,
                      color: page === currentPage ? colors.accent : colors.muted,
                      fontWeight: page === currentPage ? 600 : 400,
                    },
                  },
                  String(page),
                ),
              )
            }),
          ),
        )
      : null,
    notePreview !== undefined
      ? h(
          'div',
          {
            style: {
              position: 'fixed',
              inset: 0,
              zIndex: 80,
              background: 'rgba(0,0,0,0.35)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            },
            onClick: () => setNotePreview(undefined),
          },
          h(
            'div',
            {
              onClick: (event: React.MouseEvent) => event.stopPropagation(),
              style: {
                width: 'min(900px, 88vw)',
                maxHeight: '82vh',
                background: '#fff',
                borderRadius: 12,
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
                boxShadow: '0 20px 60px rgba(0,0,0,0.3)',
              },
            },
            h(
              'div',
              {
                style: {
                  padding: '10px 14px',
                  borderBottom: `1px solid ${colors.border}`,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                },
              },
              h('span', { style: { fontWeight: 600, fontSize: 14 } }, '笔记预览（只读 markdown）'),
              h('span', { style: { flex: 1 } }),
              h(
                'button',
                {
                  type: 'button',
                  onClick: () => setNotePreview(undefined),
                  style: {
                    border: 'none',
                    background: 'transparent',
                    color: colors.muted,
                    cursor: 'pointer',
                    fontSize: 16,
                  },
                },
                '×',
              ),
            ),
            h(
              'pre',
              {
                style: {
                  margin: 0,
                  padding: '12px 14px',
                  overflow: 'auto',
                  whiteSpace: 'pre-wrap',
                  fontSize: 12,
                  lineHeight: 1.7,
                  fontFamily: 'Consolas, monospace',
                },
              },
              notePreview,
            ),
          ),
        )
      : null,
    developerMode && selfTestResults.length > 0
      ? h(
          'div',
          {
            'data-rd-self-test': '1',
            style: {
              position: 'fixed',
              right: chatOpen ? readerLayout.chatDockWidth + 12 : 16,
              bottom: 16,
              zIndex: 80,
              width: 360,
              maxWidth: '42vw',
              maxHeight: '45vh',
              overflowY: 'auto',
              background: '#fff',
              border: `1px solid ${colors.border}`,
              borderRadius: 10,
              boxShadow: '0 10px 28px rgba(15,23,42,0.2)',
              padding: '10px 12px',
              fontSize: 11,
              lineHeight: 1.65,
            },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 } },
            h('strong', null, '界面自检结果'),
            h('span', { style: { color: colors.muted } }, 'Ctrl+Alt+Shift+D 可重跑'),
            h('span', { style: { flex: 1 } }),
            h(
              'button',
              {
                type: 'button',
                'aria-label': '关闭自检结果',
                onClick: () => setSelfTestResults([]),
                style: {
                  border: 'none',
                  background: 'transparent',
                  color: colors.muted,
                  cursor: 'pointer',
                  fontSize: 14,
                },
              },
              '×',
            ),
          ),
          ...selfTestResults.map((line, index) =>
            h(
              'div',
              {
                key: `self-test-toast-${index}-${line}`,
                style: { color: line.startsWith('❌') ? '#b91c1c' : colors.fg },
              },
              line,
            ),
          ),
        )
      : null,
    opened !== undefined
      ? h(ReaderScrollRail, {
          pane:
            scrollPane ??
            (focusReading
              ? (readerSectionRef.current ?? undefined)
              : (pageRootRef.current ?? undefined)),
          focus: focusReading,
          rightOffset: chatOpen
            ? readerLayout.chatDockWidth + 24
            : thumbsOpen
              ? READER_THUMB_RAIL_WIDTH + 12
              : 30,
        })
      : null,
    // Legacy floating bubble is kept only inside opt-in developer mode for the UI
    // self-test harness. Normal reading relies on the sticky toolbar / focus header.
    developerMode && opened !== undefined
      ? h(FloatingReaderTools, {
          visible: readerToolsVisible,
          open: readerToolsOpen,
          page: currentPage,
          pageCount: opened.pageCount,
          translateMode: inlineMode,
          chatOpen,
          rightOffset: chatOpen
            ? readerLayout.chatDockWidth + 34
            : thumbsOpen
              ? READER_THUMB_RAIL_WIDTH + 22
              : 26,
          reservedRight: readerLayout.reservedRight,
          resetKey: readerToolsResetKey,
          onToggle: () => setReaderToolsOpen((value) => !value),
          onJumpPage: (page: number) => scrollToPage(page, true),
          onToggleTranslate: toggleInlineMode,
          onAskAI: () => {
            if (chatOpen) {
              updateChatDock(false)
              return
            }
            openChatPanel()
          },
        })
      : null,
    chatOpen && opened !== undefined
      ? h(
          'div',
          {
            'data-rd-chat': '1',
            style: {
              position: 'fixed',
              right: 0,
              // R03: an in-flow dock is a real column beside the bar; an overlay
              // drawer starts below the measured sticky bar and lets every control
              // there stay visible and clickable.
              top: readerLayout.chatInFlow ? (focusRect?.top ?? 0) : readerTopbarDockTop,
              bottom: 0,
              width: readerLayout.chatDockWidth,
              zIndex: 65,
              display: 'flex',
              flexDirection: 'column',
              minHeight: 0,
              background: '#fff',
              border: 'none',
              borderLeft: `1px solid ${colors.border}`,
              borderRadius: 0,
              boxShadow: 'none',
              overflow: 'hidden',
              fontSize: 13,
            },
          },
          h(
            'div',
            {
              style: {
                padding: '10px 12px',
                borderBottom: `1px solid ${colors.border}`,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
              },
            },
            h(
              'div',
              { style: { flex: 1, minWidth: 0 } },
              h(
                'div',
                {
                  style: {
                    fontWeight: 600,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  },
                },
                opened.record.title,
              ),
              h(
                'div',
                { style: { fontSize: 11, color: colors.muted, marginTop: 2 } },
                chatStatus.length > 0 ? chatStatus : '打开论文后自动预读全文',
              ),
            ),
            h(
              'button',
              {
                type: 'button',
                onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => {
                  event.stopPropagation()
                },
                onClick: () => updateChatDock(false),
                'aria-label': '关闭 AI',
                title: '关闭 AI 侧栏',
                style: {
                  border: `1px solid ${colors.border}`,
                  background: '#fff',
                  color: colors.fg,
                  cursor: 'pointer',
                  fontSize: 12,
                  padding: '4px 9px',
                  borderRadius: 6,
                },
              },
              '关闭 AI',
            ),
          ),
          h(ChatMessageList, {
            messages: chatMessages,
            emptyText:
              chatMessages.length === 0
                ? contextSummary === undefined
                  ? '正在预读全文…'
                  : '可以问你读不懂的术语、方法和技术，例如「什么是 X」「这篇论文用了哪些技术」「为什么这样做有效」。讲解会结合这篇论文帮你理解，不要求引文；需要逐字原句或核对页码时，请切到「原文依据」。'
                : undefined,
            activePaperId: activePaperRef.current ?? '',
            colors,
            onJumpCitation: handleJumpCitation,
            onJumpUnverifiedPage: jumpUnverifiedCitationPage,
            onSaveExcerpt: handleSaveExcerpt,
          }),
          quoteChip !== undefined
            ? h(
                'div',
                {
                  style: {
                    padding: '6px 12px',
                    borderTop: `1px solid ${colors.border}`,
                    display: 'flex',
                    gap: 8,
                    alignItems: 'flex-start',
                  },
                },
                h(
                  'div',
                  {
                    style: {
                      flex: 1,
                      minWidth: 0,
                      maxHeight: 120,
                      overflowY: 'auto',
                      fontSize: 11,
                      color: colors.muted,
                      whiteSpace: 'pre-wrap',
                    },
                  },
                  `引用 p.${quoteChip.page}：${quoteChip.text}`,
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    onClick: () => setQuoteChip(undefined),
                    style: {
                      border: 'none',
                      background: 'transparent',
                      color: colors.muted,
                      cursor: 'pointer',
                      fontSize: 13,
                    },
                  },
                  '×',
                ),
              )
            : null,
          h(
            'div',
            {
              'data-rd-chat-modes': '1',
              role: 'group',
              'aria-label': '回答方式',
              style: {
                padding: '6px 12px',
                borderTop: `1px solid ${colors.border}`,
                display: 'flex',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 5,
                fontSize: 11,
                color: colors.muted,
              },
            },
            h('span', { style: { marginRight: 2 } }, '回答方式'),
            ...[
              {
                value: 'explain' as const,
                label: '讲解',
                title: '默认：结合论文把术语、方法和技术讲懂，用自己的话解释，不需要引文',
              },
              {
                value: 'evidence' as const,
                label: '原文依据',
                title: '查原句、页码或核对论文具体表述时用；保留逐字引文和原文定位',
              },
              {
                value: 'auto' as const,
                label: '自动',
                title: '概念、技术等学习问题用讲解；明确要原句、页码或核对论文表述时用原文依据',
              },
            ].map((option) =>
              h(
                'button',
                {
                  key: option.value,
                  type: 'button',
                  'aria-pressed': chatMode === option.value,
                  title: option.title,
                  onClick: () => setChatMode(option.value),
                  style: {
                    padding: '2px 8px',
                    borderRadius: 5,
                    border: `1px solid ${chatMode === option.value ? colors.accent : colors.border}`,
                    background: chatMode === option.value ? colors.accent : 'transparent',
                    color: chatMode === option.value ? '#fff' : colors.muted,
                    cursor: 'pointer',
                    fontSize: 11,
                    fontFamily: 'inherit',
                  },
                },
                option.label,
              ),
            ),
            h(
              'span',
              { style: { marginLeft: 'auto', color: colors.muted, textAlign: 'right' } },
              chatMode === 'explain'
                ? '用自己的话讲懂，不要求引文'
                : chatMode === 'evidence'
                  ? '逐字引文 · 原文定位'
                  : '学习问题讲解，出处问题核对原文',
            ),
          ),
          h(ChatComposer, {
            key: chatDraftResetToken,
            ref: chatComposerRef,
            pending: chatPending,
            mode: chatMode,
            draftRef: chatDraftRef,
            inputRef: chatInputRef,
            onSubmit: submitChatDraft,
            colors,
          }),
        )
      : null,
    selectionMenu !== undefined
      ? h(
          'div',
          {
            'data-rd-selection-menu': '1',
            onMouseDown: (event: React.MouseEvent<HTMLDivElement>) => {
              // Keep the text selection alive while clicking the toolbar.
              event.preventDefault()
            },
            style: {
              position: 'fixed',
              left: selectionMenu.left,
              top: selectionMenu.top,
              zIndex: 76,
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              background: '#fff',
              border: `1px solid ${colors.border}`,
              borderRadius: 8,
              padding: '5px 8px',
              boxShadow: '0 6px 18px rgba(0,0,0,0.16)',
              fontSize: 12,
            },
          },
          h(
            'button',
            {
              type: 'button',
              'data-rd-selection-action': 'highlight',
              onClick: () => {
                void addHighlightFromSelection()
              },
              title:
                selectionMenu.toggleId === undefined
                  ? '把选中的句子保存为高亮'
                  : '这段已高亮，再点一次取消高亮',
              style: {
                padding: '3px 12px',
                borderRadius: 6,
                border: 'none',
                background: selectionMenu.toggleId === undefined ? colors.accent : '#c2410c',
                color: '#fff',
                cursor: 'pointer',
              },
            },
            selectionMenu.toggleId === undefined ? '高亮' : '取消高亮',
          ),
          selectionMenu.source === 'pdf'
            ? h(
                'button',
                {
                  type: 'button',
                  'data-rd-selection-action': 'translate',
                  title: '翻译选中的英文',
                  onClick: selectionTranslate,
                  style: {
                    padding: '3px 12px',
                    borderRadius: 6,
                    border: `1px solid ${colors.border}`,
                    background: 'transparent',
                    color: colors.fg,
                    cursor: 'pointer',
                  },
                },
                '翻译',
              )
            : null,
          h(
            'button',
            {
              type: 'button',
              'data-rd-selection-action': 'ask-ai',
              title: '带着所选文字问 AI，不必回到工作台首页',
              onClick: () => openChatPanel(selectionMenu),
              style: {
                padding: '3px 12px',
                borderRadius: 6,
                border: `1px solid ${colors.border}`,
                background: 'transparent',
                color: colors.fg,
                cursor: 'pointer',
              },
            },
            '问 AI',
          ),
          h(
            'button',
            {
              type: 'button',
              onClick: () => setSelectionMenu(undefined),
              style: {
                border: 'none',
                background: 'transparent',
                color: colors.muted,
                cursor: 'pointer',
                fontSize: 13,
                padding: '0 2px',
              },
            },
            '×',
          ),
        )
      : null,
    popover !== undefined && popover.place?.kind === 'fixed'
      ? h(
          'div',
          {
            'data-rd-popover': '1',
            style: {
              position: 'fixed',
              left: popover.place.x,
              top: popover.place.y,
              width: popover.place.width,
              maxWidth: 'calc(100vw - 24px)',
              maxHeight: popover.place.maxHeight ?? '40vh',
              overflowY: 'auto',
              zIndex: 74,
              background: 'rgba(255,255,255,0.96)',
              border: `1px solid ${colors.border}`,
              borderRadius: 8,
              padding: '8px 10px',
              boxShadow: '0 6px 20px rgba(0,0,0,0.16)',
              fontSize: 13,
              lineHeight: 1.5,
              color: colors.fg,
            },
          },
          h(
            'button',
            {
              type: 'button',
              onClick: closeSelectionPopover,
              style: {
                position: 'absolute',
                right: 4,
                top: 2,
                border: 'none',
                background: 'transparent',
                color: colors.muted,
                cursor: 'pointer',
                fontSize: 14,
                lineHeight: 1,
                padding: 2,
              },
            },
            '×',
          ),
          h('div', { style: { whiteSpace: 'pre-wrap', paddingRight: 12 } }, popover.body),
          popover.retry === undefined
            ? null
            : h(
                'button',
                {
                  type: 'button',
                  'data-rd-popover-retry': '1',
                  onClick: () => {
                    const retry = popover.retry
                    if (retry !== undefined) void autoTranslate(retry.text, retry.rect)
                  },
                  style: {
                    marginTop: 8,
                    padding: '3px 10px',
                    borderRadius: 6,
                    border: `1px solid ${colors.border}`,
                    background: 'transparent',
                    color: colors.fg,
                    cursor: 'pointer',
                    fontSize: 12,
                  },
                },
                '重试',
              ),
        )
      : null,
  )
}

/**
 * Client half entry point.
 * M1 scope: sidebar icon + main page + Host bridge round-trip + PDF renderer spike.
 */
export function apply(ctx: ClientPluginContext): void {
  const slots = ctx.slots ?? (ctx.get('slots') as SlotsService | undefined)
  if (slots === undefined) return

  const locale = ctx.locale ?? (ctx.get('locale') as LocaleService | undefined)
  if (locale !== undefined) {
    ctx.effect?.(() => locale.register(NS, { zh, en }), 'research-desk: locale')
  }
  const t = locale?.bind?.(NS) ?? ((key: string) => key)
  const connection = ctx.get('connection') as ClientConnection | undefined

  slots.inject('main', () =>
    slots.inject('sidebar.panellist', () => {
      const stopMain = slots.register(
        { name: 'main', key: PANEL_ID, locale: NS, inject: () => ({ t, connection }) },
        Workbench as React.ComponentType<Record<string, unknown>>,
      )
      let stopIcon: unknown
      try {
        stopIcon = slots.register(
          {
            name: 'sidebar.panellist',
            id: PANEL_ID,
            order: 100,
            label: () => t('tab.label'),
            locale: NS,
          },
          DeskIcon as React.ComponentType<Record<string, unknown>>,
        )
      } catch (error) {
        if (typeof stopMain === 'function') stopMain()
        throw error
      }
      return () => {
        if (typeof stopIcon === 'function') stopIcon()
        if (typeof stopMain === 'function') stopMain()
      }
    }),
  )
}
