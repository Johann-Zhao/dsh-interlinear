import fs from 'node:fs/promises'
import path from 'node:path'
import { type LibraryImportResult, RPC_CHANNEL } from '../shared/rpc.js'
import { PLUGIN_VERSION } from '../shared/version.js'
import { type HostConfig, resolveHostConfig } from './config.js'
import { configureDiagnostics, diag } from './diagnostics.js'
import type { HttpClient } from './ingest/metadata.js'
import { ingestPdfFile } from './ingest/paper.js'
import { createDshLlmPort, type DshLlmService } from './llm/dsh-adapter.js'
import { type ConnectionRpcHandler, createRpcHandler } from './rpc.js'
import { createPaperService } from './services/paper-service.js'
import { LibraryStore } from './store/library.js'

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

/** Markdown-backed library + paper services exposed to the RPC layer. */
function createGateway(ctx: PluginContext, dataRoot: string) {
  const store = new LibraryStore({ root: dataRoot })
  const http = createHttpClient()
  let llm: ReturnType<typeof createDshLlmPort> | undefined
  try {
    const service = ctx.get('llm') as DshLlmService | undefined
    if (service !== undefined) {
      llm = createDshLlmPort({
        llm: service,
        provider: 'deepseek-account',
        model: 'deepseek-flash',
      })
      diag('llm-port-ready', { provider: 'deepseek-account' })
    } else {
      diag('llm-port-missing', {})
    }
  } catch (error) {
    diag('llm-port-error', { message: error instanceof Error ? error.message : String(error) })
  }
  const paper = createPaperService({ store, ...(llm === undefined ? {} : { llm }) })

  return {
    list: () => paper.list(),
    get: (id: string) => paper.get(id),
    importFile: async (pdfPath: string): Promise<LibraryImportResult> => {
      const result = await ingestPdfFile({ store, http }, { pdfPath })
      if (result.status === 'duplicate') {
        return { status: 'duplicate', record: result.record, duplicateOf: result.duplicateOf }
      }
      return {
        status: 'created',
        record: result.record,
        pageCount: result.pageCount,
        quality: result.quality.level,
      }
    },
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
          const result = await ingestPdfFile({ store, http }, { pdfPath: pdf })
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
    updateMeta: (id: string, patch: Record<string, unknown>) =>
      paper.updateMeta(id, patch as Parameters<typeof paper.updateMeta>[1]),
    open: (id: string) => paper.open(id),
    openPage: (id: string, pageNumber: number) => paper.page(id, pageNumber),
    pdfChunk: (id: string, offset: number, length: number) => paper.pdfChunk(id, offset, length),
    prefillFiveC: (id: string) => paper.prefillFiveC(id),
    saveNotes: (input: Record<string, unknown>) =>
      paper.saveNotes(input as unknown as Parameters<typeof paper.saveNotes>[0]),
    getNotes: (id: string) => paper.getNotes(id),
    translate: (input: { text: string; context?: string }) => paper.translate(input),
    lookup: (input: { term: string; context?: string }) => paper.lookup(input),
  }
}

/**
 * Host half entry point: registers the package-private RPC channel with the
 * library backend behind it. Endpoint list lives in shared/rpc.ts.
 */
export function apply(ctx: PluginContext, config: HostConfig = {}): void {
  const resolved = resolveHostConfig(config)
  const handler = createRpcHandler({
    version: PLUGIN_VERSION,
    ...resolved,
    library: createGateway(ctx, resolved.dataRoot),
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
