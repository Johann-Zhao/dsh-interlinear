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
  TranslationBriefStatus,
} from '../../shared/translate.js'
import {
  applyTranslationFailure,
  applyTranslationResult,
  errorMessageOf,
  type PageTranslationState,
} from './translation.js'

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
  /** Random id correlating opt-in timing diagnostics for the current run. */
  readonly attemptId: string
  readonly revision: number
}

export interface PageTranslationSessionOptions {
  maxChars?: number
  maxUnits?: number
  /** Test hook; defaults to a random UUID. */
  createRequestId?: () => string
}

export type PageTranslationRequest = (
  units: readonly InlineSourceUnit[],
  options: { force: boolean; requestId: string; signal: AbortSignal },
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

/**
 * Pure response application with bounds checking: a late or malformed reply
 * may add accepted text only for ids that are still requested, and never
 * deletes a previously accepted translation.
 */
export function mergeAcceptedResponse(
  state: PageTranslationState,
  requested: readonly InlineSourceUnit[],
  result: InlineTranslationResult,
): PageTranslationState {
  const requestedIds = new Set(requested.map((unit) => unit.id))
  // T07 deferred pending ids were not attempted in this reply. They are not
  // "missing output" failures: keep them out of the failure merge so a later
  // request can still pick them up.
  const pendingIds = new Set(
    Array.isArray(result.pendingIds)
      ? result.pendingIds.filter((id): id is string => typeof id === 'string')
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
    units: result.units.filter((unit) => requestedIds.has(unit.id)),
    missingIds: result.missingIds.filter(
      (id) => requestedIds.has(id) && !pendingIds.has(id) && !awaitingRepairIds.has(id),
    ),
  }
  return applyTranslationResult(state, [...requestedIds], safe)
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
  /** Rejected blocks paused by a passive page leave; repaired when the page returns. */
  private pendingRepair: { token: string; ids: ReadonlySet<string> } | undefined
  private repairing = false
  private readonly listeners = new Set<() => void>()
  private snapshot: PageTranslationSnapshot
  private revision = 0
  private disposed = false
  private readonly createRequestId: () => string
  private attemptId: string

  constructor(
    readonly paperId: string,
    readonly page: number,
    private readonly options: PageTranslationSessionOptions = {},
  ) {
    this.createRequestId = options.createRequestId ?? newDiagnosticRequestId
    this.attemptId = this.createRequestId()
    this.snapshot = this.buildSnapshot()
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
    this.abortActiveRun()
    this.attemptId = requestId ?? this.createRequestId()
    this.runSequence += 1
    this.pendingRepair = undefined
    this.failed = {}
    this.halted = false
    this.cancelled = false
    this.error = undefined
    this.errorCode = undefined
    this.refreshing = true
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
    this.abortActiveRun()
    this.attemptId = requestId ?? this.createRequestId()
    this.runSequence += 1
    this.pendingRepair = undefined
    this.halted = false
    this.cancelled = false
    this.error = undefined
    this.errorCode = undefined
    this.repairing = false
    this.refreshErrorCode = undefined
    if (this.refreshError !== undefined) {
      this.refreshError = undefined
      this.refreshing = true
    }
    for (const unit of this.units) {
      if (this.zh[unit.id] === undefined) delete this.failed[unit.id]
    }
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
          resumeRepair.ids.has(unit.id) &&
          (this.zh[unit.id]?.zh ?? '').trim().length === 0 &&
          this.failed[unit.id] === undefined,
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
          const repairedState = mergeAcceptedResponse(this.currentState(), candidates, repaired)
          this.ingestState(repairedState)
          this.briefStatus = recordBriefStatus(repaired.briefStatus) ?? this.briefStatus
          this.running = 0
          this.runningIds = []
          this.repairing = false
          if (!this.active) {
            // Left again during the repair: keep accepted blocks, leave any
            // remaining ids pending for an ordinary retry on the next return.
            this.emit()
            return
          }
          const remaining = candidates.filter(
            (unit) => (repairedState.zh[unit.id] ?? '').trim().length === 0,
          )
          if (remaining.length > 0) {
            const rejection = repaired.rejected.find((item) =>
              remaining.some((unit) => unit.id === item.id),
            )
            const repairedFailure = normalizedError(repaired.error)
            const message =
              repairedFailure?.message ?? rejection?.issues[0]?.message ?? '模型没有返回全部译文'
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
      try {
        result = await request(batch, { force, requestId: attemptId, signal })
      } catch (error) {
        if (runId !== this.runSequence || this.disposed || signal.aborted) return
        const message = errorMessageOf(error)
        const state = this.currentState()
        const next = applyTranslationFailure(state, this.runningIds, message)
        this.ingestState(next)
        const code = errorCodeOf(error)
        this.error = message
        this.errorCode = code
        if (this.refreshing) {
          this.refreshError = message
          this.refreshErrorCode = code
        }
        this.halted = true
        this.running = 0
        this.runningIds = []
        if (this.refreshing) this.refreshing = false
        this.emit()
        return
      }
      if (runId !== this.runSequence || this.disposed) return
      const safe = mergeAcceptedResponse(this.currentState(), batch, result)
      this.ingestState(safe)
      this.briefStatus = recordBriefStatus(result.briefStatus) ?? this.briefStatus
      let missing = batch.filter((unit) => (safe.zh[unit.id] ?? '').trim().length === 0)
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
            this.pendingRepair = { token: repairToken, ids: repairableIds }
          }
        }
        this.running = 0
        this.runningIds = []
        this.repairing = false
        this.emit()
        return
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
          const repairedState = mergeAcceptedResponse(this.currentState(), missing, repaired)
          this.ingestState(repairedState)
          this.briefStatus = recordBriefStatus(repaired.briefStatus) ?? this.briefStatus
          missing = missing.filter((unit) => (repairedState.zh[unit.id] ?? '').trim().length === 0)
          if (!this.active && missing.length > 0) {
            // Passive leave during repair: keep newly accepted blocks, leave
            // the rest pending instead of recording a failure off-page.
            this.repairing = false
            this.running = 0
            this.runningIds = []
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
              repairError = '模型没有返回全部译文'
            }
          }
        } catch (error) {
          if (runId !== this.runSequence || this.disposed || signal.aborted) return
          if (!this.active) {
            // Do not turn an off-page repair failure into failed blocks; a
            // later return retries the remaining ids as ordinary work.
            this.repairing = false
            this.running = 0
            this.runningIds = []
            this.emit()
            return
          }
          repairError = errorMessageOf(error)
          repairErrorCode = errorCodeOf(error)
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
          repairError = rejection?.[0]?.issues[0]?.message ?? '模型没有返回全部译文'
        }
      }
      this.running = 0
      this.runningIds = []
      if (missing.length > 0) {
        const failedState = applyTranslationFailure(
          this.currentState(),
          missing.map((unit) => unit.id),
          repairError ?? '模型没有返回全部译文',
        )
        this.ingestState(failedState)
        this.error = repairError ?? '模型没有返回全部译文'
        this.errorCode = repairErrorCode
        if (this.refreshing) {
          this.refreshError = this.error
          this.refreshErrorCode = this.errorCode
          this.refreshing = false
        }
        this.halted = true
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
      if (!includeAccepted && this.zh[unit.id] !== undefined) return false
      return this.failed[unit.id] === undefined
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
      (unit) => this.zh[unit.id] === undefined && this.failed[unit.id] === undefined,
    )
  }

  private currentState(): PageTranslationState {
    const zh: Record<string, string> = {}
    const failed: Record<string, string> = {}
    for (const unit of this.units) {
      const accepted = this.zh[unit.id]
      if (accepted !== undefined) {
        zh[unit.id] = accepted.zh
        continue
      }
      const failedEntry = this.failed[unit.id]
      if (failedEntry !== undefined) failed[unit.id] = failedEntry.message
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
      if (unit === undefined || this.zh[id] !== undefined) continue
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
      const accepted = this.zh[unit.id]
      if (accepted !== undefined) {
        zh[unit.id] = accepted.zh
        translated += 1
        continue
      }
      const failure = this.failed[unit.id]
      if (failure !== undefined) {
        failed[unit.id] = failure.message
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
