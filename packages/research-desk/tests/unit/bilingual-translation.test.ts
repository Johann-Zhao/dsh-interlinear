import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  applyTranslationFailure,
  applyTranslationResult,
  EMPTY_TRANSLATION_STATE,
  type PageTranslationState,
  translateInBatches,
  translationBatches,
  translationContextForBatch,
  unfinishedUnitIds,
} from '../../src/client/bilingual/translation.js'
import { translateInlineUnits } from '../../src/host/translate/inline.js'
import type { InlineSourceUnit, InlineTranslationResult } from '../../src/shared/translate.js'

const roots: string[] = []
const tempRoot = (): string => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'rd-layout-translation-'))
  roots.push(root)
  return root
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const unit = (
  id: string,
  text: string,
  kind: InlineSourceUnit['kind'] = 'body',
): InlineSourceUnit => ({
  id,
  text,
  kind,
})
const context = { id: 'paper-layout', title: 'Layout Paper' }

function echo(options: { calls: string[] }): {
  complete(request: { user: string }, signal?: AbortSignal): Promise<string>
} {
  return {
    async complete(request) {
      options.calls.push(request.user)
      const ids = [...request.user.matchAll(/\[\[(b\d+)\]\]/g)].map((match) => match[1])
      return JSON.stringify(Object.fromEntries(ids.map((id) => [id, `译文-${id}`])))
    },
  }
}

describe('page-scoped Host translation', () => {
  it('does not queue an independent page behind a slow page', async () => {
    const root = tempRoot()
    const started: string[] = []
    const releases: Array<() => void> = []
    let bothStarted: (() => void) | undefined
    const barrier = new Promise<void>((resolve) => {
      bothStarted = resolve
    })
    const llm = {
      complete(request: { user: string }): Promise<string> {
        const page = /页码：(\d+)/.exec(request.user)?.[1] ?? '?'
        started.push(page)
        if (started.length === 2) bothStarted?.()
        return new Promise<string>((resolve) => {
          releases.push(() => {
            const ids = [...request.user.matchAll(/\[\[(b\d+)\]\]/g)].map((match) => match[1])
            resolve(JSON.stringify(Object.fromEntries(ids.map((id) => [id, `第${page}页-${id}`]))))
          })
        })
      },
    }
    const first = translateInlineUnits(root, context, 1, [unit('p1-a', 'First page paragraph.')], {
      llm,
    })
    const second = translateInlineUnits(
      root,
      context,
      2,
      [unit('p2-a', 'Second page paragraph.')],
      { llm },
    )
    await Promise.race([
      barrier,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('second page was queued behind the first')), 100),
      ),
    ])
    expect(started.sort()).toEqual(['1', '2'])
    for (const release of releases) release()
    const [a, b] = await Promise.all([first, second])
    expect(a.units[0]?.zh).toBe('第1页-b1')
    expect(b.units[0]?.zh).toBe('第2页-b1')
  })

  it('writes one versioned cache file per page and reuses it without a model call', async () => {
    const root = tempRoot()
    const calls: string[] = []
    const llm = echo({ calls })
    const p1 = [unit('p1-a', 'First page paragraph.'), unit('p1-b', 'Second block.', 'heading')]
    const p2 = [unit('p2-a', 'Another page paragraph.')]
    const first = await translateInlineUnits(root, context, 1, p1, { llm })
    await translateInlineUnits(root, context, 2, p2, { llm })
    expect(first.units.map((item) => item.zh)).toEqual(['译文-b1', '译文-b2'])
    expect(calls).toHaveLength(2)
    const folders = readdirSync(path.join(root, 'Research', '.research-desk', 'translations'))
    expect(folders).toEqual(['paper-quality-v1'])
    const files = readdirSync(
      path.join(root, 'Research', '.research-desk', 'translations', 'paper-quality-v1'),
    )
    expect(files).toHaveLength(2)
    expect(files.every((file) => file.endsWith('.json'))).toBe(true)
    const cached = await translateInlineUnits(root, context, 1, p1, { llm })
    expect(cached.cached).toBe(true)
    expect(cached.units.map((item) => item.zh)).toEqual(['译文-b1', '译文-b2'])
    expect(calls).toHaveLength(2)
  })

  it('treats force as a one-shot refresh and then serves the refreshed cache', async () => {
    const root = tempRoot()
    const calls: string[] = []
    const units = [unit('p1-a', 'Original paragraph.')]
    await translateInlineUnits(root, context, 1, units, { llm: echo({ calls }) })
    const changedSource = { id: 'p1-a', text: 'Changed source paragraph.', kind: 'body' as const }
    const llm = {
      async complete(): Promise<string> {
        calls.push('changed')
        return JSON.stringify({ b1: '一次性刷新译文' })
      },
    }
    const refreshed = await translateInlineUnits(root, context, 1, [changedSource], {
      llm,
      force: true,
    })
    expect(refreshed.units[0]?.zh).toBe('一次性刷新译文')
    expect(calls).toHaveLength(2)
    const after = await translateInlineUnits(root, context, 1, [changedSource], { llm })
    expect(after.cached).toBe(true)
    expect(after.units[0]?.zh).toBe('一次性刷新译文')
    expect(calls).toHaveLength(2)
  })

  it('keeps successful early blocks and stops scheduling batches after a timeout', async () => {
    const root = tempRoot()
    let calls = 0
    const llm = {
      complete(request: { user: string }, signal?: AbortSignal): Promise<string> {
        calls += 1
        if (calls === 1) return Promise.resolve(JSON.stringify({ b1: '第一段已译' }))
        return new Promise<string>((_, reject) => {
          signal?.addEventListener(
            'abort',
            () => reject(new DOMException('aborted', 'AbortError')),
            {
              once: true,
            },
          )
        })
      },
    }
    const units = [
      unit('a', `A ${'x'.repeat(260)}`),
      unit('b', `B ${'y'.repeat(440)}`),
      unit('c', `C ${'z'.repeat(440)}`),
    ]
    const result = await translateInlineUnits(root, context, 3, units, {
      llm,
      maxBatchChars: 400,
      timeoutMs: 30,
    })
    expect(result.units.map((item) => item.id)).toEqual(['a'])
    expect(result.missingIds).toEqual(['b', 'c'])
    // First group a succeeds; b times out and c is never started.
    expect(calls).toBe(2)
    const retry = await translateInlineUnits(root, context, 3, [units[1]!], {
      llm: {
        async complete(): Promise<string> {
          return JSON.stringify({ b1: '重试成功' })
        },
      },
      maxBatchChars: 400,
    })
    expect(retry.units.map((item) => item.id)).toEqual(['b'])
    expect(retry.missingIds).toEqual([])
  })

  it('keeps the first successful response when a retry returns incomplete JSON keys', async () => {
    const root = tempRoot()
    let call = 0
    const llm = {
      async complete(): Promise<string> {
        call += 1
        return call === 1 ? JSON.stringify({ b1: '第一段' }) : JSON.stringify({})
      },
    }
    const result = await translateInlineUnits(
      root,
      context,
      4,
      [unit('a', 'First.'), unit('b', 'Second.')],
      {
        llm,
      },
    )
    expect(result.units.map((item) => item.id)).toEqual(['a'])
    expect(result.missingIds).toEqual(['b'])
    expect(call).toBe(2)
  })
})

const progressOptions = { maxChars: 120, maxUnits: 2 }

describe('client progressive block state', () => {
  it('supplies bounded neighbouring context without adding output units', () => {
    const all = [
      unit('p1-t', 'A Paper Title', 'title'),
      unit('h1', '1 Introduction', 'heading'),
      unit('a', 'First paragraph.'),
      unit('b', 'Second paragraph.'),
      unit('c', 'Third paragraph.'),
      unit('h2', '2 Method', 'heading'),
      unit('d', 'Method paragraph.'),
    ]
    const context = translationContextForBatch(all, [all[3]!])
    expect(context).toEqual({
      section: '1 Introduction',
      before: ['First paragraph.'],
      after: ['Third paragraph.'],
    })
    expect(translationContextForBatch([all[0]!], [all[0]!])).toBeUndefined()
    expect(translationContextForBatch(all, [all[6]!])?.section).toBe('2 Method')
  })

  it('cuts reading-order units into bounded batches without dropping long blocks', () => {
    const units = [
      unit('a', 'x'.repeat(70)),
      unit('b', 'y'.repeat(60)),
      unit('c', 'z'.repeat(30)),
      unit('d', 'w'.repeat(300)),
      unit('e', 'v'.repeat(10)),
    ]
    const batches = translationBatches(units, { maxChars: 120, maxUnits: 2 })
    expect(batches.map((batch) => batch.map((item) => item.id))).toEqual([
      ['a'],
      ['b', 'c'],
      ['d'],
      ['e'],
    ])
    expect(batches.flat()).toEqual(units)
  })

  it('shows each successful batch immediately in order', async () => {
    const units = [unit('a', 'A1'), unit('b', 'B1'), unit('c', 'C1')]
    const calls: string[][] = []
    const changes: PageTranslationState[] = []
    const final = await translateInBatches(
      units,
      async (batch) => {
        calls.push(batch.map((item) => item.id))
        const result: InlineTranslationResult = {
          page: 1,
          units: batch.map((item) => ({ ...item, zh: `中文${item.id}` })),
          missingIds: [],
          cached: false,
        }
        return result
      },
      EMPTY_TRANSLATION_STATE,
      {
        onChange(state) {
          changes.push(state)
        },
      },
      progressOptions,
    )
    expect(calls).toEqual([['a', 'b'], ['c']])
    expect(changes.map((state) => Object.keys(state.zh))).toEqual([
      ['a', 'b'],
      ['a', 'b', 'c'],
    ])
    expect(final.zh).toEqual({ a: '中文a', b: '中文b', c: '中文c' })
    expect(final.failed).toEqual({})
  })

  it('marks missing ids failed, preserves old Chinese and retries only unfinished blocks', async () => {
    const units = [unit('a', 'A'), unit('b', 'B')]
    const partial: PageTranslationState = applyTranslationResult(
      EMPTY_TRANSLATION_STATE,
      ['a', 'b'],
      {
        page: 1,
        units: [{ ...units[0]!, zh: '旧版甲' }],
        missingIds: ['b'],
        cached: false,
      },
    )
    expect(partial.zh).toEqual({ a: '旧版甲' })
    expect(partial.failed.b).toContain('没有返回')
    expect(unfinishedUnitIds(units, partial)).toEqual(['b'])
    const failedAgain = applyTranslationFailure(partial, ['a', 'b'], '网络错误')
    expect(failedAgain.zh.a).toBe('旧版甲')
    expect(failedAgain.failed.a).toBeUndefined()
    expect(failedAgain.failed.b).toBe('网络错误')
    const retried = await translateInBatches(
      units.filter((item) => unfinishedUnitIds(units, failedAgain).includes(item.id)),
      async (batch) => ({
        page: 1,
        units: batch.map((item) => ({ ...item, zh: '重试乙' })),
        missingIds: [],
        cached: false,
      }),
      failedAgain,
      { onChange() {} },
      progressOptions,
    )
    expect(retried.zh).toEqual({ a: '旧版甲', b: '重试乙' })
    expect(retried.failed).toEqual({})
  })

  it('stops on a failed first batch without starting later batches or clearing good text', async () => {
    const units = [unit('a', 'A'), unit('b', 'B'), unit('c', 'C')]
    let calls = 0
    const initial: PageTranslationState = { zh: { a: '已有译文' }, failed: {} }
    const final = await translateInBatches(
      units,
      async () => {
        calls += 1
        throw new Error('模型超时')
      },
      initial,
      { onChange() {} },
      { maxChars: 120, maxUnits: 1 },
    )
    expect(calls).toBe(1)
    expect(final.zh.a).toBe('已有译文')
    expect(final.failed.a).toBeUndefined()
    expect(unfinishedUnitIds(units, final)).toEqual(['b', 'c'])
  })

  it('cancels only unstarted work and keeps the batch that already completed', async () => {
    const units = [unit('a', 'A'), unit('b', 'B'), unit('c', 'C')]
    let calls = 0
    let cancelled = false
    const final = await translateInBatches(
      units,
      async (batch) => {
        calls += 1
        return {
          page: 1,
          units: batch.map((item) => ({ ...item, zh: `中文${item.id}` })),
          missingIds: [],
          cached: false,
        }
      },
      EMPTY_TRANSLATION_STATE,
      {
        onChange() {
          cancelled = true
        },
        isCancelled: () => cancelled,
      },
      { maxChars: 120, maxUnits: 1 },
    )
    expect(calls).toBe(1)
    expect(final.zh).toEqual({ a: '中文a' })
    expect(final.failed).toEqual({})
  })
})
