/**
 * Opt-in local diagnostics. Off by default: no file, console output or extra
 * work until RESEARCH_DESK_DIAGNOSTICS=1 (or configureDiagnostics is called
 * with an explicit test sink). Never records paths, ids, prompt/answer text.
 *
 * Volume is bounded per configured session (events + bytes) and by the number
 * of concurrently pending file appends. Once a limit is reached, further
 * events are dropped; diagnostics never throw into user work.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import {
  type DiagnosticFields,
  sanitizeDiagnosticEvent,
  sanitizeDiagnosticFields,
} from '../shared/diagnostics.js'

export type DiagnosticSink = (record: string) => void

export const MAX_DIAGNOSTIC_EVENTS = 5000
export const MAX_DIAGNOSTIC_BYTES = 1_000_000
export const MAX_PENDING = 200

let logFile: string | undefined
let enabled = false
let sink: DiagnosticSink | undefined
let pending = 0
let emitted = 0
let bytes = 0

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
  emitted = 0
  bytes = 0
}

export function diagnosticsEnabled(): boolean {
  return enabled
}

/** Fire-and-forget: diagnostics never throw into activation or user work. */
export function diag(event: string, data: Record<string, unknown> = {}): void {
  if (!enabled || logFile === undefined) return
  if (emitted >= MAX_DIAGNOSTIC_EVENTS || bytes >= MAX_DIAGNOSTIC_BYTES) return
  const fields: DiagnosticFields = sanitizeDiagnosticFields(data)
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    event: sanitizeDiagnosticEvent(event),
    ...fields,
  })
  const lineBytes = Buffer.byteLength(line, 'utf8') + 1
  if (bytes + lineBytes > MAX_DIAGNOSTIC_BYTES) return
  if (sink === undefined && pending >= MAX_PENDING) return
  emitted += 1
  bytes += lineBytes
  if (sink !== undefined) {
    try {
      sink(line)
    } catch {
      // Diagnostics must not affect the task.
    }
    return
  }
  pending += 1
  void fs
    .mkdir(path.dirname(logFile), { recursive: true })
    .then(() => fs.appendFile(logFile as string, `${line}\n`, 'utf8'))
    .catch(() => undefined)
    .finally(() => {
      pending = Math.max(0, pending - 1)
    })
}

/** Number of events accepted by the sink/file in the current configuration. */
export function emittedDiagnostics(): number {
  return emitted
}

export function diagnosticsPath(): string | undefined {
  return enabled ? logFile : undefined
}
