import { Buffer } from 'node:buffer'
import fs from 'node:fs/promises'
import { appError } from '../shared/errors.js'
import { RPC_CHANNEL, type SamplePdf } from '../shared/rpc.js'
import { PLUGIN_VERSION } from '../shared/version.js'
import { type HostConfig, resolveHostConfig } from './config.js'
import { assertTextLayer, parsePdf } from './ingest/parse.js'
import { type ConnectionRpcHandler, createRpcHandler } from './rpc.js'

export const name = 'research-desk'

/** Local fixture used by the M1 renderer spike; removed once the library store lands in M2. */
const SAMPLE_PDF_URL = new URL(
  '../tests/fixtures/keshav-2007-how-to-read-a-paper.pdf',
  import.meta.url,
)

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

async function loadSamplePdf(): Promise<SamplePdf> {
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(await fs.readFile(SAMPLE_PDF_URL))
  } catch {
    throw appError('ERR_FILE_MISSING', '示例 PDF 不存在：请先准备 tests/fixtures 下的测试论文。')
  }
  const parsed = await parsePdf(bytes)
  assertTextLayer(parsed)
  const page = parsed.pages[0]
  if (page === undefined) throw appError('ERR_PARSE_FAILED', '示例 PDF 没有页面。')
  return {
    name: 'keshav-2007-how-to-read-a-paper.pdf',
    base64: Buffer.from(bytes).toString('base64'),
    page: {
      page: page.page,
      width: page.width,
      height: page.height,
      text: page.text,
      lines: page.lines.map((line) => ({
        text: line.text,
        start: line.start,
        end: line.end,
        x: line.rect.x,
        y: line.rect.y,
        width: line.rect.width,
        height: line.rect.height,
        fontSize: line.fontSize,
      })),
    },
  }
}

// Static service dependency: wait for the connection carrier before activation,
// mirroring how dsh-mnemon registers its package RPC channels.
export const inject = ['connection']

/**
 * Host half entry point.
 * M1 scope: expose the package-private RPC channel, prove the Client half can
 * reach the Host half, and serve the renderer spike's sample document.
 */
export function apply(ctx: PluginContext, config: HostConfig = {}): void {
  const resolved = resolveHostConfig(config)
  const handler = createRpcHandler({
    version: PLUGIN_VERSION,
    ...resolved,
    loadSamplePdf,
  })

  ctx.effect?.(() => {
    const connection = ctx.get('connection') as ConnectionService | undefined
    const handle = connection?.rpc?.handle
    if (typeof handle !== 'function') {
      ctx.logger?.warn?.('[research-desk] connection service unavailable; Host RPC disabled')
      return
    }
    const dispose = handle(RPC_CHANNEL, handler)
    ctx.logger?.info?.('[research-desk] Host RPC ready', {
      channel: RPC_CHANNEL,
      dataRoot: resolved.dataRoot,
      model: resolved.model,
    })
    return () => {
      void dispose()
    }
  }, 'research-desk:rpc')
}
