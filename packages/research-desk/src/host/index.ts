import { RPC_CHANNEL } from '../shared/rpc.js'
import { PLUGIN_VERSION } from '../shared/version.js'
import { type HostConfig, resolveHostConfig } from './config.js'
import { type ConnectionRpcHandler, createRpcHandler } from './rpc.js'

export const name = 'research-desk'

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
  inject(names: string[], callback: (scoped: Record<string, any>) => void | Disposer): unknown
  effect?(create: () => void | Disposer, label?: string): unknown
  logger?: PluginLogger
}

/**
 * Host half entry point.
 * M1 scope: expose the package-private RPC channel and prove that the Client
 * half can reach the Host half. Business endpoints arrive in M2+.
 */
export function apply(ctx: PluginContext, config: HostConfig = {}): void {
  const resolved = resolveHostConfig(config)

  ctx.inject(['connection'], (scoped) => {
    const connection = (scoped.connection ??
      (ctx.get('connection') as ConnectionService | undefined)) as ConnectionService | undefined
    const handle = connection?.rpc?.handle
    if (typeof handle !== 'function') {
      ctx.logger?.warn?.('[research-desk] connection service unavailable; Host RPC disabled')
      return
    }
    const handler = createRpcHandler({ version: PLUGIN_VERSION, ...resolved })
    const dispose = handle(RPC_CHANNEL, handler)
    ctx.logger?.info?.('[research-desk] Host RPC ready', {
      channel: RPC_CHANNEL,
      dataRoot: resolved.dataRoot,
      model: resolved.model,
    })
    return () => {
      void dispose()
    }
  })
}
