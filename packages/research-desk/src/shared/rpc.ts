/** Channel + endpoint names and payload types shared by Host and Client. */

export const RPC_CHANNEL = '/research-desk'

export const RPC_METHODS = ['ping', 'settings.get', 'library.list'] as const

export type RpcMethod = (typeof RPC_METHODS)[number]

export interface SettingsSnapshot {
  dataRoot: string
  model: string
}

export interface PingResult {
  ok: true
  version: string
  dataRoot: string
  time: string
}

/** Minimal library row; the full model lives in docs/02-架构设计.md §5. */
export interface PaperSummary {
  id: string
  title: string
  year: number | null
  labels: string[]
  archiveState: 'unread' | 'reading' | 'read'
  readingState: 'unread' | 'pass1_done' | 'pass2_done' | 'internalized'
}

export interface RpcResults {
  ping: PingResult
  'settings.get': SettingsSnapshot
  'library.list': PaperSummary[]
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
