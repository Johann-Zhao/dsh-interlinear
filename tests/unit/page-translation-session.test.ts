import { describe, expect, it } from 'vitest'
import {
  MISSING_TRANSLATION_MESSAGE,
  mergeAcceptedResponse,
  PageTranslationSession,
  REPAIR_MISSING_TRANSLATION_MESSAGE,
  WAITING_PROTOCOL_ERROR_MESSAGE,
} from '../../src/client/bilingual/page-session'
import { inlineToolbarModel } from '../../src/client/bilingual/toolbar-status'
import type {
  InlineSourceUnit,
  InlineTranslationAttemptResult,
  InlineTranslationRepairResult,
  InlineTranslationResult,
  InlineTranslationWaitingPhase,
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
    const signals: AbortSignal[] = []
    session.configure(async (_batch, options) => {
      signals.push(options.signal)
      call += 1
      return call === 1 ? oldRequest.promise : newRequest.promise
    })
    session.setUnits([unit('a')])
    session.setActive(true)
    expect(call).toBe(1)
    session.refresh()
    expect(signals[0]?.aborted).toBe(true)
    // The successor waits for the aborted old runner to settle: never two
    // physical translation requests for the same page at once.
    expect(call).toBe(1)
    oldRequest.resolve(resultFor([unit('a')], '旧稿'))
    await turn()
    await turn()
    expect(call).toBe(2)
    expect(signals[1]?.aborted).toBe(false)
    expect(session.getSnapshot().zh).toEqual({})
    newRequest.resolve(resultFor([unit('a')], '新稿'))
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

  it('publishes cached blocks immediately from a deferred partial and continues with only pending ids', async () => {
    const session = new PageTranslationSession('paper', 1)
    const pendingResult = deferred<InlineTranslationResult>()
    const batches: string[][] = []
    session.configure(async (batch) => {
      batches.push(batch.map((item) => item.id))
      if (batches.length === 1) {
        return {
          page: 1,
          units: [{ ...unit('a'), zh: '缓存译文 a' }],
          missingIds: ['b'],
          pendingIds: ['b'],
          rejected: [],
          cached: true,
        }
      }
      return pendingResult.promise
    })
    session.setUnits([unit('a'), unit('b')])
    session.setActive(true)
    for (let index = 0; index < 10 && batches.length < 2; index += 1) await turn()

    // The follow-up request for b is still in flight: a is already visible,
    // b is pending (not failed), and the cached block was not requested again.
    expect(batches).toEqual([['a', 'b'], ['b']])
    expect(session.getSnapshot()).toMatchObject({
      phase: 'translating',
      translated: 1,
      pending: 1,
      failedCount: 0,
      inFlight: 1,
      zh: { a: '缓存译文 a' },
    })
    expect(session.getSnapshot().failed.b).toBeUndefined()

    pendingResult.resolve(resultFor([unit('b')], '补译'))
    await session.idle()
    expect(session.getSnapshot()).toMatchObject({
      phase: 'complete',
      translated: 2,
      pending: 0,
      failedCount: 0,
      zh: { a: '缓存译文 a', b: '补译 b' },
    })
  })

  it('stops with a retryable error instead of looping when pending ids repeat without progress', async () => {
    const session = new PageTranslationSession('paper', 1)
    const batches: string[][] = []
    session.configure(async (batch) => {
      batches.push(batch.map((item) => item.id))
      const accepted = batch.filter((item) => item.id === 'a')
      const pendingIds = batch.filter((item) => item.id !== 'a').map((item) => item.id)
      return {
        page: 1,
        units: accepted.map((item) => ({ ...item, zh: '缓存译文 a' })),
        missingIds: pendingIds,
        pendingIds,
        rejected: [],
        cached: accepted.length > 0,
      }
    })
    session.setUnits([unit('a'), unit('b')])
    session.setActive(true)
    await session.idle()

    expect(batches).toEqual([['a', 'b'], ['b']])
    expect(session.getSnapshot()).toMatchObject({
      phase: 'waitingRetry',
      translated: 1,
      pending: 0,
      failedCount: 1,
      zh: { a: '缓存译文 a' },
      error: '翻译服务重复返回待处理段落，已停止等待；请重试',
    })
    expect(session.getSnapshot().failed.b).toBe('翻译服务重复返回待处理段落，已停止等待；请重试')
  })

  it('keeps a deferred cached block when the pending follow-up fails and retries only the pending id', async () => {
    const session = new PageTranslationSession('paper', 1)
    const batches: string[][] = []
    let fail = true
    session.configure(async (batch) => {
      batches.push(batch.map((item) => item.id))
      if (batch.every((item) => item.id === 'b')) {
        if (fail) throw new Error('限流')
        return resultFor(batch, '补译')
      }
      return {
        page: 1,
        units: [{ ...unit('a'), zh: '缓存译文 a' }],
        missingIds: ['b'],
        pendingIds: ['b'],
        rejected: [],
        cached: true,
      }
    })
    session.setUnits([unit('a'), unit('b')])
    session.setActive(true)
    await session.idle()

    expect(batches).toEqual([['a', 'b'], ['b']])
    expect(session.getSnapshot()).toMatchObject({
      phase: 'waitingRetry',
      translated: 1,
      failedCount: 1,
      error: '限流',
      zh: { a: '缓存译文 a' },
    })

    fail = false
    session.retry()
    await session.idle()
    expect(batches).toEqual([['a', 'b'], ['b'], ['b']])
    expect(session.getSnapshot()).toMatchObject({
      phase: 'complete',
      translated: 2,
      failedCount: 0,
      zh: { a: '缓存译文 a', b: '补译 b' },
    })
    expect(session.getSnapshot().error).toBeUndefined()
  })

  it.each([
    {
      label: 'timeout',
      hostError: {
        code: 'ERR_MODEL_TIMEOUT',
        message: '翻译模型超过 60 秒没有完成，已返回成功的段落',
      },
    },
    {
      label: 'unavailable model',
      hostError: {
        code: 'ERR_MODEL_UNAVAILABLE',
        message: '翻译模型尚不可用，已保留通过的段落。',
      },
    },
  ])(
    'uses the Host attempt error summary for missing blocks after partial success ($label)',
    async ({ hostError }) => {
      const session = new PageTranslationSession('paper', 1)
      const batches: string[][] = []
      let healed = false
      session.configure(async (batch) => {
        batches.push(batch.map((item) => item.id))
        if (batch.some((item) => item.id === 'a')) {
          return {
            page: 1,
            units: [{ ...unit('a'), zh: '已保留的译文 a' }],
            missingIds: ['b'],
            rejected: [],
            cached: false,
            error: hostError,
          }
        }
        healed = true
        return resultFor(batch, '补译')
      })
      session.setUnits([unit('a'), unit('b')])
      session.setActive(true)
      await session.idle()

      const snapshot = session.getSnapshot()
      expect(snapshot).toMatchObject({
        phase: 'waitingRetry',
        translated: 1,
        failedCount: 1,
        pending: 0,
        error: hostError.message,
        errorCode: hostError.code,
        zh: { a: '已保留的译文 a' },
        failed: { b: hostError.message },
      })
      expect(snapshot.refreshErrorCode).toBeUndefined()
      expect(snapshot.failed.b).not.toBe('模型没有返回全部译文')
      expect(batches).toEqual([['a', 'b']])

      // What the persistent toolbar receives from mirror-page: the concrete
      // Host summary must stay visible as the status detail.
      const toolbar = inlineToolbarModel({
        page: 1,
        phase: 'error',
        state: snapshot.phase,
        translated: snapshot.translated,
        pending: snapshot.pending,
        failed: snapshot.failedCount,
        total: snapshot.total,
        hasReferences: false,
        refreshing: snapshot.refreshing,
        inFlight: snapshot.inFlight,
        error: snapshot.error,
        errorCode: snapshot.errorCode,
      })
      if (hostError.code === 'ERR_MODEL_UNAVAILABLE') {
        expect(toolbar).toMatchObject({
          label: '翻译模型不可用 · 请检查账号或模型配置后重开',
          tone: 'error',
          busy: false,
          canStop: false,
          canRetry: false,
          canRedo: false,
          detail: '翻译模型暂不可用，请检查账号登录、模型与接口配置后重开本页；也可稍后重试。',
        })
        expect(toolbar.retryLabel).toBeUndefined()
      } else {
        expect(toolbar).toMatchObject({
          label: '已保留 1 段 · 还有 1 段',
          tone: 'error',
          busy: false,
          canRetry: true,
          detail: hostError.message,
        })
      }
      expect(toolbar.label).not.toContain('已译')

      if (hostError.code === 'ERR_MODEL_UNAVAILABLE') {
        // T03/T09b: unavailable is non-retryable at both toolbar and page
        // layer; retry/refresh must not issue a blind new RPC.
        session.retry()
        session.refresh()
        await session.idle()
        await turn()
        expect(healed).toBe(false)
        expect(batches).toEqual([['a', 'b']])
        expect(session.getSnapshot()).toMatchObject({
          phase: 'waitingRetry',
          translated: 1,
          failedCount: 1,
          error: hostError.message,
          errorCode: 'ERR_MODEL_UNAVAILABLE',
          zh: { a: '已保留的译文 a' },
          failed: { b: hostError.message },
        })
        expect(session.getSnapshot().refreshing).toBe(false)
      } else {
        session.retry()
        await session.idle()
        expect(healed).toBe(true)
        expect(batches).toEqual([['a', 'b'], ['b']])
        expect(session.getSnapshot()).toMatchObject({
          phase: 'complete',
          translated: 2,
          failedCount: 0,
          zh: { a: '已保留的译文 a', b: '补译 b' },
        })
        expect(session.getSnapshot().error).toBeUndefined()
        expect(session.getSnapshot().errorCode).toBeUndefined()
        expect(session.getSnapshot().refreshErrorCode).toBeUndefined()
      }
    },
  )

  it('aborts on cancel, waits for the old runner before retry, and rejects its late reply', async () => {
    const session = new PageTranslationSession('paper', 1)
    const first = deferred<InlineTranslationResult>()
    const second = deferred<InlineTranslationResult>()
    const requests: Array<{ ids: string[]; signal: AbortSignal }> = []
    session.configure(async (batch, options) => {
      requests.push({ ids: batch.map((item) => item.id), signal: options.signal })
      return requests.length === 1 ? first.promise : second.promise
    })
    session.setUnits([unit('a'), unit('b')])
    session.setActive(true)
    expect(requests).toHaveLength(1)
    expect(requests[0]?.signal.aborted).toBe(false)

    session.cancel()
    expect(requests[0]?.signal.aborted).toBe(true)
    expect(session.getSnapshot()).toMatchObject({ phase: 'cancelled' })
    session.retry()
    // Even an immediate retry must not overlap the aborted physical request.
    expect(requests).toHaveLength(1)
    expect(requests[0]?.signal.aborted).toBe(true)

    // A transport that ignores abort still cannot publish the old generation.
    first.resolve(resultFor([unit('a'), unit('b')], '旧稿'))
    await turn()
    await turn()
    await turn()
    expect(requests).toHaveLength(2)
    expect(requests[1]?.ids).toEqual(['a', 'b'])
    expect(requests[1]?.signal.aborted).toBe(false)
    expect(session.getSnapshot().zh).toEqual({})

    second.resolve(resultFor([unit('a'), unit('b')], '新稿'))
    await session.idle()
    expect(session.getSnapshot()).toMatchObject({
      phase: 'complete',
      translated: 2,
      failedCount: 0,
      zh: { a: '新稿 a', b: '新稿 b' },
    })
    expect(session.getSnapshot().error).toBeUndefined()
  })

  it('settles an aborted runner promptly and starts the refill without an extra wait', async () => {
    const session = new PageTranslationSession('paper', 1)
    const requests: Array<{ ids: string[]; signal: AbortSignal }> = []
    session.configure(async (batch, options) => {
      requests.push({ ids: batch.map((item) => item.id), signal: options.signal })
      if (requests.length === 1) {
        return await new Promise<InlineTranslationResult>((_resolve, reject) => {
          options.signal.addEventListener(
            'abort',
            () => reject(new DOMException('aborted', 'AbortError')),
            { once: true },
          )
        })
      }
      return resultFor(batch, '补译')
    })
    session.setUnits([unit('a'), unit('b')])
    session.setActive(true)
    session.cancel()
    expect(requests[0]?.signal.aborted).toBe(true)
    session.retry()
    await session.idle()
    expect(requests).toHaveLength(2)
    expect(requests[1]?.signal.aborted).toBe(false)
    expect(session.getSnapshot()).toMatchObject({
      phase: 'complete',
      translated: 2,
      failedCount: 0,
      zh: { a: '补译 a', b: '补译 b' },
    })
  })

  it('does not repair in the background after leaving; returning resumes the repair', async () => {
    const session = new PageTranslationSession('paper', 1)
    const first = deferred<InlineTranslationAttemptResult>()
    const requests: Array<{ ids: string[]; signal: AbortSignal }> = []
    const repairs: Array<{ token: string; signal: AbortSignal }> = []
    session.configure(
      async (batch, options) => {
        requests.push({ ids: batch.map((item) => item.id), signal: options.signal })
        return first.promise
      },
      async (request, options) => {
        repairs.push({ token: request.repairToken, signal: options.signal })
        return {
          page: 1,
          units: [{ ...unit('b'), zh: '补译 b' }],
          missingIds: [],
          rejected: [],
          cached: false,
        }
      },
    )
    session.setUnits([unit('a'), unit('b')])
    session.setActive(true)
    session.setActive(false)
    expect(requests[0]?.signal.aborted).toBe(false)
    first.resolve({
      page: 1,
      units: [{ ...unit('a'), zh: '缓存 a' }],
      missingIds: ['b'],
      rejected: [{ id: 'b', issues: [{ code: 'missing_chinese', message: '缺少中文译文' }] }],
      repairToken: 'repair-paused',
      cached: false,
    })
    await session.idle()
    expect(repairs).toHaveLength(0)
    expect(requests).toHaveLength(1)
    expect(session.getSnapshot()).toMatchObject({
      phase: 'paused',
      translated: 1,
      pending: 1,
      failedCount: 0,
      zh: { a: '缓存 a' },
    })
    expect(session.getSnapshot().failed.b).toBeUndefined()
    expect(session.getSnapshot().error).toBeUndefined()

    session.setActive(true)
    await session.idle()
    expect(repairs).toHaveLength(1)
    expect(repairs[0]?.token).toBe('repair-paused')
    expect(repairs[0]?.signal.aborted).toBe(false)
    expect(requests).toHaveLength(1)
    expect(session.getSnapshot()).toMatchObject({
      phase: 'complete',
      translated: 2,
      failedCount: 0,
      zh: { a: '缓存 a', b: '补译 b' },
    })
    expect(session.getSnapshot().error).toBeUndefined()
  })

  it('falls back to an ordinary request when a paused repair token is rejected', async () => {
    const session = new PageTranslationSession('paper', 1)
    const first = deferred<InlineTranslationAttemptResult>()
    const requests: string[][] = []
    let repairCalls = 0
    session.configure(
      async (batch) => {
        requests.push(batch.map((item) => item.id))
        if (requests.length === 1) {
          session.setActive(false)
          return first.promise
        }
        return resultFor(batch, '新译')
      },
      async () => {
        repairCalls += 1
        throw new Error('返修令牌已过期')
      },
    )
    session.setUnits([unit('a'), unit('b')])
    session.setActive(true)
    first.resolve({
      page: 1,
      units: [{ ...unit('a'), zh: '缓存 a' }],
      missingIds: ['b'],
      rejected: [{ id: 'b', issues: [{ code: 'missing_chinese', message: '缺少中文译文' }] }],
      repairToken: 'expired-token',
      cached: false,
    })
    await session.idle()
    expect(session.getSnapshot()).toMatchObject({
      phase: 'paused',
      translated: 1,
      pending: 1,
      failedCount: 0,
    })

    session.setActive(true)
    await session.idle()
    expect(repairCalls).toBe(1)
    expect(requests).toEqual([['a', 'b'], ['b']])
    expect(session.getSnapshot()).toMatchObject({
      phase: 'complete',
      translated: 2,
      failedCount: 0,
      zh: { a: '缓存 a', b: '新译 b' },
    })
  })

  it('does not mark remaining blocks failed when the page is left during a repair', async () => {
    const session = new PageTranslationSession('paper', 1)
    const repairGate = deferred<InlineTranslationRepairResult>()
    const batches: string[][] = []
    let requests = 0
    let repairs = 0
    session.configure(
      async (batch) => {
        requests += 1
        batches.push(batch.map((item) => item.id))
        if (requests === 1) {
          return {
            page: 1,
            units: [{ ...unit('a'), zh: '缓存 a' }],
            missingIds: ['b'],
            rejected: [{ id: 'b', issues: [{ code: 'missing_chinese', message: '缺少中文译文' }] }],
            repairToken: 'repair-live',
            cached: false,
          }
        }
        return resultFor(batch, '补译')
      },
      async () => {
        repairs += 1
        return await repairGate.promise
      },
    )
    session.setUnits([unit('a'), unit('b')])
    session.setActive(true)
    await turn()
    expect(session.getSnapshot()).toMatchObject({ phase: 'repairing', inFlight: 1, translated: 1 })
    session.setActive(false)
    repairGate.resolve({
      page: 1,
      units: [],
      missingIds: ['b'],
      rejected: [{ id: 'b', issues: [{ code: 'missing_chinese', message: '仍缺中文' }] }],
      cached: false,
    })
    await session.idle()
    expect(repairs).toBe(1)
    expect(requests).toBe(1)
    expect(session.getSnapshot()).toMatchObject({
      phase: 'paused',
      translated: 1,
      pending: 1,
      failedCount: 0,
      zh: { a: '缓存 a' },
    })
    expect(session.getSnapshot().failed.b).toBeUndefined()
    expect(session.getSnapshot().error).toBeUndefined()

    session.setActive(true)
    await session.idle()
    expect(repairs).toBe(1)
    expect(requests).toBe(2)
    expect(batches).toEqual([['a', 'b'], ['b']])
    expect(session.getSnapshot()).toMatchObject({
      phase: 'complete',
      translated: 2,
      failedCount: 0,
      zh: { a: '缓存 a', b: '补译 b' },
    })
  })

  it('keeps a thrown request error code and clears it on cancel and successful retry', async () => {
    const session = new PageTranslationSession('paper', 1)
    let fail = true
    session.configure(async (batch) => {
      if (fail) {
        throw Object.assign(new Error('模型鉴权失败'), { code: 'ERR_MODEL_AUTH' })
      }
      return resultFor(batch, '补译')
    })
    session.setUnits([unit('a')])
    session.setActive(true)
    await session.idle()
    let snapshot = session.getSnapshot()
    expect(snapshot).toMatchObject({
      phase: 'waitingRetry',
      error: '模型鉴权失败',
      errorCode: 'ERR_MODEL_AUTH',
      failed: { a: '模型鉴权失败' },
      failedCount: 1,
    })
    expect(snapshot.refreshErrorCode).toBeUndefined()

    session.cancel()
    snapshot = session.getSnapshot()
    expect(snapshot).toMatchObject({ phase: 'cancelled' })
    expect(snapshot.errorCode).toBeUndefined()
    expect(snapshot.refreshErrorCode).toBeUndefined()

    fail = false
    session.retry()
    await session.idle()
    snapshot = session.getSnapshot()
    expect(snapshot).toMatchObject({
      phase: 'complete',
      translated: 1,
      zh: { a: '补译 a' },
    })
    expect(snapshot.error).toBeUndefined()
    expect(snapshot.errorCode).toBeUndefined()
    expect(snapshot.refreshErrorCode).toBeUndefined()
  })

  it('tracks refresh error codes and clears both on the next successful refresh', async () => {
    const session = new PageTranslationSession('paper', 1)
    let mode: 'ok' | 'fail' = 'ok'
    session.configure(async (batch, options) => {
      if (!options.force) return resultFor(batch, '旧稿')
      if (mode === 'fail') {
        throw Object.assign(new Error('翻译返回格式不合法'), {
          code: 'ERR_MODEL_RESPONSE_INVALID',
        })
      }
      return resultFor(batch, '新稿')
    })
    session.setUnits([unit('a')])
    session.setActive(true)
    await session.idle()
    expect(session.getSnapshot()).toMatchObject({ phase: 'complete', zh: { a: '旧稿 a' } })

    mode = 'fail'
    session.refresh()
    await session.idle()
    let snapshot = session.getSnapshot()
    expect(snapshot).toMatchObject({
      phase: 'complete',
      translated: 1,
      refreshing: false,
      zh: { a: '旧稿 a' },
      error: '翻译返回格式不合法',
      errorCode: 'ERR_MODEL_RESPONSE_INVALID',
      refreshError: '翻译返回格式不合法',
      refreshErrorCode: 'ERR_MODEL_RESPONSE_INVALID',
    })

    mode = 'ok'
    session.refresh()
    await session.idle()
    snapshot = session.getSnapshot()
    expect(snapshot).toMatchObject({
      phase: 'complete',
      translated: 1,
      refreshing: false,
      zh: { a: '新稿 a' },
    })
    expect(snapshot.error).toBeUndefined()
    expect(snapshot.errorCode).toBeUndefined()
    expect(snapshot.refreshError).toBeUndefined()
    expect(snapshot.refreshErrorCode).toBeUndefined()
  })

  it('prefers the repair error code over an earlier attempt error when repair still leaves blocks missing', async () => {
    const session = new PageTranslationSession('paper', 1)
    session.configure(
      async () => ({
        page: 1,
        units: [{ ...unit('a'), zh: '保留 a' }],
        missingIds: ['b'],
        rejected: [{ id: 'b', issues: [{ code: 'missing_chinese', message: '首轮校验拒绝' }] }],
        repairToken: 'token-mixed',
        cached: false,
        error: { code: 'ERR_MODEL_TIMEOUT', message: '首轮后批超时' },
      }),
      async () => ({
        page: 1,
        units: [],
        missingIds: ['b'],
        rejected: [{ id: 'b', issues: [{ code: 'missing_chinese', message: '返修仍未通过' }] }],
        cached: false,
        error: { code: 'ERR_MODEL_UNAVAILABLE', message: '返修模型不可用' },
      }),
    )
    session.setUnits([unit('a'), unit('b')])
    session.setActive(true)
    await session.idle()
    expect(session.getSnapshot()).toMatchObject({
      phase: 'waitingRetry',
      translated: 1,
      failedCount: 1,
      error: '返修模型不可用',
      errorCode: 'ERR_MODEL_UNAVAILABLE',
      failed: { b: '返修模型不可用' },
    })
  })

  it('uses the thrown repair error code when the repair call itself fails', async () => {
    const session = new PageTranslationSession('paper', 1)
    session.configure(
      async () => ({
        page: 1,
        units: [{ ...unit('a'), zh: '保留 a' }],
        missingIds: ['b'],
        rejected: [{ id: 'b', issues: [{ code: 'missing_chinese', message: '首轮校验拒绝' }] }],
        repairToken: 'token-throw',
        cached: false,
        error: { code: 'ERR_MODEL_TIMEOUT', message: '首轮后批超时' },
      }),
      async () => {
        throw Object.assign(new Error('返修鉴权失败'), { code: 'ERR_MODEL_AUTH' })
      },
    )
    session.setUnits([unit('a'), unit('b')])
    session.setActive(true)
    await session.idle()
    expect(session.getSnapshot()).toMatchObject({
      phase: 'waitingRetry',
      translated: 1,
      failedCount: 1,
      error: '返修鉴权失败',
      errorCode: 'ERR_MODEL_AUTH',
      failed: { b: '返修鉴权失败' },
    })
  })

  it('acknowledges opt-in waiting phases and clears them when the real result arrives', async () => {
    const session = new PageTranslationSession('paper', 1)
    const final = deferred<InlineTranslationResult>()
    const acks: Array<InlineTranslationWaitingPhase | undefined> = []
    const batches: string[][] = []
    let calls = 0
    const waiting = (phase: InlineTranslationWaitingPhase): InlineTranslationResult => ({
      page: 1,
      units: [],
      missingIds: ['a'],
      cached: false,
      waitingPhase: phase,
    })
    session.configure(async (batch, options) => {
      calls += 1
      batches.push(batch.map((item) => item.id))
      acks.push(options.acknowledgedWaitingPhase)
      expect(options.acceptWaitingPhases).toBe(true)
      if (calls === 1) return waiting('cache')
      if (calls === 2) return waiting('brief')
      if (calls === 3) return waiting('first-batch')
      return final.promise
    })
    session.setUnits([unit('a')])
    session.setActive(true)
    for (let index = 0; index < 20 && calls < 4; index += 1) await turn()

    expect(acks).toEqual([undefined, 'cache', 'brief', 'first-batch'])
    expect(batches).toEqual([['a'], ['a'], ['a'], ['a']])
    expect(session.getSnapshot()).toMatchObject({
      phase: 'translating',
      inFlight: 1,
      translated: 0,
      pending: 1,
      waitingPhase: 'first-batch',
    })
    final.resolve(resultFor([unit('a')], '完成'))
    await session.idle()
    expect(session.getSnapshot()).toMatchObject({
      phase: 'complete',
      translated: 1,
      pending: 0,
      zh: { a: '完成 a' },
    })
    expect(session.getSnapshot().waitingPhase).toBeUndefined()
  })

  it('clears the waiting phase on cancel and does not send another handshake after stopping', async () => {
    const session = new PageTranslationSession('paper', 1)
    const calls: Array<InlineTranslationWaitingPhase | undefined> = []
    session.configure(async (_batch, options) => {
      calls.push(options.acknowledgedWaitingPhase)
      if (calls.length === 1) {
        return {
          page: 1,
          units: [],
          missingIds: ['a'],
          cached: false,
          waitingPhase: 'cache',
        }
      }
      return new Promise<InlineTranslationResult>((_resolve, reject) => {
        options.signal.addEventListener(
          'abort',
          () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
          { once: true },
        )
      })
    })
    session.setUnits([unit('a')])
    session.setActive(true)
    for (let index = 0; index < 10 && calls.length < 2; index += 1) await turn()
    expect(calls).toEqual([undefined, 'cache'])
    expect(session.getSnapshot().waitingPhase).toBe('cache')

    session.cancel()
    await session.idle()
    await turn()
    expect(calls).toEqual([undefined, 'cache'])
    expect(session.getSnapshot()).toMatchObject({ phase: 'cancelled', inFlight: 0 })
    expect(session.getSnapshot().waitingPhase).toBeUndefined()
  })

  it('stops with a retryable error instead of resending forever when a waiting phase repeats', async () => {
    const session = new PageTranslationSession('paper', 1)
    let calls = 0
    session.configure(async (batch) => {
      calls += 1
      return {
        page: 1,
        units: [],
        missingIds: batch.map((item) => item.id),
        cached: false,
        waitingPhase: 'cache',
      }
    })
    session.setUnits([unit('a')])
    session.setActive(true)
    await session.idle()
    expect(calls).toBe(2)
    expect(session.getSnapshot()).toMatchObject({
      phase: 'waitingRetry',
      inFlight: 0,
      translated: 0,
      failedCount: 1,
      failed: { a: WAITING_PROTOCOL_ERROR_MESSAGE },
      error: WAITING_PROTOCOL_ERROR_MESSAGE,
    })
    expect(session.getSnapshot().waitingPhase).toBeUndefined()
  })

  it('clears waiting on a handshake error and restarts a clean handshake on retry', async () => {
    const session = new PageTranslationSession('paper', 1)
    const acks: Array<InlineTranslationWaitingPhase | undefined> = []
    let failFirstRun = true
    session.configure(async (batch, options) => {
      acks.push(options.acknowledgedWaitingPhase)
      if (options.acknowledgedWaitingPhase === undefined) {
        return {
          page: 1,
          units: [],
          missingIds: batch.map((item) => item.id),
          cached: false,
          waitingPhase: 'cache',
        }
      }
      if (failFirstRun) {
        failFirstRun = false
        throw Object.assign(new Error('模型超时'), { code: 'ERR_MODEL_TIMEOUT' })
      }
      return resultFor(batch, '补译')
    })
    session.setUnits([unit('a')])
    session.setActive(true)
    await session.idle()
    expect(session.getSnapshot()).toMatchObject({
      phase: 'waitingRetry',
      error: '模型超时',
      errorCode: 'ERR_MODEL_TIMEOUT',
    })
    expect(session.getSnapshot().waitingPhase).toBeUndefined()
    expect(session.getSnapshot().retrying).toBe(false)
    expect(acks).toEqual([undefined, 'cache'])

    session.retry()
    expect(session.getSnapshot()).toMatchObject({ retrying: true })
    await session.idle()
    expect(acks).toEqual([undefined, 'cache', undefined, 'cache'])
    expect(session.getSnapshot()).toMatchObject({
      phase: 'complete',
      translated: 1,
      zh: { a: '补译 a' },
    })
    expect(session.getSnapshot().retrying).toBe(false)
    expect(session.getSnapshot().waitingPhase).toBeUndefined()
  })

  it('keeps accepted blocks on a failed refill and reports it separately from an initial failure', async () => {
    const session = new PageTranslationSession('paper', 1)
    let calls = 0
    session.configure(async (_batch) => {
      calls += 1
      if (calls === 1) {
        return {
          page: 1,
          units: [{ ...unit('a'), zh: '保留 a' }],
          missingIds: ['b'],
          rejected: [{ id: 'b', issues: [{ code: 'missing_output', message: '缺少 b' }] }],
          cached: false,
        }
      }
      throw Object.assign(new Error('限流'), { code: 'ERR_MODEL_RATE_LIMIT' })
    })
    session.setUnits([unit('a'), unit('b')])
    session.setActive(true)
    await session.idle()
    expect(session.getSnapshot()).toMatchObject({
      phase: 'waitingRetry',
      translated: 1,
      failedCount: 1,
      retrying: false,
      zh: { a: '保留 a' },
      error: '缺少 b',
    })
    const initialStatus = {
      page: 1,
      phase: 'error' as const,
      state: session.getSnapshot().phase,
      translated: 1,
      pending: 0,
      failed: 1,
      total: 2,
      hasReferences: false,
      refreshing: false,
      inFlight: 0,
      error: '缺少 b',
    }
    expect(inlineToolbarModel(initialStatus).label).toBe('已保留 1 段 · 还有 1 段')

    session.retry()
    await session.idle()
    expect(session.getSnapshot()).toMatchObject({
      phase: 'waitingRetry',
      translated: 1,
      failedCount: 1,
      retrying: true,
      zh: { a: '保留 a' },
      failed: { b: '限流' },
      error: '限流',
      errorCode: 'ERR_MODEL_RATE_LIMIT',
    })
    const failedStatus = {
      ...initialStatus,
      state: session.getSnapshot().phase,
      retrying: true,
      error: '限流',
      errorCode: 'ERR_MODEL_RATE_LIMIT',
    }
    expect(inlineToolbarModel(failedStatus)).toMatchObject({
      label: '补译失败 · 已保留 1 段 · 还有 1 段',
      tone: 'error',
      canRetry: true,
      retryLabel: '补译剩余 1 段',
      detail: '限流',
    })
    const runningStatus = { ...failedStatus, state: 'translating' as const, inFlight: 1 }
    expect(inlineToolbarModel(runningStatus).label).toBe('正在补译 1 段 · 已完成 1/2 段')
  })

  it.each(['ERR_MODEL_AUTH', 'ERR_MODEL_CONFIG'] as const)(
    'blocks blind page retry/refresh on non-retryable %s and keeps the fixed safe notice',
    async (code) => {
      const session = new PageTranslationSession('paper', 1)
      let calls = 0
      session.configure(async () => {
        calls += 1
        throw Object.assign(new Error('供应商原始鉴权细节：secret'), { code })
      })
      session.setUnits([unit('a')])
      session.setActive(true)
      await session.idle()
      expect(session.getSnapshot()).toMatchObject({
        phase: 'waitingRetry',
        errorCode: code,
      })
      expect(calls).toBe(1)

      session.retry()
      session.refresh()
      await session.idle()
      await turn()
      expect(calls).toBe(1)
      expect(session.getSnapshot()).toMatchObject({
        phase: 'waitingRetry',
        errorCode: code,
        inFlight: 0,
      })
      const toolbar = inlineToolbarModel({
        page: 1,
        phase: 'error',
        state: session.getSnapshot().phase,
        translated: 0,
        pending: 0,
        failed: 1,
        total: 1,
        hasReferences: false,
        refreshing: false,
        inFlight: 0,
        error: session.getSnapshot().error,
        errorCode: code,
      })
      expect(toolbar).toMatchObject({
        tone: 'error',
        busy: false,
        canStop: false,
        canRetry: false,
        canRedo: false,
      })
      expect(toolbar.label).toContain('鉴权或配置有误')
      expect(toolbar.detail).not.toContain('secret')
      expect(toolbar.detail).not.toContain('供应商原始')
    },
  )

  it('classifies a missing block without a repair token as missing output, never fabricating one', async () => {
    const session = new PageTranslationSession('paper', 1)
    let calls = 0
    let repairs = 0
    session.configure(
      async (batch) => {
        calls += 1
        const first = batch[0]
        return {
          page: 1,
          units: [{ ...(first ?? unit('a')), zh: '保留 a' }],
          missingIds: ['b'],
          rejected: [],
          cached: false,
        }
      },
      async () => {
        repairs += 1
        return { ...resultFor([unit('b')], '不应调用'), rejected: [] }
      },
    )
    session.setUnits([unit('a'), unit('b')])
    session.setActive(true)
    await session.idle()
    expect(session.getSnapshot()).toMatchObject({
      phase: 'waitingRetry',
      translated: 1,
      failedCount: 1,
      failed: { b: MISSING_TRANSLATION_MESSAGE },
      error: MISSING_TRANSLATION_MESSAGE,
      zh: { a: '保留 a' },
    })
    expect(session.getSnapshot().error).not.toBe('模型没有返回全部译文')
    expect(session.getSnapshot().error).not.toContain('全部')
    expect(calls).toBe(1)
    expect(repairs).toBe(0)
  })

  it('uses a repair-missing reason rather than the legacy generic when repair omits a block', async () => {
    const session = new PageTranslationSession('paper', 1)
    session.configure(
      async () => ({
        page: 1,
        units: [{ ...unit('a'), zh: '保留 a' }],
        missingIds: ['b'],
        rejected: [{ id: 'b', issues: [{ code: 'missing_output', message: '首轮缺少 b' }] }],
        repairToken: 'only-original-token',
        cached: false,
      }),
      async () => ({
        page: 1,
        units: [],
        missingIds: ['b'],
        rejected: [],
        cached: false,
      }),
    )
    session.setUnits([unit('a'), unit('b')])
    session.setActive(true)
    await session.idle()
    expect(session.getSnapshot()).toMatchObject({
      phase: 'waitingRetry',
      translated: 1,
      failedCount: 1,
      failed: { b: REPAIR_MISSING_TRANSLATION_MESSAGE },
      error: REPAIR_MISSING_TRANSLATION_MESSAGE,
      zh: { a: '保留 a' },
    })
    expect(session.getSnapshot().error).not.toContain('全部')
  })

  it('keeps T07 deferred partial follow-up working across the opt-in waiting handshake', async () => {
    const session = new PageTranslationSession('paper', 1)
    const acks: Array<InlineTranslationWaitingPhase | undefined> = []
    const batches: string[][] = []
    session.configure(async (batch, options) => {
      acks.push(options.acknowledgedWaitingPhase)
      batches.push(batch.map((item) => item.id))
      const waitingResult: InlineTranslationResult = {
        page: 1,
        units: [],
        missingIds: batch.map((item) => item.id),
        cached: false,
        waitingPhase: 'cache',
      }
      if (options.acknowledgedWaitingPhase === undefined) return waitingResult
      if (batch.some((item) => item.id === 'a')) {
        return {
          page: 1,
          units: [{ ...unit('a'), zh: '缓存 a' }],
          missingIds: ['b'],
          pendingIds: ['b'],
          rejected: [],
          cached: true,
        }
      }
      return resultFor([unit('b')], '补译')
    })
    session.setUnits([unit('a'), unit('b')])
    session.setActive(true)
    await session.idle()
    expect(batches).toEqual([['a', 'b'], ['a', 'b'], ['b'], ['b']])
    expect(acks).toEqual([undefined, 'cache', undefined, 'cache'])
    expect(session.getSnapshot()).toMatchObject({
      phase: 'complete',
      translated: 2,
      pending: 0,
      failedCount: 0,
      zh: { a: '缓存 a', b: '补译 b' },
    })
    expect(session.getSnapshot().waitingPhase).toBeUndefined()
  })

  it('blocks retry and refresh for ERR_MODEL_UNAVAILABLE with zero new RPCs', async () => {
    const session = new PageTranslationSession('paper', 1)
    let calls = 0
    session.configure(async (_batch) => {
      calls += 1
      throw Object.assign(new Error('翻译模型已下线'), { code: 'ERR_MODEL_UNAVAILABLE' })
    })
    session.setUnits([unit('a')])
    session.setActive(true)
    await session.idle()
    expect(calls).toBe(1)
    expect(session.getSnapshot()).toMatchObject({
      phase: 'waitingRetry',
      errorCode: 'ERR_MODEL_UNAVAILABLE',
      error: '翻译模型已下线',
    })
    session.retry()
    session.refresh()
    await session.idle()
    await turn()
    expect(calls).toBe(1)
    expect(session.getSnapshot()).toMatchObject({
      phase: 'waitingRetry',
      errorCode: 'ERR_MODEL_UNAVAILABLE',
      error: '翻译模型已下线',
      refreshing: false,
    })
  })

  it('consumes cache → brief → first-batch waiting phases on a forced refresh of accepted units', async () => {
    const session = new PageTranslationSession('paper', 1)
    const waiting = (phase: InlineTranslationWaitingPhase): InlineTranslationResult => ({
      page: 1,
      units: [],
      missingIds: ['a'],
      cached: false,
      waitingPhase: phase,
    })
    const acks: Array<InlineTranslationWaitingPhase | undefined> = []
    const forces: boolean[] = []
    const batches: string[][] = []
    let initial = true
    session.configure(async (batch, options) => {
      forces.push(options.force)
      if (initial) {
        initial = false
        return resultFor(batch, '旧稿')
      }
      acks.push(options.acknowledgedWaitingPhase)
      batches.push(batch.map((item) => item.id))
      if (options.acknowledgedWaitingPhase === undefined) return waiting('cache')
      if (options.acknowledgedWaitingPhase === 'cache') return waiting('brief')
      if (options.acknowledgedWaitingPhase === 'brief') return waiting('first-batch')
      expect(options.force).toBe(true)
      return resultFor(batch, '新稿')
    })
    session.setUnits([unit('a')])
    session.setActive(true)
    await session.idle()
    expect(session.getSnapshot()).toMatchObject({
      phase: 'complete',
      translated: 1,
      zh: { a: '旧稿 a' },
    })

    session.refresh()
    expect(session.getSnapshot().refreshing).toBe(true)
    await session.idle()
    expect(acks).toEqual([undefined, 'cache', 'brief', 'first-batch'])
    expect(batches).toEqual([['a'], ['a'], ['a'], ['a']])
    expect(forces).toEqual([false, true, true, true, true])
    expect(session.getSnapshot()).toMatchObject({
      phase: 'complete',
      translated: 1,
      zh: { a: '新稿 a' },
      refreshing: false,
    })
    expect(session.getSnapshot().waitingPhase).toBeUndefined()
    expect(session.getSnapshot().error).toBeUndefined()
    expect(session.getSnapshot().refreshError).toBeUndefined()
  })

  it('clears refresh state and recovers when forced-refresh waiting phases repeat', async () => {
    const session = new PageTranslationSession('paper', 1)
    const waiting = (phase: InlineTranslationWaitingPhase): InlineTranslationResult => ({
      page: 1,
      units: [],
      missingIds: ['a'],
      cached: false,
      waitingPhase: phase,
    })
    const acks: Array<InlineTranslationWaitingPhase | undefined> = []
    let initial = true
    let repeat = true
    session.configure(async (batch, options) => {
      if (initial) {
        initial = false
        return resultFor(batch, '旧稿')
      }
      acks.push(options.acknowledgedWaitingPhase)
      if (options.acknowledgedWaitingPhase === undefined) return waiting('cache')
      if (repeat) return waiting('cache')
      if (options.acknowledgedWaitingPhase === 'cache') return waiting('brief')
      if (options.acknowledgedWaitingPhase === 'brief') return waiting('first-batch')
      return resultFor(batch, '新稿')
    })
    session.setUnits([unit('a')])
    session.setActive(true)
    await session.idle()
    session.refresh()
    await session.idle()
    expect(acks).toEqual([undefined, 'cache'])
    let snapshot = session.getSnapshot()
    expect(snapshot).toMatchObject({
      phase: 'complete',
      translated: 1,
      zh: { a: '旧稿 a' },
      refreshing: false,
      retrying: false,
      error: WAITING_PROTOCOL_ERROR_MESSAGE,
      refreshError: WAITING_PROTOCOL_ERROR_MESSAGE,
    })
    expect(snapshot.errorCode).toBeUndefined()
    expect(snapshot.refreshErrorCode).toBeUndefined()
    expect(snapshot.waitingPhase).toBeUndefined()

    repeat = false
    session.retry()
    expect(session.getSnapshot().refreshing).toBe(true)
    await session.idle()
    expect(acks).toEqual([undefined, 'cache', undefined, 'cache', 'brief', 'first-batch'])
    snapshot = session.getSnapshot()
    expect(snapshot).toMatchObject({
      phase: 'complete',
      translated: 1,
      zh: { a: '新稿 a' },
      refreshing: false,
      retrying: false,
    })
    expect(snapshot.error).toBeUndefined()
    expect(snapshot.errorCode).toBeUndefined()
    expect(snapshot.refreshError).toBeUndefined()
    expect(snapshot.refreshErrorCode).toBeUndefined()
    expect(snapshot.waitingPhase).toBeUndefined()
  })

  it('clears waiting, refreshing and retrying when a refresh handshake is left passively', async () => {
    const session = new PageTranslationSession('paper', 1)
    const firstRefreshRequest = deferred<InlineTranslationResult>()
    let calls = 0
    let initial = true
    session.configure(async (batch, options) => {
      calls += 1
      if (initial) {
        initial = false
        return resultFor(batch, '旧稿')
      }
      expect(options.force).toBe(true)
      if (calls === 2) return firstRefreshRequest.promise
      return resultFor(batch, '不应继续')
    })
    session.setUnits([unit('a')])
    session.setActive(true)
    await session.idle()
    session.refresh()
    expect(calls).toBe(2)
    session.setActive(false)
    firstRefreshRequest.resolve({
      page: 1,
      units: [],
      missingIds: ['a'],
      cached: false,
      waitingPhase: 'cache',
    })
    await turn()
    await session.idle()
    expect(calls).toBe(2)
    expect(session.getSnapshot()).toMatchObject({
      phase: 'complete',
      translated: 1,
      zh: { a: '旧稿 a' },
      refreshing: false,
      retrying: false,
    })
    expect(session.getSnapshot().waitingPhase).toBeUndefined()
    expect(session.getSnapshot().error).toBeUndefined()

    session.setActive(true)
    await turn()
    await session.idle()
    expect(calls).toBe(2)
  })
})
