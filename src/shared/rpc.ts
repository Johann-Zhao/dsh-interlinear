/** Channel + endpoint names and payload types shared by Host and Client. */
import type { PaperRecord, PaperSummary } from './library.js'
import type { UserPreferences } from './preferences.js'
import type { ModelCatalogSnapshot, RuntimeConfigSnapshot } from './runtime-config.js'
import type {
  InlineTranslationAttemptResult,
  InlineTranslationRepairResult,
  InlineTranslationResult,
} from './translate.js'
import type {
  AiExcerptSaveResult,
  ChatAnswer,
  ChatJob,
  ChatJobStatus,
  ContextSummary,
  HighlightEntry,
  NoteMeta,
  SearchHit,
  StoredSummary,
  SummaryDraft,
  SummaryWriteResult,
  VaultInfo,
  VaultPaperSummary,
} from './vault.js'
import type {
  LastPageUpdateResult,
  ObsidianBaseStatus,
  ProjectCreateResult,
  PropertyUpdateRequest,
  PropertyUpdateResult,
  WorkspaceBatchUpdateResult,
  WorkspaceDetail,
  WorkspacePageResult,
  WorkspaceQuery,
} from './workspace.js'

export const RPC_CHANNEL = '/research-desk'

export const RPC_METHODS = [
  'ping',
  'settings.get',
  'prefs.get',
  'prefs.set',
  'config.get',
  'config.update',
  'models.catalog',
  'model.status',
  'model.setApiKey',
  'model.clearApiKey',
  'library.list',
  'library.get',
  'library.import',
  'library.importFolder',
  'library.update',
  'library.query',
  'library.detail',
  'import.uploadStart',
  'import.uploadChunk',
  'import.uploadFinish',
  'import.uploadAbort',
  'paper.open',
  'paper.page',
  'paper.pdfChunk',
  'paper.lastPage.get',
  'paper.lastPage.set',
  'paper.search',
  'translate.selection',
  'translate.inline',
  'translate.attempt',
  'translate.repair',
  'lookup.term',
  'vault.set',
  'vault.scan',
  'vault.migrate',
  'highlight.list',
  'highlight.add',
  'highlight.remove',
  'context.prepare',
  'chat.ask',
  'chat.start',
  'chat.poll',
  'chat.cancel',
  'summary.get',
  'summary.generate',
  'summary.save',
  'summary.draft',
  'summary.commitDraft',
  'summary.saveEdit',
  'aiExcerpt.save',
  'note.meta.get',
  'note.meta.set',
  'note.preview',
  'paper.properties.update',
  'paper.properties.batch',
  'projects.create',
  'obsidian.base.status',
  'obsidian.base.install',
  'diagnostics.record',
] as const

export type RpcMethod = (typeof RPC_METHODS)[number]

export interface SettingsSnapshot {
  dataRoot: string
  model: string
}

/**
 * Safe, never-secret view of the model setup. The API key itself is written
 * only through `model.setApiKey` and stored in DSH's credential store; this
 * status carries just presence, source layer and whether saving is possible.
 */
export interface ModelSetupStatus {
  provider: string
  model: string
  /** Provider route the active Interlinear main model resolves to, when reported. */
  activeProvider?: string
  configured: boolean
  /** DSH credential source layer: `file`, `env`, `project-env` or `user-env`. */
  source?: string
  writable: boolean
  /** Whether the Host can persist a key into DSH's credential store. */
  canSave: boolean
}

export interface PingResult {
  ok: true
  version: string
  dataRoot: string
  time: string
  /** Present and true only when opt-in timing diagnostics are enabled. */
  diagnostics?: boolean
}

export interface LibraryImportResult {
  status: 'created' | 'duplicate'
  record: PaperRecord
  pageCount?: number
  quality?: 'high' | 'low'
  duplicateOf?: string
}

export interface UploadAbortResult {
  aborted: boolean
}

export interface RpcResults {
  ping: PingResult
  'settings.get': SettingsSnapshot
  'prefs.get': UserPreferences
  'prefs.set': UserPreferences
  'config.get': RuntimeConfigSnapshot
  'config.update': RuntimeConfigSnapshot
  'models.catalog': ModelCatalogSnapshot
  'model.status': ModelSetupStatus
  'model.setApiKey': ModelSetupStatus
  'model.clearApiKey': ModelSetupStatus
  'library.list': PaperSummary[]
  'library.get': PaperRecord | null
  'library.import': LibraryImportResult
  'library.query': WorkspacePageResult
  'library.detail': WorkspaceDetail
  'import.uploadStart': { uploadId: string; chunkSize: number }
  'import.uploadChunk': { received: number; size: number }
  'import.uploadFinish': LibraryImportResult
  'import.uploadAbort': UploadAbortResult
  'vault.set': VaultInfo
  'vault.scan': VaultPaperSummary[]
  'vault.migrate': {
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
  }
  'highlight.list': HighlightEntry[]
  'highlight.add': HighlightEntry[]
  'highlight.remove': HighlightEntry[]
  'context.prepare': ContextSummary
  'chat.ask': ChatAnswer
  'chat.start': ChatJob
  'chat.poll': ChatJobStatus
  'chat.cancel': { cancelled: boolean }
  'summary.get': StoredSummary
  'summary.generate': StoredSummary
  'summary.save': StoredSummary
  'summary.draft': SummaryDraft
  'summary.commitDraft': SummaryWriteResult
  'summary.saveEdit': SummaryWriteResult
  'aiExcerpt.save': AiExcerptSaveResult
  'note.meta.get': NoteMeta
  'note.meta.set': NoteMeta
  'note.preview': string
  'paper.properties.update': PropertyUpdateResult
  'paper.properties.batch': WorkspaceBatchUpdateResult
  'projects.create': ProjectCreateResult
  'obsidian.base.status': ObsidianBaseStatus
  'obsidian.base.install': ObsidianBaseStatus
  'paper.lastPage.get': number | null
  'paper.lastPage.set': LastPageUpdateResult
  'diagnostics.record': { accepted: number }
  'translate.inline': InlineTranslationResult
  'translate.attempt': InlineTranslationAttemptResult
  'translate.repair': InlineTranslationRepairResult
  'paper.search': SearchHit[]
}

export type RpcSuccess<T> = { ok: true; value: T }

export interface ClientRpcFailure {
  ok: false
  error: { code?: string; message: string; details?: Record<string, unknown> }
}

export type ClientRpcResult<T> = RpcSuccess<T> | ClientRpcFailure

/** The subset of DSH's connection service this plugin uses. */
export interface ConnectionRpc {
  call(channel: string, endpoint: string, payload?: unknown, signal?: AbortSignal): Promise<unknown>
}

/** Client-side RPC failure that keeps the Host's structured error code. */
export class ClientRpcError extends Error {
  readonly code?: string

  constructor(message: string, code?: string) {
    super(message)
    this.name = 'ClientRpcError'
    if (code !== undefined) this.code = code
  }
}

export interface ClientConnection {
  rpc: ConnectionRpc
  isLoopback?: boolean
}

export type HostRpcResult =
  | RpcSuccess<unknown>
  | {
      ok: false
      error: { code: string; message: string; details: Record<string, unknown> }
    }
