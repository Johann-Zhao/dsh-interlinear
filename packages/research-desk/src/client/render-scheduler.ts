/**
 * Priority-aware, single-flight scheduler for PDF page rendering.
 *
 * Fast wheel/drag scrolling can cross many pages per second. Starting a full
 * pdf.js render for every page that briefly passes the viewport lets stale
 * work compete with the page the reader is actually looking at, which shows up
 * as jank and a long blank page. This scheduler runs at most one render at a
 * time, always picks the most urgent queued page first, and lets the caller
 * abort stale work through the AbortSignal handed to `run`.
 *
 * It has no DOM/React dependency so ordering and cancellation are unit-tested.
 */
export interface RenderSchedulerJobInfo {
  key: string
  priority: number
}

interface ScheduledJob<T> {
  key: string
  priority: number
  run: (signal: AbortSignal) => Promise<T>
  promise: Promise<T | undefined>
  resolve: (value: T | undefined) => void
  reject: (reason: unknown) => void
  controller?: AbortController
  cancelled: boolean
  settled: boolean
}

export class RenderScheduler<T = void> {
  private readonly queued = new Map<string, ScheduledJob<T>>()
  private current: ScheduledJob<T> | undefined

  /** Key of the job currently occupying the render slot (even if cancelling). */
  get activeKey(): string | undefined {
    return this.current?.key
  }

  /** Snapshot for diagnostics only. */
  get activeJob(): RenderSchedulerJobInfo | undefined {
    return this.current === undefined
      ? undefined
      : { key: this.current.key, priority: this.current.priority }
  }

  /** Keys waiting for the render slot, in execution order. */
  queuedKeys(): string[] {
    return [...this.queued.values()]
      .slice()
      .sort((a, b) => a.priority - b.priority)
      .map((job) => job.key)
  }

  has(key: string): boolean {
    if (this.current?.key === key && !this.current.cancelled) return true
    return this.queued.has(key)
  }

  /**
   * Queue `run` for `key`.
   *
   * - A queued key is coalesced; its priority becomes the most urgent request
   *   and its task is refreshed (latest closure wins).
   * - If the key is already rendering, its existing promise is reused.
   * - Cancelled jobs resolve `undefined`; callers must not treat that as painted.
   */
  request(
    key: string,
    priority: number,
    run: (signal: AbortSignal) => Promise<T>,
  ): Promise<T | undefined> {
    const active = this.current
    if (active?.key === key && !active.cancelled) return active.promise

    const pending = this.queued.get(key)
    if (pending !== undefined) {
      pending.priority = Math.min(pending.priority, priority)
      pending.run = run
      return pending.promise
    }

    let resolve!: (value: T | undefined) => void
    let reject!: (reason: unknown) => void
    const promise = new Promise<T | undefined>((res, rej) => {
      resolve = res
      reject = rej
    })
    const job: ScheduledJob<T> = {
      key,
      priority,
      run,
      promise,
      resolve,
      reject,
      cancelled: false,
      settled: false,
    }
    this.queued.set(key, job)
    this.pump()
    return promise
  }

  /** Cancel one queued or active job. */
  cancel(key: string): void {
    const pending = this.queued.get(key)
    if (pending !== undefined) {
      this.queued.delete(key)
      pending.cancelled = true
      pending.settled = true
      pending.resolve(undefined)
    }
    if (this.current?.key === key && !this.current.cancelled) {
      this.current.cancelled = true
      this.current.controller?.abort()
    }
  }

  cancelQueued(predicate: (job: RenderSchedulerJobInfo) => boolean = () => true): void {
    for (const job of [...this.queued.values()]) {
      if (!predicate({ key: job.key, priority: job.priority })) continue
      this.queued.delete(job.key)
      job.cancelled = true
      job.settled = true
      job.resolve(undefined)
    }
  }

  /** Abort the active render if it matches; the next queued job starts after it settles. */
  cancelActive(predicate: (job: RenderSchedulerJobInfo) => boolean = () => true): boolean {
    const active = this.current
    if (active === undefined || active.cancelled) return false
    if (!predicate({ key: active.key, priority: active.priority })) return false
    active.cancelled = true
    active.controller?.abort()
    return true
  }

  /** Cancel everything (layout change, paper switch, close). */
  cancelAll(): void {
    this.cancelQueued()
    this.cancelActive()
  }

  private pump(): void {
    if (this.current !== undefined) return
    let next: ScheduledJob<T> | undefined
    for (const job of this.queued.values()) {
      if (job.cancelled) continue
      if (next === undefined || job.priority < next.priority) next = job
    }
    if (next === undefined) return
    this.queued.delete(next.key)
    this.current = next
    const controller = new AbortController()
    next.controller = controller

    // Start on a microtask so a synchronous burst of requests (current page
    // then its neighbours) can still coalesce before work begins.
    Promise.resolve()
      .then(() => {
        if (next.cancelled) return undefined
        return next.run(controller.signal)
      })
      .then(
        (value) => this.finish(next, false, value),
        (error) => this.finish(next, true, error),
      )
  }

  private finish(job: ScheduledJob<T>, failed: boolean, value: unknown): void {
    if (job.settled) return
    job.settled = true
    if (this.current === job) this.current = undefined
    if (job.cancelled) {
      job.resolve(undefined)
    } else if (failed) {
      job.reject(value)
    } else {
      job.resolve(value as T | undefined)
    }
    this.pump()
  }
}

/**
 * Decide whether the active render should be aborted for a new viewport.
 *
 * - Work outside the wanted window (visible pages + one neighbour) is stale.
 * - Background prefetch yields to a missing current page.
 * - An urgent render of an adjacent page that is still in the wanted window is
 *   allowed to finish: aborting it on every A↔B boundary wobble would starve
 *   both pages and leave the viewport blank forever.
 */
export function shouldCancelActiveRender(
  job: RenderSchedulerJobInfo | undefined,
  input: { currentKey: string; neededKeys: ReadonlySet<string>; currentMissing: boolean },
): boolean {
  if (job === undefined) return false
  if (!input.neededKeys.has(job.key)) return true
  return job.priority > 0 && job.key !== input.currentKey && input.currentMissing
}
