import { describe, expect, it } from 'vitest'
import type { BilingualPageStatus } from '../../src/client/bilingual/mirror-page'
import {
  classifyInlineTranslationError,
  fixedTranslationErrorNotice,
  inlineToolbarModel,
} from '../../src/client/bilingual/toolbar-status'

function status(overrides: Partial<BilingualPageStatus> = {}): BilingualPageStatus {
  return {
    page: 8,
    phase: 'ready',
    state: 'complete',
    translated: 10,
    pending: 0,
    failed: 0,
    total: 10,
    hasReferences: false,
    refreshing: false,
    inFlight: 0,
    ...overrides,
  }
}

describe('T03 inline toolbar model', () => {
  it('describes layout preparation without claiming translation work is in flight', () => {
    const preparing = inlineToolbarModel(undefined)
    expect(preparing).toMatchObject({
      label: '正在准备右页…',
      busy: false,
      canStop: false,
      canRetry: false,
      canRedo: false,
    })
    const extracting = inlineToolbarModel(status({ phase: 'extracting', state: 'idle' }))
    expect(extracting).toMatchObject({
      label: '正在整理右页版式…',
      tone: 'busy',
      busy: true,
      canStop: false,
    })
  })

  it('reports a page with no translatable text instead of a stuck progress state', () => {
    const empty = inlineToolbarModel(
      status({ total: 0, translated: 0, pending: 0, failed: 0, state: 'empty' }),
    )
    expect(empty).toMatchObject({
      label: '本页没有可译正文（可能是扫描图片）',
      tone: 'muted',
      busy: false,
    })
    expect(empty.canRetry).toBe(false)
    expect(empty.canRedo).toBe(false)
  })

  it('shows actual in-flight counts while translating and during checks/repairs', () => {
    const translating = inlineToolbarModel(
      status({ state: 'translating', inFlight: 2, translated: 6, pending: 4, total: 10 }),
    )
    expect(translating).toMatchObject({
      label: '正在翻译 2 段 · 已完成 6/10 段',
      tone: 'busy',
      busy: true,
      canStop: true,
    })
    expect(translating.canRetry).toBe(false)
    expect(translating.canRedo).toBe(false)

    const repairing = inlineToolbarModel(
      status({ state: 'repairing', inFlight: 1, translated: 7, pending: 3, total: 10 }),
    )
    expect(repairing).toMatchObject({
      label: '正在核对 1 段 · 已通过 7/10 段',
      tone: 'busy',
      busy: true,
      canStop: true,
    })
  })

  it('queued work is preparing, not animated as if a request were in flight', () => {
    const queued = inlineToolbarModel(
      status({ state: 'queued', translated: 0, pending: 6, failed: 0, total: 6 }),
    )
    expect(queued).toMatchObject({
      label: '正在准备翻译 · 共 6 段',
      tone: 'busy',
      busy: false,
      canStop: false,
      canRetry: false,
    })
  })

  it.each(['idle', 'empty'] as const)(
    '%s state with a local non-zero total is preparing, never a completed 0/N page',
    (state) => {
      const model = inlineToolbarModel(
        status({
          state,
          phase: 'ready',
          translated: 0,
          pending: 0,
          failed: 0,
          total: 6,
          inFlight: 0,
        }),
      )
      expect(model).toMatchObject({
        label: '正在准备翻译 · 共 6 段',
        tone: 'busy',
        busy: false,
        canStop: false,
        canRetry: false,
        canRedo: false,
      })
      expect(model.label).not.toContain('已译')
      expect(model.label).not.toContain('可读中文版式')
    },
  )

  it('keeps extraction animation and real in-flight animation for idle/empty states', () => {
    const extracting = inlineToolbarModel(
      status({ phase: 'extracting', state: 'empty', translated: 0, pending: 0, failed: 0 }),
    )
    expect(extracting).toMatchObject({
      label: '正在整理右页版式…',
      tone: 'busy',
      busy: true,
      canStop: false,
      canRedo: false,
    })

    const inFlight = inlineToolbarModel(
      status({
        phase: 'ready',
        state: 'empty',
        translated: 1,
        pending: 1,
        failed: 0,
        total: 6,
        inFlight: 1,
      }),
    )
    expect(inFlight).toMatchObject({
      label: '正在翻译 1 段 · 已完成 1/6 段',
      tone: 'busy',
      busy: true,
      canStop: true,
      canRetry: false,
      canRedo: false,
    })
  })

  it('keeps accepted blocks visible and offers refill after a partial failure', () => {
    const model = inlineToolbarModel(
      status({
        state: 'waitingRetry',
        phase: 'error',
        translated: 7,
        pending: 3,
        failed: 1,
        total: 11,
        error: '模拟翻译服务暂不可用',
      }),
    )
    expect(model).toMatchObject({
      label: '已保留 7 段 · 还有 4 段',
      tone: 'error',
      busy: false,
      canStop: false,
      canRetry: true,
      retryLabel: '补译剩余 4 段',
      canRedo: false,
      detail: '模拟翻译服务暂不可用',
    })
  })

  it('classifies unavailable/auth/config codes as non-retryable and transient/unknown codes as retryable', () => {
    expect(classifyInlineTranslationError('ERR_MODEL_UNAVAILABLE')).toBe('unavailable')
    for (const code of [
      'ERR_MODEL_AUTH',
      'ERR_AUTH_REQUIRED',
      'ERR_UNAUTHORIZED',
      'ERR_FORBIDDEN',
      'ERR_MODEL_CONFIG',
      'ERR_INVALID_API_KEY',
      'ERR_MODEL_KEY_MISSING',
      'ERR_MODEL_NOT_CONFIGURED',
    ]) {
      expect(classifyInlineTranslationError(code), code).toBe('configuration')
    }
    for (const code of [
      'ERR_MODEL_TIMEOUT',
      'ERR_MODEL_RESPONSE_INVALID',
      'ERR_INTERNAL',
      'ERR_VALIDATION',
      'ERR_NOT_FOUND',
      'ERR_UNKNOWN_FUTURE_CODE',
      '',
      undefined,
    ]) {
      expect(classifyInlineTranslationError(code), String(code)).toBe('retryable')
    }
  })

  it('does not offer retry, refill or redo for ERR_MODEL_UNAVAILABLE and hides the raw error detail', () => {
    const secret = 'provider said: invalid key sk-live-secret-123'
    const model = inlineToolbarModel(
      status({
        state: 'waitingRetry',
        phase: 'error',
        translated: 7,
        pending: 3,
        failed: 1,
        total: 11,
        error: secret,
        errorCode: 'ERR_MODEL_UNAVAILABLE',
      }),
    )
    expect(model).toMatchObject({
      label: '翻译模型不可用 · 请检查账号或模型配置后重开',
      tone: 'error',
      busy: false,
      canStop: false,
      canRetry: false,
      canRedo: false,
      detail: '翻译模型暂不可用，请检查账号登录、模型与接口配置后重开本页；也可稍后重试。',
    })
    expect(model.retryLabel).toBeUndefined()
    expect(JSON.stringify(model)).not.toContain(secret)
    expect(JSON.stringify(model)).not.toContain('sk-live')
  })

  it.each(['ERR_MODEL_AUTH', 'ERR_MODEL_CONFIG', 'ERR_INVALID_API_KEY', 'ERR_UNAUTHORIZED'])(
    'hides retry/refill and redo actions for auth/config code %s, including failed redo drafts',
    (code) => {
      const partial = inlineToolbarModel(
        status({
          state: 'waitingRetry',
          phase: 'error',
          translated: 7,
          pending: 3,
          failed: 1,
          total: 11,
          error: 'provider raw detail: key=secret',
          errorCode: code,
        }),
      )
      expect(partial).toMatchObject({
        label: '翻译模型鉴权或配置有误 · 请检查账号与模型后重开',
        tone: 'error',
        busy: false,
        canStop: false,
        canRetry: false,
        canRedo: false,
        detail: '模型鉴权或配置有误，请检查账号权限、模型与接口配置后重开本页；也可稍后重试。',
      })
      expect(partial.retryLabel).toBeUndefined()
      expect(JSON.stringify(partial)).not.toContain('provider raw detail')

      const failedRedo = inlineToolbarModel(
        status({
          state: 'complete',
          phase: 'ready',
          translated: 10,
          pending: 0,
          failed: 0,
          total: 10,
          refreshing: false,
          error: 'provider raw detail: key=secret',
          errorCode: code,
        }),
      )
      expect(failedRedo).toMatchObject({
        label: '翻译模型鉴权或配置有误 · 请检查账号与模型后重开',
        tone: 'error',
        busy: false,
        canStop: false,
        canRetry: false,
        canRedo: false,
        detail: '模型鉴权或配置有误，请检查账号权限、模型与接口配置后重开本页；也可稍后重试。',
      })
      expect(failedRedo.retryLabel).toBeUndefined()
      expect(failedRedo.label).not.toContain('重译失败')
    },
  )

  it.each(['ERR_MODEL_TIMEOUT', 'ERR_MODEL_RESPONSE_INVALID', 'ERR_INTERNAL'])(
    'keeps retry/refill/redo actions for recoverable code %s',
    (code) => {
      const partial = inlineToolbarModel(
        status({
          state: 'waitingRetry',
          phase: 'error',
          translated: 7,
          pending: 3,
          failed: 1,
          total: 11,
          error: '模型超时摘要',
          errorCode: code,
        }),
      )
      expect(partial).toMatchObject({
        label: '已保留 7 段 · 还有 4 段',
        tone: 'error',
        busy: false,
        canRetry: true,
        retryLabel: '补译剩余 4 段',
        detail: '模型超时摘要',
      })

      const noneAccepted = inlineToolbarModel(
        status({
          state: 'waitingRetry',
          phase: 'error',
          translated: 0,
          pending: 0,
          failed: 4,
          total: 4,
          error: '模型超时摘要',
          errorCode: code,
        }),
      )
      expect(noneAccepted).toMatchObject({
        label: '翻译未完成 · 还有 4 段',
        tone: 'error',
        busy: false,
        canRetry: true,
        retryLabel: '补译剩余 4 段',
        detail: '模型超时摘要',
      })

      const failedRedo = inlineToolbarModel(
        status({
          state: 'complete',
          phase: 'ready',
          translated: 10,
          pending: 0,
          failed: 0,
          total: 10,
          refreshing: false,
          error: '模型超时摘要',
          errorCode: code,
        }),
      )
      expect(failedRedo).toMatchObject({
        label: '重译失败 · 已保留旧稿 10/10 段',
        tone: 'error',
        busy: false,
        canRetry: true,
        retryLabel: '重试重译',
        canRedo: false,
        detail: '模型超时摘要',
      })
    },
  )

  it('keeps the old retryable behavior when waitingRetry has no error code (legacy snapshots)', () => {
    const legacy = inlineToolbarModel(
      status({
        state: 'waitingRetry',
        phase: 'error',
        translated: 7,
        pending: 3,
        failed: 1,
        total: 11,
        error: '翻译模型尚不可用',
      }),
    )
    expect(legacy).toMatchObject({
      label: '已保留 7 段 · 还有 4 段',
      tone: 'error',
      busy: false,
      canRetry: true,
      retryLabel: '补译剩余 4 段',
      detail: '翻译模型尚不可用',
    })
  })

  it('keeps cancelled semantics even if a stale structured code is present', () => {
    const cancelled = inlineToolbarModel(
      status({
        state: 'cancelled',
        phase: 'ready',
        translated: 0,
        pending: 4,
        failed: 0,
        total: 4,
        error: '旧错误',
        errorCode: 'ERR_MODEL_UNAVAILABLE',
      }),
    )
    expect(cancelled).toMatchObject({
      label: '已停止 · 还有 4 段',
      tone: 'muted',
      busy: false,
      canRetry: true,
      retryLabel: '补译剩余 4 段',
    })
  })

  it('does not claim an old draft exists when the first translation failed outright', () => {
    const model = inlineToolbarModel(
      status({
        state: 'waitingRetry',
        phase: 'error',
        translated: 0,
        pending: 0,
        failed: 4,
        total: 4,
        error: '模拟断网',
      }),
    )
    expect(model).toMatchObject({
      label: '翻译未完成 · 还有 4 段',
      tone: 'error',
      busy: false,
      canRetry: true,
      retryLabel: '补译剩余 4 段',
    })
    expect(model.label).not.toContain('旧稿')
  })

  it('shows a stopped state after the user stops an in-flight run', () => {
    const model = inlineToolbarModel(
      status({
        state: 'cancelled',
        phase: 'ready',
        translated: 5,
        pending: 3,
        failed: 0,
        total: 8,
        error: undefined,
      }),
    )
    expect(model).toMatchObject({
      label: '已停止 · 已保留 5 段 · 还有 3 段',
      tone: 'muted',
      busy: false,
      canStop: false,
      canRetry: true,
      retryLabel: '补译剩余 3 段',
    })
  })

  it('explains a stopped run with no accepted blocks', () => {
    const model = inlineToolbarModel(
      status({ state: 'cancelled', translated: 0, pending: 4, total: 4 }),
    )
    expect(model.label).toBe('已停止 · 还有 4 段')
    expect(model.canRetry).toBe(true)
  })

  it('describes a paused inactive page without a busy spinner', () => {
    const paused = inlineToolbarModel(
      status({ state: 'paused', translated: 5, pending: 3, failed: 0, total: 8 }),
    )
    expect(paused).toMatchObject({
      label: '已暂停 · 已保留 5 段 · 还有 3 段',
      tone: 'muted',
      busy: false,
      canStop: false,
      canRetry: true,
    })
  })

  it('marks a complete page plainly with one redo action', () => {
    const complete = inlineToolbarModel(status())
    expect(complete).toMatchObject({
      label: '右页已译 10/10 段 · 可读中文版式',
      tone: 'normal',
      busy: false,
      canRetry: false,
      canRedo: true,
    })
    expect(complete.canStop).toBe(false)
  })

  it('keeps the old draft count and exposes retry when a forced refresh fails completely', () => {
    const model = inlineToolbarModel(
      status({
        state: 'complete',
        phase: 'ready',
        translated: 10,
        pending: 0,
        failed: 0,
        total: 10,
        refreshing: false,
        error: '模拟限流',
      }),
    )
    expect(model).toMatchObject({
      label: '重译失败 · 已保留旧稿 10/10 段',
      tone: 'error',
      busy: false,
      canStop: false,
      canRetry: true,
      retryLabel: '重试重译',
      canRedo: false,
      detail: '模拟限流',
    })
  })

  it('shows the redo progress and stop affordance only while a request is actually in flight', () => {
    const running = inlineToolbarModel(
      status({
        state: 'translating',
        translated: 10,
        pending: 0,
        failed: 0,
        total: 10,
        refreshing: true,
        inFlight: 1,
      }),
    )
    expect(running).toMatchObject({
      label: '正在重译本页 · 旧稿仍保留 10/10 段',
      tone: 'busy',
      busy: true,
      canStop: true,
      canRetry: false,
      canRedo: false,
    })

    const between = inlineToolbarModel(
      status({
        state: 'queued',
        translated: 10,
        pending: 0,
        failed: 0,
        total: 10,
        refreshing: true,
        inFlight: 0,
      }),
    )
    expect(between).toMatchObject({
      label: '正在重译本页 · 旧稿仍保留 10/10 段',
      busy: false,
      canStop: false,
    })
  })

  it('does not offer retry or redo while a second pass is still checking blocks', () => {
    const repairing = inlineToolbarModel(
      status({
        state: 'repairing',
        translated: 6,
        pending: 1,
        failed: 0,
        total: 10,
        refreshing: true,
        inFlight: 1,
      }),
    )
    expect(repairing.canRetry).toBe(false)
    expect(repairing.canRedo).toBe(false)
    expect(repairing.canStop).toBe(true)
  })

  it.each([
    ['cache', '正在读取缓存…'],
    ['brief', '正在准备简报…'],
    ['first-batch', '正在生成首批译文…'],
  ] as const)(
    'shows the fixed waiting label for %s while work is in flight',
    (waitingPhase, label) => {
      const waiting = inlineToolbarModel(
        status({
          state: 'translating',
          translated: 0,
          pending: 6,
          failed: 0,
          total: 6,
          inFlight: 1,
          waitingPhase,
        }),
      )
      expect(waiting).toMatchObject({
        label,
        tone: 'busy',
        busy: true,
        canStop: true,
        canRetry: false,
        canRedo: false,
      })
      const stale = inlineToolbarModel(
        status({
          state: 'queued',
          translated: 0,
          pending: 6,
          failed: 0,
          total: 6,
          inFlight: 0,
          waitingPhase,
        }),
      )
      expect(stale).toMatchObject({ label, busy: false, canStop: false })
    },
  )

  it('gives stop/cancel and non-retryable errors priority over a stale waiting phase', () => {
    const cancelled = inlineToolbarModel(
      status({
        state: 'cancelled',
        translated: 0,
        pending: 3,
        total: 3,
        waitingPhase: 'cache',
      }),
    )
    expect(cancelled).toMatchObject({
      label: '已停止 · 还有 3 段',
      tone: 'muted',
      busy: false,
      canRetry: true,
    })
    for (const code of ['ERR_MODEL_AUTH', 'ERR_MODEL_CONFIG'] as const) {
      const failed = inlineToolbarModel(
        status({
          state: 'waitingRetry',
          phase: 'error',
          translated: 0,
          pending: 0,
          failed: 3,
          total: 3,
          error: 'provider detail should not surface',
          errorCode: code,
          waitingPhase: 'brief',
        }),
      )
      expect(failed).toMatchObject({
        tone: 'error',
        busy: false,
        canStop: false,
        canRetry: false,
        canRedo: false,
      })
      expect(failed.label).not.toContain('正在准备简报')
      expect(failed.detail).toBe(
        '模型鉴权或配置有误，请检查账号权限、模型与接口配置后重开本页；也可稍后重试。',
      )
      expect(failed.detail).not.toContain('provider')
    }
  })

  it('distinguishes refill progress and refill failure while retaining accepted blocks', () => {
    const running = inlineToolbarModel(
      status({
        state: 'translating',
        translated: 1,
        pending: 1,
        failed: 0,
        total: 2,
        inFlight: 1,
        retrying: true,
      }),
    )
    expect(running).toMatchObject({
      label: '正在补译 1 段 · 已完成 1/2 段',
      tone: 'busy',
      busy: true,
      canStop: true,
    })
    const partial = inlineToolbarModel(
      status({
        state: 'waitingRetry',
        phase: 'error',
        translated: 1,
        pending: 0,
        failed: 1,
        total: 2,
        error: '限流',
        errorCode: 'ERR_MODEL_RATE_LIMIT',
        retrying: true,
      }),
    )
    expect(partial).toMatchObject({
      label: '补译失败 · 已保留 1 段 · 还有 1 段',
      tone: 'error',
      busy: false,
      canRetry: true,
      retryLabel: '补译剩余 1 段',
      canRedo: false,
      detail: '限流',
    })
    const whole = inlineToolbarModel(
      status({
        state: 'waitingRetry',
        phase: 'error',
        translated: 0,
        pending: 0,
        failed: 2,
        total: 2,
        error: '限流',
        retrying: true,
      }),
    )
    expect(whole).toMatchObject({
      label: '补译失败 · 还有 2 段',
      tone: 'error',
      canRetry: true,
      canRedo: false,
    })
  })

  it('exposes the same fixed safe notices for selection-level non-retryable failures', () => {
    expect(fixedTranslationErrorNotice('ERR_MODEL_AUTH')).toEqual({
      label: '翻译模型鉴权或配置有误 · 请检查账号与模型后重开',
      detail: '模型鉴权或配置有误，请检查账号权限、模型与接口配置后重开本页；也可稍后重试。',
    })
    expect(fixedTranslationErrorNotice('ERR_MODEL_CONFIG')).toEqual(
      fixedTranslationErrorNotice('ERR_MODEL_AUTH'),
    )
    expect(fixedTranslationErrorNotice('ERR_MODEL_UNAVAILABLE')).toMatchObject({
      label: '翻译模型不可用 · 请检查账号或模型配置后重开',
    })
    expect(fixedTranslationErrorNotice('ERR_MODEL_TIMEOUT')).toBeUndefined()
  })
})
