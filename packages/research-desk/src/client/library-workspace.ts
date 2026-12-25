/**
 * Obsidian-backed library workspace (three panes, React.createElement only).
 *
 * Presentation and request orchestration live here; query rules, selection,
 * property patches, formatting and the in-memory session store live in
 * ./library/* as React-free modules.
 */
import * as React from 'react'
import { type ClientConnection, ClientRpcError, RPC_CHANNEL } from '../shared/rpc.js'
import type { ReadingStatus } from '../shared/vault.js'
import type {
  EditableProperty,
  ObsidianBaseStatus,
  ProjectCreateResult,
  PropertyConflict,
  PropertyDelta,
  PropertyPatch,
  PropertyUpdateResult,
  WorkspaceBatchUpdateResult,
  WorkspaceDetail,
  WorkspaceFlag,
  WorkspacePageResult,
  WorkspacePaper,
  WorkspaceSelectionScope,
} from '../shared/workspace.js'
import { shouldSubmitOnEnter } from './ime.js'
import {
  type ImportBatchOutcome,
  mergeImportRetry,
  summarizeImportBatch,
} from './import-feedback.js'
import { copyTextToClipboard } from './library/clipboard.js'
import {
  classifyListView,
  type ListViewState,
  latestHighlight,
  sortHighlightsByPage,
} from './library/detail.js'
import {
  formatCheckedAt,
  formatFirstAuthor,
  formatHighlightBlockRef,
  formatIssueLocation,
  formatPaperWikiLink,
  formatPdfPageLink,
  formatReadingProgress,
  formatSummaryProvenance,
  formatVaultSource,
  formatYear,
  libraryDisplayName,
  normalizePageNumber,
  ORDER_LABELS,
  PROPERTY_LABELS,
  projectLabel,
  rowIndicators,
  SORT_OPTIONS,
  STATUS_VALUES,
  sanitizeWikiAlias,
} from './library/format.js'
import {
  formatDetailEmptyHint,
  formatMatchCount,
  libraryListEmptyCopy,
  planLibraryColumns,
  planLibraryFooter,
} from './library/layout.js'
import {
  addProjectDelta,
  addTagDelta,
  type BatchOperation,
  batchDeltasFor,
  buildBatchRequest,
  buildDeltaRequest,
  buildPatchRequest,
  EDITABLE_FIELDS,
  formatConflictValue,
  needsResetPagePrompt,
  normalizePropertyForm,
  normalizeTag,
  type PropertyFormErrors,
  type PropertyFormValues,
  type PropertyResetContinuation,
  parseLineList,
  planPropertySave,
  planStatusChange,
  propertyFormFromDetail,
  propertyValueForClipboard,
  quickStatusDelta,
  removeProjectDelta,
  type StatusBaseline,
  sameFormValues,
  summarizeUpdateResult,
} from './library/properties.js'
import {
  createPropertyDraft,
  type PropertyDraft,
  type PropertyFormState,
  propertyDetailFormState,
  reconcilePropertyForm,
} from './library/property-drafts.js'
import {
  appendUniquePapers,
  clearAllCriteria,
  clearWorklistFilters,
  commitSearch,
  createRequestTracker,
  effectiveQuery,
  hasActiveCriteria,
  isWorklistAllActive,
  LIBRARY_PAGE_SIZE,
  type LibraryQueryState,
  projectFacetCount,
  queryStateKey,
  type RequestTracker,
  resetQueryCursor,
  selectionScopeKey,
  setLibraryOrder,
  setLibrarySort,
  setSearchDraft,
  tagFacetCount,
  toggleFlagFilter,
  toggleLibraryOrder,
  toggleProjectFilter,
  toggleStatusFilter,
  toggleTagFilter,
  toWorkspaceQuery,
  worklistCounts,
} from './library/query.js'
import {
  applyLoadedRangeResult,
  collectLoadedRangeSnapshot,
  type LoadedRangeApplication,
  type LoadedRangeSnapshot,
  sameLoadedRange,
  sameWorkspaceDetail,
} from './library/revalidate.js'
import { callLibraryRpc, errorMessage } from './library/rpc.js'
import {
  applyFocusOutcome,
  batchSelectionIds,
  clickSelection,
  describeSelectedPapers,
  emptySelection,
  focusPaperFromDetail,
  isMultiSelected,
  type LibraryFocusNotice,
  type LibrarySelection,
  moveSelection,
  pruneSelectionToMatching,
  reconcileSelectionScope,
  resolveInitialFocus,
  singleSelection,
} from './library/selection.js'
import {
  DETAIL_TABS,
  type DetailTab,
  type LibrarySession,
  librarySessionStore,
} from './library/store.js'

const h = React.createElement

const COLORS = {
  fg: 'var(--dsw-alias-label-primary, #1f2328)',
  muted: 'var(--dsw-alias-label-secondary, #57606a)',
  border: 'var(--dsw-alias-border-default, rgba(31, 35, 40, 0.15))',
  surface: 'var(--dsw-alias-bg-surface, rgba(127, 127, 127, 0.06))',
  accent: 'var(--dsw-alias-brand-primary, #1f6feb)',
  solid: 'var(--dsw-alias-bg-base, #fff)',
  danger: 'var(--dsw-alias-label-danger, #cf222e)',
  success: 'var(--dsw-alias-label-success, #1a7f37)',
  hover: 'rgba(127,127,127,0.08)',
} as const

const TAG_PREVIEW_COUNT = 8
const TAB_LABELS: Record<DetailTab, string> = {
  notes: '笔记',
  highlights: '高亮',
  properties: '属性',
}
const FLAG_LABELS: Record<WorkspaceFlag, string> = {
  'with-highlights': '有高亮',
  'with-summary': '有摘要',
  'needs-info': '待补信息',
}

const CSS = `
.lib-root { --lib-fg: var(--dsw-alias-label-primary, #1f2328); --lib-muted: var(--dsw-alias-label-secondary, #57606a); --lib-border: var(--dsw-alias-border-default, rgba(31,35,40,0.15)); --lib-surface: var(--dsw-alias-bg-surface, rgba(127,127,127,0.06)); --lib-accent: var(--dsw-alias-brand-primary, #1f6feb); --lib-solid: var(--dsw-alias-bg-base, #fff); --lib-danger: var(--dsw-alias-label-danger, #cf222e); --lib-success: var(--dsw-alias-label-success, #1a7f37); --lib-hover: rgba(127,127,127,0.08); box-sizing: border-box; color: var(--lib-fg); font-size: 13px; line-height: 1.5; min-width: 0; max-width: 100%; }
.lib-root *, .lib-root *::before, .lib-root *::after { box-sizing: border-box; }
.lib-root button, .lib-root input, .lib-root textarea, .lib-root select { font: inherit; color: inherit; }
.lib-root button { cursor: pointer; }
.lib-root button:disabled { cursor: not-allowed; opacity: 0.55; }
.lib-root button:focus-visible, .lib-root input:focus-visible, .lib-root textarea:focus-visible, .lib-root select:focus-visible, .lib-root [tabindex]:focus-visible { outline: 2px solid var(--lib-accent); outline-offset: 1px; }
.lib-btn { border: 1px solid var(--lib-border); background: transparent; color: var(--lib-fg); border-radius: 6px; padding: 4px 10px; font-size: 12px; line-height: 1.5; white-space: nowrap; }
.lib-btn:hover:not(:disabled) { background: var(--lib-hover); }
.lib-root button.lib-btn-primary { border: 1px solid var(--lib-accent); background: var(--lib-accent); color: #fff; }
.lib-root button.lib-btn-primary:hover:not(:disabled) { background: var(--lib-accent); filter: brightness(1.06); }
.lib-btn-danger { color: var(--lib-danger); border-color: var(--lib-danger); }
.lib-link { border: 0; background: transparent; color: var(--lib-accent); padding: 0; font-size: 12px; }
.lib-link:hover { text-decoration: underline; }
.lib-row { display: block; width: 100%; text-align: left; border: 0; border-bottom: 1px solid var(--lib-border); background: transparent; color: inherit; padding: 8px 38px 8px 10px; cursor: pointer; }
.lib-row:hover { background: var(--lib-hover); }
.lib-row[aria-selected="true"] { background: rgba(31,111,235,0.10); }
.lib-row[data-focused="true"] { box-shadow: inset 3px 0 0 var(--lib-accent); }
.lib-input { border: 1px solid var(--lib-border); background: transparent; color: var(--lib-fg); border-radius: 6px; padding: 4px 8px; font-size: 12px; min-width: 0; }
.lib-input::placeholder { color: var(--lib-muted); opacity: 0.8; }
.lib-chip { border: 1px solid var(--lib-border); background: var(--lib-surface); border-radius: 999px; padding: 1px 8px; font-size: 11px; color: var(--lib-fg); }
.lib-chip[aria-pressed="true"] { border-color: var(--lib-accent); background: rgba(31,111,235,0.12); color: var(--lib-accent); }
.lib-side-item { display: flex; width: 100%; align-items: center; justify-content: space-between; gap: 8px; border: 0; border-radius: 6px; padding: 4px 8px; background: transparent; color: inherit; text-align: left; font-size: 12px; }
.lib-side-item:hover { background: var(--lib-hover); }
.lib-side-item[aria-pressed="true"] { background: rgba(31,111,235,0.12); color: var(--lib-accent); font-weight: 600; }
.lib-tab { border: 0; border-bottom: 2px solid transparent; background: transparent; padding: 6px 12px; color: var(--lib-muted); font-size: 12px; margin-bottom: -1px; }
.lib-tab[aria-selected="true"] { color: var(--lib-accent); border-bottom-color: var(--lib-accent); font-weight: 600; }
.lib-menu-item { display: block; width: 100%; text-align: left; border: 0; background: transparent; padding: 6px 10px; border-radius: 5px; font-size: 12px; color: inherit; }
.lib-menu-item:hover:not(:disabled), .lib-menu-item:focus-visible { background: var(--lib-hover); }
.lib-textarea { resize: vertical; font-family: inherit; line-height: 1.45; width: 100%; }
.lib-scroll { scrollbar-width: thin; overscroll-behavior: contain; }
.lib-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; overflow-wrap: anywhere; word-break: break-word; }
`

const MUTED_SMALL: React.CSSProperties = { fontSize: 11, color: COLORS.muted, lineHeight: 1.5 }
const SMALL_TEXT: React.CSSProperties = { fontSize: 12, color: COLORS.muted, lineHeight: 1.6 }
const SECTION_TITLE: React.CSSProperties = { margin: 0, fontSize: 13, fontWeight: 600 as const }
const SECTION_ROW: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  flexWrap: 'wrap',
  minWidth: 0,
}
const NOTE_SECTION: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  minWidth: 0,
  paddingBottom: 12,
  borderBottom: `1px solid ${COLORS.border}`,
}

export interface LibraryWorkspaceProps {
  connection?: ClientConnection
  onOpen: (id: string, target?: { page: number; highlightId?: string }) => void
  onOpenObsidian: (file: string) => void
  onImportFiles: (files: FileList | File[]) => void | Promise<ImportBatchOutcome | void>
  onImportPath: (path: string) => void | Promise<void>
  onImportFolder: (dir: string) => void | Promise<void>
  importProgress?: string
  onActivity?: () => void
}

type NoticeKind = 'info' | 'success' | 'error'
interface UiNotice {
  kind: NoticeKind
  text: string
}
interface RowMenuState {
  paperId: string
  x: number
  y: number
  trigger: 'button' | 'context'
}
interface BatchReportItem {
  id: string
  title: string
  outcome: 'saved' | 'unchanged' | 'conflict' | 'failed' | 'skipped'
  message: string
}
interface PendingReset {
  paperId: string
  mode: 'quick' | 'form'
  baseline: StatusBaseline
  patch?: PropertyPatch
  base?: Record<string, unknown>
}

interface UiState {
  infoOpen: boolean
  importOpen: boolean
  drawerOpen: boolean
  tagsExpanded: boolean
  rowMenu: RowMenuState | null
  narrowDetailOpen: boolean
  queryLoading: boolean
  loadingMore: boolean
  queryError: string | null
  detailLoading: boolean
  detailError: string | null
  focusNotice: LibraryFocusNotice | null
  notice: UiNotice | null
  form: PropertyFormValues | null
  formInitial: PropertyFormValues | null
  formBase: Record<string, unknown> | null
  formId: string | null
  /** True once the user edits any field in the current form draft. */
  formEdited: boolean
  formErrors: PropertyFormErrors
  formError: string | null
  formBusy: boolean
  conflicts: PropertyConflict[] | null
  pendingReset: PendingReset | null
  mutationBusy: boolean
  projectPanelOpen: boolean
  projectNewName: string
  projectUsePapersTemplate: boolean
  projectPanelError: string | null
  projectBusy: boolean
  baseStatus: ObsidianBaseStatus | null
  baseBusy: boolean
  baseError: string | null
  batchBusy: boolean
  batchReport: BatchReportItem[] | null
  batchProjectKey: string
  batchTag: string
  batchError: string | null
  importBusy: boolean
  importError: string | null
  importNotice: string | null
  importBatch: ImportBatchOutcome | null
  importRefreshError: string | null
  importFolderPath: string
  importFilePath: string
}

function createInitialUi(loading: boolean): UiState {
  return {
    infoOpen: false,
    importOpen: false,
    drawerOpen: false,
    tagsExpanded: false,
    rowMenu: null,
    narrowDetailOpen: false,
    queryLoading: loading,
    loadingMore: false,
    queryError: null,
    detailLoading: false,
    detailError: null,
    focusNotice: null,
    notice: null,
    form: null,
    formInitial: null,
    formBase: null,
    formId: null,
    formEdited: false,
    formErrors: {},
    formError: null,
    formBusy: false,
    conflicts: null,
    pendingReset: null,
    mutationBusy: false,
    projectPanelOpen: false,
    projectNewName: '',
    projectUsePapersTemplate: false,
    projectPanelError: null,
    projectBusy: false,
    baseStatus: null,
    baseBusy: false,
    baseError: null,
    batchBusy: false,
    batchReport: null,
    batchProjectKey: '',
    batchTag: '',
    batchError: null,
    importBusy: false,
    importError: null,
    importNotice: null,
    importBatch: null,
    importRefreshError: null,
    importFolderPath: '',
    importFilePath: '',
  }
}

function statusBadgeStyle(status: ReadingStatus): React.CSSProperties {
  if (status === '已读') {
    return { color: 'var(--dsw-alias-label-success, #1a7f37)', background: 'rgba(26,127,55,0.10)' }
  }
  if (status === '在读') return { color: COLORS.accent, background: 'rgba(31,111,235,0.10)' }
  return { color: COLORS.muted, background: COLORS.surface }
}

function rowDomId(id: string): string {
  return `lib-row-${id}`
}

interface ImportBatchMemory {
  readonly batch: ImportBatchOutcome
  readonly files: readonly File[]
}

/** Latest import result survives LibraryWorkspace unmount while the reader is open. */
const importBatchMemories = new WeakMap<LibrarySession, ImportBatchMemory>()

interface D02SessionState {
  scopeViewId: string
  selectionScope: WorkspaceSelectionScope | null
  selectionLabels: Map<string, string>
  selectionBaselines: Map<string, StatusBaseline>
}

/** D02 session-level scope/titles survive unmount without changing persisted storage. */
const d02SessionStates = new WeakMap<LibrarySession, D02SessionState>()

function newScopeViewId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID()
    }
  } catch {
    // Fall back to a process-local random view id below.
  }
  return `view-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function d02State(session: LibrarySession): D02SessionState {
  let state = d02SessionStates.get(session)
  if (state === undefined) {
    state = {
      scopeViewId: newScopeViewId(),
      selectionScope: null,
      selectionLabels: new Map(),
      selectionBaselines: new Map(),
    }
    d02SessionStates.set(session, state)
  }
  return state
}

function rememberPaperLabels(
  state: D02SessionState,
  papers: readonly {
    id: string
    title: string
    status?: ReadingStatus
    lastPage?: number | null
  }[],
): void {
  for (const paper of papers) {
    state.selectionLabels.set(paper.id, paper.title)
    if (paper.status !== undefined) {
      state.selectionBaselines.set(paper.id, {
        status: paper.status,
        lastPage: paper.lastPage ?? null,
      })
    }
  }
}

/** Preserve structured Host error codes for the batch endpoint without changing old callers. */
async function callLibraryBatchRpc<T>(
  connection: ClientConnection | undefined,
  payload: unknown,
  signal: AbortSignal,
): Promise<T> {
  if (connection === undefined || typeof connection.rpc?.call !== 'function') {
    throw new Error('工作台服务尚未连接，请稍后重试')
  }
  let raw: unknown
  try {
    raw = await connection.rpc.call(RPC_CHANNEL, 'paper.properties.batch', payload, signal)
  } catch (error) {
    if (error instanceof Error) throw error
    throw new Error(errorMessage(error))
  }
  if (raw !== null && typeof raw === 'object' && 'ok' in raw) {
    const result = raw as { ok?: unknown; value?: unknown; error?: unknown }
    if (result.ok === true) return result.value as T
    const failure = result.error as { code?: unknown; message?: unknown } | undefined
    throw new ClientRpcError(
      errorMessage(failure ?? raw),
      typeof failure?.code === 'string' ? failure.code : undefined,
    )
  }
  return raw as T
}

export function LibraryWorkspace(props: LibraryWorkspaceProps): React.ReactElement {
  const propsRef = React.useRef(props)
  propsRef.current = props
  const session = librarySessionStore.get(props.connection)
  const sessionRef = React.useRef<LibrarySession>(session)
  sessionRef.current = session
  const aliveRef = React.useRef(true)
  const queryTrackerRef = React.useRef<RequestTracker | null>(null)
  if (queryTrackerRef.current === null) queryTrackerRef.current = createRequestTracker()
  const detailTrackerRef = React.useRef<RequestTracker | null>(null)
  if (detailTrackerRef.current === null) detailTrackerRef.current = createRequestTracker()
  const savedImport = importBatchMemories.get(session)
  const uiRef = React.useRef<UiState>({
    ...createInitialUi(props.connection !== undefined),
    importBatch: savedImport?.batch ?? null,
  })
  const [, setTick] = React.useState(0)
  const bump = (): void => setTick((value) => value + 1)
  const updateUi = (patch: Partial<UiState> | ((previous: UiState) => Partial<UiState>)): void => {
    const current = uiRef.current
    const next = typeof patch === 'function' ? patch(current) : patch
    uiRef.current = { ...current, ...next }
    setTick((value) => value + 1)
  }
  const ui = uiRef.current

  const searchRef = React.useRef<HTMLInputElement | null>(null)
  const rootRef = React.useRef<HTMLElement | null>(null)
  const searchComposingRef = React.useRef(false)
  const infoButtonRef = React.useRef<HTMLButtonElement | null>(null)
  const importButtonRef = React.useRef<HTMLButtonElement | null>(null)
  const filterButtonRef = React.useRef<HTMLButtonElement | null>(null)
  const projectButtonRef = React.useRef<HTMLButtonElement | null>(null)
  const cancelResetRef = React.useRef<HTMLButtonElement | null>(null)
  const scrollRef = React.useRef<HTMLDivElement | null>(null)
  const rowMenuRef = React.useRef<HTMLDivElement | null>(null)
  const fileInputRef = React.useRef<HTMLInputElement | null>(null)
  /** Selected files parallel to `ui.importBatch.files`, retained for failed-only retry. */
  const importBatchFilesRef = React.useRef<readonly File[]>(savedImport?.files ?? [])
  const noticeTimerRef = React.useRef<number | null>(null)
  const dragDepthRef = React.useRef(0)
  const batchAbortRef = React.useRef<AbortController | null>(null)
  const batchEpochRef = React.useRef(0)
  const [draggingFiles, setDraggingFiles] = React.useState(false)
  /** Null until the layout effect measures the real root width before paint. */
  const [containerWidth, setContainerWidth] = React.useState<number | null>(null)
  const layout = planLibraryColumns(containerWidth)
  const connection = props.connection

  // --- helpers -------------------------------------------------------------
  function isCurrentSession(target: LibrarySession): boolean {
    return aliveRef.current && sessionRef.current === target
  }

  /** D02: a new scope/refresh/clear/unmount invalidates any in-flight batch. */
  function cancelActiveBatch(): void {
    const controller = batchAbortRef.current
    if (controller !== null) {
      batchAbortRef.current = null
      batchEpochRef.current += 1
      controller.abort()
    }
    if (
      aliveRef.current &&
      (controller !== null || uiRef.current.batchBusy || uiRef.current.batchReport !== null)
    ) {
      updateUi({ batchBusy: false, batchReport: null })
    }
  }

  function pushNotice(kind: NoticeKind, text: string): void {
    if (!aliveRef.current) return
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current)
      noticeTimerRef.current = null
    }
    updateUi({ notice: { kind, text } })
    if (kind !== 'error' && typeof window !== 'undefined') {
      noticeTimerRef.current = window.setTimeout(() => {
        noticeTimerRef.current = null
        if (!aliveRef.current) return
        if (uiRef.current.notice?.text === text) updateUi({ notice: null })
      }, 6000)
    }
  }

  function currentFormState(): PropertyFormState {
    const current = uiRef.current
    return {
      formId: current.formId,
      form: current.form,
      formInitial: current.formInitial,
      formBase: current.formBase,
      formEdited: current.formEdited,
    }
  }

  /** Keep edited/dirty form fields for the paper they belong to before leaving it. */
  function snapshotFormDraft(target: LibrarySession = sessionRef.current): void {
    const state = currentFormState()
    if (
      state.formId === null ||
      state.form === null ||
      state.formInitial === null ||
      state.formBase === null
    ) {
      return
    }
    target.drafts.capture(state)
  }

  function clearSelectionScopedUi(target: LibrarySession = sessionRef.current): void {
    snapshotFormDraft(target)
    updateUi({
      form: null,
      formInitial: null,
      formBase: null,
      formId: null,
      formEdited: false,
      formErrors: {},
      formError: null,
      conflicts: null,
      pendingReset: null,
      projectPanelOpen: false,
      projectNewName: '',
      projectUsePapersTemplate: false,
      projectPanelError: null,
      batchError: null,
    })
  }

  function syncFormFromDetail(
    target: LibrarySession,
    detail: WorkspaceDetail,
    force = false,
  ): void {
    const state = currentFormState()
    const decision = reconcilePropertyForm({
      detail,
      current: state,
      draft: target.drafts.get(detail.id),
      force,
    })
    if (decision.source === 'current') {
      // External detail refreshes must never overwrite an edited/dirty draft.
      target.drafts.capture(state)
      return
    }
    if (decision.source === 'detail') target.drafts.discard(detail.id)
    updateUi({
      form: decision.state.form,
      formInitial: decision.state.formInitial,
      formBase: decision.state.formBase,
      formId: decision.state.formId,
      formEdited: decision.state.formEdited,
      formErrors: {},
      formError: null,
      conflicts: null,
      pendingReset: null,
    })
  }

  // --- data loading --------------------------------------------------------
  async function loadDetail(
    target: LibrarySession,
    id: string,
    options: { forceFormReset?: boolean } = {},
  ): Promise<void> {
    const tracker = detailTrackerRef.current as RequestTracker
    const ticket = tracker.begin()
    if (target.detailId !== id) {
      target.detail = null
      target.detailId = undefined
    }
    updateUi({ detailLoading: true, detailError: null })
    try {
      const detail = await callLibraryRpc<WorkspaceDetail>(
        propsRef.current.connection,
        'library.detail',
        { id },
      )
      if (
        !isCurrentSession(target) ||
        !tracker.isCurrent(ticket) ||
        target.selection.focusedId !== id
      )
        return
      target.detail = detail
      target.detailId = detail.id
      syncFormFromDetail(target, detail, options.forceFormReset === true)
      updateUi({ detailLoading: false, detailError: null })
    } catch (error) {
      if (
        !isCurrentSession(target) ||
        !tracker.isCurrent(ticket) ||
        target.selection.focusedId !== id
      )
        return
      updateUi({ detailLoading: false, detailError: errorMessage(error) })
    }
  }

  async function loadFirstPage(
    target: LibrarySession,
    options: {
      refreshDetail?: boolean
      notifyActivity?: boolean
      fresh?: boolean
      reportError?: boolean
      /** Server-side aborted batch keeps its per-item report while the list refreshes. */
      preserveBatchReport?: boolean
    } = {},
  ): Promise<boolean> {
    if (options.preserveBatchReport !== true) cancelActiveBatch()
    const tracker = queryTrackerRef.current as RequestTracker
    const ticket = tracker.begin()
    const d02 = d02State(target)
    d02.selectionScope = null
    updateUi({ queryLoading: true, queryError: null, loadingMore: false })
    const focusCandidate = target.selection.focusedId ?? target.lastViewedId
    const payload = toWorkspaceQuery(target.query, {
      scopeViewId: d02.scopeViewId,
      ...(focusCandidate !== undefined ? { focusId: focusCandidate } : {}),
    })
    try {
      const result = await callLibraryRpc<WorkspacePageResult>(
        propsRef.current.connection,
        'library.query',
        { ...payload, ...(options.fresh === true ? { fresh: true } : {}) },
      )
      if (!isCurrentSession(target) || !tracker.isCurrent(ticket)) return false
      const previous = target.selection
      target.result = result
      target.firstPage = result
      target.items = [...result.items]
      d02.selectionScope = result.selectionScope ?? null
      rememberPaperLabels(d02, result.items)
      target.query = { ...target.query, cursor: result.nextCursor ?? undefined }

      let selection: LibrarySelection
      let notice: LibraryFocusNotice | null = null
      if (previous.focusedId !== undefined) {
        const outcome = applyFocusOutcome(previous, result.focus, result.items)
        selection = outcome.selection
        notice = outcome.notice ?? null
      } else {
        const chosen = resolveInitialFocus(target.lastViewedId, result.items, result.focus)
        selection = chosen === undefined ? emptySelection() : singleSelection(chosen)
      }
      // A response without a next page enumerates the whole matching set for
      // its snapshot. Only that proof may remove selected ids that no longer
      // match; an incomplete page is never intersected with the selection
      // because those papers may simply live on a later page.
      if (result.nextCursor === null) {
        const pruned = pruneSelectionToMatching(
          selection,
          result.items.map((paper) => paper.id),
          true,
        )
        if (pruned.notice !== undefined) {
          selection = pruned.selection
          notice =
            notice === null
              ? pruned.notice
              : { ...notice, message: `${notice.message}${pruned.notice.message}` }
        }
      }
      const selectionChanged =
        selection.focusedId !== previous.focusedId ||
        selection.selectedIds.length !== previous.selectedIds.length ||
        selection.selectedIds.some((id, index) => id !== previous.selectedIds[index])
      target.selection = selection
      if (selection.focusedId !== undefined) target.lastViewedId = selection.focusedId

      const focused = selection.focusedId
      if (focused === undefined || target.detailId !== focused) {
        target.detail = null
        target.detailId = undefined
      }
      if (selectionChanged) clearSelectionScopedUi(target)
      updateUi({
        queryLoading: false,
        queryError: null,
        loadingMore: false,
        rowMenu: null,
        focusNotice: notice ?? (selectionChanged ? null : uiRef.current.focusNotice),
      })
      if (focused !== undefined && options.refreshDetail !== false) {
        void loadDetail(target, focused)
      }
      if (options.notifyActivity === true) {
        try {
          propsRef.current.onActivity?.()
        } catch {
          // A notification callback must not break the library view.
        }
      }
      return true
    } catch (error) {
      if (!isCurrentSession(target) || !tracker.isCurrent(ticket)) return false
      updateUi({
        queryLoading: false,
        ...(options.reportError === false ? {} : { queryError: errorMessage(error) }),
        loadingMore: false,
      })
      return false
    }
  }

  async function loadMore(): Promise<void> {
    const target = sessionRef.current
    const cursor = target.query.cursor
    if (cursor === undefined || uiRef.current.loadingMore || uiRef.current.queryLoading) return
    const tracker = queryTrackerRef.current as RequestTracker
    const ticket = tracker.begin()
    updateUi({ loadingMore: true, queryError: null })
    try {
      const result = await callLibraryRpc<WorkspacePageResult>(
        propsRef.current.connection,
        'library.query',
        toWorkspaceQuery(target.query, { cursor }),
      )
      if (!isCurrentSession(target) || !tracker.isCurrent(ticket)) return
      target.result = result
      target.items = appendUniquePapers(target.items, result.items)
      const d02 = d02State(target)
      if (result.selectionScope !== undefined) d02.selectionScope = result.selectionScope
      rememberPaperLabels(d02, result.items)
      target.query = { ...target.query, cursor: result.nextCursor ?? undefined }
      updateUi({ loadingMore: false, queryError: null })
    } catch (error) {
      if (!isCurrentSession(target) || !tracker.isCurrent(ticket)) return
      updateUi({ loadingMore: false, queryError: errorMessage(error) })
    }
  }

  function commitQuery(next: LibraryQueryState): void {
    const target = sessionRef.current
    cancelActiveBatch()
    d02State(target).selectionScope = null
    const previousScopeKey = selectionScopeKey(target.query)
    target.query = next
    target.scrollTop = 0
    if (scrollRef.current !== null) scrollRef.current.scrollTop = 0
    updateUi({ focusNotice: null, rowMenu: null })
    // Single funnel for every committed membership change (search, chips,
    // sidebar worklists, tags/projects, clear buttons). Draft typing never
    // reaches here, and sort/order keep the same scope key.
    const scoped = reconcileSelectionScope(
      target.selection,
      previousScopeKey,
      selectionScopeKey(next),
    )
    if (scoped.selection !== target.selection) applySelection(scoped.selection)
    if (scoped.notice !== undefined) pushNotice('info', scoped.notice)
    void loadFirstPage(target)
  }

  function refresh(): void {
    const target = sessionRef.current
    cancelActiveBatch()
    d02State(target).selectionScope = null
    target.query = resetQueryCursor(target.query)
    updateUi({
      focusNotice: null,
      rowMenu: null,
      infoOpen: false,
      importOpen: false,
      queryError: null,
    })
    void loadFirstPage(target, { notifyActivity: true, fresh: true })
  }

  function applySelection(next: LibrarySelection): void {
    const target = sessionRef.current
    const previous = target.selection
    const selectionChanged =
      previous.focusedId !== next.focusedId ||
      previous.selectedIds.length !== next.selectedIds.length ||
      previous.selectedIds.some((id, index) => id !== next.selectedIds[index])
    if (!selectionChanged) return
    const d02 = d02State(target)
    for (const id of next.selectedIds) {
      const loaded =
        target.items.find((paper) => paper.id === id) ??
        (target.detail?.id === id ? target.detail : undefined)
      if (loaded !== undefined) d02.selectionLabels.set(id, loaded.title)
    }
    if (uiRef.current.batchReport !== null) updateUi({ batchReport: null })
    target.selection = next
    if (next.focusedId !== undefined) target.lastViewedId = next.focusedId
    const focusedChanged = previous.focusedId !== next.focusedId
    if (focusedChanged) {
      clearSelectionScopedUi(target)
      if (next.focusedId === undefined) {
        target.detail = null
        target.detailId = undefined
        ;(detailTrackerRef.current as RequestTracker).invalidate()
        updateUi({ detailLoading: false, detailError: null })
      } else {
        if (target.detailId !== next.focusedId) {
          target.detail = null
          target.detailId = undefined
        }
        updateUi({ detailLoading: true, detailError: null })
        void loadDetail(target, next.focusedId)
      }
    } else {
      updateUi({ batchError: null })
    }
    bump()
  }

  function applyDetailIfSelected(
    target: LibrarySession,
    id: string,
    detail: WorkspaceDetail | undefined,
    forceFormReset = false,
  ): boolean {
    if (detail === undefined || !isCurrentSession(target)) return false
    if (target.selection.focusedId !== id) return false
    target.detail = detail
    target.detailId = detail.id
    rememberPaperLabels(d02State(target), [detail])
    syncFormFromDetail(target, detail, forceFormReset)
    return true
  }

  async function applyDeltaToPaper(
    target: LibrarySession,
    paperId: string,
    delta: PropertyDelta[],
    successText: string,
  ): Promise<void> {
    if (uiRef.current.mutationBusy) return
    updateUi({ mutationBusy: true })
    try {
      const result = await callLibraryRpc<PropertyUpdateResult>(
        propsRef.current.connection,
        'paper.properties.update',
        buildDeltaRequest(paperId, delta),
      )
      if (!isCurrentSession(target)) return
      if (result.status === 'conflict') {
        if (result.detail !== undefined && target.selection.focusedId === paperId) {
          target.detail = result.detail
          target.detailId = result.detail.id
        }
        updateUi({ mutationBusy: false, pendingReset: null })
        if (target.selection.focusedId === paperId && result.conflicts !== undefined) {
          updateUi({ conflicts: result.conflicts })
        }
        pushNotice('error', '内容发生冲突，未写入修改。')
        bump()
        return
      }
      const focused = target.selection.focusedId === paperId
      const applied = focused ? applyDetailIfSelected(target, paperId, result.detail) : false
      updateUi({
        mutationBusy: false,
        pendingReset: null,
        conflicts: focused ? null : uiRef.current.conflicts,
      })
      pushNotice(
        result.status === 'saved' ? 'success' : 'info',
        result.status === 'saved' ? successText : '内容已是目标状态，无需更改',
      )
      await reloadLoadedRange(target, { refreshDetail: !(focused && applied) })
    } catch (error) {
      if (!isCurrentSession(target)) return
      updateUi({ mutationBusy: false, pendingReset: null })
      pushNotice('error', `修改失败：${errorMessage(error)}`)
    }
  }

  async function quickStatusForPaper(
    paper: WorkspacePaper | WorkspaceDetail,
    targetStatus: ReadingStatus,
  ): Promise<void> {
    const target = sessionRef.current
    const plan = planStatusChange(targetStatus, paper.status, paper.lastPage)
    if (plan.kind === 'unchanged') return
    if (plan.kind === 'confirm-reset') {
      updateUi({
        pendingReset: {
          paperId: paper.id,
          mode: 'quick',
          baseline: { status: paper.status, lastPage: paper.lastPage ?? null },
        },
      })
      return
    }
    await applyDeltaToPaper(
      target,
      paper.id,
      plan.delta,
      `已将《${paper.title}》标为「${targetStatus}」`,
    )
  }

  function handleQuickStatus(status: ReadingStatus): void {
    const target = sessionRef.current
    const detail = target.detail
    if (detail === null || uiRef.current.mutationBusy) return
    void quickStatusForPaper(detail, status)
  }

  async function submitPropertyPatch(
    target: LibrarySession,
    id: string,
    patch: PropertyPatch,
    base: Record<string, unknown>,
  ): Promise<void> {
    updateUi({ formBusy: true, formErrors: {}, formError: null, conflicts: null })
    try {
      const result = await callLibraryRpc<PropertyUpdateResult>(
        propsRef.current.connection,
        'paper.properties.update',
        buildPatchRequest(id, patch, base),
      )
      if (!isCurrentSession(target)) return
      if (result.status === 'conflict') {
        if (target.selection.focusedId === id) {
          if (result.detail !== undefined) {
            target.detail = result.detail
            target.detailId = result.detail.id
          }
          // Keep the draft and its original baselines. The conflict panel lets
          // the user copy values, keep editing, or explicitly reload to discard.
          snapshotFormDraft(target)
          updateUi({
            formBusy: false,
            conflicts: result.conflicts ?? [],
            formError: null,
            formErrors: {},
          })
        } else {
          updateUi({ formBusy: false, conflicts: null, formError: null })
          pushNotice('info', '论文已切换，冲突结果未应用到当前草稿。')
        }
        bump()
        return
      }
      // The server accepted the write for `id`: that paper's draft is done even
      // if the user has already switched to another paper while waiting.
      target.drafts.discard(id)
      if (target.selection.focusedId !== id) {
        updateUi({
          formBusy: false,
          conflicts: null,
          formErrors: {},
          formError: null,
          pendingReset: null,
        })
        pushNotice('success', result.status === 'saved' ? '属性已保存' : '没有需要保存的更改')
        await reloadLoadedRange(target, { refreshDetail: true })
        return
      }
      if (result.detail !== undefined) {
        target.detail = result.detail
        target.detailId = result.detail.id
        syncFormFromDetail(target, result.detail, true)
      } else {
        // Success without a returned detail: take the submitted patch as the
        // new saved baseline so a cleared draft cannot be recreated as dirty.
        const current = uiRef.current
        if (current.formId === id && current.form !== null && current.formBase !== null) {
          updateUi({
            formInitial: current.form,
            formBase: { ...current.formBase, ...patch },
            formEdited: false,
          })
        }
      }
      updateUi({
        formBusy: false,
        conflicts: null,
        formErrors: {},
        formError: null,
        pendingReset: null,
      })
      bump()
      pushNotice('success', result.status === 'saved' ? '属性已保存' : '没有需要保存的更改')
      await reloadLoadedRange(target, { refreshDetail: result.detail === undefined })
    } catch (error) {
      if (!isCurrentSession(target)) return
      // Failed writes leave the draft and its baselines untouched.
      updateUi({ formBusy: false, formError: `保存失败：${errorMessage(error)}` })
    }
  }

  async function saveProperties(): Promise<void> {
    const target = sessionRef.current
    const detail = target.detail
    const current = uiRef.current
    if (
      detail === null ||
      current.form === null ||
      current.formBase === null ||
      current.formBusy ||
      current.formId !== detail.id
    ) {
      return
    }
    const plan = planPropertySave(detail, current.formBase, current.form)
    if (plan.kind === 'invalid') {
      updateUi({ formErrors: plan.errors, formError: '请先修正标记的字段', conflicts: null })
      return
    }
    if (plan.kind === 'unchanged') {
      target.drafts.discard(detail.id)
      updateUi({
        formInitial: current.form,
        formEdited: false,
        formErrors: {},
        formError: null,
      })
      pushNotice('info', '没有需要保存的属性更改')
      return
    }
    if (plan.kind === 'ask-reset') {
      updateUi({
        pendingReset: {
          paperId: detail.id,
          mode: 'form',
          baseline: plan.statusBaseline,
          ...(plan.patch === undefined ? {} : { patch: plan.patch }),
          ...(plan.base === undefined ? {} : { base: plan.base }),
        },
        formErrors: {},
        formError: null,
      })
      return
    }
    await submitPropertyPatch(target, detail.id, plan.patch, plan.base)
  }

  function resetFormToDetail(): void {
    const target = sessionRef.current
    const detail = target.detail
    if (detail === null || uiRef.current.formBusy) return
    target.drafts.discard(detail.id)
    const state = propertyDetailFormState(detail)
    updateUi({
      formId: state.formId,
      form: state.form,
      formInitial: state.formInitial,
      formBase: state.formBase,
      formEdited: false,
      formErrors: {},
      formError: null,
      conflicts: null,
      pendingReset: null,
    })
  }

  async function reloadFormFromServer(): Promise<void> {
    const target = sessionRef.current
    const id = target.selection.focusedId
    if (id === undefined || uiRef.current.formBusy) return
    const tracker = detailTrackerRef.current as RequestTracker
    const ticket = tracker.begin()
    snapshotFormDraft(target)
    updateUi({ formBusy: true, formError: null, conflicts: null })
    try {
      const detail = await callLibraryRpc<WorkspaceDetail>(
        propsRef.current.connection,
        'library.detail',
        { id },
      )
      if (
        !isCurrentSession(target) ||
        !tracker.isCurrent(ticket) ||
        target.selection.focusedId !== id
      )
        return
      target.detail = detail
      target.detailId = detail.id
      target.drafts.discard(id)
      syncFormFromDetail(target, detail, true)
      updateUi({
        formBusy: false,
        conflicts: null,
        formErrors: {},
        formError: null,
        pendingReset: null,
        detailError: null,
      })
      pushNotice('info', '已重新载入当前内容，草稿已丢弃')
    } catch (error) {
      if (!isCurrentSession(target)) return
      updateUi({ formBusy: false, formError: `重新载入失败：${errorMessage(error)}` })
    }
  }

  function cancelReset(): void {
    if (uiRef.current.pendingReset === null) return
    updateUi({ pendingReset: null })
  }

  function confirmReset(): void {
    const pending = uiRef.current.pendingReset
    if (pending === null) return
    const target = sessionRef.current
    if (uiRef.current.formBusy || uiRef.current.mutationBusy) return
    if (pending.mode === 'quick') {
      updateUi({ pendingReset: null })
      void applyDeltaToPaper(
        target,
        pending.paperId,
        quickStatusDelta('待读', { resetLastPage: true, baseline: pending.baseline }),
        '已退回待读，并重置上次页码',
      )
      return
    }
    void confirmFormReset(target, pending)
  }

  async function confirmFormReset(target: LibrarySession, pending: PendingReset): Promise<void> {
    const id = pending.paperId
    if (uiRef.current.formBusy) return
    updateUi({ pendingReset: null, formBusy: true, formError: null })
    let deltaApplied = false
    try {
      const first = await callLibraryRpc<PropertyUpdateResult>(
        propsRef.current.connection,
        'paper.properties.update',
        buildDeltaRequest(
          id,
          quickStatusDelta('待读', { resetLastPage: true, baseline: pending.baseline }),
        ),
      )
      if (!isCurrentSession(target)) return
      if (first.status === 'conflict') {
        updateUi({ formBusy: false, formError: '状态未写入：内容发生冲突，请重新载入后再试。' })
        return
      }
      deltaApplied = true
      const stillSelected = target.selection.focusedId === id
      if (stillSelected && first.detail !== undefined) {
        target.detail = first.detail
        target.detailId = first.detail.id
      }
      if (!stillSelected) {
        if (pending.patch === undefined) {
          target.drafts.discard(id)
        } else {
          // The status/page part is saved, but the remaining fields are not:
          // keep that paper's draft and record the new saved status baseline.
          const savedDraft = target.drafts.get(id)
          if (savedDraft !== undefined) {
            target.drafts.save({
              ...savedDraft,
              formInitial: { ...savedDraft.formInitial, status: '待读' },
              formBase: { ...savedDraft.formBase, status: '待读' },
            })
          }
        }
        updateUi({ formBusy: false })
        await reloadLoadedRange(target, { refreshDetail: true })
        return
      }
      // The confirmed delta applied the status part; only the other fields remain dirty.
      const current = uiRef.current
      if (current.formId === id && current.formBase !== null && current.formInitial !== null) {
        updateUi({
          formBase: { ...current.formBase, status: '待读' },
          formInitial: { ...current.formInitial, status: '待读' as ReadingStatus },
        })
        snapshotFormDraft(target)
      }
      if (pending.patch !== undefined && pending.base !== undefined) {
        const second = await callLibraryRpc<PropertyUpdateResult>(
          propsRef.current.connection,
          'paper.properties.update',
          buildPatchRequest(id, pending.patch, pending.base),
        )
        if (!isCurrentSession(target)) return
        if (target.selection.focusedId !== id) {
          if (second.status !== 'conflict') target.drafts.discard(id)
          updateUi({ formBusy: false })
          await reloadLoadedRange(target, { refreshDetail: true })
          return
        }
        if (second.status === 'conflict') {
          if (second.detail !== undefined) {
            target.detail = second.detail
            target.detailId = second.detail.id
          }
          snapshotFormDraft(target)
          updateUi({ formBusy: false, conflicts: second.conflicts ?? [], formError: null })
          bump()
          await reloadLoadedRange(target, { refreshDetail: false })
          return
        }
        target.drafts.discard(id)
        if (second.detail !== undefined) {
          target.detail = second.detail
          target.detailId = second.detail.id
          syncFormFromDetail(target, second.detail, true)
        } else {
          const currentForm = uiRef.current
          if (currentForm.formId === id && currentForm.form !== null) {
            updateUi({
              formInitial: currentForm.form,
              formBase: { ...(currentForm.formBase ?? {}), ...pending.patch },
              formEdited: false,
            })
          }
        }
        updateUi({
          formBusy: false,
          conflicts: null,
          formErrors: {},
          formError: null,
          pendingReset: null,
        })
        bump()
        pushNotice(
          'success',
          second.status === 'saved' ? '状态和属性已保存' : '状态已退回待读，其余属性无需修改',
        )
        await reloadLoadedRange(target, { refreshDetail: false })
        return
      }
      target.drafts.discard(id)
      if (first.detail !== undefined) {
        syncFormFromDetail(target, first.detail, true)
      } else {
        const currentForm = uiRef.current
        if (currentForm.formId === id && currentForm.form !== null) {
          updateUi({ formInitial: currentForm.form, formEdited: false })
        }
      }
      updateUi({
        formBusy: false,
        conflicts: null,
        formErrors: {},
        formError: null,
        pendingReset: null,
      })
      bump()
      pushNotice(
        'success',
        first.status === 'saved' ? '已退回待读，并重置上次页码' : '没有需要保存的更改',
      )
      await reloadLoadedRange(target, { refreshDetail: false })
    } catch (error) {
      if (!isCurrentSession(target)) return
      snapshotFormDraft(target)
      updateUi({ formBusy: false, formError: `保存失败：${errorMessage(error)}` })
      if (deltaApplied) void reloadLoadedRange(target, { refreshDetail: false })
    }
  }

  async function addExistingProject(key: string): Promise<void> {
    const target = sessionRef.current
    const detail = target.detail
    if (detail === null || uiRef.current.projectBusy) return
    if (detail.incompatibleFields.includes('projects')) {
      updateUi({ projectPanelError: '课题字段现有类型不兼容，在 Obsidian 修复后才能关联。' })
      return
    }
    if (detail.projects.some((project) => project.key === key)) {
      updateUi({
        projectPanelOpen: false,
        projectNewName: '',
        projectUsePapersTemplate: false,
        projectPanelError: null,
      })
      return
    }
    updateUi({ projectBusy: true, projectPanelError: null })
    try {
      const result = await callLibraryRpc<PropertyUpdateResult>(
        propsRef.current.connection,
        'paper.properties.update',
        buildDeltaRequest(detail.id, addProjectDelta(key)),
      )
      if (!isCurrentSession(target)) return
      if (result.status === 'conflict') {
        updateUi({ projectBusy: false, projectPanelError: '内容发生冲突，未写入。' })
        return
      }
      updateUi({
        projectBusy: false,
        projectPanelOpen: false,
        projectNewName: '',
        projectUsePapersTemplate: false,
        projectPanelError: null,
      })
      const applied = applyDetailIfSelected(target, detail.id, result.detail)
      pushNotice(
        result.status === 'saved' ? 'success' : 'info',
        result.status === 'saved' ? '已关联课题' : '已经关联过该课题',
      )
      await reloadLoadedRange(target, {
        refreshDetail: !(applied && target.selection.focusedId === detail.id),
      })
    } catch (error) {
      if (!isCurrentSession(target)) return
      updateUi({ projectBusy: false, projectPanelError: `关联失败：${errorMessage(error)}` })
    }
  }

  async function removeProjectFromDetail(key: string, title: string): Promise<void> {
    const target = sessionRef.current
    const detail = target.detail
    if (detail === null || uiRef.current.projectBusy) return
    if (detail.incompatibleFields.includes('projects')) return
    updateUi({ projectBusy: true, projectPanelError: null })
    try {
      const result = await callLibraryRpc<PropertyUpdateResult>(
        propsRef.current.connection,
        'paper.properties.update',
        buildDeltaRequest(detail.id, removeProjectDelta(key)),
      )
      if (!isCurrentSession(target)) return
      if (result.status === 'conflict') {
        updateUi({ projectBusy: false, projectPanelError: '内容发生冲突，未写入。' })
        return
      }
      updateUi({ projectBusy: false, projectPanelError: null })
      const applied = applyDetailIfSelected(target, detail.id, result.detail)
      pushNotice('success', `已移出课题「${title}」（仅移除链接，不删除课题笔记）`)
      await reloadLoadedRange(target, {
        refreshDetail: !(applied && target.selection.focusedId === detail.id),
      })
    } catch (error) {
      if (!isCurrentSession(target)) return
      updateUi({ projectBusy: false, projectPanelError: `移除失败：${errorMessage(error)}` })
    }
  }

  async function createAndLinkProject(): Promise<void> {
    const target = sessionRef.current
    const detail = target.detail
    const current = uiRef.current
    if (detail === null || current.projectBusy) return
    const name = current.projectNewName.trim()
    if (name.length === 0) {
      updateUi({ projectPanelError: '请输入课题名称' })
      return
    }
    if (name.length > 80) {
      updateUi({ projectPanelError: '课题名称需为 1–80 个字符' })
      return
    }
    if (detail.incompatibleFields.includes('projects')) {
      updateUi({ projectPanelError: '课题字段现有类型不兼容，在 Obsidian 修复后才能关联。' })
      return
    }
    const targetId = detail.id
    updateUi({ projectBusy: true, projectPanelError: null })
    try {
      const created = await callLibraryRpc<ProjectCreateResult>(
        propsRef.current.connection,
        'projects.create',
        { name, template: current.projectUsePapersTemplate ? 'papers' : 'blank' },
      )
      if (!isCurrentSession(target)) return
      const stillSame = target.selection.focusedId === targetId && target.detail?.id === targetId
      let linkError: string | null = null
      let linkApplied = false
      let linkedDetail: WorkspaceDetail | undefined
      if (
        stillSame &&
        target.detail !== null &&
        !target.detail.incompatibleFields.includes('projects')
      ) {
        if (target.detail.projects.some((project) => project.key === created.project.key)) {
          linkApplied = true
          linkedDetail = target.detail
        } else {
          try {
            const linked = await callLibraryRpc<PropertyUpdateResult>(
              propsRef.current.connection,
              'paper.properties.update',
              buildDeltaRequest(targetId, addProjectDelta(created.project.key)),
            )
            if (!isCurrentSession(target)) return
            if (linked.status === 'conflict') linkError = '内容发生冲突'
            else {
              linkApplied = true
              linkedDetail = linked.detail
            }
          } catch (error) {
            linkError = errorMessage(error)
          }
        }
      }
      if (!isCurrentSession(target)) return
      if (stillSame && linkedDetail !== undefined)
        applyDetailIfSelected(target, targetId, linkedDetail)
      if (!stillSame) {
        updateUi({
          projectBusy: false,
          projectNewName: '',
          projectUsePapersTemplate: false,
          projectPanelError: null,
          projectPanelOpen: false,
        })
        pushNotice('info', `已创建课题「${created.project.title}」。当前已切换论文，未自动关联。`)
      } else if (linkApplied) {
        updateUi({
          projectBusy: false,
          projectNewName: '',
          projectUsePapersTemplate: false,
          projectPanelError: null,
          projectPanelOpen: false,
        })
        pushNotice(
          'success',
          created.created
            ? `已创建并关联课题「${created.project.title}」`
            : `已关联课题「${created.project.title}」`,
        )
      } else if (linkError !== null) {
        updateUi({
          projectBusy: false,
          projectPanelError: `课题「${created.project.title}」已创建，但关联失败：${linkError}`,
        })
      } else {
        updateUi({
          projectBusy: false,
          projectPanelError: `课题「${created.project.title}」已创建，但当前论文的课题字段不兼容，未自动关联；请在 Obsidian 修复后再关联。`,
        })
      }
      const appliedNow = stillSame && linkApplied && target.selection.focusedId === targetId
      await reloadLoadedRange(target, { refreshDetail: !appliedNow })
    } catch (error) {
      if (!isCurrentSession(target)) return
      updateUi({ projectBusy: false, projectPanelError: `新建课题失败：${errorMessage(error)}` })
    }
  }

  function toggleProjectPanel(): void {
    const open = !uiRef.current.projectPanelOpen
    updateUi({
      projectPanelOpen: open,
      projectPanelError: null,
      ...(open ? {} : { projectNewName: '', projectUsePapersTemplate: false }),
    })
    if (open) {
      window.setTimeout(() => {
        const input = document.getElementById('lib-new-project-input') as HTMLInputElement | null
        input?.focus()
      }, 0)
    } else {
      projectButtonRef.current?.focus()
    }
  }

  function clearSelection(): void {
    cancelActiveBatch()
    updateUi({ batchError: null, focusNotice: null })
    applySelection(emptySelection())
  }

  async function runBatch(operation: BatchOperation): Promise<void> {
    if (uiRef.current.batchBusy) return
    const target = sessionRef.current
    const ids = batchSelectionIds(target.selection)
    if (ids.length === 0) return
    const d02 = d02State(target)
    const scope = d02.selectionScope
    if (scope === null || uiRef.current.queryLoading) {
      updateUi({
        batchError: '筛选结果正在更新，或当前服务不支持安全批量操作；请刷新论文列表后重试。',
        batchReport: null,
      })
      return
    }
    const sharedDeltas = operation.kind === 'mark-read' ? undefined : batchDeltasFor(operation)
    if (operation.kind !== 'mark-read' && sharedDeltas === undefined) {
      updateUi({
        batchError: operation.kind === 'add-tag' ? '请输入要追加的标签' : '请选择要追加的课题',
      })
      return
    }
    let payload: ReturnType<typeof buildBatchRequest>
    if (operation.kind === 'mark-read') {
      const itemDeltas: Array<{ id: string; delta: PropertyDelta[] }> = []
      for (const id of ids) {
        const loadedPaper =
          target.items.find((paper) => paper.id === id) ??
          (target.detail?.id === id ? target.detail : undefined)
        const baseline: StatusBaseline | undefined =
          loadedPaper === undefined
            ? d02.selectionBaselines.get(id)
            : { status: loadedPaper.status, lastPage: loadedPaper.lastPage ?? null }
        const deltas = baseline === undefined ? undefined : batchDeltasFor(operation, baseline)
        if (deltas === undefined) {
          updateUi({
            batchError: `缺少《${d02.selectionLabels.get(id) ?? id}》的当前状态与页码基线，未发送批量请求。`,
            batchReport: null,
          })
          return
        }
        itemDeltas.push({ id, delta: deltas })
      }
      payload = buildBatchRequest({ ...scope, ids }, { itemDeltas })
    } else if (sharedDeltas !== undefined) {
      payload = buildBatchRequest({ ...scope, ids }, { delta: sharedDeltas })
    } else {
      return
    }
    const texts =
      operation.kind === 'add-project'
        ? { saved: '已追加课题', unchanged: '已包含该课题，无需更改' }
        : operation.kind === 'add-tag'
          ? { saved: '已追加标签', unchanged: '已包含该标签，无需更改' }
          : { saved: '已标为已读', unchanged: '原本已是已读' }
    const controller = new AbortController()
    batchEpochRef.current += 1
    const runId = batchEpochRef.current
    batchAbortRef.current = controller
    updateUi({ batchBusy: true, batchError: null, batchReport: null })
    try {
      const result = await callLibraryBatchRpc<WorkspaceBatchUpdateResult>(
        propsRef.current.connection,
        payload,
        controller.signal,
      )
      if (!isCurrentSession(target) || runId !== batchEpochRef.current) return
      if (batchAbortRef.current === controller) batchAbortRef.current = null
      const report: BatchReportItem[] = result.items.map((item) => {
        const loaded =
          target.items.find((paper) => paper.id === item.id) ??
          (target.detail?.id === item.id ? target.detail : undefined)
        const title = item.title ?? d02.selectionLabels.get(item.id) ?? loaded?.title ?? item.id
        let message = item.message
        if (message === undefined) {
          if (item.status === 'saved') message = texts.saved
          else if (item.status === 'unchanged') message = texts.unchanged
          else if (item.status === 'conflict') message = '字段基线已变化，未写入'
          else if (item.status === 'failed') message = item.errorCode ?? '写入失败'
          else message = '已跳过'
        } else if (item.status === 'failed' && item.errorCode !== undefined) {
          message = `${item.errorCode}：${message}`
        }
        return { id: item.id, title, outcome: item.status, message }
      })
      const savedCount = report.filter((item) => item.outcome === 'saved').length
      const unchangedCount = report.filter((item) => item.outcome === 'unchanged').length
      const skippedCount = report.filter((item) => item.outcome === 'skipped').length
      const conflictCount = report.filter((item) => item.outcome === 'conflict').length
      const failCount = report.filter((item) => item.outcome === 'failed').length
      const parts: string[] = []
      if (savedCount > 0) parts.push(`成功 ${savedCount} 篇`)
      if (unchangedCount > 0) parts.push(`未改动 ${unchangedCount} 篇`)
      if (skippedCount > 0) parts.push(`跳过 ${skippedCount} 篇`)
      if (conflictCount > 0) parts.push(`冲突 ${conflictCount} 篇`)
      if (failCount > 0) parts.push(`失败 ${failCount} 篇`)
      updateUi({ batchBusy: false, batchReport: report, batchError: null })
      if (result.aborted === 'scope-changed') {
        pushNotice('info', '筛选范围已变化，批量操作已停止。')
      } else if (result.aborted === 'cancelled') {
        pushNotice('info', '批量操作已取消，剩余论文未写入。')
      } else if (failCount > 0 || conflictCount > 0) {
        pushNotice('error', `批量完成：${parts.join('，')}`)
      } else if (skippedCount > 0 || unchangedCount > 0) {
        pushNotice('info', `批量完成：${parts.join('，')}`)
      } else {
        pushNotice('success', `批量完成：${savedCount} 篇已处理`)
      }
      if (result.aborted === 'scope-changed') {
        await loadFirstPage(target, {
          fresh: true,
          refreshDetail: true,
          preserveBatchReport: true,
        })
      } else if (savedCount > 0 || unchangedCount > 0) {
        await reloadLoadedRange(target, { refreshDetail: true })
      }
    } catch (error) {
      const isActiveController = batchAbortRef.current === controller
      if (isActiveController) batchAbortRef.current = null
      const isCurrentRun = isActiveController && runId === batchEpochRef.current
      if (controller.signal.aborted || !isCurrentRun) {
        if (isCurrentRun && isCurrentSession(target) && uiRef.current.batchBusy) {
          updateUi({ batchBusy: false })
        }
        return
      }
      if (!isCurrentSession(target)) return
      if (
        error instanceof ClientRpcError &&
        (error.code === 'ERR_SELECTION_STALE' || error.code === 'ERR_SELECTION_INVALID')
      ) {
        updateUi({ batchBusy: false, batchError: error.message, batchReport: null })
        pushNotice('error', error.message)
        d02.selectionScope = null
        await loadFirstPage(target, { fresh: true, refreshDetail: true })
        return
      }
      updateUi({ batchBusy: false, batchError: errorMessage(error), batchReport: null })
      pushNotice('error', `批量操作失败：${errorMessage(error)}`)
    }
  }

  async function copyPaperLink(
    paper: Pick<WorkspacePaper, 'noteRelativePath' | 'title'>,
  ): Promise<void> {
    const link = formatPaperWikiLink(paper.noteRelativePath, paper.title)
    try {
      await copyTextToClipboard(link)
      pushNotice('success', '已复制论文双链')
    } catch (error) {
      pushNotice('error', `复制失败：${errorMessage(error)}`)
    }
  }

  async function copyPdfPageLink(
    detail: WorkspaceDetail,
    highlight: { page: number },
  ): Promise<void> {
    const link = formatPdfPageLink(detail.pdfRelativePath, highlight.page, detail.title)
    if (link === undefined) return
    try {
      await copyTextToClipboard(link)
      pushNotice('success', '已复制 PDF 页链接')
    } catch (error) {
      pushNotice('error', `复制失败：${errorMessage(error)}`)
    }
  }

  async function copyHighlightBlockRef(
    detail: WorkspaceDetail,
    highlight: WorkspaceDetail['highlights'][number],
  ): Promise<void> {
    if (highlight.storage !== 'reference') {
      pushNotice('error', '旧版内联高亮不生成新块引用；本版起新保存的高亮才写入独立引用区块')
      return
    }
    const link = formatHighlightBlockRef(
      detail.noteRelativePath,
      highlight.id,
      highlight.page,
      detail.title,
    )
    if (link === undefined) {
      pushNotice('error', '高亮块标识或页码不可用，未复制引用')
      return
    }
    try {
      await copyTextToClipboard(link)
      pushNotice(
        'success',
        '已复制高亮块引用；可粘贴到综述、实验或组会笔记。删除原高亮会使旧引用失效。',
      )
    } catch (error) {
      pushNotice('error', `复制失败：${errorMessage(error)}`)
    }
  }

  async function copyDraftValue(field: EditableProperty, value: unknown): Promise<void> {
    try {
      await copyTextToClipboard(propertyValueForClipboard(field, value))
      pushNotice('success', `已复制「${PROPERTY_LABELS[field]}」的草稿值`)
    } catch (error) {
      pushNotice('error', `复制失败：${errorMessage(error)}`)
    }
  }

  async function runImport(
    action: () => void | Promise<ImportBatchOutcome | void>,
    options: { retryIndices?: readonly number[]; selectedFiles?: readonly File[] } = {},
  ): Promise<void> {
    const target = sessionRef.current
    if (uiRef.current.importBusy) return
    const isRetry = options.retryIndices !== undefined
    if (!isRetry) {
      importBatchMemories.delete(target)
      importBatchFilesRef.current = []
      updateUi({ importBatch: null, importRefreshError: null })
    }
    updateUi({ importBusy: true, importError: null, importNotice: null, importRefreshError: null })
    try {
      const outcome = action()
      const submittedAsync =
        outcome !== undefined && typeof (outcome as PromiseLike<unknown>).then === 'function'
      const resolved = await outcome
      if (!isCurrentSession(target)) return
      const incoming =
        resolved !== null &&
        typeof resolved === 'object' &&
        'files' in resolved &&
        'total' in resolved
          ? (resolved as ImportBatchOutcome)
          : undefined
      let completedBatch: ImportBatchOutcome | undefined
      if (isRetry) {
        const retryIndices = options.retryIndices ?? []
        const current = uiRef.current.importBatch
        if (incoming === undefined || current === null) {
          updateUi({
            importBusy: false,
            importNotice: null,
            importError: '重试未返回逐文件结果，失败项保持不变',
          })
          return
        }
        const merged = mergeImportRetry(current, retryIndices, incoming)
        if (!merged.consistent) {
          updateUi({
            importBusy: false,
            importNotice: null,
            importError: '重试结果与失败文件不一致，失败项保持不变',
          })
          return
        }
        completedBatch = merged.batch
        importBatchMemories.set(target, {
          batch: merged.batch,
          files: importBatchFilesRef.current,
        })
        updateUi({ importBatch: merged.batch })
      } else if (incoming !== undefined) {
        const selectedFiles = options.selectedFiles
        const summary = summarizeImportBatch(incoming)
        if (
          !summary.consistent ||
          (selectedFiles !== undefined && incoming.files.length !== selectedFiles.length)
        ) {
          updateUi({
            importBusy: false,
            importNotice: null,
            importError: '导入结果与所选文件数量不一致，请重新选择文件再试',
          })
          return
        }
        importBatchFilesRef.current = selectedFiles ?? []
        completedBatch = incoming
        importBatchMemories.set(target, { batch: incoming, files: importBatchFilesRef.current })
        updateUi({ importBatch: incoming })
      }
      updateUi({
        importBusy: true,
        importNotice: '文件处理结束，正在刷新论文库…',
        importError: null,
      })
      const refreshed = await loadFirstPage(target, {
        notifyActivity: false,
        reportError: false,
      })
      if (!isCurrentSession(target)) return
      if (!refreshed) {
        updateUi({
          importBusy: false,
          importNotice: null,
          importRefreshError:
            '文件处理已结束，但列表未更新；点击“重新刷新”只重新读取列表，不会重传文件。',
        })
        return
      }
      updateUi({ importBusy: false, importNotice: null, importRefreshError: null })
      try {
        propsRef.current.onActivity?.()
      } catch {
        // Notification only.
      }
      if (completedBatch !== undefined) {
        // The result panel shows counts, every failed file and the failed-only
        // retry action. Never emit the old misleading "retry failures" text.
        return
      }
      pushNotice('success', submittedAsync ? '导入完成，论文库已刷新' : '已提交导入并刷新论文库')
    } catch (error) {
      if (!isCurrentSession(target)) return
      updateUi({ importBusy: false, importNotice: null, importError: errorMessage(error) })
    }
  }

  async function retryFailedImports(): Promise<void> {
    if (uiRef.current.importBusy) return
    const batch = uiRef.current.importBatch
    if (batch === null) return
    const retryIndices = batch.files.flatMap((file, index) =>
      file.state === 'failed' ? [index] : [],
    )
    if (retryIndices.length === 0) return
    const files = importBatchFilesRef.current
    const retryFiles: File[] = []
    for (const index of retryIndices) {
      const file = files[index]
      if (file === undefined) {
        updateUi({ importError: '内存中找不到失败文件，请重新选择文件导入' })
        return
      }
      retryFiles.push(file)
    }
    await runImport(() => propsRef.current.onImportFiles(retryFiles), { retryIndices })
  }

  async function retryImportRefresh(): Promise<void> {
    const target = sessionRef.current
    if (uiRef.current.importBusy || uiRef.current.queryLoading) return
    updateUi({ importRefreshError: null, queryError: null })
    const refreshed = await loadFirstPage(target, {
      notifyActivity: false,
      fresh: true,
      reportError: false,
    })
    if (!isCurrentSession(target)) return
    if (!refreshed) {
      updateUi({
        importRefreshError: '仍未读取到最新列表，请稍后点击“重新刷新”重试。',
      })
      return
    }
    try {
      propsRef.current.onActivity?.()
    } catch {
      // Notification only.
    }
  }

  function toggleImportPanel(): void {
    const open = !uiRef.current.importOpen
    updateUi({ importOpen: open, infoOpen: false, rowMenu: null, importError: null })
    if (open) {
      window.setTimeout(() => {
        const input = document.getElementById('lib-import-file-path') as HTMLInputElement | null
        input?.focus()
      }, 0)
    } else {
      importButtonRef.current?.focus()
    }
  }

  function pickPdfFiles(): void {
    updateUi({ importOpen: false, importError: null, infoOpen: false })
    fileInputRef.current?.click()
  }

  function handleFileInputChange(event: React.ChangeEvent<HTMLInputElement>): void {
    const list = event.target.files
    const files = list === null ? [] : Array.from(list)
    event.target.value = ''
    if (files.length === 0) return
    void runImport(() => propsRef.current.onImportFiles(files), { selectedFiles: files })
  }

  function submitImportFilePath(): void {
    const path = uiRef.current.importFilePath.trim()
    if (path.length === 0) {
      updateUi({ importError: '请输入 PDF 文件的完整路径' })
      return
    }
    updateUi({ importOpen: false, importFilePath: '', importError: null })
    void runImport(() => propsRef.current.onImportPath(path))
  }

  function submitImportFolderPath(): void {
    const path = uiRef.current.importFolderPath.trim()
    if (path.length === 0) {
      updateUi({ importError: '请输入包含 PDF 的文件夹路径' })
      return
    }
    updateUi({ importOpen: false, importFolderPath: '', importError: null })
    void runImport(() => propsRef.current.onImportFolder(path))
  }

  function dragHasFiles(event: React.DragEvent): boolean {
    const types = event.dataTransfer?.types
    if (types === undefined || types === null) return false
    for (let index = 0; index < types.length; index += 1) {
      if (types[index] === 'Files') return true
    }
    return false
  }

  function handleDragEnter(event: React.DragEvent<HTMLElement>): void {
    if (!dragHasFiles(event)) return
    event.preventDefault()
    dragDepthRef.current += 1
    setDraggingFiles(true)
  }

  function handleDragOver(event: React.DragEvent<HTMLElement>): void {
    if (!dragHasFiles(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    if (!draggingFiles) setDraggingFiles(true)
  }

  function handleDragLeave(event: React.DragEvent<HTMLElement>): void {
    if (!dragHasFiles(event)) return
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) setDraggingFiles(false)
  }

  function handleDrop(event: React.DragEvent<HTMLElement>): void {
    if (!dragHasFiles(event)) return
    event.preventDefault()
    dragDepthRef.current = 0
    setDraggingFiles(false)
    const files = event.dataTransfer.files
    if (files !== undefined && files !== null && files.length > 0) {
      const selected = Array.from(files)
      void runImport(() => propsRef.current.onImportFiles(selected), { selectedFiles: selected })
    }
  }

  function updateSearchDraft(value: string): void {
    const target = sessionRef.current
    const next = setSearchDraft(target.query, value)
    if (next === target.query) return
    target.query = next
    bump()
  }

  function submitSearch(): void {
    const target = sessionRef.current
    updateUi({ infoOpen: false, importOpen: false })
    commitQuery(commitSearch(target.query, target.query.draftQ))
  }

  function handleSearchKeyDown(event: React.KeyboardEvent<HTMLInputElement>): void {
    if (shouldSubmitOnEnter(event.nativeEvent, searchComposingRef.current)) {
      event.preventDefault()
      submitSearch()
    }
  }

  function handleRowClick(id: string, event: React.MouseEvent<HTMLButtonElement>): void {
    const target = sessionRef.current
    const orderedIds = target.items.map((paper) => paper.id)
    const toggle = event.ctrlKey || event.metaKey
    const range = event.shiftKey
    const next = clickSelection(target.selection, id, orderedIds, { toggle, range })
    updateUi({ focusNotice: null })
    applySelection(next)
    if (!toggle && !range && layout.narrow) updateUi({ narrowDetailOpen: true })
  }

  function focusRow(id: string): void {
    const element = document.getElementById(rowDomId(id)) as HTMLButtonElement | null
    if (element === null) return
    element.focus()
    if (scrollRef.current !== null) sessionRef.current.scrollTop = scrollRef.current.scrollTop
  }

  function handleRowKeyDown(id: string, event: React.KeyboardEvent<HTMLButtonElement>): void {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      event.stopPropagation()
      propsRef.current.onOpen(id)
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const target = sessionRef.current
      const orderedIds = target.items.map((paper) => paper.id)
      const next = moveSelection(
        target.selection,
        orderedIds,
        event.key === 'ArrowDown' ? 1 : -1,
        event.shiftKey,
      )
      updateUi({ focusNotice: null })
      applySelection(next)
      if (next.focusedId !== undefined) focusRow(next.focusedId)
      return
    }
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault()
      const rect = event.currentTarget.getBoundingClientRect()
      openRowMenuForPaper(id, { x: rect.right - 210, y: rect.top + 28 }, 'context')
    }
  }

  function openRowMenuForPaper(
    paperId: string,
    position: { x: number; y: number },
    trigger: 'button' | 'context',
  ): void {
    const width = 210
    const height = 150
    const maxX =
      typeof document === 'undefined'
        ? position.x
        : Math.max(8, document.documentElement.clientWidth - width - 8)
    const maxY =
      typeof document === 'undefined'
        ? position.y
        : Math.max(8, document.documentElement.clientHeight - height - 8)
    updateUi({
      rowMenu: {
        paperId,
        x: Math.min(Math.max(8, position.x), maxX),
        y: Math.min(Math.max(8, position.y), maxY),
        trigger,
      },
      infoOpen: false,
      importOpen: false,
    })
  }

  function openRowMenuFromButton(
    paperId: string,
    event: React.MouseEvent<HTMLButtonElement>,
  ): void {
    event.stopPropagation()
    const rect = event.currentTarget.getBoundingClientRect()
    openRowMenuForPaper(paperId, { x: rect.right - 210, y: rect.bottom + 4 }, 'button')
  }

  function openRowMenuFromContext(paperId: string, event: React.MouseEvent): void {
    event.preventDefault()
    openRowMenuForPaper(paperId, { x: event.clientX, y: event.clientY }, 'context')
  }

  function closeRowMenu(restoreFocus: boolean): void {
    const menu = uiRef.current.rowMenu
    if (menu === null) return
    updateUi({ rowMenu: null })
    if (restoreFocus) {
      window.setTimeout(() => {
        const id = menu.trigger === 'button' ? `lib-more-${menu.paperId}` : rowDomId(menu.paperId)
        const element = document.getElementById(id)
        element?.focus()
      }, 0)
    }
  }

  function handleRowMenuKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeRowMenu(true)
      return
    }
    if (event.key === 'Tab') {
      event.preventDefault()
      closeRowMenu(true)
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const menu = event.currentTarget
      const items = Array.from(
        menu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)'),
      )
      if (items.length === 0) return
      const index = items.indexOf(document.activeElement as HTMLButtonElement)
      let next = index + (event.key === 'ArrowDown' ? 1 : -1)
      if (next < 0) next = items.length - 1
      if (next >= items.length) next = 0
      items[next]?.focus()
    }
  }

  function setTab(tab: DetailTab): void {
    const target = sessionRef.current
    if (target.tab === tab) return
    target.tab = tab
    bump()
  }

  function handleTabKeyDown(
    event: React.KeyboardEvent<HTMLButtonElement>,
    current: DetailTab,
  ): void {
    const index = DETAIL_TABS.indexOf(current)
    let nextIndex = index
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % DETAIL_TABS.length
    else if (event.key === 'ArrowLeft')
      nextIndex = (index - 1 + DETAIL_TABS.length) % DETAIL_TABS.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = DETAIL_TABS.length - 1
    else return
    event.preventDefault()
    const next = DETAIL_TABS[nextIndex]
    if (next === undefined) return
    setTab(next)
    window.setTimeout(() => {
      const element = document.getElementById(`lib-tab-${next}`)
      element?.focus()
    }, 0)
  }

  function selectPaperFromDetail(id: string): void {
    updateUi({ focusNotice: null, narrowDetailOpen: true })
    applySelection(focusPaperFromDetail(sessionRef.current.selection, id))
  }

  function handleListScroll(event: React.UIEvent<HTMLDivElement>): void {
    sessionRef.current.scrollTop = event.currentTarget.scrollTop
  }

  function closeDrawer(focusTrigger = true): void {
    updateUi({ drawerOpen: false })
    if (focusTrigger) window.setTimeout(() => filterButtonRef.current?.focus(), 0)
  }

  function toggleDrawer(): void {
    const open = !uiRef.current.drawerOpen
    updateUi({ drawerOpen: open, infoOpen: false, importOpen: false, rowMenu: null })
    if (open) {
      window.setTimeout(() => {
        const closeButton = document.getElementById('lib-drawer-close')
        closeButton?.focus()
      }, 0)
    } else {
      filterButtonRef.current?.focus()
    }
  }

  function toggleInfo(): void {
    const open = !uiRef.current.infoOpen
    updateUi({ infoOpen: open, importOpen: false, rowMenu: null })
    if (open) {
      updateUi({ baseStatus: null, baseError: null })
      void refreshBaseAssetStatus()
    } else {
      infoButtonRef.current?.focus()
    }
  }

  async function refreshBaseAssetStatus(): Promise<void> {
    updateUi({ baseBusy: true, baseError: null })
    try {
      const status = await callLibraryRpc<ObsidianBaseStatus>(
        propsRef.current.connection,
        'obsidian.base.status',
        {},
      )
      if (!aliveRef.current) return
      updateUi({ baseStatus: status, baseBusy: false })
    } catch (error) {
      if (!aliveRef.current) return
      updateUi({ baseBusy: false, baseError: `检查论文库 Base 失败：${errorMessage(error)}` })
    }
  }

  async function installVerifiedBase(): Promise<void> {
    if (uiRef.current.baseBusy) return
    updateUi({ baseBusy: true, baseError: null })
    try {
      const status = await callLibraryRpc<ObsidianBaseStatus>(
        propsRef.current.connection,
        'obsidian.base.install',
        {},
      )
      if (!aliveRef.current) return
      updateUi({ baseStatus: status, baseBusy: false })
      pushNotice(
        status.state === 'installed' ? 'success' : 'info',
        status.state === 'installed' ? '已安装论文库 Base 到 Research/论文库.base' : status.message,
      )
    } catch (error) {
      if (!aliveRef.current) return
      updateUi({ baseBusy: false, baseError: `安装论文库 Base 失败：${errorMessage(error)}` })
    }
  }

  function updateFormField(
    field: 'title' | 'aliases' | 'authors' | 'year' | 'venue' | 'doi' | 'tags',
    value: string,
  ): void {
    const current = uiRef.current.form
    if (current === null) return
    updateUi({
      form: { ...current, [field]: value } as PropertyFormValues,
      formEdited: true,
      formErrors: {},
      formError: null,
    })
    snapshotFormDraft()
  }

  function updateFormStatus(status: ReadingStatus): void {
    const current = uiRef.current.form
    if (current === null) return
    updateUi({ form: { ...current, status }, formEdited: true, formErrors: {}, formError: null })
    snapshotFormDraft()
  }

  function toggleFormProject(key: string): void {
    const current = uiRef.current.form
    if (current === null) return
    const has = current.projects.includes(key)
    updateUi({
      form: {
        ...current,
        projects: has
          ? current.projects.filter((item) => item !== key)
          : [...current.projects, key],
      },
      formEdited: true,
      formErrors: {},
      formError: null,
    })
    snapshotFormDraft()
  }

  // --- silent cache revalidation (returning from the reader) ----------------
  async function refreshDetailSilently(target: LibrarySession, id: string): Promise<void> {
    const tracker = detailTrackerRef.current as RequestTracker
    const ticket = tracker.begin()
    try {
      const detail = await callLibraryRpc<WorkspaceDetail>(
        propsRef.current.connection,
        'library.detail',
        { id },
      )
      if (
        !isCurrentSession(target) ||
        !tracker.isCurrent(ticket) ||
        target.selection.focusedId !== id
      )
        return
      const cached = target.detail
      if (cached !== null && cached.id === id && sameWorkspaceDetail(cached, detail)) return
      target.detail = detail
      target.detailId = detail.id
      rememberPaperLabels(d02State(target), [detail])
      syncFormFromDetail(target, detail, false)
      updateUi({ detailError: null })
    } catch {
      // Background validation never replaces cached detail or a draft with an error.
    }
  }

  async function fetchLoadedRange(
    target: LibrarySession,
    tracker: RequestTracker,
    ticket: number,
    loadedCount: number,
    options: { focusCandidate?: string; fresh?: boolean } = {},
  ): Promise<{ snapshot?: LoadedRangeSnapshot; error?: string; stale?: boolean }> {
    let stale = false
    let failure: string | undefined
    const d02 = d02State(target)
    d02.selectionScope = null
    const snapshot = await collectLoadedRangeSnapshot(loadedCount, async (request) => {
      let page: WorkspacePageResult
      try {
        const payload: Record<string, unknown> = {
          ...toWorkspaceQuery(target.query, {
            limit: request.limit,
            ...(request.cursor === undefined ? { scopeViewId: d02.scopeViewId } : {}),
            ...(request.cursor !== undefined ? { cursor: request.cursor } : {}),
            ...(request.cursor === undefined && options.focusCandidate !== undefined
              ? { focusId: options.focusCandidate }
              : {}),
          }),
        }
        if (request.cursor === undefined && options.fresh === true) payload.fresh = true
        page = await callLibraryRpc<WorkspacePageResult>(
          propsRef.current.connection,
          'library.query',
          payload,
        )
      } catch (error) {
        if (!isCurrentSession(target) || !tracker.isCurrent(ticket)) {
          stale = true
          return undefined
        }
        failure = errorMessage(error)
        return undefined
      }
      if (!isCurrentSession(target) || !tracker.isCurrent(ticket)) {
        stale = true
        return undefined
      }
      return page
    })
    if (stale) return { stale: true }
    if (snapshot === undefined) return { error: failure ?? '读取论文库失败' }
    return { snapshot }
  }

  function applyLoadedRangeToTarget(
    target: LibrarySession,
    snapshot: LoadedRangeSnapshot,
  ): LoadedRangeApplication {
    const applied = applyLoadedRangeResult(target, snapshot)
    target.items = applied.items
    target.firstPage = applied.firstPage
    target.result = applied.result
    target.query = { ...target.query, cursor: applied.cursor }
    target.selection = applied.selection
    const d02 = d02State(target)
    d02.selectionScope = (applied.firstPage ?? applied.result)?.selectionScope ?? null
    rememberPaperLabels(d02, applied.items)
    if (applied.selection.focusedId !== undefined) {
      target.lastViewedId = applied.selection.focusedId
    }
    const focused = applied.selection.focusedId
    if (focused === undefined || target.detailId !== focused) {
      target.detail = null
      target.detailId = undefined
    }
    if (applied.selectionChanged && applied.focusedChanged) clearSelectionScopedUi(target)
    return applied
  }

  /**
   * Refresh the already loaded range after a successful mutation. The same
   * number of rows (or fewer when the server total shrank) and a cursor for
   * this fresh snapshot replace the old pages; scroll, selection and drafts
   * are not reset.
   */
  async function reloadLoadedRange(
    target: LibrarySession,
    options: { refreshDetail?: boolean; notifyActivity?: boolean } = {},
  ): Promise<boolean> {
    const tracker = queryTrackerRef.current as RequestTracker
    const ticket = tracker.begin()
    updateUi({ queryLoading: true, queryError: null, loadingMore: false })
    const focusCandidate = target.selection.focusedId ?? target.lastViewedId
    const outcome = await fetchLoadedRange(
      target,
      tracker,
      ticket,
      target.items.length > 0 ? target.items.length : LIBRARY_PAGE_SIZE,
      focusCandidate !== undefined ? { focusCandidate } : {},
    )
    if (outcome.stale === true || !isCurrentSession(target) || !tracker.isCurrent(ticket)) {
      return false
    }
    if (outcome.snapshot === undefined) {
      updateUi({
        queryLoading: false,
        loadingMore: false,
        queryError: outcome.error ?? '读取论文库失败',
      })
      return false
    }
    const applied = applyLoadedRangeToTarget(target, outcome.snapshot)
    updateUi({
      queryLoading: false,
      queryError: null,
      loadingMore: false,
      rowMenu: null,
      focusNotice: applied.notice ?? (applied.selectionChanged ? null : uiRef.current.focusNotice),
    })
    if (options.refreshDetail !== false || applied.focusedChanged) {
      if (applied.selection.focusedId !== undefined) {
        void loadDetail(target, applied.selection.focusedId)
      }
    }
    if (options.notifyActivity === true) {
      try {
        propsRef.current.onActivity?.()
      } catch {
        // A notification callback must not break the library view.
      }
    }
    return true
  }

  /**
   * Show the cached pages immediately, then quietly ask the server for a
   * snapshot covering every loaded row (and focused detail). One request
   * covers the whole loaded range up to the server's 200-row limit; larger
   * lists continue through the fresh snapshot's own cursor. Identical answers
   * only adopt the fresh metadata/cursor. A proven difference swaps in the
   * fresh rows/facets, preserves scroll, and keeps drafts protected.
   */
  async function validateCachedSession(target: LibrarySession): Promise<void> {
    const tracker = queryTrackerRef.current as RequestTracker
    const ticket = tracker.begin()
    const initialFocus = target.selection.focusedId
    const hadCachedDetail =
      initialFocus !== undefined && target.detail !== null && target.detail.id === initialFocus
    const loadedCount = target.items.length
    if (loadedCount === 0) return
    const focusCandidate = initialFocus ?? target.lastViewedId
    const outcome = await fetchLoadedRange(
      target,
      tracker,
      ticket,
      loadedCount,
      focusCandidate !== undefined ? { focusCandidate } : {},
    )
    if (outcome.stale === true || outcome.snapshot === undefined) return
    if (!isCurrentSession(target) || !tracker.isCurrent(ticket)) return
    if (target.selection.focusedId !== initialFocus) return
    const fetched = outcome.snapshot
    if (sameLoadedRange(target.items, target.result, fetched.items, fetched.firstPage)) {
      // Same visible rows/facets: adopt this fresh snapshot's cursor/metadata
      // so "load more" never depends on an old in-memory Host snapshot.
      target.items = fetched.items
      target.firstPage = fetched.firstPage
      target.result = fetched.lastResult
      target.query = { ...target.query, cursor: fetched.cursor }
      const d02 = d02State(target)
      d02.selectionScope = (fetched.firstPage ?? fetched.lastResult)?.selectionScope ?? null
      rememberPaperLabels(d02, fetched.items)
    } else {
      const applied = applyLoadedRangeToTarget(target, fetched)
      updateUi({
        queryLoading: false,
        queryError: null,
        loadingMore: false,
        rowMenu: null,
        focusNotice: applied.notice ?? uiRef.current.focusNotice,
      })
      pushNotice('info', '检测到论文库有更新，已刷新列表并保留阅读位置与未保存的草稿。')
      if (applied.focusedChanged) {
        if (applied.selection.focusedId !== undefined) {
          void loadDetail(target, applied.selection.focusedId)
        }
        return
      }
    }
    if (
      hadCachedDetail &&
      initialFocus !== undefined &&
      target.selection.focusedId === initialFocus &&
      target.detail !== null &&
      target.detail.id === initialFocus
    ) {
      await refreshDetailSilently(target, initialFocus)
    }
  }

  // --- effects -------------------------------------------------------------
  React.useLayoutEffect(() => {
    const element = rootRef.current
    if (element === null) return undefined
    const applyWidth = (raw: number): void => {
      if (!Number.isFinite(raw) || raw <= 0) return
      const next = Math.round(raw * 100) / 100
      setContainerWidth((previous) => {
        if (previous !== null && Math.abs(previous - next) < 0.5) return previous
        return next
      })
    }
    const measure = (): void => {
      applyWidth(element.getBoundingClientRect().width || element.clientWidth)
    }
    // Measure synchronously before paint so the first visible frame already
    // uses the real content width instead of flashing a wide placeholder.
    measure()
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver((entries) => {
        const entry = entries[0]
        applyWidth(
          entry !== undefined ? entry.contentRect.width : element.getBoundingClientRect().width,
        )
      })
      observer.observe(element)
      return () => observer.disconnect()
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', measure)
      return () => window.removeEventListener('resize', measure)
    }
    return undefined
  }, [])

  React.useEffect(() => {
    const target = librarySessionStore.get(propsRef.current.connection)
    aliveRef.current = true
    dragDepthRef.current = 0
    setDraggingFiles(false)
    const savedImport = importBatchMemories.get(target)
    uiRef.current = {
      ...createInitialUi(propsRef.current.connection !== undefined),
      importBatch: savedImport?.batch ?? null,
    }
    importBatchFilesRef.current = savedImport?.files ?? []
    ;(queryTrackerRef.current as RequestTracker).invalidate()
    ;(detailTrackerRef.current as RequestTracker).invalidate()
    if (propsRef.current.connection === undefined) {
      updateUi({ queryLoading: false })
    } else if (target.result !== null && target.items.length > 0) {
      // Returning from the reader must not replace accumulated pages with a
      // fresh first page before the saved scroll offset is restored.
      updateUi({ queryLoading: false })
      const focused = target.selection.focusedId
      if (focused !== undefined) {
        if (target.detail !== null && target.detail.id === focused) {
          // Restore the cached form/draft immediately so fields are editable
          // on the very first pass; background validation may refresh later.
          syncFormFromDetail(target, target.detail, false)
        } else {
          void loadDetail(target, focused)
        }
      }
      void validateCachedSession(target)
    } else {
      void loadFirstPage(target, { refreshDetail: true })
    }
    return () => {
      snapshotFormDraft(target)
      aliveRef.current = false
      const batchController = batchAbortRef.current
      if (batchController !== null) {
        batchAbortRef.current = null
        batchEpochRef.current += 1
        batchController.abort()
      }
      uiRef.current = {
        ...uiRef.current,
        batchBusy: false,
        batchReport: null,
        batchError: null,
      }
      ;(queryTrackerRef.current as RequestTracker).invalidate()
      ;(detailTrackerRef.current as RequestTracker).invalidate()
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current)
        noticeTimerRef.current = null
      }
    }
  }, [connection])

  React.useEffect(() => {
    if (ui.rowMenu === null) return
    const first = rowMenuRef.current?.querySelector<HTMLButtonElement>(
      'button[role="menuitem"]:not(:disabled)',
    )
    first?.focus()
  }, [ui.rowMenu])

  React.useEffect(() => {
    if (ui.pendingReset === null) return undefined
    const timer = window.setTimeout(() => cancelResetRef.current?.focus(), 0)
    return () => window.clearTimeout(timer)
  }, [ui.pendingReset])

  React.useLayoutEffect(() => {
    const element = scrollRef.current
    if (element === null) return
    const target = sessionRef.current
    const desired = target.scrollTop
    if (Math.abs(element.scrollTop - desired) > 1) element.scrollTop = desired
    if (Math.abs(element.scrollTop - target.scrollTop) > 1) target.scrollTop = element.scrollTop
  }, [session.result?.snapshotId, session.items.length, layout.mode, ui.narrowDetailOpen])

  React.useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'k'
      ) {
        if (uiRef.current.pendingReset !== null) return
        event.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
        return
      }
      if (event.key !== 'Escape') return
      const current = uiRef.current
      if (current.pendingReset !== null) {
        event.preventDefault()
        cancelReset()
        return
      }
      if (current.rowMenu !== null) {
        event.preventDefault()
        closeRowMenu(true)
        return
      }
      if (current.drawerOpen) {
        event.preventDefault()
        closeDrawer()
        return
      }
      if (current.infoOpen) {
        event.preventDefault()
        updateUi({ infoOpen: false })
        infoButtonRef.current?.focus()
        return
      }
      if (current.importOpen) {
        event.preventDefault()
        updateUi({ importOpen: false })
        importButtonRef.current?.focus()
        return
      }
      if (current.projectPanelOpen) {
        event.preventDefault()
        updateUi({
          projectPanelOpen: false,
          projectNewName: '',
          projectUsePapersTemplate: false,
          projectPanelError: null,
        })
        projectButtonRef.current?.focus()
        return
      }
      if (typeof document !== 'undefined' && document.activeElement === searchRef.current) {
        event.preventDefault()
        const target = sessionRef.current
        target.query = setSearchDraft(target.query, target.query.q)
        bump()
        searchRef.current?.blur()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // --- render: top bar, popovers, banners ----------------------------------
  function renderBaseAssetSection(): React.ReactNode {
    const status = ui.baseStatus
    const relativePath = status?.relativePath ?? 'Research/论文库.base'
    let description: string
    if (status === null) {
      description = ui.baseBusy ? '正在检查论文库 Base…' : '尚未检查论文库 Base。'
    } else if (status.state === 'installed') {
      description =
        '已安装，内容与经验证模板一致。在 Obsidian 中打开它，可使用全部论文、继续阅读、待补信息、未归课题四个原生视图。'
    } else if (status.state === 'modified') {
      description = '已有同名 Base，但内容与经验证模板不同；这是现有文件，工作台没有覆盖。'
    } else if (status.state === 'blocked') {
      description = `未安装：${status.message}`
    } else {
      description =
        '可选：在 Obsidian 中启用自带的 Bases 后，可用它查看全部论文、继续阅读、待补信息和未归课题。工作台只新建下面这个文件，不修改 Obsidian 配置或已有文件。'
    }
    return h(
      'div',
      {
        style: {
          borderTop: `1px solid ${COLORS.border}`,
          paddingTop: 8,
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          minWidth: 0,
        },
      },
      h(
        'div',
        { style: SECTION_ROW },
        h('strong', { style: { fontSize: 13 } }, 'Obsidian 原生论文库'),
        h('span', { style: MUTED_SMALL }, '可选 · 模板已在 1.14.4 验证'),
      ),
      h(
        'span',
        { className: 'lib-mono', style: { fontSize: 11, color: COLORS.muted } },
        relativePath,
      ),
      h('span', { style: SMALL_TEXT }, description),
      ui.baseError !== null
        ? h(
            'div',
            { role: 'alert', style: { fontSize: 12, color: COLORS.danger, lineHeight: 1.55 } },
            ui.baseError,
          )
        : null,
      status !== null && status.canInstall
        ? h(
            'div',
            { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
            h(
              'button',
              {
                type: 'button',
                className: 'lib-btn',
                disabled: ui.baseBusy,
                onClick: () => void installVerifiedBase(),
              },
              ui.baseBusy ? '正在安装…' : '安装论文库 Base',
            ),
            h('span', { style: MUTED_SMALL }, '已有同名文件时不会覆盖'),
          )
        : null,
      status === null && ui.baseError !== null && !ui.baseBusy
        ? h(
            'button',
            {
              type: 'button',
              className: 'lib-btn',
              style: { alignSelf: 'flex-start' },
              onClick: () => void refreshBaseAssetStatus(),
            },
            '重新检查',
          )
        : null,
    )
  }

  function renderInfoPopover(): React.ReactNode {
    const result = session.result
    const vault = result?.vault
    const issues = result?.issues ?? []
    const row = (label: string, value: React.ReactNode): React.ReactElement =>
      h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 } },
        h('span', { style: MUTED_SMALL }, label),
        h(
          'span',
          { style: { fontSize: 12, overflowWrap: 'anywhere', wordBreak: 'break-word' } },
          value,
        ),
      )
    return h(
      React.Fragment,
      { key: 'info-layer' },
      h('div', {
        key: 'info-backdrop',
        'aria-hidden': true,
        style: { position: 'fixed', inset: 0, zIndex: 40 },
        onClick: () => updateUi({ infoOpen: false }),
      }),
      h(
        'div',
        {
          key: 'info-panel',
          id: 'lib-vault-info',
          role: 'dialog',
          'aria-label': '论文库信息',
          style: {
            position: 'absolute',
            left: 0,
            top: 'calc(100% + 6px)',
            zIndex: 41,
            width: 'min(440px, calc(100vw - 24px))',
            maxHeight: '70vh',
            overflowY: 'auto',
            background: COLORS.solid,
            border: `1px solid ${COLORS.border}`,
            borderRadius: 10,
            padding: '12px 14px',
            boxShadow: '0 10px 28px rgba(0,0,0,0.18)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            minWidth: 0,
          },
        },
        h(
          'div',
          { style: SECTION_ROW },
          h('strong', { style: { fontSize: 13 } }, '论文库信息'),
          h(
            'button',
            { type: 'button', className: 'lib-btn', onClick: () => updateUi({ infoOpen: false }) },
            '关闭',
          ),
        ),
        row('实际位置', vault?.root ?? '尚未读取论文库'),
        vault === undefined ? null : row('Research 目录', vault.researchRoot),
        row('来源', formatVaultSource(vault?.source)),
        row('最近检查时间', formatCheckedAt(vault?.checkedAt)),
        row(
          '总唯一论文数',
          result === null || result === undefined ? '尚未读取' : `${result.totalAll} 篇`,
        ),
        row('异常数', result === null || result === undefined ? '尚未读取' : `${issues.length} 项`),
        result === null || result === undefined
          ? null
          : issues.length === 0
            ? h('div', { style: SMALL_TEXT }, '未发现异常。')
            : h(
                'ul',
                {
                  style: {
                    margin: 0,
                    padding: 0,
                    listStyle: 'none',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  },
                },
                issues.map((issue, index) =>
                  h(
                    'li',
                    {
                      key: `${issue.code}-${index}`,
                      style: {
                        borderTop: `1px solid ${COLORS.border}`,
                        paddingTop: 6,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 2,
                        minWidth: 0,
                      },
                    },
                    h(
                      'span',
                      {
                        style: {
                          fontSize: 12,
                          color: issue.severity === 'blocking' ? COLORS.danger : COLORS.fg,
                          lineHeight: 1.5,
                          overflowWrap: 'anywhere',
                        },
                      },
                      `${issue.severity === 'blocking' ? '阻断' : '提醒'}：${issue.message}`,
                    ),
                    h(
                      'span',
                      { className: 'lib-mono', style: { color: COLORS.muted } },
                      formatIssueLocation(issue),
                    ),
                  ),
                ),
              ),
        renderBaseAssetSection(),
      ),
    )
  }

  function renderImportPanel(): React.ReactNode {
    const inputRow = (
      label: string,
      id: string,
      value: string,
      placeholder: string,
      onChange: (value: string) => void,
      onSubmit: () => void,
      buttonLabel: string,
    ): React.ReactElement =>
      h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 } },
        h('label', { htmlFor: id, style: { fontSize: 12, fontWeight: 600 } }, label),
        h(
          'div',
          { style: { display: 'flex', gap: 6, minWidth: 0, flexWrap: 'wrap' } },
          h('input', {
            id,
            type: 'text',
            className: 'lib-input',
            value,
            placeholder,
            disabled: ui.importBusy,
            onChange: (event: React.ChangeEvent<HTMLInputElement>) => onChange(event.target.value),
            onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                onSubmit()
              }
            },
            style: { flex: '1 1 180px', minWidth: 0 },
          }),
          h(
            'button',
            { type: 'button', className: 'lib-btn', disabled: ui.importBusy, onClick: onSubmit },
            buttonLabel,
          ),
        ),
      )
    return h(
      React.Fragment,
      { key: 'import-layer' },
      h('div', {
        key: 'import-backdrop',
        'aria-hidden': true,
        style: { position: 'fixed', inset: 0, zIndex: 40 },
        onClick: () => updateUi({ importOpen: false }),
      }),
      h(
        'div',
        {
          key: 'import-panel',
          id: 'lib-import-menu',
          role: 'dialog',
          'aria-label': '导入论文',
          style: {
            position: 'absolute',
            right: 0,
            top: 'calc(100% + 6px)',
            zIndex: 41,
            width: 'min(380px, calc(100vw - 24px))',
            background: COLORS.solid,
            border: `1px solid ${COLORS.border}`,
            borderRadius: 10,
            padding: '12px 14px',
            boxShadow: '0 10px 28px rgba(0,0,0,0.18)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            textAlign: 'left',
          },
        },
        h(
          'div',
          { style: SECTION_ROW },
          h('strong', { style: { fontSize: 13 } }, '导入论文'),
          h(
            'button',
            {
              type: 'button',
              className: 'lib-btn',
              onClick: () => updateUi({ importOpen: false }),
            },
            '关闭',
          ),
        ),
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
          h(
            'button',
            {
              type: 'button',
              className: 'lib-btn lib-btn-primary',
              disabled: ui.importBusy,
              onClick: pickPdfFiles,
            },
            '选择 PDF 文件…',
          ),
          h('span', { style: MUTED_SMALL }, '可多选 PDF；也可以把 PDF 拖到工作区任意位置。'),
        ),
        inputRow(
          '按 PDF 路径导入',
          'lib-import-file-path',
          ui.importFilePath,
          '例如 C:\\Users\\…\\论文.pdf',
          (value) => updateUi({ importFilePath: value, importError: null }),
          submitImportFilePath,
          '按路径导入',
        ),
        inputRow(
          '按文件夹导入',
          'lib-import-folder-path',
          ui.importFolderPath,
          '文件夹路径（导入其中的 PDF）',
          (value) => updateUi({ importFolderPath: value, importError: null }),
          submitImportFolderPath,
          '导入文件夹',
        ),
        h(
          'span',
          { style: MUTED_SMALL },
          '导入只读取你选择的 PDF 或目录；写入目标由工作台服务决定。',
        ),
      ),
    )
  }

  function renderTopbar(): React.ReactElement {
    const result = session.result
    const libraryName = libraryDisplayName(result?.vault.root)
    return h(
      'header',
      {
        key: 'topbar',
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: layout.topbarGap,
          flexWrap: 'wrap',
          minWidth: 0,
          position: 'relative',
        },
      },
      h(
        'div',
        { key: 'info', style: { position: 'relative', minWidth: 0, maxWidth: '100%' } },
        h(
          'button',
          {
            ref: infoButtonRef,
            type: 'button',
            className: 'lib-btn',
            'aria-haspopup': 'dialog',
            'aria-expanded': ui.infoOpen,
            'aria-controls': 'lib-vault-info',
            title: '查看论文库位置、来源、检查时间和异常',
            onClick: toggleInfo,
            style: {
              fontWeight: 600,
              maxWidth: '100%',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            },
          },
          `${libraryName} `,
          h('span', { 'aria-hidden': true, style: { marginLeft: 3, color: COLORS.muted } }, '▾'),
        ),
        ui.infoOpen ? renderInfoPopover() : null,
      ),
      h(
        'form',
        {
          key: 'search',
          role: 'search',
          onSubmit: (event: React.FormEvent<HTMLFormElement>) => {
            event.preventDefault()
            submitSearch()
          },
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            flex: '1 1 230px',
            minWidth: 0,
            maxWidth: layout.wide ? 520 : '100%',
          },
        },
        h('input', {
          ref: searchRef,
          type: 'search',
          className: 'lib-input',
          value: session.query.draftQ,
          placeholder: '搜标题、作者、别名、标签或 DOI（Enter 提交）',
          'aria-label': '搜索论文',
          'aria-controls': 'lib-paper-list',
          onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
            updateSearchDraft(event.target.value),
          onCompositionStart: () => {
            searchComposingRef.current = true
          },
          onCompositionEnd: () => {
            searchComposingRef.current = false
          },
          onKeyDown: handleSearchKeyDown,
          style: { flex: 1, minWidth: 0, padding: '5px 8px' },
        }),
        h('button', { type: 'submit', className: 'lib-btn', title: '提交搜索（Enter）' }, '搜索'),
      ),
      h(
        'button',
        {
          key: 'refresh',
          type: 'button',
          className: 'lib-btn',
          disabled: ui.queryLoading || connection === undefined,
          title: '重新读取当前知识库的磁盘内容',
          onClick: refresh,
        },
        ui.queryLoading && session.result !== null ? '刷新中…' : '刷新',
      ),
      h(
        'div',
        { key: 'import', style: { position: 'relative' } },
        h(
          'button',
          {
            ref: importButtonRef,
            type: 'button',
            className: 'lib-btn lib-btn-primary',
            'aria-haspopup': 'dialog',
            'aria-expanded': ui.importOpen,
            'aria-controls': 'lib-import-menu',
            title: '导入 PDF 文件、文件夹或按路径导入',
            onClick: toggleImportPanel,
          },
          '导入 ',
          h('span', { 'aria-hidden': true, style: { marginLeft: 3 } }, '▾'),
        ),
        ui.importOpen ? renderImportPanel() : null,
      ),
    )
  }

  function renderImportResult(): React.ReactNode {
    const batch = ui.importBatch
    const refreshError = ui.importRefreshError
    if (batch === null && refreshError === null) return null
    const summary = batch === null ? undefined : summarizeImportBatch(batch)
    const failedCount = summary?.counts.failed ?? 0
    return h(
      'div',
      {
        key: 'import-result',
        'data-rd-import-result': '1',
        style: {
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          padding: '8px 10px',
          border: `1px solid ${COLORS.border}`,
          borderRadius: 8,
          background: COLORS.surface,
          fontSize: 12,
          lineHeight: 1.55,
          minWidth: 0,
        },
      },
      h(
        'div',
        {
          style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap', minWidth: 0 },
        },
        h(
          'strong',
          { style: { fontSize: 12, color: COLORS.fg } },
          batch === null ? '论文库刷新' : '导入结果',
        ),
        summary === undefined
          ? null
          : h(
              'span',
              {
                'data-rd-import-summary': '1',
                role: 'status',
                'aria-live': 'polite',
                style: { color: COLORS.fg, overflowWrap: 'anywhere' },
              },
              summary.headline,
            ),
      ),
      summary !== undefined && summary.problems.length > 0
        ? h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 } },
            ...summary.problems.map((problem, index) =>
              h(
                'div',
                {
                  key: `${problem.name}-${index}`,
                  'data-rd-import-problem': problem.state,
                  style: {
                    color: problem.state === 'failed' ? COLORS.danger : COLORS.muted,
                    overflowWrap: 'anywhere',
                  },
                },
                `${problem.state === 'failed' ? '失败' : '未处理'}：${problem.name}：${problem.reason}`,
              ),
            ),
          )
        : null,
      refreshError !== null
        ? h(
            'div',
            {
              'data-rd-import-refresh-error': '1',
              role: 'alert',
              style: { color: COLORS.danger, overflowWrap: 'anywhere' },
            },
            `论文列表刷新失败：${refreshError}`,
          )
        : null,
      failedCount > 0 || refreshError !== null
        ? h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            failedCount > 0
              ? h(
                  'button',
                  {
                    type: 'button',
                    'data-rd-import-retry': '1',
                    className: 'lib-btn lib-btn-primary',
                    disabled: ui.importBusy || ui.queryLoading,
                    onClick: () => void retryFailedImports(),
                  },
                  `仅重试失败项 ${failedCount} 个`,
                )
              : null,
            refreshError !== null
              ? h(
                  'button',
                  {
                    type: 'button',
                    'data-rd-import-refresh': '1',
                    className: failedCount > 0 ? 'lib-btn' : 'lib-btn lib-btn-primary',
                    disabled: ui.importBusy || ui.queryLoading,
                    onClick: () => void retryImportRefresh(),
                  },
                  ui.queryLoading ? '正在刷新…' : '重新刷新',
                )
              : null,
          )
        : null,
    )
  }

  function renderBanners(): React.ReactNode {
    const items: React.ReactNode[] = []
    const progress = props.importProgress
    if (
      (progress !== undefined && progress.length > 0) ||
      ui.importBusy ||
      ui.importNotice !== null
    ) {
      const text =
        progress !== undefined && progress.length > 0
          ? progress
          : ui.importBusy
            ? '正在导入，请稍候…'
            : ui.importNotice
      if (text !== null && text !== undefined && text.length > 0) {
        items.push(
          h(
            'div',
            {
              key: 'import-status',
              role: 'status',
              'aria-live': 'polite',
              style: { fontSize: 12, color: COLORS.accent, lineHeight: 1.5 },
            },
            text,
          ),
        )
      }
    }
    const importResult = renderImportResult()
    if (importResult !== null) items.push(importResult)
    if (ui.importError !== null) {
      items.push(
        h(
          'div',
          {
            key: 'import-error',
            role: 'alert',
            style: {
              display: 'flex',
              gap: 8,
              alignItems: 'flex-start',
              flexWrap: 'wrap',
              fontSize: 12,
              color: COLORS.danger,
              lineHeight: 1.5,
            },
          },
          h(
            'span',
            { style: { minWidth: 0, overflowWrap: 'anywhere' } },
            `导入失败：${ui.importError}`,
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'lib-link',
              onClick: () => updateUi({ importError: null }),
            },
            '关闭提示',
          ),
        ),
      )
    }
    if (ui.queryError !== null && session.result !== null) {
      items.push(
        h(
          'div',
          {
            key: 'query-error',
            role: 'alert',
            style: {
              display: 'flex',
              gap: 8,
              alignItems: 'center',
              flexWrap: 'wrap',
              fontSize: 12,
              color: COLORS.danger,
              lineHeight: 1.5,
            },
          },
          h('span', null, `读取论文库失败：${ui.queryError}（仍显示上次成功读取的内容）`),
          h(
            'button',
            {
              type: 'button',
              className: 'lib-btn lib-btn-danger',
              disabled: ui.queryLoading,
              onClick: () => {
                const target = sessionRef.current
                void loadFirstPage(target)
              },
            },
            '重试',
          ),
        ),
      )
    }
    if (ui.focusNotice !== null) {
      items.push(
        h(
          'div',
          {
            key: 'focus-notice',
            role: 'status',
            style: {
              display: 'flex',
              gap: 8,
              alignItems: 'center',
              flexWrap: 'wrap',
              fontSize: 12,
              color: COLORS.fg,
              background: COLORS.surface,
              borderRadius: 6,
              padding: '4px 8px',
              lineHeight: 1.5,
            },
          },
          h('span', null, ui.focusNotice.message),
          h(
            'button',
            {
              type: 'button',
              className: 'lib-link',
              onClick: () => updateUi({ focusNotice: null }),
            },
            '知道了',
          ),
        ),
      )
    }
    if (ui.notice !== null) {
      const kind = ui.notice.kind
      items.push(
        h(
          'div',
          {
            key: 'notice',
            role: kind === 'error' ? 'alert' : 'status',
            style: {
              display: 'flex',
              gap: 8,
              alignItems: 'center',
              flexWrap: 'wrap',
              fontSize: 12,
              lineHeight: 1.5,
              color:
                kind === 'error'
                  ? COLORS.danger
                  : kind === 'success'
                    ? COLORS.success
                    : COLORS.muted,
              background: COLORS.surface,
              borderRadius: 6,
              padding: '4px 8px',
            },
          },
          h('span', { style: { minWidth: 0, overflowWrap: 'anywhere' } }, ui.notice.text),
          h(
            'button',
            { type: 'button', className: 'lib-link', onClick: () => updateUi({ notice: null }) },
            '关闭',
          ),
        ),
      )
    }
    if (items.length === 0) return null
    return h(
      'div',
      { key: 'banners', style: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 } },
      ...items,
    )
  }

  // --- render: left sidebar -------------------------------------------------
  function renderSidebar(inDrawer: boolean): React.ReactNode {
    const result = session.result
    const query = session.query
    const counts = worklistCounts(result ?? undefined)
    const countText = (value: number): string | undefined =>
      result === null ? undefined : String(value)
    const sectionLabel = (text: string): React.ReactElement =>
      h(
        'div',
        { style: { fontSize: 11, fontWeight: 600, color: COLORS.muted, padding: '0 8px 2px' } },
        text,
      )
    const workItems: Array<{
      key: string
      label: string
      title: string
      count: string | undefined
      active: boolean
      onClick: () => void
    }> = [
      {
        key: 'all',
        label: '全部论文',
        title: '全部论文：只清工作清单的状态与特征筛选，保留搜索、课题和标签',
        count: countText(counts.all),
        active: isWorklistAllActive(query),
        onClick: () => commitQuery(clearWorklistFilters(sessionRef.current.query)),
      },
      {
        key: 'reading',
        label: '在读 · 继续阅读',
        title: '筛选状态为「在读」的论文（可与其他状态多选）',
        count: countText(counts.reading),
        active: query.statuses.includes('在读'),
        onClick: () => commitQuery(toggleStatusFilter(sessionRef.current.query, '在读')),
      },
      {
        key: 'pending',
        label: '待读',
        title: '筛选状态为「待读」的论文',
        count: countText(counts.pending),
        active: query.statuses.includes('待读'),
        onClick: () => commitQuery(toggleStatusFilter(sessionRef.current.query, '待读')),
      },
      {
        key: 'read',
        label: '已读',
        title: '筛选状态为「已读」的论文',
        count: countText(counts.read),
        active: query.statuses.includes('已读'),
        onClick: () => commitQuery(toggleStatusFilter(sessionRef.current.query, '已读')),
      },
      {
        key: 'with-highlights',
        label: '有高亮',
        title: '筛选有高亮内容的论文',
        count: countText(counts.withHighlights),
        active: query.flags.includes('with-highlights'),
        onClick: () => commitQuery(toggleFlagFilter(sessionRef.current.query, 'with-highlights')),
      },
      {
        key: 'with-summary',
        label: '有摘要',
        title: '筛选已有摘要正文的论文',
        count: countText(counts.withSummary),
        active: query.flags.includes('with-summary'),
        onClick: () => commitQuery(toggleFlagFilter(sessionRef.current.query, 'with-summary')),
      },
      {
        key: 'needs-info',
        label: '待补信息',
        title: '筛选作者或年份待补的论文',
        count: countText(counts.needsInfo),
        active: query.flags.includes('needs-info'),
        onClick: () => commitQuery(toggleFlagFilter(sessionRef.current.query, 'needs-info')),
      },
    ]

    const projects = result?.projects ?? []
    const facetTags = result?.facets.tags ?? []
    const extraSelectedTags = query.tags
      .filter((tag) => !facetTags.some((entry) => entry.tag === tag))
      .map((tag) => ({ tag, count: 0 }))
    const allTags = [...facetTags, ...extraSelectedTags]
    const topTags = facetTags.slice(0, TAG_PREVIEW_COUNT)
    const topTagNames = new Set(topTags.map((entry) => entry.tag))
    const selectedExtras = allTags.filter(
      (entry) => query.tags.includes(entry.tag) && !topTagNames.has(entry.tag),
    )
    const visibleTags = ui.tagsExpanded ? allTags : [...topTags, ...selectedExtras]

    return h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12, minWidth: 0 } },
      inDrawer
        ? h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              },
            },
            h('strong', { style: { fontSize: 13 } }, '筛选与工作清单'),
            h(
              'button',
              {
                id: 'lib-drawer-close',
                type: 'button',
                className: 'lib-btn',
                onClick: () => closeDrawer(),
              },
              '关闭',
            ),
          )
        : null,
      h(
        'div',
        {
          role: 'group',
          'aria-label': '工作清单',
          style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 },
        },
        sectionLabel('工作清单'),
        ...workItems.map((item) =>
          h(
            'button',
            {
              key: item.key,
              type: 'button',
              className: 'lib-side-item',
              'aria-pressed': item.active,
              title: item.title,
              onClick: item.onClick,
            },
            h(
              'span',
              {
                style: {
                  minWidth: 0,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                },
              },
              item.label,
            ),
            item.count === undefined
              ? null
              : h(
                  'span',
                  {
                    style: {
                      flexShrink: 0,
                      color: COLORS.muted,
                      fontVariantNumeric: 'tabular-nums',
                      fontWeight: 400,
                    },
                  },
                  item.count,
                ),
          ),
        ),
      ),
      h(
        'div',
        {
          role: 'group',
          'aria-label': '课题',
          style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 },
        },
        sectionLabel('课题'),
        result === null
          ? null
          : projects.length === 0
            ? h(
                'div',
                { style: { ...MUTED_SMALL, padding: '2px 8px', lineHeight: 1.55 } },
                '还没有课题。可在论文详情中新建并关联。',
              )
            : projects.map((project) => {
                const count = projectFacetCount(result.facets, project.key)
                const active = query.projects.includes(project.key)
                return h(
                  'button',
                  {
                    key: project.key,
                    type: 'button',
                    className: 'lib-side-item',
                    'aria-pressed': active,
                    title: `${project.key} · ${count} 篇`,
                    onClick: () =>
                      commitQuery(toggleProjectFilter(sessionRef.current.query, project.key)),
                  },
                  h(
                    'span',
                    {
                      style: {
                        minWidth: 0,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      },
                    },
                    projectLabel(project),
                  ),
                  h(
                    'span',
                    {
                      style: {
                        flexShrink: 0,
                        color: COLORS.muted,
                        fontVariantNumeric: 'tabular-nums',
                        fontWeight: 400,
                      },
                    },
                    String(count),
                  ),
                )
              }),
      ),
      h(
        'div',
        {
          role: 'group',
          'aria-label': '标签',
          style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 },
        },
        sectionLabel('标签'),
        result === null
          ? null
          : allTags.length === 0
            ? h('div', { style: { ...MUTED_SMALL, padding: '2px 8px' } }, '还没有标签。')
            : [
                ...visibleTags.map((entry) => {
                  const active = query.tags.includes(entry.tag)
                  return h(
                    'button',
                    {
                      key: `tag-${entry.tag}`,
                      type: 'button',
                      className: 'lib-side-item',
                      'aria-pressed': active,
                      title: `#${entry.tag} · ${entry.count} 篇`,
                      onClick: () =>
                        commitQuery(toggleTagFilter(sessionRef.current.query, entry.tag)),
                    },
                    h(
                      'span',
                      {
                        style: {
                          minWidth: 0,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        },
                      },
                      `#${entry.tag}`,
                    ),
                    h(
                      'span',
                      {
                        style: {
                          flexShrink: 0,
                          color: COLORS.muted,
                          fontVariantNumeric: 'tabular-nums',
                          fontWeight: 400,
                        },
                      },
                      String(entry.count),
                    ),
                  )
                }),
                allTags.length > TAG_PREVIEW_COUNT
                  ? h(
                      'button',
                      {
                        key: 'tags-toggle',
                        type: 'button',
                        className: 'lib-link',
                        'aria-expanded': ui.tagsExpanded,
                        onClick: () => updateUi({ tagsExpanded: !ui.tagsExpanded }),
                        style: { alignSelf: 'flex-start', margin: '3px 8px 0' },
                      },
                      ui.tagsExpanded ? '收起标签' : `展开全部标签（${allTags.length}）`,
                    )
                  : null,
              ],
      ),
      result !== null && hasActiveCriteria(effectiveQuery(query))
        ? h(
            'button',
            {
              type: 'button',
              className: 'lib-link',
              onClick: () => commitQuery(clearAllCriteria(sessionRef.current.query)),
              style: { alignSelf: 'flex-start', padding: '2px 8px' },
            },
            '清除全部条件',
          )
        : null,
    )
  }

  function renderDrawer(): React.ReactNode {
    return h(
      React.Fragment,
      { key: 'drawer' },
      h('div', {
        key: 'drawer-backdrop',
        'aria-hidden': true,
        onClick: () => closeDrawer(),
        style: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.28)', zIndex: 70 },
      }),
      h(
        'div',
        {
          key: 'drawer-panel',
          id: 'lib-filter-drawer',
          role: 'dialog',
          'aria-label': '筛选与工作清单',
          className: 'lib-scroll',
          style: {
            position: 'fixed',
            top: 0,
            left: 0,
            bottom: 0,
            zIndex: 71,
            width: 'min(300px, 86vw)',
            background: COLORS.solid,
            padding: '12px 10px',
            overflowY: 'auto',
            boxShadow: '0 12px 32px rgba(0,0,0,0.28)',
          },
        },
        renderSidebar(true),
      ),
    )
  }

  function renderFilterChips(): React.ReactNode {
    const query = session.query
    const result = session.result
    const chips: React.ReactNode[] = []
    const chip = (key: string, label: string, onRemove: () => void): React.ReactElement =>
      h(
        'button',
        {
          key,
          type: 'button',
          className: 'lib-chip',
          'aria-label': `移除筛选：${label}`,
          title: '点击移除该条件',
          onClick: onRemove,
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            maxWidth: '100%',
            padding: '2px 9px',
            fontSize: 12,
          },
        },
        h('span', { style: { minWidth: 0, overflowWrap: 'anywhere' } }, label),
        h('span', { 'aria-hidden': true, style: { opacity: 0.75 } }, '×'),
      )
    const q = query.q.trim()
    if (q.length > 0)
      chips.push(
        chip('q', `搜索：${q}`, () => commitQuery(commitSearch(sessionRef.current.query, ''))),
      )
    for (const status of query.statuses) {
      chips.push(
        chip(`status-${status}`, status, () =>
          commitQuery(toggleStatusFilter(sessionRef.current.query, status)),
        ),
      )
    }
    for (const flag of query.flags) {
      chips.push(
        chip(`flag-${flag}`, FLAG_LABELS[flag], () =>
          commitQuery(toggleFlagFilter(sessionRef.current.query, flag)),
        ),
      )
    }
    for (const key of query.projects) {
      const project = result?.projects.find((entry) => entry.key === key)
      chips.push(
        chip(`project-${key}`, `课题：${project === undefined ? key : projectLabel(project)}`, () =>
          commitQuery(toggleProjectFilter(sessionRef.current.query, key)),
        ),
      )
    }
    for (const tag of query.tags) {
      chips.push(
        chip(`tag-${tag}`, `#${tag}`, () =>
          commitQuery(toggleTagFilter(sessionRef.current.query, tag)),
        ),
      )
    }
    if (chips.length === 0) return null
    return h(
      'div',
      {
        style: { display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', minWidth: 0 },
        'aria-label': '已选筛选条件',
        role: 'group',
      },
      ...chips,
      h(
        'button',
        {
          type: 'button',
          className: 'lib-link',
          onClick: () => commitQuery(clearAllCriteria(sessionRef.current.query)),
        },
        '清除条件',
      ),
    )
  }

  function renderListHeader(listState: ListViewState): React.ReactElement {
    const target = session
    const result = target.result
    const query = target.query
    return h(
      'div',
      {
        key: 'list-header',
        style: { display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 },
      },
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', minWidth: 0 } },
        !layout.wide
          ? h(
              'button',
              {
                ref: filterButtonRef,
                type: 'button',
                className: 'lib-btn',
                'aria-haspopup': 'dialog',
                'aria-expanded': ui.drawerOpen,
                'aria-controls': 'lib-filter-drawer',
                onClick: toggleDrawer,
                title: '打开工作清单、课题与标签筛选',
              },
              `筛选${hasActiveCriteria(effectiveQuery(query)) ? `（${[query.statuses.length, query.flags.length, query.tags.length, query.projects.length, query.q.trim().length > 0 ? 1 : 0].reduce((a, b) => a + b, 0)}）` : ''}`,
            )
          : null,
        h('h2', { style: { margin: 0, fontSize: 14, lineHeight: 1.4 } }, '论文'),
        h(
          'span',
          {
            role: 'status',
            'aria-live': 'polite',
            style: { fontSize: 12, color: COLORS.muted, lineHeight: 1.5 },
          },
          result === null
            ? listState === 'no-connection'
              ? '尚未连接服务'
              : listState === 'error'
                ? '读取失败'
                : '正在读取…'
            : formatMatchCount(result.totalMatched),
        ),
        h('span', { style: { flex: '1 1 auto' } }),
        h(
          'label',
          {
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              fontSize: 12,
              color: COLORS.muted,
            },
          },
          '排序',
          h(
            'select',
            {
              className: 'lib-input',
              'aria-label': '排序方式',
              value: query.sort,
              disabled: connection === undefined,
              onChange: (event: React.ChangeEvent<HTMLSelectElement>) => {
                const current = sessionRef.current.query
                const next = setLibrarySort(
                  current,
                  event.target.value as LibraryQueryState['sort'],
                )
                if (next !== current) commitQuery(next)
              },
              style: { padding: '3px 6px' },
            },
            ...SORT_OPTIONS.map((option) =>
              h('option', { key: option.value, value: option.value }, option.label),
            ),
          ),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'lib-btn',
            'aria-label': `切换排序方向（当前${ORDER_LABELS[query.order]}）`,
            title: '切换升序 / 降序（会重置到第一页）',
            disabled: connection === undefined,
            onClick: () => commitQuery(toggleLibraryOrder(sessionRef.current.query)),
          },
          query.order === 'desc' ? '降序 ↓' : '升序 ↑',
        ),
      ),
      renderFilterChips(),
    )
  }

  function renderRows(
    items: readonly WorkspacePaper[],
    orderedIds: readonly string[],
  ): React.ReactNode {
    void orderedIds
    return h(
      'div',
      { style: { minWidth: 0 } },
      ...items.map((paper) => {
        const selection = session.selection
        const selected = selection.selectedIds.includes(paper.id)
        const focused = selection.focusedId === paper.id
        const progress = formatReadingProgress(paper.lastPage, paper.pageCount)
        const metaParts = [
          formatFirstAuthor(paper.authors),
          formatYear(paper.year),
          ...(progress === undefined ? [] : [progress]),
          ...rowIndicators(paper),
        ]
        const meta = metaParts.join(' · ')
        return h(
          'div',
          {
            key: paper.id,
            style: { position: 'relative', minWidth: 0 },
            onContextMenu: (event: React.MouseEvent) => openRowMenuFromContext(paper.id, event),
          },
          h(
            'button',
            {
              id: rowDomId(paper.id),
              type: 'button',
              role: 'option',
              className: 'lib-row',
              'aria-selected': selected,
              'aria-controls': 'lib-detail-pane',
              'data-focused': focused ? 'true' : 'false',
              title: '单击预览，双击或按 Enter 继续阅读',
              onClick: (event: React.MouseEvent<HTMLButtonElement>) =>
                handleRowClick(paper.id, event),
              onDoubleClick: () => propsRef.current.onOpen(paper.id),
              onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) =>
                handleRowKeyDown(paper.id, event),
            },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'flex-start', gap: 8, minWidth: 0 } },
              h(
                'span',
                {
                  title: paper.title,
                  style: {
                    flex: '1 1 auto',
                    minWidth: 0,
                    fontWeight: focused ? 600 : 500,
                    fontSize: 13,
                    lineHeight: 1.4,
                    display: '-webkit-box',
                    WebkitLineClamp: 2,
                    WebkitBoxOrient: 'vertical',
                    overflow: 'hidden',
                    overflowWrap: 'anywhere',
                    wordBreak: 'break-word',
                  },
                },
                paper.title,
              ),
              h(
                'span',
                {
                  style: {
                    flexShrink: 0,
                    borderRadius: 999,
                    padding: '1px 7px',
                    fontSize: 11,
                    fontWeight: 600,
                    lineHeight: 1.5,
                    whiteSpace: 'nowrap',
                    ...statusBadgeStyle(paper.status),
                  },
                },
                paper.status,
              ),
            ),
            h(
              'div',
              {
                title: meta,
                style: {
                  marginTop: 3,
                  fontSize: 12,
                  color: COLORS.muted,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  minWidth: 0,
                },
              },
              meta,
            ),
          ),
          h(
            'button',
            {
              id: `lib-more-${paper.id}`,
              type: 'button',
              className: 'lib-btn',
              'aria-haspopup': 'menu',
              'aria-expanded': ui.rowMenu?.paperId === paper.id,
              'aria-controls': ui.rowMenu?.paperId === paper.id ? 'lib-row-menu' : undefined,
              'aria-label': `更多操作：${paper.title}`,
              title: '更多操作',
              onClick: (event: React.MouseEvent<HTMLButtonElement>) =>
                openRowMenuFromButton(paper.id, event),
              style: {
                position: 'absolute',
                right: 6,
                top: 8,
                padding: '0 5px',
                minWidth: 24,
                height: 24,
                lineHeight: '20px',
                color: COLORS.muted,
                borderColor: 'transparent',
              },
            },
            '⋯',
          ),
        )
      }),
    )
  }

  function renderBatchReport(): React.ReactElement | null {
    const report = ui.batchReport
    if (report === null) return null
    return h(
      'div',
      {
        role: 'status',
        'aria-live': 'polite',
        style: {
          border: `1px solid ${COLORS.border}`,
          borderRadius: 8,
          padding: '8px 10px',
          fontSize: 12,
          background: COLORS.surface,
          minWidth: 0,
        },
      },
      h(
        'div',
        {
          style: {
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
            marginBottom: 6,
          },
        },
        h('strong', null, '批量操作结果'),
        h(
          'button',
          { type: 'button', className: 'lib-link', onClick: () => updateUi({ batchReport: null }) },
          '关闭结果',
        ),
      ),
      h(
        'ul',
        {
          style: {
            margin: 0,
            padding: 0,
            listStyle: 'none',
            display: 'flex',
            flexDirection: 'column',
            gap: 3,
          },
        },
        ...report.map((item) =>
          h(
            'li',
            {
              key: item.id,
              style: { display: 'flex', gap: 6, alignItems: 'flex-start', minWidth: 0 },
            },
            h(
              'span',
              {
                style: {
                  flexShrink: 0,
                  fontWeight: 600,
                  color:
                    item.outcome === 'failed'
                      ? COLORS.danger
                      : item.outcome === 'conflict'
                        ? COLORS.accent
                        : item.outcome === 'unchanged' || item.outcome === 'skipped'
                          ? COLORS.muted
                          : COLORS.success,
                },
              },
              item.outcome === 'saved'
                ? '成功'
                : item.outcome === 'unchanged'
                  ? '未改动'
                  : item.outcome === 'conflict'
                    ? '冲突'
                    : item.outcome === 'skipped'
                      ? '跳过'
                      : '失败',
            ),
            h(
              'span',
              { style: { minWidth: 0, overflowWrap: 'anywhere', lineHeight: 1.55 } },
              `${item.title}：${item.message}`,
            ),
          ),
        ),
      ),
    )
  }

  function renderBatchPanel(showBack: boolean): React.ReactElement {
    const selectedIds = session.selection.selectedIds
    const selectedRows = describeSelectedPapers(
      session.selection,
      session.items,
      d02State(session).selectionLabels,
    )
    const projectOptions = session.result?.projects ?? []
    const effectiveProjectKey = projectOptions.some((project) => project.key === ui.batchProjectKey)
      ? ui.batchProjectKey
      : (projectOptions[0]?.key ?? '')
    return h(
      'section',
      {
        'aria-label': '批量操作',
        style: {
          border: `1px solid ${COLORS.border}`,
          borderRadius: 10,
          padding: 12,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          minWidth: 0,
          maxWidth: '100%',
          background: showBack ? 'transparent' : COLORS.surface,
        },
      },
      showBack && layout.narrow
        ? h(
            'button',
            {
              type: 'button',
              className: 'lib-btn',
              onClick: () => updateUi({ narrowDetailOpen: false }),
              style: { alignSelf: 'flex-start' },
            },
            '← 返回列表',
          )
        : null,
      h(
        'div',
        {
          style: {
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
          },
        },
        h('strong', { style: { fontSize: 14 } }, `已选 ${selectedIds.length} 篇`),
        h(
          'button',
          { type: 'button', className: 'lib-btn', disabled: ui.batchBusy, onClick: clearSelection },
          '取消选择',
        ),
      ),
      h(
        'details',
        {
          'data-rd-batch-selection': '1',
          style: { fontSize: 12, color: COLORS.muted },
        },
        h(
          'summary',
          { style: { cursor: 'pointer', width: 'fit-content' } },
          `查看所选 ${selectedRows.length} 篇（含未加载页）`,
        ),
        h(
          'ul',
          {
            style: {
              margin: '6px 0 0',
              paddingLeft: 18,
              display: 'flex',
              flexDirection: 'column',
              gap: 3,
              overflowWrap: 'anywhere',
            },
          },
          ...selectedRows.map((row) =>
            h(
              'li',
              { key: row.id, 'data-rd-batch-item': row.id },
              h('span', null, row.title),
              row.loaded ? null : h('span', { style: { color: COLORS.muted } }, '（尚未加载）'),
              h('span', { style: { color: COLORS.muted, fontSize: 11 } }, `  ${row.id}`),
            ),
          ),
        ),
      ),
      h(
        'div',
        { style: { fontSize: 12, color: COLORS.muted, lineHeight: 1.6 } },
        '对每篇论文单独提交增量修改，并逐项报告结果；不会改动其他笔记。',
      ),
      h(
        'div',
        {
          role: 'group',
          'aria-label': '追加课题',
          style: { display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 },
        },
        h(
          'label',
          { htmlFor: 'lib-batch-project', style: { fontSize: 12, fontWeight: 600 } },
          '追加课题',
        ),
        projectOptions.length === 0
          ? h('div', { style: SMALL_TEXT }, '还没有课题。请先在单篇论文详情中新建课题。')
          : h(
              'div',
              {
                style: {
                  display: 'flex',
                  gap: 6,
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  minWidth: 0,
                },
              },
              h(
                'select',
                {
                  id: 'lib-batch-project',
                  className: 'lib-input',
                  'aria-label': '要追加的课题',
                  value: effectiveProjectKey,
                  disabled: ui.batchBusy,
                  onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
                    updateUi({ batchProjectKey: event.target.value, batchError: null }),
                  style: { flex: '1 1 150px', minWidth: 0, maxWidth: '100%' },
                },
                ...projectOptions.map((project) =>
                  h('option', { key: project.key, value: project.key }, projectLabel(project)),
                ),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'lib-btn',
                  disabled: ui.batchBusy || effectiveProjectKey.length === 0,
                  onClick: () =>
                    void runBatch({ kind: 'add-project', project: effectiveProjectKey }),
                },
                '追加到所选',
              ),
            ),
      ),
      h(
        'div',
        {
          role: 'group',
          'aria-label': '追加标签',
          style: { display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 },
        },
        h(
          'label',
          { htmlFor: 'lib-batch-tag', style: { fontSize: 12, fontWeight: 600 } },
          '追加标签',
        ),
        h(
          'div',
          {
            style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', minWidth: 0 },
          },
          h('input', {
            id: 'lib-batch-tag',
            type: 'text',
            className: 'lib-input',
            value: ui.batchTag,
            placeholder: '输入标签，如 机器人智能体',
            disabled: ui.batchBusy,
            onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
              updateUi({ batchTag: event.target.value, batchError: null }),
            onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                void runBatch({ kind: 'add-tag', tag: uiRef.current.batchTag })
              }
            },
            style: { flex: '1 1 150px', minWidth: 0 },
          }),
          h(
            'button',
            {
              type: 'button',
              className: 'lib-btn',
              disabled: ui.batchBusy || normalizeTag(ui.batchTag).length === 0,
              onClick: () =>
                void runBatch({ kind: 'add-tag', tag: normalizeTag(uiRef.current.batchTag) }),
            },
            '追加标签到所选',
          ),
        ),
      ),
      h(
        'div',
        {
          role: 'group',
          'aria-label': '标读',
          style: { display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 },
        },
        h('span', { style: { fontSize: 12, fontWeight: 600 } }, '标读'),
        h(
          'button',
          {
            type: 'button',
            className: 'lib-btn',
            disabled: ui.batchBusy,
            onClick: () => void runBatch({ kind: 'mark-read' }),
            style: { alignSelf: 'flex-start' },
          },
          '将所选全部标为已读',
        ),
      ),
      ui.batchBusy
        ? h('div', { role: 'status', style: SMALL_TEXT }, '正在逐篇提交，请稍候…')
        : null,
      ui.batchError !== null
        ? h('div', { role: 'alert', style: { fontSize: 12, color: COLORS.danger } }, ui.batchError)
        : null,
      renderBatchReport(),
    )
  }

  function renderListEmpty(state: ListViewState): React.ReactNode {
    const box = (
      copy: { title: string; hint: string },
      actions?: React.ReactNode,
    ): React.ReactElement =>
      h(
        'div',
        {
          style: {
            padding: layout.compact ? '22px 12px' : '28px 18px',
            textAlign: 'center',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            alignItems: 'center',
            minWidth: 0,
          },
        },
        h('strong', { style: { fontSize: 14, color: COLORS.fg } }, copy.title),
        copy.hint.length > 0
          ? h(
              'div',
              {
                style: {
                  fontSize: 12,
                  color: COLORS.muted,
                  lineHeight: 1.55,
                  maxWidth: 420,
                  overflowWrap: 'anywhere',
                },
              },
              copy.hint,
            )
          : null,
        actions === undefined
          ? null
          : h(
              'div',
              {
                style: {
                  display: 'flex',
                  gap: 8,
                  flexWrap: 'wrap',
                  justifyContent: 'center',
                  marginTop: 2,
                },
              },
              actions,
            ),
      )
    const retry = (text = '重试'): React.ReactElement =>
      h(
        'button',
        {
          type: 'button',
          className: 'lib-btn',
          disabled: ui.queryLoading || connection === undefined,
          onClick: () => void loadFirstPage(sessionRef.current),
        },
        text,
      )
    switch (state) {
      case 'no-connection':
        return box(libraryListEmptyCopy('no-connection'))
      case 'loading': {
        const copy = libraryListEmptyCopy('loading')
        return h(
          'div',
          {
            role: 'status',
            'aria-live': 'polite',
            style: {
              padding: layout.compact ? '22px 12px' : '28px 18px',
              textAlign: 'center',
              fontSize: 12,
              color: COLORS.muted,
            },
          },
          copy.title,
        )
      }
      case 'error':
        return box(libraryListEmptyCopy('error', ui.queryError), retry())
      case 'empty-library':
        return box(
          libraryListEmptyCopy('empty-library'),
          h(
            React.Fragment,
            null,
            h(
              'button',
              {
                type: 'button',
                className: 'lib-btn lib-btn-primary',
                disabled: ui.importBusy,
                onClick: () =>
                  updateUi({ importOpen: true, infoOpen: false, rowMenu: null, importError: null }),
              },
              '导入论文',
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'lib-btn',
                disabled: ui.importBusy,
                onClick: pickPdfFiles,
              },
              '选择 PDF 文件…',
            ),
          ),
        )
      case 'filter-empty':
        return box(
          libraryListEmptyCopy('filter-empty'),
          h(
            'button',
            {
              type: 'button',
              className: 'lib-btn lib-btn-primary',
              onClick: () => commitQuery(clearAllCriteria(sessionRef.current.query)),
            },
            '清除条件',
          ),
        )
      case 'no-results':
        return box(libraryListEmptyCopy('no-results'), retry('重试'))
      case 'ready':
        return null
    }
  }

  function renderFooter(): React.ReactNode {
    const result = session.result
    if (result === null) return null
    const loaded = session.items.length
    const footer = planLibraryFooter(
      loaded,
      result.totalMatched,
      session.query.cursor !== undefined,
    )
    if (!footer.show) return null
    return h(
      'div',
      {
        style: {
          padding: '6px 10px',
          borderTop: `1px solid ${COLORS.border}`,
          display: 'flex',
          gap: 10,
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          fontSize: 12,
          color: COLORS.muted,
          minWidth: 0,
        },
      },
      h(
        'button',
        {
          type: 'button',
          className: 'lib-btn',
          disabled: ui.loadingMore || ui.queryLoading,
          onClick: () => void loadMore(),
        },
        ui.loadingMore ? '正在加载更多…' : '加载更多',
      ),
      h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, footer.text),
    )
  }

  function renderListPane(): React.ReactElement {
    const result = session.result
    const items = session.items
    const query = session.query
    const filtersActive = hasActiveCriteria(effectiveQuery(query))
    const listState = classifyListView({
      hasConnection: props.connection !== undefined,
      result,
      loading: ui.queryLoading,
      error: ui.queryError,
      hasFilters: filtersActive,
    })
    const multi = isMultiSelected(session.selection)
    const showInlineBatch = layout.narrow && !ui.narrowDetailOpen && multi
    return h(
      'div',
      {
        key: 'list-pane',
        style: {
          display: 'flex',
          flexDirection: 'column',
          gap: layout.compact ? 6 : 8,
          minWidth: 0,
          maxWidth: '100%',
        },
      },
      renderListHeader(listState),
      showInlineBatch ? renderBatchPanel(false) : null,
      ui.batchReport !== null && !multi ? renderBatchReport() : null,
      h(
        'div',
        {
          style: {
            border: `1px solid ${COLORS.border}`,
            borderRadius: 10,
            overflow: 'hidden',
            minWidth: 0,
            display: 'flex',
            flexDirection: 'column',
            background: 'transparent',
          },
        },
        h(
          'div',
          {
            ref: scrollRef,
            id: 'lib-paper-list',
            className: 'lib-scroll',
            role: 'listbox',
            'aria-label': '论文列表',
            'aria-multiselectable': true,
            onScroll: handleListScroll,
            style: {
              overflowY: 'auto',
              maxHeight: 'calc(100vh - 220px)',
              minHeight: 200,
              position: 'relative',
              minWidth: 0,
            },
          },
          listState === 'ready'
            ? renderRows(
                items,
                items.map((paper) => paper.id),
              )
            : renderListEmpty(listState),
        ),
        renderFooter(),
      ),
    )
  }

  function renderRowMenu(): React.ReactNode {
    const menu = ui.rowMenu
    if (menu === null) return null
    const paper =
      session.items.find((item) => item.id === menu.paperId) ??
      (session.detail?.id === menu.paperId ? session.detail : undefined)
    if (paper === undefined) return null
    const closeThen = (action: () => void): void => {
      closeRowMenu(false)
      action()
    }
    return h(
      React.Fragment,
      { key: 'row-menu-layer' },
      h('div', {
        key: 'row-menu-backdrop',
        'aria-hidden': true,
        style: { position: 'fixed', inset: 0, zIndex: 55, background: 'transparent' },
        onMouseDown: (event: React.MouseEvent) => {
          event.preventDefault()
          closeRowMenu(false)
        },
      }),
      h(
        'div',
        {
          key: 'row-menu',
          ref: rowMenuRef,
          id: 'lib-row-menu',
          role: 'menu',
          'aria-label': `更多操作：${paper.title}`,
          onKeyDown: handleRowMenuKeyDown,
          style: {
            position: 'fixed',
            left: menu.x,
            top: menu.y,
            zIndex: 56,
            width: 210,
            maxWidth: 'calc(100vw - 16px)',
            background: COLORS.solid,
            border: `1px solid ${COLORS.border}`,
            borderRadius: 8,
            boxShadow: '0 10px 28px rgba(0,0,0,0.2)',
            padding: 4,
            display: 'flex',
            flexDirection: 'column',
            gap: 1,
          },
        },
        h(
          'button',
          {
            type: 'button',
            role: 'menuitem',
            tabIndex: -1,
            className: 'lib-menu-item',
            disabled: paper.status === '已读' || ui.mutationBusy,
            onClick: () => closeThen(() => void quickStatusForPaper(paper, '已读')),
          },
          paper.status === '已读' ? '已是已读' : '标为已读',
        ),
        h(
          'button',
          {
            type: 'button',
            role: 'menuitem',
            tabIndex: -1,
            className: 'lib-menu-item',
            disabled: paper.status === '在读' || ui.mutationBusy,
            onClick: () => closeThen(() => void quickStatusForPaper(paper, '在读')),
          },
          paper.status === '在读' ? '已是在读' : '标为在读',
        ),
        h('div', {
          role: 'separator',
          style: { height: 1, background: COLORS.border, margin: '3px 0' },
        }),
        h(
          'button',
          {
            type: 'button',
            role: 'menuitem',
            tabIndex: -1,
            className: 'lib-menu-item',
            onClick: () => closeThen(() => void copyPaperLink(paper)),
          },
          '复制论文双链',
        ),
      ),
    )
  }

  function renderResetDialog(): React.ReactNode {
    const pending = ui.pendingReset
    if (pending === null) return null
    const detail = session.detail?.id === pending.paperId ? session.detail : undefined
    const paper = detail ?? session.items.find((item) => item.id === pending.paperId)
    const lastPage =
      detail?.lastPage ??
      (paper !== undefined && 'lastPage' in paper ? paper.lastPage : undefined) ??
      0
    const title = paper?.title ?? pending.paperId
    const isForm = pending.mode === 'form'
    const busy = isForm ? ui.formBusy : ui.mutationBusy
    return h(
      React.Fragment,
      { key: 'reset-layer' },
      h('div', {
        key: 'reset-backdrop',
        'aria-hidden': true,
        style: { position: 'fixed', inset: 0, zIndex: 80, background: 'rgba(0,0,0,0.32)' },
        onClick: cancelReset,
      }),
      h(
        'div',
        {
          key: 'reset-dialog',
          role: 'alertdialog',
          'aria-modal': true,
          'aria-labelledby': 'lib-reset-title',
          'aria-describedby': 'lib-reset-desc',
          style: {
            position: 'fixed',
            zIndex: 81,
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            width: 'min(420px, calc(100vw - 32px))',
            background: COLORS.solid,
            border: `1px solid ${COLORS.border}`,
            borderRadius: 12,
            padding: 16,
            boxShadow: '0 16px 44px rgba(0,0,0,0.3)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          },
        },
        h(
          'h3',
          { id: 'lib-reset-title', style: { margin: 0, fontSize: 15 } },
          '退回待读，并重置上次页码？',
        ),
        h(
          'p',
          {
            id: 'lib-reset-desc',
            style: { margin: 0, fontSize: 13, lineHeight: 1.65, overflowWrap: 'anywhere' },
          },
          `《${title}》上次读到第 ${lastPage} 页。退回「待读」时需要同时重置上次页码，否则下次刷新仍会按阅读页码显示为「在读」。`,
        ),
        h(
          'p',
          { style: { margin: 0, fontSize: 12, lineHeight: 1.6, color: COLORS.muted } },
          isForm
            ? '选择「重置页码并保存」会先写入状态和页码，再保存表单中的其他改动；选择「取消」不会写入任何修改，草稿会保留。'
            : '选择「重置页码并标为待读」会同时清空上次页码；选择「取消」不会写入任何修改。',
        ),
        h(
          'div',
          {
            style: {
              display: 'flex',
              gap: 8,
              justifyContent: 'flex-end',
              flexWrap: 'wrap',
              marginTop: 2,
            },
          },
          h(
            'button',
            {
              ref: cancelResetRef,
              type: 'button',
              className: 'lib-btn',
              disabled: busy,
              onClick: cancelReset,
            },
            '取消，不写入',
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'lib-btn lib-btn-primary',
              disabled: busy,
              onClick: confirmReset,
            },
            isForm ? '重置页码并保存' : '重置页码并标为待读',
          ),
        ),
      ),
    )
  }

  // --- render: right detail pane -------------------------------------------
  function renderProjectPanel(
    detail: WorkspaceDetail,
    incompatibleProjects: boolean,
  ): React.ReactNode {
    if (!ui.projectPanelOpen || incompatibleProjects) return null
    const candidates = (session.result?.projects ?? []).filter(
      (project) => !detail.projects.some((existing) => existing.key === project.key),
    )
    return h(
      'div',
      {
        id: 'lib-project-panel',
        style: {
          border: `1px solid ${COLORS.border}`,
          borderRadius: 8,
          padding: '8px 10px',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          background: COLORS.surface,
          minWidth: 0,
        },
      },
      candidates.length === 0
        ? h(
            'div',
            { style: MUTED_SMALL },
            session.result === null ? '正在读取课题列表…' : '没有其他可关联的已有课题。',
          )
        : h(
            'div',
            { style: { display: 'flex', gap: 6, flexWrap: 'wrap', minWidth: 0 } },
            ...candidates.map((project) =>
              h(
                'button',
                {
                  key: project.key,
                  type: 'button',
                  className: 'lib-btn',
                  disabled: ui.projectBusy,
                  title: project.key,
                  onClick: () => void addExistingProject(project.key),
                  style: { whiteSpace: 'normal', textAlign: 'left' },
                },
                `+ ${projectLabel(project)}`,
              ),
            ),
          ),
      h(
        'div',
        { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', minWidth: 0 } },
        h('input', {
          id: 'lib-new-project-input',
          type: 'text',
          className: 'lib-input',
          value: ui.projectNewName,
          placeholder: '新建课题名称',
          'aria-label': '新建课题名称',
          disabled: ui.projectBusy,
          onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
            updateUi({ projectNewName: event.target.value, projectPanelError: null }),
          onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault()
              void createAndLinkProject()
            }
          },
          style: { flex: '1 1 150px', minWidth: 0 },
        }),
        h(
          'button',
          {
            type: 'button',
            className: 'lib-btn',
            disabled: ui.projectBusy || ui.projectNewName.trim().length === 0,
            onClick: () => void createAndLinkProject(),
          },
          ui.projectBusy ? '正在创建…' : '新建并关联',
        ),
      ),
      h(
        'label',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 12,
            color: COLORS.fg,
            lineHeight: 1.5,
            cursor: ui.projectBusy ? 'default' : 'pointer',
            minWidth: 0,
          },
        },
        h('input', {
          type: 'checkbox',
          checked: ui.projectUsePapersTemplate,
          disabled: ui.projectBusy,
          onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
            updateUi({ projectUsePapersTemplate: event.target.checked }),
        }),
        h(
          'span',
          { style: { minWidth: 0, overflowWrap: 'anywhere' } },
          '附上「本课题论文」动态清单（Bases）',
        ),
      ),
      h(
        'div',
        { style: MUTED_SMALL },
        '新建会在当前库的 Research/Projects 中创建课题笔记，并自动关联到这篇论文。勾选后模板会自带只读的关联论文表；课题正文仍由你在 Obsidian 中维护。',
      ),
      ui.projectPanelError !== null
        ? h(
            'div',
            {
              role: 'alert',
              style: {
                fontSize: 12,
                color: COLORS.danger,
                lineHeight: 1.55,
                overflowWrap: 'anywhere',
              },
            },
            ui.projectPanelError,
          )
        : null,
    )
  }

  function renderDetailHeader(detail: WorkspaceDetail): React.ReactNode {
    const incompatibleProjects = detail.incompatibleFields.includes('projects')
    return h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 } },
      h(
        'h3',
        {
          style: {
            margin: 0,
            fontSize: 16,
            lineHeight: 1.45,
            overflowWrap: 'anywhere',
            wordBreak: 'break-word',
          },
        },
        detail.title,
      ),
      h(
        'div',
        { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', minWidth: 0 } },
        h(
          'button',
          {
            type: 'button',
            className: 'lib-btn lib-btn-primary',
            disabled: !detail.pdfAvailable,
            'aria-describedby': !detail.pdfAvailable ? 'lib-pdf-unavailable' : undefined,
            title: detail.pdfAvailable
              ? '打开阅读器继续阅读'
              : 'PDF 不可用：请先重新关联 PDF，或仅查看笔记',
            onClick: () => {
              if (detail.pdfAvailable) propsRef.current.onOpen(detail.id)
            },
          },
          detail.lastPage !== undefined && detail.lastPage > 1
            ? `继续阅读 · 第 ${detail.lastPage} 页`
            : '继续阅读',
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'lib-btn',
            title: '在 Obsidian 中打开这篇论文的笔记文件',
            onClick: () => propsRef.current.onOpenObsidian(detail.notePath),
          },
          '在 Obsidian 打开',
        ),
        ui.mutationBusy ? h('span', { role: 'status', style: MUTED_SMALL }, '正在保存…') : null,
        ui.detailLoading
          ? h('span', { role: 'status', style: MUTED_SMALL }, '正在刷新详情…')
          : null,
      ),
      !detail.pdfAvailable
        ? h(
            'div',
            {
              id: 'lib-pdf-unavailable',
              style: { fontSize: 12, color: COLORS.muted, lineHeight: 1.55 },
            },
            '没有可用的 PDF：请先重新关联 PDF，或仅查看笔记。',
          )
        : null,
      h(
        'div',
        {
          role: 'group',
          'aria-label': '关联课题',
          style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', minWidth: 0 },
        },
        h('span', { style: { fontSize: 12, color: COLORS.muted } }, '课题'),
        detail.projects.length === 0
          ? h('span', { style: { fontSize: 12, color: COLORS.muted } }, '未关联')
          : detail.projects.map((project) =>
              h(
                'span',
                {
                  key: project.key,
                  className: 'lib-chip',
                  style: {
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 3,
                    maxWidth: '100%',
                    borderRadius: 999,
                    padding: '2px 4px 2px 9px',
                  },
                },
                h(
                  'span',
                  { style: { minWidth: 0, overflowWrap: 'anywhere' } },
                  projectLabel(project),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    'aria-label': `移除关联课题：${projectLabel(project)}`,
                    title: incompatibleProjects
                      ? '现有类型不兼容，在 Obsidian 修复'
                      : '移出课题（只移除链接，不删除课题笔记）',
                    disabled: incompatibleProjects || ui.projectBusy || ui.mutationBusy,
                    onClick: () => void removeProjectFromDetail(project.key, projectLabel(project)),
                    style: {
                      border: 0,
                      background: 'transparent',
                      padding: '0 3px',
                      color: 'inherit',
                      lineHeight: 1,
                      fontSize: 13,
                      flexShrink: 0,
                    },
                  },
                  '×',
                ),
              ),
            ),
        h(
          'button',
          {
            ref: projectButtonRef,
            type: 'button',
            className: 'lib-btn',
            'aria-expanded': ui.projectPanelOpen,
            'aria-controls': 'lib-project-panel',
            disabled: incompatibleProjects || ui.projectBusy,
            title: incompatibleProjects
              ? '现有类型不兼容，在 Obsidian 修复'
              : '关联已有课题或新建课题',
            onClick: toggleProjectPanel,
            style: { padding: '2px 8px' },
          },
          ui.projectPanelOpen ? '收起课题面板' : '+ 关联课题',
        ),
      ),
      incompatibleProjects
        ? h(
            'div',
            { style: { fontSize: 12, color: COLORS.danger, lineHeight: 1.55 } },
            '课题字段现有类型不兼容，在 Obsidian 修复后才能增删关联。',
          )
        : null,
      renderProjectPanel(detail, incompatibleProjects),
      h(
        'div',
        {
          role: 'group',
          'aria-label': '阅读状态',
          style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', minWidth: 0 },
        },
        h('span', { style: { fontSize: 12, color: COLORS.muted } }, '状态'),
        ...STATUS_VALUES.map((status) =>
          h(
            'button',
            {
              key: status,
              type: 'button',
              className: 'lib-chip',
              'aria-pressed': detail.status === status,
              disabled: ui.mutationBusy,
              title:
                status === '待读' && needsResetPagePrompt('待读', detail.lastPage)
                  ? '退回待读会先询问是否同时重置上次页码'
                  : `改为「${status}」`,
              onClick: () => handleQuickStatus(status),
              style: { padding: '2px 10px', fontSize: 12 },
            },
            status,
          ),
        ),
      ),
    )
  }

  function renderTabs(): React.ReactElement {
    return h(
      'div',
      {
        role: 'tablist',
        'aria-label': '论文详情内容',
        style: { display: 'flex', gap: 2, borderBottom: `1px solid ${COLORS.border}`, minWidth: 0 },
      },
      ...DETAIL_TABS.map((tab) =>
        h(
          'button',
          {
            key: tab,
            id: `lib-tab-${tab}`,
            type: 'button',
            role: 'tab',
            className: 'lib-tab',
            'aria-selected': session.tab === tab,
            'aria-controls': 'lib-detail-tabpanel',
            tabIndex: session.tab === tab ? 0 : -1,
            onClick: () => setTab(tab),
            onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) =>
              handleTabKeyDown(event, tab),
          },
          TAB_LABELS[tab],
        ),
      ),
    )
  }

  function renderNotesTab(detail: WorkspaceDetail): React.ReactNode {
    const mine = detail.note.mine?.trim()
    const hasMine = mine !== undefined && mine.length > 0
    const latest = latestHighlight(detail.highlights)
    return h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 } },
      h(
        'section',
        { 'aria-label': '我的笔记', style: NOTE_SECTION },
        h(
          'div',
          { style: SECTION_ROW },
          h('h4', { style: SECTION_TITLE }, '我的笔记'),
          h('span', { style: MUTED_SMALL }, '只读'),
        ),
        hasMine
          ? h(
              'div',
              {
                style: {
                  whiteSpace: 'pre-wrap',
                  overflowWrap: 'anywhere',
                  lineHeight: 1.7,
                  fontSize: 13,
                  background: COLORS.surface,
                  borderRadius: 8,
                  padding: '8px 10px',
                },
              },
              mine,
            )
          : h(
              'div',
              { style: { fontSize: 12, color: COLORS.muted, lineHeight: 1.65 } },
              detail.note.hasMyNotesSection
                ? '还没有写下笔记。在 Obsidian 里补充「我的笔记」，回到工作台就能看到。'
                : '这篇笔记沿用旧模板，还没有「我的笔记」小节。在 Obsidian 中添加「## 我的笔记」后，写下的内容会显示在这里。',
            ),
        h(
          'div',
          null,
          h(
            'button',
            {
              type: 'button',
              className: hasMine ? 'lib-btn' : 'lib-btn lib-btn-primary',
              onClick: () => propsRef.current.onOpenObsidian(detail.notePath),
            },
            hasMine ? '在 Obsidian 中编辑笔记' : '在 Obsidian 写笔记',
          ),
        ),
      ),
      h(
        'section',
        { 'aria-label': '摘要', style: NOTE_SECTION },
        h(
          'div',
          { style: SECTION_ROW },
          h('h4', { style: SECTION_TITLE }, '摘要'),
          h(
            'span',
            { style: MUTED_SMALL },
            formatSummaryProvenance(detail.summary.state, detail.summary.hasContent),
          ),
        ),
        detail.summary.hasContent
          ? h(
              'div',
              {
                style: {
                  whiteSpace: 'pre-wrap',
                  overflowWrap: 'anywhere',
                  lineHeight: 1.7,
                  fontSize: 13,
                },
              },
              detail.summary.markdown,
            )
          : h(
              'div',
              { style: { fontSize: 12, color: COLORS.muted, lineHeight: 1.65 } },
              '还没有摘要正文。工作台不会自动生成或补写摘要。',
            ),
      ),
      h(
        'section',
        { 'aria-label': '最近一条高亮', style: NOTE_SECTION },
        h('div', { style: SECTION_ROW }, h('h4', { style: SECTION_TITLE }, '最近一条高亮')),
        latest === undefined
          ? h(
              'div',
              { style: { fontSize: 12, color: COLORS.muted, lineHeight: 1.65 } },
              '还没有高亮。阅读时保存的高亮会集中显示在这里。',
            )
          : h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 } },
              h('div', { style: MUTED_SMALL }, `第 ${latest.page} 页`),
              h(
                'blockquote',
                {
                  style: {
                    margin: 0,
                    padding: '2px 0 2px 10px',
                    borderLeft: `3px solid ${COLORS.border}`,
                    whiteSpace: 'pre-wrap',
                    overflowWrap: 'anywhere',
                    fontSize: 13,
                    lineHeight: 1.65,
                  },
                },
                latest.quote,
              ),
              latest.note !== undefined && latest.note.trim().length > 0
                ? h(
                    'div',
                    {
                      style: {
                        fontSize: 12,
                        color: COLORS.muted,
                        lineHeight: 1.6,
                        whiteSpace: 'pre-wrap',
                        overflowWrap: 'anywhere',
                      },
                    },
                    `我的想法：${latest.note}`,
                  )
                : null,
              h(
                'div',
                { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                h(
                  'button',
                  { type: 'button', className: 'lib-btn', onClick: () => setTab('highlights') },
                  `查看全部高亮（${detail.highlights.length}）`,
                ),
                detail.pdfAvailable && normalizePageNumber(latest.page) !== undefined
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'lib-btn',
                        onClick: () =>
                          propsRef.current.onOpen(detail.id, {
                            page: latest.page,
                            ...(latest.id.length > 0 ? { highlightId: latest.id } : {}),
                          }),
                      },
                      '回原文',
                    )
                  : null,
              ),
            ),
      ),
      h(
        'section',
        {
          'aria-label': '同课题论文',
          style: { ...NOTE_SECTION, borderBottom: 'none', paddingBottom: 0 },
        },
        h('div', { style: SECTION_ROW }, h('h4', { style: SECTION_TITLE }, '同课题论文')),
        detail.related.length === 0
          ? h(
              'div',
              { style: { fontSize: 12, color: COLORS.muted, lineHeight: 1.65 } },
              detail.projects.length === 0
                ? '关联课题后，这里会显示同课题的其他论文。'
                : '这个课题下暂时没有其他论文。',
            )
          : h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 } },
              ...detail.related.map((paper) =>
                h(
                  'button',
                  {
                    key: paper.id,
                    type: 'button',
                    className: 'lib-btn',
                    title: paper.title,
                    onClick: () => selectPaperFromDetail(paper.id),
                    style: {
                      textAlign: 'left',
                      whiteSpace: 'normal',
                      overflowWrap: 'anywhere',
                      padding: '4px 8px',
                      background: 'transparent',
                      lineHeight: 1.5,
                    },
                  },
                  paper.title,
                ),
              ),
            ),
      ),
    )
  }

  function renderHighlightsTab(detail: WorkspaceDetail): React.ReactNode {
    const sorted = sortHighlightsByPage(detail.highlights)
    if (sorted.length === 0) {
      return h(
        'div',
        { style: { fontSize: 12, color: COLORS.muted, lineHeight: 1.7, padding: '6px 0' } },
        '还没有高亮。阅读时选中原文并保存的高亮，会按页码显示在这里。',
      )
    }
    return h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 } },
      sorted.some((highlight) => highlight.storage !== 'reference')
        ? h(
            'div',
            { style: MUTED_SMALL },
            '旧版「## 高亮」条目仍可按页预览并回原文；本版新保存的高亮写入独立的「## 高亮引用」区块，可复制块引用。',
          )
        : null,
      ...sorted.map((highlight, index) => {
        const pageNumber = normalizePageNumber(highlight.page)
        const canBack = detail.pdfAvailable && pageNumber !== undefined
        const pdfLink = formatPdfPageLink(detail.pdfRelativePath, highlight.page, detail.title)
        return h(
          'article',
          {
            key: highlight.id.length > 0 ? highlight.id : `hl-${index}`,
            'aria-label': `第 ${highlight.page} 页高亮`,
            style: {
              border: `1px solid ${COLORS.border}`,
              borderRadius: 8,
              padding: '8px 10px',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              minWidth: 0,
            },
          },
          h(
            'div',
            {
              style: {
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap',
              },
            },
            h(
              'span',
              { style: { fontSize: 11, fontWeight: 600, color: COLORS.accent } },
              `第 ${highlight.page} 页`,
            ),
            h('span', { style: MUTED_SMALL }, highlight.id),
          ),
          h(
            'blockquote',
            {
              style: {
                margin: 0,
                whiteSpace: 'pre-wrap',
                overflowWrap: 'anywhere',
                lineHeight: 1.7,
                fontSize: 13,
              },
            },
            highlight.quote,
          ),
          highlight.zhQuote !== undefined && highlight.zhQuote.trim().length > 0
            ? h(
                'div',
                { style: { minWidth: 0 } },
                h('div', { style: { ...MUTED_SMALL, marginBottom: 2 } }, '中文摘录'),
                h(
                  'div',
                  {
                    style: {
                      whiteSpace: 'pre-wrap',
                      overflowWrap: 'anywhere',
                      lineHeight: 1.7,
                      fontSize: 13,
                    },
                  },
                  highlight.zhQuote,
                ),
              )
            : null,
          highlight.note !== undefined && highlight.note.trim().length > 0
            ? h(
                'div',
                {
                  style: {
                    background: COLORS.surface,
                    borderRadius: 6,
                    padding: '6px 8px',
                    minWidth: 0,
                  },
                },
                h('div', { style: { ...MUTED_SMALL, marginBottom: 2 } }, '我的想法'),
                h(
                  'div',
                  {
                    style: {
                      whiteSpace: 'pre-wrap',
                      overflowWrap: 'anywhere',
                      lineHeight: 1.65,
                      fontSize: 12,
                    },
                  },
                  highlight.note,
                ),
              )
            : null,
          h(
            'div',
            {
              style: {
                display: 'flex',
                gap: 6,
                flexWrap: 'wrap',
                alignItems: 'center',
                minWidth: 0,
              },
            },
            h(
              'button',
              {
                type: 'button',
                className: 'lib-btn',
                disabled: !canBack,
                title: canBack
                  ? '在阅读器中打开这一页并尝试定位到高亮'
                  : !detail.pdfAvailable
                    ? 'PDF 不可用：请先重新关联 PDF；现在只能查看笔记。'
                    : '页码不可用，无法回到原文。',
                onClick: () => {
                  if (canBack && pageNumber !== undefined)
                    propsRef.current.onOpen(detail.id, {
                      page: pageNumber,
                      highlightId: highlight.id,
                    })
                },
              },
              '回原文',
            ),
            !canBack
              ? h(
                  'span',
                  { style: MUTED_SMALL },
                  detail.pdfAvailable
                    ? '页码不可用，暂不能回到原文'
                    : 'PDF 不可用：仅可查看笔记，请先重新关联 PDF',
                )
              : null,
            pdfLink !== undefined
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'lib-btn',
                    title: pdfLink,
                    onClick: () => void copyPdfPageLink(detail, highlight),
                  },
                  '复制 PDF 页链接',
                )
              : null,
            highlight.storage === 'reference'
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'lib-btn',
                    title: '复制指向独立高亮区块的可嵌入块引用',
                    onClick: () => void copyHighlightBlockRef(detail, highlight),
                  },
                  '复制块引用',
                )
              : null,
          ),
        )
      }),
    )
  }

  function renderPropertiesTab(detail: WorkspaceDetail): React.ReactNode {
    const formReady =
      ui.formId === detail.id && ui.form !== null && ui.formBase !== null && ui.formInitial !== null
    const form = formReady ? (ui.form as PropertyFormValues) : propertyFormFromDetail(detail)
    const initial = formReady ? (ui.formInitial as PropertyFormValues) : form
    const dirty = formReady && !sameFormValues(form, initial)
    const incompatible = new Set<string>(detail.incompatibleFields)
    const managedProjects = session.result?.projects ?? []
    const managedKeys = new Set(managedProjects.map((project) => project.key))
    const hasUnmanaged = detail.projects.some((project) => !managedKeys.has(project.key))
    const projectsDisabled = incompatible.has('projects') || hasUnmanaged
    const fieldId = (field: string): string => `lib-prop-${field}`
    const projectChoices: Array<{ key: string; title: string; managed: boolean }> = [
      ...managedProjects.map((project) => ({
        key: project.key,
        title: projectLabel(project),
        managed: true,
      })),
      ...detail.projects
        .filter((project) => !managedKeys.has(project.key))
        .map((project) => ({ key: project.key, title: projectLabel(project), managed: false })),
    ]
    const describedBy = (field: EditableProperty, extraHint?: string): string | undefined => {
      const ids: string[] = []
      if (incompatible.has(field) || extraHint !== undefined) ids.push(`${fieldId(field)}-hint`)
      if (ui.formErrors[field] !== undefined) ids.push(`${fieldId(field)}-error`)
      return ids.length > 0 ? ids.join(' ') : undefined
    }
    const fieldShell = (
      field: EditableProperty,
      control: React.ReactNode,
      hint?: string,
    ): React.ReactElement => {
      const bad = incompatible.has(field)
      const error = ui.formErrors[field]
      return h(
        'div',
        { key: field, style: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 } },
        h(
          'label',
          { htmlFor: fieldId(field), style: { fontSize: 12, fontWeight: 600, color: COLORS.fg } },
          PROPERTY_LABELS[field],
        ),
        control,
        bad
          ? h(
              'div',
              {
                id: `${fieldId(field)}-hint`,
                style: { fontSize: 12, color: COLORS.danger, lineHeight: 1.5 },
              },
              '现有类型不兼容，在 Obsidian 修复',
            )
          : hint !== undefined
            ? h('div', { id: `${fieldId(field)}-hint`, style: MUTED_SMALL }, hint)
            : null,
        error !== undefined
          ? h(
              'div',
              {
                id: `${fieldId(field)}-error`,
                role: 'alert',
                style: { fontSize: 12, color: COLORS.danger, lineHeight: 1.5 },
              },
              error,
            )
          : null,
      )
    }
    const textField = (
      field: 'title' | 'aliases' | 'authors' | 'year' | 'venue' | 'doi' | 'tags',
      options: {
        multiline?: boolean
        rows?: number
        placeholder?: string
        inputMode?: 'numeric' | 'text'
        hint?: string
      },
    ): React.ReactElement => {
      const shared = {
        id: fieldId(field),
        className: options.multiline === true ? 'lib-input lib-textarea' : 'lib-input',
        value: form[field],
        placeholder: options.placeholder,
        disabled: incompatible.has(field) || ui.formBusy || !formReady,
        'aria-invalid': ui.formErrors[field] !== undefined ? true : undefined,
        'aria-describedby': describedBy(field, options.hint),
        style: { width: '100%', minWidth: 0 },
      }
      const control =
        options.multiline === true
          ? h('textarea', {
              ...shared,
              rows: options.rows ?? 3,
              onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) =>
                updateFormField(field, event.target.value),
            })
          : h('input', {
              ...shared,
              type: 'text',
              inputMode: options.inputMode === 'numeric' ? 'numeric' : undefined,
              onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
                updateFormField(field, event.target.value),
            })
      return fieldShell(field, control, options.hint)
    }

    const conflictPanel =
      ui.conflicts !== null && ui.conflicts.length > 0
        ? h(
            'div',
            {
              role: 'alert',
              'aria-label': '保存冲突',
              style: {
                border: `1px solid ${COLORS.danger}`,
                background: 'rgba(207,34,46,0.06)',
                borderRadius: 8,
                padding: '8px 10px',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                minWidth: 0,
              },
            },
            h(
              'strong',
              { style: { fontSize: 13, color: COLORS.danger } },
              '保存时发现内容已被修改，未写入你的草稿',
            ),
            h(
              'div',
              { style: { fontSize: 12, color: COLORS.muted, lineHeight: 1.6 } },
              '以下字段的当前值与你的草稿不同。草稿已保留，不会自动覆盖；请复制你的值，或重新载入丢弃草稿。',
            ),
            ...ui.conflicts.map((conflict) =>
              h(
                'div',
                {
                  key: conflict.field,
                  style: {
                    borderTop: `1px solid ${COLORS.border}`,
                    paddingTop: 6,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 3,
                    minWidth: 0,
                  },
                },
                h(
                  'div',
                  { style: { fontWeight: 600, fontSize: 12 } },
                  PROPERTY_LABELS[conflict.field] ?? conflict.field,
                ),
                h(
                  'div',
                  {
                    style: {
                      fontSize: 12,
                      overflowWrap: 'anywhere',
                      whiteSpace: 'pre-wrap',
                      lineHeight: 1.55,
                    },
                  },
                  `当前值：${formatConflictValue(conflict.field, conflict.current)}`,
                ),
                h(
                  'div',
                  {
                    style: {
                      fontSize: 12,
                      overflowWrap: 'anywhere',
                      whiteSpace: 'pre-wrap',
                      lineHeight: 1.55,
                    },
                  },
                  `你的值：${formatConflictValue(conflict.field, conflict.draft)}`,
                ),
                h(
                  'div',
                  null,
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'lib-btn',
                      disabled: ui.formBusy,
                      onClick: () => void copyDraftValue(conflict.field, conflict.draft),
                    },
                    `复制我的值（${PROPERTY_LABELS[conflict.field] ?? conflict.field}）`,
                  ),
                ),
              ),
            ),
            h(
              'div',
              { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
              h(
                'button',
                {
                  type: 'button',
                  className: 'lib-btn',
                  disabled: ui.formBusy,
                  onClick: () => updateUi({ conflicts: null }),
                },
                '先保留草稿继续编辑',
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'lib-btn lib-btn-danger',
                  disabled: ui.formBusy,
                  onClick: () => void reloadFormFromServer(),
                },
                '重新载入（丢弃草稿）',
              ),
            ),
          )
        : null

    const projectsBlock = h(
      'div',
      { key: 'projects', style: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 } },
      h(
        'div',
        {
          id: `${fieldId('projects')}-label`,
          style: { fontSize: 12, fontWeight: 600, color: COLORS.fg },
        },
        PROPERTY_LABELS.projects,
      ),
      h(
        'div',
        {
          id: fieldId('projects'),
          role: 'group',
          'aria-labelledby': `${fieldId('projects')}-label`,
          'aria-describedby': describedBy('projects'),
          style: { display: 'flex', gap: 6, flexWrap: 'wrap', minWidth: 0 },
        },
        projectChoices.length === 0
          ? h(
              'span',
              { style: MUTED_SMALL },
              '还没有可选的课题。可在右栏上方通过「关联课题」新建课题。',
            )
          : projectChoices.map((project) => {
              const on = form.projects.includes(project.key)
              return h(
                'button',
                {
                  key: project.key,
                  type: 'button',
                  className: 'lib-chip',
                  'aria-pressed': on,
                  disabled: projectsDisabled || ui.formBusy || !formReady,
                  title: project.key,
                  onClick: () => toggleFormProject(project.key),
                  style: { padding: '2px 9px', fontSize: 12, opacity: project.managed ? 1 : 0.7 },
                },
                `${on ? '✓' : '+'} ${project.title}`,
              )
            }),
      ),
      incompatible.has('projects')
        ? h(
            'div',
            {
              id: `${fieldId('projects')}-hint`,
              style: { fontSize: 12, color: COLORS.danger, lineHeight: 1.5 },
            },
            '现有类型不兼容，在 Obsidian 修复',
          )
        : hasUnmanaged
          ? h(
              'div',
              { style: { ...MUTED_SMALL, lineHeight: 1.55 } },
              '存在未解析的外部课题链接，暂不能在表单中编辑课题；请先用右栏上方的课题控件移除，或在 Obsidian 中修复。',
            )
          : h('div', { style: MUTED_SMALL }, '点选或取消课题；也可用右栏上方控件增删。'),
      ui.formErrors.projects !== undefined
        ? h(
            'div',
            {
              id: `${fieldId('projects')}-error`,
              role: 'alert',
              style: { fontSize: 12, color: COLORS.danger },
            },
            ui.formErrors.projects,
          )
        : null,
    )

    return h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 } },
      h(
        'form',
        {
          noValidate: true,
          onSubmit: (event: React.FormEvent<HTMLFormElement>) => {
            event.preventDefault()
            void saveProperties()
          },
          style: { display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 },
        },
        conflictPanel,
        ui.formError !== null
          ? h(
              'div',
              {
                role: 'alert',
                style: {
                  border: `1px solid ${COLORS.danger}`,
                  borderRadius: 6,
                  padding: '6px 8px',
                  fontSize: 12,
                  color: COLORS.danger,
                  lineHeight: 1.55,
                  overflowWrap: 'anywhere',
                },
              },
              ui.formError,
            )
          : null,
        textField('title', { placeholder: '论文题名' }),
        textField('aliases', {
          multiline: true,
          rows: 2,
          placeholder: '一行一个别名',
          hint: '一行一个；会用于搜索。',
        }),
        textField('authors', {
          multiline: true,
          rows: 3,
          placeholder: '一行一位作者',
          hint: '一行一位作者；留空表示作者待补。',
        }),
        textField('year', {
          placeholder: '四位整数，留空表示未知',
          inputMode: 'numeric',
          hint: '留空表示年份未知（保存为 null）。',
        }),
        textField('venue', { placeholder: '期刊或会议名称，留空表示未知' }),
        textField('doi', { placeholder: '例如 10.xxxx/xxxxx，留空表示未知' }),
        textField('tags', {
          multiline: true,
          rows: 3,
          placeholder: '一行一个标签，可省略 #',
          hint: '一行一个标签，保存时会去掉开头的 #。',
        }),
        projectsBlock,
        fieldShell(
          'status',
          h(
            'select',
            {
              id: fieldId('status'),
              className: 'lib-input',
              value: form.status,
              disabled: incompatible.has('status') || ui.formBusy || !formReady,
              'aria-invalid': ui.formErrors.status !== undefined ? true : undefined,
              'aria-describedby': describedBy(
                'status',
                '退回待读时，如果上次读到第 2 页及以后，会先询问是否同时重置上次页码。',
              ),
              onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
                updateFormStatus(event.target.value as ReadingStatus),
              style: { width: '100%', maxWidth: 200 },
            },
            ...STATUS_VALUES.map((status) => h('option', { key: status, value: status }, status)),
          ),
          '退回待读时，如果上次读到第 2 页及以后，会先询问是否同时重置上次页码。',
        ),
        h(
          'div',
          {
            style: {
              display: 'flex',
              gap: 8,
              alignItems: 'center',
              flexWrap: 'wrap',
              paddingTop: 2,
            },
          },
          h(
            'button',
            {
              type: 'submit',
              className: 'lib-btn lib-btn-primary',
              disabled: !dirty || ui.formBusy || !formReady,
            },
            ui.formBusy ? '正在保存…' : '保存属性',
          ),
          dirty
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'lib-btn',
                  disabled: ui.formBusy,
                  onClick: resetFormToDetail,
                },
                '放弃修改',
              )
            : null,
          !dirty && formReady ? h('span', { style: MUTED_SMALL }, '没有未保存的更改') : null,
        ),
        h(
          'div',
          { style: MUTED_SMALL },
          '只提交有改动的字段，每个字段附带本次读取时的 base。修改题名只改 frontmatter 的 title，不会改动笔记 ID、文件路径或手写一级标题。',
        ),
      ),
      h(
        'section',
        {
          'aria-label': '文件与诊断',
          style: {
            marginTop: 2,
            paddingTop: 10,
            borderTop: `1px solid ${COLORS.border}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            minWidth: 0,
          },
        },
        h(
          'h4',
          { style: { margin: 0, fontSize: 12, fontWeight: 600, color: COLORS.muted } },
          '文件与诊断',
        ),
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 } },
          h('span', { style: MUTED_SMALL }, '笔记相对路径'),
          h('span', { className: 'lib-mono' }, detail.noteRelativePath),
        ),
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 } },
          h('span', { style: MUTED_SMALL }, '笔记实际路径'),
          h('span', { className: 'lib-mono' }, detail.notePath),
        ),
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 } },
          h('span', { style: MUTED_SMALL }, 'PDF 相对路径'),
          h('span', { className: 'lib-mono' }, detail.pdfRelativePath ?? '未找到可用 PDF'),
        ),
        detail.pdfPath !== undefined
          ? h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 } },
              h('span', { style: MUTED_SMALL }, 'PDF 实际路径'),
              h('span', { className: 'lib-mono' }, detail.pdfPath),
            )
          : null,
        h(
          'div',
          { style: MUTED_SMALL },
          `PDF 状态：${detail.pdfAvailable ? '可用' : '不可用（仍可查看笔记）'}`,
        ),
        detail.issues.length === 0
          ? h('div', { style: MUTED_SMALL }, '未发现这篇笔记的诊断问题。')
          : h(
              'ul',
              {
                style: {
                  margin: 0,
                  paddingLeft: 16,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                },
              },
              ...detail.issues.map((issue, index) =>
                h(
                  'li',
                  {
                    key: `${issue.code}-${index}`,
                    style: {
                      fontSize: 12,
                      color: issue.severity === 'blocking' ? COLORS.danger : COLORS.muted,
                      overflowWrap: 'anywhere',
                      lineHeight: 1.55,
                    },
                  },
                  `${issue.severity === 'blocking' ? '阻断' : '提醒'}：${issue.message}${issue.noteRelativePath !== undefined ? `（${issue.noteRelativePath}）` : ''}`,
                ),
              ),
            ),
      ),
    )
  }

  function renderDetailBody(detail: WorkspaceDetail): React.ReactNode {
    return session.tab === 'notes'
      ? renderNotesTab(detail)
      : session.tab === 'highlights'
        ? renderHighlightsTab(detail)
        : renderPropertiesTab(detail)
  }

  function renderDetailPane(): React.ReactElement {
    const focusedId = session.selection.focusedId
    const detail = session.detail
    if (focusedId === undefined) {
      return h(
        'div',
        {
          'data-rd-detail-empty': '1',
          style: {
            padding: layout.compact ? '10px 4px' : '12px 4px',
            fontSize: 12,
            color: COLORS.muted,
            lineHeight: 1.55,
            overflowWrap: 'anywhere',
          },
        },
        formatDetailEmptyHint(session.result !== null && session.result.totalAll > 0),
      )
    }
    if (detail === null || detail.id !== focusedId) {
      if (ui.detailError !== null && !ui.detailLoading) {
        return h(
          'div',
          {
            role: 'alert',
            style: {
              border: `1px solid ${COLORS.border}`,
              borderRadius: 10,
              padding: '18px 14px',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              minWidth: 0,
            },
          },
          h('strong', { style: { fontSize: 14 } }, '读取论文详情失败'),
          h(
            'div',
            { style: { ...SMALL_TEXT, color: COLORS.danger, overflowWrap: 'anywhere' } },
            ui.detailError,
          ),
          h(
            'div',
            null,
            h(
              'button',
              {
                type: 'button',
                className: 'lib-btn',
                onClick: () => {
                  const target = sessionRef.current
                  if (focusedId !== undefined) void loadDetail(target, focusedId)
                },
              },
              '重试',
            ),
          ),
        )
      }
      return h(
        'div',
        {
          role: 'status',
          'aria-live': 'polite',
          'aria-busy': 'true',
          style: {
            border: `1px solid ${COLORS.border}`,
            borderRadius: 10,
            padding: '22px 16px',
            fontSize: 12,
            color: COLORS.muted,
          },
        },
        '正在读取论文笔记…',
      )
    }
    return h(
      'div',
      {
        style: {
          display: 'flex',
          flexDirection: 'column',
          gap: layout.compact ? 8 : 10,
          minWidth: 0,
        },
      },
      layout.narrow
        ? h(
            'button',
            {
              type: 'button',
              className: 'lib-btn',
              onClick: () => updateUi({ narrowDetailOpen: false }),
              style: { alignSelf: 'flex-start' },
            },
            '← 返回列表',
          )
        : null,
      ui.detailError !== null
        ? h(
            'div',
            {
              role: 'alert',
              style: {
                display: 'flex',
                gap: 8,
                alignItems: 'center',
                flexWrap: 'wrap',
                fontSize: 12,
                color: COLORS.danger,
                lineHeight: 1.5,
              },
            },
            h(
              'span',
              { style: { minWidth: 0, overflowWrap: 'anywhere' } },
              `刷新详情失败：${ui.detailError}（仍显示上次成功读取的内容）`,
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'lib-btn lib-btn-danger',
                onClick: () => {
                  const target = sessionRef.current
                  if (target.selection.focusedId !== undefined)
                    void loadDetail(target, target.selection.focusedId)
                },
              },
              '重试',
            ),
          )
        : null,
      renderDetailHeader(detail),
      renderTabs(),
      h(
        'div',
        {
          id: 'lib-detail-tabpanel',
          role: 'tabpanel',
          'aria-labelledby': `lib-tab-${session.tab}`,
          tabIndex: 0,
          style: { minWidth: 0, outlineOffset: 2 },
        },
        renderDetailBody(detail),
      ),
    )
  }

  // --- render: root --------------------------------------------------------
  const focusedId = session.selection.focusedId
  const multiSelected = isMultiSelected(session.selection)
  const narrowShowingDetail = layout.narrow && ui.narrowDetailOpen && focusedId !== undefined
  const showListPane = !layout.narrow || !narrowShowingDetail
  const showDetailPane = !layout.narrow || narrowShowingDetail
  const dropOverlay = draggingFiles
    ? h(
        'div',
        {
          key: 'drop-overlay',
          'aria-hidden': true,
          style: {
            position: 'absolute',
            inset: 0,
            zIndex: 90,
            pointerEvents: 'none',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: 12,
            border: `2px dashed ${COLORS.accent}`,
            background: 'rgba(31,111,235,0.08)',
          },
        },
        h(
          'div',
          {
            style: {
              background: COLORS.solid,
              padding: '10px 18px',
              borderRadius: 8,
              fontSize: 14,
              fontWeight: 600,
              boxShadow: '0 8px 24px rgba(0,0,0,0.15)',
            },
          },
          '松开以导入 PDF',
        ),
      )
    : null

  return h(
    'section',
    {
      ref: rootRef,
      className: 'lib-root',
      'aria-label': '论文库工作台',
      'data-layout-mode': layout.mode,
      'data-layout-compact': layout.compact ? 'true' : 'false',
      style: {
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        gap: layout.compact ? 6 : 8,
        minWidth: 0,
        maxWidth: '100%',
        padding: layout.compact ? '0 0 8px' : '2px 0 12px',
      },
      onDragEnter: handleDragEnter,
      onDragOver: handleDragOver,
      onDragLeave: handleDragLeave,
      onDrop: handleDrop,
    },
    h('style', { key: 'lib-styles' }, CSS),
    h('input', {
      key: 'lib-file-input',
      ref: fileInputRef,
      type: 'file',
      accept: 'application/pdf,.pdf',
      multiple: true,
      tabIndex: -1,
      'aria-hidden': 'true',
      style: { display: 'none' },
      onChange: handleFileInputChange,
    }),
    renderTopbar(),
    renderBanners(),
    h(
      'div',
      {
        key: 'lib-layout',
        style: {
          display: 'grid',
          gridTemplateColumns: layout.gridTemplateColumns,
          gap: layout.gap,
          alignItems: 'start',
          minWidth: 0,
          maxWidth: '100%',
        },
      },
      layout.wide
        ? h(
            'aside',
            {
              key: 'lib-sidebar',
              className: 'lib-scroll',
              'aria-label': '筛选与工作清单',
              style: {
                border: `1px solid ${COLORS.border}`,
                borderRadius: 10,
                padding: '10px 8px',
                minWidth: 0,
                maxHeight: 'calc(100vh - 190px)',
                overflowY: 'auto',
              },
            },
            renderSidebar(false),
          )
        : null,
      showListPane ? renderListPane() : null,
      showDetailPane
        ? h(
            'aside',
            {
              key: 'lib-detail',
              id: 'lib-detail-pane',
              className: 'lib-scroll',
              'aria-label': multiSelected ? '批量操作' : '论文详情',
              style: {
                border: `1px solid ${COLORS.border}`,
                borderRadius: 10,
                padding: layout.panePadding,
                minWidth: 0,
                maxWidth: '100%',
                maxHeight: 'calc(100vh - 190px)',
                overflowY: 'auto',
                background: 'transparent',
              },
            },
            multiSelected ? renderBatchPanel(true) : renderDetailPane(),
          )
        : null,
      !layout.wide && ui.drawerOpen ? renderDrawer() : null,
    ),
    renderRowMenu(),
    renderResetDialog(),
    dropOverlay,
  )
}

export * from './library/detail.js'
export * from './library/format.js'
export * from './library/properties.js'
export * from './library/query.js'
export * from './library/rpc.js'
export * from './library/selection.js'
export * from './library/store.js'
