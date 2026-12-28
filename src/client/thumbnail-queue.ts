/**
 * Pure scheduling for reader page thumbnails (no React / DOM dependency).
 *
 * The reader used to keep one "loaded" set and repeatedly ask for every page
 * missing from it. Because the bitmap cache is bounded (24 entries), every
 * evicted page became "not loaded" again and a long document kept re-rendering
 * the same distant pages forever. The scheduler below separates the states:
 *
 * - `pending`  never attempted in this generation
 * - `inflight` handed out in the live batch
 * - `retained` bitmap is currently in the bounded cache
 * - `evicted`  rendered successfully once, bitmap dropped by the cache
 * - `failed`   last attempt did not produce a bitmap
 *
 * Only `pending` pages are selected automatically. A page that was rendered
 * and later evicted is never selected again unless the user refocuses it
 * (which re-arms the retention window around the new focus) or explicitly
 * requests/retries it. With a fixed focus, every page is handed out and
 * rendered at most once per generation, so 25- or 100-page documents finish in
 * `ceil(totalPages / batchSize)` batches and then `nextBatch()` stays
 * `undefined`.
 *
 * The React layer owns the async loop:
 *
 * ```ts
 * const batch = scheduler.nextBatch()
 * if (batch === undefined) break
 * try {
 *   const rendered = await chunk.renderThumbnails({ bytes, width: 150, pages: batch.pages })
 *   const commit = scheduler.completeBatch(batch, rendered)
 *   if (!commit.accepted) break // cancelled / superseded generation
 *   setThumbs(commit.retained)
 * } catch {
 *   const commit = scheduler.failBatch(batch)
 *   if (!commit.accepted) break
 *   // keep looping: only this batch's pages are marked failed
 * }
 * ```
 */

/** Deterministic priority order for page thumbnails: current page, neighbours, then outward. */
export function orderThumbnailPages(
  totalPages: number,
  focusPage: number,
  loaded: ReadonlySet<number>,
  skipped: ReadonlySet<number> = new Set(),
): number[] {
  const focus = Math.min(Math.max(1, focusPage), Math.max(1, totalPages))
  const pages: number[] = []
  for (let page = 1; page <= totalPages; page += 1) {
    if (loaded.has(page) || skipped.has(page)) continue
    pages.push(page)
  }
  return pages.sort((a, b) => {
    const distance = Math.abs(a - focus) - Math.abs(b - focus)
    if (distance !== 0) return distance
    // At an equal distance prefer the following page so a downward read
    // shows the next page before the previous one.
    const direction = (a >= focus ? 0 : 1) - (b >= focus ? 0 : 1)
    return direction !== 0 ? direction : a - b
  })
}

/** Pages requested per batch when a caller does not specify one (existing reader strategy). */
export const THUMBNAIL_BATCH_SIZE = 4
/** Maximum number of bitmaps retained in memory at once. */
export const THUMBNAIL_RETAIN_LIMIT = 24

function clampPage(page: number, totalPages: number): number {
  const safeTotal = Math.max(1, Math.floor(totalPages))
  if (!Number.isFinite(page)) return 1
  return Math.min(Math.max(1, Math.floor(page)), safeTotal)
}

function hasPage<T>(record: Readonly<Record<number, T>>, page: number): boolean {
  return Object.hasOwn(record, page)
}

/** Pages sorted by distance to `focusPage` (nearest first, smaller page wins ties). */
function nearestPages(totalPages: number, focusPage: number, limit: number): number[] {
  const focus = clampPage(focusPage, totalPages)
  const pages: number[] = []
  for (let page = 1; page <= totalPages; page += 1) pages.push(page)
  pages.sort((a, b) => {
    const distance = Math.abs(a - focus) - Math.abs(b - focus)
    return distance !== 0 ? distance : a - b
  })
  return pages.slice(0, Math.max(0, limit))
}

/** Keep a bounded window around the current page and release distant bitmap strings. */
export function retainThumbnailsNear<T = string>(
  thumbnails: Readonly<Record<number, T>>,
  focusPage: number,
  limit = THUMBNAIL_RETAIN_LIMIT,
): Record<number, T> {
  const entries = Object.entries(thumbnails).map(([key, value]) => ({
    page: Number(key),
    value,
  }))
  entries.sort((a, b) => {
    const distance = Math.abs(a.page - focusPage) - Math.abs(b.page - focusPage)
    return distance !== 0 ? distance : a.page - b.page
  })
  const kept: Record<number, T> = {}
  for (const entry of entries.slice(0, Math.max(0, limit))) kept[entry.page] = entry.value
  return kept
}

export type ThumbnailPageStatus = 'pending' | 'inflight' | 'retained' | 'evicted' | 'failed'

export interface ThumbnailSchedulerOptions {
  /** Number of pages in the document. */
  totalPages: number
  /** Page the reader is on; the first batch starts here and grows outward. */
  focusPage: number
  /** Pages per batch. Defaults to the existing four-page batches. */
  batchSize?: number
  /** Maximum bitmaps kept in memory. Defaults to 24. */
  cacheLimit?: number
}

export interface ThumbnailBatch {
  readonly id: number
  readonly generation: number
  readonly pages: readonly number[]
  /** Aborted when this batch's generation is cancelled or restarted. */
  readonly signal: AbortSignal
  /** False once the batch was completed/failed, or its generation was cancelled/restarted. */
  isCurrent(): boolean
}

export interface ThumbnailCommit<T> {
  /** False when the result belongs to a cancelled/superseded generation or a non-live batch. */
  accepted: boolean
  reason?: 'cancelled' | 'stale'
  /** Cache contents after the call (unchanged when `accepted` is false). */
  retained: Readonly<Record<number, T>>
  /** Batch pages whose bitmap was produced by this call. */
  rendered: number[]
  /** Batch pages marked failed by this call. */
  failed: number[]
  /** Pages dropped from the retained cache by this call (nearest-to-focus bound). */
  evicted: number[]
}

export interface ThumbnailSchedulerStats {
  generation: number
  cancelled: boolean
  totalPages: number
  focusPage: number
  batchSize: number
  cacheLimit: number
  retained: number
  evicted: number
  failed: number
  inflight: number
  pending: number
  /** Batches handed out over the lifetime of this scheduler (all generations). */
  batchesStarted: number
  /** Page renders requested over the lifetime of this scheduler (all generations). */
  pagesDispatched: number
}

interface ActiveThumbnailBatch {
  id: number
  generation: number
  pages: number[]
  controller: AbortController
}

function toTotalPages(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.floor(value))
}

function toPositiveInt(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback
  return Math.max(1, Math.floor(value))
}

/**
 * Single-flight thumbnail scheduler with an explicit, bounded state machine.
 *
 * Invariants (per scheduler instance):
 * - At most one batch is in flight; `nextBatch()` returns `undefined` until it is
 *   completed/failed, so a page can never be dispatched twice concurrently.
 * - A page that succeeded is remembered in `renderedOnce` even after its bitmap
 *   leaves the cache, so it is not queued again automatically.
 * - A failed page stays failed until `retryFailed()` / `requestPage()` or a focus
 *   change that puts it inside the new retention window.
 * - Results from a cancelled or superseded generation are rejected and change
 *   no state.
 */
export class ThumbnailScheduler<T = string> {
  private totalPages: number
  private focusPage: number
  private batchSize: number
  private cacheLimit: number
  private generation = 0
  private cancelled = false
  private batchSeq = 0
  private batchesStarted = 0
  private pagesDispatched = 0
  private active: ActiveThumbnailBatch | undefined
  /** Pages that rendered successfully in this generation (retained or evicted). */
  private readonly renderedOnce = new Set<number>()
  /** Pages whose last attempt failed in this generation. */
  private readonly failedPages = new Set<number>()
  private readonly inflight = new Set<number>()
  private cache: Record<number, T> = {}
  private readonly attempts = new Map<number, number>()
  private readonly renders = new Map<number, number>()
  /** Identity of batch objects handed out by this instance. */
  private readonly issued = new WeakSet<ThumbnailBatch>()

  constructor(options: ThumbnailSchedulerOptions) {
    this.totalPages = toTotalPages(options.totalPages)
    this.focusPage = clampPage(options.focusPage, this.totalPages)
    this.batchSize = toPositiveInt(options.batchSize, THUMBNAIL_BATCH_SIZE)
    this.cacheLimit = toPositiveInt(options.cacheLimit, THUMBNAIL_RETAIN_LIMIT)
  }

  /** Bitmaps currently kept in memory (nearest to focus first, never more than `cacheLimit`). */
  get retained(): Readonly<Record<number, T>> {
    return this.cache
  }

  statusOf(page: number): ThumbnailPageStatus {
    if (this.inflight.has(page)) return 'inflight'
    if (hasPage(this.cache, page)) return 'retained'
    if (this.failedPages.has(page)) return 'failed'
    if (this.renderedOnce.has(page)) return 'evicted'
    return 'pending'
  }

  /** How many times `page` was handed out in a batch (lifetime of this scheduler). */
  attemptsOf(page: number): number {
    return this.attempts.get(page) ?? 0
  }

  /** How many times `page` produced a bitmap (lifetime of this scheduler). */
  rendersOf(page: number): number {
    return this.renders.get(page) ?? 0
  }

  stats(): ThumbnailSchedulerStats {
    const retained = Object.keys(this.cache).length
    let evicted = 0
    for (const page of this.renderedOnce) {
      if (!hasPage(this.cache, page)) evicted += 1
    }
    return {
      generation: this.generation,
      cancelled: this.cancelled,
      totalPages: this.totalPages,
      focusPage: this.focusPage,
      batchSize: this.batchSize,
      cacheLimit: this.cacheLimit,
      retained,
      evicted,
      failed: this.failedPages.size,
      inflight: this.inflight.size,
      pending: Math.max(
        0,
        this.totalPages - retained - evicted - this.failedPages.size - this.inflight.size,
      ),
      batchesStarted: this.batchesStarted,
      pagesDispatched: this.pagesDispatched,
    }
  }

  /**
   * Next batch near the current focus, or `undefined` when nothing is pending or a
   * batch is already in flight (single-flight: do not call again until it settles).
   */
  nextBatch(): ThumbnailBatch | undefined {
    if (this.cancelled || this.active !== undefined || this.totalPages <= 0) return undefined
    const excluded = new Set<number>(this.failedPages)
    for (const page of this.renderedOnce) excluded.add(page)
    for (const page of this.inflight) excluded.add(page)
    const pages = orderThumbnailPages(this.totalPages, this.focusPage, excluded).slice(
      0,
      this.batchSize,
    )
    if (pages.length === 0) return undefined
    const id = ++this.batchSeq
    const generation = this.generation
    const controller = new AbortController()
    this.active = { id, generation, pages, controller }
    for (const page of pages) {
      this.inflight.add(page)
      this.attempts.set(page, (this.attempts.get(page) ?? 0) + 1)
    }
    this.batchesStarted += 1
    this.pagesDispatched += pages.length
    const batch: ThumbnailBatch = {
      id,
      generation,
      pages,
      signal: controller.signal,
      isCurrent: () => !this.cancelled && this.generation === generation && this.active?.id === id,
    }
    this.issued.add(batch)
    return batch
  }

  /**
   * Apply the outcome of `batch`. Every batch page missing from `rendered` (or whose
   * value is `undefined`) is marked failed; the loop may continue with the next batch.
   */
  completeBatch(batch: ThumbnailBatch, rendered: Readonly<Record<number, T>>): ThumbnailCommit<T> {
    const rejection = this.rejection(batch)
    if (rejection !== undefined) return this.rejected(rejection)
    const active = this.active as ActiveThumbnailBatch
    this.active = undefined
    for (const page of active.pages) this.inflight.delete(page)
    const merged: Record<number, T> = { ...this.cache }
    const renderedPages: number[] = []
    const failedNow: number[] = []
    for (const page of active.pages) {
      const value = hasPage(rendered, page) ? rendered[page] : undefined
      if (value !== undefined) {
        merged[page] = value
        this.renderedOnce.add(page)
        this.failedPages.delete(page)
        this.renders.set(page, (this.renders.get(page) ?? 0) + 1)
        renderedPages.push(page)
      } else {
        this.failedPages.add(page)
        failedNow.push(page)
      }
    }
    const next = retainThumbnailsNear(merged, this.focusPage, this.cacheLimit)
    const evicted: number[] = []
    for (const key of Object.keys(this.cache)) {
      const page = Number(key)
      if (!hasPage(next, page)) evicted.push(page)
    }
    evicted.sort((a, b) => a - b)
    this.cache = next
    return {
      accepted: true,
      retained: next,
      rendered: renderedPages,
      failed: failedNow,
      evicted,
    }
  }

  /**
   * The render call for `batch` threw. Only the pages of this batch become failed;
   * other pending pages stay queued and `nextBatch()` keeps handing out ranges.
   */
  failBatch(batch: ThumbnailBatch): ThumbnailCommit<T> {
    const rejection = this.rejection(batch)
    if (rejection !== undefined) return this.rejected(rejection)
    const active = this.active as ActiveThumbnailBatch
    this.active = undefined
    for (const page of active.pages) {
      this.inflight.delete(page)
      this.failedPages.add(page)
    }
    return {
      accepted: true,
      retained: this.cache,
      rendered: [],
      failed: [...active.pages],
      evicted: [],
    }
  }

  /**
   * The reader moved to another page. If the focus actually changed, the pages that
   * would be retained around the new focus (nearest `cacheLimit` pages) are allowed
   * to load again when they had been evicted or failed. Everything outside that
   * window keeps its attempted/failed status, so a focus change cannot trigger a
   * document-wide re-render.
   *
   * Returns true when the focus changed. Calling it with the current focus is a no-op
   * (use `retryFailed()`/`requestPage()` for explicit retries).
   */
  setFocus(page: number): boolean {
    if (this.cancelled) return false
    const next = clampPage(page, this.totalPages)
    if (next === this.focusPage) return false
    this.focusPage = next
    for (const candidate of nearestPages(this.totalPages, next, this.cacheLimit)) {
      this.rearm(candidate)
    }
    return true
  }

  /**
   * User asked for one page (e.g. clicked its placeholder). Re-arms it when it was
   * evicted or failed. Returns true only when a page was actually re-armed; a page
   * that is already pending, retained or in flight returns false.
   */
  requestPage(page: number): boolean {
    if (this.cancelled) return false
    if (!Number.isInteger(page) || page < 1 || page > this.totalPages) return false
    return this.rearm(page)
  }

  /**
   * Retry failed pages (all of them, or only those listed — e.g. the visible range).
   * Returns how many pages were re-queued. They become pending and are ordered by
   * distance to the current focus like any other pending page.
   */
  retryFailed(pages?: readonly number[]): number {
    if (this.cancelled) return 0
    const targets = pages === undefined ? [...this.failedPages] : [...new Set(pages)]
    let count = 0
    for (const page of targets) {
      if (this.failedPages.delete(page)) count += 1
    }
    return count
  }

  /**
   * Stop the current generation (drawer closed, paper switched, component unmounted).
   * The in-flight batch's `signal` is aborted and its late result is rejected;
   * `nextBatch()` returns `undefined`. Retained bitmaps stay readable until
   * `restart()` clears them (or the scheduler instance is dropped).
   */
  cancel(): void {
    if (this.cancelled) return
    this.cancelled = true
    this.generation += 1
    this.inflight.clear()
    const active = this.active
    this.active = undefined
    active?.controller.abort()
  }

  /**
   * Start a new generation (drawer reopened). Aborts anything still in flight and
   * clears rendered/failed/cache state so every page is pending again; batches from
   * earlier generations stay rejected. Lifetime attempt/render counters keep
   * accumulating for diagnostics.
   */
  restart(options: Partial<ThumbnailSchedulerOptions> = {}): void {
    const active = this.active
    this.active = undefined
    active?.controller.abort()
    this.generation += 1
    this.cancelled = false
    this.inflight.clear()
    if (options.totalPages !== undefined) this.totalPages = toTotalPages(options.totalPages)
    if (options.focusPage !== undefined) this.focusPage = options.focusPage
    this.focusPage = clampPage(this.focusPage, this.totalPages)
    if (options.batchSize !== undefined) {
      this.batchSize = toPositiveInt(options.batchSize, this.batchSize)
    }
    if (options.cacheLimit !== undefined) {
      this.cacheLimit = toPositiveInt(options.cacheLimit, this.cacheLimit)
    }
    this.renderedOnce.clear()
    this.failedPages.clear()
    this.cache = {}
  }

  /** Allow a page to be selected again unless it is retained or currently in flight. */
  private rearm(page: number): boolean {
    if (this.inflight.has(page) || hasPage(this.cache, page)) return false
    const wasFailed = this.failedPages.delete(page)
    const wasRendered = this.renderedOnce.delete(page)
    return wasFailed || wasRendered
  }

  private rejection(batch: ThumbnailBatch | undefined): 'cancelled' | 'stale' | undefined {
    if (batch === undefined || !this.issued.has(batch)) return 'stale'
    if (this.cancelled) return 'cancelled'
    if (
      batch.generation !== this.generation ||
      this.active === undefined ||
      this.active.id !== batch.id
    ) {
      return 'stale'
    }
    return undefined
  }

  private rejected(reason: 'cancelled' | 'stale'): ThumbnailCommit<T> {
    return {
      accepted: false,
      reason,
      retained: this.cache,
      rendered: [],
      failed: [],
      evicted: [],
    }
  }
}
