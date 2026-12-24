/**
 * Opt-in local diagnostics. Off by default: no file, console output or extra
 * work until RESEARCH_DESK_DIAGNOSTICS=1 (or configureDiagnostics is called
 * with an explicit test sink). Never records paths, ids, prompt/answer text.
 */
import fs from 'node:fs/promises'
import path from 'node:path'

type DiagnosticValue = string | number | boolean
type DiagnosticSink = (record: string) => void

const SAFE_KEYS = new Set([
  'cacheHit',
  'chars',
  'citations',
  'created',
  'durationMs',
  'pageCount',
  'parsedPages',
  'source',
  'status',
  'usedExtended',
  'version',
])

let logFile: string | undefined
let enabled = false
let sink: DiagnosticSink | undefined
let pending = 0
const MAX_PENDING = 200

export interface DiagnosticsOptions {
  enabled?: boolean
  /** Test hook. No console sink is installed in production. */
  sink?: DiagnosticSink
}

export function configureDiagnostics(dataRoot: string, options: DiagnosticsOptions = {}): void {
  enabled = options.enabled ?? process.env.RESEARCH_DESK_DIAGNOSTICS === '1'
  sink = options.sink
  logFile = path.join(dataRoot, '.cache', 'host-diag.log')
  pending = 0
}

function safeData(data: Record<string, unknown>): Record<string, DiagnosticValue> {
  const clean: Record<string, DiagnosticValue> = {}
  for (const [key, value] of Object.entries(data)) {
    if (!SAFE_KEYS.has(key)) continue
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      clean[key] = value
    }
  }
  return clean
}

/** Fire-and-forget: diagnostics never throw into activation or user work. */
export function diag(event: string, data: Record<string, unknown> = {}): void {
  if (!enabled || logFile === undefined) return
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    event: event.replace(/[^a-z0-9-]/gi, '').slice(0, 64),
    ...safeData(data),
  })
  if (sink !== undefined) {
    try {
      sink(line)
    } catch {
      // Diagnostics must not affect the task.
    }
    return
  }
  if (pending >= MAX_PENDING) return
  pending += 1
  void fs
    .mkdir(path.dirname(logFile), { recursive: true })
    .then(() => fs.appendFile(logFile as string, `${line}\n`, 'utf8'))
    .catch(() => undefined)
    .finally(() => {
      pending = Math.max(0, pending - 1)
    })
}

export function diagnosticsPath(): string | undefined {
  return enabled ? logFile : undefined
}
