import { describe, expect, it } from 'vitest'
import {
  mergeAcceptedResponse,
  PageTranslationSession,
} from '../../src/client/bilingual/page-session'
import type {
  InlineSourceUnit,
  InlineTranslationRepairResult,
  InlineTranslationResult,
} from '../../src/shared/translate'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function unit(id: string, text = `source ${id}`): InlineSourceUnit {
  return { id, text, kind: 'body' }
}

function resultFor(units: readonly InlineSourceUnit[], zh = '译文'): InlineTranslationResult {
  return {
    page: 1,
    units: units.map((item) => ({ ...item, zh: `${zh} ${item.id}` })),
    missingIds: [],
    cached: false,
  }
}

async function turn(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

describe('PageTranslationSession', () => {
  it('keeps an in-flight completion from an inactive page and does not request it again', async () => {
    const session = new PageTranslationSession('paper', 7)
    const pending = deferred<InlineTranslationResult>()
    let calls = 0
    session.configure(async (batch) => {
      calls += 1
      return pending.promise ?? resultFor(batch)
    })
    session.setUnits([unit('u1')])
    session.setActive(true)
    expect(session.getSnapshot().phase).toBe('translating')
    expect(calls).toBe(1)
    const inFlight = pending.promise
    session.setActive(false)
    pending.resolve(resultFor([unit('u1')]))
    await inFlight
    await session.idle()
    expect(session.getSnapshot()).toMatchObject({
      phase: 'complete',
      translated: 1,
      pending: 0,
      zh: { u1: '译文 u1' },
    })
    session.setActive(true)
    await session.idle()
    expect(calls).toBe(1)
  })

  it('stops after the current batch while inactive and resumes with only the remaining batch', async () => {
    const session = new PageTranslationSession('paper', 1, { maxUnits: 1 })
    const batches: string[][] = []
    const first = deferred<InlineTranslationResult>()
    session.configure(async (batch) => {
      batches.push(batch.map((item) => item.id))
      if (batches.length === 1) return first.promise
      return resultFor(batch)
    })
    session.setUnits([unit('a'), unit('b')])
    session.setActive(true)
    expect(batches).toEqual([['a']])
    session.setActive(false)
    first.resolve(resultFor([unit('a')]))
    await session.idle()
    expect(batches).toEqual([['a']])
    expect(session.getSnapshot()).toMatchObject({ phase: 'paused', translated: 1, pending: 1 })
    session.setActive(true)
    await session.idle()
    expect(batches).toEqual([['a'], ['b']])
    expect(session.getSnapshot().translated).toBe(2)
  })

  it('keeps accepted blocks after failure and retries only the missing block', async () => {
    const session = new PageTranslationSession('paper', 1, { maxUnits: 1 })
    const batches: string[][] = []
    let failB = true
    session.configure(async (batch) => {
      batches.push(batch.map((item) => item.id))
      if (batch[0]?.id === 'b' && failB) throw new Error('限流')
      return resultFor(batch)
    })
    session.setUnits([unit('a'), unit('b')])
    session.setActive(true)
    await session.idle()
    expect(session.getSnapshot()).toMatchObject({
      phase: 'waitingRetry',
      translated: 1,
      failedCount: 1,
      pending: 0,
      error: '限流',
      zh: { a: '译文 a' },
    })
    failB = false
    session.retry()
    await session.idle()
    expect(batches).toEqual([['a'], ['b'], ['b']])
    expect(session.getSnapshot()).toMatchObject({
      phase: 'complete',
      translated: 2,
      failedCount: 0,
    })
  })

  it('preserves accepted text when a forced refresh fails', async () => {
    const session = new PageTranslationSession('paper', 1)
    let fail = false
    const modes: boolean[] = []
    session.configure(async (batch, options) => {
      modes.push(options.force)
      if (fail) throw new Error('返修失败')
      return resultFor(batch, options.force ? '新稿' : '旧稿')
    })
    session.setUnits([unit('a')])
    session.setActive(true)
    await session.idle()
    fail = true
    session.refresh()
    await session.idle()
    expect(modes).toEqual([false, true])
    expect(session.getSnapshot()).toMatchObject({
      zh: { a: '旧稿 a' },
      refreshing: false,
      refreshError: '返修失败',
      translated: 1,
    })
  })

  it('ignores the older in-flight response after a new refresh starts', async () => {
    const session = new PageTranslationSession('paper', 1)
    const oldRequest = deferred<InlineTranslationResult>()
    const newRequest = deferred<InlineTranslationResult>()
    let call = 0
    session.configure(async (_batch) => {
      call += 1
      return call === 1 ? oldRequest.promise : newRequest.promise
    })
    session.setUnits([unit('a')])
    session.setActive(true)
    session.refresh()
    expect(call).toBe(2)
    newRequest.resolve(resultFor([unit('a')], '新稿'))
    await turn()
    expect(session.getSnapshot().zh).toEqual({ a: '新稿 a' })
    oldRequest.resolve(resultFor([unit('a')], '旧稿'))
    await turn()
    await session.idle()
    expect(session.getSnapshot().zh).toEqual({ a: '新稿 a' })
  })

  it('does not request a unit hidden by a media revision and reuses it only if revealed again', async () => {
    const session = new PageTranslationSession('paper', 1, { maxUnits: 1 })
    const requested: string[][] = []
    const first = deferred<InlineTranslationResult>()
    session.configure(async (batch) => {
      requested.push(batch.map((item) => item.id))
      if (requested.length === 1) return first.promise
      return resultFor(batch)
    })
    session.setUnits([unit('visible'), unit('covered')])
    session.setActive(true)
    session.setUnits([unit('visible')])
    first.resolve(resultFor([unit('visible')]))
    await session.idle()
    expect(requested).toEqual([['visible']])
    session.setUnits([unit('visible'), unit('covered')])
    session.setActive(true)
    await session.idle()
    expect(requested).toEqual([['visible'], ['covered']])
  })

  it('never accepts a response for an id outside the requested batch', () => {
    const state = mergeAcceptedResponse({ zh: {}, failed: {} }, [unit('requested')], {
      ...resultFor([unit('requested'), unit('foreign')]),
    })
    expect(state.zh).toEqual({ requested: '译文 requested' })
    expect(state.zh.foreign).toBeUndefined()
    expect(state.failed).toEqual({})
  })

  it('publishes accepted blocks before a delayed repair and then merges repaired blocks', async () => {
    const session = new PageTranslationSession('paper', 4, { maxUnits: 6 })
    const repairGate = deferred<InlineTranslationRepairResult>()
    const repairRequests: Array<Record<string, unknown>> = []
    session.configure(
      async () => ({
        page: 4,
        units: [{ ...unit('a'), zh: '译文 a' }],
        missingIds: ['b'],
        rejected: [{ id: 'b', issues: [{ code: 'missing', message: '数字缺失' }] }],
        repairToken: 'repair-1',
        cached: false,
      }),
      async (request) => {
        repairRequests.push({ ...request })
        return repairGate.promise
      },
    )
    session.setUnits([unit('a'), unit('b')])
    session.setActive(true)
    await turn()
    expect(session.getSnapshot()).toMatchObject({
      phase: 'repairing',
      translated: 1,
      zh: { a: '译文 a' },
      inFlight: 1,
    })
    expect(repairRequests).toEqual([{ repairToken: 'repair-1', id: 'paper', page: 4 }])
    repairGate.resolve({
      page: 4,
      units: [{ ...unit('b'), zh: '返修 b' }],
      missingIds: [],
      rejected: [],
      cached: false,
    })
    await session.idle()
    expect(session.getSnapshot()).toMatchObject({
      phase: 'complete',
      translated: 2,
      zh: { a: '译文 a', b: '返修 b' },
    })
  })

  it('keeps first-pass accepted blocks when repair fails', async () => {
    const session = new PageTranslationSession('paper', 4)
    session.configure(
      async () => ({
        page: 4,
        units: [{ ...unit('a'), zh: '译文 a' }],
        missingIds: ['b'],
        rejected: [{ id: 'b', issues: [] }],
        repairToken: 'repair-1',
        cached: false,
      }),
      async () => {
        throw new Error('返修超时')
      },
    )
    session.setUnits([unit('a'), unit('b')])
    session.setActive(true)
    await session.idle()
    expect(session.getSnapshot()).toMatchObject({
      phase: 'waitingRetry',
      translated: 1,
      failedCount: 1,
      zh: { a: '译文 a' },
      error: '返修超时',
    })
  })

  it('stops further batches on cancel, keeps accepted blocks, and retries only the missing ones', async () => {
    const session = new PageTranslationSession('paper', 1, { maxUnits: 1 })
    const batches: string[][] = []
    const inFlightB = deferred<InlineTranslationResult>()
    session.configure(async (batch) => {
      batches.push(batch.map((item) => item.id))
      if (batch[0]?.id === 'b' && batches.length === 2) return inFlightB.promise
      return resultFor(batch)
    })
    session.setUnits([unit('a'), unit('b'), unit('c')])
    session.setActive(true)
    await turn()
    expect(batches).toEqual([['a'], ['b']])
    expect(session.getSnapshot()).toMatchObject({
      phase: 'translating',
      translated: 1,
      pending: 2,
      inFlight: 1,
      runningIds: ['b'],
    })

    session.cancel()
    expect(session.getSnapshot()).toMatchObject({
      phase: 'cancelled',
      translated: 1,
      pending: 2,
      inFlight: 0,
      runningIds: [],
      zh: { a: '译文 a' },
    })
    // A late response from the cancelled request must not be published or
    // start the next batch; only the explicitly accepted block remains.
    inFlightB.resolve(resultFor([unit('b')], '迟到译文'))
    await session.idle()
    expect(batches).toEqual([['a'], ['b']])
    expect(session.getSnapshot()).toMatchObject({
      phase: 'cancelled',
      translated: 1,
      zh: { a: '译文 a' },
    })

    session.retry()
    await session.idle()
    expect(batches).toEqual([['a'], ['b'], ['b'], ['c']])
    expect(session.getSnapshot()).toMatchObject({
      phase: 'complete',
      translated: 3,
      pending: 0,
      failedCount: 0,
    })
    expect(session.getSnapshot().error).toBeUndefined()
  })
})
