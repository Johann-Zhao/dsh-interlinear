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

/** Library operations the RPC layer needs; implemented in host/index.ts. */
export interface LibraryGateway {
  list(): Promise<PaperSummary[]>
  get(id: string): Promise<PaperRecord | undefined>
  importFile(pdfPath: string): Promise<LibraryImportResult>
}

/** Injectable Host dependencies: keeps this module free of DSH imports and unit-testable. */
export interface HostDeps {
  version: string
  dataRoot: string
  model: string
  now?: () => Date
  library?: LibraryGateway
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

export function createRpcHandler(deps: HostDeps): ConnectionRpcHandler {
  const now = deps.now ?? (() => new Date())
  return async (endpoint, payload, _signal) => {
    if (!isMethod(endpoint)) {
      return toFailure(appError('ERR_NOT_FOUND', `未知端点：${endpoint}`))
    }
    const params = asRecord(payload)
    try {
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
          const id = params.id
          if (typeof id !== 'string' || id.length === 0) {
            return toFailure(appError('ERR_VALIDATION', 'library.get 需要 id 参数'))
          }
          const record = await requireLibrary(deps).get(id)
          return { ok: true, value: record ?? null }
        }
        case 'library.import': {
          const pdfPath = params.pdfPath
          if (typeof pdfPath !== 'string' || pdfPath.length === 0) {
            return toFailure(appError('ERR_VALIDATION', 'library.import 需要 pdfPath 参数'))
          }
          return { ok: true, value: await requireLibrary(deps).importFile(pdfPath) }
        }
        default:
          return toFailure(appError('ERR_INTERNAL', '未实现的端点'))
      }
    } catch (error) {
      return toFailure(error)
    }
  }
}
