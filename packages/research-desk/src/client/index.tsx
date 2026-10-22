import * as React from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { ParsedPage } from '../shared/documents.js'
import type { PaperSummary } from '../shared/library.js'
import {
  type ClientConnection,
  type ClientRpcResult,
  type LibraryImportResult,
  type PingResult,
  RPC_CHANNEL,
} from '../shared/rpc.js'
import {
  isWordLikeSelection,
  type MarginRegion,
  pageMarginRegions,
  placePanelInMargin,
} from '../shared/selection.js'
import type {
  ChatAnswer,
  ChatJobStatus,
  ContextSummary,
  HighlightEntry,
  NoteMeta,
  SearchHit,
  StoredSummary,
  VaultInfo,
} from '../shared/vault.js'

const h = React.createElement

/** Display name / panel id; `main.key` must equal `sidebar.panellist.id`. */
const NS = 'research-desk'
const PANEL_ID = 'research-desk'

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
  }): Promise<{ pageCount: number; width: number; height: number }>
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
  paintHighlights(
    overlay: HTMLElement,
    targets: ReadonlyArray<{ quote: string; start?: number; end?: number }>,
  ): number
}

declare global {
  // biome-ignore lint/style/useConst: installed by the generated bundle wrapper
  var __RD_LOAD_CHUNK__: ((chunkPath: string) => Promise<PdfChunk>) | undefined
}

interface CitationRow {
  id: string
  text: string
  quote: string
  page: number
  verified: boolean
  pageMismatch?: boolean
}

interface FiveCDraft {
  category: string
  context: CitationRow[]
  contributions: CitationRow[]
  dropped: number
  promptVersion: string
  sentChars: number
  truncated: boolean
}

interface OpenPaperResult {
  record: { id: string; title: string }
  pageCount: number
  page: ParsedPage
  pdfSize: number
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
  /** Page-margin placement (CSS space relative to the page container). */
  place?:
    | { kind: 'page'; x: number; y: number; width: number; maxHeight: number }
    | { kind: 'fixed'; x: number; y: number; width: number }
}

/** Current DOM selection rect in viewport coordinates. */
function currentSelectionRect(): DOMRect | undefined {
  const selection = window.getSelection()
  if (selection === null || selection.rangeCount === 0) return undefined
  const rect = selection.getRangeAt(0).getBoundingClientRect()
  return rect.width > 0 || rect.height > 0 ? rect : undefined
}

function fixedFallbackAnchor(rect: DOMRect): { x: number; y: number } {
  const width = 300
  const gap = 10
  let x = rect.right + gap
  if (x + width > window.innerWidth - 12) x = Math.max(12, rect.left - width - gap)
  const y = Math.max(12, Math.min(rect.top - 8, window.innerHeight - 200))
  return { x, y }
}

/** Small selection toolbar (高亮 / 翻译) next to the selected text. */
function selectionMenuPlacement(rect: DOMRect): { left: number; top: number } {
  const width = 190
  const height = 44
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))
  let top = rect.bottom + 8
  if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 8)
  return { left, top }
}

interface SelectionMenuState {
  text: string
  page: number
  rect: DOMRect
  /** Text-layer offsets: the exact occurrence anchor for the saved highlight. */
  start: number
  end: number
  left: number
  top: number
}

function Workbench(props: WorkbenchProps): React.ReactElement {
  const t = props.t ?? ((key: string) => key)
  React.useEffect(() => {
    ensureChatMarkdownStyle()
  }, [])
  const bridge = useBridge(props.connection, t)
  const chunkRef = React.useRef<PdfChunk | undefined>(undefined)
  const [library, setLibrary] = React.useState<PaperSummary[]>([])
  const [libraryStatus, setLibraryStatus] = React.useState<string>('')
  const [vault, setVault] = React.useState<VaultInfo | undefined>(undefined)
  const [vaultPathInput, setVaultPathInput] = React.useState('')
  const [vaultStatus, setVaultStatus] = React.useState('')
  const [opened, setOpened] = React.useState<OpenPaperResult | undefined>(undefined)
  const [readerStatus, setReaderStatus] = React.useState<string>('')
  const [citations, setCitations] = React.useState<CitationRow[]>([])
  const [humanCorrectness, setHumanCorrectness] = React.useState('')
  const [humanClarity, setHumanClarity] = React.useState('')
  const [humanDecision, setHumanDecision] = React.useState('read')
  const [popover, setPopover] = React.useState<SelectionPopover | undefined>(undefined)
  const [selectionMenu, setSelectionMenu] = React.useState<SelectionMenuState | undefined>(
    undefined,
  )
  const [highlights, setHighlights] = React.useState<HighlightEntry[]>([])
  const [highlightStatus, setHighlightStatus] = React.useState('')
  const [showHighlights, setShowHighlights] = React.useState(true)
  const highlightsRef = React.useRef<HighlightEntry[]>([])

  // --- AI chat panel (FR-CHAT-02..05) -----------------------------------
  const [chatOpen, setChatOpen] = React.useState(false)
  const [chatPending, setChatPending] = React.useState(false)
  const [chatInput, setChatInput] = React.useState('')
  const [chatStatus, setChatStatus] = React.useState('')
  const [contextSummary, setContextSummary] = React.useState<ContextSummary | undefined>(undefined)
  const [quoteChip, setQuoteChip] = React.useState<{ text: string; page: number } | undefined>(
    undefined,
  )
  const [chatMessages, setChatMessages] = React.useState<
    Array<{
      role: 'user' | 'assistant'
      content: string
      citations?: Array<{ page: number; label: string }>
    }>
  >([])
  const [globalError, setGlobalError] = React.useState('')
  const [debugLog, setDebugLog] = React.useState<string[]>([])

  const pushDebug = React.useCallback((message: string) => {
    setDebugLog((current) => [
      ...current.slice(-7),
      `${new Date().toLocaleTimeString()} ${message}`,
    ])
  }, [])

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
  const [summaryStatus, setSummaryStatus] = React.useState('')

  // --- Note metadata (T4.3: tags + reading status) -----------------------
  const [noteMeta, setNoteMeta] = React.useState<NoteMeta | undefined>(undefined)
  const [tagsInput, setTagsInput] = React.useState('')
  const [metaStatus, setMetaStatus] = React.useState('')

  // --- Full-text search (FR-READ-04) -------------------------------------
  const [searchQuery, setSearchQuery] = React.useState('')
  const [searchHits, setSearchHits] = React.useState<SearchHit[]>([])
  const [searchIndex, setSearchIndex] = React.useState(0)
  const [searchStatus, setSearchStatus] = React.useState('')

  const [fiveCMeta, setFiveCMeta] = React.useState<
    | {
        category: string
        dropped: number
        promptVersion: string
        sentChars: number
        truncated: boolean
      }
    | undefined
  >(undefined)
  const readerCanvasRef = React.useRef<HTMLCanvasElement | null>(null)
  const readerOverlayRef = React.useRef<HTMLDivElement | null>(null)
  const readerPaneRef = React.useRef<HTMLDivElement | null>(null)
  const readerSectionRef = React.useRef<HTMLElement | null>(null)
  /** Page to resume at when the note remembers `last_page`. */
  const resumePageRef = React.useRef<number | null>(null)
  const [readerPaneWidth, setReaderPaneWidth] = React.useState(0)
  const pageLayoutRef = React.useRef<{ regions: MarginRegion[] } | undefined>(undefined)
  const pdfBytesRef = React.useRef<Uint8Array | undefined>(undefined)
  const translateTimerRef = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [currentPage, setCurrentPage] = React.useState(1)
  /** Reader zoom multiplier on top of the fit-to-width scale. */
  const zoomRef = React.useRef(1)
  const [zoomLabel, setZoomLabel] = React.useState(100)
  const [focusReading, setFocusReading] = React.useState(false)
  const [pdfPath, setPdfPath] = React.useState(
    '<local-path>',
  )
  const rpc = React.useCallback(
    async <T,>(endpoint: string, payload: Record<string, unknown> = {}): Promise<T | undefined> => {
      const connection = props.connection
      if (connection === undefined || typeof connection.rpc?.call !== 'function') return undefined
      const response = (await connection.rpc.call(
        RPC_CHANNEL,
        endpoint,
        payload,
      )) as ClientRpcResult<T>
      if (!response.ok) throw new Error(response.error.message)
      return response.value
    },
    [props.connection],
  )

  const refreshLibrary = React.useCallback(async () => {
    try {
      const rows = await rpc<PaperSummary[]>('library.list')
      if (rows !== undefined) setLibrary(rows)
    } catch (error) {
      setLibraryStatus(
        `${t('library.listLoadFailed')}：${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }, [rpc, t])

  React.useEffect(() => {
    void refreshLibrary()
  }, [refreshLibrary])

  const refreshVault = React.useCallback(async () => {
    try {
      const info = await rpc<VaultInfo>('vault.get')
      if (info !== undefined) setVault(info)
    } catch (error) {
      setVaultStatus(`读取 vault 失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }, [rpc])

  React.useEffect(() => {
    void refreshVault()
  }, [refreshVault])

  const saveVaultPath = React.useCallback(async () => {
    const target = vaultPathInput.trim()
    if (target.length === 0) return
    setVaultStatus('正在切换 vault…')
    try {
      const info = await rpc<VaultInfo>('vault.set', { path: target })
      if (info === undefined) {
        setVaultStatus('切换失败：RPC 无响应')
        return
      }
      setVault(info)
      setVaultPathInput('')
      setVaultStatus(`已切换到 ${info.vaultRoot}`)
    } catch (error) {
      setVaultStatus(`切换失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }, [rpc, vaultPathInput])

  const migrateLegacy = React.useCallback(async () => {
    setVaultStatus('正在迁移旧库（Documents\\ResearchDesk → Research/）…')
    try {
      const result = await rpc<{
        created: number
        skipped: number
        failed: number
      }>('vault.migrate')
      if (result === undefined) {
        setVaultStatus('迁移失败：RPC 无响应')
        return
      }
      setVaultStatus(
        `迁移完成：新增 ${result.created} 篇，跳过 ${result.skipped} 篇，失败 ${result.failed} 篇`,
      )
      await refreshVault()
    } catch (error) {
      setVaultStatus(`迁移失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }, [refreshVault, rpc])

  const importPaper = React.useCallback(async () => {
    setLibraryStatus(t('library.importing'))
    try {
      const result = await rpc<LibraryImportResult>('library.import', { pdfPath })
      if (result === undefined) {
        setLibraryStatus(`${t('library.importFailed')}：连接不可用`)
        return
      }
      const labels = result.record.labels.join(' / ') || '未分类'
      setLibraryStatus(
        result.status === 'duplicate'
          ? `已在库中：${result.record.title}（${labels}）`
          : `已入库：${result.record.title} · ${labels} · ${result.pageCount ?? '?'} 页 · 解析 ${result.quality ?? '?'}`,
      )
      await refreshLibrary()
      await refreshVault()
    } catch (error) {
      setLibraryStatus(
        `${t('library.importFailed')}：${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }, [pdfPath, refreshLibrary, refreshVault, rpc, t])

  /** Fit the PDF page to the available pane width, then apply the zoom factor. */
  const computeScale = React.useCallback((pageWidth: number) => {
    const width = readerPaneRef.current?.clientWidth ?? 0
    const base = width < 240 ? 1.15 : Math.max(0.5, Math.min(2.4, (width - 4) / pageWidth))
    return Math.max(0.25, Math.min(5, base * zoomRef.current))
  }, [])

  /**
   * Repaint character-precise highlights for a rendered page. Quotes are
   * anchored inside the pdf.js text layer, so partial-line selections stay
   * partial instead of colouring the whole line.
   */
  const paintPageHighlights = React.useCallback(
    (overlay: HTMLElement, page: ParsedPage, extraQuotes: readonly string[] = []) => {
      const chunk = chunkRef.current
      if (chunk?.paintHighlights === undefined) return
      const targets = highlightsRef.current
        .filter((highlight) => highlight.page === page.page)
        .map((highlight) => ({
          quote: highlight.quote,
          ...(highlight.start === undefined || highlight.end === undefined
            ? {}
            : { start: highlight.start, end: highlight.end }),
        }))
      chunk.paintHighlights(overlay, [...targets, ...extraQuotes.map((quote) => ({ quote }))])
    },
    [],
  )

  const refreshHighlights = React.useCallback(
    async (paperId: string): Promise<HighlightEntry[]> => {
      try {
        const list = (await rpc<HighlightEntry[]>('highlight.list', { id: paperId })) ?? []
        highlightsRef.current = list
        setHighlights(list)
        return list
      } catch (error) {
        setHighlightStatus(
          `读取高亮失败：${error instanceof Error ? error.message : String(error)}`,
        )
        return []
      }
    },
    [rpc],
  )

  /** Load the stored summary (note `## 摘要`) into state. */
  const refreshSummary = React.useCallback(
    async (paperId: string): Promise<void> => {
      try {
        const stored = await rpc<StoredSummary>('summary.get', { id: paperId })
        if (stored !== undefined) setSummary(stored)
      } catch (error) {
        setSummaryStatus(`读取摘要失败：${error instanceof Error ? error.message : String(error)}`)
      }
    },
    [rpc],
  )

  const generateSummaryForPaper = React.useCallback(async () => {
    if (opened === undefined) return
    if (
      summary?.state === 'edited' &&
      !window.confirm('当前摘要是你手动编辑过的（summary: edited），重新生成会覆盖，继续？')
    ) {
      return
    }
    setSummaryPending(true)
    setSummaryStatus('正在生成摘要（约 10–20 秒）…')
    try {
      const stored = await rpc<StoredSummary>('summary.generate', { id: opened.record.id })
      if (stored !== undefined) {
        setSummary(stored)
        setSummaryEditing(false)
        setSummaryStatus(`摘要已生成并写入笔记（${stored.markdown.length} 字符）`)
        pushDebug('summary.generate ok')
      }
    } catch (error) {
      const message = `生成摘要失败：${error instanceof Error ? error.message : String(error)}`
      setSummaryStatus(message)
      pushDebug(message)
    } finally {
      setSummaryPending(false)
    }
  }, [opened, pushDebug, rpc, summary?.state])

  /** Load editable note metadata (tags / reading status). */
  const refreshNoteMeta = React.useCallback(
    async (paperId: string): Promise<void> => {
      try {
        const meta = await rpc<NoteMeta>('note.meta.get', { id: paperId })
        if (meta !== undefined) {
          setNoteMeta(meta)
          setTagsInput(meta.tags.join(', '))
        }
      } catch (error) {
        setMetaStatus(`读取元数据失败：${error instanceof Error ? error.message : String(error)}`)
      }
    },
    [rpc],
  )

  const saveNoteMeta = React.useCallback(async () => {
    if (opened === undefined || noteMeta === undefined) return
    const tags = tagsInput
      .split(/[,，]/)
      .map((tag) => tag.trim())
      .filter((tag) => tag.length > 0)
      .slice(0, 5)
    setMetaStatus('正在保存…')
    try {
      const meta = await rpc<NoteMeta>('note.meta.set', {
        id: opened.record.id,
        tags,
        status: noteMeta.status,
      })
      if (meta !== undefined) {
        setNoteMeta(meta)
        setTagsInput(meta.tags.join(', '))
        setMetaStatus('已写入笔记（frontmatter tags/status）')
        await refreshVault()
      }
    } catch (error) {
      setMetaStatus(`保存失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }, [noteMeta, opened, refreshVault, rpc, tagsInput])

  const saveSummaryEdit = React.useCallback(async () => {
    if (opened === undefined) return
    try {
      const stored = await rpc<StoredSummary>('summary.save', {
        id: opened.record.id,
        markdown: summaryDraft,
      })
      if (stored !== undefined) {
        setSummary(stored)
        setSummaryEditing(false)
        setSummaryStatus('已保存你的修改（summary: edited）')
      }
    } catch (error) {
      setSummaryStatus(`保存失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }, [opened, rpc, summaryDraft])

  /** Preheat the whole-paper context so the first question is instant. */
  const prepareChatContext = React.useCallback(
    async (paperId: string): Promise<void> => {
      setChatStatus('正在预读全文…')
      try {
        const summary = await rpc<ContextSummary>('context.prepare', { id: paperId })
        if (summary !== undefined) {
          setContextSummary(summary)
          setChatStatus(
            `已读入全文 ${summary.pageCount} 页 · ${Math.round(summary.chars / 1000)}k 字符 · 缓存${summary.cached ? '命中' : '新建'}`,
          )
          pushDebug(`context.prepare ok：${summary.pageCount} 页`)
        }
      } catch (error) {
        const message = `预读失败：${error instanceof Error ? error.message : String(error)}`
        setChatStatus(message)
        pushDebug(message)
      }
    },
    [pushDebug, rpc],
  )

  const loadPdfBytes = React.useCallback(
    async (id: string, size: number): Promise<Uint8Array> => {
      const chunkSize = 512 * 1024
      const bytes = new Uint8Array(size)
      let offset = 0
      while (offset < size) {
        const part = await rpc<{ base64: string; bytesRead: number }>('paper.pdfChunk', {
          id,
          offset,
          length: chunkSize,
        })
        if (part === undefined || part.bytesRead <= 0) throw new Error('读取 PDF 分块失败')
        bytes.set(base64ToBytes(part.base64), offset)
        offset += part.bytesRead
      }
      return bytes
    },
    [rpc],
  )

  const importFolder = React.useCallback(async () => {
    setLibraryStatus('正在扫描文件夹并批量导入（每篇会联网查元数据，请稍候）…')
    try {
      const results = await rpc<
        Array<{ file: string; status: string; id?: string; title?: string; error?: string }>
      >('library.importFolder', { dir: pdfPath })
      if (results === undefined) {
        setLibraryStatus('批量导入失败：RPC 无响应')
        return
      }
      const created = results.filter((row) => row.status === 'created').length
      const duplicate = results.filter((row) => row.status === 'duplicate').length
      const failed = results.filter((row) => row.status === 'error')
      setLibraryStatus(
        `批量导入完成：新增 ${created} 篇，重复 ${duplicate} 篇，失败 ${failed.length} 篇${
          failed.length > 0
            ? `（${failed.map((row) => `${row.file.split(/[\\/]/).pop()}: ${row.error ?? '未知错误'}`).join('；')}）`
            : ''
        }`,
      )
      await refreshLibrary()
      await refreshVault()
    } catch (error) {
      setLibraryStatus(`批量导入失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }, [pdfPath, refreshLibrary, refreshVault, rpc])

  const openPaper = React.useCallback(
    async (id: string) => {
      pushDebug(`openPaper(${id}) 开始`)
      setReaderStatus('正在打开 PDF…')
      setLibraryStatus(`正在打开：${id}…`)
      setCitations([])
      try {
        const result = await rpc<OpenPaperResult>('paper.open', { id })
        pushDebug(`paper.open 返回：${result === undefined ? 'undefined' : 'ok'}`)
        if (result === undefined) {
          setLibraryStatus(`打开失败：${id} 的 RPC 无响应`)
          return
        }
        setOpened(result)
        setCurrentPage(result.page.page)
        try {
          const last = await rpc<number | null>('paper.lastPage.get', { id: result.record.id })
          resumePageRef.current = last ?? null
        } catch {
          resumePageRef.current = null
        }
        setLibraryStatus(`正在读取 PDF 字节（${Math.round(result.pdfSize / 1024)} KB）…`)
        const bytes = await loadPdfBytes(result.record.id, result.pdfSize)
        pushDebug(`PDF 字节读取完成：${bytes.length}`)
        pdfBytesRef.current = bytes
        const loadChunk = globalThis.__RD_LOAD_CHUNK__
        if (typeof loadChunk !== 'function') {
          setReaderStatus('PDF chunk 加载器不可用')
          return
        }
        const chunk = await loadChunk('./client.pdf.js')
        chunkRef.current = chunk
        const canvas = readerCanvasRef.current
        const overlay = readerOverlayRef.current
        if (canvas === null || overlay === null) {
          setReaderStatus('阅读器容器未就绪')
          return
        }
        const scale = computeScale(result.page.width)
        await chunk.renderPage({
          bytes,
          pageNumber: result.page.page,
          scale,
          canvas,
          overlay,
          page: result.page,
        })
        pageLayoutRef.current = { regions: pageMarginRegions(result.page, scale) }
        const saved = await refreshHighlights(result.record.id)
        paintPageHighlights(overlay, result.page)
        setHighlightStatus(saved.length > 0 ? `已恢复 ${saved.length} 条高亮` : '')
        setChatMessages([])
        setQuoteChip(undefined)
        setContextSummary(undefined)
        void prepareChatContext(result.record.id)
        void refreshSummary(result.record.id)
        void refreshNoteMeta(result.record.id)
        setReaderStatus(`已打开：${result.record.title} · 共 ${result.pageCount} 页`)
        setLibraryStatus('')
        pushDebug('打开完成')
        // The reader renders below the library; bring it into view.
        window.setTimeout(() => {
          readerSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
        }, 150)
      } catch (error) {
        const message = `打开失败：${error instanceof Error ? error.message : String(error)}`
        setReaderStatus(message)
        setLibraryStatus(message)
        pushDebug(message)
      }
    },
    [loadPdfBytes, paintPageHighlights, prepareChatContext, pushDebug, refreshHighlights, rpc],
  )

  const renderPageAt = React.useCallback(
    async (pageNumber: number, highlightQuote?: string) => {
      if (opened === undefined) return
      const bytes = pdfBytesRef.current
      const chunk = chunkRef.current
      const canvas = readerCanvasRef.current
      const overlay = readerOverlayRef.current
      if (bytes === undefined || chunk === undefined || canvas === null || overlay === null) return
      try {
        const page =
          pageNumber === opened.page.page
            ? opened.page
            : (
                await rpc<{ page: ParsedPage }>('paper.page', {
                  id: opened.record.id,
                  page: pageNumber,
                })
              )?.page
        if (page === undefined) {
          setReaderStatus(`第 ${pageNumber} 页不存在`)
          return
        }
        const scale = computeScale(page.width)
        await chunk.renderPage({
          bytes,
          pageNumber,
          scale,
          canvas,
          overlay,
          page,
        })
        pageLayoutRef.current = { regions: pageMarginRegions(page, scale) }
        setCurrentPage(pageNumber)
        void rpc('paper.lastPage.set', { id: opened.record.id, page: pageNumber }).catch(
          () => undefined,
        )
        setPopover(undefined)
        paintPageHighlights(overlay, page, highlightQuote === undefined ? [] : [highlightQuote])
        setReaderStatus(
          highlightQuote === undefined
            ? `第 ${pageNumber} / ${opened.pageCount} 页`
            : `已跳到第 ${pageNumber} 页并高亮引用`,
        )
      } catch (error) {
        setReaderStatus(`翻页失败：${error instanceof Error ? error.message : String(error)}`)
      }
    },
    [opened, paintPageHighlights, rpc],
  )

  // Resume the last read page once the paper is opened (note `last_page`).
  React.useEffect(() => {
    if (opened === undefined) return
    const target = resumePageRef.current
    if (target === null || target === undefined) return
    resumePageRef.current = null
    if (target > 1 && target <= opened.pageCount && target !== opened.page.page) {
      void renderPageAt(target)
    }
  }, [opened, renderPageAt])

  /** Zoom in/out on top of fit-to-width and re-render the current page. */
  const applyZoom = React.useCallback(
    (next: number) => {
      const zoom = Math.max(0.5, Math.min(3, Math.round(next * 4) / 4))
      zoomRef.current = zoom
      setZoomLabel(Math.round(zoom * 100))
      if (opened !== undefined) void renderPageAt(currentPage)
    },
    [currentPage, opened, renderPageAt],
  )

  const jumpToSearchHit = React.useCallback(
    (hits: SearchHit[], index: number) => {
      const hit = hits[index]
      if (hit === undefined) return
      setSearchIndex(index)
      setSearchStatus(
        `第 ${index + 1}/${hits.length} 处 · 第 ${hit.page} 页（本页 ${hit.count} 次）：${hit.snippet.slice(0, 60)}`,
      )
      void renderPageAt(hit.page, searchQuery.trim())
    },
    [renderPageAt, searchQuery],
  )

  const runSearch = React.useCallback(async () => {
    if (opened === undefined) return
    const query = searchQuery.trim()
    if (query.length === 0) return
    setSearchStatus('搜索中…')
    try {
      const hits = await rpc<SearchHit[]>('paper.search', { id: opened.record.id, query })
      if (hits === undefined) return
      setSearchHits(hits)
      if (hits.length === 0) {
        setSearchStatus(`没有找到「${query}」`)
        return
      }
      jumpToSearchHit(hits, 0)
    } catch (error) {
      setSearchStatus(`搜索失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }, [jumpToSearchHit, opened, rpc, searchQuery])

  const stepSearch = React.useCallback(
    (delta: number) => {
      if (searchHits.length === 0) return
      const next = (searchIndex + delta + searchHits.length) % searchHits.length
      jumpToSearchHit(searchHits, next)
    },
    [jumpToSearchHit, searchHits, searchIndex],
  )

  const jumpToCitation = React.useCallback(
    (row: CitationRow) => {
      void renderPageAt(row.page, row.quote)
    },
    [renderPageAt],
  )

  // Track the reader pane width so the page can be refitted after window resizes.
  React.useEffect(() => {
    const pane = readerPaneRef.current
    if (pane === null) return
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0
      setReaderPaneWidth(Math.round(width))
    })
    observer.observe(pane)
    return () => observer.disconnect()
  }, [opened])

  React.useEffect(() => {
    if (opened === undefined || readerPaneWidth === 0) return
    const timer = window.setTimeout(() => {
      void renderPageAt(currentPage)
    }, 200)
    return () => window.clearTimeout(timer)
  }, [readerPaneWidth, opened, currentPage, renderPageAt])

  const prefillFiveC = React.useCallback(async () => {
    if (opened === undefined) return
    setReaderStatus('模型正在预填 5C（约 10–30 秒）…')
    try {
      const draft = await rpc<FiveCDraft>('fivec.prefill', { id: opened.record.id })
      if (draft === undefined) return
      const rows = [...(draft.context ?? []), ...(draft.contributions ?? [])]
      setCitations(rows)
      setFiveCMeta({
        category: draft.category,
        dropped: draft.dropped ?? 0,
        promptVersion: draft.promptVersion,
        sentChars: draft.sentChars,
        truncated: draft.truncated,
      })
      setReaderStatus(
        `5C 预填完成：分类 ${draft.category} · 已绑定 ${rows.length} 条 · 丢弃 ${draft.dropped ?? 0} 条（提示词 ${draft.promptVersion}）`,
      )
    } catch (error) {
      setReaderStatus(`预填失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }, [opened, rpc])

  const saveFirstPass = React.useCallback(async () => {
    if (opened === undefined) return
    setReaderStatus('正在保存并推进状态…')
    try {
      const context = citations.filter((row) => row.id.startsWith('ctx-'))
      const contributions = citations.filter((row) => row.id.startsWith('ctb-'))
      const saved = await rpc<{ record?: { readingState?: string } }>('note.save', {
        id: opened.record.id,
        fiveC: {
          category: fiveCMeta?.category ?? '未分类',
          context,
          contributions,
          ...(fiveCMeta === undefined
            ? {}
            : {
                promptVersion: fiveCMeta.promptVersion,
                stats: {
                  dropped: fiveCMeta.dropped,
                  sentChars: fiveCMeta.sentChars,
                  truncated: fiveCMeta.truncated,
                },
              }),
        },
        human: {
          correctness: humanCorrectness,
          clarity: humanClarity,
          decision: humanDecision,
        },
        pass: {
          n: 1,
          started: new Date().toISOString(),
          model: 'deepseek-flash',
          promptVersion: fiveCMeta?.promptVersion,
        },
        advanceTo: 'pass1_done',
      })
      setReaderStatus(
        `已保存：paper.md + claims.json 已写入 · 状态 ${saved?.record?.readingState ?? '?'}`,
      )
      await refreshLibrary()
    } catch (error) {
      setReaderStatus(`保存失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }, [
    citations,
    humanClarity,
    humanCorrectness,
    humanDecision,
    opened,
    refreshLibrary,
    rpc,
    fiveCMeta,
  ])

  const placeForSelection = React.useCallback(
    (rect: DOMRect | undefined): SelectionPopover['place'] => {
      const pageEl = readerPaneRef.current
      const layout = pageLayoutRef.current
      if (rect !== undefined && pageEl !== null && layout !== undefined) {
        const pageRect = pageEl.getBoundingClientRect()
        const point = { x: rect.left + rect.width / 2 - pageRect.left, y: rect.top - pageRect.top }
        const margin = placePanelInMargin(layout.regions, point, { width: 320, maxHeight: 170 })
        if (margin !== undefined) {
          return {
            kind: 'page',
            x: margin.x,
            y: margin.y,
            width: margin.width,
            maxHeight: margin.maxHeight,
          }
        }
      }
      if (rect !== undefined) {
        const fixed = fixedFallbackAnchor(rect)
        return { kind: 'fixed', x: fixed.x, y: fixed.y, width: 300 }
      }
      return { kind: 'fixed', x: 16, y: 80, width: 300 }
    },
    [],
  )

  const autoTranslate = React.useCallback(
    async (text: string, rect: DOMRect | undefined) => {
      const trimmed = text.trim()
      if (trimmed.length < 2) return
      const place = placeForSelection(rect)

      // Single words are answered by the bundled offline dictionary: no model call.
      if (isWordLikeSelection(trimmed)) {
        setPopover({ text: trimmed, body: '查词中…', place })
        try {
          const hit = await rpc<{
            layer: string
            entry: { zh: string; oneLine: string }
          } | null>('lookup.term', { term: trimmed })
          if (hit !== null && hit !== undefined && hit.layer !== 'model') {
            setPopover((current) =>
              current === undefined ? current : { ...current, body: hit.entry.zh },
            )
            setReaderStatus(`词典命中（${hit.layer}）· 未调用模型`)
            return
          }
        } catch {
          // fall through to the model
        }
      }

      setPopover({ text: trimmed, body: '翻译中…', place })
      try {
        const result = await rpc<{
          translation: string
          termsUsed: string[]
          glossaryViolations: string[]
          cached: boolean
        }>('translate.selection', { text: trimmed })
        if (result === undefined) {
          setPopover((current) =>
            current === undefined ? current : { ...current, body: '翻译失败：RPC 无响应' },
          )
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
          }`,
        )
      } catch (error) {
        setPopover((current) =>
          current === undefined
            ? current
            : {
                ...current,
                body: `翻译失败：${error instanceof Error ? error.message : String(error)}`,
              },
        )
      }
    },
    [placeForSelection, rpc],
  )

  // Dismiss the translation panel when clicking any blank area (or pressing Esc).
  React.useEffect(() => {
    if (popover === undefined) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof HTMLElement && target.closest('[data-rd-popover="1"]') !== null) return
      setPopover(undefined)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPopover(undefined)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [popover])

  const showSelectionMenu = React.useCallback(
    (text: string, rect: DOMRect, start: number, end: number) => {
      // Chat open: selection becomes a quote chip instead of a toolbar (v2.1 spec).
      if (chatOpen) {
        setQuoteChip({ text: text.trim().slice(0, 400), page: currentPage })
        setSelectionMenu(undefined)
        return
      }
      const place = selectionMenuPlacement(rect)
      setSelectionMenu({
        text,
        page: currentPage,
        rect,
        start,
        end,
        left: place.left,
        top: place.top,
      })
    },
    [chatOpen, currentPage],
  )

  const openChatPanel = React.useCallback(() => {
    setChatOpen(true)
    if (opened === undefined) return
    if (contextSummary === undefined || contextSummary.id !== opened.record.id) {
      void prepareChatContext(opened.record.id)
    }
  }, [contextSummary, opened, prepareChatContext])

  const sendChatQuestion = React.useCallback(async () => {
    if (opened === undefined) return
    const question = chatInput.trim()
    if (question.length === 0 || chatPending) return
    const quote = quoteChip
    const displayContent =
      quote === undefined ? question : `引用 p.${quote.page}：${quote.text}\n\n${question}`
    const assistantIndex = chatMessages.length + 1
    setChatMessages((current) => [
      ...current,
      { role: 'user', content: displayContent },
      { role: 'assistant', content: '' },
    ])
    setChatInput('')
    setQuoteChip(undefined)
    setChatPending(true)
    setChatStatus('助教思考中…')
    const updateAssistant = (patch: { content: string; citations?: ChatAnswer['citations'] }) => {
      setChatMessages((current) =>
        current.map((message, index) =>
          index === assistantIndex ? { role: 'assistant', ...patch } : message,
        ),
      )
    }
    try {
      const history = chatMessages.slice(-6).map((message) => ({
        role: message.role,
        content: message.content,
      }))
      const job = await rpc<{ jobId: string }>('chat.start', {
        id: opened.record.id,
        question,
        ...(quote === undefined ? {} : { quoteText: quote.text, quotePage: quote.page }),
        ...(history.length === 0 ? {} : { history }),
      })
      if (job === undefined) throw new Error('无法创建问答任务')
      let streamed = ''
      for (let attempt = 0; attempt < 900; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 400))
        const status = await rpc<ChatJobStatus>('chat.poll', { jobId: job.jobId })
        if (status === undefined) break
        if (status.text !== streamed) {
          streamed = status.text
          updateAssistant({ content: streamed })
          setChatStatus(`正在生成…（${streamed.length} 字符）`)
        }
        if (!status.done) continue
        if (status.error !== undefined) {
          updateAssistant({ content: `出错了：${status.error}` })
          setChatStatus(status.error)
        } else if (status.answer !== undefined) {
          updateAssistant({ content: status.answer.answer, citations: status.answer.citations })
          setChatStatus(
            `回答完成 · 引用 ${status.answer.citations.length} 处 · 上下文 ${status.answer.contextChars} 字符`,
          )
          pushDebug(`chat.stream ok：${status.answer.citations.length} cites`)
        }
        break
      }
    } catch (error) {
      const message = `提问失败：${error instanceof Error ? error.message : String(error)}`
      updateAssistant({ content: message })
      setChatStatus(message)
      pushDebug(message)
    } finally {
      setChatPending(false)
    }
  }, [chatInput, chatMessages, chatPending, opened, pushDebug, quoteChip, rpc])

  const selectionTranslate = React.useCallback(() => {
    if (selectionMenu === undefined) return
    const { text, rect } = selectionMenu
    setSelectionMenu(undefined)
    void autoTranslate(text, rect)
  }, [autoTranslate, selectionMenu])

  const addHighlightFromSelection = React.useCallback(async () => {
    if (selectionMenu === undefined || opened === undefined) return
    const quote = selectionMenu.text.trim()
    if (quote.length === 0) return
    setHighlightStatus('正在写入高亮…')
    try {
      const list = await rpc<HighlightEntry[]>('highlight.add', {
        id: opened.record.id,
        quote,
        page: selectionMenu.page,
        start: selectionMenu.start,
        end: selectionMenu.end,
      })
      if (list !== undefined) {
        highlightsRef.current = list
        setHighlights(list)
        setShowHighlights(true)
        await renderPageAt(currentPage)
        setHighlightStatus(`已高亮（共 ${list.length} 条，已写入笔记）`)
        pushDebug(`highlight.add ok：${list.length} 条`)
      }
    } catch (error) {
      const message = `高亮失败：${error instanceof Error ? error.message : String(error)}`
      setHighlightStatus(message)
      pushDebug(message)
    } finally {
      setSelectionMenu(undefined)
    }
  }, [currentPage, opened, pushDebug, renderPageAt, rpc, selectionMenu])

  const removeHighlightEntry = React.useCallback(
    async (highlightId: string) => {
      if (opened === undefined) return
      try {
        const list = await rpc<HighlightEntry[]>('highlight.remove', {
          id: opened.record.id,
          highlightId,
        })
        if (list !== undefined) {
          highlightsRef.current = list
          setHighlights(list)
          await renderPageAt(currentPage)
          setHighlightStatus(`已删除 1 条高亮（剩 ${list.length} 条）`)
        }
      } catch (error) {
        setHighlightStatus(`删除失败：${error instanceof Error ? error.message : String(error)}`)
      }
    },
    [currentPage, opened, renderPageAt, rpc],
  )

  // Dismiss the selection toolbar on outside click / Esc.
  React.useEffect(() => {
    if (selectionMenu === undefined) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof HTMLElement && target.closest('[data-rd-selection-menu="1"]') !== null)
        return
      setSelectionMenu(undefined)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelectionMenu(undefined)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [selectionMenu])

  // Selection → small toolbar (高亮 / 翻译). Also covers double-click and keyboard
  // selections: mouseup alone fires before the browser finalises a dblclick range.
  React.useEffect(() => {
    if (opened === undefined) return
    const onChange = () => {
      if (translateTimerRef.current !== undefined) clearTimeout(translateTimerRef.current)
      translateTimerRef.current = setTimeout(() => {
        const chunk = chunkRef.current
        const overlay = readerOverlayRef.current
        if (chunk === undefined || overlay === null) return
        const info = chunk.selectionInfo(overlay)
        if (info === undefined || info.text.trim().length < 2) {
          setSelectionMenu(undefined)
          return
        }
        showSelectionMenu(info.text, info.rect, info.start, info.end)
      }, 250)
    }
    document.addEventListener('selectionchange', onChange)
    return () => document.removeEventListener('selectionchange', onChange)
  }, [opened, showSelectionMenu])

  const statusText =
    bridge.status === 'ok'
      ? t('bridge.ok')
      : bridge.status === 'loading'
        ? t('bridge.loading')
        : t('bridge.error')

  const hideLibrary = focusReading && opened !== undefined

  return h(
    'div',
    {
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
    debugLog.length > 0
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
    h('h1', { style: { fontSize: 24, margin: '0 0 8px' } }, t('page.title')),
    h('p', { style: { margin: '0 0 24px', color: colors.muted } }, t('page.subtitle')),
    h(
      'section',
      {
        style: {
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
    hideLibrary
      ? null
      : h(
          'section',
          {
            style: {
              border: `1px solid ${colors.border}`,
              borderRadius: 10,
              padding: '16px 20px',
              marginBottom: 24,
            },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 12, marginBottom: 10 } },
            h('h2', { style: { fontSize: 16, margin: 0 } }, 'Obsidian vault'),
            h(
              'span',
              { style: { fontSize: 12, color: colors.muted } },
              vault === undefined
                ? '正在探测…'
                : `来源：${vault.source} · 笔记 ${vault.papers.length} 篇`,
            ),
            h(
              'button',
              {
                type: 'button',
                onClick: () => {
                  void refreshVault()
                },
                style: {
                  marginLeft: 'auto',
                  padding: '2px 10px',
                  borderRadius: 6,
                  border: `1px solid ${colors.border}`,
                  background: 'transparent',
                  color: colors.muted,
                  cursor: 'pointer',
                  fontSize: 12,
                },
              },
              '重新扫描',
            ),
          ),
          vault === undefined
            ? null
            : h(
                'div',
                { style: { fontSize: 13, lineHeight: 1.8 } },
                h('div', null, `库路径：${vault.vaultRoot}`),
                h('div', { style: { color: colors.muted } }, `Research：${vault.researchRoot}`),
                vault.papers.length === 0
                  ? h(
                      'div',
                      { style: { color: colors.muted, marginTop: 4 } },
                      '还没有笔记：导入论文或迁移旧库后会出现在这里。',
                    )
                  : h(
                      'ul',
                      { style: { margin: '6px 0 0', paddingLeft: 18 } },
                      ...vault.papers.map((paper) =>
                        h(
                          'li',
                          {
                            key: paper.id,
                            onClick: () => {
                              void openPaper(paper.id)
                            },
                            title: '点击打开这篇论文',
                            style: { cursor: 'pointer' },
                          },
                          `${paper.title} · ${paper.year ?? 'n.d.'} · [${paper.tags.join(' / ') || '未分类'}] · ${paper.status} · 摘要 ${paper.summary} `,
                          h(
                            'button',
                            {
                              type: 'button',
                              onClick: (event: React.MouseEvent) => {
                                event.stopPropagation()
                                void openPaper(paper.id)
                              },
                              style: {
                                marginLeft: 6,
                                padding: '1px 8px',
                                borderRadius: 5,
                                border: `1px solid ${colors.border}`,
                                background: 'transparent',
                                color: colors.accent,
                                cursor: 'pointer',
                                fontSize: 12,
                              },
                            },
                            '打开',
                          ),
                        ),
                      ),
                    ),
              ),
          h(
            'div',
            { style: { display: 'flex', gap: 8, marginTop: 10 } },
            h('input', {
              type: 'text',
              placeholder: '手动指定 vault 绝对路径（可留空用自动探测）',
              value: vaultPathInput,
              onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
                setVaultPathInput(event.target.value),
              style: {
                flex: 1,
                padding: '5px 8px',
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
                  void saveVaultPath()
                },
                style: {
                  padding: '5px 14px',
                  borderRadius: 6,
                  border: `1px solid ${colors.border}`,
                  background: 'transparent',
                  color: colors.fg,
                  cursor: 'pointer',
                },
              },
              '保存 vault 路径',
            ),
            h(
              'button',
              {
                type: 'button',
                onClick: () => {
                  void migrateLegacy()
                },
                style: {
                  padding: '5px 14px',
                  borderRadius: 6,
                  border: `1px solid ${colors.border}`,
                  background: 'transparent',
                  color: colors.fg,
                  cursor: 'pointer',
                },
              },
              '迁移旧库',
            ),
          ),
          vaultStatus.length > 0
            ? h(
                'p',
                { style: { margin: '8px 0 0', fontSize: 12, color: colors.muted } },
                vaultStatus,
              )
            : null,
        ),
    hideLibrary
      ? null
      : h(
          'section',
          {
            style: {
              border: `1px solid ${colors.border}`,
              borderRadius: 10,
              padding: '16px 20px',
              marginBottom: 24,
            },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 } },
            h('h2', { style: { fontSize: 16, margin: 0 } }, t('library.title')),
            h(
              'button',
              {
                type: 'button',
                onClick: () => {
                  void refreshLibrary()
                },
                style: {
                  padding: '3px 10px',
                  borderRadius: 6,
                  border: `1px solid ${colors.border}`,
                  background: 'transparent',
                  color: colors.muted,
                  cursor: 'pointer',
                },
              },
              t('library.refresh'),
            ),
            h('span', { style: { color: colors.muted, fontSize: 12 } }, `${library.length} 篇`),
          ),
          h(
            'div',
            { style: { display: 'flex', gap: 8, marginBottom: 12 } },
            h(
              'label',
              { style: { color: colors.muted, fontSize: 13, lineHeight: '30px' } },
              t('library.pathLabel'),
            ),
            h('input', {
              type: 'text',
              value: pdfPath,
              onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
                setPdfPath(event.target.value),
              style: {
                flex: 1,
                padding: '5px 8px',
                borderRadius: 6,
                border: `1px solid ${colors.border}`,
                background: 'transparent',
                color: colors.fg,
                fontFamily: 'inherit',
                fontSize: 12,
              },
            }),
            h(
              'button',
              {
                type: 'button',
                onClick: () => {
                  void importPaper()
                },
                style: {
                  padding: '5px 14px',
                  borderRadius: 6,
                  border: `1px solid ${colors.border}`,
                  background: colors.accent,
                  color: '#fff',
                  cursor: 'pointer',
                },
              },
              t('library.import'),
            ),
            h(
              'button',
              {
                type: 'button',
                onClick: () => {
                  void importFolder()
                },
                style: {
                  padding: '5px 14px',
                  borderRadius: 6,
                  border: `1px solid ${colors.border}`,
                  background: 'transparent',
                  color: colors.fg,
                  cursor: 'pointer',
                },
              },
              '导入文件夹',
            ),
          ),
          libraryStatus.length > 0
            ? h(
                'p',
                { style: { margin: '0 0 8px', fontSize: 13, color: colors.muted } },
                libraryStatus,
              )
            : null,
          library.length === 0
            ? h(
                'p',
                { style: { margin: 0, fontSize: 13, color: colors.muted } },
                t('library.empty'),
              )
            : h(
                'ul',
                { style: { margin: 0, paddingLeft: 18, fontSize: 13, lineHeight: 1.7 } },
                ...library.map((row) =>
                  h(
                    'li',
                    { key: row.id, style: { marginBottom: 4 } },
                    `${row.title} · ${row.year ?? 'n.d.'} · [${row.labels.join(' / ') || '未分类'}] · ${row.readingState} `,
                    h(
                      'button',
                      {
                        type: 'button',
                        onClick: () => {
                          void openPaper(row.id)
                        },
                        style: {
                          marginLeft: 6,
                          padding: '1px 8px',
                          borderRadius: 5,
                          border: `1px solid ${colors.border}`,
                          background: 'transparent',
                          color: colors.accent,
                          cursor: 'pointer',
                          fontSize: 12,
                        },
                      },
                      '打开',
                    ),
                  ),
                ),
              ),
        ),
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
            style: {
              border: `1px solid ${colors.border}`,
              borderRadius: 10,
              padding: '16px 20px',
              marginBottom: 24,
              scrollMarginTop: 12,
            },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 12, marginBottom: 8 } },
            h('h2', { style: { fontSize: 16, margin: 0 } }, `阅读：${opened.record.title}`),
            h(
              'button',
              {
                type: 'button',
                onClick: () => setFocusReading((value) => !value),
                style: {
                  padding: '3px 10px',
                  borderRadius: 6,
                  border: `1px solid ${colors.border}`,
                  background: focusReading ? colors.accent : 'transparent',
                  color: focusReading ? '#fff' : colors.muted,
                  cursor: 'pointer',
                  fontSize: 12,
                },
              },
              focusReading ? '退出专注' : '专注阅读',
            ),
            h(
              'button',
              {
                type: 'button',
                onClick: openChatPanel,
                style: {
                  padding: '3px 12px',
                  borderRadius: 6,
                  border: 'none',
                  background: chatOpen ? colors.accent : colors.fg,
                  color: '#fff',
                  cursor: 'pointer',
                  fontSize: 12,
                  fontWeight: 600,
                },
              },
              '问 AI',
            ),
            h(
              'button',
              {
                type: 'button',
                onClick: () => {
                  void generateSummaryForPaper()
                },
                disabled: summaryPending,
                style: {
                  padding: '3px 12px',
                  borderRadius: 6,
                  border: `1px solid ${colors.border}`,
                  background: 'transparent',
                  color: colors.fg,
                  cursor: summaryPending ? 'default' : 'pointer',
                  fontSize: 12,
                  opacity: summaryPending ? 0.6 : 1,
                },
              },
              summaryPending ? '摘要生成中…' : '生成摘要',
            ),
          ),
          h(
            'div',
            { style: { display: 'flex', gap: 8, marginBottom: 8 } },
            h(
              'button',
              {
                type: 'button',
                onClick: () => {
                  void prefillFiveC()
                },
                style: {
                  padding: '5px 14px',
                  borderRadius: 6,
                  border: `1px solid ${colors.border}`,
                  background: colors.accent,
                  color: '#fff',
                  cursor: 'pointer',
                },
              },
              '预填 5C（调模型）',
            ),
            h(
              'button',
              {
                type: 'button',
                onClick: () => {
                  void saveFirstPass()
                },
                style: {
                  padding: '5px 14px',
                  borderRadius: 6,
                  border: `1px solid ${colors.border}`,
                  background: 'transparent',
                  color: colors.fg,
                  cursor: 'pointer',
                },
              },
              '保存第一遍（落盘 + 推进状态）',
            ),
          ),
          readerStatus.length > 0
            ? h(
                'p',
                { style: { margin: '0 0 8px', fontSize: 13, color: colors.muted } },
                readerStatus,
              )
            : null,
          citations.length > 0
            ? h(
                'ul',
                { style: { margin: '0 0 8px', paddingLeft: 18, fontSize: 13, lineHeight: 1.6 } },
                ...citations.map((row) =>
                  h(
                    'li',
                    {
                      key: row.id,
                      onClick: () => jumpToCitation(row),
                      title: `跳到第 ${row.page} 页并高亮原文`,
                      style: { cursor: 'pointer', marginBottom: 2 },
                    },
                    h(
                      'span',
                      { style: { color: colors.accent, marginRight: 6 } },
                      `[p${row.page}]`,
                    ),
                    `${row.text} — "${row.quote.slice(0, 60)}"`,
                  ),
                ),
              )
            : null,
          h(
            'div',
            { style: { display: 'flex', gap: 8, marginBottom: 8 } },
            h('input', {
              type: 'text',
              placeholder: 'Correctness（人写）',
              value: humanCorrectness,
              onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
                setHumanCorrectness(event.target.value),
              style: {
                flex: 1,
                padding: '5px 8px',
                borderRadius: 6,
                border: `1px solid ${colors.border}`,
                background: 'transparent',
                color: colors.fg,
              },
            }),
            h('input', {
              type: 'text',
              placeholder: 'Clarity（人写）',
              value: humanClarity,
              onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
                setHumanClarity(event.target.value),
              style: {
                flex: 1,
                padding: '5px 8px',
                borderRadius: 6,
                border: `1px solid ${colors.border}`,
                background: 'transparent',
                color: colors.fg,
              },
            }),
            h('input', {
              type: 'text',
              placeholder: 'read / skip / maybe',
              value: humanDecision,
              onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
                setHumanDecision(event.target.value),
              style: {
                width: 160,
                padding: '5px 8px',
                borderRadius: 6,
                border: `1px solid ${colors.border}`,
                background: 'transparent',
                color: colors.fg,
              },
            }),
          ),
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 } },
            h(
              'button',
              {
                type: 'button',
                disabled: currentPage <= 1,
                onClick: () => {
                  void renderPageAt(currentPage - 1)
                },
                style: {
                  padding: '3px 10px',
                  borderRadius: 6,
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
              'span',
              { style: { fontSize: 13, color: colors.muted } },
              `第 ${currentPage} / ${opened.pageCount} 页`,
            ),
            h(
              'button',
              {
                type: 'button',
                disabled: currentPage >= opened.pageCount,
                onClick: () => {
                  void renderPageAt(currentPage + 1)
                },
                style: {
                  padding: '3px 10px',
                  borderRadius: 6,
                  border: `1px solid ${colors.border}`,
                  background: 'transparent',
                  color: colors.fg,
                  cursor: currentPage >= opened.pageCount ? 'default' : 'pointer',
                  opacity: currentPage >= opened.pageCount ? 0.4 : 1,
                },
              },
              '下一页 ▶',
            ),
            h(
              'button',
              {
                type: 'button',
                onClick: () => applyZoom(zoomRef.current - 0.25),
                title: '缩小',
                style: {
                  padding: '3px 10px',
                  borderRadius: 6,
                  border: `1px solid ${colors.border}`,
                  background: 'transparent',
                  color: colors.fg,
                  cursor: 'pointer',
                },
              },
              '−',
            ),
            h(
              'span',
              { style: { fontSize: 12, color: colors.muted, minWidth: 40 } },
              `${zoomLabel}%`,
            ),
            h(
              'button',
              {
                type: 'button',
                onClick: () => applyZoom(zoomRef.current + 0.25),
                title: '放大',
                style: {
                  padding: '3px 10px',
                  borderRadius: 6,
                  border: `1px solid ${colors.border}`,
                  background: 'transparent',
                  color: colors.fg,
                  cursor: 'pointer',
                },
              },
              '+',
            ),
            h(
              'button',
              {
                type: 'button',
                onClick: () => applyZoom(1),
                title: '适配宽度',
                style: {
                  padding: '3px 10px',
                  borderRadius: 6,
                  border: `1px solid ${colors.border}`,
                  background: 'transparent',
                  color: colors.muted,
                  cursor: 'pointer',
                  fontSize: 12,
                },
              },
              '适配',
            ),
            h('span', { style: { fontSize: 12, color: colors.muted } }, '选中文字 → 高亮 / 翻译'),
            h('span', { style: { flex: 1 } }),
            h('input', {
              value: searchQuery,
              onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
                setSearchQuery(event.target.value),
              onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
                if (event.key === 'Enter') {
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
            searchHits.length > 0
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
                    `${searchIndex + 1}/${searchHits.length}`,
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
          summary !== undefined && (summary.markdown.length > 0 || summaryStatus.length > 0)
            ? h(
                'div',
                {
                  style: {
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
                  { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 } },
                  h('span', { style: { fontWeight: 600 } }, '摘要'),
                  h(
                    'span',
                    { style: { color: colors.muted } },
                    `状态：${summary.state}${summary.state === 'ai' ? '（AI 草稿）' : ''}`,
                  ),
                  h('span', { style: { flex: 1 } }),
                  h(
                    'button',
                    {
                      type: 'button',
                      onClick: () => {
                        setSummaryDraft(summary.markdown)
                        setSummaryEditing((value) => !value)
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
                    summaryEditing ? '取消编辑' : '编辑',
                  ),
                  h(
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
                    summaryPending ? '生成中…' : '重新生成',
                  ),
                ),
                summaryEditing
                  ? h(
                      'div',
                      null,
                      h('textarea', {
                        value: summaryDraft,
                        onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) =>
                          setSummaryDraft(event.target.value),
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
                            onClick: () => setSummaryEditing(false),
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
                      h(ReactMarkdown, { remarkPlugins: [remarkGfm] }, summary.markdown),
                    ),
                summaryStatus.length > 0
                  ? h('div', { style: { marginTop: 4, color: colors.muted } }, summaryStatus)
                  : null,
              )
            : null,
          noteMeta !== undefined
            ? h(
                'div',
                {
                  style: {
                    display: 'flex',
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
                    value: noteMeta.status,
                    onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
                      setNoteMeta({
                        ...noteMeta,
                        status: event.target.value as NoteMeta['status'],
                      }),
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
                  '保存元数据',
                ),
                metaStatus.length > 0
                  ? h('span', { style: { color: colors.muted } }, metaStatus)
                  : null,
              )
            : null,
          highlights.length > 0 || highlightStatus.length > 0
            ? h(
                'div',
                { style: { marginBottom: 8, fontSize: 12 } },
                h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 } },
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
                  h('span', { style: { color: colors.muted } }, `共 ${highlights.length} 条`),
                  highlightStatus.length > 0
                    ? h('span', { style: { color: colors.muted } }, highlightStatus)
                    : null,
                ),
                showHighlights && highlights.length > 0
                  ? h(
                      'ul',
                      { style: { margin: 0, paddingLeft: 4, listStyle: 'none', lineHeight: 1.7 } },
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
                            'span',
                            {
                              onClick: () => {
                                void renderPageAt(highlight.page)
                              },
                              title: '跳到该页',
                              style: { cursor: 'pointer' },
                            },
                            highlight.quote.slice(0, 60),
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
          h(
            'div',
            {
              ref: readerPaneRef,
              style: {
                position: 'relative',
                width: '100%',
                border: `1px solid ${colors.border}`,
                overflow: 'auto',
                background: '#fff',
              },
            },
            h('canvas', { ref: readerCanvasRef, style: { display: 'block' } }),
            h('div', {
              ref: readerOverlayRef,
              onMouseUp: () => {
                const chunk = chunkRef.current
                const overlay = readerOverlayRef.current
                if (chunk === undefined || overlay === null) return
                const info = chunk.selectionInfo(overlay)
                if (info === undefined || info.text.trim().length === 0) return
                if (translateTimerRef.current !== undefined) clearTimeout(translateTimerRef.current)
                translateTimerRef.current = setTimeout(() => {
                  const latestChunk = chunkRef.current
                  const latestOverlay = readerOverlayRef.current
                  if (latestChunk === undefined || latestOverlay === null) return
                  const latest = latestChunk.selectionInfo(latestOverlay)
                  if (latest === undefined) return
                  showSelectionMenu(latest.text, latest.rect, latest.start, latest.end)
                }, 200)
              },
              style: { position: 'absolute', inset: 0 },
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
                      onClick: () => setPopover(undefined),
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
                )
              : null,
          ),
        )
      : null,
    chatOpen && opened !== undefined
      ? h(
          'div',
          {
            'data-rd-chat': '1',
            style: {
              position: 'fixed',
              right: 16,
              top: 72,
              bottom: 16,
              width: 400,
              zIndex: 65,
              display: 'flex',
              flexDirection: 'column',
              background: '#fff',
              border: `1px solid ${colors.border}`,
              borderRadius: 12,
              boxShadow: '0 10px 30px rgba(0,0,0,0.18)',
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
                onClick: () => setChatOpen(false),
                style: {
                  border: 'none',
                  background: 'transparent',
                  color: colors.muted,
                  cursor: 'pointer',
                  fontSize: 15,
                  padding: 2,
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
                padding: '10px 12px',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              },
            },
            chatMessages.length === 0
              ? h(
                  'div',
                  { style: { color: colors.muted, lineHeight: 1.8 } },
                  contextSummary === undefined
                    ? '正在预读全文…'
                    : '问任何关于这篇论文的问题。回答会标注页码 [p.N]，点页码可跳回原文。',
                )
              : null,
            ...chatMessages.map((message, index) => {
              const isAssistant = message.role === 'assistant'
              return h(
                'div',
                {
                  key: `${index}-${message.role}`,
                  style: {
                    alignSelf: isAssistant ? 'flex-start' : 'flex-end',
                    maxWidth: '92%',
                    whiteSpace: isAssistant ? 'normal' : 'pre-wrap',
                    lineHeight: 1.7,
                    padding: '8px 10px',
                    borderRadius: 10,
                    background: isAssistant ? '#f5f5f5' : 'rgba(0,90,255,0.10)',
                  },
                },
                isAssistant
                  ? h(
                      'div',
                      { className: 'rd-chat-md' },
                      h(ReactMarkdown, { remarkPlugins: [remarkGfm] }, message.content),
                    )
                  : message.content,
                message.citations !== undefined && message.citations.length > 0
                  ? h(
                      'div',
                      { style: { marginTop: 6, display: 'flex', gap: 6, flexWrap: 'wrap' } },
                      ...message.citations.map((citation) =>
                        h(
                          'button',
                          {
                            key: citation.page,
                            type: 'button',
                            onClick: () => {
                              void renderPageAt(citation.page)
                            },
                            title: '跳到该页',
                            style: {
                              padding: '1px 8px',
                              borderRadius: 5,
                              border: `1px solid ${colors.border}`,
                              background: 'transparent',
                              color: colors.accent,
                              cursor: 'pointer',
                              fontSize: 11,
                            },
                          },
                          citation.label,
                        ),
                      ),
                    )
                  : null,
              )
            }),
          ),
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
                      fontSize: 11,
                      color: colors.muted,
                      whiteSpace: 'pre-wrap',
                    },
                  },
                  `引用 p.${quoteChip.page}：${quoteChip.text.slice(0, 160)}`,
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
              style: {
                padding: '8px 12px',
                borderTop: `1px solid ${colors.border}`,
                display: 'flex',
                gap: 8,
                alignItems: 'flex-end',
              },
            },
            h('textarea', {
              value: chatInput,
              onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) =>
                setChatInput(event.target.value),
              onKeyDown: (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  void sendChatQuestion()
                }
              },
              placeholder: chatPending ? '等待回答…' : '问点什么，例如：这篇论文解决什么问题？',
              rows: 2,
              style: {
                flex: 1,
                resize: 'none',
                fontFamily: 'inherit',
                fontSize: 13,
                padding: 6,
                borderRadius: 8,
                border: `1px solid ${colors.border}`,
              },
            }),
            h(
              'button',
              {
                type: 'button',
                onClick: () => {
                  void sendChatQuestion()
                },
                disabled: chatPending,
                style: {
                  padding: '6px 14px',
                  borderRadius: 8,
                  border: 'none',
                  background: colors.accent,
                  color: '#fff',
                  cursor: chatPending ? 'default' : 'pointer',
                  opacity: chatPending ? 0.6 : 1,
                },
              },
              chatPending ? '…' : '发送',
            ),
          ),
        )
      : null,
    selectionMenu !== undefined
      ? h(
          'div',
          {
            'data-rd-selection-menu': '1',
            style: {
              position: 'fixed',
              left: selectionMenu.left,
              top: selectionMenu.top,
              zIndex: 70,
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
              onClick: () => {
                void addHighlightFromSelection()
              },
              style: {
                padding: '3px 12px',
                borderRadius: 6,
                border: 'none',
                background: colors.accent,
                color: '#fff',
                cursor: 'pointer',
              },
            },
            '高亮',
          ),
          h(
            'button',
            {
              type: 'button',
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
              maxHeight: '40vh',
              overflowY: 'auto',
              zIndex: 60,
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
              onClick: () => setPopover(undefined),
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
