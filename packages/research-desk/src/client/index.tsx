import * as React from 'react'
import type { ParsedPage } from '../shared/documents.js'
import type { PaperSummary } from '../shared/library.js'
import {
  type ClientConnection,
  type ClientRpcResult,
  type LibraryImportResult,
  type PingResult,
  RPC_CHANNEL,
} from '../shared/rpc.js'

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
  selectionToCharRange(
    overlay: HTMLElement,
  ): { start: number; end: number; text: string } | undefined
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
function applyQuoteHighlight(overlay: HTMLElement, pageText: string, quote: string): void {
  const spans = Array.from(overlay.querySelectorAll<HTMLElement>('span[data-start]'))
  const tokens = quote
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter((token) => token.length > 0)
    .slice(0, 12)
    .map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  if (tokens.length === 0) return
  let match: RegExpExecArray | null = null
  try {
    match = new RegExp(tokens.join('[\\s\\S]{0,3}'), 'i').exec(pageText)
  } catch {
    match = null
  }
  if (match === null) return
  const start = match.index
  const end = start + match[0].length
  for (const span of spans) {
    const spanStart = Number(span.dataset.start ?? '-1')
    const spanEnd = Number(span.dataset.end ?? '-1')
    if (spanStart >= 0 && spanEnd > spanStart && spanStart < end && spanEnd > start) {
      span.style.backgroundColor = 'rgba(255, 214, 0, 0.35)'
    }
  }
}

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
  /** Viewport coordinates (position: fixed). */
  x: number
  y: number
  text: string
  body: string
  mode: 'translate' | 'term'
}

/** Place the popover next to the selection: right margin first, then left, clamped. */
function popoverAnchorFromRect(rect: DOMRect): { x: number; y: number } {
  const width = 380
  const height = 220
  const gap = 12
  let x = rect.right + gap
  if (x + width > window.innerWidth - 12) x = Math.max(12, rect.left - width - gap)
  const y = Math.max(12, Math.min(rect.top - 8, window.innerHeight - height - 12))
  return { x, y }
}

function selectionAnchor(): { x: number; y: number } {
  const selection = window.getSelection()
  if (selection !== null && selection.rangeCount > 0) {
    const rect = selection.getRangeAt(0).getBoundingClientRect()
    if (rect.width > 0 || rect.height > 0) return popoverAnchorFromRect(rect)
  }
  return { x: Math.max(12, window.innerWidth - 420), y: 120 }
}

function Workbench(props: WorkbenchProps): React.ReactElement {
  const t = props.t ?? ((key: string) => key)
  const bridge = useBridge(props.connection, t)
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null)
  const overlayRef = React.useRef<HTMLDivElement | null>(null)
  const chunkRef = React.useRef<PdfChunk | undefined>(undefined)
  const [pdfStatus, setPdfStatus] = React.useState<string>('')
  const [pageInfo, setPageInfo] = React.useState<string>('')
  const [selection, setSelection] = React.useState<string>('')
  const [library, setLibrary] = React.useState<PaperSummary[]>([])
  const [libraryStatus, setLibraryStatus] = React.useState<string>('')
  const [opened, setOpened] = React.useState<OpenPaperResult | undefined>(undefined)
  const [readerStatus, setReaderStatus] = React.useState<string>('')
  const [citations, setCitations] = React.useState<CitationRow[]>([])
  const [humanCorrectness, setHumanCorrectness] = React.useState('')
  const [humanClarity, setHumanClarity] = React.useState('')
  const [humanDecision, setHumanDecision] = React.useState('read')
  const [popover, setPopover] = React.useState<SelectionPopover | undefined>(undefined)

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
  const [readerPaneWidth, setReaderPaneWidth] = React.useState(0)
  const pdfBytesRef = React.useRef<Uint8Array | undefined>(undefined)
  const translateTimerRef = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [currentPage, setCurrentPage] = React.useState(1)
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
    } catch (error) {
      setLibraryStatus(
        `${t('library.importFailed')}：${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }, [pdfPath, refreshLibrary, rpc, t])

  /** Fit the PDF page to the available pane width (fallback: 1.15). */
  const computeScale = React.useCallback((pageWidth: number) => {
    const width = readerPaneRef.current?.clientWidth ?? 0
    if (width < 240) return 1.15
    return Math.max(0.5, Math.min(2.4, (width - 4) / pageWidth))
  }, [])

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
    } catch (error) {
      setLibraryStatus(`批量导入失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }, [pdfPath, refreshLibrary, rpc])

  const openPaper = React.useCallback(
    async (id: string) => {
      setReaderStatus('正在打开 PDF…')
      setLibraryStatus(`正在打开：${id}…`)
      setCitations([])
      try {
        const result = await rpc<OpenPaperResult>('paper.open', { id })
        if (result === undefined) {
          setLibraryStatus(`打开失败：${id} 的 RPC 无响应`)
          return
        }
        setOpened(result)
        setCurrentPage(result.page.page)
        setLibraryStatus(`正在读取 PDF 字节（${Math.round(result.pdfSize / 1024)} KB）…`)
        const bytes = await loadPdfBytes(result.record.id, result.pdfSize)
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
        await chunk.renderPage({
          bytes,
          pageNumber: result.page.page,
          scale: computeScale(result.page.width),
          canvas,
          overlay,
          page: result.page,
        })
        setReaderStatus(`已打开：${result.record.title} · 共 ${result.pageCount} 页`)
        setLibraryStatus('')
      } catch (error) {
        const message = `打开失败：${error instanceof Error ? error.message : String(error)}`
        setReaderStatus(message)
        setLibraryStatus(message)
      }
    },
    [loadPdfBytes, rpc],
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
        await chunk.renderPage({
          bytes,
          pageNumber,
          scale: computeScale(page.width),
          canvas,
          overlay,
          page,
        })
        setCurrentPage(pageNumber)
        setPopover(undefined)
        if (highlightQuote !== undefined) applyQuoteHighlight(overlay, page.text, highlightQuote)
        setReaderStatus(
          highlightQuote === undefined
            ? `第 ${pageNumber} / ${opened.pageCount} 页`
            : `已跳到第 ${pageNumber} 页并高亮引用`,
        )
      } catch (error) {
        setReaderStatus(`翻页失败：${error instanceof Error ? error.message : String(error)}`)
      }
    },
    [opened, rpc],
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

  const autoTranslate = React.useCallback(
    async (text: string, anchor: { x: number; y: number }) => {
      const trimmed = text.trim()
      if (trimmed.length < 2) return
      setPopover({ ...anchor, text: trimmed, body: '翻译中…', mode: 'translate' })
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
          current === undefined
            ? current
            : {
                ...current,
                body: result.cached ? `${result.translation}（缓存命中）` : result.translation,
              },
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
    [rpc],
  )

  const retranslatePopover = React.useCallback(async () => {
    if (popover === undefined) return
    await autoTranslate(popover.text, { x: popover.x, y: popover.y })
  }, [autoTranslate, popover])

  const lookupPopoverTerm = React.useCallback(async () => {
    if (popover === undefined) return
    const term = popover.text.trim().slice(0, 60)
    if (term.length === 0) return
    setPopover({ ...popover, body: '查词中…', mode: 'term' })
    try {
      const result = await rpc<{
        layer: string
        entry: { zh: string; oneLine: string; explanation?: string }
      } | null>('lookup.term', { term })
      const body =
        result === undefined || result === null
          ? `${term}：（词典未命中，模型也未给出解释）`
          : `${term} → ${result.entry.zh || '（模型解释）'}｜${result.entry.oneLine}（来源层：${result.layer}）`
      setPopover((current) => (current === undefined ? current : { ...current, body }))
      setReaderStatus('查词完成')
    } catch (error) {
      setPopover((current) =>
        current === undefined
          ? current
          : {
              ...current,
              body: `查词失败：${error instanceof Error ? error.message : String(error)}`,
            },
      )
    }
  }, [popover, rpc])

  const loadSample = React.useCallback(async () => {
    setPdfStatus('正在加载 PDF chunk 并渲染示例论文…')
    setSelection('')
    try {
      const loadChunk = globalThis.__RD_LOAD_CHUNK__
      if (typeof loadChunk !== 'function') {
        setPdfStatus('PDF chunk 加载器不可用')
        return
      }
      const chunk = await loadChunk('./client.pdf.js')
      chunkRef.current = chunk
      const canvas = canvasRef.current
      const overlay = overlayRef.current
      if (canvas === null || overlay === null) {
        setPdfStatus('渲染容器未就绪')
        return
      }
      const result = await chunk.renderSample(canvas, overlay, 1.2)
      setPageInfo(
        `${result.name} · 共 ${result.pageCount} 页 · 画布 ${Math.round(result.width)}×${Math.round(result.height)} · 页面字符 ${result.pageText.length}`,
      )
      setPdfStatus('渲染完成：在页面上拖动选中文字即可看到字符区间')
    } catch (error) {
      setPdfStatus(`渲染失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }, [])

  const onSelectionEnd = React.useCallback(() => {
    const chunk = chunkRef.current
    const overlay = overlayRef.current
    if (chunk === undefined || overlay === null) return
    const range = chunk.selectionToCharRange(overlay)
    if (range === undefined) {
      setSelection('')
      return
    }
    const preview = range.text.length > 80 ? `${range.text.slice(0, 80)}…` : range.text
    setSelection(`字符 [${range.start}, ${range.end}) · ${preview}`)
  }, [])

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
            style: {
              border: `1px solid ${colors.border}`,
              borderRadius: 10,
              padding: '16px 20px',
              marginBottom: 24,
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
            h('span', { style: { fontSize: 12, color: colors.muted } }, '选中文字会自动翻译'),
          ),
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
                const range = chunk.selectionToCharRange(overlay)
                if (range === undefined || range.text.trim().length === 0) return
                if (translateTimerRef.current !== undefined) clearTimeout(translateTimerRef.current)
                const text = range.text
                const anchor = selectionAnchor()
                translateTimerRef.current = setTimeout(() => {
                  void autoTranslate(text, anchor)
                }, 250)
              },
              style: { position: 'absolute', inset: 0 },
            }),
          ),
        )
      : null,
    hideLibrary
      ? null
      : h(
          'section',
          {
            style: {
              border: `1px solid ${colors.border}`,
              borderRadius: 10,
              padding: '16px 20px',
            },
          },
          h('h2', { style: { fontSize: 16, margin: '0 0 12px' } }, t('spike.title')),
          h(
            'button',
            {
              type: 'button',
              onClick: () => {
                void loadSample()
              },
              style: {
                padding: '6px 14px',
                borderRadius: 6,
                border: `1px solid ${colors.border}`,
                background: colors.accent,
                color: '#fff',
                cursor: 'pointer',
              },
            },
            t('spike.load'),
          ),
          h(
            'p',
            { style: { margin: '12px 0 0', color: colors.muted, fontSize: 13 } },
            pdfStatus.length > 0 ? pdfStatus : t('spike.empty'),
          ),
          pageInfo.length > 0
            ? h('p', { style: { margin: '4px 0 0', color: colors.muted, fontSize: 13 } }, pageInfo)
            : null,
          h(
            'div',
            {
              style: {
                position: 'relative',
                marginTop: 16,
                display: 'inline-block',
                border: `1px solid ${colors.border}`,
                maxWidth: '100%',
                overflow: 'auto',
              },
            },
            h('canvas', { ref: canvasRef, style: { display: 'block' } }),
            h('div', {
              ref: overlayRef,
              onMouseUp: onSelectionEnd,
              style: { position: 'absolute', inset: 0 },
            }),
          ),
          selection.length > 0
            ? h(
                'p',
                { style: { margin: '12px 0 0', fontSize: 13, color: colors.fg } },
                `${t('spike.selection')}：${selection}`,
              )
            : null,
        ),
    popover !== undefined
      ? h(
          'div',
          {
            style: {
              position: 'fixed',
              left: popover.x,
              top: popover.y,
              width: 380,
              maxWidth: 'calc(100vw - 24px)',
              maxHeight: '46vh',
              overflowY: 'auto',
              zIndex: 60,
              background: colors.surface,
              border: `1px solid ${colors.border}`,
              borderRadius: 10,
              padding: '10px 12px',
              boxShadow: '0 10px 30px rgba(0,0,0,0.22)',
              fontSize: 13,
              lineHeight: 1.55,
            },
          },
          h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                marginBottom: 6,
              },
            },
            h(
              'span',
              {
                style: {
                  color: colors.muted,
                  fontSize: 12,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  maxWidth: 280,
                },
              },
              `原文：${popover.text.slice(0, 70)}`,
            ),
            h(
              'button',
              {
                type: 'button',
                onClick: () => setPopover(undefined),
                style: {
                  border: 'none',
                  background: 'transparent',
                  color: colors.muted,
                  cursor: 'pointer',
                  fontSize: 15,
                  lineHeight: 1,
                },
              },
              '×',
            ),
          ),
          h('div', { style: { whiteSpace: 'pre-wrap', color: colors.fg } }, popover.body),
          h(
            'div',
            { style: { display: 'flex', gap: 8, marginTop: 8 } },
            h(
              'button',
              {
                type: 'button',
                onClick: () => {
                  void retranslatePopover()
                },
                style: {
                  padding: '3px 10px',
                  borderRadius: 6,
                  border: `1px solid ${colors.border}`,
                  background: colors.accent,
                  color: '#fff',
                  cursor: 'pointer',
                },
              },
              popover.mode === 'translate' ? '重译' : '翻译',
            ),
            h(
              'button',
              {
                type: 'button',
                onClick: () => {
                  void lookupPopoverTerm()
                },
                style: {
                  padding: '3px 10px',
                  borderRadius: 6,
                  border: `1px solid ${colors.border}`,
                  background: 'transparent',
                  color: colors.fg,
                  cursor: 'pointer',
                },
              },
              '查术语',
            ),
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
