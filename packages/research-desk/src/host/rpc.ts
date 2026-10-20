import { appError, toFailure } from '../shared/errors.js'
import {
  type HostRpcResult,
  type PaperSummary,
  type PingResult,
  RPC_METHODS,
  type RpcMethod,
  type SamplePdf,
  type SettingsSnapshot,
} from '../shared/rpc.js'

/** Injectable Host dependencies: keeps this module free of DSH imports and unit-testable. */
export interface HostDeps {
  version: string
  dataRoot: string
  model: string
  now?: () => Date
  /** Library reader; returns an empty list until the store module lands (M2). */
  listPapers?: () => Promise<PaperSummary[]>
  /** M1 spike only: a locally stored sample PDF plus its parsed first page. */
  loadSamplePdf?: () => Promise<SamplePdf>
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

export function createRpcHandler(deps: HostDeps): ConnectionRpcHandler {
  const now = deps.now ?? (() => new Date())
  return async (endpoint, _payload, _signal) => {
    if (!isMethod(endpoint)) {
      return toFailure(appError('ERR_NOT_FOUND', `未知端点：${endpoint}`))
    }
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
          return { ok: true, value: await (deps.listPapers?.() ?? []) }
        case 'debug.samplePdf': {
          const sample = deps.loadSamplePdf
          if (sample === undefined) {
            return toFailure(appError('ERR_NOT_FOUND', '示例 PDF 不可用'))
          }
          return { ok: true, value: await sample() }
        }
        default:
          return toFailure(appError('ERR_INTERNAL', '未实现的端点'))
      }
    } catch (error) {
      return toFailure(error)
    }
  }
}
