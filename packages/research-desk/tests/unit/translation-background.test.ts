import { describe, expect, it } from 'vitest'
import {
  type BackgroundTranslationRpc,
  type BackgroundTranslationStatus,
  backgroundPageOrder,
  formatBackgroundTranslationStatus,
  warmPaperTranslations,
} from '../../src/client/translation-background'
import type { PaperTranslationSummary, TranslatedPage } from '../../src/shared/translate'

describe('background translation ordering and status', () => {
  it('starts at the page being read, skips cached pages, then wraps to earlier pages', () => {
    expect(backgroundPageOrder(13, 9, [1, 2])).toEqual([9, 10, 11, 12, 13, 3, 4, 5, 6, 7, 8])
    expect(backgroundPageOrder(5, 99)).toEqual([5, 1, 2, 3, 4])
    expect(backgroundPageOrder(3, 2, [1, 2, 3])).toEqual([])
    expect(backgroundPageOrder(0, 1)).toEqual([])
  })

  it('formats progress without pretending model calls are needed for cached pages', () => {
    expect(
      formatBackgroundTranslationStatus({
        paperId: 'p',
        phase: 'translating',
        totalPages: 13,
        completedPages: 4,
        currentPage: 9,
      }),
    ).toBe('译文缓存 4/13 · 后台翻译第 9 页')
    expect(
      formatBackgroundTranslationStatus({
        paperId: 'p',
        phase: 'done',
        totalPages: 13,
        completedPages: 13,
      }),
    ).toBe('译文缓存 13/13 · 已完成')
    expect(
      formatBackgroundTranslationStatus({
        paperId: 'p',
        phase: 'error',
        totalPages: 13,
        completedPages: 4,
        error: 'timeout',
      }),
    ).toBe('译文缓存 4/13 · 后台翻译中断')
  })
})

describe('resumable whole-paper warm-up', () => {
  interface FakeOptions {
    total: number
    initiallyCached?: number[]
    failPageOnce?: number
    partialFirstCall?: boolean
  }

  function setup(options: FakeOptions) {
    const cache = new Set(options.initiallyCached ?? [])
    const calls: string[] = []
    let remainingFailures = options.failPageOnce === undefined ? 0 : 1
    let partialPending = options.partialFirstCall === true
    const rpc = (async (endpoint: string, payload: Record<string, unknown>) => {
      calls.push(endpoint)
      if (endpoint === 'translate.get') {
        return { cachedPages: [...cache].sort((a, b) => a - b) } satisfies PaperTranslationSummary
      }
      if (endpoint === 'translate.page') {
        const page = Number(payload.page)
        if (page === options.failPageOnce && remainingFailures > 0) {
          remainingFailures -= 1
          throw new Error('模型调用超时（测试注入）')
        }
        if (partialPending) {
          partialPending = false
          // First batch is durable Host-side even though the page is incomplete.
          return {
            page,
            sourceHash: `hash-${page}`,
            blocks: [{ id: `p${page}-b1`, zh: '第一段' }],
            missingBlockIds: [`p${page}-b2`],
            updatedAt: 'now',
          } satisfies TranslatedPage
        }
        cache.add(page)
        return {
          page,
          sourceHash: `hash-${page}`,
          blocks: [
            { id: `p${page}-b1`, zh: '第一段' },
            { id: `p${page}-b2`, zh: '第二段' },
          ],
          updatedAt: 'now',
        } satisfies TranslatedPage
      }
      throw new Error(`unexpected endpoint ${endpoint}`)
    }) as unknown as BackgroundTranslationRpc
    return { cache, calls, rpc }
  }

  it('hydrates cached pages for free and resumes only unfinished pages after an error', async () => {
    const fake = setup({ total: 5, initiallyCached: [2, 4], failPageOnce: 5 })
    const firstStatuses: BackgroundTranslationStatus[] = []
    await expect(
      warmPaperTranslations({
        id: 'paper-a',
        pageCount: 5,
        rpc: fake.rpc,
        signal: new AbortController().signal,
        onProgress: (status) => firstStatuses.push(status),
        orderFrom: 3,
      }),
    ).rejects.toThrow('模型调用超时')
    expect(fake.calls).toEqual(['translate.get', 'translate.page', 'translate.page'])
    expect(firstStatuses.at(-1)).toMatchObject({
      phase: 'error',
      completedPages: 3,
      currentPage: 5,
      error: '模型调用超时（测试注入）',
    })
    expect([...fake.cache].sort((a, b) => a - b)).toEqual([2, 3, 4])

    // A fresh reader/coordinator has only the durable Host cache as state.
    const secondStatuses: BackgroundTranslationStatus[] = []
    fake.calls.length = 0
    await warmPaperTranslations({
      id: 'paper-a',
      pageCount: 5,
      rpc: fake.rpc,
      signal: new AbortController().signal,
      onProgress: (status) => secondStatuses.push(status),
      orderFrom: 3,
    })
    expect(fake.calls).toEqual(['translate.get', 'translate.page', 'translate.page'])
    // Page 3 was already saved by the failed run; only 5 and 1 remain.
    expect([...fake.cache].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5])
    expect(secondStatuses.at(-1)).toMatchObject({
      phase: 'done',
      completedPages: 5,
      paperId: 'paper-a',
    })
  })

  it('retries only the missing batch of a partially persisted page, then never calls the model again', async () => {
    const fake = setup({ total: 3, initiallyCached: [], partialFirstCall: true })
    const statuses: BackgroundTranslationStatus[] = []
    await warmPaperTranslations({
      id: 'paper-b',
      pageCount: 3,
      rpc: fake.rpc,
      signal: new AbortController().signal,
      onProgress: (status) => statuses.push(status),
      orderFrom: 1,
    })
    // Page 1 is retried once after its first batch only saved one of two blocks.
    expect(fake.calls.filter((endpoint) => endpoint === 'translate.page')).toHaveLength(4)
    expect(statuses.at(-1)).toMatchObject({ phase: 'done', completedPages: 3 })

    fake.calls.length = 0
    const reopened: BackgroundTranslationStatus[] = []
    await warmPaperTranslations({
      id: 'paper-b',
      pageCount: 3,
      rpc: fake.rpc,
      signal: new AbortController().signal,
      onProgress: (status) => reopened.push(status),
      orderFrom: 2,
    })
    expect(fake.calls).toEqual(['translate.get'])
    expect(reopened.at(-1)).toMatchObject({ phase: 'done', completedPages: 3 })
  })

  it('does not issue model calls after abort, and reports failure if every block is still missing', async () => {
    let calls = 0
    const controller = new AbortController()
    const abortedRpc = (async () => {
      calls += 1
      controller.abort()
      return {
        page: 1,
        sourceHash: 'h',
        blocks: [{ id: 'p1-b1', zh: '已保存' }],
        missingBlockIds: ['p1-b2'],
        updatedAt: 'now',
      } satisfies TranslatedPage
    }) as unknown as BackgroundTranslationRpc
    const statuses: BackgroundTranslationStatus[] = []
    await warmPaperTranslations({
      id: 'paper-c',
      pageCount: 3,
      rpc: abortedRpc,
      signal: controller.signal,
      onProgress: (status) => statuses.push(status),
      orderFrom: 1,
    })
    expect(calls).toBe(1)
    expect(statuses.every((status) => status.phase !== 'error')).toBe(true)

    const failRpc = (async (endpoint: string) => {
      if (endpoint === 'translate.get') return { cachedPages: [] }
      return {
        page: 1,
        sourceHash: 'h',
        blocks: [],
        missingBlockIds: ['p1-b1', 'p1-b2'],
        updatedAt: 'now',
      } satisfies TranslatedPage
    }) as unknown as BackgroundTranslationRpc
    const errors: BackgroundTranslationStatus[] = []
    await expect(
      warmPaperTranslations({
        id: 'paper-d',
        pageCount: 1,
        rpc: failRpc,
        signal: new AbortController().signal,
        onProgress: (status) => errors.push(status),
        orderFrom: 1,
      }),
    ).rejects.toThrow('还有 2 段待译')
    expect(errors.at(-1)?.phase).toBe('error')
  })
})

describe('reference-aware summary query', () => {
  it('forwards includeReferences and warms only the page missing for that variant', async () => {
    const summaryPayloads: Array<Record<string, unknown>> = []
    const pagePayloads: Array<Record<string, unknown>> = []
    const rpc = (async (endpoint: string, payload: Record<string, unknown>) => {
      if (endpoint === 'translate.get') {
        summaryPayloads.push(payload)
        // Pages 1-6/8 are pure body pages shared by both variants. Page 7 has a
        // references section: it is only cached for the without-references variant.
        return payload.includeReferences === true
          ? { cachedPages: [1, 2, 3, 4, 5, 6, 8], partialPages: [7] }
          : { cachedPages: [1, 2, 3, 4, 5, 6, 7, 8] }
      }
      if (endpoint === 'translate.page') {
        pagePayloads.push(payload)
        return {
          page: 7,
          sourceHash: 'hash-7',
          includeReferences: true,
          hasReferences: true,
          blocks: [{ id: 'p7-b1', zh: '第七页' }],
          updatedAt: 'now',
        }
      }
      throw new Error(`unexpected endpoint ${endpoint}`)
    }) as unknown as BackgroundTranslationRpc
    const statuses: BackgroundTranslationStatus[] = []
    await warmPaperTranslations({
      id: 'paper-ref',
      pageCount: 8,
      rpc,
      signal: new AbortController().signal,
      onProgress: (status) => statuses.push(status),
      orderFrom: 7,
      includeReferences: true,
    })
    expect(summaryPayloads).toEqual([{ id: 'paper-ref', includeReferences: true }])
    expect(pagePayloads).toHaveLength(1)
    expect(pagePayloads[0]).toMatchObject({ id: 'paper-ref', page: 7, includeReferences: true })
    expect(statuses.at(-1)).toMatchObject({ phase: 'done', completedPages: 8 })
  })
})

describe('structured unit progress in warm-up', () => {
  it('keeps going when a first unit batch has no complete parent block yet', async () => {
    let pageCalls = 0
    let completedOnce = false
    const rpc = (async (endpoint: string) => {
      if (endpoint === 'translate.get') {
        return completedOnce ? { cachedPages: [1] } : { cachedPages: [], partialPages: [1] }
      }
      pageCalls += 1
      if (pageCalls === 1) {
        return {
          page: 1,
          sourceHash: 'hash',
          blocks: [],
          units: [
            { id: 'p1-b0-u0', parentId: 'p1-b0', start: 0, end: 5, role: 'heading', zh: '标题' },
            { id: 'p1-b0-u1', parentId: 'p1-b0', start: 6, end: 20, role: 'body' },
          ],
          missingUnitIds: ['p1-b0-u1'],
          missingBlockIds: ['p1-b0'],
          updatedAt: 'now',
        } satisfies TranslatedPage
      }
      completedOnce = true
      return {
        page: 1,
        sourceHash: 'hash',
        blocks: [{ id: 'p1-b0', zh: '标题\\n正文' }],
        units: [
          { id: 'p1-b0-u0', parentId: 'p1-b0', start: 0, end: 5, role: 'heading', zh: '标题' },
          { id: 'p1-b0-u1', parentId: 'p1-b0', start: 6, end: 20, role: 'body', zh: '正文' },
        ],
        updatedAt: 'now',
      } satisfies TranslatedPage
    }) as unknown as BackgroundTranslationRpc
    const statuses: BackgroundTranslationStatus[] = []
    await warmPaperTranslations({
      id: 'paper-units',
      pageCount: 1,
      rpc,
      signal: new AbortController().signal,
      onProgress: (status) => statuses.push(status),
      orderFrom: 1,
    })
    expect(pageCalls).toBe(2)
    expect(statuses.at(-1)).toMatchObject({ phase: 'done', completedPages: 1 })
  })
})
