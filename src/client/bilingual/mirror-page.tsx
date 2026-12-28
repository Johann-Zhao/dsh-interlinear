import * as React from 'react'
import { newDiagnosticRequestId } from '../../shared/diagnostics.js'
import {
  type InlineTranslationAttemptResult,
  type InlineTranslationRepairRequest,
  type InlineTranslationRepairResult,
  type InlineTranslationRequest,
  type InlineTranslationWaitingPhase,
  selectTranslationStatusError,
  type TranslationBriefStatus,
} from '../../shared/translate.js'
import type { HighlightEntry } from '../../shared/vault.js'
import type { ClientDiagnostics } from '../client-diagnostics.js'
import { prioritizeFirstPageUnits } from './first-page-priority.js'
import {
  BILINGUAL_MODEL_VERSION,
  type BilingualBlock,
  type BilingualGraphicBox,
  type BilingualPageModel,
  bilingualSourceUnits,
  MEDIA_FALLBACK_GRACE_MS,
  planBilingualMedia,
} from './model.js'
import {
  type PageTranslationPhase,
  PageTranslationSession,
  type PageTranslationSnapshot,
} from './page-session.js'
import {
  clearTableContinuationStore,
  getTableContinuationView,
  linkedTablePageModel,
  registerTablePageAttachment,
} from './table-continuation-store.js'
import { classifyInlineTranslationError } from './toolbar-status.js'
import { errorMessageOf, translationContextForBatch } from './translation.js'
import { paintZhHighlights, type ZhHighlightPaintReport } from './zh-text.js'

// Preserve the established MirrorPage helper imports for existing callers/tests.
export {
  linkedTablePageModel,
  prefetchTablePageAttachment,
  registerTablePageAttachment,
  tableContinuationStoreStats,
} from './table-continuation-store.js'

const h = React.createElement

export interface BilingualPageStatus {
  page: number
  phase: 'extracting' | 'translating' | 'ready' | 'error'
  /** More precise state used by the persistent toolbar. */
  state?: PageTranslationPhase
  translated: number
  pending: number
  failed: number
  total: number
  hasReferences: boolean
  refreshing?: boolean
  /** Requests currently awaiting the Host; drives busy/stop affordances (T03). */
  inFlight?: number
  error?: string
  /** Structured code matching `error`, when supplied by the Host (T09b). */
  errorCode?: string
  /** T01: media/graphics were not ready; text translates first, final crops refine later. */
  mediaFallback?: boolean
  /** T07: ready/missing/failed paper-brief state; absent on legacy replies. */
  briefStatus?: TranslationBriefStatus
  /** T03: opt-in Host waiting phase before the first real batch replies. */
  waitingPhase?: InlineTranslationWaitingPhase
  /** T03: this run is an explicit retry of missing blocks. */
  retrying?: boolean
}

/** Per-paper work retained across zoom and temporary page unmounts. */
export interface BilingualMirrorMemo {
  model?: BilingualPageModel
  extractPromise?: Promise<BilingualPageModel>
  translation?: PageTranslationSession
}

/** Cancel all retained per-page work when switching paper, vault or closing the reader. */
export function clearBilingualMemoCache(cache: Map<number, BilingualMirrorMemo>): void {
  for (const memo of cache.values()) memo.translation?.dispose()
  cache.clear()
  clearTableContinuationStore(cache)
}

export interface BilingualMirrorPageProps {
  paperId: string
  page: number
  /** Pinned PDF content identity; table link/prefetch entries never cross documents. */
  documentKey?: string
  active: boolean
  bytes: Uint8Array
  /** Target CSS width of the right page (equals the left page width). */
  displayWidth: number
  /** Unzoomed source page dimensions, used only for minimum canvas height. */
  sourceWidth: number
  sourceHeight: number
  sourceCanvas?: HTMLCanvasElement
  sourceRevision: number
  graphics?: readonly BilingualGraphicBox[]
  /** Saved highlights; only entries carrying a Chinese block selection paint here. */
  highlights?: readonly HighlightEntry[]
  includeReferences: boolean
  forceToken: number
  retryToken?: number
  /** Increment to stop the current run; accepted blocks stay visible (T03). */
  cancelToken?: number
  rpc: <T>(
    endpoint: string,
    payload?: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ) => Promise<T | undefined>
  extract: (input: { bytes: Uint8Array; pageNumber: number }) => Promise<BilingualPageModel>
  onHeight: (page: number, height: number) => void
  onStatus: (status: BilingualPageStatus) => void
  /** Optional owner hook for the in-flow retry banner (captures the real click origin). */
  onRetryRequested?: (page: number) => void
  /**
   * R06: Chinese highlight resolution report (matched/unmatched/ambiguous).
   * Undefined clears the page's notice (unmount or retranslation in progress).
   */
  onZhHighlightReport?: (page: number, report: ZhHighlightPaintReport | undefined) => void
  memoCache: Map<number, BilingualMirrorMemo>
  /** Opt-in timing reporter; undefined or disabled keeps this component silent. */
  diagnostics?: ClientDiagnostics
}

const MIRROR_CSS = `
[data-rd-mirror-page] .rd-zh-pending { display: flex; flex-direction: column; gap: .55em; }
[data-rd-mirror-page] .rd-zh-bar { display: block; height: .78em; border-radius: .24em; background: linear-gradient(90deg,#edf0f3 0%,#e1e6eb 45%,#edf0f3 100%); background-size: 220% 100%; animation: rdZhMirrorPulse 1.5s ease-in-out infinite; }
[data-rd-mirror-page] .rd-zh-retry { margin-top: .32em; padding: .18em .62em; border-radius: 6px; border: 1px solid #d0d7de; background: #fff; color: #344054; cursor: pointer; font: inherit; font-size: .78em; }
@keyframes rdZhMirrorPulse { 0% { background-position: 100% 0; } 100% { background-position: -100% 0; } }
@media (prefers-reduced-motion: reduce) { [data-rd-mirror-page] .rd-zh-bar { animation: none; } }
::highlight(rd-zh-highlights) { background-color: rgba(255, 208, 70, 0.58); color: inherit; }
`

const NO_HIGHLIGHTS: readonly HighlightEntry[] = []

/** Blocks currently intersecting the browser viewport, in reading order. */
function visibleTranslationIds(root: HTMLElement | null): string[] {
  if (root === null) return []
  const visible: string[] = []
  const viewportTop = 0
  const viewportBottom = window.innerHeight
  for (const element of root.querySelectorAll<HTMLElement>('[data-rd-flow-item]')) {
    const id = element.dataset.rdFlowItem
    if (id === undefined || id.length === 0) continue
    const rect = element.getBoundingClientRect()
    if (rect.height > 0 && rect.bottom > viewportTop && rect.top < viewportBottom) {
      visible.push(id)
    }
  }
  return visible
}

export interface BilingualTypeScale {
  bodyPx: number
  titlePx: number
  headingPx: number
  captionPx: number
  metaPx: number
}

/** Short page-level note describing which quality recipe the Host used. */
export function briefStatusLabel(status: TranslationBriefStatus | undefined): string | undefined {
  if (status === 'missing') return '无可用论文简报 · 按通用学术规则翻译'
  if (status === 'failed') return '论文简报准备失败 · 按通用学术规则翻译'
  return undefined
}

/**
 * Chinese is denser than the source Latin text, so its independent page uses
 * a smaller but still comfortable reading scale. Width changes are continuous;
 * no font work depends on PDF extraction or translation state.
 */
export function bilingualTypeScale(displayWidth: number): BilingualTypeScale {
  const width = Number.isFinite(displayWidth) ? Math.max(1, displayWidth) : 740
  const bodyPx = Math.max(14, Math.min(18, width * 0.0185))
  return {
    bodyPx,
    titlePx: Math.max(23, Math.round(bodyPx * 1.55)),
    headingPx: Math.round(bodyPx * 1.27),
    captionPx: Math.max(13, Math.round(bodyPx * 9) / 10),
    metaPx: Math.max(12, Math.round(bodyPx * 8.2) / 10),
  }
}

function blockGeometry(
  block: BilingualBlock,
  modelWidth: number,
  modelHeight: number,
): { x: number; y: number; width: number; height: number } {
  return {
    x: Math.max(0, (block.x / modelWidth) * 100),
    y: Math.max(0, (block.y / modelHeight) * 100),
    width: Math.min(100, Math.max(0, (block.width / modelWidth) * 100)),
    height: Math.max(0, (block.height / modelHeight) * 100),
  }
}

function ArtBlock(props: {
  block: BilingualBlock
  displayWidth: number
  modelWidth: number
  sourceCanvas?: HTMLCanvasElement
  sourceRevision: number
  bodyPx: number
  children?: React.ReactNode
}): React.ReactElement {
  const { block, displayWidth, modelWidth, sourceCanvas, sourceRevision, bodyPx } = props
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null)
  const hasSource = sourceCanvas !== undefined && sourceCanvas.width > 0 && sourceCanvas.height > 0
  React.useEffect(() => {
    const destination = canvasRef.current
    if (destination === null || !hasSource) return
    const pixelScale = sourceCanvas.width / modelWidth
    const sx = Math.max(0, block.x * pixelScale)
    const sy = Math.max(0, block.y * pixelScale)
    const sw = Math.min(sourceCanvas.width - sx, block.width * pixelScale)
    const sh = Math.min(sourceCanvas.height - sy, block.height * pixelScale)
    if (!(sw >= 1) || !(sh >= 1)) return
    destination.width = Math.max(1, Math.round(sw))
    destination.height = Math.max(1, Math.round(sh))
    const context = destination.getContext('2d')
    if (context === null) return
    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = 'high'
    context.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, destination.width, destination.height)
    destination.dataset.cropped = '1'
  }, [
    block.x,
    block.y,
    block.width,
    block.height,
    modelWidth,
    sourceCanvas,
    sourceRevision,
    hasSource,
  ])
  const isFormula = block.kind === 'formula'
  const cropWidth = (block.width / modelWidth) * displayWidth
  const widthPx = isFormula
    ? Math.max(24, Math.min(displayWidth, cropWidth))
    : Math.max(40, cropWidth)
  const style: React.CSSProperties = {
    margin: `${bodyPx * 0.55}px auto ${bodyPx * 0.55}px`,
    maxWidth: '100%',
    breakInside: 'avoid',
  }
  const continuedTable = block.kind === 'table' && block.continued === true
  return h(
    'figure',
    {
      'data-rd-block': block.id,
      'data-rd-kind': block.kind,
      style: { ...style },
      ...(block.kind === 'table'
        ? {
            'data-rd-table-continued': continuedTable ? '1' : '0',
            ...(block.continuationOf === undefined
              ? {}
              : { 'data-rd-table-continuation-of': block.continuationOf }),
            ...(block.continuedTo === undefined
              ? {}
              : { 'data-rd-table-continued-to': block.continuedTo }),
          }
        : {}),
    },
    continuedTable
      ? h(
          'span',
          {
            'data-rd-continuation-badge': '1',
            style: {
              display: 'inline-block',
              marginBottom: 4,
              padding: '1px 8px',
              borderRadius: 999,
              background: '#f2f4f7',
              color: '#475467',
              fontSize: Math.max(11, bodyPx * 0.75),
            },
          },
          '续表',
        )
      : null,
    hasSource
      ? h('canvas', {
          ref: canvasRef,
          'data-rd-art': block.kind,
          'data-rd-art-for': block.id,
          'data-rd-art-x': block.x.toFixed(2),
          'data-rd-art-y': block.y.toFixed(2),
          'data-rd-art-width': block.width.toFixed(2),
          'data-rd-art-height': block.height.toFixed(2),
          'aria-label': isFormula
            ? '原论文公式（原文）'
            : block.kind === 'table'
              ? continuedTable
                ? '原论文续表（原文）'
                : '原论文表格（原文）'
              : '原论文插图（原文）',
          style: {
            display: 'block',
            width: `${widthPx}px`,
            maxWidth: '100%',
            height: 'auto',
            ...(isFormula ? { margin: '0 auto' } : {}),
          },
        })
      : h(
          'div',
          {
            'data-rd-art-missing': block.kind,
            role: 'note',
            style: {
              border: '1px dashed #c3cbd5',
              borderRadius: 8,
              padding: '14px 18px',
              color: '#667085',
              textAlign: 'center',
              fontSize: Math.max(13, bodyPx * 0.85),
              lineHeight: 1.6,
              background: '#fbfcfd',
            },
          },
          isFormula
            ? '原公式见左页（以原始 PDF 为准）'
            : block.kind === 'table'
              ? '原表见左页（本页暂无可裁剪的图形边界，表题译文见下）'
              : '原图见左页（本页暂无可裁剪的图形边界）',
        ),
    props.children,
  )
}

function metaRows(blocks: readonly BilingualBlock[]): Array<{ key: string; text: string }> {
  const rows: Array<{ y: number; parts: string[]; key: string }> = []
  for (const block of blocks) {
    if (block.kind !== 'meta') continue
    const previous = rows.at(-1)
    if (
      previous !== undefined &&
      Math.abs(previous.y - block.y) <= Math.max(2, block.fontSize * 0.22)
    ) {
      previous.parts.push(block.text)
    } else {
      rows.push({ y: block.y, parts: [block.text], key: block.id })
    }
  }
  return rows.map((row) => ({ key: row.key, text: row.parts.join('　·　') }))
}

/**
 * Independent readable Chinese page for one source PDF page. It never edits or
 * overlays the original text layer: source pixels are only copied into figure
 * crops, while all prose is re-typeset as ordinary HTML.
 */
export function BilingualMirrorPage(props: BilingualMirrorPageProps): React.ReactElement {
  const {
    paperId,
    page,
    documentKey,
    active,
    bytes,
    displayWidth,
    sourceWidth,
    sourceHeight,
    sourceCanvas,
    sourceRevision,
    graphics,
    highlights = NO_HIGHLIGHTS,
    includeReferences,
    forceToken,
    retryToken,
    cancelToken,
    rpc,
    extract,
    onHeight,
    onStatus,
    onRetryRequested,
    onZhHighlightReport,
    memoCache,
    diagnostics,
  } = props
  const memoRef = React.useRef<BilingualMirrorMemo | undefined>(undefined)
  if (memoRef.current === undefined) {
    let entry = memoCache.get(page)
    if (entry === undefined) {
      entry = {}
      memoCache.set(page, entry)
    }
    memoRef.current = entry
  }
  const memo = memoRef.current
  const rootRef = React.useRef<HTMLElement | null>(null)
  const diagnosticsRef = React.useRef(diagnostics)
  diagnosticsRef.current = diagnostics
  const diagnosticsFaultedRef = React.useRef(false)
  const diagnosticsOn = React.useCallback((): boolean => {
    if (diagnosticsFaultedRef.current) return false
    const reporter = diagnosticsRef.current
    if (reporter === undefined) return false
    try {
      return reporter.isEnabled === true
    } catch {
      // Opt-in diagnostics must never make translation fail. Latch the safe
      // silent path; no error detail is logged or sent.
      diagnosticsFaultedRef.current = true
      return false
    }
  }, [])
  const [model, setModel] = React.useState<BilingualPageModel | undefined>(memo.model)
  const [extracting, setExtracting] = React.useState(memo.model === undefined)
  const [extractError, setExtractError] = React.useState<string>()
  const [extractNonce, setExtractNonce] = React.useState(0)
  const session = React.useMemo(() => {
    if (memo.translation === undefined) {
      memo.translation = new PageTranslationSession(paperId, page, {
        maxChars: 1600,
        maxUnits: 6,
        // E01: while diagnostics are off the session never asks for a UUID;
        // a later opt-in Host ping can still allocate ids for new runs.
        diagnosticsEnabled: diagnosticsOn,
      })
    }
    return memo.translation
  }, [diagnosticsOn, memo, page, paperId])
  const lastForceToken = React.useRef(forceToken)
  const lastRetryToken = React.useRef(retryToken)
  const lastCancelToken = React.useRef(cancelToken)
  const [mediaFallbackReady, setMediaFallbackReady] = React.useState(false)
  const previousModelRef = React.useRef(model)
  const mediaPlan = React.useMemo(
    () =>
      planBilingualMedia({
        ...(model === undefined ? {} : { model }),
        ...(graphics === undefined ? {} : { graphics }),
        hasSourceCanvas: sourceCanvas !== undefined,
        fallbackElapsed: mediaFallbackReady && previousModelRef.current === model,
      }),
    [graphics, mediaFallbackReady, model, sourceCanvas],
  )
  const baseDisplayModel = mediaPlan.displayModel
  const mediaFallback = mediaPlan.mode === 'fallback'
  const attachmentStore = getTableContinuationView(memoCache)
  const attachmentVersion = React.useSyncExternalStore(
    attachmentStore.subscribe,
    attachmentStore.getVersion,
    attachmentStore.getVersion,
  )
  const displayModel = React.useMemo(() => {
    // Read the registry version so a sibling page's registration invalidates
    // this cached link even though the store object itself is stable.
    void attachmentVersion
    return baseDisplayModel === undefined
      ? undefined
      : linkedTablePageModel(memoCache, {
          paperId,
          bytes,
          page,
          ...(documentKey === undefined ? {} : { documentKey }),
          base: baseDisplayModel,
        })
  }, [attachmentVersion, baseDisplayModel, bytes, documentKey, memoCache, page, paperId])
  const blocks = displayModel?.blocks ?? []
  const units = React.useMemo(
    () => (displayModel === undefined ? [] : bilingualSourceUnits(displayModel, includeReferences)),
    [displayModel, includeReferences],
  )
  const unitsRef = React.useRef(units)
  unitsRef.current = units
  const translation: PageTranslationSnapshot = React.useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
    session.getSnapshot,
  )
  const layoutReadyRef = React.useRef(false)
  const attemptRef = React.useRef<{
    id?: string
    startedAt?: number
    layoutLogged?: boolean
    firstPainted?: boolean
    ended?: boolean
    batchCount?: number
  }>({})

  React.useEffect(() => {
    if (previousModelRef.current === model) return
    previousModelRef.current = model
    setMediaFallbackReady(false)
  }, [model])

  React.useEffect(() => {
    if (model === undefined) return
    if (mediaPlan.mode === 'ready') {
      setMediaFallbackReady(false)
      return
    }
    if (mediaPlan.mode !== 'waiting' || !active) return
    // Bounded grace only while this page is active and its text is stable.
    // Unmount/page switches or an inactive page clear this timer; no setState
    // can arrive for another page or an abandoned wait.
    const timer = setTimeout(() => {
      setMediaFallbackReady(true)
    }, MEDIA_FALLBACK_GRACE_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [active, mediaPlan.mode, model])

  React.useEffect(() => {
    if (
      baseDisplayModel === undefined ||
      (mediaPlan.mode !== 'ready' && mediaPlan.mode !== 'fallback')
    ) {
      return
    }
    registerTablePageAttachment(memoCache, {
      paperId,
      bytes,
      page,
      ...(documentKey === undefined ? {} : { documentKey }),
      model: baseDisplayModel,
    })
  }, [baseDisplayModel, bytes, documentKey, mediaPlan.mode, memoCache, page, paperId])

  const diagReport = React.useCallback(
    (data: Record<string, unknown>, expectedRequestId?: string): void => {
      if (!diagnosticsOn()) return
      const reporter = diagnosticsRef.current
      const attempt = attemptRef.current
      if (reporter === undefined) return
      if (attempt.id === undefined || attempt.id === '' || attempt.startedAt === undefined) return
      if (expectedRequestId !== undefined && attempt.id !== expectedRequestId) return
      reporter.report('page-attempt', {
        requestId: attempt.id,
        page,
        elapsedMs: Date.now() - attempt.startedAt,
        ...data,
      })
    },
    [diagnosticsOn, page],
  )

  const beginAttempt = React.useCallback(
    (nextId: string): void => {
      if (!diagnosticsOn()) return
      if (nextId.length === 0) return
      const attempt = attemptRef.current
      attempt.id = nextId
      attempt.startedAt = Date.now()
      attempt.layoutLogged = false
      // A refresh/retry keeps already accepted text visible. Do not report
      // that old paint as the new attempt's first painted paragraph.
      attempt.firstPainted =
        rootRef.current?.querySelector('[data-rd-flow-item] [data-rd-zh="1"]') !== null &&
        rootRef.current !== null
      attempt.ended = false
      attempt.batchCount = 0
      diagReport({ stage: 'request-start', elapsedMs: 0 })
      if (layoutReadyRef.current) {
        attempt.layoutLogged = true
        const current = unitsRef.current
        diagReport({
          stage: 'layout-ready',
          blocks: current.length,
          chars: current.reduce((sum, unit) => sum + unit.text.length, 0),
        })
      }
    },
    [diagReport, diagnosticsOn],
  )

  // Start a new timing attempt when the page first becomes active or after
  // refresh/retry rotated the session's correlation id.
  React.useEffect(() => {
    if (!active) return
    if (translation.attemptId === '') return
    if (attemptRef.current.id === translation.attemptId) return
    // A remount that already has its extracted model (and possibly cached
    // translation) has no fresh work yet. Do not open a synthetic attempt or
    // let old zh DOM masquerade as a new first paint; real request work will
    // start the attempt from the request handler below when it happens.
    if (model !== undefined || translation.inFlight > 0) return
    beginAttempt(translation.attemptId)
  }, [active, beginAttempt, model, translation.attemptId, translation.inFlight])

  React.useEffect(() => {
    if (memo.model !== undefined) {
      setModel(memo.model)
      setExtracting(false)
      return
    }
    let alive = true
    setExtracting(true)
    setExtractError(undefined)
    let task = memo.extractPromise
    if (task === undefined) {
      task = Promise.resolve()
        .then(() => extract({ bytes, pageNumber: page }))
        .then((next) => {
          memo.model = next
          return next
        })
        .finally(() => {
          delete memo.extractPromise
        })
      memo.extractPromise = task
    }
    task.then(
      (next) => {
        if (!alive) return
        setModel(next)
        setExtracting(false)
      },
      (error: unknown) => {
        if (!alive) return
        setExtracting(false)
        setExtractError(errorMessageOf(error))
      },
    )
    return () => {
      alive = false
    }
  }, [bytes, extract, memo, page, extractNonce])

  React.useEffect(() => {
    if (model === undefined || mediaPlan.mode === 'extracting' || mediaPlan.mode === 'waiting') {
      // Normal path: media boundaries come from the painted source page and
      // sending prose earlier could spend requests on cells the crop covers.
      // After the bounded grace, fallback mode intentionally sends the stable
      // text-only block set and refines it when late graphics arrive.
      session.setActive(false)
      return
    }
    layoutReadyRef.current = true
    session.configure(
      async (batch, options) => {
        // E01: a run that started while diagnostics were off keeps its empty
        // requestId even if the Host ping turns diagnostics on mid-run. Never
        // send '' to the Host, never begin an empty attempt, and wait for the
        // next refresh/retry run to allocate a real correlation id.
        const requestId =
          diagnosticsOn() && options.requestId !== '' ? options.requestId : undefined
        if (requestId !== undefined) {
          const attempt = attemptRef.current
          if (attempt.id !== requestId || attempt.startedAt === undefined) {
            beginAttempt(requestId)
          }
          attempt.batchCount = (attempt.batchCount ?? 0) + 1
          diagReport(
            {
              stage: 'queue-start',
              batch: attempt.batchCount,
              blocks: batch.length,
              chars: batch.reduce((sum, unit) => sum + unit.text.length, 0),
            },
            requestId,
          )
        }
        const context = translationContextForBatch(unitsRef.current, batch)
        const payload: InlineTranslationRequest = {
          id: paperId,
          page,
          extractionVersion: BILINGUAL_MODEL_VERSION,
          ...(requestId === undefined ? {} : { requestId }),
          includeReferences,
          force: options.force,
          // T07b: this client understands pendingIds and follows up only the
          // deferred ids; older cached clients omit the opt-in and stay settled.
          acceptDeferredPartial: true,
          // T03: opt in to synthetic waiting phases and acknowledge the phase
          // the session has already painted before advancing that Host stage.
          ...(options.acceptWaitingPhases === true ? { acceptWaitingPhases: true } : {}),
          ...(options.acknowledgedWaitingPhase === undefined
            ? {}
            : { acknowledgedWaitingPhase: options.acknowledgedWaitingPhase }),
          ...(context === undefined ? {} : { context }),
          units: [...batch],
        }
        const result = await rpc<InlineTranslationAttemptResult>(
          'translate.attempt',
          payload as unknown as Record<string, unknown>,
          { signal: options.signal },
        )
        if (result === undefined) throw new Error('翻译服务没有返回结果')
        return result
      },
      async (request: InlineTranslationRepairRequest, options) => {
        const requestId =
          diagnosticsOn() && options.requestId !== '' ? options.requestId : undefined
        if (requestId !== undefined) {
          diagReport({ stage: 'repair-sent' }, requestId)
        }
        const payload: InlineTranslationRepairRequest = {
          ...request,
          ...(requestId === undefined ? {} : { requestId }),
        }
        const result = await rpc<InlineTranslationRepairResult>(
          'translate.repair',
          payload as unknown as Record<string, unknown>,
          { signal: options.signal },
        )
        if (result === undefined) throw new Error('返修服务没有返回结果')
        return result
      },
    )
    if (active) {
      const attempt = attemptRef.current
      if (
        translation.attemptId !== '' &&
        attempt.id === translation.attemptId &&
        attempt.layoutLogged !== true
      ) {
        attempt.layoutLogged = true
        diagReport(
          {
            stage: 'layout-ready',
            blocks: units.length,
            chars: units.reduce((sum, unit) => sum + unit.text.length, 0),
          },
          translation.attemptId,
        )
      }
    }
    const visibleIds = visibleTranslationIds(rootRef.current)
    session.setUnits(
      prioritizeFirstPageUnits(units, {
        visibleIds,
      }),
    )
    session.setActive(active)
  }, [
    active,
    beginAttempt,
    diagReport,
    diagnosticsOn,
    includeReferences,
    mediaPlan.mode,
    model,
    paperId,
    page,
    rpc,
    session,
    units,
  ])

  React.useEffect(
    () => () => {
      // Unmounting may only be zoom or a temporarily far page. Keep accepted
      // text in the memo; passive deactivation lets the in-flight batch finish.
      session.setActive(false)
    },
    [session],
  )

  React.useEffect(() => {
    if (model === undefined || forceToken === lastForceToken.current) return
    lastForceToken.current = forceToken
    const nextId = diagnosticsOn() ? newDiagnosticRequestId() : undefined
    if (nextId === undefined) {
      session.refresh()
      return
    }
    session.refresh(nextId)
  }, [diagnosticsOn, forceToken, model, session])

  React.useEffect(() => {
    if (model === undefined || retryToken === lastRetryToken.current) return
    lastRetryToken.current = retryToken
    const nextId = diagnosticsOn() ? newDiagnosticRequestId() : undefined
    if (nextId === undefined) {
      session.retry()
      return
    }
    session.retry(nextId)
  }, [diagnosticsOn, model, retryToken, session])

  React.useEffect(() => {
    if (cancelToken === undefined || cancelToken === lastCancelToken.current) return
    lastCancelToken.current = cancelToken
    session.cancel()
  }, [cancelToken, session])

  const translatedCount = translation.translated
  const failedCount = translation.failedCount
  const pendingCount = translation.pending
  const hasReferences = model?.blocks.some((block) => block.reference) ?? false
  const firstFailedId = units.find((unit) => translation.failed[unit.id] !== undefined)?.id
  const firstFailedMessage =
    firstFailedId === undefined ? undefined : translation.failed[firstFailedId]
  const statusError = selectTranslationStatusError({
    extractError,
    error: translation.error,
    errorCode: translation.errorCode,
    refreshError: translation.refreshError,
    refreshErrorCode: translation.refreshErrorCode,
    firstFailedMessage,
  })
  const error = statusError.error
  const errorCode = statusError.errorCode
  const retryableError = classifyInlineTranslationError(errorCode) === 'retryable'
  const translating = translation.inFlight > 0 || (active && translation.phase === 'queued')
  const showSkeleton =
    active &&
    units.length > 0 &&
    (translation.inFlight > 0 ||
      (translation.phase === 'queued' && translation.refreshError === undefined))
  const phase: BilingualPageStatus['phase'] = extracting
    ? 'extracting'
    : extractError !== undefined
      ? 'error'
      : displayModel === undefined
        ? 'extracting'
        : translating
          ? 'translating'
          : (translation.phase === 'waitingRetry' || translation.refreshError !== undefined) &&
              translatedCount === 0
            ? 'error'
            : 'ready'
  const pageMinHeight = Math.round(displayWidth * (sourceHeight / Math.max(1, sourceWidth)))
  const { bodyPx, titlePx, headingPx, captionPx, metaPx } = bilingualTypeScale(displayWidth)
  // Only flag a degraded recipe. A ready brief is the quiet, expected state and
  // needs no banner on every page; retrying happens through the existing
  // "重译本页" action (subject to the Host's brief-failure cooldown).
  const briefLabel = briefStatusLabel(translation.briefStatus)
  const briefNotice =
    briefLabel === undefined
      ? null
      : h(
          'div',
          {
            key: 'brief-status',
            'data-rd-brief-status': translation.briefStatus,
            role: 'status',
            title:
              translation.briefStatus === 'failed'
                ? '论文简报暂时不可用；稍后可点上方「重译本页」重新尝试术语简报。'
                : '本次直接使用了已有译文缓存；重译本页时会准备论文简报。',
            style: {
              margin: `0 0 ${Math.max(10, bodyPx * 0.6)}px`,
              padding: '3px 8px',
              borderRadius: 5,
              border: '1px solid #e4e7ec',
              background: '#f9fafb',
              color: '#667085',
              fontSize: Math.max(11, bodyPx * 0.76),
              lineHeight: 1.5,
              textAlign: 'center',
              breakInside: 'avoid',
            },
          },
          briefLabel,
        )
  const padX = Math.max(20, Math.round(displayWidth * 0.065))
  const gapPx = Math.max(18, Math.round(displayWidth * 0.04))
  // Below this page width a second Chinese column would fall under roughly
  // twelve characters per line. Keep readable type size and linearize the
  // source columns instead of squeezing them.
  const useTwoColumns = displayModel?.columns === 2 && displayWidth >= 620

  React.useEffect(() => {
    const element = rootRef.current
    if (element === null) return
    let last = -1
    const report = (): void => {
      const next = Math.ceil(element.getBoundingClientRect().height)
      if (next > 0 && Math.abs(next - last) >= 1) {
        last = next
        onHeight(page, next)
      }
    }
    report()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(report)
    observer.observe(element)
    return () => observer.disconnect()
  }, [onHeight, page])

  // Saved Chinese highlights are native CSS Ranges, rebuilt after React
  // commits new translation text. No text nodes are wrapped or mutated.
  React.useEffect(() => {
    const article = rootRef.current
    if (article === null) return
    // R06: do not raise a mismatch alarm while this page is still translating
    // (blocks are not in the DOM yet); report only once translation settled.
    const reportable = pendingCount === 0 && translatedCount > 0
    return paintZhHighlights(article, paperId, page, highlights, (report) => {
      if (report === undefined) {
        onZhHighlightReport?.(page, undefined)
        return
      }
      if (reportable) onZhHighlightReport?.(page, report)
    })
  }, [
    paperId,
    page,
    highlights,
    translation,
    model,
    includeReferences,
    onZhHighlightReport,
    pendingCount,
    translatedCount,
  ])

  React.useEffect(() => {
    const status: BilingualPageStatus = {
      page,
      phase,
      state: displayModel === undefined ? 'idle' : translation.phase,
      translated: translatedCount,
      pending: pendingCount,
      failed: failedCount,
      total: units.length,
      hasReferences,
      refreshing: translation.refreshing,
      inFlight: translation.inFlight,
      ...(error === undefined ? {} : { error }),
      ...(errorCode === undefined ? {} : { errorCode }),
      ...(mediaFallback ? { mediaFallback: true } : {}),
      ...(translation.briefStatus === undefined ? {} : { briefStatus: translation.briefStatus }),
      ...(translation.waitingPhase === undefined ? {} : { waitingPhase: translation.waitingPhase }),
      ...(translation.retrying ? { retrying: true } : {}),
    }
    onStatus(status)
  }, [
    onStatus,
    page,
    phase,
    translatedCount,
    pendingCount,
    failedCount,
    units.length,
    hasReferences,
    error,
    errorCode,
    mediaFallback,
    displayModel,
    translation.phase,
    translation.refreshing,
    translation.inFlight,
    translation.briefStatus,
    translation.waitingPhase,
    translation.retrying,
  ])

  // Client-side milestones for opt-in timing only. When diagnostics are off
  // (or disabled) these effects return before touching the DOM or clocks.
  React.useEffect(() => {
    if (!diagnosticsOn()) return
    const reporter = diagnosticsRef.current
    const attempt = attemptRef.current
    if (reporter === undefined) return
    if (
      attempt.id === undefined ||
      attempt.id === '' ||
      attempt.startedAt === undefined ||
      attempt.firstPainted === true
    ) {
      return
    }
    if (translation.attemptId !== attempt.id) return
    const root = rootRef.current
    if (root === null) return
    const painted = root.querySelectorAll('[data-rd-flow-item] [data-rd-zh="1"]')
    if (painted.length === 0) return
    attempt.firstPainted = true
    reporter.report('page-attempt', {
      requestId: attempt.id,
      page,
      stage: 'first-paint',
      elapsedMs: Date.now() - attempt.startedAt,
      blocks: painted.length,
    })
  })

  React.useEffect(() => {
    if (!diagnosticsOn()) return
    const reporter = diagnosticsRef.current
    const attempt = attemptRef.current
    if (reporter === undefined) return
    if (attempt.id === undefined || attempt.startedAt === undefined || attempt.ended === true)
      return
    if (translation.attemptId !== attempt.id) return
    if (translation.inFlight > 0 || translation.refreshing) return
    const phase = translation.phase
    if (phase !== 'complete' && phase !== 'waitingRetry' && phase !== 'cancelled') {
      return
    }
    attempt.ended = true
    const status =
      translation.refreshError !== undefined
        ? 'failed'
        : phase === 'complete'
          ? 'complete'
          : phase === 'cancelled'
            ? 'cancelled'
            : 'failed'
    reporter.report('page-attempt', {
      requestId: attempt.id,
      page,
      stage: 'page-end',
      status,
      elapsedMs: Date.now() - attempt.startedAt,
      blocks: translation.total,
      translatedBlocks: translation.translated,
      failedBlocks: translation.failedCount,
      missingBlocks: translation.pending,
    })
  })

  const textStyle = (block: BilingualBlock): React.CSSProperties => {
    if (block.kind === 'paragraph' || block.kind === 'caption') {
      return {
        margin: `0 0 ${block.kind === 'caption' ? bodyPx * 0.78 : bodyPx * 0.82}px`,
        fontSize: block.kind === 'caption' ? captionPx : bodyPx,
        lineHeight: block.kind === 'caption' ? 1.62 : 1.72,
        color: block.kind === 'caption' ? '#445064' : '#202a36',
        textAlign: block.kind === 'caption' ? 'left' : 'justify',
        overflowWrap: 'anywhere',
        wordBreak: 'normal',
        lineBreak: 'strict',
      }
    }
    if (block.kind === 'heading') {
      return {
        margin: `${bodyPx * 0.42}px 0 ${bodyPx * 0.52}px`,
        fontSize: headingPx,
        lineHeight: 1.42,
        fontWeight: 700,
        color: '#111827',
        overflowWrap: 'anywhere',
      }
    }
    return {}
  }

  const renderOriginalText = (
    block: BilingualBlock,
    options: { muted?: boolean; failed?: boolean } = {},
  ): React.ReactElement => {
    const style = textStyle(block)
    if (options.failed === true) {
      return h(
        'div',
        {
          'data-rd-block': block.id,
          'data-rd-kind': block.kind,
          'data-rd-failed': '1',
          lang: 'en',
          style: {
            ...style,
            padding: `${bodyPx * 0.35}px ${bodyPx * 0.65}px`,
            borderLeft: '3px solid #e4a3a3',
            background: '#fffafa',
            color: '#4b5563',
            textAlign: 'left',
          },
        },
        h(
          'span',
          { style: { display: 'inline-block', marginRight: 6, color: '#a33a3a', fontWeight: 600 } },
          '译',
        ),
        block.text,
      )
    }
    return h(
      block.kind === 'paragraph' || block.kind === 'caption' || block.kind === 'heading'
        ? 'div'
        : 'div',
      {
        'data-rd-block': block.id,
        'data-rd-kind': block.kind,
        'data-rd-source-text': '1',
        lang: 'en',
        style: {
          ...style,
          ...(options.muted === true ? { color: '#5b6675' } : {}),
        },
      },
      block.text,
    )
  }

  const renderSkeleton = (block: BilingualBlock): React.ReactElement => {
    const base = textStyle(block)
    const widths =
      block.kind === 'title'
        ? ['62%']
        : block.kind === 'heading'
          ? ['48%']
          : block.kind === 'caption'
            ? ['90%', '64%']
            : ['100%', '96%', '68%']
    return h(
      'div',
      {
        'data-rd-block': block.id,
        'data-rd-kind': block.kind,
        'data-rd-pending': '1',
        'aria-label': '正在翻译',
        role: 'status',
        style: {
          ...base,
          textAlign: 'left',
          ...(block.kind === 'title' || block.kind === 'heading'
            ? { marginLeft: 'auto', marginRight: 'auto' }
            : {}),
        },
      },
      h(
        'div',
        { className: 'rd-zh-pending', 'aria-hidden': 'true' },
        widths.map((width, index) =>
          h('span', {
            key: `${block.id}-bar-${index}`,
            className: 'rd-zh-bar',
            style: {
              width,
              height: `${Math.max(9, Math.round(((base.fontSize as number | undefined) ?? bodyPx) * 0.72))}px`,
              marginLeft: block.kind === 'title' || block.kind === 'heading' ? 'auto' : undefined,
              marginRight: block.kind === 'title' || block.kind === 'heading' ? 'auto' : undefined,
            },
          }),
        ),
      ),
    )
  }

  const renderProse = (block: BilingualBlock): React.ReactElement => {
    const allowed = block.translatable && (!block.reference || includeReferences)
    const zh = allowed ? (translation.zh[block.id] ?? '').trim() : ''
    const twoColumns = useTwoColumns
    const spanAll = twoColumns && block.lane === 'full'
    const geometry =
      displayModel === undefined
        ? { x: 0, y: 0, width: 0, height: 0 }
        : blockGeometry(block, displayModel.width, displayModel.height)
    const wrapperStyle: React.CSSProperties = {
      ...(spanAll ? { columnSpan: 'all' } : {}),
      breakInside: block.kind === 'paragraph' ? 'auto' : 'avoid',
    }
    let content: React.ReactElement
    if (block.kind === 'figure' || block.kind === 'table' || block.kind === 'formula') {
      content = h(ArtBlock, {
        block,
        displayWidth,
        modelWidth: displayModel?.width ?? 612,
        ...(sourceCanvas === undefined ? {} : { sourceCanvas }),
        sourceRevision,
        bodyPx,
        children: h(
          'figcaption',
          {
            'data-rd-art-caption': block.id,
            style: { display: 'none' },
          },
          block.kind === 'formula'
            ? '原公式保留'
            : block.kind === 'table'
              ? block.continued === true
                ? '续表保留'
                : '原表保留'
              : '原图保留',
        ),
      })
      return h('div', { key: block.id, style: wrapperStyle }, content)
    }
    if (zh) {
      content = h(
        block.kind === 'paragraph' || block.kind === 'caption' || block.kind === 'heading'
          ? 'div'
          : 'div',
        {
          'data-rd-block': block.id,
          'data-rd-kind': block.kind,
          'data-rd-zh': '1',
          lang: 'zh-CN',
          style: textStyle(block),
        },
        zh,
      )
    } else if (allowed && showSkeleton && translation.failed[block.id] === undefined) {
      content = renderSkeleton(block)
    } else if (allowed && active && translation.failed[block.id] !== undefined) {
      content = renderOriginalText(block, { failed: true })
    } else if (block.reference && !includeReferences) {
      content = renderOriginalText({ ...block }, { muted: true })
    } else {
      content = renderOriginalText(block, { muted: active })
    }
    return h(
      'div',
      {
        key: block.id,
        'data-rd-flow-item': block.id,
        'data-rd-span-all': spanAll ? '1' : undefined,
        'data-rd-src-x': geometry.x.toFixed(2),
        'data-rd-src-y': geometry.y.toFixed(2),
        style: { ...wrapperStyle, ...(spanAll ? { width: '100%' } : {}) },
      },
      content,
    )
  }

  const titleBlocks = blocks.filter((block) => block.kind === 'title')
  const meta = metaRows(blocks)
  const flow = blocks.filter((block) => block.kind !== 'title' && block.kind !== 'meta')
  const renderTitle = (block: BilingualBlock): React.ReactElement => {
    const zh = (translation.zh[block.id] ?? '').trim()
    if (zh) {
      return h(
        'h1',
        {
          key: block.id,
          'data-rd-block': block.id,
          'data-rd-kind': 'title',
          'data-rd-zh': '1',
          lang: 'zh-CN',
          style: {
            margin: `0 0 ${bodyPx * 0.65}px`,
            fontSize: titlePx,
            lineHeight: 1.3,
            fontWeight: 700,
            letterSpacing: '0.005em',
            textAlign: 'center',
            color: '#111827',
            overflowWrap: 'anywhere',
          },
        },
        zh,
      )
    }
    if (showSkeleton && translation.failed[block.id] === undefined) {
      return h(
        'div',
        {
          key: block.id,
          'data-rd-block': block.id,
          'data-rd-kind': 'title',
          'data-rd-pending': '1',
          'aria-label': '正在翻译标题',
          style: { margin: `0 0 ${bodyPx * 0.65}px`, padding: `0 ${bodyPx * 2}px` },
        },
        h('div', { className: 'rd-zh-pending', 'aria-hidden': 'true' }, [
          h('span', {
            key: 'title-bar',
            className: 'rd-zh-bar',
            style: { width: '64%', height: `${Math.round(titlePx * 0.7)}px`, margin: '0 auto' },
          }),
        ]),
      )
    }
    return h(
      'h1',
      {
        key: block.id,
        'data-rd-block': block.id,
        'data-rd-kind': 'title',
        'data-rd-source-text': '1',
        ...(translation.failed[block.id] === undefined ? {} : { 'data-rd-failed': '1' }),
        lang: 'en',
        style: {
          margin: `0 0 ${bodyPx * 0.65}px`,
          fontSize: titlePx,
          lineHeight: 1.3,
          fontWeight: 700,
          textAlign: 'center',
          color: active ? '#4b5563' : '#202a36',
          overflowWrap: 'anywhere',
        },
      },
      block.text,
    )
  }

  const header = [
    ...titleBlocks.map(renderTitle),
    meta.length === 0
      ? null
      : h(
          'div',
          {
            key: 'meta',
            'data-rd-meta': '1',
            style: {
              textAlign: 'center',
              color: '#4b5563',
              fontSize: metaPx,
              lineHeight: 1.55,
              margin: `0 0 ${bodyPx * 0.65}px`,
              overflowWrap: 'anywhere',
            },
          },
          meta.map((row) => h('div', { key: row.key }, row.text)),
        ),
  ]

  const renderFlow = (): React.ReactNode[] => {
    if (!useTwoColumns) return flow.map((block) => renderProse(block))
    // Preserve the source's two lanes explicitly. CSS column balancing flows
    // all blocks into the second column by height and cannot keep a right-
    // column table at the top of the right lane. Each zone is the pair of
    // lanes above the next full-width anchor (figure, wide caption/heading).
    const nodes: React.ReactNode[] = []
    let left: BilingualBlock[] = []
    let right: BilingualBlock[] = []
    let zone = 0
    const renderZone = (): void => {
      if (left.length === 0 && right.length === 0) return
      nodes.push(
        h(
          'div',
          {
            key: `lane-zone-${zone++}`,
            'data-rd-lanes': '2',
            style: {
              display: 'grid',
              gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
              columnGap: `${gapPx}px`,
              alignItems: 'start',
            },
          },
          h(
            'div',
            { 'data-rd-lane': 'left', style: { minWidth: 0 } },
            left.map((block) => renderProse(block)),
          ),
          h(
            'div',
            { 'data-rd-lane': 'right', style: { minWidth: 0 } },
            right.map((block) => renderProse(block)),
          ),
        ),
      )
      left = []
      right = []
    }
    for (const block of flow) {
      if (block.lane === 'full') {
        renderZone()
        nodes.push(renderProse(block))
      } else if (block.lane === 'left') left.push(block)
      else right.push(block)
    }
    renderZone()
    return nodes
  }
  let body: React.ReactNode
  if (extracting) {
    body = h(
      'div',
      {
        'data-rd-mirror-message': 'extracting',
        style: {
          color: '#667085',
          fontSize: 14,
          lineHeight: 1.7,
          paddingTop: 24,
          textAlign: 'center',
        },
      },
      '正在整理本页版式…',
    )
  } else if (extractError !== undefined) {
    body = h(
      'div',
      {
        'data-rd-mirror-message': 'error',
        role: 'alert',
        style: {
          color: '#9a3412',
          fontSize: 14,
          lineHeight: 1.7,
          paddingTop: 24,
          textAlign: 'center',
        },
      },
      h('div', null, `右页暂时无法整理：${extractError}`),
      h(
        'button',
        {
          type: 'button',
          onClick: () => setExtractNonce((value) => value + 1),
          style: {
            marginTop: 10,
            padding: '5px 12px',
            borderRadius: 6,
            border: '1px solid #d0d7de',
            background: '#fff',
            cursor: 'pointer',
          },
        },
        '重试整理本页',
      ),
    )
  } else if (displayModel !== undefined && blocks.length === 0) {
    body = h(
      'div',
      {
        'data-rd-mirror-message': 'no-text',
        style: {
          color: '#667085',
          fontSize: 14,
          lineHeight: 1.8,
          paddingTop: 36,
          textAlign: 'center',
        },
      },
      h('div', null, '本页没有可提取的正文'),
      h(
        'div',
        { style: { fontSize: 13, marginTop: 4 } },
        '可能是扫描图片或整页图形，请直接阅读左侧原始 PDF。',
      ),
    )
  } else {
    body = [
      ...header,
      active &&
      translation.inFlight === 0 &&
      units.length > 0 &&
      retryableError &&
      (pendingCount > 0 || failedCount > 0 || translation.refreshError !== undefined)
        ? h(
            'div',
            {
              key: 'retry-banner',
              'data-rd-retry-banner': '1',
              role: 'status',
              style: {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                margin: `0 0 ${bodyPx * 0.85}px`,
                padding: '8px 12px',
                borderRadius: 8,
                background: '#f6f8fa',
                border: '1px solid #d8dee4',
                color: '#475467',
                fontSize: Math.max(12.5, bodyPx * 0.78),
                lineHeight: 1.5,
                breakInside: 'avoid',
              },
            },
            h(
              'span',
              null,
              translation.refreshError !== undefined
                ? `重译未完成，旧稿已保留：${translation.refreshError}`
                : `${failedCount + pendingCount} 段译文尚未完成${firstFailedMessage === undefined ? '' : `：${firstFailedMessage}`}`,
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'rd-zh-retry',
                'data-rd-retry-missing': page,
                onClick: () =>
                  onRetryRequested === undefined ? session.retry() : onRetryRequested(page),
                style: { flexShrink: 0 },
              },
              translation.refreshError === undefined
                ? `补译剩余 ${failedCount + pendingCount} 段`
                : '重试重译',
            ),
          )
        : null,
      h(
        'div',
        {
          key: 'flow',
          'data-rd-flow': useTwoColumns ? 'lanes' : 'single',
          'data-rd-source-columns': displayModel?.columns ?? 0,
        },
        renderFlow(),
      ),
    ]
  }

  return h(
    'article',
    {
      ref: rootRef,
      'data-rd-mirror-page': page,
      'data-rd-mirror-phase': phase,
      'data-rd-columns': useTwoColumns ? 2 : displayModel === undefined ? 0 : 1,
      'data-rd-body-px': bodyPx,
      lang: 'zh-CN',
      style: {
        position: 'relative',
        display: 'flow-root',
        boxSizing: 'border-box',
        width: '100%',
        minHeight: `${pageMinHeight}px`,
        padding: `${Math.round(bodyPx * 2.1)}px ${padX}px ${Math.round(bodyPx * 2.4)}px`,
        background: '#ffffff',
        color: '#202a36',
        fontFamily:
          '"Noto Sans SC", "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Source Han Sans SC", system-ui, sans-serif',
        fontSize: bodyPx,
        lineHeight: 1.72,
        fontKerning: 'normal',
        textRendering: 'optimizeLegibility',
        boxShadow: '0 1px 4px rgba(0,0,0,0.18)',
      },
    },
    h('style', { key: 'mirror-css' }, MIRROR_CSS),
    briefNotice,
    body,
  )
}
