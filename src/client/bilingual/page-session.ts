/**
 * Long-lived translation session for one document page.
 *
 * React components may unmount on zoom or while another page is active; this
 * object keeps the accepted translations, pending work and failure boundary.
 * Passive deactivation stops launching batches after the in-flight one, while
 * an explicit cancel/refresh invalidates the active run immediately.
 */

import { newDiagnosticRequestId } from '../../shared/diagnostics.js'
import type {
  InlineSourceUnit,
  InlineTranslationAttemptResult,
  InlineTranslationRepairRequest,
  InlineTranslationRepairResult,
  InlineTranslationResult,
  InlineTranslationWaitingPhase,
  TranslationBriefStatus,
} from '../../shared/translate.js'
import { classifyInlineTranslationError } from './toolbar-status.js'
import {
  applyTranslationFailure,
  applyTranslationResult,
  errorMessageOf,
  type PageTranslationState,
} from './translation.js'

/** T03: fixed, text-free reasons for blocks that came back without output. */
export const MISSING_TRANSLATION_MESSAGE = '该段缺少可用译文（返回内容缺失或格式无效）'
export const REPAIR_MISSING_TRANSLATION_MESSAGE =
  '返修未返回该段的可用译文（返回内容缺失或格式无效）'
export const WAITING_PROTOCOL_ERROR_MESSAGE = '翻译服务未返回实际译文，已停止等待；请重试'

export type PageTranslationPhase =
  | 'empty'
  | 'idle'
  | 'queued'
  | 'translating'
  | 'repairing'
  | 'paused'
  | 'waitingRetry'
  | 'complete'
  | 'cancelled'

export interface PageTranslationSnapshot extends PageTranslationState {
  readonly units: readonly InlineSourceUnit[]
  readonly phase: PageTranslationPhase
  readonly inFlight: number
  /** Requested ids for the batch currently awaiting the Host. */
  readonly runningIds: readonly string[]
  readonly total: number
  readonly translated: number
  readonly failedCount: number
  readonly pending: number
  readonly error?: string
  /** Structured code of `error`, when the Host supplied one (T09b). */
  readonly errorCode?: string
  readonly refreshing: boolean
  readonly refreshError?: string
  /** Structured code of `refreshError`, when the Host supplied one (T09b). */
  readonly refreshErrorCode?: string
  /** Optional Host brief status; absent for legacy responses (T07). */
  readonly briefStatus?: TranslationBriefStatus
  /** T03 opt-in waiting phase while the Host resolves cache/brief/model. */
  readonly waitingPhase?: InlineTranslationWaitingPhase
  /** True after an explicit retry of missing blocks, until it settles. */
  readonly retrying: boolean
  /** Random id correlating opt-in timing diagnostics for the current run. */
  readonly attemptId: string
  readonly revision: number
}

export interface PageTranslationSessionOptions {
  maxChars?: number
  maxUnits?: number
  /**
   * E01: diagnostic correlation ids are opt-in like the reporter. When false
   * (the default) constructing or rotating a run never touches crypto/randomUUID;
   * a function is re-evaluated so an opt-in Host ping can enable later runs.
   */
  diagnosticsEnabled?: boolean | (() => boolean)
  /** Test hook; defaults to a random UUID and is called only while diagnostics are enabled. */
  createRequestId?: () => string
}

export type PageTranslationRequest = (
  units: readonly InlineSourceUnit[],
  options: {
    force: boolean
    requestId: string
    signal: AbortSignal
    acceptWaitingPhases?: boolean
    acknowledgedWaitingPhase?: InlineTranslationWaitingPhase
  },
) => Promise<InlineTranslationAttemptResult | InlineTranslationResult>

export type PageTranslationRepair = (
  request: InlineTranslationRepairRequest,
  options: { requestId: string; signal: AbortSignal },
) => Promise<InlineTranslationRepairResult>

const EMPTY_UNITS: readonly InlineSourceUnit[] = []

function recordBriefStatus(value: unknown): TranslationBriefStatus | undefined {
  return value === 'ready' || value === 'missing' || value === 'failed' ? value : undefined
}

function normalizedError(
  error: { code?: string; message?: string } | undefined,
): { message: string; code?: string } | undefined {
  if (error === undefined) return undefined
  const message = typeof error.message === 'string' ? error.message.trim() : ''
  if (message.length === 0) return undefined
  const code = typeof error.code === 'string' ? error.code.trim() : ''
  return { message, ...(code.length === 0 ? {} : { code }) }
}

function errorCodeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' && code.trim().length > 0 ? code.trim() : undefined
}

function waitingPhaseOf(
  result: InlineTranslationResult,
): InlineTranslationWaitingPhase | undefined {
  if (!Array.isArray(result.units) || result.units.length > 0) return undefined
  if (
    result.waitingPhase === 'cache' ||
    result.waitingPhase === 'brief' ||
    result.waitingPhase === 'first-batch'
  ) {
    return result.waitingPhase
  }
  return undefined
}

/**
 * Pure response application with bounds checking: a late or malformed reply
 * may add accepted text only for ids that are still requested, and never
 * deletes a previously accepted translation.
 */
export function mergeAcceptedResponse(
  state: PageTranslationState,
  requested: readonly InlineSourceUnit[],
  result: InlineTranslationResult,
  options: { current?: readonly InlineSourceUnit[] } = {},
): PageTranslationState {
  const requestedById = new Map(requested.map((unit) => [unit.id, unit]))
  // T01 M5: an in-flight reply belongs to the source text that was sent. A
  // newer revision may reuse the same id with different text; never let an
  // older reply satisfy or fail that new revision.
  const currentById = new Map((options.current ?? requested).map((unit) => [unit.id, unit]))
  const matchingRequestedIds = requested
    .filter((unit) => {
      const current = currentById.get(unit.id)
      return current !== undefined && current.text === unit.text
    })
    .map((unit) => unit.id)
  const matchesCurrentSource = (unit: InlineSourceUnit): boolean => {
    const requestedUnit = requestedById.get(unit.id)
    if (requestedUnit === undefined || requestedUnit.text !== unit.text) return false
    const current = currentById.get(unit.id)
    return current !== undefined && current.text === unit.text
  }
  const isCurrentRequestedId = (id: string): boolean => {
    const requestedUnit = requestedById.get(id)
    if (requestedUnit === undefined) return false
    const current = currentById.get(id)
    return current !== undefined && current.text === requestedUnit.text
  }
  // T07 deferred pending ids were not attempted in this reply. They are not
  // "missing output" failures: keep them out of the failure merge so a later
  // request can still pick them up.
  const pendingIds = new Set(
    Array.isArray(result.pendingIds)
      ? result.pendingIds.filter(
          (id): id is string => typeof id === 'string' && isCurrentRequestedId(id),
        )
      : [],
  )
  // First-pass validation rejections are awaiting the single repair (or a
  // pause); they are not terminal failures yet. Marking them failed here used
  // to leak a failure when the user left before repair started.
  const rejectedItems =
    'rejected' in result && Array.isArray((result as { rejected?: unknown }).rejected)
      ? (result as InlineTranslationAttemptResult).rejected
      : []
  const awaitingRepairIds = new Set(
    rejectedItems
      .map((item) => (typeof item?.id === 'string' ? item.id : undefined))
      .filter((id): id is string => id !== undefined),
  )
  const safe: InlineTranslationResult = {
    ...result,
    units: result.units.filter(matchesCurrentSource),
    missingIds: result.missingIds.filter(
      (id) => isCurrentRequestedId(id) && !pendingIds.has(id) && !awaitingRepairIds.has(id),
    ),
    ...(Array.isArray(result.pendingIds)
      ? {
          pendingIds: result.pendingIds.filter(
            (id) => typeof id === 'string' && pendingIds.has(id),
          ),
        }
      : {}),
  }
  return applyTranslationResult(state, matchingRequestedIds, safe)
}

export class PageTranslationSession {
  private units: readonly InlineSourceUnit[] = EMPTY_UNITS
  /** Accepted translations are retained even while a media revision hides a unit. */
  private zh: Record<string, { text: string; zh: string }> = {}
  private failed: Record<string, { text: string; message: string }> = {}
  private active = false
  private halted = false
  private cancelled = false
  private refreshing = false
  private retrying = false
  private waitingPhase: InlineTranslationWaitingPhase | undefined
  private refreshError: string | undefined
  private refreshErrorCode: string | undefined
  private briefStatus: TranslationBriefStatus | undefined
  private error: string | undefined
  private errorCode: string | undefined
  private runningIds: string[] = []
  private running = 0
  private runSequence = 0
  private runner: Promise<void> | undefined
  private runController: AbortController | undefined
  private request: PageTranslationRequest | undefined
  private repair: PageTranslationRepair | undefined
  /** Rejected blocks paused by a passive page leave; repaired only if their source text is unchanged. */
  private pendingRepair: { token: string; texts: ReadonlyMap<string, string> } | undefined
  private repairing = false
  private readonly listeners = new Set<() => void>()
  private snapshot: PageTranslationSnapshot
  private revision = 0
  private disposed = false
  private readonly createRequestId: () => string
  /** Empty while opt-in diagnostics are off; never a synthetic placeholder UUID. */
  private attemptId: string
  /** Once a run starts (or rotates), later opt-in changes must not re-id that run. */
  private attemptIdLocked = false
  /** A throwing/invalid diagnostics getter degrades once to the silent path. */
  private diagnosticsFaulted = false

  constructor(
    readonly paperId: string,
    readonly page: number,
    private readonly options: PageTranslationSessionOptions = {},
  ) {
    this.createRequestId = options.createRequestId ?? newDiagnosticRequestId
    this.attemptId = this.nextAttemptId()
    this.attemptIdLocked = this.attemptId !== ''
    this.snapshot = this.buildSnapshot()
  }

  private diagnosticsEnabled(): boolean {
    if (this.diagnosticsFaulted) return false
    const enabled = this.options.diagnosticsEnabled
    try {
      return typeof enabled === 'function' ? enabled() === true : enabled === true
    } catch {
      // Never let an opt-in diagnostic probe break translation. Latch off for
      // this session (no error text/UUID/log leaving the engine).
      this.diagnosticsFaulted = true
      return false
    }
  }

  /** Only opt-in diagnostics allocate a correlation id (E01 zero-overhead path). */
  private nextAttemptId(): string {
    return this.diagnosticsEnabled() ? this.createRequestId() : ''
  }

  getSnapshot = (): PageTranslationSnapshot => this.snapshot

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** The closure may change after a component remount; in-flight work keeps its captured one. */
  configure(request: PageTranslationRequest, repair?: PageTranslationRepair): void {
    this.request = request
    this.repair = repair
  }

  /**
   * Update the visible transatable units. Removed ids are kept in memory for
   * reuse if a later media revision reveals them again, but no longer count.
   */
  setUnits(units: readonly InlineSourceUnit[]): void {
    if (this.disposed) return
    const next = units.filter((unit) => unit.text.trim().length > 0)
    const same =
      next.length === this.units.length &&
      next.every((unit, index) => {
        const previous = this.units[index]
        return (
          previous !== undefined &&
          previous.id === unit.id &&
          previous.text === unit.text &&
          previous.kind === unit.kind
        )
      })
    if (same) return
    const byId = new Map(next.map((unit) => [unit.id, unit]))
    for (const [id, entry] of Object.entries(this.zh)) {
      const unit = byId.get(id)
      if (unit === undefined || unit.text !== entry.text) delete this.zh[id]
    }
    for (const [id, entry] of Object.entries(this.failed)) {
      const unit = byId.get(id)
      if (unit === undefined || unit.text !== entry.text) delete this.failed[id]
    }
    this.units = next
    // A failure recorded for a block that is now removed or rewritten must
    // not keep the old run halted (or surface as a ghost error) when every
    // remaining current block already has a valid translation. Legitimate
    // failures for still-current blocks remain in `this.failed` and survive.
    this.settleResolvedFailure()
    this.emit()
    this.pump()
  }

  /**
   * Passive deactivation (leaving the page) does not invalidate the run: the
   * in-flight batch may finish and be stored, but no new batch starts.
   */
  setActive(active: boolean): void {
    if (this.disposed || this.active === active) return
    this.active = active
    this.emit()
    if (active) this.pump()
  }

  /** One-shot redo: old accepted text stays visible until replacements pass checks. */
  refresh(requestId?: string): void {
    if (this.disposed) return
    if (classifyInlineTranslationError(this.refreshErrorCode ?? this.errorCode) !== 'retryable') {
      return
    }
    this.abortActiveRun()
    this.attemptId = requestId ?? this.nextAttemptId()
    this.attemptIdLocked = true
    this.runSequence += 1
    this.pendingRepair = undefined
    this.failed = {}
    this.halted = false
    this.cancelled = false
    this.error = undefined
    this.errorCode = undefined
    this.refreshing = true
    this.retrying = false
    this.waitingPhase = undefined
    this.refreshError = undefined
    this.refreshErrorCode = undefined
    this.runningIds = []
    this.running = 0
    this.repairing = false
    this.emit()
    this.pump()
  }

  /** Explicitly retry only blocks that do not have an accepted translation. */
  retry(requestId?: string): void {
    if (this.disposed) return
    if (classifyInlineTranslationError(this.refreshErrorCode ?? this.errorCode) !== 'retryable') {
      return
    }
    this.abortActiveRun()
    this.attemptId = requestId ?? this.nextAttemptId()
    this.attemptIdLocked = true
    this.runSequence += 1
    this.pendingRepair = undefined
    this.halted = false
    this.cancelled = false
    this.error = undefined
    this.errorCode = undefined
    this.repairing = false
    this.waitingPhase = undefined
    this.refreshErrorCode = undefined
    if (this.refreshError !== undefined) {
      this.refreshError = undefined
      this.refreshing = true
    }
    for (const unit of this.units) {
      if (this.acceptedFor(unit) === undefined) delete this.failed[unit.id]
    }
    this.retrying = this.units.some((unit) => this.acceptedFor(unit) === undefined)
    this.emit()
    this.pump()
  }

  /** User stop, paper switch or disposal: no future batch may start. */
  cancel(): void {
    if (this.disposed) return
    this.abortActiveRun()
    this.runSequence += 1
    this.pendingRepair = undefined
    this.halted = true
    this.cancelled = true
    this.errorCode = undefined
    this.refreshErrorCode = undefined
    this.waitingPhase = undefined
    this.retrying = false
    this.runningIds = []
    this.running = 0
    this.repairing = false
    this.refreshing = false
    this.emit()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposeInternal()
    this.listeners.clear()
  }

  /** Test hook: wait until the current run loop has settled. */
  async idle(): Promise<void> {
    // retry()/refresh() may be queued behind an aborted runner; wait for that
    // successor as well so callers observe the real settled state.
    while (this.runner !== undefined) {
      const runner = this.runner
      await runner.catch(() => undefined)
      if (this.runner === runner) break
    }
  }

  private disposeInternal(): void {
    this.abortActiveRun()
    this.runSequence += 1
    this.pendingRepair = undefined
    this.halted = true
    this.cancelled = true
    this.errorCode = undefined
    this.refreshErrorCode = undefined
    this.waitingPhase = undefined
    this.retrying = false
    this.runningIds = []
    this.running = 0
    this.repairing = false
    this.disposed = true
  }

  private abortActiveRun(): void {
    const controller = this.runController
    if (controller !== undefined && !controller.signal.aborted) controller.abort()
  }

  private pump(): void {
    if (
      this.disposed ||
      !this.active ||
      this.halted ||
      this.cancelled ||
      this.request === undefined ||
      this.runner !== undefined
    ) {
      return
    }
    if (this.nextPendingBatch(this.refreshing, new Set()).length === 0) {
      if (this.refreshing) {
        this.refreshing = false
        this.emit()
      }
      return
    }
    const runId = this.runSequence
    const request = this.request
    const repair = this.repair
    // If diagnostics were enabled after mount but before the first real pump,
    // the run may start with an id. Once a run has started (even id-free), a
    // later Host ping never retroactively assigns one to that same run; only
    // refresh/retry rotates in an id for the next run.
    if (!this.attemptIdLocked) {
      this.attemptIdLocked = true
      this.attemptId = this.nextAttemptId()
    }
    const attemptId = this.attemptId
    const controller = new AbortController()
    this.runController = controller
    const runner = this.runLoop(runId, request, repair, attemptId, controller.signal).finally(
      () => {
        if (this.runController === controller) this.runController = undefined
        if (this.runner === runner) {
          this.runner = undefined
        }
        // Explicit cancel/retry/refresh advance runSequence. A successor requested
        // while the old runner was still aborting starts here, only after it settled.
        if (this.active && !this.halted && !this.cancelled && this.request !== undefined) {
          if (this.hasPending() || this.refreshing) this.pump()
        }
      },
    )
    this.runner = runner
  }

  private async runLoop(
    runId: number,
    request: PageTranslationRequest,
    repair: PageTranslationRepair | undefined,
    attemptId: string,
    signal: AbortSignal,
  ): Promise<void> {
    const attempted = new Set<string>()
    /** Ids already deferred once in this run; a second defer without progress is a stall. */
    const deferred = new Set<string>()
    const resumeRepair = this.pendingRepair
    this.pendingRepair = undefined
    if (resumeRepair !== undefined && repair !== undefined) {
      const candidates = this.units.filter(
        (unit) =>
          resumeRepair.texts.get(unit.id) === unit.text &&
          this.acceptedFor(unit) === undefined &&
          this.failedFor(unit) === undefined,
      )
      if (candidates.length > 0) {
        const ids = candidates.map((unit) => unit.id)
        this.runningIds = ids
        for (const id of ids) attempted.add(id)
        this.running = 1
        this.repairing = true
        this.error = undefined
        this.errorCode = undefined
        this.emit()
        let repaired: InlineTranslationRepairResult | undefined
        try {
          repaired = await repair(
            { repairToken: resumeRepair.token, id: this.paperId, page: this.page },
            { requestId: attemptId, signal },
          )
        } catch {
          if (runId !== this.runSequence || this.disposed || signal.aborted) return
          // The single-use token may have expired while the page was away.
          // Re-run these ids as ordinary first-pass work instead of failing.
          for (const id of ids) attempted.delete(id)
          this.running = 0
          this.runningIds = []
          this.repairing = false
          if (!this.active) {
            this.emit()
            return
          }
          this.emit()
        }
        if (repaired !== undefined) {
          if (runId !== this.runSequence || this.disposed || signal.aborted) return
          const repairedState = mergeAcceptedResponse(this.currentState(), candidates, repaired, {
            current: this.units,
          })
          this.ingestState(repairedState)
          this.briefStatus = recordBriefStatus(repaired.briefStatus) ?? this.briefStatus
          this.running = 0
          this.runningIds = []
          this.repairing = false
          if (!this.active) {
            // Left again during the repair: keep accepted blocks, leave any
            // remaining ids pending for an ordinary retry on the next return.
            this.settleResolvedFailure()
            this.emit()
            return
          }
          const remaining = candidates.filter((unit) => this.isCurrentMissing(unit))
          if (remaining.length > 0) {
            const rejection = repaired.rejected.find((item) =>
              remaining.some((unit) => unit.id === item.id),
            )
            const repairedFailure = normalizedError(repaired.error)
            const message =
              repairedFailure?.message ??
              rejection?.issues[0]?.message ??
              REPAIR_MISSING_TRANSLATION_MESSAGE
            const code = repairedFailure !== undefined ? repairedFailure.code : undefined
            const failedState = applyTranslationFailure(
              this.currentState(),
              remaining.map((unit) => unit.id),
              message,
            )
            this.ingestState(failedState)
            this.error = message
            this.errorCode = code
            if (this.refreshing) {
              this.refreshError = message
              this.refreshErrorCode = code
              this.refreshing = false
            }
            this.halted = true
            this.emit()
            return
          }
          this.settleResolvedFailure()
          this.emit()
        }
      }
    }
    while (
      !this.disposed &&
      this.active &&
      !this.halted &&
      !this.cancelled &&
      runId === this.runSequence
    ) {
      const force = this.refreshing
      const batch = this.nextPendingBatch(force, attempted)
      if (batch.length === 0) break
      this.runningIds = batch.map((unit) => unit.id)
      for (const id of this.runningIds) attempted.add(id)
      this.running = 1
      this.error = undefined
      this.errorCode = undefined
      this.emit()
      let result: InlineTranslationResult
      const seenWaiting = new Set<InlineTranslationWaitingPhase>()
      let waitingAck: InlineTranslationWaitingPhase | undefined
      try {
        for (;;) {
          const response = await request(batch, {
            force,
            requestId: attemptId,
            signal,
            acceptWaitingPhases: true,
            ...(waitingAck === undefined ? {} : { acknowledgedWaitingPhase: waitingAck }),
          })
          if (runId !== this.runSequence || this.disposed) return
          const waiting = waitingPhaseOf(response)
          if (waiting === undefined) {
            this.waitingPhase = undefined
            result = response
            break
          }
          const stillCurrent = force
            ? batch.some((unit) => this.isCurrentSource(unit))
            : batch.some((unit) => this.isCurrentMissing(unit))
          if (!this.active || !stillCurrent) {
            // Passive leave/late media: do not send another handshake RPC or
            // start model work off-page. A forced refresh intentionally keeps
            // already-accepted old drafts in its batch, so it must test source
            // currency instead of `isCurrentMissing` (which is false for all
            // of those units and previously stopped the handshake after cache).
            this.waitingPhase = undefined
            this.running = 0
            this.runningIds = []
            this.repairing = false
            if (!this.active) {
              this.refreshing = false
              this.retrying = false
            }
            this.emit()
            return
          }
          if (seenWaiting.has(waiting) || seenWaiting.size >= 3) {
            // A Host must advance cache -> brief? -> first-batch -> real result.
            // Bound retries so a broken/legacy peer can never trap this run in
            // an infinite waiting/resend loop.
            this.waitingPhase = undefined
            this.running = 0
            this.runningIds = []
            this.repairing = false
            const failedNow = batch.filter((unit) => this.isCurrentSource(unit))
            if (failedNow.length > 0) {
              this.ingestState(
                applyTranslationFailure(
                  this.currentState(),
                  failedNow.map((unit) => unit.id),
                  WAITING_PROTOCOL_ERROR_MESSAGE,
                ),
              )
              this.error = WAITING_PROTOCOL_ERROR_MESSAGE
              this.errorCode = undefined
              this.halted = true
            }
            if (this.refreshing) {
              this.refreshError = WAITING_PROTOCOL_ERROR_MESSAGE
              this.refreshErrorCode = undefined
            }
            this.refreshing = false
            this.retrying = false
            this.emit()
            return
          }
          seenWaiting.add(waiting)
          waitingAck = waiting
          this.waitingPhase = waiting
          this.emit()
        }
      } catch (error) {
        if (runId !== this.runSequence || this.disposed || signal.aborted) return
        this.waitingPhase = undefined
        this.running = 0
        this.runningIds = []
        // A failure belongs to this run only while at least one requested
        // block still exists with the exact source text that was sent. Removed
        // or rewritten blocks must neither poison new text nor halt its work.
        const failedNow = batch.filter((unit) => this.isCurrentSource(unit))
        if (failedNow.length === 0) {
          this.settleResolvedFailure()
          this.emit()
          return
        }
        const message = errorMessageOf(error)
        const next = applyTranslationFailure(
          this.currentState(),
          failedNow.map((unit) => unit.id),
          message,
        )
        this.ingestState(next)
        const code = errorCodeOf(error)
        this.error = message
        this.errorCode = code
        if (this.refreshing) {
          this.refreshError = message
          this.refreshErrorCode = code
        }
        this.halted = true
        if (this.refreshing) this.refreshing = false
        this.emit()
        return
      }
      if (runId !== this.runSequence || this.disposed) return
      const safe = mergeAcceptedResponse(this.currentState(), batch, result, {
        current: this.units,
      })
      this.ingestState(safe)
      this.briefStatus = recordBriefStatus(result.briefStatus) ?? this.briefStatus
      // Late media can refine units or rewrite text while a request is in
      // flight (T01): only current units with the same source text and no
      // valid translation may fail, enter repair or be requested again.
      let missing = batch.filter((unit) => this.isCurrentMissing(unit))
      // Publish passing blocks before the Host spends another model call on
      // the rejected subset. A cancelled/timed-out repair keeps this snapshot.
      this.emit()
      // T07 deferred partial: the Host may return cached blocks now and leave
      // some requested ids pending for the next attempt. Pending ids are not
      // failures; re-queue each once so this run continues with only the
      // missing blocks. Repeating a pending id without accepting anything new
      // is a protocol stall and falls through to the normal failure path.
      const pending = new Set<string>()
      const stalled = new Set<string>()
      for (const id of Array.isArray(result.pendingIds) ? result.pendingIds : []) {
        if (typeof id !== 'string' || !missing.some((unit) => unit.id === id)) continue
        if (deferred.has(id)) stalled.add(id)
        else pending.add(id)
      }
      for (const id of pending) {
        deferred.add(id)
        attempted.delete(id)
      }
      const realMissing = missing.filter((unit) => !pending.has(unit.id))
      if (realMissing.length === 0 && pending.size > 0) continue
      missing = realMissing
      let repairError: string | undefined
      let repairErrorCode: string | undefined
      const attemptResult = result as Partial<InlineTranslationAttemptResult>
      const repairToken =
        typeof attemptResult.repairToken === 'string' ? attemptResult.repairToken : undefined
      const attemptError = normalizedError(attemptResult.error)
      if (!this.active && missing.length > 0) {
        // Passive deactivation (page flip/unmount) is not a failure. Keep
        // accepted blocks, do not call repair in the background, and retain a
        // rejected subset for one targeted repair when the page returns.
        if (repairToken !== undefined && repair !== undefined) {
          const rejected =
            'rejected' in result && Array.isArray(result.rejected)
              ? (result.rejected as InlineTranslationAttemptResult['rejected'])
              : undefined
          const repairableIds = new Set(
            rejected === undefined
              ? missing.map((unit) => unit.id)
              : rejected
                  .filter((item) => missing.some((unit) => unit.id === item.id))
                  .map((item) => item.id),
          )
          if (repairableIds.size > 0) {
            this.pendingRepair = {
              token: repairToken,
              texts: new Map(
                missing
                  .filter((unit) => repairableIds.has(unit.id))
                  .map((unit) => [unit.id, unit.text]),
              ),
            }
          }
        }
        this.running = 0
        this.runningIds = []
        this.repairing = false
        this.emit()
        return
      }
      if (missing.length > 0) {
        // Re-check right before repair starts: a listener/update may already
        // have removed or rewritten a candidate while the first pass replied.
        missing = missing.filter((unit) => this.isCurrentMissing(unit))
      }
      if (missing.length > 0 && repairToken !== undefined && repair !== undefined) {
        this.repairing = true
        this.emit()
        try {
          const repaired = await repair(
            {
              repairToken,
              id: this.paperId,
              page: this.page,
            },
            { requestId: attemptId, signal },
          )
          if (runId !== this.runSequence || this.disposed || signal.aborted) return
          const repairedState = mergeAcceptedResponse(this.currentState(), missing, repaired, {
            current: this.units,
          })
          this.ingestState(repairedState)
          this.briefStatus = recordBriefStatus(repaired.briefStatus) ?? this.briefStatus
          // Re-filter after the await: covered/removed/rewritten units may not
          // decide repair errors, halt state or a retry. Only still-current
          // same-text units without an accepted translation remain missing.
          missing = missing.filter((unit) => this.isCurrentMissing(unit))
          this.repairing = false
          if (!this.active && missing.length > 0) {
            // Passive leave during repair: keep newly accepted blocks, leave
            // the rest pending instead of recording a failure off-page.
            this.running = 0
            this.runningIds = []
            this.settleResolvedFailure()
            this.emit()
            return
          }
          if (missing.length > 0) {
            const rejection = repaired.rejected.find((item) =>
              missing.some((unit) => unit.id === item.id),
            )
            const repairedFailure = normalizedError(repaired.error)
            if (repairedFailure !== undefined) {
              repairError = repairedFailure.message
              repairErrorCode = repairedFailure.code
            } else if (rejection?.issues[0]?.message !== undefined) {
              repairError = rejection.issues[0].message
            } else if (attemptError !== undefined) {
              repairError = attemptError.message
              repairErrorCode = attemptError.code
            } else {
              repairError = REPAIR_MISSING_TRANSLATION_MESSAGE
            }
          } else {
            this.settleResolvedFailure()
          }
        } catch (error) {
          if (runId !== this.runSequence || this.disposed || signal.aborted) return
          if (!this.active) {
            // Do not turn an off-page repair failure into failed blocks; a
            // later return retries the remaining ids as ordinary work.
            this.repairing = false
            this.running = 0
            this.runningIds = []
            this.settleResolvedFailure()
            this.emit()
            return
          }
          // Only a still-current, still-untranslated candidate may turn a
          // thrown repair into a visible error/halt. A removed or rewritten
          // unit that was the cause leaves the visible text complete.
          missing = missing.filter((unit) => this.isCurrentMissing(unit))
          if (missing.length > 0) {
            repairError = errorMessageOf(error)
            repairErrorCode = errorCodeOf(error)
          }
        }
        this.repairing = false
      } else if (missing.length > 0) {
        const rejection =
          'rejected' in result && Array.isArray(result.rejected)
            ? (result.rejected as InlineTranslationAttemptResult['rejected'])
            : undefined
        if (stalled.size > 0) {
          repairError = '翻译服务重复返回待处理段落，已停止等待；请重试'
        } else if (attemptError !== undefined) {
          repairError = attemptError.message
          repairErrorCode = attemptError.code
        } else {
          repairError =
            rejection?.find((item) => missing.some((unit) => unit.id === item.id))?.issues[0]
              ?.message ?? MISSING_TRANSLATION_MESSAGE
        }
      }
      this.running = 0
      this.runningIds = []
      if (missing.length > 0) {
        const failedState = applyTranslationFailure(
          this.currentState(),
          missing.map((unit) => unit.id),
          repairError ?? MISSING_TRANSLATION_MESSAGE,
        )
        this.ingestState(failedState)
        this.error = repairError ?? MISSING_TRANSLATION_MESSAGE
        this.errorCode = repairErrorCode
        if (this.refreshing) {
          this.refreshError = this.error
          this.refreshErrorCode = this.errorCode
          this.refreshing = false
        }
        this.halted = true
      } else {
        this.settleResolvedFailure()
      }
      this.emit()
      if (missing.length > 0) return
    }
    if (
      runId === this.runSequence &&
      this.refreshing &&
      this.nextPendingBatch(true, attempted).length === 0
    ) {
      this.refreshing = false
      this.error = undefined
      this.errorCode = undefined
      this.emit()
    }
    if (runId === this.runSequence && this.running > 0) {
      this.running = 0
      this.runningIds = []
      this.repairing = false
      this.emit()
    }
  }

  private nextPendingBatch(
    includeAccepted = false,
    attempted: ReadonlySet<string> = new Set(),
  ): InlineSourceUnit[] {
    const candidates = this.units.filter((unit) => {
      if (attempted.has(unit.id)) return false
      if (!includeAccepted && this.acceptedFor(unit) !== undefined) return false
      return this.failedFor(unit) === undefined
    })
    if (candidates.length === 0) return []
    const maxChars = Math.max(120, this.options.maxChars ?? 1600)
    const maxUnits = Math.max(1, this.options.maxUnits ?? 6)
    const batch: InlineSourceUnit[] = []
    let chars = 0
    for (const unit of candidates) {
      if (batch.length > 0 && (batch.length >= maxUnits || chars + unit.text.length > maxChars)) {
        break
      }
      batch.push(unit)
      chars += unit.text.length
    }
    return batch
  }

  private hasPending(): boolean {
    return this.units.some(
      (unit) => this.acceptedFor(unit) === undefined && this.failedFor(unit) === undefined,
    )
  }

  /** Translation available for this exact unit id + source text, and non-empty. */
  private acceptedFor(unit: InlineSourceUnit): string | undefined {
    const entry = this.zh[unit.id]
    if (entry === undefined || entry.text !== unit.text) return undefined
    const value = entry.zh.trim()
    return value.length > 0 ? value : undefined
  }

  /** Failed marker only applies to the exact source text that failed. */
  private failedFor(unit: InlineSourceUnit): string | undefined {
    if (this.acceptedFor(unit) !== undefined) return undefined
    const entry = this.failed[unit.id]
    return entry !== undefined && entry.text === unit.text ? entry.message : undefined
  }

  private isCurrentSource(unit: InlineSourceUnit): boolean {
    return this.units.some((live) => live.id === unit.id && live.text === unit.text)
  }

  private isCurrentMissing(unit: InlineSourceUnit): boolean {
    return this.isCurrentSource(unit) && this.acceptedFor(unit) === undefined
  }

  /**
   * Clear a failure boundary only when every remaining current block is in a
   * valid state (already translated or no longer failed). A prior forced
   * refresh failure is intentionally preserved: T09b keeps "old draft kept,
   * refresh failed" visible until a real retry/refresh settles it.
   */
  private settleResolvedFailure(): void {
    if (this.cancelled || this.refreshError !== undefined) return
    if (this.units.some((unit) => this.failedFor(unit) !== undefined)) return
    this.halted = false
    this.error = undefined
    this.errorCode = undefined
    this.retrying = false
  }

  private currentState(): PageTranslationState {
    const zh: Record<string, string> = {}
    const failed: Record<string, string> = {}
    for (const unit of this.units) {
      const accepted = this.acceptedFor(unit)
      if (accepted !== undefined) {
        zh[unit.id] = accepted
        continue
      }
      const failure = this.failedFor(unit)
      if (failure !== undefined) failed[unit.id] = failure
    }
    return { zh, failed }
  }

  private ingestState(state: PageTranslationState): void {
    const byId = new Map(this.units.map((unit) => [unit.id, unit]))
    for (const [id, zh] of Object.entries(state.zh)) {
      const unit = byId.get(id)
      if (unit === undefined) continue
      if (zh.trim().length > 0) this.zh[id] = { text: unit.text, zh: zh.trim() }
    }
    for (const [id, message] of Object.entries(state.failed)) {
      const unit = byId.get(id)
      if (unit === undefined || this.acceptedFor(unit) !== undefined) continue
      this.failed[id] = { text: unit.text, message }
    }
  }

  private buildSnapshot(): PageTranslationSnapshot {
    const zh: Record<string, string> = {}
    const failed: Record<string, string> = {}
    let translated = 0
    let failedCount = 0
    let pending = 0
    for (const unit of this.units) {
      const accepted = this.acceptedFor(unit)
      if (accepted !== undefined) {
        zh[unit.id] = accepted
        translated += 1
        continue
      }
      const failure = this.failedFor(unit)
      if (failure !== undefined) {
        failed[unit.id] = failure
        failedCount += 1
      } else {
        pending += 1
      }
    }
    let phase: PageTranslationPhase = 'idle'
    if (this.units.length === 0) phase = 'empty'
    else if (this.cancelled) phase = 'cancelled'
    else if (this.running > 0) phase = this.repairing ? 'repairing' : 'translating'
    else if (pending === 0 && failedCount === 0) phase = 'complete'
    else if (this.halted || failedCount > 0 || this.error !== undefined) phase = 'waitingRetry'
    else if (this.active) phase = 'queued'
    else phase = 'paused'
    return {
      units: this.units,
      zh,
      failed,
      phase,
      inFlight: this.running,
      runningIds: [...this.runningIds],
      total: this.units.length,
      translated,
      failedCount,
      pending,
      ...(this.error === undefined ? {} : { error: this.error }),
      ...(this.error === undefined || this.errorCode === undefined
        ? {}
        : { errorCode: this.errorCode }),
      refreshing: this.refreshing,
      ...(this.refreshError === undefined ? {} : { refreshError: this.refreshError }),
      ...(this.refreshError === undefined || this.refreshErrorCode === undefined
        ? {}
        : { refreshErrorCode: this.refreshErrorCode }),
      ...(this.briefStatus === undefined ? {} : { briefStatus: this.briefStatus }),
      ...(this.waitingPhase === undefined ? {} : { waitingPhase: this.waitingPhase }),
      retrying: this.retrying,
      attemptId: this.attemptId,
      revision: this.revision,
    }
  }

  private emit(): void {
    this.revision += 1
    this.snapshot = this.buildSnapshot()
    for (const listener of this.listeners) {
      try {
        listener()
      } catch {
        // A broken subscriber must not stop translation progress.
      }
    }
  }
}
