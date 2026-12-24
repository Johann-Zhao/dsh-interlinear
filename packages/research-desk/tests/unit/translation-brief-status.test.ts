import { describe, expect, it } from 'vitest'
import { PageTranslationSession } from '../../src/client/bilingual/page-session'
import type {
  InlineSourceUnit,
  InlineTranslationAttemptResult,
  InlineTranslationRepairResult,
} from '../../src/shared/translate'

function unit(id: string, text = `source ${id}`): InlineSourceUnit {
  return { id, text, kind: 'body' }
}

describe('optional briefStatus on page translation responses', () => {
  it('surfaces the brief status from a hot cached attempt and keeps the page complete', async () => {
    const session = new PageTranslationSession('paper', 1)
    const a = unit('a')
    session.configure(async () => ({
      page: 1,
      units: [{ ...a, zh: '译文 a' }],
      missingIds: [],
      rejected: [],
      cached: true,
      briefStatus: 'missing',
    }))
    session.setUnits([a])
    session.setActive(true)
    await session.idle()
    expect(session.getSnapshot()).toMatchObject({
      phase: 'complete',
      translated: 1,
      failedCount: 0,
      zh: { a: '译文 a' },
      briefStatus: 'missing',
    })
  })

  it('updates briefStatus to ready from a repair response without dropping accepted text', async () => {
    const session = new PageTranslationSession('paper', 4)
    const a = unit('a')
    const b = unit('b')
    session.configure(
      async (): Promise<InlineTranslationAttemptResult> => ({
        page: 4,
        units: [{ ...a, zh: '译文 a' }],
        missingIds: ['b'],
        rejected: [{ id: 'b', issues: [{ code: 'missing_number', message: '缺少数值' }] }],
        repairToken: 'repair-1',
        cached: false,
        briefStatus: 'failed',
      }),
      async (): Promise<InlineTranslationRepairResult> => ({
        page: 4,
        units: [{ ...b, zh: '返修 b' }],
        missingIds: [],
        rejected: [],
        cached: false,
        briefStatus: 'ready',
      }),
    )
    session.setUnits([a, b])
    session.setActive(true)
    await session.idle()
    expect(session.getSnapshot()).toMatchObject({
      phase: 'complete',
      translated: 2,
      zh: { a: '译文 a', b: '返修 b' },
      briefStatus: 'ready',
    })
  })

  it('keeps a failed brief status while translation text is still accepted', async () => {
    const session = new PageTranslationSession('paper', 2)
    const a = unit('a')
    session.configure(async () => ({
      page: 2,
      units: [{ ...a, zh: '通用译文' }],
      missingIds: [],
      rejected: [],
      cached: false,
      briefStatus: 'failed',
    }))
    session.setUnits([a])
    session.setActive(true)
    await session.idle()
    expect(session.getSnapshot()).toMatchObject({
      phase: 'complete',
      translated: 1,
      failedCount: 0,
      briefStatus: 'failed',
      zh: { a: '通用译文' },
    })
    expect(session.getSnapshot().error).toBeUndefined()
  })

  it('keeps old responses without briefStatus compatible and ignores malformed values', async () => {
    const legacy = new PageTranslationSession('paper', 1)
    const a = unit('a')
    legacy.configure(async () => ({
      page: 1,
      units: [{ ...a, zh: '旧响应译文' }],
      missingIds: [],
      rejected: [],
      cached: false,
    }))
    legacy.setUnits([a])
    legacy.setActive(true)
    await legacy.idle()
    expect(legacy.getSnapshot()).toMatchObject({
      phase: 'complete',
      translated: 1,
      zh: { a: '旧响应译文' },
    })
    expect('briefStatus' in legacy.getSnapshot()).toBe(false)

    const malformed = new PageTranslationSession('paper', 1)
    malformed.configure(
      async () =>
        ({
          page: 1,
          units: [{ ...a, zh: '异常字段译文' }],
          missingIds: [],
          rejected: [],
          cached: false,
          briefStatus: 'bogus',
        }) as unknown as InlineTranslationAttemptResult,
    )
    malformed.setUnits([a])
    malformed.setActive(true)
    await malformed.idle()
    expect('briefStatus' in malformed.getSnapshot()).toBe(false)
  })
})
