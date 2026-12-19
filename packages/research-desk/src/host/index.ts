import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { appError, isAppError } from '../shared/errors.js'
import { type LibraryImportResult, RPC_CHANNEL } from '../shared/rpc.js'
import type {
  ChatAnswer,
  ChatJobStatus,
  ChatMode,
  ChatQuestion,
  LibraryQuery,
  NoteMeta,
  ReadingStatus,
} from '../shared/vault.js'
import { effectiveReadingStatus } from '../shared/vault.js'
import { PLUGIN_VERSION } from '../shared/version.js'
import { type HostConfig, type ResolvedHostConfig, resolveHostConfig } from './config.js'
import { configureDiagnostics, diag } from './diagnostics.js'
import type { HttpClient } from './ingest/metadata.js'
import { ingestPdfFile } from './ingest/paper.js'
import { createDshLlmPort, type DshLlmService } from './llm/dsh-adapter.js'
import { type ConnectionRpcHandler, createRpcHandler } from './rpc.js'
import { createPaperService } from './services/paper-service.js'
import { LibraryStore } from './store/library.js'
import {
  getTranslationSummary,
  type TranslatePageOptions,
  translatePaperPage,
} from './translate/paper.js'
import {
  askPaper,
  buildChatPrompt,
  finalizeChatAnswer,
  finalizeExplainAnswer,
} from './vault/chat.js'
import {
  ensureVaultLayout,
  noteFilePath,
  pdfFilePath,
  resolveVault,
  writeSettings,
} from './vault/config.js'
import { prepareContext, summarizeContext } from './vault/context.js'
import { addHighlight, listHighlights, removeHighlight } from './vault/highlight.js'
import { buildVaultInfo, scanVault } from './vault/index-store.js'
import { collectLibraryItems, queryLibrary } from './vault/library.js'
import { migrateLegacyLibrary } from './vault/migrate.js'
import { parseNote, updateNoteFile } from './vault/note.js'
import { ensureVaultPdf, publishImportedPaper } from './vault/publish.js'
import { createVaultReader } from './vault/reader.js'
import { searchContext } from './vault/search.js'
import { generateSummary, readStoredSummary, writeStoredSummary } from './vault/summary.js'
import { UploadStore } from './vault/upload.js'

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

type Disposer = () => void | Promise<void>

export interface PluginContext {
  get(name: string): unknown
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
  const store = new LibraryStore({ root: dataRoot })
  const http = createHttpClient()
  let llm: ReturnType<typeof createDshLlmPort> | undefined
  let llmService: DshLlmService | undefined
  let llmModel = ''
  const provider = 'deepseek-account'
  const model = config.model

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
        diag('llm-port-ready', { provider, model })
      }
    } catch (error) {
      diag('llm-port-error', { message: error instanceof Error ? error.message : String(error) })
    }
    return llmService
  }
  const getLlm = (): ReturnType<typeof createDshLlmPort> | undefined => {
    const service = getLlmService()
    if (service === undefined) return undefined
    if (llm === undefined || llmModel !== model) {
      llm = createDshLlmPort({ llm: service, provider, model })
      llmModel = model
    }
    return llm
  }
  getLlmService()
  // Selection translation / lookup fallback must resolve the model lazily too:
  // previously this passed the not-yet-created `llm` variable (always undefined
  // after the lazy adapter refactor), so even words the offline dictionary did
  // not cover failed with "模型服务不可用".
  const paper = createPaperService({ store, getLlm })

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
  const uploads = new UploadStore(path.join(dataRoot, '.cache', 'uploads'))

  /**
   * Older imports recorded the store-relative `pdfPath` in frontmatter but the
   * PDF was never copied into the vault. Copy it on first use so existing
   * papers become readable without a manual repair step.
   */
  const healVaultPdf = async (id: string): Promise<void> => {
    if (!vaultReader().has(id)) return
    if (existsSync(pdfFilePath(vaultState.vaultRoot, id))) return
    const record = await paper.get(id)
    const copied = ensureVaultPdf(vaultState.vaultRoot, id, [
      record?.pdfPath === undefined ? undefined : store.absolute(record.pdfPath),
    ])
    diag('vault-pdf-healed', { id, copied: copied !== undefined })
  }

  // Streaming chat jobs (polled by the client; removed once finished).
  const chatJobs = new Map<
    string,
    { text: string; done: boolean; mode: ChatMode; answer?: ChatAnswer; error?: string }
  >()
  /** Deduplicate concurrent per-page translation requests for the same page. */
  const translationTasks = new Map<
    string,
    Promise<import('../shared/translate.js').TranslatedPage>
  >()

  const readNoteMeta = (id: string): NoteMeta => {
    const file = noteFilePath(vaultState.vaultRoot, id)
    const parsed = parseNote(readFileSync(file, 'utf8'))
    const fm = parsed.frontmatter
    const lastPage = fm['last_page']
    const tags = Array.isArray(fm['tags'])
      ? fm['tags'].filter((tag): tag is string => typeof tag === 'string')
      : []
    return {
      id,
      title: typeof fm['title'] === 'string' ? fm['title'] : id,
      authors: Array.isArray(fm['authors'])
        ? fm['authors'].filter((item): item is string => typeof item === 'string')
        : [],
      tags,
      status: effectiveReadingStatus(
        fm['status'],
        typeof lastPage === 'number' ? lastPage : undefined,
      ),
      ...(typeof fm['year'] === 'number' ? { year: fm['year'] } : {}),
      ...(typeof fm['venue'] === 'string' ? { venue: fm['venue'] } : {}),
    }
  }

  /**
   * Ingest one PDF and publish it into the vault. The vault is the user-facing
   * library, so "created" is only reported after the note + PDF are on disk.
   * Duplicate legacy records are still re-published: this repairs imports whose
   * earlier vault publish failed instead of leaving them permanently invisible.
   */
  const ingestAndPublishNow = async (pdfPath: string): Promise<LibraryImportResult> => {
    const result = await ingestPdfFile({ store, http }, { pdfPath })
    try {
      const published = publishImportedPaper(vaultState.vaultRoot, result.record, pdfPath)
      diag('vault-publish', {
        id: result.record.id,
        created: published.created,
        noteFile: published.noteFile,
      })
      if (result.status === 'duplicate') {
        return published.created
          ? {
              status: 'created',
              record: result.record,
              quality: result.record.parseQuality ?? 'high',
            }
          : { status: 'duplicate', record: result.record, duplicateOf: result.duplicateOf }
      }
      return {
        status: 'created',
        record: result.record,
        pageCount: result.pageCount,
        quality: result.quality.level,
      }
    } catch (error) {
      diag('vault-publish-failed', {
        id: result.record.id,
        message: error instanceof Error ? error.message : String(error),
      })
      if (isAppError(error)) throw error
      throw appError(
        'ERR_VAULT_PUBLISH',
        `论文已入库，但发布到 Obsidian 失败：${error instanceof Error ? error.message : String(error)}`,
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

  return {
    vault: {
      get: async () => vaultInfo(),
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
    list: () => paper.list(),
    get: (id: string) => paper.get(id),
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
    libraryPage: async (query: LibraryQuery) =>
      queryLibrary(collectLibraryItems(vaultState.vaultRoot), query),
    uploadStart: async (name: string, size: number) => uploads.start(name, size),
    uploadChunk: async (uploadId: string, offset: number, base64: string) =>
      uploads.append(uploadId, offset, base64),
    uploadFinish: async (uploadId: string) => {
      const finished = uploads.finish(uploadId)
      try {
        return await ingestAndPublish(finished.path)
      } finally {
        await fs.rm(finished.path, { force: true }).catch(() => undefined)
      }
    },
    updateMeta: (id: string, patch: Record<string, unknown>) =>
      paper.updateMeta(id, patch as Parameters<typeof paper.updateMeta>[1]),
    open: async (id: string) => {
      await healVaultPdf(id)
      const reader = vaultReader()
      return reader.has(id) ? reader.open(id) : paper.open(id)
    },
    openPage: async (id: string, pageNumber: number) => {
      await healVaultPdf(id)
      const reader = vaultReader()
      return reader.has(id) ? reader.page(id, pageNumber) : paper.page(id, pageNumber)
    },
    pdfChunk: async (id: string, offset: number, length: number) => {
      await healVaultPdf(id)
      const reader = vaultReader()
      return reader.has(id)
        ? reader.pdfChunk(id, offset, length)
        : paper.pdfChunk(id, offset, length)
    },
    highlights: async (id: string) => {
      if (!vaultReader().has(id)) return []
      return listHighlights(vaultState.vaultRoot, id)
    },
    addHighlight: async (
      id: string,
      input: { quote: string; page: number; start?: number; end?: number },
    ) => {
      if (!vaultReader().has(id)) {
        throw appError('ERR_NOT_FOUND', `只有 vault 中的论文支持高亮：${id}`)
      }
      return addHighlight(vaultState.vaultRoot, id, input)
    },
    removeHighlight: async (id: string, highlightId: string) => {
      if (!vaultReader().has(id)) return []
      return removeHighlight(vaultState.vaultRoot, id, highlightId)
    },
    prepareContext: async (id: string) => {
      await healVaultPdf(id)
      const result = await prepareContext(vaultState.vaultRoot, id, vaultReader())
      diag('context-prepared', {
        id,
        pageCount: result.context.pageCount,
        chars: result.context.chars,
        cached: result.cached,
      })
      return summarizeContext(result.context, result.cached)
    },
    askPaper: async (id: string, question: ChatQuestion) => {
      const activeLlm = getLlm()
      if (activeLlm === undefined) {
        throw appError('ERR_MODEL_TIMEOUT', '模型不可用：请检查 Harness 的模型配置')
      }
      await healVaultPdf(id)
      const prepared = await prepareContext(vaultState.vaultRoot, id, vaultReader())
      const answer = await askPaper(prepared.context, question, { llm: activeLlm })
      diag('chat-answered', {
        id,
        chars: answer.contextChars,
        citations: answer.citations.length,
      })
      return answer
    },
    startChat: async (id: string, question: ChatQuestion) => {
      const service = getLlmService()
      if (service === undefined) {
        throw appError('ERR_MODEL_TIMEOUT', '模型不可用：请检查 Harness 的模型配置')
      }
      await healVaultPdf(id)
      const prepared = await prepareContext(vaultState.vaultRoot, id, vaultReader())
      const prompt = buildChatPrompt(prepared.context, question)
      const jobId = randomUUID()
      const job: {
        text: string
        done: boolean
        mode: ChatMode
        answer?: ChatAnswer
        error?: string
      } = {
        text: '',
        done: false,
        mode: prompt.mode,
      }
      chatJobs.set(jobId, job)
      void (async () => {
        try {
          const stream = service.stream({
            provider,
            model,
            messages: [{ role: 'user', content: [{ type: 'text', text: prompt.user }] }],
            system: prompt.system,
            temperature: prompt.mode === 'explain' ? 0.5 : 0.3,
          })
          if (stream === undefined) throw new Error('llm.stream 不可用')
          let text = ''
          for await (const chunk of stream) {
            if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
              text += chunk.text
              job.text = text
              continue
            }
            if (chunk.type === 'finish') {
              const reason = chunk.reason as
                | { kind?: string; failure?: { message?: string } }
                | undefined
              if (reason?.kind === 'error' || reason?.kind === 'aborted') {
                throw new Error(`模型调用失败：${reason.failure?.message ?? reason.kind}`)
              }
            }
          }
          job.answer =
            prompt.mode === 'explain'
              ? finalizeExplainAnswer(prepared.context, text)
              : finalizeChatAnswer(prepared.context, text)
          diag('chat-stream-done', {
            id,
            chars: text.length,
            citations: job.answer.citations.length,
          })
        } catch (error) {
          job.error = error instanceof Error ? error.message : String(error)
          diag('chat-stream-error', { id, message: job.error })
        } finally {
          job.done = true
        }
      })()
      return { jobId }
    },
    pollChat: async (jobId: string) => {
      const job = chatJobs.get(jobId)
      if (job === undefined) throw appError('ERR_NOT_FOUND', '问答任务不存在或已结束')
      const status: ChatJobStatus = {
        text: job.text,
        done: job.done,
        mode: job.mode,
        ...(job.answer === undefined ? {} : { answer: job.answer }),
        ...(job.error === undefined ? {} : { error: job.error }),
      }
      if (job.done) chatJobs.delete(jobId)
      return status
    },
    getNoteMeta: async (id: string) => readNoteMeta(id),
    setNoteMeta: async (id: string, patch: { tags?: string[]; status?: ReadingStatus }) => {
      const file = noteFilePath(vaultState.vaultRoot, id)
      if (!vaultReader().has(id)) throw appError('ERR_NOT_FOUND', `vault 中没有这篇论文：${id}`)
      const tags = patch.tags === undefined ? undefined : patch.tags.slice(0, 5)
      updateNoteFile(file, {
        frontmatter: {
          ...(tags === undefined ? {} : { tags }),
          ...(patch.status === undefined ? {} : { status: patch.status }),
        },
      })
      return readNoteMeta(id)
    },
    previewNote: async (id: string) => {
      if (!vaultReader().has(id)) throw appError('ERR_NOT_FOUND', `vault 中没有这篇论文：${id}`)
      return readFileSync(noteFilePath(vaultState.vaultRoot, id), 'utf8')
    },
    getSummary: async (id: string) => readStoredSummary(vaultState.vaultRoot, id),
    generateSummary: async (id: string) => {
      const activeLlm = getLlm()
      if (activeLlm === undefined) {
        throw appError('ERR_MODEL_TIMEOUT', '模型不可用：请检查 Harness 的模型配置')
      }
      await healVaultPdf(id)
      const prepared = await prepareContext(vaultState.vaultRoot, id, vaultReader())
      const generated = await generateSummary(prepared.context, activeLlm)
      const stored = writeStoredSummary(vaultState.vaultRoot, id, generated.markdown, 'ai')
      const notice = (generated as { notice?: string }).notice
      diag('summary-generated', {
        id,
        chars: generated.markdown.length,
        ...(notice === undefined ? {} : { notice }),
      })
      return notice === undefined ? stored : { ...stored, notice }
    },
    saveSummary: async (id: string, markdown: string) => {
      return writeStoredSummary(vaultState.vaultRoot, id, markdown, 'edited')
    },
    getLastPage: async (id: string) => {
      if (!vaultReader().has(id)) return null
      const note = parseNote(readFileSync(noteFilePath(vaultState.vaultRoot, id), 'utf8'))
      const value = note.frontmatter['last_page']
      return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null
    },
    setLastPage: async (id: string, page: number) => {
      if (!vaultReader().has(id)) return page
      const file = noteFilePath(vaultState.vaultRoot, id)
      const current = parseNote(readFileSync(file, 'utf8'))
      // Reading beyond the first page marks an unstarted paper as in progress.
      // Never overwrite an explicit `已读`, and leave other pages untouched.
      const promote =
        page > 1 &&
        current.frontmatter['status'] !== '已读' &&
        current.frontmatter['status'] !== '在读'
      updateNoteFile(file, {
        frontmatter: promote ? { last_page: page, status: '在读' } : { last_page: page },
      })
      return page
    },
    searchPaper: async (id: string, query: string) => {
      const prepared = await prepareContext(vaultState.vaultRoot, id, vaultReader())
      return searchContext(prepared.context, query)
    },
    translate: (input: { text: string; context?: string }) => paper.translate(input),
    getTranslation: async (id: string) => {
      const reader = vaultReader()
      if (!reader.has(id)) throw appError('ERR_NOT_FOUND', `vault 中没有这篇论文：${id}`)
      const info = reader.info(id)
      const pdf = pdfFilePath(vaultState.vaultRoot, id)
      const pdfMtimeMs = existsSync(pdf) ? statSync(pdf).mtimeMs : 0
      return getTranslationSummary(vaultState.vaultRoot, {
        id,
        title: info?.title ?? id,
        pdfMtimeMs,
      })
    },
    translatePage: async (id: string, page: number, options: TranslatePageOptions = {}) => {
      await healVaultPdf(id)
      const root = vaultState.vaultRoot
      const reader = vaultReader()
      if (!reader.has(id)) throw appError('ERR_NOT_FOUND', `vault 中没有这篇论文：${id}`)
      // Page translation must resolve the model on demand like selection
      // translation/chat/summary. Reading the adapter closure here used to stay
      // undefined until some unrelated chat/summary call happened to create it,
      // so cold pages failed while cached pages still worked.
      const activeLlm = getLlm()
      const key = JSON.stringify([root, id, page, options])
      const running = translationTasks.get(key)
      if (running !== undefined) return running
      const task = (async () => {
        const info = reader.info(id)
        const pdf = pdfFilePath(root, id)
        const pdfMtimeMs = existsSync(pdf) ? statSync(pdf).mtimeMs : 0
        const pageResult = await reader.page(id, page)
        const translated = await translatePaperPage(
          root,
          { id, title: info?.title ?? id, pdfMtimeMs },
          pageResult.page,
          { ...options, ...(activeLlm === undefined ? {} : { llm: activeLlm }) },
        )
        diag('paper-translated', {
          id,
          page,
          blocks: translated.blocks.length,
          skipped: translated.skipped ?? null,
        })
        return translated
      })()
      translationTasks.set(key, task)
      try {
        return await task
      } finally {
        translationTasks.delete(key)
      }
    },
    lookup: (input: { term: string; context?: string }) => paper.lookup(input),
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
  const handler = createRpcHandler({
    version: PLUGIN_VERSION,
    ...resolved,
    library: gateway,
    vault: gateway.vault,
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
    }
  }, 'research-desk:rpc')
}
