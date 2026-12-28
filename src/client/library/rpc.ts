/** Unwrap the DSH connection RPC result shape and normalise user-facing errors. */
import { type ClientConnection, ClientRpcError, RPC_CHANNEL } from '../../shared/rpc.js'

export function errorMessage(error: unknown): string {
  if (typeof error === 'string') {
    const trimmed = error.trim()
    return trimmed.length > 0 ? trimmed : '请求失败'
  }
  if (error !== null && typeof error === 'object') {
    const record = error as { message?: unknown; error?: unknown }
    if (typeof record.message === 'string' && record.message.trim().length > 0) {
      return record.message.trim()
    }
    if (record.error !== undefined) {
      const nested = errorMessage(record.error)
      if (nested.length > 0) return nested
    }
  }
  return '请求失败，请稍后重试'
}

/**
 * `connection.rpc.call` resolves to `{ ok: true, value }` on success and
 * `{ ok: false, error: { message } }` for a Host failure; transport failures
 * may reject. Both become a thrown `Error` with a readable message here.
 * A bare value is also accepted so simple test doubles remain convenient.
 */
export async function callLibraryRpc<T>(
  connection: ClientConnection | undefined,
  endpoint: string,
  payload?: unknown,
): Promise<T> {
  if (connection === undefined || typeof connection.rpc?.call !== 'function') {
    throw new Error('工作台服务尚未连接，请稍后重试')
  }
  let raw: unknown
  try {
    raw = await connection.rpc.call(RPC_CHANNEL, endpoint, payload)
  } catch (error) {
    if (error instanceof ClientRpcError) throw error
    const code =
      error !== null && typeof error === 'object' ? (error as { code?: unknown }).code : undefined
    throw new ClientRpcError(errorMessage(error), typeof code === 'string' ? code : undefined)
  }
  if (raw !== null && typeof raw === 'object' && 'ok' in raw) {
    const result = raw as { ok: unknown; value?: unknown; error?: unknown }
    if (result.ok === true) return result.value as T
    const failure = result.error
    const code =
      failure !== null && typeof failure === 'object'
        ? (failure as { code?: unknown }).code
        : undefined
    throw new ClientRpcError(
      errorMessage(failure ?? raw),
      typeof code === 'string' ? code : undefined,
    )
  }
  return raw as T
}
