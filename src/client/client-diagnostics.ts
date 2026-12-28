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
  newDiagnosticRequestId,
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

export interface PageAttemptTimingOptions {
  /** Monotonic-enough clock for elapsed/duration fields; injectable in tests. */
  now?: () => number
  /** Random id factory; called only after diagnostics are known enabled. */
  createRequestId?: () => string
}

/**
 * Correlation handle for one page-reading attempt. Every method is a no-op
 * once the tracker is disabled, superseded by a newer attempt, or cancelled.
 */
export interface PageAttemptHandle {
  readonly requestId: string
  setPage(page: number, pageCount?: number): void
  extractStart(page: number, details?: { cacheHit?: boolean }): void
  extractEnd(page: number, details?: { status?: string; cacheHit?: boolean }): void
  canvasReady(page: number): void
  firstVisible(page: number, details?: { blocks?: number }): void
}

interface PageAttemptState {
  requestId: string
  startedAt: number
  page?: number
  pageCount?: number
  extractStartedAt?: number
  extractEndedAt?: number
  canvasReadyAt?: number
  cacheHit?: boolean
  stages: Set<string>
}

/**
 * Opt-in reading-page lifecycle reporter. A single random request id is
 * created at click and reused for extract/canvas/visible milestones. When
 * diagnostics are off no id, clock read, timer or RPC is created, and the
 * caller receives `undefined`.
 */
export class PageAttemptTracker {
  private state: PageAttemptState | undefined
  private readonly now: () => number
  private readonly createRequestId: () => string

  constructor(
    private readonly diagnostics: ClientDiagnostics,
    options: PageAttemptTimingOptions = {},
  ) {
    this.now = options.now ?? (() => Date.now())
    this.createRequestId = options.createRequestId ?? newDiagnosticRequestId
  }

  /** Replace any previous attempt with a fresh click-origin correlation id. */
  begin(initial: { page?: number; pageCount?: number } = {}): PageAttemptHandle | undefined {
    if (!this.diagnostics.isEnabled) {
      this.state = undefined
      return undefined
    }
    const startedAt = this.now()
    const state: PageAttemptState = {
      requestId: this.createRequestId(),
      startedAt,
      ...(initial.page === undefined ? {} : { page: initial.page }),
      ...(initial.pageCount === undefined ? {} : { pageCount: initial.pageCount }),
      stages: new Set(),
    }
    this.state = state
    state.stages.add('click')
    this.emit(state, 'click', {}, startedAt, 0)
    return {
      requestId: state.requestId,
      setPage: (page, pageCount) => this.setPage(state, page, pageCount),
      extractStart: (page, details) => this.extractStart(state, page, details),
      extractEnd: (page, details) => this.extractEnd(state, page, details),
      canvasReady: (page) => this.canvasReady(state, page),
      firstVisible: (page, details) => this.firstVisible(state, page, details),
    }
  }

  cancel(): void {
    this.state = undefined
  }

  private active(state: PageAttemptState): boolean {
    return this.state === state && this.diagnostics.isEnabled
  }

  private emit(
    state: PageAttemptState,
    stage: string,
    data: Record<string, string | number | boolean>,
    at: number,
    elapsedOverride?: number,
  ): void {
    const elapsedMs =
      elapsedOverride === undefined
        ? Math.max(0, Math.round(at - state.startedAt))
        : elapsedOverride
    this.diagnostics.report('page-attempt', {
      requestId: state.requestId,
      stage,
      elapsedMs,
      ...(state.page === undefined ? {} : { page: state.page }),
      ...(state.pageCount === undefined ? {} : { pageCount: state.pageCount }),
      ...data,
    })
  }

  private setPage(state: PageAttemptState, page: number, pageCount?: number): void {
    if (this.state !== state || !Number.isInteger(page) || page < 1) return
    state.page = page
    if (pageCount !== undefined && Number.isInteger(pageCount) && pageCount >= page) {
      state.pageCount = pageCount
    }
  }

  private extractStart(
    state: PageAttemptState,
    page: number,
    details: { cacheHit?: boolean } | undefined,
  ): void {
    if (!this.active(state) || state.page !== page) return
    if (state.extractStartedAt !== undefined) return
    const at = this.now()
    state.extractStartedAt = at
    if (typeof details?.cacheHit === 'boolean') state.cacheHit = details.cacheHit
    state.stages.add('extract-start')
    this.emit(
      state,
      'extract-start',
      {
        ...(state.cacheHit === undefined ? {} : { cacheHit: state.cacheHit }),
      },
      at,
    )
  }

  private extractEnd(
    state: PageAttemptState,
    page: number,
    details: { status?: string; cacheHit?: boolean } | undefined,
  ): void {
    if (!this.active(state) || state.page !== page) return
    if (state.extractStartedAt === undefined || state.extractEndedAt !== undefined) return
    const at = this.now()
    if (typeof details?.cacheHit === 'boolean') state.cacheHit = details.cacheHit
    state.extractEndedAt = at
    state.stages.add('extract-end')
    this.emit(
      state,
      'extract-end',
      {
        durationMs: Math.max(0, Math.round(at - state.extractStartedAt)),
        status: details?.status ?? 'ok',
        ...(state.cacheHit === undefined ? {} : { cacheHit: state.cacheHit }),
      },
      at,
    )
  }

  private canvasReady(state: PageAttemptState, page: number): void {
    if (!this.active(state) || state.page !== page) return
    if (state.extractStartedAt === undefined || state.canvasReadyAt !== undefined) return
    const at = this.now()
    state.canvasReadyAt = at
    state.stages.add('canvas-ready')
    const paintedAfter = state.extractEndedAt ?? state.extractStartedAt
    this.emit(state, 'canvas-ready', { durationMs: Math.max(0, Math.round(at - paintedAfter)) }, at)
  }

  private firstVisible(
    state: PageAttemptState,
    page: number,
    details: { blocks?: number } | undefined,
  ): void {
    if (!this.active(state) || state.page !== page) return
    if (state.canvasReadyAt === undefined || state.stages.has('first-visible')) return
    const at = this.now()
    state.stages.add('first-visible')
    this.emit(
      state,
      'first-visible',
      {
        durationMs: Math.max(0, Math.round(at - state.canvasReadyAt)),
        ...(details?.blocks !== undefined && details.blocks >= 0
          ? { blocks: Math.round(details.blocks) }
          : {}),
      },
      at,
    )
  }
}
