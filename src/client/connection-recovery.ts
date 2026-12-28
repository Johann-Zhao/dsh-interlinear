/**
 * L01: DSH's injected connection service may become available or be replaced
 * after the plugin's slot was registered. Keep one stable client connection
 * identity (also the library session-store key), resolving the current service
 * lazily for every RPC. No timers, polling or background retries happen here.
 */
import type { ClientConnection } from '../shared/rpc.js'

export const CONNECTION_UNAVAILABLE_MESSAGE = '工作台服务尚未连接，请稍后重试'

export function createRecoverableConnection(
  resolve: () => ClientConnection | undefined,
  offlineMessage: string = CONNECTION_UNAVAILABLE_MESSAGE,
): ClientConnection {
  const call: ClientConnection['rpc']['call'] = async (...args) => {
    let current: ClientConnection | undefined
    try {
      current = resolve()
    } catch {
      current = undefined
    }
    if (current === undefined || typeof current.rpc?.call !== 'function') {
      throw new Error(offlineMessage)
    }
    return await current.rpc.call(...args)
  }
  return {
    rpc: { call },
    get isLoopback(): boolean | undefined {
      try {
        return resolve()?.isLoopback
      } catch {
        return undefined
      }
    },
  }
}
