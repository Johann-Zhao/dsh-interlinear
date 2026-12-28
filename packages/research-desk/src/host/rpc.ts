import {
  isDiagnosticRequestId,
  MAX_CLIENT_DIAGNOSTIC_BATCH,
  sanitizeClientDiagnosticEvent,
} from '../shared/diagnostics.js'
import { appError, toFailure } from '../shared/errors.js'
import type { PaperRecord, PaperSummary } from '../shared/library.js'
import {
  type HostRpcResult,
  type LibraryImportResult,
  type ModelSetupStatus,
  type PingResult,
  RPC_METHODS,
  type RpcMethod,
  type SettingsSnapshot,
  type UploadAbortResult,
} from '../shared/rpc.js'
import type {
  InlineTranslationAttemptResult,
  InlineTranslationRepairRequest,
  InlineTranslationRepairResult,
  InlineTranslationRequest,
  InlineTranslationResult,
} from '../shared/translate.js'
import type {
  ChatAnswer,
  ChatJob,
  ChatJobStatus,
  ChatQuestion,
  ChatRequestMode,
  ContextSummary,
  HighlightEntry,
  NoteMeta,
  SearchHit,
  StoredSummary,
  SummaryDraft,
  SummaryWriteIntent,
  SummaryWriteResult,
  VaultInfo,
  VaultPaperSummary,
} from '../shared/vault.js'
import type {
  LastPageUpdateResult,
  PropertyDelta,
  PropertyPatch,
  PropertyUpdateRequest,
  WorkspaceBatchUpdateRequest,
  WorkspaceQuery,
} from '../shared/workspace.js'
import { diag, diagnosticsEnabled } from './diagnostics.js'
import type { ModelCredentialManager } from './model-credentials.js'
import type { PreferencesGateway } from './preferences.js'
import type { RuntimeConfigGateway } from './runtime-config.js'
import type { WorkspaceService } from './vault/workspace.js'

/** Paper operations the RPC layer needs; implemented in host/index.ts. */
export interface LibraryGateway {
  list(): Promise<PaperSummary[]>
  get(id: string): Promise<PaperRecord | undefined>
  importFile(pdfPath: string): Promise<LibraryImportResult>
  importFolder(
    dir: string,
  ): Promise<Array<{ file: string; status: string; id?: string; title?: string; error?: string }>>
  uploadStart(name: string, size: number): Promise<{ uploadId: string; chunkSize: number }>
  uploadChunk(
    uploadId: string,
    offset: number,
    base64: string,
  ): Promise<{ received: number; size: number }>
  uploadFinish(uploadId: string): Promise<LibraryImportResult>
  uploadAbort(uploadId: string): Promise<UploadAbortResult>
  updateMeta(id: string, patch: Record<string, unknown>): Promise<PaperRecord>
  open(id: string): Promise<unknown>
  openPage(id: string, page: number, expectedDocumentKey?: string): Promise<unknown>
  pdfChunk(
    id: string,
    offset: number,
    length: number,
    expectedDocumentKey?: string,
  ): Promise<unknown>
  translate(
    input: {
      text: string
      context?: string
      paperId?: string
      requestId?: string
    },
    options?: { signal?: AbortSignal },
  ): Promise<unknown>
  translateInline(
    id: string,
    request: InlineTranslationRequest,
    options?: { signal?: AbortSignal },
  ): Promise<InlineTranslationResult>
  translateInlineAttempt?(
    id: string,
    request: InlineTranslationRequest,
    options?: { signal?: AbortSignal },
  ): Promise<InlineTranslationAttemptResult>
  translateInlineRepair?(
    request: InlineTranslationRepairRequest,
    options?: { signal?: AbortSignal },
  ): Promise<InlineTranslationRepairResult>
  lookup(
    input: {
      term: string
      context?: string
      localOnly?: boolean
      requestId?: string
    },
    options?: { signal?: AbortSignal },
  ): Promise<unknown>
  highlights(id: string, expectedDocumentKey?: string): Promise<HighlightEntry[]>
  addHighlight(
    id: string,
    input: {
      quote: string
      page: number
      start?: number
      end?: number
      zhQuote?: string
      zhBlockId?: string
      note?: string
    },
    expectedDocumentKey?: string,
  ): Promise<HighlightEntry[]>
  removeHighlight(
    id: string,
    highlightId: string,
    expectedDocumentKey?: string,
  ): Promise<HighlightEntry[]>
  prepareContext(id: string, expectedDocumentKey?: string): Promise<ContextSummary>
  askPaper(id: string, question: ChatQuestion, expectedDocumentKey?: string): Promise<ChatAnswer>
  startChat(id: string, question: ChatQuestion, expectedDocumentKey?: string): Promise<ChatJob>
  pollChat(jobId: string): Promise<ChatJobStatus>
  cancelChat?(jobId: string): Promise<{ cancelled: boolean }>
  getSummary(id: string, expectedDocumentKey?: string): Promise<StoredSummary>
  generateSummary(id: string, expectedDocumentKey?: string): Promise<StoredSummary>
  saveSummary(id: string, markdown: string, expectedDocumentKey?: string): Promise<StoredSummary>
  generateSummaryDraft?(id: string, expectedDocumentKey?: string): Promise<SummaryDraft>
  commitSummaryDraft?(
    id: string,
    draftId: string,
    override?: boolean,
    expectedDocumentKey?: string,
    writeIntent?: SummaryWriteIntent,
  ): Promise<SummaryWriteResult>
  saveSummaryEdit?(
    id: string,
    markdown: string,
    baseSignature: string,
    override?: boolean,
    expectedDocumentKey?: string,
    writeIntent?: SummaryWriteIntent,
  ): Promise<SummaryWriteResult>
  saveAiExcerpt?(
    id: string,
    input: {
      question: string
      answer: string
      mode?: 'explain' | 'evidence'
      citations?: ChatAnswer['citations']
      savedAt: string
    },
    expectedDocumentKey?: string,
  ): Promise<{ created: boolean; marker: string }>
  getNoteMeta(id: string): Promise<NoteMeta>
  setNoteMeta(
    id: string,
    patch: { tags?: string[]; status?: NoteMeta['status'] },
  ): Promise<NoteMeta>
  previewNote(id: string): Promise<string>
  getLastPage(id: string): Promise<number | null>
  setLastPage(
    id: string,
    page: number,
    expectedDocumentKey?: string,
    progress?: {
      expectedStatus?: NoteMeta['status']
      expectedLastPage?: number | null
      hasExpectedLastPage?: boolean
    },
  ): Promise<LastPageUpdateResult>
  searchPaper(
    id: string,
    query: string,
    expectedDocumentKey?: string,
  ): Promise<Array<SearchHit & { documentKey?: string }>>
}

/** Vault operations (Obsidian data layer) implemented in host/index.ts. */
export interface VaultGateway {
  set(path: string): Promise<VaultInfo>
  scan(): Promise<VaultPaperSummary[]>
  migrate(): Promise<{
    items: Array<{
      id: string
      title?: string
      status: 'created' | 'skipped' | 'error'
      noteFile?: string
      message?: string
    }>
    created: number
    skipped: number
    failed: number
  }>
}

/** Injectable Host dependencies: keeps this module free of DSH imports and unit-testable. */
export interface HostDeps {
  version: string
  dataRoot: string
  model: string
  modelCredentials?: ModelCredentialManager
  preferences?: PreferencesGateway
  runtimeConfig?: RuntimeConfigGateway
  now?: () => Date
  library?: LibraryGateway
  vault?: VaultGateway
  workspace?: WorkspaceService
}

/** Sig of DSH `connection.rpc.handle` handlers. */
export type ConnectionRpcHandler = (
  endpoint: string,
  payload: unknown,
  signal: AbortSignal,
) => Promise<HostRpcResult>

function isMethod(value: string): value is RpcMethod {
  return (RPC_METHODS as readonly string[]).includes(value)
}

function asRecord(payload: unknown): Record<string, unknown> {
  return typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : {}
}

function requireLibrary(deps: HostDeps): LibraryGateway {
  if (deps.library === undefined) {
    throw appError('ERR_NOT_FOUND', '文献库尚未就绪')
  }
  return deps.library
}

function requireVault(deps: HostDeps): VaultGateway {
  if (deps.vault === undefined) {
    throw appError('ERR_NOT_FOUND', 'Obsidian vault 尚未就绪')
  }
  return deps.vault
}

function requireWorkspace(deps: HostDeps): WorkspaceService {
  if (deps.workspace === undefined) {
    throw appError('ERR_NOT_FOUND', '论文库工作区尚未就绪')
  }
  return deps.workspace
}

function requireModelCredentials(deps: HostDeps): ModelCredentialManager {
  if (deps.modelCredentials === undefined) {
    throw appError('ERR_MODEL_CONFIG', 'AI 配置服务尚未就绪，请稍后重试')
  }
  return deps.modelCredentials
}

function requirePreferences(deps: HostDeps): PreferencesGateway {
  if (deps.preferences === undefined) {
    throw appError('ERR_NOT_FOUND', '偏好设置尚未就绪')
  }
  return deps.preferences
}

function requireRuntimeConfig(deps: HostDeps): RuntimeConfigGateway {
  if (deps.runtimeConfig === undefined) {
    throw appError('ERR_MODEL_CONFIG', '插件配置服务尚未就绪，请稍后重试')
  }
  return deps.runtimeConfig
}

function optionalStringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
    .slice(0, 200)
}

function parseWorkspaceQuery(params: Record<string, unknown>): WorkspaceQuery {
  const query: WorkspaceQuery = {}
  if (typeof params.q === 'string') query.q = params.q.slice(0, 200)
  if (Array.isArray(params.statuses)) {
    const statuses = params.statuses.filter(
      (value): value is '待读' | '在读' | '已读' =>
        value === '待读' || value === '在读' || value === '已读',
    )
    if (statuses.length > 0) query.statuses = [...new Set(statuses)]
  }
  const tags = optionalStringList(params.tags)
  if (tags !== undefined && tags.length > 0) query.tags = tags.slice(0, 100)
  const projects = optionalStringList(params.projects)
  if (projects !== undefined && projects.length > 0) query.projects = projects.slice(0, 50)
  if (Array.isArray(params.flags)) {
    const flags = params.flags.filter(
      (value): value is 'with-summary' | 'with-highlights' | 'needs-info' =>
        value === 'with-summary' || value === 'with-highlights' || value === 'needs-info',
    )
    if (flags.length > 0) query.flags = [...new Set(flags)]
  }
  if (typeof params.sort === 'string') {
    if (!['added', 'title', 'year', 'status', 'highlights', 'lastRead'].includes(params.sort)) {
      throw appError('ERR_VALIDATION', '非法的排序字段')
    }
    query.sort = params.sort as NonNullable<WorkspaceQuery['sort']>
  }
  if (params.order === 'asc' || params.order === 'desc') query.order = params.order
  if (typeof params.limit === 'number' && Number.isInteger(params.limit)) {
    query.limit = Math.max(1, Math.min(200, params.limit))
  }
  if (typeof params.cursor === 'string' && params.cursor.length > 0) query.cursor = params.cursor
  if (typeof params.focusId === 'string') query.focusId = params.focusId
  if (params.fresh === true) query.fresh = true
  if (params.scopeViewId !== undefined) {
    if (
      typeof params.scopeViewId !== 'string' ||
      !/^[A-Za-z0-9_-]{8,128}$/.test(params.scopeViewId)
    ) {
      throw appError('ERR_VALIDATION', 'scopeViewId 参数不合法')
    }
    query.scopeViewId = params.scopeViewId
  }
  return query
}

function parsePropertyUpdate(params: Record<string, unknown>): PropertyUpdateRequest {
  const id = requireString(params, 'id')
  const request: PropertyUpdateRequest = { id }
  if (params.patch !== undefined) {
    if (typeof params.patch !== 'object' || params.patch === null || Array.isArray(params.patch)) {
      throw appError('ERR_VALIDATION', 'patch 参数不合法')
    }
    request.patch = params.patch as PropertyPatch
  }
  if (params.base !== undefined) {
    if (typeof params.base !== 'object' || params.base === null || Array.isArray(params.base)) {
      throw appError('ERR_VALIDATION', 'base 参数不合法')
    }
    request.base = params.base as Record<string, unknown>
  }
  if (params.delta !== undefined) {
    if (!Array.isArray(params.delta)) throw appError('ERR_VALIDATION', 'delta 参数不合法')
    for (const raw of params.delta) {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        throw appError('ERR_VALIDATION', 'delta 中存在无效项')
      }
      const delta = raw as Record<string, unknown>
      if (delta.op === 'set-status') {
        if (
          delta.expectedStatus === undefined ||
          !Object.prototype.hasOwnProperty.call(delta, 'expectedLastPage')
        ) {
          throw appError(
            'ERR_VALIDATION',
            '状态修改缺少当前状态或页码基线，本次没有写入。',
            '请重新读取该论文当前状态后再提交。',
          )
        }
        if (
          delta.expectedStatus !== '待读' &&
          delta.expectedStatus !== '在读' &&
          delta.expectedStatus !== '已读'
        ) {
          throw appError('ERR_VALIDATION', 'expectedStatus 参数不合法')
        }
        if (
          Object.prototype.hasOwnProperty.call(delta, 'expectedLastPage') &&
          delta.expectedLastPage !== null &&
          (typeof delta.expectedLastPage !== 'number' ||
            !Number.isInteger(delta.expectedLastPage) ||
            delta.expectedLastPage < 1)
        ) {
          throw appError('ERR_VALIDATION', 'expectedLastPage 参数不合法')
        }
      }
    }
    request.delta = params.delta as PropertyDelta[]
  }
  return request
}

const MAX_BATCH_SELECTION = 500

function parseBatchDelta(raw: unknown, field: string): PropertyDelta[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw appError('ERR_VALIDATION', `${field} 必须是非空数组`)
  }
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw appError('ERR_VALIDATION', `${field} 中存在无效项`)
    }
    const delta = entry as Record<string, unknown>
    if (delta.op === 'add-tag' || delta.op === 'remove-tag') {
      if (
        typeof delta.value !== 'string' ||
        delta.value.trim().length === 0 ||
        delta.value.length > 512
      ) {
        throw appError('ERR_VALIDATION', `${field} 中标签参数不合法`)
      }
      continue
    }
    if (delta.op === 'add-project' || delta.op === 'remove-project') {
      if (
        typeof delta.project !== 'string' ||
        delta.project.trim().length === 0 ||
        delta.project.length > 512
      ) {
        throw appError('ERR_VALIDATION', `${field} 中课题参数不合法`)
      }
      continue
    }
    if (delta.op === 'set-status') {
      if (delta.status !== '待读' && delta.status !== '在读' && delta.status !== '已读') {
        throw appError('ERR_VALIDATION', `${field} 中状态不合法`)
      }
      if (
        delta.expectedStatus !== '待读' &&
        delta.expectedStatus !== '在读' &&
        delta.expectedStatus !== '已读'
      ) {
        throw appError(
          'ERR_VALIDATION',
          '状态修改缺少当前状态或页码基线，本次没有写入。',
          '请重新读取该论文当前状态后再提交。',
        )
      }
      if (!Object.prototype.hasOwnProperty.call(delta, 'expectedLastPage')) {
        throw appError(
          'ERR_VALIDATION',
          '状态修改缺少当前状态或页码基线，本次没有写入。',
          '请重新读取该论文当前状态后再提交。',
        )
      }
      if (
        delta.expectedLastPage !== null &&
        (typeof delta.expectedLastPage !== 'number' ||
          !Number.isInteger(delta.expectedLastPage) ||
          delta.expectedLastPage < 1)
      ) {
        throw appError('ERR_VALIDATION', 'expectedLastPage 参数不合法')
      }
      if (delta.resetLastPage !== undefined && typeof delta.resetLastPage !== 'boolean') {
        throw appError('ERR_VALIDATION', 'resetLastPage 参数不合法')
      }
      continue
    }
    throw appError('ERR_VALIDATION', `${field} 中存在不支持的增量操作`)
  }
  return raw as PropertyDelta[]
}

function parseBatchPropertyUpdate(params: Record<string, unknown>): WorkspaceBatchUpdateRequest {
  if (params.patch !== undefined || params.base !== undefined) {
    throw appError('ERR_VALIDATION', '批量只支持快捷增量操作，不接受 patch/base')
  }
  if (
    typeof params.selection !== 'object' ||
    params.selection === null ||
    Array.isArray(params.selection)
  ) {
    throw appError('ERR_VALIDATION', 'selection 参数不合法')
  }
  const raw = params.selection as Record<string, unknown>
  if (typeof raw.token !== 'string' || raw.token.length === 0 || raw.token.length > 128) {
    throw appError('ERR_VALIDATION', 'selection.token 参数不合法')
  }
  if (typeof raw.criteriaHash !== 'string' || !/^[0-9a-f]{16,64}$/.test(raw.criteriaHash)) {
    throw appError('ERR_VALIDATION', 'selection.criteriaHash 参数不合法')
  }
  if (!Array.isArray(raw.ids) || raw.ids.length === 0 || raw.ids.length > MAX_BATCH_SELECTION) {
    throw appError('ERR_VALIDATION', `selection.ids 必须包含 1..${MAX_BATCH_SELECTION} 个 id`)
  }
  const ids: string[] = []
  for (const id of raw.ids) {
    if (typeof id !== 'string' || id.length === 0 || id.length > 160) {
      throw appError('ERR_VALIDATION', 'selection.ids 中存在不合法的 id')
    }
    ids.push(id)
  }
  if (new Set(ids).size !== ids.length) {
    throw appError('ERR_VALIDATION', 'selection.ids 不允许重复')
  }
  if (params.delta !== undefined && params.itemDeltas !== undefined) {
    throw appError('ERR_VALIDATION', '批量请求不能同时提供 delta 与 itemDeltas')
  }
  if (params.delta === undefined && params.itemDeltas === undefined) {
    throw appError('ERR_VALIDATION', '批量请求缺少 delta')
  }
  const selection = {
    token: raw.token,
    criteriaHash: raw.criteriaHash,
    ids,
  }
  if (params.delta !== undefined) {
    return { selection, delta: parseBatchDelta(params.delta, 'delta') }
  }
  if (!Array.isArray(params.itemDeltas) || params.itemDeltas.length !== ids.length) {
    throw appError('ERR_VALIDATION', 'itemDeltas 必须与 selection.ids 等长')
  }
  const itemDeltas = params.itemDeltas.map((rawItem, index) => {
    if (typeof rawItem !== 'object' || rawItem === null || Array.isArray(rawItem)) {
      throw appError('ERR_VALIDATION', 'itemDeltas 中存在无效项')
    }
    const item = rawItem as Record<string, unknown>
    if (item.id !== ids[index]) {
      throw appError('ERR_VALIDATION', 'itemDeltas 必须按 selection.ids 顺序提供')
    }
    return { id: ids[index]!, delta: parseBatchDelta(item.delta, `itemDeltas[${index}]`) }
  })
  return { selection, itemDeltas }
}

function requireString(params: Record<string, unknown>, field: string): string {
  const value = params[field]
  if (typeof value !== 'string' || value.length === 0) {
    throw appError('ERR_VALIDATION', `${field} 参数缺失`)
  }
  return value
}

function requireUploadId(params: Record<string, unknown>): string {
  const value = params.uploadId
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw appError('ERR_VALIDATION', 'uploadId 参数缺失')
  }
  return value
}

/** Correlation ids are random UUIDs only; anything else is ignored, never logged. */
function readDiagnosticRequestId(params: Record<string, unknown>): string | undefined {
  const value = params.requestId
  return isDiagnosticRequestId(value) ? value : undefined
}

/** Paper ids become directory names under the vault; never trust them as paths. */
const SAFE_PAPER_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$/

function requirePaperId(params: Record<string, unknown>, field = 'id'): string {
  const id = requireString(params, field)
  if (!SAFE_PAPER_ID.test(id)) {
    throw appError('ERR_VALIDATION', `${field} 参数不合法`)
  }
  return id
}

/**
 * Optional pin carried by new clients. Omission keeps old clients working;
 * when present the Host proves the current PDF content key before read/write.
 */
function readExpectedDocumentKey(params: Record<string, unknown>): string | undefined {
  const value = params.expectedDocumentKey
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) {
    throw appError('ERR_VALIDATION', 'expectedDocumentKey 参数不合法')
  }
  return value
}

function readSummaryWriteIntent(
  params: Record<string, unknown>,
  id: string,
): SummaryWriteIntent | undefined {
  const raw = params.writeIntent
  if (raw === undefined) return undefined
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw appError('ERR_VALIDATION', 'writeIntent 参数不合法')
  }
  const intent = raw as Record<string, unknown>
  const fields = [
    'vaultRoot',
    'paperId',
    'documentKey',
    'sourceFingerprint',
    'baseSignature',
  ] as const
  for (const field of fields) {
    const value = intent[field]
    if (typeof value !== 'string' || value.length > 4096) {
      throw appError('ERR_VALIDATION', `writeIntent.${field} 参数不合法`)
    }
  }
  const vaultRoot = intent.vaultRoot as string
  const paperId = intent.paperId as string
  const documentKey = intent.documentKey as string
  const sourceFingerprint = intent.sourceFingerprint as string
  const baseSignature = intent.baseSignature as string
  if (paperId !== id || vaultRoot.length === 0 || documentKey.length === 0) {
    throw appError('ERR_VALIDATION', 'writeIntent 与目标论文不匹配')
  }
  return { vaultRoot, paperId, documentKey, sourceFingerprint, baseSignature }
}

function readProgressBaseline(params: Record<string, unknown>):
  | {
      expectedStatus?: NoteMeta['status']
      expectedLastPage?: number | null
      hasExpectedLastPage?: boolean
    }
  | undefined {
  const expectedStatus = params.expectedStatus
  if (
    expectedStatus !== undefined &&
    expectedStatus !== '待读' &&
    expectedStatus !== '在读' &&
    expectedStatus !== '已读'
  ) {
    throw appError('ERR_VALIDATION', 'expectedStatus 参数不合法')
  }
  const hasExpectedLastPage = Object.prototype.hasOwnProperty.call(params, 'expectedLastPage')
  const expectedLastPage = params.expectedLastPage
  if (
    hasExpectedLastPage &&
    expectedLastPage !== null &&
    (typeof expectedLastPage !== 'number' ||
      !Number.isInteger(expectedLastPage) ||
      expectedLastPage < 1)
  ) {
    throw appError('ERR_VALIDATION', 'expectedLastPage 参数不合法')
  }
  if (expectedStatus === undefined && !hasExpectedLastPage) return undefined
  return {
    ...(expectedStatus === undefined ? {} : { expectedStatus }),
    ...(hasExpectedLastPage
      ? { expectedLastPage: expectedLastPage as number | null, hasExpectedLastPage: true }
      : {}),
  }
}

/**
 * Parse the full chat question accepted by both `chat.ask` and `chat.start`.
 * The streaming endpoint used to forward only `question`, silently dropping the
 * selected quote and conversation history before the prompt was built.
 */
export function parseChatQuestion(
  params: Record<string, unknown>,
  id?: string,
): ChatQuestion & { id?: string } {
  const question = requireString(params, 'question')
  const quoteText =
    typeof params.quoteText === 'string' && params.quoteText.trim().length > 0
      ? params.quoteText.slice(0, 12_000)
      : undefined
  const quotePage =
    typeof params.quotePage === 'number' &&
    Number.isInteger(params.quotePage) &&
    params.quotePage >= 1
      ? params.quotePage
      : undefined
  const history = Array.isArray(params.history)
    ? (params.history as unknown[])
        .filter(
          (turn): turn is { role: 'user' | 'assistant'; content: string } =>
            typeof turn === 'object' &&
            turn !== null &&
            ((turn as { role?: unknown }).role === 'user' ||
              (turn as { role?: unknown }).role === 'assistant') &&
            typeof (turn as { content?: unknown }).content === 'string',
        )
        .slice(-6)
    : undefined
  let mode: ChatRequestMode | undefined
  if (params.mode !== undefined) {
    if (params.mode !== 'auto' && params.mode !== 'explain' && params.mode !== 'evidence') {
      throw appError('ERR_VALIDATION', 'mode 只能是 auto、explain 或 evidence')
    }
    mode = params.mode
  }
  return {
    ...(id === undefined ? {} : { id }),
    question,
    ...(quoteText === undefined ? {} : { quoteText }),
    ...(quotePage === undefined ? {} : { quotePage }),
    ...(history === undefined || history.length === 0 ? {} : { history }),
    ...(mode === undefined ? {} : { mode }),
  }
}

/** Parse the bounded block set shared by `translate.inline` and `translate.attempt`. */
function parseInlineTranslationRequest(params: Record<string, unknown>): InlineTranslationRequest {
  const id = requireString(params, 'id')
  const page = params.page
  if (typeof page !== 'number' || !Number.isInteger(page) || page < 1) {
    throw appError('ERR_VALIDATION', 'page 参数必须是正整数')
  }
  const extractionVersion = requireString(params, 'extractionVersion')
  if (!Array.isArray(params.units) || params.units.length > 200) {
    throw appError('ERR_VALIDATION', 'units 参数必须是不超过 200 项的数组')
  }
  let total = 0
  const units = params.units.map((raw: unknown) => {
    if (typeof raw !== 'object' || raw === null) {
      throw appError('ERR_VALIDATION', 'units 中存在无效项')
    }
    const unit = raw as Record<string, unknown>
    if (
      typeof unit.id !== 'string' ||
      unit.id.length === 0 ||
      unit.id.length > 160 ||
      typeof unit.text !== 'string' ||
      unit.text.trim().length === 0 ||
      unit.text.length > 20_000 ||
      !['title', 'heading', 'body', 'caption'].includes(unit.kind as string)
    ) {
      throw appError('ERR_VALIDATION', 'units 中存在无效的文字单元')
    }
    total += unit.text.length
    return {
      id: unit.id,
      text: unit.text,
      kind: unit.kind as 'title' | 'heading' | 'body' | 'caption',
    }
  })
  if (total > 160_000) throw appError('ERR_VALIDATION', '本页送译文字超过上限')
  let context: InlineTranslationRequest['context']
  if (params.context !== undefined) {
    if (
      typeof params.context !== 'object' ||
      params.context === null ||
      Array.isArray(params.context)
    ) {
      throw appError('ERR_VALIDATION', 'context 参数不合法')
    }
    const raw = params.context as Record<string, unknown>
    const readList = (value: unknown): string[] | undefined => {
      if (value === undefined) return undefined
      if (
        !Array.isArray(value) ||
        value.length > 3 ||
        value.some((item) => typeof item !== 'string' || item.length > 3_000)
      ) {
        throw appError('ERR_VALIDATION', 'context 邻近文字不合法')
      }
      return value.map((item) => item.trim()).filter((item) => item.length > 0)
    }
    if (
      raw.section !== undefined &&
      (typeof raw.section !== 'string' || raw.section.length > 500)
    ) {
      throw appError('ERR_VALIDATION', 'context.section 不合法')
    }
    const section = typeof raw.section === 'string' ? raw.section.trim() : undefined
    const before = readList(raw.before)
    const after = readList(raw.after)
    context = {
      ...(section ? { section } : {}),
      ...(before?.length ? { before } : {}),
      ...(after?.length ? { after } : {}),
    }
  }
  const requestId = readDiagnosticRequestId(params)
  return {
    id,
    page,
    extractionVersion,
    units,
    ...(requestId === undefined ? {} : { requestId }),
    ...(params.includeReferences === true ? { includeReferences: true } : {}),
    ...(params.force === true ? { force: true } : {}),
    ...(params.acceptDeferredPartial === true ? { acceptDeferredPartial: true } : {}),
    ...(params.acceptWaitingPhases === true ? { acceptWaitingPhases: true } : {}),
    ...(params.acknowledgedWaitingPhase === 'cache' ||
    params.acknowledgedWaitingPhase === 'brief' ||
    params.acknowledgedWaitingPhase === 'first-batch'
      ? { acknowledgedWaitingPhase: params.acknowledgedWaitingPhase }
      : {}),
    ...(context === undefined ? {} : { context }),
  }
}

export function createRpcHandler(deps: HostDeps): ConnectionRpcHandler {
  const now = deps.now ?? (() => new Date())
  return async (endpoint, payload, signal) => {
    if (!isMethod(endpoint)) {
      return toFailure(appError('ERR_NOT_FOUND', `未知端点：${endpoint}`))
    }
    const params = asRecord(payload)
    try {
      if (typeof params.id === 'string' && !SAFE_PAPER_ID.test(params.id)) {
        throw appError('ERR_VALIDATION', 'id 参数不合法')
      }
      switch (endpoint) {
        case 'ping':
          return {
            ok: true,
            value: {
              ok: true,
              version: deps.version,
              dataRoot: deps.dataRoot,
              time: now().toISOString(),
              ...(diagnosticsEnabled() ? { diagnostics: true } : {}),
            } satisfies PingResult,
          }
        case 'diagnostics.record': {
          if (!diagnosticsEnabled()) return { ok: true, value: { accepted: 0 } }
          if (
            !Array.isArray(params.events) ||
            params.events.length === 0 ||
            params.events.length > MAX_CLIENT_DIAGNOSTIC_BATCH
          ) {
            throw appError('ERR_VALIDATION', 'events 参数不合法')
          }
          let accepted = 0
          for (const raw of params.events) {
            const parsed = sanitizeClientDiagnosticEvent(raw)
            if (parsed === undefined) continue
            diag(parsed.event, parsed.data)
            accepted += 1
          }
          return { ok: true, value: { accepted } }
        }
        case 'settings.get':
          return {
            ok: true,
            value: { dataRoot: deps.dataRoot, model: deps.model } satisfies SettingsSnapshot,
          }
        case 'model.status':
          return {
            ok: true,
            value: (await requireModelCredentials(deps).status()) satisfies ModelSetupStatus,
          }
        case 'model.setApiKey': {
          if (typeof params.apiKey !== 'string') {
            throw appError('ERR_VALIDATION', '请粘贴 DeepSeek API 密钥')
          }
          return {
            ok: true,
            value: (await requireModelCredentials(deps).setApiKey(
              params.apiKey,
            )) satisfies ModelSetupStatus,
          }
        }
        case 'model.clearApiKey':
          return {
            ok: true,
            value: (await requireModelCredentials(deps).clearApiKey()) satisfies ModelSetupStatus,
          }
        case 'prefs.get':
          return { ok: true, value: await requirePreferences(deps).get() }
        case 'prefs.set':
          return { ok: true, value: await requirePreferences(deps).update(params) }
        case 'config.get':
          return { ok: true, value: await requireRuntimeConfig(deps).get() }
        case 'config.update':
          return { ok: true, value: await requireRuntimeConfig(deps).update(params) }
        case 'models.catalog':
          return { ok: true, value: await requireRuntimeConfig(deps).catalog() }
        case 'library.list':
          return { ok: true, value: await requireLibrary(deps).list() }
        case 'library.get': {
          const id = requireString(params, 'id')
          const record = await requireLibrary(deps).get(id)
          return { ok: true, value: record ?? null }
        }
        case 'library.import':
          return {
            ok: true,
            value: await requireLibrary(deps).importFile(requireString(params, 'pdfPath')),
          }
        case 'library.importFolder': {
          const dir = requireString(params, 'dir')
          return { ok: true, value: await requireLibrary(deps).importFolder(dir) }
        }
        case 'library.query':
          return {
            ok: true,
            value: await requireWorkspace(deps).query(parseWorkspaceQuery(params)),
          }
        case 'library.detail':
          return {
            ok: true,
            value: await requireWorkspace(deps).detail(requireString(params, 'id')),
          }
        case 'paper.properties.update':
          return {
            ok: true,
            value: await requireWorkspace(deps).updateProperties(parsePropertyUpdate(params)),
          }
        case 'paper.properties.batch':
          return {
            ok: true,
            value: await requireWorkspace(deps).updatePropertiesBatch(
              parseBatchPropertyUpdate(params),
              { ...(signal === undefined ? {} : { signal }) },
            ),
          }
        case 'projects.create': {
          const template = params.template
          if (template !== undefined && template !== 'blank' && template !== 'papers') {
            throw appError('ERR_VALIDATION', 'template 只能是 blank 或 papers')
          }
          return {
            ok: true,
            value: await requireWorkspace(deps).createProject(
              requireString(params, 'name'),
              template === 'papers' ? 'papers' : 'blank',
            ),
          }
        }
        case 'obsidian.base.status':
          return {
            ok: true,
            value: await requireWorkspace(deps).obsidianBaseStatus(),
          }
        case 'obsidian.base.install':
          return {
            ok: true,
            value: await requireWorkspace(deps).installObsidianBase(),
          }
        case 'import.uploadStart': {
          const name = requireString(params, 'name').slice(0, 200)
          const size = params.size
          if (typeof size !== 'number' || !Number.isFinite(size)) {
            throw appError('ERR_VALIDATION', 'size 参数不合法')
          }
          return { ok: true, value: await requireLibrary(deps).uploadStart(name, size) }
        }
        case 'import.uploadChunk': {
          const gateway = requireLibrary(deps)
          const rawUploadId = params.uploadId
          try {
            const uploadId = requireUploadId(params)
            const offset = params.offset
            if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0) {
              throw appError('ERR_VALIDATION', 'offset 参数不合法')
            }
            const base64 = requireString(params, 'base64')
            return {
              ok: true,
              value: await gateway.uploadChunk(uploadId, offset, base64),
            }
          } catch (error) {
            // Parameter and storage failures are terminal for this upload
            // attempt. Cleanup is idempotent and best effort; the original
            // validation error is always preserved.
            if (typeof rawUploadId === 'string' && rawUploadId.trim().length > 0) {
              try {
                await gateway.uploadAbort(rawUploadId)
              } catch {
                // Never mask the chunk failure with a cleanup failure.
              }
            }
            throw error
          }
        }
        case 'import.uploadFinish': {
          const rawUploadId = params.uploadId
          try {
            return {
              ok: true,
              value: await requireLibrary(deps).uploadFinish(requireUploadId(params)),
            }
          } catch (error) {
            if (typeof rawUploadId === 'string' && rawUploadId.trim().length > 0) {
              try {
                await requireLibrary(deps).uploadAbort(rawUploadId)
              } catch {
                // Preserve the finish error; the gateway also cleans up.
              }
            }
            throw error
          }
        }
        case 'import.uploadAbort': {
          const uploadId = requireUploadId(params)
          return {
            ok: true,
            value: await requireLibrary(deps).uploadAbort(uploadId),
          }
        }
        case 'library.update': {
          const id = requireString(params, 'id')
          const patch = asRecord(params.patch)
          return { ok: true, value: await requireLibrary(deps).updateMeta(id, patch) }
        }
        case 'paper.open':
          return { ok: true, value: await requireLibrary(deps).open(requireString(params, 'id')) }
        case 'paper.page': {
          const page = params.page
          if (typeof page !== 'number' || !Number.isInteger(page) || page < 1) {
            throw appError('ERR_VALIDATION', 'page 参数必须是正整数')
          }
          const expectedDocumentKey = readExpectedDocumentKey(params)
          return {
            ok: true,
            value: await requireLibrary(deps).openPage(
              requireString(params, 'id'),
              page,
              expectedDocumentKey,
            ),
          }
        }
        case 'paper.pdfChunk': {
          const offset = typeof params.offset === 'number' ? params.offset : Number.NaN
          const length = typeof params.length === 'number' ? params.length : Number.NaN
          if (!Number.isFinite(offset) || offset < 0 || !Number.isFinite(length) || length <= 0) {
            throw appError('ERR_VALIDATION', 'offset/length 参数不合法')
          }
          const expectedDocumentKey = readExpectedDocumentKey(params)
          return {
            ok: true,
            value: await requireLibrary(deps).pdfChunk(
              requireString(params, 'id'),
              offset,
              length,
              expectedDocumentKey,
            ),
          }
        }
        case 'translate.selection': {
          const text = requireString(params, 'text')
          const context = typeof params.context === 'string' ? params.context : undefined
          const requestId = readDiagnosticRequestId(params)
          let paperId: string | undefined
          if (params.paperId !== undefined) {
            if (typeof params.paperId !== 'string' || !SAFE_PAPER_ID.test(params.paperId)) {
              throw appError('ERR_VALIDATION', 'paperId 参数不合法')
            }
            paperId = params.paperId
          }
          return {
            ok: true,
            value: await requireLibrary(deps).translate(
              {
                text,
                ...(context === undefined ? {} : { context }),
                ...(paperId === undefined ? {} : { paperId }),
                ...(requestId === undefined ? {} : { requestId }),
              },
              { signal },
            ),
          }
        }
        case 'translate.inline': {
          const request = parseInlineTranslationRequest(params)
          return {
            ok: true,
            value: await requireLibrary(deps).translateInline(request.id, request, { signal }),
          }
        }
        case 'translate.attempt': {
          const request = parseInlineTranslationRequest(params)
          const gateway = requireLibrary(deps)
          if (gateway.translateInlineAttempt === undefined) {
            throw appError('ERR_NOT_FOUND', '分阶段翻译尚未就绪')
          }
          return {
            ok: true,
            value: await gateway.translateInlineAttempt(request.id, request, { signal }),
          }
        }
        case 'translate.repair': {
          const repairToken = requireString(params, 'repairToken')
          const requestId = readDiagnosticRequestId(params)
          if (repairToken.length > 200) {
            throw appError('ERR_VALIDATION', 'repairToken 参数不合法')
          }
          let id: string | undefined
          if (params.id !== undefined) {
            if (typeof params.id !== 'string' || !SAFE_PAPER_ID.test(params.id)) {
              throw appError('ERR_VALIDATION', 'id 参数不合法')
            }
            id = params.id
          }
          let page: number | undefined
          if (params.page !== undefined) {
            if (
              typeof params.page !== 'number' ||
              !Number.isInteger(params.page) ||
              params.page < 1
            ) {
              throw appError('ERR_VALIDATION', 'page 参数必须是正整数')
            }
            page = params.page
          }
          const gateway = requireLibrary(deps)
          if (gateway.translateInlineRepair === undefined) {
            throw appError('ERR_NOT_FOUND', '分阶段翻译尚未就绪')
          }
          return {
            ok: true,
            value: await gateway.translateInlineRepair(
              {
                repairToken,
                ...(id === undefined ? {} : { id }),
                ...(page === undefined ? {} : { page }),
                ...(requestId === undefined ? {} : { requestId }),
              },
              { signal },
            ),
          }
        }
        case 'lookup.term': {
          const term = requireString(params, 'term')
          const context = typeof params.context === 'string' ? params.context : undefined
          const localOnly = params.localOnly === true
          const requestId = readDiagnosticRequestId(params)
          return {
            ok: true,
            value: await requireLibrary(deps).lookup(
              context === undefined
                ? {
                    term,
                    ...(localOnly ? { localOnly: true } : {}),
                    ...(requestId === undefined ? {} : { requestId }),
                  }
                : {
                    term,
                    context,
                    ...(localOnly ? { localOnly: true } : {}),
                    ...(requestId === undefined ? {} : { requestId }),
                  },
              { signal },
            ),
          }
        }
        case 'vault.set': {
          const path = requireString(params, 'path')
          return { ok: true, value: await requireVault(deps).set(path) }
        }
        case 'vault.scan':
          return { ok: true, value: await requireVault(deps).scan() }
        case 'vault.migrate':
          return { ok: true, value: await requireVault(deps).migrate() }
        case 'highlight.list':
          return {
            ok: true,
            value: await requireLibrary(deps).highlights(
              requireString(params, 'id'),
              readExpectedDocumentKey(params),
            ),
          }
        case 'highlight.add': {
          const id = requireString(params, 'id')
          const expectedDocumentKey = readExpectedDocumentKey(params)
          const quote = requireString(params, 'quote')
          const page = params.page
          if (typeof page !== 'number' || !Number.isInteger(page) || page < 1) {
            throw appError('ERR_VALIDATION', 'page 参数必须是正整数')
          }
          const start = params.start
          const end = params.end
          const validSpan =
            typeof start === 'number' &&
            typeof end === 'number' &&
            Number.isInteger(start) &&
            Number.isInteger(end) &&
            start >= 0 &&
            end > start
          const zhQuote =
            typeof params.zhQuote === 'string' && params.zhQuote.trim().length > 0
              ? params.zhQuote.trim()
              : undefined
          const zhBlockId =
            typeof params.zhBlockId === 'string' && params.zhBlockId.trim().length > 0
              ? params.zhBlockId.trim()
              : undefined
          const zhStart =
            typeof params.zhStart === 'number' && Number.isInteger(params.zhStart)
              ? params.zhStart
              : undefined
          const zhEnd =
            typeof params.zhEnd === 'number' && Number.isInteger(params.zhEnd)
              ? params.zhEnd
              : undefined
          const note = typeof params.note === 'string' ? params.note.trim() : undefined
          return {
            ok: true,
            value: await requireLibrary(deps).addHighlight(
              id,
              {
                quote,
                page,
                ...(validSpan ? { start: start as number, end: end as number } : {}),
                ...(zhQuote === undefined ? {} : { zhQuote }),
                ...(zhBlockId === undefined ? {} : { zhBlockId }),
                ...(zhStart === undefined ? {} : { zhStart }),
                ...(zhEnd === undefined ? {} : { zhEnd }),
                ...(note === undefined || note.length === 0 ? {} : { note }),
              },
              expectedDocumentKey,
            ),
          }
        }
        case 'highlight.remove': {
          const id = requireString(params, 'id')
          const highlightId = requireString(params, 'highlightId')
          return {
            ok: true,
            value: await requireLibrary(deps).removeHighlight(
              id,
              highlightId,
              readExpectedDocumentKey(params),
            ),
          }
        }
        case 'context.prepare':
          return {
            ok: true,
            value: await requireLibrary(deps).prepareContext(
              requireString(params, 'id'),
              readExpectedDocumentKey(params),
            ),
          }
        case 'chat.ask': {
          const id = requirePaperId(params)
          const { id: _ignored, ...question } = parseChatQuestion(params, id)
          return {
            ok: true,
            value: await requireLibrary(deps).askPaper(
              id,
              question,
              readExpectedDocumentKey(params),
            ),
          }
        }
        case 'paper.lastPage.get':
          return {
            ok: true,
            value: await requireLibrary(deps).getLastPage(requireString(params, 'id')),
          }
        case 'paper.lastPage.set': {
          const id = requireString(params, 'id')
          const page = params.page
          if (typeof page !== 'number' || !Number.isInteger(page) || page < 1) {
            throw appError('ERR_VALIDATION', 'page 参数必须是正整数')
          }
          return {
            ok: true,
            value: await requireLibrary(deps).setLastPage(
              id,
              page,
              readExpectedDocumentKey(params),
              readProgressBaseline(params),
            ),
          }
        }
        case 'chat.start': {
          const id = requirePaperId(params)
          const { id: _ignored, ...question } = parseChatQuestion(params, id)
          return {
            ok: true,
            value: await requireLibrary(deps).startChat(
              id,
              question,
              readExpectedDocumentKey(params),
            ),
          }
        }
        case 'chat.poll':
          return {
            ok: true,
            value: await requireLibrary(deps).pollChat(requireString(params, 'jobId')),
          }
        case 'chat.cancel': {
          const gateway = requireLibrary(deps)
          if (gateway.cancelChat === undefined) {
            throw appError('ERR_NOT_FOUND', '问答取消功能尚未就绪')
          }
          return {
            ok: true,
            value: await gateway.cancelChat(requireString(params, 'jobId')),
          }
        }
        case 'note.preview':
          return {
            ok: true,
            value: await requireLibrary(deps).previewNote(requireString(params, 'id')),
          }
        case 'note.meta.get':
          return {
            ok: true,
            value: await requireLibrary(deps).getNoteMeta(requireString(params, 'id')),
          }
        case 'note.meta.set': {
          throw appError(
            'ERR_LEGACY_RPC_DISABLED',
            'note.meta.set 全量覆盖入口已停用，本次没有写入。',
            '请改用 paper.properties.update：状态/标签按字段增量提交，并携带当前基线。',
          )
        }
        case 'paper.search': {
          const id = requireString(params, 'id')
          const query = requireString(params, 'query').trim()
          if (query.length === 0 || query.length > 120) {
            throw appError('ERR_VALIDATION', '搜索词长度需在 1–120 之间')
          }
          return {
            ok: true,
            value: await requireLibrary(deps).searchPaper(
              id,
              query,
              readExpectedDocumentKey(params),
            ),
          }
        }
        case 'summary.get':
          return {
            ok: true,
            value: await requireLibrary(deps).getSummary(
              requireString(params, 'id'),
              readExpectedDocumentKey(params),
            ),
          }
        case 'summary.generate':
          throw appError(
            'ERR_LEGACY_RPC_DISABLED',
            'summary.generate 旧全量写入入口已停用，本次没有写入。',
            '请改用 summary.draft 生成草稿，确认后通过 summary.commitDraft 提交。',
          )
        case 'summary.save': {
          throw appError(
            'ERR_LEGACY_RPC_DISABLED',
            'summary.save 旧全量覆盖入口已停用，本次没有写入。',
            '请改用 summary.saveEdit 携带写入基线保存，或使用 summary.draft 与 summary.commitDraft。',
          )
        }
        case 'summary.draft': {
          const gateway = requireLibrary(deps)
          if (gateway.generateSummaryDraft === undefined) {
            throw appError('ERR_NOT_FOUND', '摘要草稿功能尚未就绪')
          }
          return {
            ok: true,
            value: await gateway.generateSummaryDraft(
              requireString(params, 'id'),
              readExpectedDocumentKey(params),
            ),
          }
        }
        case 'summary.commitDraft': {
          const gateway = requireLibrary(deps)
          if (gateway.commitSummaryDraft === undefined) {
            throw appError('ERR_NOT_FOUND', '摘要草稿功能尚未就绪')
          }
          const id = requireString(params, 'id')
          const writeIntent = readSummaryWriteIntent(params, id)
          if (
            params.baseSignature !== undefined &&
            (typeof params.baseSignature !== 'string' ||
              writeIntent === undefined ||
              params.baseSignature !== writeIntent.baseSignature)
          ) {
            throw appError('ERR_VALIDATION', 'baseSignature 与 writeIntent 不一致')
          }
          return {
            ok: true,
            value: await gateway.commitSummaryDraft(
              id,
              requireString(params, 'draftId'),
              params.override === true,
              readExpectedDocumentKey(params),
              writeIntent,
            ),
          }
        }
        case 'summary.saveEdit': {
          const gateway = requireLibrary(deps)
          if (gateway.saveSummaryEdit === undefined) {
            throw appError('ERR_NOT_FOUND', '摘要保存功能尚未就绪')
          }
          const id = requireString(params, 'id')
          const baseSignature = requireString(params, 'baseSignature')
          const writeIntent = readSummaryWriteIntent(params, id)
          if (
            writeIntent !== undefined &&
            writeIntent.baseSignature !== baseSignature &&
            params.override === true
          ) {
            throw appError('ERR_VALIDATION', 'baseSignature 与 writeIntent 不一致')
          }
          return {
            ok: true,
            value: await gateway.saveSummaryEdit(
              id,
              requireString(params, 'markdown'),
              baseSignature,
              params.override === true,
              readExpectedDocumentKey(params),
              writeIntent,
            ),
          }
        }
        case 'aiExcerpt.save': {
          const gateway = requireLibrary(deps)
          if (gateway.saveAiExcerpt === undefined) {
            throw appError('ERR_NOT_FOUND', 'AI 摘录保存功能尚未就绪')
          }
          const savedAt = now().toISOString()
          return {
            ok: true,
            value: await gateway.saveAiExcerpt(
              requireString(params, 'id'),
              {
                question: requireString(params, 'question'),
                answer: requireString(params, 'answer'),
                ...(params.mode === 'explain' || params.mode === 'evidence'
                  ? { mode: params.mode }
                  : {}),
                ...(Array.isArray(params.citations)
                  ? { citations: params.citations as ChatAnswer['citations'] }
                  : {}),
                savedAt,
              },
              readExpectedDocumentKey(params),
            ),
          }
        }
        default:
          return toFailure(appError('ERR_INTERNAL', '未实现的端点'))
      }
    } catch (error) {
      diag('rpc-error', {
        endpoint,
        message: error instanceof Error ? error.message : String(error),
      })
      return toFailure(error)
    }
  }
}
