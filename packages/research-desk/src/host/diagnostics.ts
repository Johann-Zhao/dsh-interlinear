/** Temporary Host-side diagnostics: appends JSON lines under <dataRoot>/.cache. */
import fs from 'node:fs/promises'
import path from 'node:path'

let logFile: string | undefined

export function configureDiagnostics(dataRoot: string): void {
  logFile = path.join(dataRoot, '.cache', 'host-diag.log')
}

/** Fire-and-forget diagnostics; never throws into activation. */
export function diag(event: string, data: Record<string, unknown> = {}): void {
  if (logFile === undefined) return
  const line = `${new Date().toISOString()} ${event} ${JSON.stringify(data)}\n`
  void (async () => {
    try {
      await fs.mkdir(path.dirname(logFile as string), { recursive: true })
      await fs.appendFile(logFile as string, line, 'utf8')
    } catch {
      // diagnostics must never break activation
    }
  })()
  // Also surface in the host log stream when a logger is attached.
  console.log(`[research-desk] ${event} ${JSON.stringify(data)}`)
}

export function diagnosticsPath(): string | undefined {
  return logFile
}
