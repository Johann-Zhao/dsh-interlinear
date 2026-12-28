import { describe, expect, it } from 'vitest'
import {
  orderThumbnailPages,
  retainThumbnailsNear,
  type ThumbnailBatch,
  ThumbnailScheduler,
} from '../../src/client/thumbnail-queue'

describe('thumbnail priority queue', () => {
  it('starts a 100-page paper at the current page and nearby pages', () => {
    const order = orderThumbnailPages(100, 80, new Set())
    expect(order.slice(0, 7)).toEqual([80, 81, 79, 82, 78, 83, 77])
    expect(order.at(-1)).toBe(1)
  })

  it('never includes loaded or skipped pages', () => {
    const order = orderThumbnailPages(6, 1, new Set([1, 2]), new Set([3]))
    expect(order).toEqual([4, 5, 6])
  })

  it('evicts distant thumbnails and keeps pages around the current one', () => {
    const thumbs: Record<number, string> = {}
    for (let page = 1; page <= 100; page += 1) thumbs[page] = `thumb-${page}`
    const retained = retainThumbnailsNear(thumbs, 80, 5)
    expect(
      Object.keys(retained)
        .map(Number)
        .sort((a, b) => a - b),
    ).toEqual([78, 79, 80, 81, 82])
    expect(retained[100]).toBeUndefined()
  })
})

function range(from: number, to: number): number[] {
  const pages: number[] = []
  for (let page = from; page <= to; page += 1) pages.push(page)
  return pages
}

function sortedKeys(record: Readonly<Record<number, unknown>>): number[] {
  return Object.keys(record)
    .map(Number)
    .sort((a, b) => a - b)
}

function renderAll(pages: readonly number[]): Record<number, string> {
  const rendered: Record<number, string> = {}
  for (const page of pages) rendered[page] = `thumb-${page}`
  return rendered
}

function next(scheduler: ThumbnailScheduler<string>): ThumbnailBatch {
  const batch = scheduler.nextBatch()
  if (batch === undefined) throw new Error('expected a thumbnail batch')
  return batch
}

/** Drive the scheduler like the reader loop does (one batch at a time, all succeed). */
function drain(scheduler: ThumbnailScheduler<string>): number[] {
  const rendered: number[] = []
  for (let batches = 0; batches < 10_000; batches += 1) {
    const batch = scheduler.nextBatch()
    if (batch === undefined) return rendered
    rendered.push(...batch.pages)
    expect(scheduler.completeBatch(batch, renderAll(batch.pages)).accepted).toBe(true)
  }
  throw new Error('thumbnail scheduler did not terminate')
}

describe('ThumbnailScheduler: bounded automatic loading', () => {
  it('terminates for any size and dispatches each page at most once per generation', () => {
    for (const total of [1, 2, 24, 25, 48, 100, 300]) {
      const focus = Math.min(80, total)
      const scheduler = new ThumbnailScheduler<string>({ totalPages: total, focusPage: focus })
      const maxBatches = Math.ceil(total / 4)
      const rendered: number[] = []
      let batches = 0
      for (;;) {
        const batch = scheduler.nextBatch()
        if (batch === undefined) break
        batches += 1
        // A broken scheduler would keep handing out batches here; fail fast instead of hanging.
        expect(batches).toBeLessThanOrEqual(maxBatches)
        rendered.push(...batch.pages)
        const commit = scheduler.completeBatch(batch, renderAll(batch.pages))
        expect(commit.accepted).toBe(true)
        expect(commit.failed).toEqual([])
      }
      const retained = Math.min(total, 24)
      expect(batches).toBe(maxBatches)
      expect(rendered).toHaveLength(total)
      expect(new Set(rendered).size).toBe(total)
      expect(sortedKeys(scheduler.retained)).toHaveLength(retained)
      expect(scheduler.stats()).toMatchObject({
        totalPages: total,
        focusPage: focus,
        retained,
        evicted: total - retained,
        failed: 0,
        inflight: 0,
        pending: 0,
        batchesStarted: batches,
        pagesDispatched: total,
      })
      for (const page of range(1, total)) {
        expect(scheduler.attemptsOf(page)).toBe(1)
        expect(scheduler.rendersOf(page)).toBe(1)
        // Every page ended up either in the cache or evicted — none is pending.
        expect(
          scheduler.statusOf(page) === 'retained' || scheduler.statusOf(page) === 'evicted',
        ).toBe(true)
      }
      // Once everything has been attempted, evicted pages stay evicted: nothing is re-queued
      // until the user refocuses or requests a page.
      expect(scheduler.nextBatch()).toBeUndefined()
    }
  })

  it('loads 100 pages from the 80th outward, keeping only the nearest 24 and never looping', () => {
    const scheduler = new ThumbnailScheduler<string>({ totalPages: 100, focusPage: 80 })
    const first = next(scheduler)
    expect(first?.pages).toEqual([80, 81, 79, 82])
    expect(scheduler.completeBatch(first, renderAll(first.pages)).accepted).toBe(true)
    const second = scheduler.nextBatch()
    expect(second?.pages).toEqual([78, 83, 77, 84])

    // Re-run a fresh scheduler to completion and inspect the final state.
    const full = new ThumbnailScheduler<string>({ totalPages: 100, focusPage: 80 })
    const rendered = drain(full)
    expect(rendered.slice(0, 12)).toEqual([80, 81, 79, 82, 78, 83, 77, 84, 76, 85, 75, 86])
    expect(rendered).toHaveLength(100)
    expect(full.stats()).toMatchObject({ batchesStarted: 25, pagesDispatched: 100, pending: 0 })
    // Nearest 24 pages to 80: 68..91 (the tie at distance 12 keeps the smaller page, 68).
    expect(sortedKeys(full.retained)).toEqual(range(68, 91))
    expect(full.statusOf(68)).toBe('retained')
    expect(full.statusOf(92)).toBe('evicted')
    expect(full.statusOf(80)).toBe('retained')
    // Pages rendered beyond the retention window were evicted immediately; still only once.
    expect(full.attemptsOf(100)).toBe(1)
    expect(full.rendersOf(100)).toBe(1)
    expect(full.statusOf(100)).toBe('evicted')
    expect(full.nextBatch()).toBeUndefined()
  })

  it('supports eight-page batches and keeps a single batch in flight', () => {
    const scheduler = new ThumbnailScheduler<string>({
      totalPages: 100,
      focusPage: 80,
      batchSize: 8,
    })
    const first = scheduler.nextBatch()
    expect(first?.pages).toEqual([80, 81, 79, 82, 78, 83, 77, 84])
    expect(first?.generation).toBe(scheduler.stats().generation)
    // Single flight: asking again while the batch is unresolved yields nothing.
    expect(scheduler.nextBatch()).toBeUndefined()
    for (const page of first?.pages ?? []) {
      expect(scheduler.statusOf(page)).toBe('inflight')
      expect(scheduler.attemptsOf(page)).toBe(1)
    }
  })
})

describe('ThumbnailScheduler: partial results and failures', () => {
  it('marks only the missing pages of a batch as failed and keeps going outward', () => {
    const scheduler = new ThumbnailScheduler<string>({
      totalPages: 100,
      focusPage: 80,
      batchSize: 8,
    })
    const first = next(scheduler)
    // Only 80 and 81 produced bitmaps; the other six pages are missing from the result.
    const partial = scheduler.completeBatch(first, { 80: 'thumb-80', 81: 'thumb-81' })
    expect(partial).toMatchObject({
      accepted: true,
      rendered: [80, 81],
      failed: [79, 82, 78, 83, 77, 84],
    })
    expect(scheduler.statusOf(80)).toBe('retained')
    expect(scheduler.statusOf(81)).toBe('retained')
    expect(scheduler.statusOf(79)).toBe('failed')
    expect(scheduler.rendersOf(80)).toBe(1)
    expect(scheduler.rendersOf(79)).toBe(0)
    // The second batch skips retained (80/81) and failed pages but keeps loading the rest.
    const second = next(scheduler)
    expect(second.pages).toEqual([76, 85, 75, 86, 74, 87, 73, 88])
    expect(scheduler.completeBatch(second, renderAll(second.pages)).accepted).toBe(true)
    // Completing the same batch twice (or a late duplicate) changes nothing.
    const duplicate = scheduler.completeBatch(first, { 80: 'late' })
    expect(duplicate).toMatchObject({ accepted: false, reason: 'stale', rendered: [], failed: [] })
    expect(scheduler.rendersOf(80)).toBe(1)
    expect(scheduler.nextBatch()?.pages).toEqual([72, 89, 71, 90, 70, 91, 69, 92])
  })

  it('a thrown batch only fails its own pages; retries are explicit and can be partial', () => {
    const scheduler = new ThumbnailScheduler<string>({ totalPages: 10, focusPage: 1 })
    const first = next(scheduler)
    expect(first.pages).toEqual([1, 2, 3, 4])
    expect(scheduler.failBatch(first)).toMatchObject({
      accepted: true,
      rendered: [],
      failed: [1, 2, 3, 4],
    })
    for (const page of [1, 2, 3, 4]) expect(scheduler.statusOf(page)).toBe('failed')
    // A failed batch must not stop the document: the next range is dispatched immediately.
    const second = next(scheduler)
    expect(second.pages).toEqual([5, 6, 7, 8])
    expect(scheduler.completeBatch(second, renderAll(second.pages)).accepted).toBe(true)
    const third = next(scheduler)
    expect(third.pages).toEqual([9, 10])
    // Even a partial result works: 9 succeeded, 10 is missing and becomes failed.
    expect(scheduler.completeBatch(third, { 9: 'thumb-9' })).toMatchObject({
      accepted: true,
      rendered: [9],
      failed: [10],
    })
    // Failed pages are not retried automatically.
    expect(scheduler.nextBatch()).toBeUndefined()
    expect(scheduler.stats().failed).toBe(5)
    for (const page of [1, 2, 3, 4, 10]) expect(scheduler.statusOf(page)).toBe('failed')

    // Subset retry (e.g. the visible range): only failed pages are re-queued.
    expect(scheduler.retryFailed([3, 7, 10])).toBe(2)
    const retried = next(scheduler)
    expect(retried.pages).toEqual([3, 10])
    expect(scheduler.completeBatch(retried, renderAll(retried.pages)).failed).toEqual([])
    expect(scheduler.retryFailed()).toBe(3)
    const rest = next(scheduler)
    expect(rest.pages).toEqual([1, 2, 4])
    expect(scheduler.completeBatch(rest, renderAll(rest.pages)).failed).toEqual([])
    expect(scheduler.nextBatch()).toBeUndefined()
    expect(scheduler.stats()).toMatchObject({ failed: 0, pending: 0, retained: 10, evicted: 0 })
    // Each retried page was dispatched twice but produced its bitmap exactly once.
    expect(scheduler.attemptsOf(1)).toBe(2)
    expect(scheduler.rendersOf(1)).toBe(1)
    expect(scheduler.attemptsOf(10)).toBe(2)
    expect(scheduler.rendersOf(10)).toBe(1)
  })

  it('refocusing a window retries failed pages inside it, not the rest of the document', () => {
    const scheduler = new ThumbnailScheduler<string>({ totalPages: 60, focusPage: 1 })
    const first = next(scheduler)
    scheduler.failBatch(first)
    expect(scheduler.statusOf(1)).toBe('failed')
    // 40 is far outside the 24-page window around 60; 1..4 are inside the window around 2.
    expect(scheduler.setFocus(60)).toBe(true)
    expect(scheduler.statusOf(1)).toBe('failed')
    expect(scheduler.setFocus(60)).toBe(false) // no focus change, no implicit retry
    expect(scheduler.statusOf(1)).toBe('failed')
    expect(scheduler.setFocus(2)).toBe(true)
    for (const page of [1, 2, 3, 4]) expect(scheduler.statusOf(page)).toBe('pending')
  })
})

describe('ThumbnailScheduler: cancellation, stale results and generations', () => {
  it('rejects late results after cancel and stops handing out batches until restarted', () => {
    const scheduler = new ThumbnailScheduler<string>({ totalPages: 12, focusPage: 6 })
    const stale = next(scheduler)
    expect(stale.pages).toEqual([6, 7, 5, 8])
    let aborted = false
    stale.signal.addEventListener('abort', () => {
      aborted = true
    })
    expect(stale.isCurrent()).toBe(true)
    scheduler.cancel()
    expect(aborted).toBe(true)
    expect(stale.signal.aborted).toBe(true)
    expect(stale.isCurrent()).toBe(false)
    // The drawer closed while the batch was rendering: the late bitmap must not be committed.
    const late = scheduler.completeBatch(stale, renderAll(stale.pages))
    expect(late).toMatchObject({ accepted: false, reason: 'cancelled', rendered: [], failed: [] })
    expect(late.retained).toEqual({})
    expect(scheduler.nextBatch()).toBeUndefined()
    expect(scheduler.stats()).toMatchObject({
      cancelled: true,
      inflight: 0,
      pending: 12,
      retained: 0,
      failed: 0,
    })
    // No user action is accepted on a cancelled generation.
    expect(scheduler.setFocus(2)).toBe(false)
    expect(scheduler.requestPage(3)).toBe(false)
    expect(scheduler.retryFailed()).toBe(0)
    expect(scheduler.failBatch(stale).accepted).toBe(false)
  })

  it('restart creates a new generation that can queue everything again', () => {
    const scheduler = new ThumbnailScheduler<string>({ totalPages: 12, focusPage: 6 })
    const stale = next(scheduler)
    scheduler.cancel()
    scheduler.restart({ focusPage: 6 })
    expect(scheduler.stats()).toMatchObject({ cancelled: false, generation: 2 })
    const fresh = next(scheduler)
    expect(fresh.generation).toBe(2)
    expect(fresh.id).not.toBe(stale.id)
    expect(fresh.pages).toEqual([6, 7, 5, 8])
    // The previous generation's batch is refused even after the restart.
    expect(scheduler.completeBatch(stale, { 6: 'late' })).toMatchObject({
      accepted: false,
      reason: 'stale',
    })
    expect(scheduler.completeBatch(fresh, renderAll(fresh.pages))).toMatchObject({
      accepted: true,
      rendered: [6, 7, 5, 8],
    })
    expect(scheduler.attemptsOf(6)).toBe(2)
    expect(scheduler.rendersOf(6)).toBe(1)
    // A finished batch cannot be completed a second time.
    expect(scheduler.completeBatch(fresh, { 6: 'again' }).accepted).toBe(false)
  })

  it('reopening after a completed pass clears the cache and re-queues from the new focus', () => {
    const scheduler = new ThumbnailScheduler<string>({ totalPages: 5, focusPage: 3 })
    expect(drain(scheduler)).toEqual([3, 4, 2, 5, 1])
    expect(sortedKeys(scheduler.retained)).toEqual([1, 2, 3, 4, 5])
    expect(scheduler.nextBatch()).toBeUndefined()

    scheduler.cancel()
    scheduler.restart({ focusPage: 5 })
    expect(scheduler.stats()).toMatchObject({
      retained: 0,
      pending: 5,
      evicted: 0,
      batchesStarted: 2,
    })
    expect(drain(scheduler)).toEqual([5, 4, 3, 2, 1])
    expect(sortedKeys(scheduler.retained)).toEqual([1, 2, 3, 4, 5])
    // Life-time counters accumulated across both generations.
    expect(scheduler.attemptsOf(3)).toBe(2)
    expect(scheduler.rendersOf(3)).toBe(2)
  })

  it('aborts an in-flight batch on restart and ignores batches from another scheduler', () => {
    const scheduler = new ThumbnailScheduler<string>({ totalPages: 8, focusPage: 4 })
    const inFlight = next(scheduler)
    let aborted = false
    inFlight.signal.addEventListener('abort', () => {
      aborted = true
    })
    scheduler.restart({ totalPages: 8, focusPage: 4 })
    expect(aborted).toBe(true)
    expect(scheduler.completeBatch(inFlight, renderAll(inFlight.pages)).accepted).toBe(false)
    expect(scheduler.statusOf(4)).toBe('pending')

    const other = new ThumbnailScheduler<string>({ totalPages: 8, focusPage: 4 })
    const foreign = next(other)
    // Same id/generation numbers, but not a batch issued by this scheduler.
    expect(scheduler.completeBatch(foreign, renderAll(foreign.pages))).toMatchObject({
      accepted: false,
      reason: 'stale',
    })
    expect(scheduler.stats().retained).toBe(0)
  })
})

describe('ThumbnailScheduler: guest-driven reloads only', () => {
  it('re-arms only the retention window on a focus change and never the whole document', () => {
    const scheduler = new ThumbnailScheduler<string>({ totalPages: 100, focusPage: 80 })
    expect(drain(scheduler)).toHaveLength(100)
    expect(sortedKeys(scheduler.retained)).toEqual(range(68, 91))
    expect(scheduler.stats().pending).toBe(0)

    // User jumps back to page 20. The 24 pages nearest to 20 were rendered before and evicted;
    // only those are allowed to load again. 8..31 is the nearest-24 window around 20.
    const windowAround20 = range(8, 31)
    expect(scheduler.setFocus(20)).toBe(true)
    expect(scheduler.setFocus(20)).toBe(false)
    for (const page of windowAround20) expect(scheduler.statusOf(page)).toBe('pending')
    expect(scheduler.statusOf(7)).toBe('evicted')
    expect(scheduler.statusOf(32)).toBe('evicted')
    expect(scheduler.statusOf(50)).toBe('evicted')

    const before = scheduler.stats().pagesDispatched
    const reloaded = drain(scheduler)
    expect(reloaded).toEqual([
      20, 21, 19, 22, 18, 23, 17, 24, 16, 25, 15, 26, 14, 27, 13, 28, 12, 29, 11, 30, 10, 31, 9, 8,
    ])
    expect(scheduler.stats().pagesDispatched - before).toBe(24)
    expect(sortedKeys(scheduler.retained)).toEqual(windowAround20)
    expect(scheduler.attemptsOf(20)).toBe(2)
    expect(scheduler.attemptsOf(50)).toBe(1)
    expect(scheduler.attemptsOf(7)).toBe(1)
    expect(scheduler.nextBatch()).toBeUndefined()
  })

  it('an explicit page request reloads one evicted page, and retained pages are not re-armed', () => {
    const scheduler = new ThumbnailScheduler<string>({
      totalPages: 100,
      focusPage: 80,
      batchSize: 4,
    })
    drain(scheduler)

    expect(scheduler.requestPage(32)).toBe(true)
    expect(scheduler.requestPage(32)).toBe(false) // already pending after the first request
    const single = next(scheduler)
    expect(single.pages).toEqual([32])
    expect(scheduler.completeBatch(single, renderAll(single.pages)).accepted).toBe(true)
    // Page 32 is farther from 80 than the retained window, so its fresh bitmap is evicted
    // again — but it was only re-rendered because the user explicitly asked for it.
    expect(scheduler.statusOf(32)).toBe('evicted')
    expect(scheduler.attemptsOf(32)).toBe(2)
    expect(scheduler.rendersOf(32)).toBe(2)
    expect(scheduler.nextBatch()).toBeUndefined()

    expect(scheduler.requestPage(80)).toBe(false) // retained
    expect(scheduler.requestPage(0)).toBe(false)
    expect(scheduler.requestPage(101)).toBe(false)
    expect(scheduler.requestPage(80.5)).toBe(false)
  })
})
