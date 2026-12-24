/**
 * Tiny browser-side reporter for opt-in timing diagnostics.
 *
 * Off by default: every method is a no-op until the Host ping explicitly says
 * diagnostics are enabled. When enabled, at most a fixed number of sanitized
 * events are sent through the single `diagnostics.record` RPC. Sending never
 * blocks or throws into reading/translation work.
 */
import {
  isClientDiagnosticEvent,
  isDiagnosticRequestId,
  sanitizeDiagnosticEvent,
  sanitizeDiagnosticFields,
} from '../shared/diagnostics.js'

export const CLIENT_DIAGNOSTIC_EVENT_LIMIT = 300
export const CLIENT_DIAGNOSTIC_REQUEST_LIMIT = 24
export const CLIENT_DIAGNOSTIC_TRACKED_REQUESTS = 64

export interface ClientDiagnosticEvent {
  event: string
  requestId: string
  stage: string
  [key: string]: string | number | boolean
}

export interface ClientDiagnosticsOptions {
  enabled?: boolean
  /** Fire-and-forget transport; returned promises are observed and swallowed. */
  send?: (event: ClientDiagnosticEvent) => void | Promise<void>
}

export class ClientDiagnostics {
  private enabled: boolean
  private sent = 0
  private readonly perRequest = new Map<string, number>()

  constructor(private readonly options: ClientDiagnosticsOptions = {}) {
    this.enabled = options.enabled === true
  }

  get isEnabled(): boolean {
    return this.enabled
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled
  }

  /**
   * Record one stage for one random request id. Unknown fields and malformed
   * ids/names are dropped by the shared allow-list before reaching `send`.
   */
  report(event: string, data: Record<string, unknown>): boolean {
    if (!this.enabled) return false
    if (this.sent >= CLIENT_DIAGNOSTIC_EVENT_LIMIT) return false
    const name = sanitizeDiagnosticEvent(event)
    if (!isClientDiagnosticEvent(name)) return false
    const fields = sanitizeDiagnosticFields(data)
    const requestId = fields.requestId
    if (!isDiagnosticRequestId(requestId) || typeof fields.stage !== 'string') return false
    const count = this.perRequest.get(requestId) ?? 0
    if (count >= CLIENT_DIAGNOSTIC_REQUEST_LIMIT) return false
    if (
      !this.perRequest.has(requestId) &&
      this.perRequest.size >= CLIENT_DIAGNOSTIC_TRACKED_REQUESTS
    ) {
      const oldest = this.perRequest.keys().next().value
      if (oldest !== undefined) this.perRequest.delete(oldest)
    }
    this.perRequest.set(requestId, count + 1)
    this.sent += 1
    try {
      const result = this.options.send?.({
        event: name,
        ...fields,
        requestId,
        stage: fields.stage,
      })
      if (result !== undefined && typeof (result as Promise<void>).catch === 'function') {
        void (result as Promise<void>).catch(() => undefined)
      }
    } catch {
      // Diagnostics must not affect reading or translation.
    }
    return true
  }

  /** Test hook: forget sent count and per-request budgets. */
  reset(): void {
    this.sent = 0
    this.perRequest.clear()
  }
}

export function createClientDiagnostics(options: ClientDiagnosticsOptions = {}): ClientDiagnostics {
  return new ClientDiagnostics(options)
}
