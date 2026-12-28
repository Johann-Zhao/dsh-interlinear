import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { isDiagnosticRequestId, newDiagnosticRequestId } from '../shared/diagnostics.js'
import { appError, isAppError } from '../shared/errors.js'
import { type LibraryImportResult, RPC_CHANNEL } from '../shared/rpc.js'
import {
  type InlineSourceUnit,
  type InlineTranslationAttemptResult,
  type InlineTranslationRepairRequest,
  type InlineTranslationRepairResult,
  type InlineTranslationRequest,
  type InlineTranslationResult,
  type InlineTranslationWaitingPhase,
  LOOKUP_MODEL_TIMEOUT_MS,
  type TranslationBrief,
  type TranslationBriefStatus,
} from '../shared/translate.js'
import type {
  ChatAnswer,
  ChatJobStatus,
  ChatMode,
  ChatQuestion,
  NoteMeta,
  ReadingStatus,
  SearchHit,
  StoredSummary,
  SummaryDraft,
  SummaryWriteConflict,
  SummaryWriteIntent,
  SummaryWriteResult,
} from '../shared/vault.js'
import { DEFAULT_PROVIDER, PLUGIN_VERSION } from '../shared/version.js'
import { type HostConfig, type ResolvedHostConfig, resolveHostConfig } from './config.js'
import { DEFAULT_PHM_GLOSSARY } from './content/phm-glossary.js'
import { configureDiagnostics, diag, diagnosticsEnabled } from './diagnostics.js'
import type { HttpClient } from './ingest/metadata.js'
import { PARSER_VERSION } from './ingest/parse.js'
import { createDshLlmPort, type DshLlmService, modelErrorFromUnknown } from './llm/dsh-adapter.js'
import { buildLookupUserPrompt, LOOKUP_SYSTEM } from './llm/prompts.js'
import { collectCompleteStreamText } from './llm/stream-answer.js'
import { type LookupPorts, lookupTerm } from './lookup/dictionary.js'
import { lookupOfflineDictionary } from './lookup/offline-dict.js'
import { type CredentialsServiceLike, createModelCredentialManager } from './model-credentials.js'
import { createPreferencesGateway } from './preferences.js'
import { type ConnectionRpcHandler, createRpcHandler } from './rpc.js'
import {
  type ConfigEditorLike,
  createRuntimeConfigGateway,
  type ModelCatalogLlmLike,
} from './runtime-config.js'
import {
  isPaperBriefCacheSnapshotCurrent,
  loadCachedPaperBrief,
  type PaperBriefCacheSnapshot,
  paperBriefFailureCoolingDown,
  preparePaperBrief,
  snapshotPaperBriefCache,
} from './translate/brief.js'
import {
  repairInlineTranslation,
  translateInlineAttempt,
  translateInlineUnits,
} from './translate/inline.js'
import {
  createMemoryCache,
  runWithModelDeadline,
  translateSelection,
  translationCacheKey,
} from './translate/service.js'
import {
  askPaper,
  buildChatPrompt,
  CHAT_QUOTE_MAX_CHARS,
  finalizeChatAnswer,
  finalizeExplainAnswer,
} from './vault/chat.js'
import {
  ensureVaultLayout,
  fallbackVaultRoot,
  readObsidianVaults,
  readSettings,
  resolveVault,
  writeSettings,
} from './vault/config.js'
import { prepareContext, summarizeContext } from './vault/context.js'
import { type DocumentRef, readCurrentDocument } from './vault/document-identity.js'
import { buildVaultInfo, scanVault } from './vault/index-store.js'
import { migrateLegacyLibrary } from './vault/migrate.js'
import { createNativeImporter } from './vault/native-import.js'
import { updateNoteRawFile } from './vault/note.js'
import { createVaultReader } from './vault/reader.js'
import { searchContext } from './vault/search.js'
import { generateSummary, type readStoredSummary, writeStoredSummary } from './vault/summary.js'
import { replaceSummaryContent, summarySignature } from './vault/summary-workflow.js'
import { UploadStore } from './vault/upload.js'
import { createWorkspace, storedSummaryFromContent } from './vault/workspace.js'

export const name = 'research-desk'

/** Static service dependencies: Cordis refuses service access without injection. */
export const inject = ['connection']

/** Host-side Cordis surface this plugin relies on (no DSH type packages required). */
interface RpcHandle {
  handle(channel: string, handler: ConnectionRpcHandler): () => Promise<void>
}

interface ConnectionService {
  rpc?: RpcHandle
}

interface PluginLogger {
  info?: (message: string, data?: unknown) => void
  warn?: (message: string, data?: unknown) => void
}

const GATEWAY_DISPOSED_MESSAGE = '工作台已关闭，请重新加载插件。'

/** Reject new calls after explicit gateway teardown; closure methods keep their behavior before dispose. */
function guardGatewayMethods<T extends object>(core: T, isDisposed: () => boolean): T {
  const guarded = { ...core } as T
  for (const [key, value] of Object.entries(core)) {
    if (typeof value !== 'function') continue
    Object.defineProperty(guarded, key, {
      enumerable: true,
      configurable: true,
      writable: true,
      value: (...args: unknown[]) => {
        if (isDisposed()) throw appError('ERR_NOT_FOUND', GATEWAY_DISPOSED_MESSAGE)
        return Reflect.apply(value as (...params: unknown[]) => unknown, core, args)
      },
    })
  }
  return guarded
}

type Disposer = () => void | Promise<void>

export interface PluginContext {
  get(name: string): unknown
  fiber?: { entry?: unknown }
  /** Cordis scoped injection: runs the callback once the listed services exist. */
  inject(names: string[], callback: (scoped: Record<string, unknown>) => void | Disposer): unknown
  effect?(create: () => void | Disposer, label?: string): unknown
  logger?: PluginLogger
}

function createHttpClient(): HttpClient {
  return {
    fetchJson: async (url, init) => {
      const response = await fetch(url, {
        headers: { accept: 'application/json', ...(init?.headers ?? {}) },
      })
      if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`)
      return response.json()
    },
  }
}

/** Markdown-backed library + paper services + Obsidian vault exposed to the RPC layer. */
export function createGateway(ctx: PluginContext, config: ResolvedHostConfig) {
  const dataRoot = config.dataRoot
  const http = createHttpClient()
  let disposed = false
  let llm: ReturnType<typeof createDshLlmPort> | undefined
  let translationLlm: ReturnType<typeof createDshLlmPort> | undefined
  let llmService: DshLlmService | undefined
  let llmRouteKey = ''
  let translationRouteKey = ''
  // Both routes default to the DeepSeek official API provider; a row can
  // select any provider/model pair exposed by DSH's model catalog.
  const mainProvider = config.modelProvider?.trim() || DEFAULT_PROVIDER
  const model = config.model
  const reasoningEffort = config.reasoningEffort?.trim() || undefined
  // DSH providers such as opencode-go route requests by `x-opencode-session`;
  // Interlinear is not inside a chat session, so it owns a stable synthetic
  // affinity id for this plugin instance.
  const llmSessionId = `session-${randomUUID()}`
  const translationProvider = config.translationProvider?.trim() || DEFAULT_PROVIDER
  const translationModel = config.translationModel?.trim() || config.model
  const translationReasoningEffort = config.translationReasoningEffort?.trim() || undefined

  /**
   * Resolve the LLM service lazily: Cordis may mount `llm` after this plugin's
   * `apply`, and the gateway must not stay permanently model-less in that case.
   */
  const getLlmService = (): DshLlmService | undefined => {
    if (llmService !== undefined) return llmService
    try {
      const service = ctx.get('llm') as DshLlmService | undefined
      if (service !== undefined) {
        llmService = service
        diag('llm-port-ready', { provider: mainProvider, model })
      }
    } catch (error) {
      diag('llm-port-error', { message: error instanceof Error ? error.message : String(error) })
    }
    return llmService
  }
  const getLlm = (): ReturnType<typeof createDshLlmPort> | undefined => {
    const service = getLlmService()
    if (service === undefined) return undefined
    const routeKey = `${mainProvider}\u0000${model}\u0000${reasoningEffort ?? ''}`
    if (llm === undefined || llmRouteKey !== routeKey) {
      llm = createDshLlmPort({
        llm: service,
        provider: mainProvider,
        model,
        sessionId: llmSessionId,
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
      })
      llmRouteKey = routeKey
    }
    return llm
  }
  const getTranslationLlm = (): ReturnType<typeof createDshLlmPort> | undefined => {
    const service = getLlmService()
    if (service === undefined) return undefined
    const routeKey = `${translationProvider}\u0000${translationModel}\u0000${
      translationReasoningEffort ?? ''
    }`
    if (translationLlm === undefined || translationRouteKey !== routeKey) {
      translationLlm = createDshLlmPort({
        llm: service,
        provider: translationProvider,
        model: translationModel,
        sessionId: llmSessionId,
        ...(translationReasoningEffort === undefined
          ? {}
          : { reasoningEffort: translationReasoningEffort }),
      })
      translationRouteKey = routeKey
    }
    return translationLlm
  }
  getLlmService()
  // Selection translation / lookup fallback must resolve the model lazily too:
  // previously this passed the not-yet-created `llm` variable (always undefined
  // after the lazy adapter refactor), so even words the offline dictionary did
  // not cover failed with "模型服务不可用".
  const identifyWith = async (
    reader: ReturnType<typeof createVaultReader>,
    id: string,
  ): Promise<DocumentRef> => {
    if (typeof reader.identify !== 'function') {
      throw appError('ERR_INTERNAL', '文档身份解析器不可用，请重试')
    }
    return reader.identify(id)
  }
  let selectionCache = createMemoryCache()
  const unavailableModel = () =>
    appError('ERR_MODEL_TIMEOUT', '模型暂不可用：请先在 Interlinear 设置中检查模型与凭据')
  const selectionLlm = (activeLlm: ReturnType<typeof getLlm>) =>
    activeLlm ?? {
      async complete(): Promise<string> {
        throw unavailableModel()
      },
    }

  const inlineDiagnosticId = (candidate: unknown): string | undefined => {
    if (!diagnosticsEnabled()) return undefined
    return isDiagnosticRequestId(candidate) ? candidate : newDiagnosticRequestId()
  }

  /** Correlate one page RPC by a random id; disabled -> exact original path. */
  const runPageAttempt = async <T extends InlineTranslationResult>(
    input: {
      requestId?: string
      page: number
      force?: boolean
      units: readonly InlineSourceUnit[]
    },
    signal: AbortSignal | undefined,
    run: (
      requestId: string | undefined,
      emit: (data: Record<string, unknown>) => void,
      startedAt: number | undefined,
    ) => Promise<T>,
  ): Promise<T> => {
    if (!diagnosticsEnabled()) return run(undefined, () => undefined, undefined)
    const requestId = inlineDiagnosticId(input.requestId) ?? newDiagnosticRequestId()
    const startedAt = Date.now()
    const emit = (data: Record<string, unknown>): void => {
      diag('page-attempt', {
        requestId,
        page: input.page,
        elapsedMs: Date.now() - startedAt,
        ...data,
      })
    }
    let totalChars = 0
    for (const unit of input.units) {
      if (typeof unit.text === 'string') totalChars += unit.text.length
    }
    emit({
      stage: 'request',
      attempt: 1,
      blocks: input.units.length,
      chars: totalChars,
      ...(input.force === true ? { status: 'forced' } : {}),
    })
    const runId = requestId
    try {
      const result = await run(runId, emit, startedAt)
      const waitingPhase =
        result.waitingPhase === 'cache' ||
        result.waitingPhase === 'brief' ||
        result.waitingPhase === 'first-batch'
          ? result.waitingPhase
          : undefined
      const needsRepair =
        'repairToken' in result &&
        typeof (result as { repairToken?: unknown }).repairToken === 'string'
      if (waitingPhase !== undefined) {
        // Synthetic waiting replies are progress notifications, not completed
        // attempts. Keep them out of `complete` duration/success statistics;
        // the actual first-batch request emits the one real `complete` event.
        emit({
          stage: 'waiting',
          attempt: 1,
          status: waitingPhase,
          blocks: input.units.length,
          translatedBlocks: 0,
          missingBlocks: input.units.length,
        })
        return result
      }
      emit({
        stage: 'complete',
        attempt: 1,
        status:
          result.missingIds.length === 0
            ? 'ok'
            : result.units.length > 0 || needsRepair
              ? 'partial'
              : 'failed',
        blocks: input.units.length,
        translatedBlocks: result.units.length,
        missingBlocks: result.missingIds.length,
        cacheHit: result.cached,
      })
      return result
    } catch (error) {
      emit({
        stage: 'complete',
        attempt: 1,
        status: signal?.aborted === true ? 'cancelled' : 'failed',
        errorCode: isAppError(error) ? error.code : 'ERR_INTERNAL',
      })
      throw error
    }
  }

  const runRepairAttempt = async (
    request: InlineTranslationRepairRequest,
    signal: AbortSignal | undefined,
    run: (
      requestId: string | undefined,
      startedAt: number | undefined,
    ) => Promise<InlineTranslationRepairResult>,
  ): Promise<InlineTranslationRepairResult> => {
    if (!diagnosticsEnabled()) return run(undefined, undefined)
    const requestId = inlineDiagnosticId(request.requestId) ?? newDiagnosticRequestId()
    const startedAt = Date.now()
    const emit = (data: Record<string, unknown>): void => {
      diag('page-attempt', {
        requestId,
        ...(request.page === undefined ? {} : { page: request.page }),
        elapsedMs: Date.now() - startedAt,
        ...data,
      })
    }
    emit({ stage: 'repair-request', attempt: 2 })
    const runId = requestId
    try {
      const result = await run(runId, startedAt)
      emit({
        stage: 'complete',
        attempt: 2,
        status:
          result.error !== undefined ? 'failed' : result.missingIds.length === 0 ? 'ok' : 'partial',
        blocks: result.units.length + result.missingIds.length,
        translatedBlocks: result.units.length,
        missingBlocks: result.missingIds.length,
        rejectedBlocks: result.rejected.length,
        cacheHit: false,
        ...(result.error === undefined ? {} : { errorCode: result.error.code }),
      })
      return result
    } catch (error) {
      emit({
        stage: 'complete',
        attempt: 2,
        status: signal?.aborted === true ? 'cancelled' : 'failed',
        errorCode: isAppError(error) ? error.code : 'ERR_INTERNAL',
      })
      throw error
    }
  }

  const lookupDiagnosticStatus = (
    result: Awaited<ReturnType<typeof lookupTerm>>,
    localOnly: boolean,
  ): string => {
    if (result === undefined) return localOnly ? 'local-miss' : 'miss'
    if (result.layer === 'model') return 'model'
    if (result.layer === 'dictionary' || result.layer === 'domain') return 'offline-dictionary'
    return 'local'
  }

  const translationTools = {
    translate: async (
      input: {
        text: string
        context?: string
        paperId?: string
        requestId?: string
      },
      options?: { signal?: AbortSignal },
    ) => {
      const diagOn = diagnosticsEnabled()
      const requestId = diagOn
        ? isDiagnosticRequestId(input.requestId)
          ? input.requestId
          : newDiagnosticRequestId()
        : undefined
      const startedAt = diagOn ? Date.now() : 0
      const emit = (data: Record<string, unknown>): void => {
        if (!diagOn || requestId === undefined) return
        diag('selection-attempt', {
          requestId,
          elapsedMs: Date.now() - startedAt,
          ...data,
        })
      }
      if (diagOn) emit({ stage: 'request', chars: input.text.length })
      try {
        const activeLlm = getTranslationLlm()
        if (input.paperId === undefined) {
          if (activeLlm === undefined) throw unavailableModel()
          const result = await translateSelection(
            {
              llm: activeLlm,
              cache: selectionCache,
              model: translationModel,
              ...(requestId === undefined ? {} : { requestId }),
              ...(options?.signal === undefined ? {} : { signal: options.signal }),
            },
            input,
          )
          emit({
            stage: 'complete',
            status: 'ok',
            cacheHit: result.cached,
            blocks: result.chunks,
            chars: result.translation.length,
          })
          return result
        }
        const root = vaultState.vaultRoot
        const docReader = createVaultReader(root)
        const resolveStartedAt = diagOn ? Date.now() : 0
        const document = await identifyWith(docReader, input.paperId)
        const info = docReader.info(input.paperId)
        const title = info?.title ?? input.paperId
        const sourceIdentity = document.contentKey
        if (diagOn) emit({ stage: 'resolve', durationMs: Date.now() - resolveStartedAt })
        // T07: read only an existing valid brief; never start model work before
        // checking whether the selection cache already holds this exact recipe.
        const briefStartedAt = diagOn ? Date.now() : 0
        const cachedBrief = await loadCachedPaperBrief(
          root,
          { id: input.paperId, title },
          {
            model: translationModel,
            reader: docReader,
            document,
            expectedContentKey: document.contentKey,
          },
        )
        if (diagOn) {
          emit({
            stage: 'brief',
            status: cachedBrief === undefined ? 'missing' : 'ready',
            cacheHit: cachedBrief !== undefined,
            durationMs: Date.now() - briefStartedAt,
          })
        }
        const selectionDeps = (
          brief: TranslationBrief | undefined,
          llm: ReturnType<typeof getLlm>,
        ) => ({
          llm: selectionLlm(llm),
          cache: selectionCache,
          model: translationModel,
          ...(brief === undefined ? {} : { brief }),
          sourceIdentity,
          scopeId: `${path.resolve(vaultState.vaultRoot)}\u0000${input.paperId}`,
          ...(requestId === undefined ? {} : { requestId }),
          ...(options?.signal === undefined ? {} : { signal: options.signal }),
        })
        const normalized = input.text.replace(/\r\n/g, '\n').trim()
        if (normalized.length > 0) {
          const probeKey = translationCacheKey(normalized, input.context, [], {
            model: translationModel,
            ...(cachedBrief === undefined ? {} : { brief: cachedBrief }),
            sourceIdentity,
          })
          if (selectionCache.get(probeKey) !== undefined) {
            const hit = await translateSelection(selectionDeps(cachedBrief, activeLlm), input)
            emit({
              stage: 'complete',
              status: 'ok',
              cacheHit: true,
              blocks: hit.chunks,
              chars: hit.translation.length,
            })
            return {
              ...hit,
              briefStatus: cachedBrief === undefined ? ('missing' as const) : ('ready' as const),
            }
          }
        }
        if (activeLlm === undefined) throw unavailableModel()
        let brief = cachedBrief
        let briefStatus: TranslationBriefStatus = brief === undefined ? 'failed' : 'ready'
        if (brief === undefined) {
          const prepareStartedAt = diagOn ? Date.now() : 0
          brief = await preparePaperBrief(
            root,
            { id: input.paperId, title },
            {
              llm: activeLlm,
              model: translationModel,
              reader: docReader,
              document,
              expectedContentKey: document.contentKey,
              ...(options?.signal === undefined ? {} : { signal: options.signal }),
            },
          )
          briefStatus = brief === undefined ? 'failed' : 'ready'
          if (diagOn) {
            emit({
              stage: 'brief',
              status: briefStatus,
              cacheHit: false,
              durationMs: Date.now() - prepareStartedAt,
            })
          }
        }
        const result = await translateSelection(selectionDeps(brief, activeLlm), input)
        emit({
          stage: 'complete',
          status: 'ok',
          cacheHit: result.cached,
          blocks: result.chunks,
          chars: result.translation.length,
        })
        return { ...result, briefStatus }
      } catch (error) {
        emit({
          stage: 'complete',
          status: 'failed',
          errorCode: isAppError(error) ? error.code : 'ERR_INTERNAL',
        })
        throw error
      }
    },
    lookup: async (
      input: {
        term: string
        context?: string
        localOnly?: boolean
        requestId?: string
      },
      options?: { signal?: AbortSignal },
    ) => {
      const diagOn = diagnosticsEnabled()
      const requestId = diagOn
        ? isDiagnosticRequestId(input.requestId)
          ? input.requestId
          : newDiagnosticRequestId()
        : undefined
      const startedAt = diagOn ? Date.now() : 0
      const finish = (result: Awaited<ReturnType<typeof lookupTerm>>) => {
        if (diagOn && requestId !== undefined) {
          const elapsed = Date.now() - startedAt
          diag('lookup-attempt', {
            requestId,
            elapsedMs: elapsed,
            stage: 'complete',
            status: lookupDiagnosticStatus(result, input.localOnly === true),
            durationMs: elapsed,
          })
        }
        return result
      }
      const ports: LookupPorts = {
        domain: DEFAULT_PHM_GLOSSARY,
        dictionary: (term) => lookupOfflineDictionary(term),
      }
      try {
        if (input.localOnly === true) {
          return finish(await lookupTerm(input.term, ports, input.context, { localOnly: true }))
        }
        const activeLlm = getLlm()
        if (activeLlm !== undefined) {
          ports.model = async (term, context) => {
            const raw = await runWithModelDeadline({
              ...(options?.signal === undefined ? {} : { parent: options.signal }),
              timeoutMs: LOOKUP_MODEL_TIMEOUT_MS,
              timeoutMessage: `查词模型超过 ${Math.max(1, Math.round(LOOKUP_MODEL_TIMEOUT_MS / 1000))} 秒没有完成，请稍后重试`,
              cancelMessage: '查词请求已取消',
              run: (signal) =>
                activeLlm.complete(
                  {
                    system: LOOKUP_SYSTEM,
                    user: buildLookupUserPrompt({
                      term,
                      ...(context === undefined ? {} : { context }),
                    }),
                  },
                  signal,
                ),
            })
            try {
              const parsed = JSON.parse(raw) as { explanation?: string; oneLine?: string }
              return parsed.explanation ?? parsed.oneLine ?? raw
            } catch {
              return raw
            }
          }
        }
        return finish(await lookupTerm(input.term, ports, input.context))
      } catch (error) {
        if (diagOn && requestId !== undefined) {
          const elapsed = Date.now() - startedAt
          diag('lookup-attempt', {
            requestId,
            elapsedMs: elapsed,
            stage: 'complete',
            status: 'failed',
            durationMs: elapsed,
            errorCode: isAppError(error) ? error.code : 'ERR_INTERNAL',
          })
        }
        throw error
      }
    },
  }

  // --- Obsidian vault (ADR-0007) -----------------------------------------
  // Initialisation must never stop the plugin from registering RPC: a broken
  // vault path degrades to a fallback directory inside dataRoot.
  let vaultState: ReturnType<typeof resolveVault>
  try {
    vaultState = resolveVault({
      dataRoot,
      ...(config.vaultPath === undefined ? {} : { vaultPath: config.vaultPath }),
    })
    ensureVaultLayout(vaultState.vaultRoot)
    diag('vault-resolved', { vaultRoot: vaultState.vaultRoot, source: vaultState.source })
  } catch (error) {
    const fallback = path.join(dataRoot, 'VaultFallback')
    ensureVaultLayout(fallback)
    vaultState = { vaultRoot: fallback, source: 'fallback', candidates: [] }
    diag('vault-init-failed', {
      message: error instanceof Error ? error.message : String(error),
      fallback,
    })
  }

  const vaultInfo = () =>
    buildVaultInfo({
      vaultRoot: vaultState.vaultRoot,
      source: vaultState.source,
      candidates: vaultState.candidates,
    })
  const vaultReader = () => createVaultReader(vaultState.vaultRoot)
  const identifyVaultDocument = (id: string, root = vaultState.vaultRoot): Promise<DocumentRef> =>
    identifyWith(createVaultReader(root), id)
  const documentChangedError = (
    message = '原文已变化，请从论文库重新打开该篇。',
  ): ReturnType<typeof appError> =>
    appError(
      'ERR_DOCUMENT_CHANGED',
      message,
      '已停止使用旧原文的读取或写入。请返回论文库，重新打开这篇论文后再继续。',
    )
  /** Strict current-byte check for operations pinned to a client-open document. */
  const assertExpectedDocument = async (
    id: string,
    expectedDocumentKey: string | undefined,
  ): Promise<DocumentRef | undefined> => {
    if (expectedDocumentKey === undefined) return undefined
    let current: DocumentRef
    try {
      current = await readCurrentDocument(vaultState.vaultRoot, id, PARSER_VERSION)
    } catch (error) {
      if (isAppError(error) && error.code === 'ERR_DOCUMENT_CHANGED') throw error
      throw documentChangedError()
    }
    if (current.contentKey !== expectedDocumentKey) throw documentChangedError()
    return current
  }
  const assertDocumentKey = (
    document: DocumentRef | undefined,
    expectedDocumentKey: string | undefined,
  ): void => {
    if (expectedDocumentKey === undefined) return
    if (document === undefined || document.contentKey !== expectedDocumentKey) {
      throw documentChangedError()
    }
  }
  const workspace = createWorkspace({
    vaultRoot: () => vaultState.vaultRoot,
    source: () => vaultState.source,
  })
  const uploads = new UploadStore(path.join(dataRoot, '.cache', 'uploads'))

  // Missing attachments are explicit workspace diagnostics/relinks. The
  // gateway does not silently copy from a legacy record into this vault.
  const healVaultPdf = async (_id: string): Promise<void> => undefined

  type InlinePaperTarget = {
    root: string
    reader: ReturnType<typeof createVaultReader>
    document: DocumentRef
    activeLlm: ReturnType<typeof getLlm>
    title: string
  }

  const resolveInlinePaper = async (id: string): Promise<InlinePaperTarget> => {
    await healVaultPdf(id)
    const root = vaultState.vaultRoot
    const reader = createVaultReader(root)
    const document = await identifyWith(reader, id)
    const activeLlm = getTranslationLlm()
    const info = reader.info(id)
    return { root, reader, document, activeLlm, title: info?.title ?? id }
  }

  type InlineBriefOutcome = {
    brief: TranslationBrief | undefined
    briefStatus: TranslationBriefStatus
    /** Present only for a ready outcome whose disk cache file was snapshotted. */
    cacheSnapshot?: PaperBriefCacheSnapshot
  }
  const INLINE_BRIEF_OUTCOME_TTL_MS = 30_000
  const INLINE_BRIEF_OUTCOME_LIMIT = 8
  const inlineBriefOutcomes = new Map<string, { outcome: InlineBriefOutcome; expiresAt: number }>()
  const inlineBriefOutcomeKey = (paper: InlinePaperTarget, id: string): string =>
    JSON.stringify([
      path.resolve(paper.root),
      id,
      paper.document.contentKey,
      translationModel,
      paper.title,
    ])
  /**
   * T03 polish: only remember an explicitly reusable ack-`brief` outcome:
   * - ready brief: only when its real disk cache file was captured as a small
   *   regular-file snapshot. Missing/unreadable/oversized/symlinked backing is
   *   conservatively not remembered (the next first-batch reloads normally);
   * - failed brief: only when the five-minute failure cooldown is active for
   *   this scope. Transient reader/excerpt failures without cooldown and
   *   `missing` (no active LLM) are never stored, so the next first-batch
   *   falls back to normal cache/read/prepare checks and can recover.
   * The outcome is one-shot and short-lived; a new cache/brief phase clears
   * any stale entry, and aborted preparation is never stored.
   */
  const rememberInlineBriefOutcome = (
    paper: InlinePaperTarget,
    id: string,
    outcome: InlineBriefOutcome,
  ): void => {
    if (disposed) return
    const now = Date.now()
    for (const [key, entry] of inlineBriefOutcomes) {
      if (entry.expiresAt <= now) inlineBriefOutcomes.delete(key)
    }
    const key = inlineBriefOutcomeKey(paper, id)
    inlineBriefOutcomes.delete(key)
    while (inlineBriefOutcomes.size >= INLINE_BRIEF_OUTCOME_LIMIT) {
      const oldest = inlineBriefOutcomes.keys().next().value
      if (oldest === undefined) break
      inlineBriefOutcomes.delete(oldest)
    }
    inlineBriefOutcomes.set(key, { outcome, expiresAt: now + INLINE_BRIEF_OUTCOME_TTL_MS })
  }
  const takeInlineBriefOutcome = (
    paper: InlinePaperTarget,
    id: string,
  ): InlineBriefOutcome | undefined => {
    const key = inlineBriefOutcomeKey(paper, id)
    const entry = inlineBriefOutcomes.get(key)
    if (entry === undefined) return undefined
    inlineBriefOutcomes.delete(key)
    if (entry.expiresAt <= Date.now()) return undefined
    const outcome = entry.outcome
    if (outcome.briefStatus === 'ready') {
      if (outcome.brief === undefined || outcome.cacheSnapshot === undefined) {
        return undefined
      }
      if (!isPaperBriefCacheSnapshotCurrent(outcome.cacheSnapshot)) {
        return undefined
      }
      return outcome
    }
    if (outcome.briefStatus === 'failed') {
      if (outcome.brief !== undefined) return undefined
      // Never outlive the original failure cooldown: outcome TTL is shorter,
      // but clock jumps / externally invalidated state must still fall back.
      if (
        !paperBriefFailureCoolingDown(paper.root, id, translationModel, paper.document.contentKey)
      ) {
        return undefined
      }
      return outcome
    }
    return undefined
  }
  const clearInlineBriefOutcome = (paper: InlinePaperTarget, id: string): void => {
    inlineBriefOutcomes.delete(inlineBriefOutcomeKey(paper, id))
  }

  /** Read-only peek at an existing valid brief; never starts model work. */
  const loadInlineCachedBrief = (paper: InlinePaperTarget, id: string) =>
    loadCachedPaperBrief(
      paper.root,
      { id, title: paper.title },
      {
        model: translationModel,
        reader: paper.reader,
        document: paper.document,
        expectedContentKey: paper.document.contentKey,
      },
    )

  /**
   * Cold path only (cache miss or forced redo): keep the existing logic of
   * preparing the brief before translating missing units. Failure degrades to
   * the explicit briefless recipe and is reported as `failed`.
   */
  const resolveInlineBrief = async (
    paper: InlinePaperTarget,
    id: string,
    cached: TranslationBrief | undefined,
    signal?: AbortSignal,
  ) => {
    if (cached !== undefined) return { brief: cached, briefStatus: 'ready' as const }
    if (paper.activeLlm === undefined) return { brief: undefined, briefStatus: 'missing' as const }
    const brief = await preparePaperBrief(
      paper.root,
      { id, title: paper.title },
      {
        llm: paper.activeLlm,
        model: translationModel,
        reader: paper.reader,
        document: paper.document,
        expectedContentKey: paper.document.contentKey,
        ...(signal === undefined ? {} : { signal }),
      },
    )
    return brief === undefined
      ? { brief: undefined, briefStatus: 'failed' as const }
      : { brief, briefStatus: 'ready' as const }
  }

  // Streaming chat jobs: polled by the client and retained briefly after
  // completion so only answers that Host actually completed can be excerpted.
  interface ChatRuntimeJob {
    text: string
    done: boolean
    mode: ChatMode
    /** The user question this job answers; bound at start and checked on save. */
    question: string
    /**
     * The selected quote shown with the question. Absent for a plain question.
     * The text is kept exactly as received (after the shared 12,000 clip) so
     * the saved display form can be compared without re-trimming a client slice.
     */
    quote?: { text: string; page?: number }
    paperId: string
    /** DocumentRef.contentKey the answer was generated from. */
    documentKey?: string
    answer?: ChatAnswer
    error?: string
    errorCode?: string
    cancelled: boolean
    controller: AbortController
    createdAt: number
    lastSeenAt: number
    finishedAt?: number
  }
  const chatJobs = new Map<string, ChatRuntimeJob>()
  const CHAT_FINISHED_TTL_MS = 30 * 60_000
  const CHAT_ORPHAN_TTL_MS = 2 * 60_000
  const pruneChatJobs = (nowMs = Date.now()): void => {
    for (const [jobId, job] of chatJobs) {
      if (job.done) {
        if ((job.finishedAt ?? job.lastSeenAt) + CHAT_FINISHED_TTL_MS < nowMs) {
          chatJobs.delete(jobId)
        }
        continue
      }
      if (job.lastSeenAt + CHAT_ORPHAN_TTL_MS < nowMs) {
        job.cancelled = true
        job.controller.abort()
        chatJobs.delete(jobId)
      }
    }
  }
  const normalizeChatDisplayText = (text: string): string => text.replace(/\r\n/g, '\n').trim()

  /** Bind only the quote shape the client actually sent with this chat.start. */
  const chatQuoteFromQuestion = (question: ChatQuestion): ChatRuntimeJob['quote'] | undefined => {
    const quoteText = question.quoteText
    if (quoteText === undefined || quoteText.trim().length === 0) return undefined
    const page = question.quotePage
    return {
      // Match rpc.parseChatQuestion and the client's trim+slice display limit.
      // Do not trim again after clipping: a 12,000-unit client slice can end in
      // whitespace that remains visible before "\n\n<question>".
      text: quoteText.slice(0, CHAT_QUOTE_MAX_CHARS),
      ...(typeof page === 'number' && Number.isInteger(page) && page >= 1 ? { page } : {}),
    }
  }

  /**
   * The client renders a quoted question as "引用 p.N：<quote>\n\n<question>" in
   * the user message and sends that displayed message to aiExcerpt.save.
   * Accept only the exact normalized display form of the job that actually ran:
   * plain jobs reject any quote prefix, and quoted jobs bind page + quote + asked.
   */
  const savedQuestionMatchesJob = (
    saved: string,
    job: Pick<ChatRuntimeJob, 'question' | 'quote'>,
  ): boolean => {
    const savedText = normalizeChatDisplayText(saved)
    const askedText = normalizeChatDisplayText(job.question)
    if (askedText.length === 0) return false
    if (job.quote === undefined) return savedText === askedText
    const page = job.quote.page
    if (page === undefined) return false
    const expected = normalizeChatDisplayText(`引用 p.${page}：${job.quote.text}\n\n${askedText}`)
    return savedText === expected
  }
  const summaryDrafts = new Map<
    string,
    {
      root: string
      id: string
      markdown: string
      notice?: string
      baseSignature: string
      sourceFingerprint: string
      documentKey: string
    }
  >()

  const assertSummaryRoot = (root: string): void => {
    if (vaultState.vaultRoot !== root) {
      throw documentChangedError('知识库已切换，本次摘要操作已取消，没有写入任何笔记。')
    }
  }
  const makeSummaryIntent = (
    root: string,
    id: string,
    document: DocumentRef,
    baseSignature: string,
  ): SummaryWriteIntent => ({
    vaultRoot: root,
    paperId: id,
    documentKey: document.contentKey,
    sourceFingerprint: document.contentSha256,
    baseSignature,
  })
  const withSummaryIntent = (
    root: string,
    id: string,
    document: DocumentRef,
    stored: StoredSummary,
  ): StoredSummary => ({
    ...stored,
    writeIntent: makeSummaryIntent(root, id, document, stored.signature ?? ''),
  })
  const summaryConflict = (
    root: string,
    id: string,
    document: DocumentRef,
    current: StoredSummary,
    draftMarkdown: string,
    changed: { summaryChanged: boolean; sourceChanged: boolean },
  ): SummaryWriteResult => {
    const writeIntent = makeSummaryIntent(root, id, document, current.signature ?? '')
    return {
      status: 'conflict',
      conflict: {
        ...changed,
        current,
        draftMarkdown,
        baseSignature: writeIntent.baseSignature,
        writeIntent,
      },
    }
  }
  const isSummaryWriteIntent = (value: unknown): value is SummaryWriteIntent => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
    const raw = value as Record<string, unknown>
    return (
      typeof raw.vaultRoot === 'string' &&
      raw.vaultRoot.length > 0 &&
      typeof raw.paperId === 'string' &&
      raw.paperId.length > 0 &&
      typeof raw.documentKey === 'string' &&
      raw.documentKey.length > 0 &&
      typeof raw.sourceFingerprint === 'string' &&
      raw.sourceFingerprint.length > 0 &&
      typeof raw.baseSignature === 'string'
    )
  }
  const invalidSummaryIntentError = () =>
    appError(
      'ERR_VALIDATION',
      '本次写入缺少或携带无效的写入基线（论文、原文或摘要版本），没有写入。',
      '请重新读取当前摘要后再保存或确认覆盖；旧的无基线写入请求已停用。',
    )
  const requireSummaryDocument = async (
    root: string,
    id: string,
    expectedDocumentKey?: string,
  ): Promise<DocumentRef> => {
    let document: DocumentRef
    try {
      document = await readCurrentDocument(root, id, PARSER_VERSION)
    } catch (error) {
      if (expectedDocumentKey !== undefined || isAppError(error)) {
        throw documentChangedError('无法确认当前原始 PDF 的统一身份，本次没有写入摘要。')
      }
      throw error
    }
    assertSummaryRoot(root)
    if (expectedDocumentKey !== undefined && document.contentKey !== expectedDocumentKey) {
      throw documentChangedError()
    }
    return document
  }

  const storedAt = (file: string): ReturnType<typeof readStoredSummary> => {
    const content = readFileSync(file, 'utf8')
    const summary = storedSummaryFromContent(content)
    return { ...summary, signature: summarySignature(content) }
  }

  // L04: reuse the per-root importer (and its stat-validated PDF hash cache)
  // across imports in this connection instead of re-hashing every vault PDF
  // for each file of a batch. Keep only a few recent roots to stay bounded.
  const nativeImporters = new Map<string, ReturnType<typeof createNativeImporter>>()
  const nativeImporterFor = (root: string): ReturnType<typeof createNativeImporter> => {
    if (disposed) throw appError('ERR_NOT_FOUND', GATEWAY_DISPOSED_MESSAGE)
    let importer = nativeImporters.get(root)
    if (importer === undefined) {
      importer = createNativeImporter({ vaultRoot: root, http })
      if (nativeImporters.size >= 4) {
        const oldest = nativeImporters.keys().next().value
        if (oldest !== undefined) nativeImporters.delete(oldest)
      }
      nativeImporters.set(root, importer)
    }
    return importer
  }

  /** Queue a Vault-native import and bind its root when execution begins. */
  const ingestAndPublishNow = async (pdfPath: string): Promise<LibraryImportResult> => {
    // Import is now Vault-native: no legacy store write precedes this step.
    // The root is bound when the operation begins, before parsing/network I/O.
    const root = vaultState.vaultRoot
    const importer = nativeImporterFor(root)
    try {
      const result = await importer.importFile(pdfPath)
      diag('vault-native-import', { vaultRoot: root, id: result.record.id, status: result.status })
      return result
    } catch (error) {
      diag('vault-native-import-failed', {
        vaultRoot: root,
        message: error instanceof Error ? error.message : String(error),
      })
      if (isAppError(error)) throw error
      throw appError(
        'ERR_VAULT_PUBLISH',
        `导入到 Obsidian 失败：${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  // Serialize imports: two concurrent uploads of the same PDF must not fight
  // over id allocation / vault publication.
  let importChain: Promise<unknown> = Promise.resolve()
  const ingestAndPublish = (pdfPath: string): Promise<LibraryImportResult> => {
    const run = importChain.then(
      () => ingestAndPublishNow(pdfPath),
      () => ingestAndPublishNow(pdfPath),
    )
    importChain = run.catch(() => undefined)
    return run
  }

  const gatewayCore = {
    workspace,
    vault: guardGatewayMethods(
      {
        set: async (targetPath: string) => {
          const target = path.resolve(targetPath)
          const stat = await fs.stat(target).catch(() => undefined)
          if (stat === undefined || !stat.isDirectory()) {
            throw appError('ERR_VALIDATION', `vault 路径不是目录：${target}`)
          }
          // Validate the layout first: never persist a path we cannot write to.
          ensureVaultLayout(target)
          writeSettings(dataRoot, { vaultPath: target })
          vaultState = { vaultRoot: target, source: 'setting', candidates: vaultState.candidates }
          diag('vault-set', { vaultRoot: target })
          return vaultInfo()
        },
        scan: async () => scanVault(vaultState.vaultRoot),
        migrate: async () => {
          const result = migrateLegacyLibrary({
            dataRoot,
            vaultRoot: vaultState.vaultRoot,
          })
          diag('vault-migrate', {
            vaultRoot: vaultState.vaultRoot,
            created: result.created,
            skipped: result.skipped,
            failed: result.failed,
          })
          return result
        },
      },
      () => disposed,
    ),
    // Retained only as legacy wire shapes. They never open LibraryStore.
    list: async () => [],
    get: async (_id: string) => undefined,
    importFile: (pdfPath: string) => ingestAndPublish(pdfPath),
    importFolder: async (dir: string) => {
      const entries = await fs.readdir(dir, { withFileTypes: true })
      const pdfs = entries
        .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.pdf'))
        .map((entry) => path.join(dir, entry.name))
        .sort()
      const results: Array<{
        file: string
        status: 'created' | 'duplicate' | 'error'
        id?: string
        title?: string
        error?: string
      }> = []
      for (const pdf of pdfs) {
        try {
          const result = await ingestAndPublish(pdf)
          results.push({
            file: pdf,
            status: result.status,
            id: result.record.id,
            title: result.record.title,
          })
        } catch (error) {
          results.push({
            file: pdf,
            status: 'error',
            error: error instanceof Error ? error.message : String(error),
          })
        }
      }
      return results
    },
    uploadStart: async (name: string, size: number) => uploads.start(name, size),
    uploadChunk: async (uploadId: string, offset: number, base64: string) => {
      try {
        return uploads.append(uploadId, offset, base64)
      } catch (error) {
        // A rejected chunk is terminal for this attempt; drop its temp file
        // and session instead of leaving them for the 24h stale sweep.
        uploads.abort(uploadId)
        throw error
      }
    },
    uploadFinish: async (uploadId: string) => {
      let finished: ReturnType<typeof uploads.finish>
      try {
        finished = uploads.finish(uploadId)
      } catch (error) {
        // Incomplete/mismatched uploads still own their session and temp file.
        uploads.abort(uploadId)
        throw error
      }
      try {
        return await ingestAndPublish(finished.path)
      } finally {
        // `finish` has already removed the session before ingest; only the
        // temp file remains and is owned by this call.
        await fs.rm(finished.path, { force: true }).catch(() => undefined)
      }
    },
    uploadAbort: async (uploadId: string) => ({ aborted: uploads.abort(uploadId) }),
    updateMeta: async (_id: string, _patch: Record<string, unknown>) => {
      throw appError(
        'ERR_LEGACY_RPC_DISABLED',
        '旧论文库元数据写入入口已停用',
        '请在论文库“属性”页修改；它只写当前 Obsidian 笔记。',
      )
    },
    open: async (id: string) => {
      await healVaultPdf(id)
      const reader = vaultReader()
      if (!reader.has(id)) throw appError('ERR_NOT_FOUND', `当前知识库没有可阅读的论文：${id}`)
      return reader.open(id)
    },
    openPage: async (id: string, pageNumber: number, expectedDocumentKey?: string) => {
      await healVaultPdf(id)
      await assertExpectedDocument(id, expectedDocumentKey)
      const reader = vaultReader()
      if (!reader.has(id)) throw appError('ERR_NOT_FOUND', `当前知识库没有可阅读的论文：${id}`)
      const page = await reader.page(id, pageNumber)
      assertDocumentKey(page.document, expectedDocumentKey)
      return page
    },
    pdfChunk: async (id: string, offset: number, length: number, expectedDocumentKey?: string) => {
      await healVaultPdf(id)
      await assertExpectedDocument(id, expectedDocumentKey)
      const reader = vaultReader()
      if (!reader.has(id)) throw appError('ERR_NOT_FOUND', `当前知识库没有可阅读的论文：${id}`)
      const part = await reader.pdfChunk(id, offset, length)
      const after = await assertExpectedDocument(id, expectedDocumentKey)
      return expectedDocumentKey === undefined || after === undefined
        ? part
        : { ...part, documentKey: after.contentKey }
    },
    highlights: async (id: string, expectedDocumentKey?: string) => {
      await assertExpectedDocument(id, expectedDocumentKey)
      return workspace.highlights(id)
    },
    addHighlight: async (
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
    ) => {
      await assertExpectedDocument(id, expectedDocumentKey)
      return workspace.addHighlight(id, input)
    },
    removeHighlight: async (id: string, highlightId: string, expectedDocumentKey?: string) => {
      await assertExpectedDocument(id, expectedDocumentKey)
      return workspace.removeHighlight(id, highlightId)
    },
    prepareContext: async (id: string, expectedDocumentKey?: string) => {
      await healVaultPdf(id)
      const result = await prepareContext(vaultState.vaultRoot, id, vaultReader())
      assertDocumentKey(result.document, expectedDocumentKey)
      await assertExpectedDocument(id, expectedDocumentKey)
      diag('context-prepared', {
        id,
        pageCount: result.context.pageCount,
        chars: result.context.chars,
        cached: result.cached,
      })
      return summarizeContext(result.context, result.cached)
    },
    askPaper: async (id: string, question: ChatQuestion, expectedDocumentKey?: string) => {
      const activeLlm = getLlm()
      if (activeLlm === undefined) {
        throw appError('ERR_MODEL_TIMEOUT', '模型暂不可用：请先在 Interlinear 设置中检查模型与凭据')
      }
      await healVaultPdf(id)
      const prepared = await prepareContext(vaultState.vaultRoot, id, vaultReader())
      assertDocumentKey(prepared.document, expectedDocumentKey)
      await assertExpectedDocument(id, expectedDocumentKey)
      const answer = await askPaper(prepared.context, question, { llm: activeLlm })
      diag('chat-answered', {
        id,
        chars: answer.contextChars,
        citations: answer.citations.length,
      })
      return answer
    },
    startChat: async (id: string, question: ChatQuestion, expectedDocumentKey?: string) => {
      pruneChatJobs()
      const service = getLlmService()
      if (service === undefined) {
        throw appError('ERR_MODEL_TIMEOUT', '模型暂不可用：请先在 Interlinear 设置中检查模型与凭据')
      }
      await healVaultPdf(id)
      const prepared = await prepareContext(vaultState.vaultRoot, id, vaultReader())
      assertDocumentKey(prepared.document, expectedDocumentKey)
      await assertExpectedDocument(id, expectedDocumentKey)
      if (disposed) throw appError('ERR_NOT_FOUND', GATEWAY_DISPOSED_MESSAGE)
      const prompt = buildChatPrompt(prepared.context, question)
      const jobId = randomUUID()
      const quote = chatQuoteFromQuestion(question)
      const job: ChatRuntimeJob = {
        text: '',
        done: false,
        mode: prompt.mode,
        question: question.question,
        ...(quote === undefined ? {} : { quote }),
        paperId: id,
        ...(prepared.document === undefined ? {} : { documentKey: prepared.document.contentKey }),
        cancelled: false,
        controller: new AbortController(),
        createdAt: Date.now(),
        lastSeenAt: Date.now(),
      }
      chatJobs.set(jobId, job)
      void (async () => {
        try {
          const stream = service.stream({
            provider: mainProvider,
            model,
            sessionId: llmSessionId,
            ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
            messages: [{ role: 'user', content: [{ type: 'text', text: prompt.user }] }],
            system: prompt.system,
            temperature: prompt.mode === 'explain' ? 0.5 : 0.3,
            signal: job.controller.signal,
          })
          if (stream === undefined) throw new Error('llm.stream 不可用')
          // Only an explicit finish(kind: 'stop') with non-blank text proves a
          // complete answer. Silent EOF, truncation (`max-tokens`/`length`),
          // tool-calls, aborted/error and unknown finishes keep the partial
          // draft in `job.text` for display but never set `job.answer`.
          const text = await collectCompleteStreamText(stream, {
            onText: (next) => {
              job.text = next
            },
            isCancelled: () => job.cancelled || job.controller.signal.aborted,
          })
          const answer =
            prompt.mode === 'explain'
              ? finalizeExplainAnswer(prepared.context, text)
              : finalizeChatAnswer(prepared.context, text)
          if (answer.answer.trim().length === 0) {
            throw appError('ERR_MODEL_RESPONSE_INVALID', '模型返回为空')
          }
          job.answer = answer
          diag('chat-stream-done', {
            id,
            chars: text.length,
            citations: answer.citations.length,
          })
        } catch (error) {
          if (job.cancelled || job.controller.signal.aborted) {
            job.error = '已取消生成'
            job.errorCode = 'ERR_MODEL_TIMEOUT'
          } else {
            job.answer = undefined
            const mapped = modelErrorFromUnknown(error)
            job.error = mapped.message
            job.errorCode = mapped.code
            diag('chat-stream-error', { id, message: job.error })
          }
        } finally {
          job.done = true
          job.finishedAt = Date.now()
        }
      })()
      return { jobId }
    },
    pollChat: async (jobId: string) => {
      pruneChatJobs()
      const job = chatJobs.get(jobId)
      if (job === undefined) throw appError('ERR_NOT_FOUND', '问答任务不存在或已结束')
      job.lastSeenAt = Date.now()
      const status: ChatJobStatus = {
        text: job.text,
        done: job.done,
        mode: job.mode,
        ...(job.answer === undefined ? {} : { answer: job.answer }),
        ...(job.error === undefined ? {} : { error: job.error }),
        ...(job.errorCode === undefined ? {} : { errorCode: job.errorCode }),
      }
      return status
    },
    cancelChat: async (jobId: string) => {
      pruneChatJobs()
      const job = chatJobs.get(jobId)
      if (job === undefined) return { cancelled: false }
      if (!job.done) {
        job.cancelled = true
        job.error = '已取消生成'
        job.errorCode = 'ERR_MODEL_TIMEOUT'
        job.done = true
        job.finishedAt = Date.now()
        job.answer = undefined
        job.controller.abort()
      }
      return { cancelled: true }
    },
    getNoteMeta: async (id: string): Promise<NoteMeta> => {
      const paper = workspace.detail(id)
      return {
        id: paper.id,
        tags: paper.tags,
        status: paper.status,
        title: paper.title,
        authors: paper.authors,
        ...(paper.year === undefined ? {} : { year: paper.year }),
        ...(paper.venue === undefined ? {} : { venue: paper.venue }),
      }
    },
    setNoteMeta: async (id: string, patch: { tags?: string[]; status?: ReadingStatus }) => {
      const detail = workspace.detail(id)
      const delta: Array<
        | { op: 'add-tag' | 'remove-tag'; value: string }
        | {
            op: 'set-status'
            status: ReadingStatus
            resetLastPage?: boolean
            expectedStatus: ReadingStatus
            expectedLastPage: number | null
          }
      > = []
      if (patch.tags !== undefined) {
        for (const tag of detail.tags) {
          if (!patch.tags.includes(tag)) delta.push({ op: 'remove-tag', value: tag })
        }
        for (const tag of patch.tags) {
          if (!detail.tags.includes(tag)) delta.push({ op: 'add-tag', value: tag })
        }
      }
      if (patch.status !== undefined && patch.status !== detail.status) {
        delta.push({
          op: 'set-status',
          status: patch.status,
          expectedStatus: detail.status,
          expectedLastPage: detail.lastPage ?? null,
          ...(patch.status === '待读' && (detail.lastPage ?? 0) > 1 ? { resetLastPage: true } : {}),
        })
      }
      if (delta.length > 0) await workspace.updateProperties({ id, delta })
      const paper = workspace.detail(id)
      return {
        id: paper.id,
        tags: paper.tags,
        status: paper.status,
        title: paper.title,
        authors: paper.authors,
        ...(paper.year === undefined ? {} : { year: paper.year }),
        ...(paper.venue === undefined ? {} : { venue: paper.venue }),
      }
    },
    previewNote: async (id: string) => {
      return readFileSync(workspace.detail(id).notePath, 'utf8')
    },
    getSummary: async (id: string, expectedDocumentKey?: string) => {
      const root = vaultState.vaultRoot
      const selected = workspace.detail(id)
      const stored = storedAt(selected.notePath)
      try {
        const document = await requireSummaryDocument(root, id, expectedDocumentKey)
        return withSummaryIntent(root, id, document, stored)
      } catch (error) {
        if (expectedDocumentKey !== undefined) throw error
        if (isAppError(error) && error.code === 'ERR_DOCUMENT_CHANGED') return stored
        throw error
      }
    },
    generateSummary: async (id: string, expectedDocumentKey?: string) => {
      await assertExpectedDocument(id, expectedDocumentKey)
      const activeLlm = getLlm()
      if (activeLlm === undefined) {
        throw appError('ERR_MODEL_TIMEOUT', '模型暂不可用：请先在 Interlinear 设置中检查模型与凭据')
      }
      await healVaultPdf(id)
      const root = vaultState.vaultRoot
      const reader = createVaultReader(root)
      const prepared = await prepareContext(root, id, reader)
      assertDocumentKey(prepared.document, expectedDocumentKey)
      const generated = await generateSummary(prepared.context, activeLlm)
      // Never write a summary derived from old bytes if the PDF changed while
      // the model was generating it.
      if (expectedDocumentKey !== undefined) {
        const current = await assertExpectedDocument(id, expectedDocumentKey)
        if (current === undefined || current.contentKey !== prepared.document?.contentKey) {
          throw documentChangedError('原文已在生成摘要期间变化，本次摘要未写入笔记。')
        }
      } else if (prepared.document !== undefined) {
        let current: DocumentRef | undefined
        try {
          current = await identifyWith(reader, id)
        } catch {
          current = undefined
        }
        if (current === undefined || current.contentKey !== prepared.document.contentKey) {
          throw appError(
            'ERR_VALIDATION',
            '原始 PDF 在生成摘要期间已变化，本次摘要未写入笔记，请重试。',
            '请重新打开论文确认当前原文后再生成摘要。',
          )
        }
      }
      assertSummaryRoot(root)
      const stored = writeStoredSummary(root, id, generated.markdown, 'ai')
      const saved = storedAt(workspace.detail(id).notePath)
      const withIntent =
        prepared.document === undefined
          ? saved
          : withSummaryIntent(root, id, prepared.document, saved)
      const notice = (generated as { notice?: string }).notice
      diag('summary-generated', {
        id,
        chars: generated.markdown.length,
        ...(notice === undefined ? {} : { notice }),
      })
      return notice === undefined ? withIntent : { ...withIntent, notice }
    },
    saveSummary: async (id: string, markdown: string, expectedDocumentKey?: string) => {
      const root = vaultState.vaultRoot
      const document = await requireSummaryDocument(root, id, expectedDocumentKey)
      assertSummaryRoot(root)
      writeStoredSummary(root, id, markdown, 'edited')
      return withSummaryIntent(root, id, document, storedAt(workspace.detail(id).notePath))
    },
    saveAiExcerpt: async (
      id: string,
      input: {
        question: string
        answer: string
        mode?: 'explain' | 'evidence'
        citations?: ChatAnswer['citations']
        savedAt: string
      },
      expectedDocumentKey?: string,
    ) => {
      pruneChatJobs()
      let currentDocument: DocumentRef
      if (expectedDocumentKey === undefined) {
        currentDocument = await identifyVaultDocument(id)
      } else {
        const current = await assertExpectedDocument(id, expectedDocumentKey)
        if (current === undefined) throw documentChangedError()
        currentDocument = current
      }
      const answer = input.answer.trim()
      const matching = [...chatJobs.values()].filter(
        (job) =>
          job.paperId === id &&
          job.done &&
          !job.cancelled &&
          job.error === undefined &&
          job.answer?.answer.trim() === answer &&
          (input.mode === undefined || job.mode === input.mode) &&
          savedQuestionMatchesJob(input.question, job),
      )
      if (answer.length === 0 || matching.length === 0) {
        throw appError(
          'ERR_VALIDATION',
          '只能保存当前论文已经完整完成、且问题、引用与模式一致的问答；未完成、失败或错配的内容没有写入笔记',
        )
      }
      // AI excerpts are citations of one concrete PDF content. Refuse to write
      // an answer from old bytes after the paper was replaced/rebound.
      const completed = matching.some(
        (job) => job.documentKey !== undefined && job.documentKey === currentDocument.contentKey,
      )
      if (!completed) {
        throw appError(
          'ERR_VALIDATION',
          '原文 PDF 已变化，这条回答基于旧的 PDF，未写入笔记。',
          '请重新基于当前 PDF 提问并等待回答完成后，再保存 AI 摘录。',
        )
      }
      const result = workspace.saveAiExcerpt(id, {
        question: input.question,
        answer: input.answer,
        ...(input.mode === undefined ? {} : { mode: input.mode }),
        ...(input.citations === undefined ? {} : { citations: input.citations }),
        savedAt: input.savedAt.slice(0, 10),
      })
      diag('ai-excerpt-saved', { id, created: result.created })
      return result
    },
    generateSummaryDraft: async (
      id: string,
      expectedDocumentKey?: string,
    ): Promise<SummaryDraft> => {
      const root = vaultState.vaultRoot
      const initialDocument = await requireSummaryDocument(root, id, expectedDocumentKey)
      assertSummaryRoot(root)
      // Bind the vault before any await. A draft is only memory: generating it
      // must not change the note, title, summary marker, or backups.
      const selected = workspace.detail(id)
      if (!selected.pdfAvailable || selected.pdfPath === undefined) {
        throw appError(
          'ERR_FILE_MISSING',
          '找不到这篇论文的 PDF，无法生成摘要',
          '请先重新关联 PDF。',
        )
      }
      const activeLlm = getLlm()
      if (activeLlm === undefined) {
        throw appError('ERR_MODEL_TIMEOUT', '模型暂不可用：请先在 Interlinear 设置中检查模型与凭据')
      }
      const noteFile = selected.notePath
      const baseSignature = summarySignature(readFileSync(noteFile, 'utf8'))
      const reader = createVaultReader(root)
      const prepared = await prepareContext(root, id, reader)
      if (prepared.document === undefined) {
        throw documentChangedError('无法确认当前原始 PDF 的内容身份，摘要未生成。')
      }
      if (
        prepared.document.contentKey !== initialDocument.contentKey ||
        prepared.document.contentSha256 !== initialDocument.contentSha256
      ) {
        throw documentChangedError('原始 PDF 在准备摘要期间已变化，本次草稿未生成。')
      }
      const sourceFingerprint = prepared.document.contentSha256
      const documentKey = prepared.document.contentKey
      const generated = await generateSummary(prepared.context, activeLlm)
      assertSummaryRoot(root)
      const currentAfterModel = await requireSummaryDocument(root, id, expectedDocumentKey)
      if (
        currentAfterModel.contentKey !== documentKey ||
        currentAfterModel.contentSha256 !== sourceFingerprint
      ) {
        throw documentChangedError('原文在生成摘要期间已变化，本次草稿未生成。')
      }
      if (disposed) throw appError('ERR_NOT_FOUND', GATEWAY_DISPOSED_MESSAGE)
      const draftId = randomUUID()
      const notice = (generated as { notice?: string }).notice
      const writeIntent = makeSummaryIntent(root, id, currentAfterModel, baseSignature)
      summaryDrafts.set(draftId, {
        root,
        id,
        markdown: generated.markdown,
        ...(notice === undefined ? {} : { notice }),
        baseSignature,
        sourceFingerprint,
        documentKey,
      })
      diag('summary-drafted', { id, chars: generated.markdown.length })
      return {
        draftId,
        markdown: generated.markdown,
        ...(notice === undefined ? {} : { notice }),
        writeIntent,
      }
    },
    commitSummaryDraft: async (
      id: string,
      draftId: string,
      override = false,
      expectedDocumentKey?: string,
      writeIntent?: SummaryWriteIntent,
    ): Promise<SummaryWriteResult> => {
      const draft = summaryDrafts.get(draftId)
      if (draft === undefined || draft.id !== id) {
        throw appError('ERR_NOT_FOUND', '摘要草稿已不存在，请重新生成')
      }
      if (vaultState.vaultRoot !== draft.root) {
        throw documentChangedError('草稿属于原来的知识库，当前知识库已切换，草稿未写入。')
      }
      const root = draft.root
      if (writeIntent === undefined || !isSummaryWriteIntent(writeIntent)) {
        throw invalidSummaryIntentError()
      }
      const currentDocument = await requireSummaryDocument(root, id, expectedDocumentKey)
      if (
        currentDocument.contentKey !== draft.documentKey ||
        currentDocument.contentSha256 !== draft.sourceFingerprint
      ) {
        throw documentChangedError('原文已变化，这份 AI 摘要草稿基于旧版本，不能写入。')
      }
      if (writeIntent.paperId !== id) throw invalidSummaryIntentError()
      if (
        writeIntent.vaultRoot !== root ||
        writeIntent.documentKey !== currentDocument.contentKey ||
        writeIntent.sourceFingerprint !== currentDocument.contentSha256
      ) {
        throw documentChangedError('写入目标已变化，这份 AI 摘要草稿没有写入。')
      }
      if (!override && writeIntent.baseSignature !== draft.baseSignature) {
        throw invalidSummaryIntentError()
      }
      assertSummaryRoot(root)
      const selected = workspace.detail(id)
      const current = storedAt(selected.notePath)
      const currentSignature = current.signature ?? ''
      const summaryChanged = currentSignature !== draft.baseSignature
      if (!override && summaryChanged) {
        return summaryConflict(root, id, currentDocument, current, draft.markdown, {
          summaryChanged: true,
          sourceChanged: false,
        })
      }
      if (override) {
        if (currentSignature !== writeIntent.baseSignature) {
          const freshDocument = await requireSummaryDocument(root, id, expectedDocumentKey)
          if (
            freshDocument.contentKey !== draft.documentKey ||
            freshDocument.contentSha256 !== draft.sourceFingerprint
          ) {
            throw documentChangedError('原文已变化，这份 AI 摘要草稿基于旧版本，不能写入。')
          }
          return summaryConflict(
            root,
            id,
            freshDocument,
            storedAt(selected.notePath),
            draft.markdown,
            { summaryChanged: true, sourceChanged: false },
          )
        }
      }
      const expected = override ? writeIntent.baseSignature : draft.baseSignature
      assertSummaryRoot(root)
      try {
        updateNoteRawFile(selected.notePath, (content) => {
          if (vaultState.vaultRoot !== root) {
            throw documentChangedError('知识库已切换，这份 AI 摘要草稿没有写入。')
          }
          if (summarySignature(content) !== expected) {
            throw appError(
              'ERR_INTERNAL',
              '摘要刚刚又被其他程序修改，本次没有写入',
              '请重新查看当前摘要后再决定。',
            )
          }
          return replaceSummaryContent(content, draft.markdown, 'ai')
        })
      } catch (error) {
        if (isAppError(error) && error.message.includes('刚刚又被')) {
          const freshDocument = await requireSummaryDocument(root, id, expectedDocumentKey)
          if (
            freshDocument.contentKey !== draft.documentKey ||
            freshDocument.contentSha256 !== draft.sourceFingerprint
          ) {
            throw documentChangedError('原文已变化，这份 AI 摘要草稿基于旧版本，不能写入。')
          }
          return summaryConflict(
            root,
            id,
            freshDocument,
            storedAt(selected.notePath),
            draft.markdown,
            { summaryChanged: true, sourceChanged: false },
          )
        }
        throw error
      }
      assertSummaryRoot(root)
      summaryDrafts.delete(draftId)
      const saved = storedAt(selected.notePath)
      return {
        status: 'saved',
        summary: withSummaryIntent(root, id, currentDocument, saved),
      }
    },
    saveSummaryEdit: async (
      id: string,
      markdown: string,
      baseSignature: string,
      override = false,
      expectedDocumentKey?: string,
      writeIntent?: SummaryWriteIntent,
    ): Promise<SummaryWriteResult> => {
      const root = vaultState.vaultRoot
      if (writeIntent === undefined || !isSummaryWriteIntent(writeIntent)) {
        throw invalidSummaryIntentError()
      }
      const currentDocument = await requireSummaryDocument(root, id, expectedDocumentKey)
      if (writeIntent.paperId !== id) throw invalidSummaryIntentError()
      if (
        writeIntent.vaultRoot !== root ||
        writeIntent.documentKey !== currentDocument.contentKey ||
        writeIntent.sourceFingerprint !== currentDocument.contentSha256
      ) {
        throw documentChangedError('写入目标已变化，本次摘要没有写入。')
      }
      assertSummaryRoot(root)
      const selected = workspace.detail(id)
      const current = storedAt(selected.notePath)
      const currentSignature = current.signature ?? ''
      if (writeIntent.baseSignature !== baseSignature) throw invalidSummaryIntentError()
      if (currentSignature !== writeIntent.baseSignature) {
        const freshDocument = await requireSummaryDocument(root, id, expectedDocumentKey)
        return summaryConflict(root, id, freshDocument, storedAt(selected.notePath), markdown, {
          summaryChanged: true,
          sourceChanged: false,
        })
      }
      const expected = writeIntent.baseSignature
      assertSummaryRoot(root)
      try {
        updateNoteRawFile(selected.notePath, (content) => {
          if (vaultState.vaultRoot !== root) {
            throw documentChangedError('知识库已切换，本次摘要没有写入。')
          }
          if (summarySignature(content) !== expected) {
            throw appError(
              'ERR_INTERNAL',
              '摘要刚刚又被其他程序修改，本次没有写入',
              '请重新查看当前摘要后再决定。',
            )
          }
          return replaceSummaryContent(content, markdown, 'edited')
        })
      } catch (error) {
        if (isAppError(error) && error.message.includes('刚刚又被')) {
          const freshDocument = await requireSummaryDocument(root, id, expectedDocumentKey)
          return summaryConflict(root, id, freshDocument, storedAt(selected.notePath), markdown, {
            summaryChanged: true,
            sourceChanged: false,
          })
        }
        throw error
      }
      assertSummaryRoot(root)
      const saved = storedAt(selected.notePath)
      return { status: 'saved', summary: withSummaryIntent(root, id, currentDocument, saved) }
    },
    getLastPage: async (id: string) => {
      try {
        return workspace.detail(id).lastPage ?? null
      } catch {
        return null
      }
    },
    setLastPage: async (
      id: string,
      page: number,
      expectedDocumentKey?: string,
      progress?: {
        expectedStatus?: ReadingStatus
        expectedLastPage?: number | null
        hasExpectedLastPage?: boolean
      },
    ) => {
      const root = vaultState.vaultRoot
      await assertExpectedDocument(id, expectedDocumentKey)
      if (vaultState.vaultRoot !== root) {
        throw documentChangedError('知识库已切换，本次阅读进度没有保存。')
      }
      // Store only the page. Effective "在读" is derived on read, so older
      // 待读 notes promote visually without overwriting a concurrent 已读 mark.
      const savedPage = workspace.recordReadingPosition(id, page, progress ?? {})
      return { status: 'saved' as const, page: savedPage, detail: workspace.detail(id) }
    },
    searchPaper: async (
      id: string,
      query: string,
      expectedDocumentKey?: string,
    ): Promise<Array<SearchHit & { documentKey?: string }>> => {
      await assertExpectedDocument(id, expectedDocumentKey)
      const prepared = await prepareContext(vaultState.vaultRoot, id, vaultReader())
      assertDocumentKey(prepared.document, expectedDocumentKey)
      const hits = searchContext(prepared.context, query)
      if (expectedDocumentKey === undefined) return hits
      const after = await assertExpectedDocument(id, expectedDocumentKey)
      const documentKey = after?.contentKey ?? expectedDocumentKey
      return hits.map((hit) => ({ ...hit, documentKey }))
    },
    translate: (
      input: { text: string; context?: string; paperId?: string; requestId?: string },
      options?: { signal?: AbortSignal },
    ) => translationTools.translate(input, options),
    translateInline: (
      id: string,
      request: InlineTranslationRequest,
      options: { signal?: AbortSignal } = {},
    ) =>
      runPageAttempt(request, options.signal, async (requestId, emit, startedAt) => {
        const diagOn = diagnosticsEnabled()
        const extra = {
          ...(requestId === undefined ? {} : { requestId }),
          ...(startedAt === undefined ? {} : { diagnosticStartedAt: startedAt }),
        }
        const resolveStartedAt = diagOn ? Date.now() : 0
        const paper = await resolveInlinePaper(id)
        if (diagOn)
          emit({ stage: 'resolve', attempt: 1, durationMs: Date.now() - resolveStartedAt })
        const briefStartedAt = diagOn ? Date.now() : 0
        const cachedBrief = await loadInlineCachedBrief(paper, id)
        const hotStatus: TranslationBriefStatus = cachedBrief === undefined ? 'missing' : 'ready'
        if (diagOn) {
          emit({
            stage: 'brief',
            attempt: 1,
            status: hotStatus,
            cacheHit: cachedBrief !== undefined,
            durationMs: Date.now() - briefStartedAt,
          })
        }
        // T07: a complete cache hit never waits for brief generation or a model.
        if (request.force !== true) {
          try {
            const hot = await translateInlineUnits(
              paper.root,
              { id, title: paper.title },
              request.page,
              request.units,
              {
                model: translationModel,
                ...(cachedBrief === undefined ? {} : { brief: cachedBrief }),
                document: paper.document,
                briefStatus: hotStatus,
                ...(request.context === undefined ? {} : { context: request.context }),
                ...extra,
                ...(options.signal === undefined ? {} : { signal: options.signal }),
              },
            )
            if (hot.missingIds.length === 0) return hot
          } catch {
            // Cache miss/partial hit; continue with the normal staged path.
          }
        }
        const prepareStartedAt = diagOn ? Date.now() : 0
        const resolved = await resolveInlineBrief(paper, id, cachedBrief, options.signal)
        if (diagOn && cachedBrief === undefined) {
          emit({
            stage: 'brief',
            attempt: 1,
            status: resolved.briefStatus,
            cacheHit: false,
            durationMs: Date.now() - prepareStartedAt,
          })
        }
        return translateInlineUnits(
          paper.root,
          { id, title: paper.title },
          request.page,
          request.units,
          {
            ...(paper.activeLlm === undefined ? {} : { llm: paper.activeLlm }),
            ...(resolved.brief === undefined ? {} : { brief: resolved.brief }),
            document: paper.document,
            briefStatus: resolved.briefStatus,
            ...(request.context === undefined ? {} : { context: request.context }),
            model: translationModel,
            ...(request.force === true ? { force: true } : {}),
            ...extra,
            ...(options.signal === undefined ? {} : { signal: options.signal }),
          },
        )
      }),
    translateInlineAttempt: (
      id: string,
      request: InlineTranslationRequest,
      options: { signal?: AbortSignal } = {},
    ): Promise<InlineTranslationAttemptResult> =>
      runPageAttempt(request, options.signal, async (requestId, emit, startedAt) => {
        const waitingOptIn = request.acceptWaitingPhases === true
        const waitingAck =
          waitingOptIn &&
          (request.acknowledgedWaitingPhase === 'cache' ||
            request.acknowledgedWaitingPhase === 'brief' ||
            request.acknowledgedWaitingPhase === 'first-batch')
            ? request.acknowledgedWaitingPhase
            : undefined
        const waitingResult = (
          phase: InlineTranslationWaitingPhase,
        ): InlineTranslationAttemptResult => ({
          page: request.page,
          units: [],
          missingIds: request.units.map((unit) => unit.id),
          cached: false,
          rejected: [],
          waitingPhase: phase,
        })
        // T03 opt-in: let the client paint the cache phase before any paper
        // resolution, brief lookup or model work starts. Legacy clients omit
        // acceptWaitingPhases and never receive synthetic waiting replies.
        if (waitingOptIn && waitingAck === undefined) return waitingResult('cache')
        const diagOn = diagnosticsEnabled()
        const extra = {
          ...(requestId === undefined ? {} : { requestId }),
          ...(startedAt === undefined ? {} : { diagnosticStartedAt: startedAt }),
        }
        const resolveStartedAt = diagOn ? Date.now() : 0
        const paper = await resolveInlinePaper(id)
        if (diagOn)
          emit({ stage: 'resolve', attempt: 1, durationMs: Date.now() - resolveStartedAt })
        if (waitingOptIn && (waitingAck === 'cache' || waitingAck === 'brief')) {
          // A new handshake phase invalidates any unconsumed outcome from a
          // cancelled predecessor on this same paper.
          clearInlineBriefOutcome(paper, id)
        }
        const briefContinuation =
          waitingOptIn && waitingAck === 'first-batch'
            ? takeInlineBriefOutcome(paper, id)
            : undefined
        let cachedBrief: TranslationBrief | undefined
        let hotStatus: TranslationBriefStatus
        if (briefContinuation !== undefined || (waitingOptIn && waitingAck === 'brief')) {
          // ack `brief`: the cache was already inspected by ack `cache`; go
          // straight to brief preparation without another cache read/hot probe.
          // ack `first-batch`: reuse the exact result (including explicit
          // failure) already resolved by ack `brief`; no second brief-cache
          // read, hot probe, preparation/cooldown check or duplicate diagnostic.
          cachedBrief = briefContinuation?.brief
          hotStatus = briefContinuation?.briefStatus ?? 'missing'
        } else {
          const briefStartedAt = diagOn ? Date.now() : 0
          cachedBrief = await loadInlineCachedBrief(paper, id)
          hotStatus = cachedBrief === undefined ? 'missing' : 'ready'
          if (diagOn) {
            emit({
              stage: 'brief',
              attempt: 1,
              status: hotStatus,
              cacheHit: cachedBrief !== undefined,
              durationMs: Date.now() - briefStartedAt,
            })
          }
          // T07: serve a complete cached page (with its cached brief if present)
          // before `preparePaperBrief` can reach the model. For newer clients
          // that opt in with acceptDeferredPartial, a partial cache hit is also
          // returned now (pendingIds); older clients keep the settled full reply.
          if (request.force !== true) {
            try {
              const hot = await translateInlineAttempt(
                paper.root,
                { id, title: paper.title },
                request.page,
                request.units,
                {
                  model: translationModel,
                  ...(cachedBrief === undefined ? {} : { brief: cachedBrief }),
                  document: paper.document,
                  briefStatus: hotStatus,
                  ...(request.context === undefined ? {} : { context: request.context }),
                  deferPartial: request.acceptDeferredPartial === true,
                  ...extra,
                  ...(options.signal === undefined ? {} : { signal: options.signal }),
                },
              )
              if (hot.missingIds.length === 0 || (hot.pendingIds?.length ?? 0) > 0) return hot
            } catch {
              // Cache miss/partial hit; continue with the normal staged path.
            }
          }
        }
        const prepareStartedAt = diagOn ? Date.now() : 0
        if (waitingOptIn && waitingAck === 'cache' && paper.activeLlm !== undefined) {
          return waitingResult(cachedBrief === undefined ? 'brief' : 'first-batch')
        }
        if (waitingOptIn && waitingAck === 'brief') {
          const resolved = await resolveInlineBrief(paper, id, cachedBrief, options.signal)
          if (diagOn && cachedBrief === undefined) {
            emit({
              stage: 'brief',
              attempt: 1,
              status: resolved.briefStatus,
              cacheHit: false,
              durationMs: Date.now() - prepareStartedAt,
            })
          }
          if (options.signal?.aborted === true) {
            throw appError('ERR_MODEL_TIMEOUT', '翻译请求已取消，已保留通过的段落')
          }
          if (resolved.briefStatus === 'ready' && resolved.brief !== undefined) {
            const captured = snapshotPaperBriefCache(
              paper.root,
              { id, title: paper.title },
              translationModel,
              paper.document.contentKey,
            )
            // Only a real, safely captured regular cache file may back a
            // short-lived ready outcome. `not-backed-by-disk` (in-memory/custom
            // or disappeared file) and `capture-failed` fall through to normal
            // disk reading/preparation on first-batch instead of reusing an
            // unvalidated ready value.
            if (captured.status === 'ok') {
              rememberInlineBriefOutcome(paper, id, {
                brief: resolved.brief,
                briefStatus: 'ready',
                cacheSnapshot: captured.snapshot,
              })
            }
          } else if (
            resolved.briefStatus === 'failed' &&
            paperBriefFailureCoolingDown(
              paper.root,
              id,
              translationModel,
              paper.document.contentKey,
            )
          ) {
            rememberInlineBriefOutcome(paper, id, {
              brief: undefined,
              briefStatus: 'failed',
            })
          }
          return waitingResult('first-batch')
        }
        const resolved =
          briefContinuation !== undefined
            ? {
                brief: briefContinuation.brief,
                briefStatus: briefContinuation.briefStatus,
              }
            : await resolveInlineBrief(paper, id, cachedBrief, options.signal)
        if (briefContinuation === undefined && diagOn && cachedBrief === undefined) {
          emit({
            stage: 'brief',
            attempt: 1,
            status: resolved.briefStatus,
            cacheHit: false,
            durationMs: Date.now() - prepareStartedAt,
          })
        }
        return translateInlineAttempt(
          paper.root,
          { id, title: paper.title },
          request.page,
          request.units,
          {
            ...(paper.activeLlm === undefined ? {} : { llm: paper.activeLlm }),
            ...(resolved.brief === undefined ? {} : { brief: resolved.brief }),
            document: paper.document,
            briefStatus: resolved.briefStatus,
            ...(request.context === undefined ? {} : { context: request.context }),
            model: translationModel,
            ...(request.force === true ? { force: true } : {}),
            deferPartial: request.acceptDeferredPartial === true,
            ...extra,
            ...(options.signal === undefined ? {} : { signal: options.signal }),
          },
        )
      }),
    translateInlineRepair: (
      request: InlineTranslationRepairRequest,
      options: { signal?: AbortSignal } = {},
    ): Promise<InlineTranslationRepairResult> =>
      runRepairAttempt(request, options.signal, (requestId, startedAt) =>
        repairInlineTranslation(request.repairToken, {
          vaultRoot: vaultState.vaultRoot,
          model: translationModel,
          ...(request.id === undefined ? {} : { id: request.id }),
          ...(request.page === undefined ? {} : { page: request.page }),
          ...(requestId === undefined ? {} : { requestId }),
          ...(startedAt === undefined ? {} : { diagnosticStartedAt: startedAt }),
          ...(options.signal === undefined ? {} : { signal: options.signal }),
        }),
      ),
    lookup: (
      input: { term: string; context?: string; localOnly?: boolean; requestId?: string },
      options?: { signal?: AbortSignal },
    ) => translationTools.lookup(input, options),
  }

  const disposeGateway = (): void => {
    if (disposed) return
    disposed = true
    for (const job of chatJobs.values()) {
      job.cancelled = true
      job.controller.abort()
    }
    chatJobs.clear()
    inlineBriefOutcomes.clear()
    summaryDrafts.clear()
    nativeImporters.clear()
    workspace.dispose()
    selectionCache = createMemoryCache()
  }
  return {
    ...guardGatewayMethods(gatewayCore, () => disposed),
    vaultLocation: () => ({ root: vaultState.vaultRoot, source: vaultState.source }),
    dispose: disposeGateway,
  }
}

/**
 * Host half entry point: registers the package-private RPC channel with the
 * library backend behind it. Endpoint list lives in shared/rpc.ts.
 */
export function apply(ctx: PluginContext, config: HostConfig = {}): void {
  const resolved = resolveHostConfig(config)
  const gateway = createGateway(ctx, {
    ...resolved,
    ...(config.vaultPath === undefined ? {} : { vaultPath: config.vaultPath }),
  })
  const modelCredentials = createModelCredentialManager({
    getCredentials: () => {
      try {
        return ctx.get('credentials') as unknown as CredentialsServiceLike | undefined
      } catch {
        return undefined
      }
    },
    model: resolved.model,
    activeProvider: resolved.modelProvider ?? DEFAULT_PROVIDER,
  })
  const preferences = createPreferencesGateway(resolved.dataRoot)
  const runtimeConfig = createRuntimeConfigGateway({
    version: PLUGIN_VERSION,
    provider: resolved.modelProvider ?? DEFAULT_PROVIDER,
    dataRoot: resolved.dataRoot,
    model: resolved.model,
    ...(resolved.reasoningEffort === undefined
      ? {}
      : { reasoningEffort: resolved.reasoningEffort }),
    translationProvider: resolved.translationProvider ?? DEFAULT_PROVIDER,
    translationModel: resolved.translationModel ?? resolved.model,
    ...(resolved.translationReasoningEffort === undefined
      ? {}
      : { translationReasoningEffort: resolved.translationReasoningEffort }),
    ...(config.modelProvider?.trim() ? { configuredProvider: config.modelProvider.trim() } : {}),
    ...(config.model?.trim() ? { configuredModel: config.model.trim() } : {}),
    ...(config.reasoningEffort?.trim()
      ? { configuredReasoningEffort: config.reasoningEffort.trim() }
      : {}),
    ...(config.translationProvider?.trim()
      ? { configuredTranslationProvider: config.translationProvider.trim() }
      : {}),
    ...(config.translationModel?.trim()
      ? { configuredTranslationModel: config.translationModel.trim() }
      : {}),
    ...(config.translationReasoningEffort?.trim()
      ? {
          configuredTranslationReasoningEffort: config.translationReasoningEffort.trim(),
        }
      : {}),
    ...(resolved.vaultPath === undefined ? {} : { configuredVaultPath: resolved.vaultPath }),
    getVaultLocation: () => gateway.vaultLocation(),
    getVaultOptions: () => {
      const saved = readSettings(resolved.dataRoot).vaultPath
      return {
        candidates: readObsidianVaults()
          .filter((entry) => existsSync(entry.path))
          .map((entry) => ({ path: entry.path, open: entry.open })),
        fallbackRoot: fallbackVaultRoot(),
        ...(typeof saved === 'string' && saved.length > 0 ? { savedVaultPath: saved } : {}),
      }
    },
    getLlmCatalog: () => {
      try {
        return ctx.get('llm') as unknown as ModelCatalogLlmLike | undefined
      } catch {
        return undefined
      }
    },
    getEditor: () => {
      try {
        return ctx.get('configEditor') as ConfigEditorLike | undefined
      } catch {
        return undefined
      }
    },
    getEntry: () => ctx.fiber?.entry,
  })
  const handler = createRpcHandler({
    version: PLUGIN_VERSION,
    ...resolved,
    modelCredentials,
    preferences,
    runtimeConfig,
    library: gateway,
    vault: gateway.vault,
    workspace: gateway.workspace,
  })

  const register = (
    connection: ConnectionService | undefined,
    source: string,
  ): (() => void) | undefined => {
    const handle = connection?.rpc?.handle
    diag('register-attempt', {
      source,
      hasConnection: connection !== undefined,
      hasHandle: typeof handle === 'function',
    })
    if (typeof handle !== 'function') return undefined
    const dispose = handle(RPC_CHANNEL, handler)
    diag('register-done', {
      channel: RPC_CHANNEL,
      endpoints: 'ping, settings.get, library.list/get/import',
    })
    ctx.logger?.info?.('[research-desk] Host RPC ready', { channel: RPC_CHANNEL })
    return () => {
      void dispose()
    }
  }

  configureDiagnostics(resolved.dataRoot)
  diag('apply-start', { dataRoot: resolved.dataRoot, version: PLUGIN_VERSION })
  diag('runtime-versions', {
    electron: process.versions.electron ?? null,
    node: process.versions.node,
    chrome: process.versions.chrome ?? null,
  })

  ctx.effect?.(() => {
    diag('effect-run', {})
    let cleanup: (() => void) | undefined
    // Same pattern as dsh-mnemon: runtime injection of the web-bound connection
    // carrier, then `extend({ webServer })` so the RPC registry can mount routes.
    try {
      ctx.inject(['connection', 'webServer'], (scoped) => {
        const anyScoped = scoped as unknown as {
          connection?: ConnectionService
          webServer?: unknown
          extend?: (properties: Record<string, unknown>) => Record<string, unknown>
        }
        diag('inject-scope', {
          hasConnection: anyScoped.connection !== undefined,
          hasWebServer: anyScoped.webServer !== undefined,
          hasExtend: typeof anyScoped.extend === 'function',
        })
        let carrier: ConnectionService | undefined = anyScoped.connection
        try {
          if (typeof anyScoped.extend === 'function' && anyScoped.webServer !== undefined) {
            const extended = anyScoped.extend({ webServer: anyScoped.webServer })
            const extendedConnection = extended.connection as ConnectionService | undefined
            if (extendedConnection !== undefined) carrier = extendedConnection
            diag('inject-extended', { usedExtended: extendedConnection !== undefined })
          }
        } catch (error) {
          diag('extend-error', { message: error instanceof Error ? error.message : String(error) })
        }
        try {
          cleanup = register(carrier, 'inject:extended')
        } catch (error) {
          diag('register-error', {
            message: error instanceof Error ? error.message : String(error),
          })
        }
        return () => {
          cleanup?.()
        }
      })
    } catch (error) {
      diag('inject-error', { message: error instanceof Error ? error.message : String(error) })
    }
    return () => {
      cleanup?.()
      cleanup = undefined
      gateway.dispose()
    }
  }, 'research-desk:rpc')
}
