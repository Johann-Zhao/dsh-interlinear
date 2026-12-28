/**
 * T07 in-flight model-call coalescing.
 *
 * Identical provider requests (same scope/recipe + exact prompt/model) share
 * one `LlmTextPort.complete` invocation. Each waiter keeps its own timeout and
 * AbortSignal: cancelling or timing out one caller only detaches that waiter;
 * the shared provider signal is aborted only when the last waiter leaves.
 *
 * The map entry is removed as soon as the underlying invocation settles or
 * its last waiter detaches, so completed/failed calls are never reused.
 * Runs are keyed by the concrete LlmTextPort object identity (WeakMap) plus
 * the request key: two different ports never share a call even when their
 * scope/prompt/model are identical.
 */
import { createHash } from 'node:crypto'
import type { LlmTextPort, LlmTextRequest } from '../llm/port.js'

interface SharedModelRun {
  controller: AbortController
  promise?: Promise<string>
  waiters: Set<symbol>
  deltaListeners: Map<symbol, (chars: number) => void>
}

export interface SharedModelCallOptions {
  /** Stable hash of the operation scope + exact prompt/model, excluding observers. */
  key: string
  llm: LlmTextPort
  request: LlmTextRequest
  signal?: AbortSignal
  /** Per-waiter deadline. Omit when the caller has an outer deadline wrapper. */
  timeoutMs?: number
  timeoutError?: () => unknown
  cancelError?: () => unknown
}

const sharedRunsByLlm = new WeakMap<LlmTextPort, Map<string, SharedModelRun>>()

function removeSharedRun(llm: LlmTextPort, key: string, run: SharedModelRun): void {
  const runs = sharedRunsByLlm.get(llm)
  if (runs === undefined || runs.get(key) !== run) return
  runs.delete(key)
  if (runs.size === 0) sharedRunsByLlm.delete(llm)
}

/** Hash the exact model request together with its recipe/document scope. */
export function sharedModelKey(scope: string, request: LlmTextRequest): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        scope,
        request.system,
        request.user,
        request.model ?? null,
        request.temperature ?? null,
      ]),
    )
    .digest('hex')
}

function defaultAbortError(): unknown {
  return new DOMException('Aborted', 'AbortError')
}

export function completeSharedModelCall(options: SharedModelCallOptions): Promise<string> {
  const { key, llm, request, signal, timeoutMs, timeoutError, cancelError } = options
  if (signal?.aborted === true) {
    return Promise.reject(cancelError ? cancelError() : defaultAbortError())
  }

  const waiter = Symbol(key)
  let runs = sharedRunsByLlm.get(llm)
  if (runs === undefined) {
    runs = new Map<string, SharedModelRun>()
    sharedRunsByLlm.set(llm, runs)
  }
  const llmRuns = runs
  let run = llmRuns.get(key)
  const created = run === undefined
  if (run === undefined) {
    const controller = new AbortController()
    run = {
      controller,
      waiters: new Set(),
      deltaListeners: new Map(),
    }
    llmRuns.set(key, run)
  }
  const active = run
  active.waiters.add(waiter)
  if (request.onFirstDelta !== undefined) {
    active.deltaListeners.set(waiter, request.onFirstDelta)
  }

  if (created) {
    const mergedRequest: LlmTextRequest = {
      system: request.system,
      user: request.user,
      ...(request.model === undefined ? {} : { model: request.model }),
      ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
      // Fan out progress to every active waiter. Listeners may join after the
      // call starts; they receive subsequent deltas only.
      onFirstDelta: (chars: number) => {
        for (const listener of [...active.deltaListeners.values()]) {
          try {
            listener(chars)
          } catch {
            // Diagnostics observers must never break the shared model call.
          }
        }
      },
    }
    let promise: Promise<string>
    try {
      promise = Promise.resolve(llm.complete(mergedRequest, active.controller.signal))
    } catch (error) {
      promise = Promise.reject(error)
    }
    active.promise = promise
    const cleanup = (): void => {
      removeSharedRun(llm, key, active)
    }
    // Registered before any waiter handler, so settling removes the map entry
    // before a new request can observe a reusable completed call.
    void promise.then(cleanup, cleanup)
  }
  const sharedPromise = active.promise
  if (sharedPromise === undefined) {
    return Promise.reject(new Error('shared model call was not started'))
  }

  return new Promise<string>((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const detach = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      signal?.removeEventListener('abort', onAbort)
      active.waiters.delete(waiter)
      active.deltaListeners.delete(waiter)
    }
    const cancelUnderlyingIfLast = (): void => {
      if (active.waiters.size > 0) return
      removeSharedRun(llm, key, active)
      if (!active.controller.signal.aborted) active.controller.abort()
    }
    const finishResolve = (text: string): void => {
      if (settled) return
      settled = true
      detach()
      resolve(text)
    }
    const finishReject = (error: unknown): void => {
      if (settled) return
      settled = true
      detach()
      reject(error)
    }
    const leaveWithError = (error: unknown): void => {
      if (settled) return
      settled = true
      detach()
      cancelUnderlyingIfLast()
      reject(error)
    }
    const onAbort = (): void => {
      leaveWithError(cancelError ? cancelError() : defaultAbortError())
    }

    signal?.addEventListener('abort', onAbort, { once: true })
    if (timeoutMs !== undefined) {
      timer = setTimeout(() => {
        leaveWithError(timeoutError ? timeoutError() : new Error('model call timed out'))
      }, timeoutMs)
    }
    sharedPromise.then(finishResolve, finishReject)
  })
}
