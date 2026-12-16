import { describe, expect, it } from 'vitest'
import { RenderScheduler, shouldCancelActiveRender } from '../../src/client/render-scheduler'

function deferred<T = void>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('RenderScheduler', () => {
  it('runs at most one job at a time, most urgent priority first', async () => {
    const scheduler = new RenderScheduler<string>()
    const gates = new Map<string, ReturnType<typeof deferred<string>>>()
    const started: string[] = []
    const run = (key: string) => async () => {
      started.push(key)
      const gate = deferred<string>()
      gates.set(key, gate)
      return gate.promise
    }
    const first = scheduler.request('1', 0, run('1'))
    const second = scheduler.request('2', 2, run('2'))
    const third = scheduler.request('3', 1, run('3'))
    await tick()
    expect(started).toEqual(['1'])
    expect(scheduler.activeKey).toBe('1')
    expect(scheduler.queuedKeys()).toEqual(['3', '2'])

    gates.get('1')?.resolve('done-1')
    await expect(first).resolves.toBe('done-1')
    await tick()
    expect(started).toEqual(['1', '3'])
    gates.get('3')?.resolve('done-3')
    await expect(third).resolves.toBe('done-3')
    await tick()
    expect(started).toEqual(['1', '3', '2'])
    gates.get('2')?.resolve('done-2')
    await expect(second).resolves.toBe('done-2')
    expect(scheduler.activeKey).toBeUndefined()
  })

  it('coalesces duplicate queued keys and upgrades their priority', async () => {
    const scheduler = new RenderScheduler<string>()
    const firstGate = deferred<string>()
    const calls: string[] = []
    const first = scheduler.request('1', 0, () => firstGate.promise)
    const neighbor = scheduler.request('2', 2, async () => {
      calls.push('old-run')
      return 'old'
    })
    const urgent = scheduler.request('2', 0, async () => {
      calls.push('new-run')
      return 'fresh'
    })
    expect(urgent).toBe(neighbor)
    const before = scheduler.request('3', 1, async () => 'three')
    expect(scheduler.queuedKeys()).toEqual(['2', '3'])
    firstGate.resolve('one')
    await expect(first).resolves.toBe('one')
    await expect(urgent).resolves.toBe('fresh')
    await expect(before).resolves.toBe('three')
    expect(calls).toEqual(['new-run'])
  })

  it('reuses the in-flight promise for the same active key', async () => {
    const scheduler = new RenderScheduler<string>()
    const gate = deferred<string>()
    let runs = 0
    const run = () => {
      runs += 1
      return gate.promise
    }
    const first = scheduler.request('5', 0, run)
    const second = scheduler.request('5', 0, run)
    expect(second).toBe(first)
    await tick()
    gate.resolve('page-5')
    await expect(first).resolves.toBe('page-5')
    expect(runs).toBe(1)
  })

  it('aborts the active render, ignores its late completion and starts the next job', async () => {
    const scheduler = new RenderScheduler<string>()
    const gates = new Map<string, ReturnType<typeof deferred<string>>>()
    const signals = new Map<string, AbortSignal>()
    const started: string[] = []
    const run = (key: string) => (signal: AbortSignal) => {
      started.push(key)
      signals.set(key, signal)
      const gate = deferred<string>()
      gates.set(key, gate)
      return gate.promise
    }
    const stale = scheduler.request('3', 0, run('3'))
    const fresh = scheduler.request('4', 0, run('4'))
    await tick()
    expect(started).toEqual(['3'])
    expect(scheduler.cancelActive((job) => job.key === '3')).toBe(true)
    expect(signals.get('3')?.aborted).toBe(true)
    // The stale task settles after cancellation; the next job then starts.
    gates.get('3')?.resolve('late-stale')
    await expect(stale).resolves.toBeUndefined()
    await tick()
    expect(started).toEqual(['3', '4'])
    gates.get('4')?.resolve('page-4')
    await expect(fresh).resolves.toBe('page-4')
  })

  it('cancels queued jobs without affecting the active one', async () => {
    const scheduler = new RenderScheduler<string>()
    const gate = deferred<string>()
    const first = scheduler.request('1', 0, () => gate.promise)
    const queued = scheduler.request('2', 1, async () => 'two')
    const alsoQueued = scheduler.request('3', 2, async () => 'three')
    expect(scheduler.cancelQueued((job) => job.priority > 0)).toBeUndefined()
    expect(scheduler.queuedKeys()).toEqual([])
    await expect(queued).resolves.toBeUndefined()
    await expect(alsoQueued).resolves.toBeUndefined()
    expect(scheduler.activeKey).toBe('1')
    gate.resolve('one')
    await expect(first).resolves.toBe('one')
  })

  it('cancelAll aborts active and resolves queued/active promises as undefined', async () => {
    const scheduler = new RenderScheduler<string>()
    const gate = deferred<string>()
    let signal: AbortSignal | undefined
    const active = scheduler.request('1', 0, (value) => {
      signal = value
      return gate.promise
    })
    const queued = scheduler.request('2', 1, async () => 'two')
    await tick()
    scheduler.cancelAll()
    expect(signal?.aborted).toBe(true)
    await expect(queued).resolves.toBeUndefined()
    gate.resolve('late')
    await expect(active).resolves.toBeUndefined()
    expect(scheduler.activeKey).toBeUndefined()
  })

  it('rejects on a real error and continues with the next queued page', async () => {
    const scheduler = new RenderScheduler<string>()
    const failed = scheduler.request('1', 0, async () => {
      throw new Error('render failed')
    })
    const next = scheduler.request('2', 1, async () => 'ok')
    await expect(failed).rejects.toThrow('render failed')
    await expect(next).resolves.toBe('ok')
  })

  it('allows requesting the same key again after it was cancelled', async () => {
    const scheduler = new RenderScheduler<string>()
    const gate = deferred<string>()
    let runs = 0
    const first = scheduler.request('1', 0, () => {
      runs += 1
      return gate.promise
    })
    await tick()
    scheduler.cancel('1')
    const second = scheduler.request('1', 0, async () => {
      runs += 1
      return 'fresh'
    })
    expect(second).not.toBe(first)
    gate.resolve('late')
    await expect(first).resolves.toBeUndefined()
    await expect(second).resolves.toBe('fresh')
    expect(runs).toBe(2)
  })
})

describe('shouldCancelActiveRender', () => {
  it('keeps an adjacent urgent render when the focus wobbles to a missing neighbour', () => {
    // Page 4 was current and is still inside the new wanted window; current 5
    // is queued behind it. Cancelling 4 every frame would starve both pages.
    expect(
      shouldCancelActiveRender(
        { key: '4', priority: 0 },
        { currentKey: '5', neededKeys: new Set(['4', '5', '6']), currentMissing: true },
      ),
    ).toBe(false)
  })

  it('cancels pages that left the visible window', () => {
    expect(
      shouldCancelActiveRender(
        { key: '3', priority: 0 },
        { currentKey: '9', neededKeys: new Set(['8', '9', '10']), currentMissing: true },
      ),
    ).toBe(true)
  })

  it('lets background prefetch yield to a missing current page', () => {
    expect(
      shouldCancelActiveRender(
        { key: '6', priority: 2 },
        { currentKey: '5', neededKeys: new Set(['4', '5', '6']), currentMissing: true },
      ),
    ).toBe(true)
    // If the current page is already painted, warming its neighbour is fine.
    expect(
      shouldCancelActiveRender(
        { key: '6', priority: 2 },
        { currentKey: '5', neededKeys: new Set(['4', '5', '6']), currentMissing: false },
      ),
    ).toBe(false)
  })
})
