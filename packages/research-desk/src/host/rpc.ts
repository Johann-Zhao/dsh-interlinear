import { appError, toFailure } from '../shared/errors.js'
import type { PaperRecord, PaperSummary } from '../shared/library.js'
import {
  type HostRpcResult,
  type LibraryImportResult,
  type PingResult,
  RPC_METHODS,
  type RpcMethod,
  type SettingsSnapshot,
} from '../shared/rpc.js'
import type { PaperTranslationSummary, TranslatedPage } from '../shared/translate.js'
import type {
  ChatAnswer,
  ChatJob,
  ChatJobStatus,
  ChatQuestion,
  ChatRequestMode,
  ContextSummary,
  HighlightEntry,
  LibraryPageResult,
  LibraryQuery,
  NoteMeta,
  SearchHit,
  StoredSummary,
  VaultInfo,
  VaultPaperSummary,
} from '../shared/vault.js'
import { diag } from './diagnostics.js'
import type { TranslatePageOptions } from './translate/paper.js'

/** Paper operations the RPC layer needs; implemented in host/index.ts. */
export interface LibraryGateway {
  list(): Promise<PaperSummary[]>
  get(id: string): Promise<PaperRecord | undefined>
  importFile(pdfPath: string): Promise<LibraryImportResult>
  importFolder(
    dir: string,
  ): Promise<Array<{ file: string; status: string; id?: string; title?: string; error?: string }>>
  libraryPage(query: LibraryQuery): Promise<LibraryPageResult>
  uploadStart(name: string, size: number): Promise<{ uploadId: string; chunkSize: number }>
  uploadChunk(
    uploadId: string,
    offset: number,
    base64: string,
  ): Promise<{ received: number; size: number }>
  uploadFinish(uploadId: string): Promise<LibraryImportResult>
  updateMeta(id: string, patch: Record<string, unknown>): Promise<PaperRecord>
  open(id: string): Promise<unknown>
  openPage(id: string, page: number): Promise<unknown>
  pdfChunk(id: string, offset: number, length: number): Promise<unknown>
  translate(input: { text: string; context?: string }): Promise<unknown>
  getTranslation(id: string): Promise<PaperTranslationSummary>
  translatePage(id: string, page: number, options?: TranslatePageOptions): Promise<TranslatedPage>
  lookup(input: { term: string; context?: string }): Promise<unknown>
  highlights(id: string): Promise<HighlightEntry[]>
  addHighlight(
    id: string,
    input: {
      quote: string
      page: number
      start?: number
      end?: number
      zhQuote?: string
      zhBlockId?: string
    },
  ): Promise<HighlightEntry[]>
  removeHighlight(id: string, highlightId: string): Promise<HighlightEntry[]>
  prepareContext(id: string): Promise<ContextSummary>
  askPaper(id: string, question: ChatQuestion): Promise<ChatAnswer>
  startChat(id: string, question: ChatQuestion): Promise<ChatJob>
  pollChat(jobId: string): Promise<ChatJobStatus>
  getSummary(id: string): Promise<StoredSummary>
  generateSummary(id: string): Promise<StoredSummary>
  saveSummary(id: string, markdown: string): Promise<StoredSummary>
  getNoteMeta(id: string): Promise<NoteMeta>
  setNoteMeta(
    id: string,
    patch: { tags?: string[]; status?: NoteMeta['status'] },
  ): Promise<NoteMeta>
  previewNote(id: string): Promise<string>
  getLastPage(id: string): Promise<number | null>
  setLastPage(id: string, page: number): Promise<number>
  searchPaper(id: string, query: string): Promise<SearchHit[]>
}

/** Vault operations (Obsidian data layer) implemented in host/index.ts. */
export interface VaultGateway {
  get(): Promise<VaultInfo>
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
  now?: () => Date
  library?: LibraryGateway
  vault?: VaultGateway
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

function requireString(params: Record<string, unknown>, field: string): string {
  const value = params[field]
  if (typeof value !== 'string' || value.length === 0) {
    throw appError('ERR_VALIDATION', `${field} 参数缺失`)
  }
  return value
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

export function createRpcHandler(deps: HostDeps): ConnectionRpcHandler {
  const now = deps.now ?? (() => new Date())
  return async (endpoint, payload, _signal) => {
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
            } satisfies PingResult,
          }
        case 'settings.get':
          return {
            ok: true,
            value: { dataRoot: deps.dataRoot, model: deps.model } satisfies SettingsSnapshot,
          }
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
        case 'library.page': {
          const query: LibraryQuery = {}
          const collection = params.collection
          if (typeof collection === 'string') {
            const allowed = [
              'all',
              'pending',
              'reading',
              'read',
              'with-summary',
              'with-highlights',
              'recent',
            ]
            if (!allowed.includes(collection)) throw appError('ERR_VALIDATION', '非法的集合参数')
            query.collection = collection as NonNullable<LibraryQuery['collection']>
          }
          const sort = params.sort
          if (typeof sort === 'string') {
            const allowed = ['added', 'title', 'year', 'status', 'highlights']
            if (!allowed.includes(sort)) throw appError('ERR_VALIDATION', '非法的排序字段')
            query.sort = sort as NonNullable<LibraryQuery['sort']>
          }
          if (typeof params.q === 'string') query.q = params.q.slice(0, 200)
          if (typeof params.tag === 'string') query.tag = params.tag.slice(0, 100)
          if (params.order === 'asc' || params.order === 'desc') query.order = params.order
          if (typeof params.offset === 'number' && Number.isInteger(params.offset)) {
            query.offset = Math.max(0, params.offset)
          }
          if (typeof params.limit === 'number' && Number.isInteger(params.limit)) {
            query.limit = Math.max(1, Math.min(200, params.limit))
          }
          return { ok: true, value: await requireLibrary(deps).libraryPage(query) }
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
          const uploadId = requireString(params, 'uploadId')
          const offset = params.offset
          if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0) {
            throw appError('ERR_VALIDATION', 'offset 参数不合法')
          }
          const base64 = requireString(params, 'base64')
          return {
            ok: true,
            value: await requireLibrary(deps).uploadChunk(uploadId, offset, base64),
          }
        }
        case 'import.uploadFinish':
          return {
            ok: true,
            value: await requireLibrary(deps).uploadFinish(requireString(params, 'uploadId')),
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
          return {
            ok: true,
            value: await requireLibrary(deps).openPage(requireString(params, 'id'), page),
          }
        }
        case 'paper.pdfChunk': {
          const offset = typeof params.offset === 'number' ? params.offset : Number.NaN
          const length = typeof params.length === 'number' ? params.length : Number.NaN
          if (!Number.isFinite(offset) || offset < 0 || !Number.isFinite(length) || length <= 0) {
            throw appError('ERR_VALIDATION', 'offset/length 参数不合法')
          }
          return {
            ok: true,
            value: await requireLibrary(deps).pdfChunk(requireString(params, 'id'), offset, length),
          }
        }
        case 'translate.selection': {
          const text = requireString(params, 'text')
          const context = typeof params.context === 'string' ? params.context : undefined
          return {
            ok: true,
            value: await requireLibrary(deps).translate(
              context === undefined ? { text } : { text, context },
            ),
          }
        }
        case 'translate.get':
          return {
            ok: true,
            value: await requireLibrary(deps).getTranslation(requireString(params, 'id')),
          }
        case 'translate.page': {
          const id = requireString(params, 'id')
          const page = params.page
          if (typeof page !== 'number' || !Number.isInteger(page) || page < 1) {
            throw appError('ERR_VALIDATION', 'page 参数必须是正整数')
          }
          const blockBudget = params.blockBudget
          if (
            blockBudget !== undefined &&
            (typeof blockBudget !== 'number' ||
              !Number.isSafeInteger(blockBudget) ||
              blockBudget < 1)
          ) {
            throw appError('ERR_VALIDATION', 'blockBudget 参数必须是正整数')
          }
          return {
            ok: true,
            value: await requireLibrary(deps).translatePage(id, page, {
              ...(params.force === true ? { force: true } : {}),
              ...(params.includeReferences === true ? { includeReferences: true } : {}),
              ...(params.cacheOnly === true ? { cacheOnly: true } : {}),
              ...(blockBudget === undefined ? {} : { blockBudget }),
            }),
          }
        }
        case 'lookup.term': {
          const term = requireString(params, 'term')
          const context = typeof params.context === 'string' ? params.context : undefined
          return {
            ok: true,
            value: await requireLibrary(deps).lookup(
              context === undefined ? { term } : { term, context },
            ),
          }
        }
        case 'vault.get':
          return { ok: true, value: await requireVault(deps).get() }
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
            value: await requireLibrary(deps).highlights(requireString(params, 'id')),
          }
        case 'highlight.add': {
          const id = requireString(params, 'id')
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
              ? params.zhQuote.trim().slice(0, 500)
              : undefined
          const zhBlockId =
            typeof params.zhBlockId === 'string' && params.zhBlockId.trim().length > 0
              ? params.zhBlockId.trim()
              : undefined
          return {
            ok: true,
            value: await requireLibrary(deps).addHighlight(id, {
              quote,
              page,
              ...(validSpan ? { start: start as number, end: end as number } : {}),
              ...(zhQuote === undefined ? {} : { zhQuote }),
              ...(zhBlockId === undefined ? {} : { zhBlockId }),
            }),
          }
        }
        case 'highlight.remove': {
          const id = requireString(params, 'id')
          const highlightId = requireString(params, 'highlightId')
          return {
            ok: true,
            value: await requireLibrary(deps).removeHighlight(id, highlightId),
          }
        }
        case 'context.prepare':
          return {
            ok: true,
            value: await requireLibrary(deps).prepareContext(requireString(params, 'id')),
          }
        case 'chat.ask': {
          const id = requirePaperId(params)
          const { id: _ignored, ...question } = parseChatQuestion(params, id)
          return {
            ok: true,
            value: await requireLibrary(deps).askPaper(id, question),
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
          return { ok: true, value: await requireLibrary(deps).setLastPage(id, page) }
        }
        case 'chat.start': {
          const id = requirePaperId(params)
          const { id: _ignored, ...question } = parseChatQuestion(params, id)
          return {
            ok: true,
            value: await requireLibrary(deps).startChat(id, question),
          }
        }
        case 'chat.poll':
          return {
            ok: true,
            value: await requireLibrary(deps).pollChat(requireString(params, 'jobId')),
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
          const id = requireString(params, 'id')
          const tags = Array.isArray(params.tags)
            ? (params.tags as unknown[]).filter((tag): tag is string => typeof tag === 'string')
            : undefined
          const status = params.status
          if (status !== undefined && status !== '待读' && status !== '在读' && status !== '已读') {
            throw appError('ERR_VALIDATION', 'status 只能是 待读/在读/已读')
          }
          return {
            ok: true,
            value: await requireLibrary(deps).setNoteMeta(id, {
              ...(tags === undefined ? {} : { tags }),
              ...(status === undefined ? {} : { status }),
            }),
          }
        }
        case 'paper.search': {
          const id = requireString(params, 'id')
          const query = requireString(params, 'query').trim()
          if (query.length === 0 || query.length > 120) {
            throw appError('ERR_VALIDATION', '搜索词长度需在 1–120 之间')
          }
          return { ok: true, value: await requireLibrary(deps).searchPaper(id, query) }
        }
        case 'summary.get':
          return {
            ok: true,
            value: await requireLibrary(deps).getSummary(requireString(params, 'id')),
          }
        case 'summary.generate':
          return {
            ok: true,
            value: await requireLibrary(deps).generateSummary(requireString(params, 'id')),
          }
        case 'summary.save': {
          const id = requireString(params, 'id')
          const markdown = requireString(params, 'markdown')
          return {
            ok: true,
            value: await requireLibrary(deps).saveSummary(id, markdown),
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
