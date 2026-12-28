import { describe, expect, it } from 'vitest'
import {
  mergeAcceptedResponse,
  PageTranslationSession,
} from '../../src/client/bilingual/page-session.js'
import { inlineToolbarModel } from '../../src/client/bilingual/toolbar-status.js'
import type {
  InlineSourceUnit,
  InlineTranslationAttemptResult,
  InlineTranslationRepairResult,
  InlineTranslationResult,
} from '../../src/shared/translate.js'

function unit(id: string, text = `source ${id}`): InlineSourceUnit {
  return { id, text, kind: 'body' }
}

function deferred<T>(): {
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

function resultFor(
  page: number,
  units: readonly InlineSourceUnit[],
  zh = '译文',
): InlineTranslationResult {
  return {
    page,
    units: units.map((item) => ({ ...item, zh: `${zh} ${item.id}` })),
    missingIds: [],
    cached: false,
  }
}

function attemptFor(
  page: number,
  accepted: readonly InlineSourceUnit[],
  missing: readonly InlineSourceUnit[],
  zh = '旧译文',
): InlineTranslationAttemptResult {
  return {
    ...resultFor(page, accepted, zh),
    missingIds: missing.map((item) => item.id),
    rejected: missing.map((item) => ({
      id: item.id,
      issues: [{ code: 'missing_output' as const, message: '数字行仍缺失' }],
    })),
    repairToken: 'repair-token',
    cached: false,
  }
}

async function settleMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('T01 M4: repair completion is filtered by current same-text units', () => {
  it('probe A: a covered block removed during repair leaves no ghost error, no errorCode and no halt', async () => {
    const a = unit('a', 'Title and prose')
    const b = unit('b', 'Second prose paragraph')
    const c = unit('c', '84.10 12.30 70.25')
    const repairGate = deferred<InlineTranslationRepairResult>()
    let attemptCalls = 0
    let repairCalls = 0
    const session = new PageTranslationSession('probe-a-result', 10, {
      maxChars: 1600,
      maxUnits: 6,
    })
    session.configure(
      async (batch) => {
        attemptCalls += 1
        if (attemptCalls > 1) {
          return {
            ...resultFor(10, batch, '补译'),
            rejected: [],
            cached: false,
          }
        }
        return {
          page: 10,
          units: [a, b].map((item) => ({ ...item, zh: `旧译文 ${item.id}` })),
          missingIds: [c.id],
          rejected: [{ id: c.id, issues: [{ code: 'missing_output', message: '数字行缺失' }] }],
          repairToken: 'repair-token',
          cached: false,
        }
      },
      async () => {
        repairCalls += 1
        return repairGate.promise
      },
    )
    session.setUnits([a, c, b])
    session.setActive(true)
    await settleMicrotasks()
    expect(repairCalls).toBe(1)

    // Late graphics cover the numeric row while the repair call is in flight.
    session.setUnits([a, b])
    repairGate.resolve({
      page: 10,
      units: [],
      missingIds: [c.id],
      rejected: [{ id: c.id, issues: [{ code: 'missing_output', message: '数字行仍缺失' }] }],
      cached: false,
    })
    await session.idle()
    const snapshot = session.getSnapshot()
    expect(snapshot).toMatchObject({
      phase: 'complete',
      translated: 2,
      total: 2,
      pending: 0,
      failedCount: 0,
      failed: {},
    })
    expect(snapshot.error).toBeUndefined()
    expect(snapshot.errorCode).toBeUndefined()
    expect(snapshot.refreshError).toBeUndefined()
    expect(snapshot.refreshErrorCode).toBeUndefined()
    expect(snapshot.zh).toEqual({ a: '旧译文 a', b: '旧译文 b' })
    expect(attemptCalls).toBe(1)
    const toolbar = inlineToolbarModel({
      page: 10,
      phase: 'ready',
      state: snapshot.phase,
      translated: snapshot.translated,
      pending: snapshot.pending,
      failed: snapshot.failedCount,
      total: snapshot.total,
      hasReferences: false,
      refreshing: snapshot.refreshing,
      inFlight: snapshot.inFlight,
      ...(snapshot.error === undefined ? {} : { error: snapshot.error }),
      ...(snapshot.errorCode === undefined ? {} : { errorCode: snapshot.errorCode }),
    })
    expect(toolbar.tone).toBe('normal')
    expect(toolbar.label).not.toContain('重译失败')

    // No halt is left behind: a newly visible block starts without retry().
    session.setUnits([a, b, unit('d', 'Newly visible paragraph')])
    await session.idle()
    expect(attemptCalls).toBe(2)
    expect(session.getSnapshot()).toMatchObject({
      phase: 'complete',
      translated: 3,
      total: 3,
      pending: 0,
      failedCount: 0,
    })
  })

  it('probe A catch: a thrown repair after the last missing block was removed does not error or halt', async () => {
    const a = unit('a', 'Title and prose')
    const b = unit('b', 'Second prose paragraph')
    const c = unit('c', '84.10 12.30 70.25')
    const repairGate = deferred<InlineTranslationRepairResult>()
    let attemptCalls = 0
    let repairCalls = 0
    const session = new PageTranslationSession('probe-a-throw', 10)
    session.configure(
      async (batch) => {
        attemptCalls += 1
        if (attemptCalls > 1) {
          return {
            ...resultFor(10, batch, '补译'),
            rejected: [],
            cached: false,
          }
        }
        return {
          page: 10,
          units: [a, b].map((item) => ({ ...item, zh: `旧译文 ${item.id}` })),
          missingIds: [c.id],
          rejected: [{ id: c.id, issues: [{ code: 'missing_output', message: '数字行缺失' }] }],
          repairToken: 'repair-token',
          cached: false,
        }
      },
      async () => {
        repairCalls += 1
        return repairGate.promise
      },
    )
    session.setUnits([a, c, b])
    session.setActive(true)
    await settleMicrotasks()
    expect(repairCalls).toBe(1)

    session.setUnits([a, b])
    repairGate.reject(Object.assign(new Error('数字行返修超时'), { code: 'ERR_MODEL_TIMEOUT' }))
    await session.idle()
    const snapshot = session.getSnapshot()
    expect(snapshot).toMatchObject({
      phase: 'complete',
      translated: 2,
      total: 2,
      failedCount: 0,
      pending: 0,
    })
    expect(snapshot.error).toBeUndefined()
    expect(snapshot.errorCode).toBeUndefined()
    expect(snapshot.refreshError).toBeUndefined()
    expect(attemptCalls).toBe(1)

    session.setUnits([a, b, unit('d', 'Newly visible after thrown repair')])
    await session.idle()
    expect(attemptCalls).toBe(2)
    const afterNewUnit = session.getSnapshot()
    expect(afterNewUnit).toMatchObject({
      phase: 'complete',
      translated: 3,
      total: 3,
    })
    expect(afterNewUnit.error).toBeUndefined()
  })

  it('still reports a real repair rejection for a current same-text block and allows retry', async () => {
    const a = unit('a', 'Visible title')
    const c = unit('c', 'Visible numeric paragraph')
    let mode: 'fail' | 'ok' = 'fail'
    const batches: string[][] = []
    const session = new PageTranslationSession('live-repair-result', 10)
    session.configure(
      async (batch) => {
        batches.push(batch.map((item) => item.id))
        if (mode === 'fail') {
          return attemptFor(10, [a], [c])
        }
        return resultFor(10, batch, '补译')
      },
      async () => ({
        page: 10,
        units: [],
        missingIds: [c.id],
        rejected: [{ id: c.id, issues: [{ code: 'missing_output', message: '数字行仍缺失' }] }],
        cached: false,
      }),
    )
    session.setUnits([a, c])
    session.setActive(true)
    await session.idle()
    let snapshot = session.getSnapshot()
    expect(snapshot).toMatchObject({
      phase: 'waitingRetry',
      translated: 1,
      total: 2,
      pending: 0,
      failedCount: 1,
      failed: { c: '数字行仍缺失' },
      error: '数字行仍缺失',
    })
    expect(snapshot.zh).toEqual({ a: '旧译文 a' })
    expect(batches).toEqual([['a', 'c']])

    mode = 'ok'
    session.retry()
    await session.idle()
    snapshot = session.getSnapshot()
    expect(batches).toEqual([['a', 'c'], ['c']])
    expect(snapshot).toMatchObject({
      phase: 'complete',
      translated: 2,
      total: 2,
      pending: 0,
      failedCount: 0,
      failed: {},
    })
    expect(snapshot.error).toBeUndefined()
    expect(snapshot.errorCode).toBeUndefined()
    expect(snapshot.zh).toEqual({ a: '旧译文 a', c: '补译 c' })
  })

  it('still reports a live repair exception with its structured code and recovers on retry', async () => {
    const a = unit('a', 'Visible title')
    const c = unit('c', 'Visible numeric paragraph')
    let mode: 'fail' | 'ok' = 'fail'
    const batches: string[][] = []
    const session = new PageTranslationSession('live-repair-throw', 10)
    session.configure(
      async (batch) => {
        batches.push(batch.map((item) => item.id))
        if (mode === 'fail') return attemptFor(10, [a], [c])
        return resultFor(10, batch, '补译')
      },
      async () => {
        throw Object.assign(new Error('返修暂时超时'), { code: 'ERR_MODEL_TIMEOUT' })
      },
    )
    session.setUnits([a, c])
    session.setActive(true)
    await session.idle()
    let snapshot = session.getSnapshot()
    expect(snapshot).toMatchObject({
      phase: 'waitingRetry',
      translated: 1,
      total: 2,
      failedCount: 1,
      error: '返修暂时超时',
      errorCode: 'ERR_MODEL_TIMEOUT',
    })
    expect(snapshot.failed.c).toBe('返修暂时超时')

    mode = 'ok'
    session.retry()
    await session.idle()
    snapshot = session.getSnapshot()
    expect(batches).toEqual([['a', 'c'], ['c']])
    expect(snapshot).toMatchObject({
      phase: 'complete',
      translated: 2,
      total: 2,
      failedCount: 0,
      pending: 0,
    })
    expect(snapshot.error).toBeUndefined()
    expect(snapshot.errorCode).toBeUndefined()
    expect(snapshot.zh).toEqual({ a: '旧译文 a', c: '补译 c' })
  })

  it('reconciles a real request failure when late graphics later remove the only failed block', async () => {
    const a = unit('a', 'Already translated')
    const c = unit('c', 'Numeric row that will be covered')
    const requested: string[][] = []
    const session = new PageTranslationSession('request-failure-covered', 10, {
      maxChars: 1600,
      maxUnits: 1,
    })
    session.configure(async (batch) => {
      requested.push(batch.map((item) => item.id))
      if (batch[0]?.id === c.id) {
        throw Object.assign(new Error('数字行请求超时'), { code: 'ERR_MODEL_TIMEOUT' })
      }
      return resultFor(10, batch)
    })
    session.setUnits([a, c])
    session.setActive(true)
    await session.idle()
    let snapshot = session.getSnapshot()
    expect(snapshot).toMatchObject({
      phase: 'waitingRetry',
      translated: 1,
      total: 2,
      failedCount: 1,
      error: '数字行请求超时',
      errorCode: 'ERR_MODEL_TIMEOUT',
    })
    expect(snapshot.failed.c).toBe('数字行请求超时')

    // The covered block disappears: no current failed unit remains, so the
    // old transport error and halt must not leak onto the complete visible page.
    session.setUnits([a])
    await session.idle()
    snapshot = session.getSnapshot()
    expect(snapshot).toMatchObject({
      phase: 'complete',
      translated: 1,
      total: 1,
      pending: 0,
      failedCount: 0,
      failed: {},
      zh: { a: '译文 a' },
    })
    expect(snapshot.error).toBeUndefined()
    expect(snapshot.errorCode).toBeUndefined()
    expect(requested).toEqual([['a'], ['c']])

    // Halt was cleared: a newly revealed prose block starts without retry().
    session.setUnits([a, unit('d', 'Newly visible after resolving old failure')])
    await session.idle()
    expect(requested).toEqual([['a'], ['c'], ['d']])
    const afterNewUnit = session.getSnapshot()
    expect(afterNewUnit).toMatchObject({
      phase: 'complete',
      translated: 2,
      total: 2,
    })
    expect(afterNewUnit.error).toBeUndefined()
  })

  it('clears a recorded failure when the same id is rewritten and requests the new text without retry', async () => {
    const oldUnit = unit('b1', 'OLD SOURCE TEXT')
    const newUnit = unit('b1', 'NEW SOURCE TEXT')
    const requestedTexts: string[][] = []
    const session = new PageTranslationSession('rewrite-after-failure', 1)
    session.configure(async (batch) => {
      requestedTexts.push(batch.map((item) => item.text))
      if (batch[0]?.text === oldUnit.text) {
        throw Object.assign(new Error('旧文请求超时'), { code: 'ERR_MODEL_TIMEOUT' })
      }
      return resultFor(1, batch, '新译文')
    })
    session.setUnits([oldUnit])
    session.setActive(true)
    await session.idle()
    let snapshot = session.getSnapshot()
    expect(snapshot).toMatchObject({
      phase: 'waitingRetry',
      failedCount: 1,
      error: '旧文请求超时',
      errorCode: 'ERR_MODEL_TIMEOUT',
    })

    // Same id, new source text: old failed marker is no longer applicable.
    session.setUnits([newUnit])
    await session.idle()
    expect(requestedTexts).toEqual([['OLD SOURCE TEXT'], ['NEW SOURCE TEXT']])
    snapshot = session.getSnapshot()
    expect(snapshot).toMatchObject({
      phase: 'complete',
      translated: 1,
      total: 1,
      pending: 0,
      failedCount: 0,
      zh: { b1: '新译文 b1' },
    })
    expect(snapshot.error).toBeUndefined()
    expect(snapshot.errorCode).toBeUndefined()
  })
})

describe('T01 M5: replies only apply to the exact current source text', () => {
  it('probe B: an OLD-text attempt reply is discarded and the NEW same-id text is requested and accepted', async () => {
    const oldUnit = unit('b1', 'OLD SOURCE TEXT')
    const newUnit = unit('b1', 'NEW SOURCE TEXT')
    const firstGate = deferred<InlineTranslationResult>()
    const requestedTexts: string[][] = []
    const session = new PageTranslationSession('probe-b-success', 1, {
      maxChars: 1600,
      maxUnits: 6,
    })
    session.configure(async (batch) => {
      requestedTexts.push(batch.map((item) => item.text))
      if (requestedTexts.length === 1) return firstGate.promise
      return resultFor(1, batch, '新译文')
    })
    session.setUnits([oldUnit])
    session.setActive(true)
    expect(requestedTexts).toEqual([['OLD SOURCE TEXT']])
    session.setUnits([newUnit])
    firstGate.resolve(resultFor(1, [oldUnit], '旧译文'))
    await session.idle()
    expect(requestedTexts).toEqual([['OLD SOURCE TEXT'], ['NEW SOURCE TEXT']])
    const snapshot = session.getSnapshot()
    expect(snapshot).toMatchObject({
      phase: 'complete',
      translated: 1,
      total: 1,
      pending: 0,
      failedCount: 0,
      zh: { b1: '新译文 b1' },
    })
    expect(snapshot.units).toEqual([newUnit])
    expect(snapshot.zh.b1).not.toContain('旧译文')
    expect(snapshot.error).toBeUndefined()
    expect(snapshot.failed).toEqual({})
  })

  it('ignores an OLD text cached/partial reply (units + pendingIds + missingIds) without stalling NEW', async () => {
    const oldUnit = unit('b1', 'OLD SOURCE TEXT')
    const newUnit = unit('b1', 'NEW SOURCE TEXT')
    const firstGate = deferred<InlineTranslationResult>()
    const requestedTexts: string[][] = []
    const session = new PageTranslationSession('probe-b-cached', 1)
    session.configure(async (batch) => {
      requestedTexts.push(batch.map((item) => item.text))
      if (requestedTexts.length === 1) return firstGate.promise
      return resultFor(1, batch, '新译文')
    })
    session.setUnits([oldUnit])
    session.setActive(true)
    session.setUnits([newUnit])
    firstGate.resolve({
      ...resultFor(1, [oldUnit], '旧译文'),
      missingIds: ['b1'],
      pendingIds: ['b1'],
      cached: true,
    })
    await session.idle()
    expect(requestedTexts).toEqual([['OLD SOURCE TEXT'], ['NEW SOURCE TEXT']])
    const snapshot = session.getSnapshot()
    expect(snapshot).toMatchObject({
      phase: 'complete',
      translated: 1,
      total: 1,
      pending: 0,
      failedCount: 0,
      zh: { b1: '新译文 b1' },
    })
    expect(snapshot.error).toBeUndefined()
    expect(snapshot.failed).toEqual({})
  })

  it('ignores a trailing failure from the OLD text request and still translates NEW', async () => {
    const oldUnit = unit('b1', 'OLD SOURCE TEXT')
    const newUnit = unit('b1', 'NEW SOURCE TEXT')
    const firstGate = deferred<InlineTranslationResult>()
    const requestedTexts: string[][] = []
    const session = new PageTranslationSession('probe-b-throw', 1)
    session.configure(async (batch) => {
      requestedTexts.push(batch.map((item) => item.text))
      if (requestedTexts.length === 1) return firstGate.promise
      return resultFor(1, batch, '新译文')
    })
    session.setUnits([oldUnit])
    session.setActive(true)
    session.setUnits([newUnit])
    firstGate.reject(Object.assign(new Error('旧请求超时'), { code: 'ERR_MODEL_TIMEOUT' }))
    await session.idle()
    expect(requestedTexts).toEqual([['OLD SOURCE TEXT'], ['NEW SOURCE TEXT']])
    const snapshot = session.getSnapshot()
    expect(snapshot).toMatchObject({
      phase: 'complete',
      translated: 1,
      total: 1,
      pending: 0,
      failedCount: 0,
      zh: { b1: '新译文 b1' },
    })
    expect(snapshot.error).toBeUndefined()
    expect(snapshot.errorCode).toBeUndefined()
    expect(snapshot.failed).toEqual({})
  })

  it('ignores an OLD text repair reply (translation, missing, rejected and error) and then requests NEW', async () => {
    const oldUnit = unit('b1', 'OLD SOURCE TEXT')
    const newUnit = unit('b1', 'NEW SOURCE TEXT')
    const repairGate = deferred<InlineTranslationRepairResult>()
    const requestedTexts: string[][] = []
    let repairCalls = 0
    const session = new PageTranslationSession('probe-b-repair', 1)
    session.configure(
      async (batch) => {
        requestedTexts.push(batch.map((item) => item.text))
        if (requestedTexts.length === 1) {
          return {
            page: 1,
            units: [],
            missingIds: [oldUnit.id],
            rejected: [
              { id: oldUnit.id, issues: [{ code: 'missing_output', message: '旧文缺失' }] },
            ],
            repairToken: 'repair-token',
            cached: false,
          }
        }
        return resultFor(1, batch, '新译文')
      },
      async () => {
        repairCalls += 1
        return repairGate.promise
      },
    )
    session.setUnits([oldUnit])
    session.setActive(true)
    await settleMicrotasks()
    expect(repairCalls).toBe(1)
    session.setUnits([newUnit])
    repairGate.resolve({
      page: 1,
      units: [{ ...oldUnit, zh: '旧译文 b1' }],
      missingIds: [oldUnit.id],
      rejected: [{ id: oldUnit.id, issues: [{ code: 'missing_output', message: '旧文仍缺失' }] }],
      error: { code: 'ERR_MODEL_TIMEOUT', message: '旧文返修失败' },
      cached: false,
    })
    await session.idle()
    expect(repairCalls).toBe(1)
    expect(requestedTexts).toEqual([['OLD SOURCE TEXT'], ['NEW SOURCE TEXT']])
    const snapshot = session.getSnapshot()
    expect(snapshot).toMatchObject({
      phase: 'complete',
      translated: 1,
      total: 1,
      pending: 0,
      failedCount: 0,
      zh: { b1: '新译文 b1' },
    })
    expect(snapshot.units).toEqual([newUnit])
    expect(snapshot.zh.b1).not.toContain('旧译文')
    expect(snapshot.error).toBeUndefined()
    expect(snapshot.errorCode).toBeUndefined()
    expect(snapshot.failed).toEqual({})
  })

  it('does not resume a paused repair token for rewritten text; NEW is translated as ordinary work', async () => {
    const oldUnit = unit('b1', 'OLD SOURCE TEXT')
    const newUnit = unit('b1', 'NEW SOURCE TEXT')
    const attemptGate = deferred<InlineTranslationAttemptResult>()
    const requestedTexts: string[][] = []
    let repairCalls = 0
    const session = new PageTranslationSession('probe-b-pending-repair', 1)
    session.configure(
      async (batch) => {
        requestedTexts.push(batch.map((item) => item.text))
        if (requestedTexts.length === 1) return attemptGate.promise
        return resultFor(1, batch, '新译文')
      },
      async () => {
        repairCalls += 1
        return { ...resultFor(1, [], '旧返修'), rejected: [], cached: false }
      },
    )
    session.setUnits([oldUnit])
    session.setActive(true)
    session.setActive(false)
    attemptGate.resolve({
      page: 1,
      units: [],
      missingIds: [oldUnit.id],
      rejected: [{ id: oldUnit.id, issues: [{ code: 'missing_output', message: '旧文缺失' }] }],
      repairToken: 'repair-token',
      cached: false,
    })
    await session.idle()
    expect(session.getSnapshot()).toMatchObject({ phase: 'paused', translated: 0, total: 1 })
    // Same id, new source text: the paused repair token must not be reused.
    session.setUnits([newUnit])
    session.setActive(true)
    await session.idle()
    expect(repairCalls).toBe(0)
    expect(requestedTexts).toEqual([['OLD SOURCE TEXT'], ['NEW SOURCE TEXT']])
    const snapshot = session.getSnapshot()
    expect(snapshot).toMatchObject({
      phase: 'complete',
      translated: 1,
      total: 1,
      zh: { b1: '新译文 b1' },
    })
    expect(snapshot.error).toBeUndefined()
  })

  it('mergeAcceptedResponse rejects old-text units/missingIds when current has the same id with new text', () => {
    const oldUnit = unit('b1', 'OLD SOURCE TEXT')
    const newUnit = unit('b1', 'NEW SOURCE TEXT')
    const merged = mergeAcceptedResponse(
      { zh: {}, failed: {} },
      [oldUnit],
      {
        ...resultFor(1, [oldUnit], '旧译文'),
        missingIds: ['b1'],
      },
      { current: [newUnit] },
    )
    expect(merged).toEqual({ zh: {}, failed: {} })
    const currentMerged = mergeAcceptedResponse(
      { zh: {}, failed: {} },
      [oldUnit],
      resultFor(1, [oldUnit], '旧译文'),
      { current: [newUnit] },
    )
    expect(currentMerged).toEqual({ zh: {}, failed: {} })
  })
})
