import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createGateway } from '../../src/host/index'
import type { DshLlmService } from '../../src/host/llm/dsh-adapter'
import type { LlmTextPort, LlmTextRequest } from '../../src/host/llm/port'
import { repairInlineTranslation, translateInlineAttempt } from '../../src/host/translate/inline'
import {
  createMemoryCache,
  translateSelection,
  translationCacheKey,
} from '../../src/host/translate/service'
import type { DocumentRef } from '../../src/host/vault/document-identity'
import type { LexiconEntry } from '../../src/shared/lexicon'
import type { InlineSourceUnit, TranslationBrief } from '../../src/shared/translate'

const UNIT_A: InlineSourceUnit = { id: 'p1-a', text: 'The method works.', kind: 'body' }
const UNIT_B: InlineSourceUnit = {
  id: 'p1-b',
  text: 'A second paragraph appears.',
  kind: 'body',
}
const UNIT_C: InlineSourceUnit = {
  id: 'p1-c',
  text: 'Accuracy reaches 95.4% in 2026.',
  kind: 'body',
}
const GOOD_BAD_JSON = JSON.stringify({ b1: '该方法有效。', b2: '准确率明显提高。' })
const GOOD_PAIR_JSON = JSON.stringify({ b1: '该方法有效。', b2: '第二段已译。' })
const GOOD_SECOND_JSON = JSON.stringify({ b1: '第二段已译。' })
const FIXED_THIRD_JSON = JSON.stringify({ b1: '2026 年准确率达到 95.4%。' })

interface PendingCall {
  request: LlmTextRequest
  signal: AbortSignal | undefined
  resolve: (text: string) => void
  reject: (error: unknown) => void
}

function controlledLlm(): { llm: LlmTextPort; calls: PendingCall[] } {
  const calls: PendingCall[] = []
  const llm: LlmTextPort = {
    complete(request, signal) {
      return new Promise<string>((resolve, reject) => {
        calls.push({ request, signal, resolve, reject })
      })
    },
  }
  return { llm, calls }
}

async function waitForCalls(calls: PendingCall[], expected: number): Promise<void> {
  for (let index = 0; index < 100 && calls.length < expected; index += 1) {
    await Promise.resolve()
  }
  expect(calls.length).toBe(expected)
}

function settled<T>(promise: Promise<T>) {
  return promise.then(
    (value) => ({ status: 'fulfilled' as const, value }),
    (error: unknown) => ({ status: 'rejected' as const, error }),
  )
}

const roots: string[] = []
function tempRoot(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'rd-t07-inflight-'))
  roots.push(root)
  return root
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('T07 in-flight inline attempt coalescing', () => {
  it('shares one provider call for identical same-page attempts and allows a later force call', async () => {
    const root = tempRoot()
    const context = { id: 'merge-attempt', title: 'Merge Attempt' }
    const { llm, calls } = controlledLlm()
    const options = { llm, model: 'tm-merge', timeoutMs: 5000 }
    const first = translateInlineAttempt(root, context, 1, [UNIT_A, UNIT_B], options)
    const second = translateInlineAttempt(root, context, 1, [UNIT_A, UNIT_B], options)
    await waitForCalls(calls, 1)
    await Promise.resolve()
    expect(calls).toHaveLength(1)
    expect(calls[0]?.signal?.aborted).toBe(false)
    calls[0]?.resolve(GOOD_PAIR_JSON)
    const [one, two] = await Promise.all([first, second])
    for (const result of [one, two]) {
      expect(result.units).toEqual([
        { ...UNIT_A, zh: '该方法有效。' },
        { ...UNIT_B, zh: '第二段已译。' },
      ])
      expect(result.missingIds).toEqual([])
      expect(result.cached).toBe(false)
    }
    expect(calls).toHaveLength(1)

    const forced = translateInlineAttempt(root, context, 1, [UNIT_A, UNIT_B], {
      ...options,
      force: true,
    })
    await waitForCalls(calls, 2)
    calls[1]?.resolve(GOOD_PAIR_JSON)
    const fresh = await forced
    expect(fresh.units).toHaveLength(2)
    expect(calls).toHaveLength(2)
  })

  it('never shares an in-flight attempt between two distinct LlmTextPort instances', async () => {
    const root = tempRoot()
    const context = { id: 'different-ports-attempt', title: 'Different Ports Attempt' }
    const firstPort = controlledLlm()
    const secondPort = controlledLlm()
    const first = translateInlineAttempt(root, context, 1, [UNIT_A], {
      llm: firstPort.llm,
      model: 'tm-same',
      timeoutMs: 5000,
    })
    const second = translateInlineAttempt(root, context, 1, [UNIT_A], {
      llm: secondPort.llm,
      model: 'tm-same',
      timeoutMs: 5000,
    })
    await waitForCalls(firstPort.calls, 1)
    await waitForCalls(secondPort.calls, 1)
    expect(firstPort.calls).toHaveLength(1)
    expect(secondPort.calls).toHaveLength(1)
    expect(firstPort.calls[0]?.signal).not.toBe(secondPort.calls[0]?.signal)

    firstPort.calls[0]?.resolve('{"b1":"方法甲有效。"}')
    const firstResult = await first
    expect(firstResult.units).toEqual([{ ...UNIT_A, zh: '方法甲有效。' }])
    let secondFinished = false
    void second.then(() => {
      secondFinished = true
    })
    await Promise.resolve()
    expect(secondFinished).toBe(false)
    expect(secondPort.calls).toHaveLength(1)
    secondPort.calls[0]?.resolve('{"b1":"方法乙有效。"}')
    const secondResult = await second
    expect(secondResult.units).toEqual([{ ...UNIT_A, zh: '方法乙有效。' }])
    expect(firstPort.calls).toHaveLength(1)
    expect(secondPort.calls).toHaveLength(1)
  })

  it('shares the missing batch between a partial-request and a smaller request when the prompt is identical', async () => {
    const root = tempRoot()
    const context = { id: 'merge-overlap', title: 'Merge Overlap' }
    const seeded = await translateInlineAttempt(root, context, 2, [UNIT_A], {
      llm: {
        async complete() {
          return '{"b1":"该方法有效。"}'
        },
      },
      model: 'tm-overlap',
    })
    expect(seeded.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])
    const { llm, calls } = controlledLlm()
    const options = { llm, model: 'tm-overlap', timeoutMs: 5000 }
    const full = translateInlineAttempt(root, context, 2, [UNIT_A, UNIT_B], options)
    const onlyMissing = translateInlineAttempt(root, context, 2, [UNIT_B], options)
    await waitForCalls(calls, 1)
    await Promise.resolve()
    expect(calls).toHaveLength(1)
    calls[0]?.resolve(GOOD_SECOND_JSON)
    const [fullResult, missingResult] = await Promise.all([full, onlyMissing])
    expect(fullResult.units).toEqual([
      { ...UNIT_A, zh: '该方法有效。' },
      { ...UNIT_B, zh: '第二段已译。' },
    ])
    expect(missingResult.units).toEqual([{ ...UNIT_B, zh: '第二段已译。' }])
    expect(calls).toHaveLength(1)
  })

  it('merges accepted cache entries from different same-page in-flight requests without losing either block', async () => {
    const root = tempRoot()
    const context = { id: 'merge-cache-entries', title: 'Merge Cache Entries' }
    const { llm, calls } = controlledLlm()
    const options = { llm, model: 'tm-merge-cache', timeoutMs: 5000 }
    const first = translateInlineAttempt(root, context, 7, [UNIT_A], options)
    const second = translateInlineAttempt(root, context, 7, [UNIT_B], options)
    await waitForCalls(calls, 2)
    expect(calls).toHaveLength(2)
    calls[0]?.resolve('{"b1":"该方法有效。"}')
    calls[1]?.resolve('{"b1":"第二段已译。"}')
    const [one, two] = await Promise.all([first, second])
    expect(one.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])
    expect(two.units).toEqual([{ ...UNIT_B, zh: '第二段已译。' }])
    const both = await translateInlineAttempt(root, context, 7, [UNIT_A, UNIT_B], options)
    expect(both.cached).toBe(true)
    expect(both.units).toEqual([
      { ...UNIT_A, zh: '该方法有效。' },
      { ...UNIT_B, zh: '第二段已译。' },
    ])
    expect(calls).toHaveLength(2)
  })

  it('cancels only the caller that aborts; the remaining waiter completes on the shared provider call', async () => {
    const root = tempRoot()
    const context = { id: 'merge-cancel', title: 'Merge Cancel' }
    const { llm, calls } = controlledLlm()
    const firstAbort = new AbortController()
    const secondAbort = new AbortController()
    const first = settled(
      translateInlineAttempt(root, context, 3, [UNIT_A, UNIT_B], {
        llm,
        model: 'tm-cancel',
        timeoutMs: 5000,
        signal: firstAbort.signal,
      }),
    )
    const second = settled(
      translateInlineAttempt(root, context, 3, [UNIT_A, UNIT_B], {
        llm,
        model: 'tm-cancel',
        timeoutMs: 5000,
        signal: secondAbort.signal,
      }),
    )
    await waitForCalls(calls, 1)
    let secondFinished = false
    void second.then(() => {
      secondFinished = true
    })
    firstAbort.abort()
    const firstOutcome = await first
    expect(firstOutcome.status).toBe('rejected')
    if (firstOutcome.status === 'rejected') {
      expect(firstOutcome.error).toMatchObject({ code: 'ERR_MODEL_TIMEOUT' })
    }
    await Promise.resolve()
    expect(secondFinished).toBe(false)
    expect(calls[0]?.signal?.aborted).toBe(false)
    calls[0]?.resolve(GOOD_PAIR_JSON)
    const secondOutcome = await second
    expect(secondOutcome.status).toBe('fulfilled')
    if (secondOutcome.status === 'fulfilled') {
      expect(secondOutcome.value.units).toHaveLength(2)
    }
    expect(calls).toHaveLength(1)
  })

  it('aborts the shared provider only when the last waiter cancels and then clears the in-flight entry', async () => {
    const root = tempRoot()
    const context = { id: 'merge-last-cancel', title: 'Merge Last Cancel' }
    const { llm, calls } = controlledLlm()
    const firstAbort = new AbortController()
    const secondAbort = new AbortController()
    const first = settled(
      translateInlineAttempt(root, context, 4, [UNIT_A, UNIT_B], {
        llm,
        model: 'tm-last',
        timeoutMs: 5000,
        signal: firstAbort.signal,
      }),
    )
    const second = settled(
      translateInlineAttempt(root, context, 4, [UNIT_A, UNIT_B], {
        llm,
        model: 'tm-last',
        timeoutMs: 5000,
        signal: secondAbort.signal,
      }),
    )
    await waitForCalls(calls, 1)
    firstAbort.abort()
    secondAbort.abort()
    const [one, two] = await Promise.all([first, second])
    expect(one.status).toBe('rejected')
    expect(two.status).toBe('rejected')
    expect(calls[0]?.signal?.aborted).toBe(true)

    const retried = translateInlineAttempt(root, context, 4, [UNIT_A, UNIT_B], {
      llm,
      model: 'tm-last',
      timeoutMs: 5000,
    })
    await waitForCalls(calls, 2)
    expect(calls).toHaveLength(2)
    calls[1]?.resolve(GOOD_PAIR_JSON)
    const result = await retried
    expect(result.units).toHaveLength(2)
  })

  it('gives each waiter its own timeout: one timeout does not abort a longer waiter', async () => {
    const root = tempRoot()
    const context = { id: 'merge-timeout', title: 'Merge Timeout' }
    const { llm, calls } = controlledLlm()
    const short = settled(
      translateInlineAttempt(root, context, 5, [UNIT_A], {
        llm,
        model: 'tm-timeout',
        timeoutMs: 30,
      }),
    )
    const long = settled(
      translateInlineAttempt(root, context, 5, [UNIT_A], {
        llm,
        model: 'tm-timeout',
        timeoutMs: 5000,
      }),
    )
    await waitForCalls(calls, 1)
    const shortOutcome = await short
    expect(shortOutcome.status).toBe('rejected')
    if (shortOutcome.status === 'rejected') {
      expect(shortOutcome.error).toMatchObject({ code: 'ERR_MODEL_TIMEOUT' })
    }
    expect(calls[0]?.signal?.aborted).toBe(false)
    calls[0]?.resolve('{"b1":"该方法有效。"}')
    const longOutcome = await long
    expect(longOutcome.status).toBe('fulfilled')
    if (longOutcome.status === 'fulfilled') {
      expect(longOutcome.value.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])
    }
    expect(calls).toHaveLength(1)
  })

  it('never shares calls across different page/paper/document/model/brief/source/context keys', async () => {
    const briefA: TranslationBrief = {
      domain: '领域甲',
      focus: '焦点甲',
      terms: [{ source: 'method', target: '方法', policy: 'strict' }],
    }
    const briefB: TranslationBrief = {
      domain: '领域乙',
      focus: '焦点乙',
      terms: [{ source: 'method', target: '办法', policy: 'strict' }],
    }
    const docA = { contentKey: 'doc-a' } as unknown as DocumentRef
    const docB = { contentKey: 'doc-b' } as unknown as DocumentRef
    type Variant = {
      page?: number
      id?: string
      title?: string
      units?: InlineSourceUnit[]
      model?: string
      brief?: TranslationBrief
      document?: DocumentRef
      context?: { before?: string[] }
    }
    const base: Variant = { id: 'same-paper', title: 'Same Title', page: 1 }
    const variants: Array<[string, Variant, Variant]> = [
      ['page', { page: 1 }, { page: 2 }],
      ['paper', { id: 'paper-a' }, { id: 'paper-b' }],
      ['title', { title: 'Title A' }, { title: 'Title B' }],
      ['document', { document: docA }, { document: docB }],
      ['model', { model: 'tm-a' }, { model: 'tm-b' }],
      ['brief', { brief: briefA }, { brief: briefB }],
      ['source', { units: [UNIT_A] }, { units: [{ ...UNIT_A, text: 'The method works well.' }] }],
      ['context', { context: { before: ['alpha'] } }, { context: { before: ['beta'] } }],
    ]
    for (const [label, left, right] of variants) {
      const root = tempRoot()
      const { llm, calls } = controlledLlm()
      const start = (variant: Variant) => {
        const spec = { ...base, ...variant }
        return translateInlineAttempt(
          root,
          { id: spec.id ?? '', title: spec.title ?? '' },
          spec.page ?? 1,
          spec.units ?? [UNIT_A],
          {
            llm,
            model: spec.model ?? 'tm-base',
            timeoutMs: 5000,
            ...(spec.brief === undefined ? {} : { brief: spec.brief }),
            ...(spec.document === undefined ? {} : { document: spec.document }),
            ...(spec.context === undefined ? {} : { context: spec.context }),
          },
        )
      }
      const first = settled(start(left))
      const second = settled(start(right))
      await waitForCalls(calls, 2)
      expect(calls, label).toHaveLength(2)
      for (const call of calls) call.resolve('{}')
      const [one, two] = await Promise.all([first, second])
      expect(one.status, label).toBe('fulfilled')
      expect(two.status, label).toBe('fulfilled')
    }
  })
})

describe('T07 in-flight repair coalescing', () => {
  it('shares one provider repair call across two independently issued repair tokens and keeps both results cacheable', async () => {
    const root = tempRoot()
    const context = { id: 'merge-repair', title: 'Merge Repair' }
    const { llm, calls } = controlledLlm()
    const options = { llm, model: 'tm-repair', timeoutMs: 5000 }
    const firstAttempt = translateInlineAttempt(root, context, 6, [UNIT_A, UNIT_C], options)
    const secondAttempt = translateInlineAttempt(root, context, 6, [UNIT_A, UNIT_C], options)
    await waitForCalls(calls, 1)
    calls[0]?.resolve(GOOD_BAD_JSON)
    const [attemptOne, attemptTwo] = await Promise.all([firstAttempt, secondAttempt])
    expect(attemptOne.missingIds).toEqual(['p1-c'])
    expect(attemptTwo.missingIds).toEqual(['p1-c'])
    const tokenOne = attemptOne.repairToken
    const tokenTwo = attemptTwo.repairToken
    if (tokenOne === undefined || tokenTwo === undefined) throw new Error('expected repair tokens')
    expect(tokenOne).not.toBe(tokenTwo)
    expect(calls).toHaveLength(1)

    const repairOne = repairInlineTranslation(tokenOne, {
      vaultRoot: root,
      id: context.id,
      page: 6,
    })
    const repairTwo = repairInlineTranslation(tokenTwo, {
      vaultRoot: root,
      id: context.id,
      page: 6,
    })
    await waitForCalls(calls, 2)
    expect(calls).toHaveLength(2)
    calls[1]?.resolve(FIXED_THIRD_JSON)
    const [repairedOne, repairedTwo] = await Promise.all([repairOne, repairTwo])
    for (const repaired of [repairedOne, repairedTwo]) {
      expect(repaired.units).toEqual([{ ...UNIT_C, zh: '2026 年准确率达到 95.4%。' }])
      expect(repaired.missingIds).toEqual([])
      expect(repaired.rejected).toEqual([])
    }
    expect(calls).toHaveLength(2)

    const cached = await translateInlineAttempt(root, context, 6, [UNIT_A, UNIT_C], options)
    expect(cached.cached).toBe(true)
    expect(cached.units).toEqual([
      { ...UNIT_A, zh: '该方法有效。' },
      { ...UNIT_C, zh: '2026 年准确率达到 95.4%。' },
    ])
    expect(calls).toHaveLength(2)
  })
})

describe('T07 in-flight selection coalescing', () => {
  const INPUT = { text: 'The method works.' }
  const REPLY = '该方法有效。'
  const selectionDeps = (llm: LlmTextPort, overrides: Record<string, unknown> = {}) => ({
    llm,
    model: 'tm-selection',
    scopeId: 'paper-selection',
    sourceIdentity: 'doc-selection',
    timeoutMs: 5000,
    ...overrides,
  })

  it('shares one provider call for identical selections, writes each caller cache, and removes the entry after completion', async () => {
    const { llm, calls } = controlledLlm()
    const cacheA = createMemoryCache()
    const cacheB = createMemoryCache()
    const first = translateSelection(selectionDeps(llm, { cache: cacheA }), INPUT)
    const second = translateSelection(selectionDeps(llm, { cache: cacheB }), INPUT)
    await waitForCalls(calls, 1)
    await Promise.resolve()
    expect(calls).toHaveLength(1)
    expect(calls[0]?.signal?.aborted).toBe(false)
    calls[0]?.resolve(REPLY)
    const [one, two] = await Promise.all([first, second])
    expect(one.translation).toBe(REPLY)
    expect(two.translation).toBe(REPLY)
    expect(one.cached).toBe(false)
    expect(two.cached).toBe(false)
    expect(calls).toHaveLength(1)

    const hitA = await translateSelection(selectionDeps(llm, { cache: cacheA }), INPUT)
    const hitB = await translateSelection(selectionDeps(llm, { cache: cacheB }), INPUT)
    expect(hitA.cached).toBe(true)
    expect(hitB.cached).toBe(true)
    expect(calls).toHaveLength(1)

    const fresh = translateSelection(selectionDeps(llm), INPUT)
    await waitForCalls(calls, 2)
    calls[1]?.resolve(REPLY)
    expect((await fresh).translation).toBe(REPLY)
    expect(calls).toHaveLength(2)
  })

  it('never shares an in-flight selection between two distinct LlmTextPort instances', async () => {
    const firstPort = controlledLlm()
    const secondPort = controlledLlm()
    const first = translateSelection(selectionDeps(firstPort.llm), INPUT)
    const second = translateSelection(selectionDeps(secondPort.llm), INPUT)
    await waitForCalls(firstPort.calls, 1)
    await waitForCalls(secondPort.calls, 1)
    expect(firstPort.calls).toHaveLength(1)
    expect(secondPort.calls).toHaveLength(1)
    expect(firstPort.calls[0]?.signal).not.toBe(secondPort.calls[0]?.signal)

    firstPort.calls[0]?.resolve('方法甲的译文。')
    expect((await first).translation).toBe('方法甲的译文。')
    let secondFinished = false
    const secondFinishedPromise = second.then((value) => {
      secondFinished = true
      return value
    })
    await Promise.resolve()
    expect(secondFinished).toBe(false)
    expect(secondPort.calls).toHaveLength(1)
    secondPort.calls[0]?.resolve('方法乙的译文。')
    expect((await secondFinishedPromise).translation).toBe('方法乙的译文。')
    expect(firstPort.calls).toHaveLength(1)
    expect(secondPort.calls).toHaveLength(1)
  })

  it('cancels only the aborting selection waiter and aborts the provider only on the last waiter', async () => {
    const { llm, calls } = controlledLlm()
    const firstAbort = new AbortController()
    const secondAbort = new AbortController()
    const first = settled(
      translateSelection(selectionDeps(llm, { signal: firstAbort.signal }), INPUT),
    )
    const second = settled(
      translateSelection(selectionDeps(llm, { signal: secondAbort.signal }), INPUT),
    )
    await waitForCalls(calls, 1)
    let secondFinished = false
    void second.then(() => {
      secondFinished = true
    })
    firstAbort.abort()
    const firstOutcome = await first
    expect(firstOutcome.status).toBe('rejected')
    if (firstOutcome.status === 'rejected') {
      expect(firstOutcome.error).toMatchObject({
        code: 'ERR_MODEL_TIMEOUT',
        message: '翻译请求已取消',
      })
    }
    await Promise.resolve()
    expect(secondFinished).toBe(false)
    expect(calls[0]?.signal?.aborted).toBe(false)
    calls[0]?.resolve(REPLY)
    const secondOutcome = await second
    expect(secondOutcome.status).toBe('fulfilled')
    if (secondOutcome.status === 'fulfilled') expect(secondOutcome.value.translation).toBe(REPLY)
    expect(calls).toHaveLength(1)

    const lastAbortA = new AbortController()
    const lastAbortB = new AbortController()
    const lastOne = settled(
      translateSelection(selectionDeps(llm, { signal: lastAbortA.signal }), INPUT),
    )
    const lastTwo = settled(
      translateSelection(selectionDeps(llm, { signal: lastAbortB.signal }), INPUT),
    )
    await waitForCalls(calls, 2)
    lastAbortA.abort()
    lastAbortB.abort()
    const [one, two] = await Promise.all([lastOne, lastTwo])
    expect(one.status).toBe('rejected')
    expect(two.status).toBe('rejected')
    expect(calls[1]?.signal?.aborted).toBe(true)
    const retried = settled(translateSelection(selectionDeps(llm), INPUT))
    await waitForCalls(calls, 3)
    calls[2]?.resolve(REPLY)
    expect((await retried).status).toBe('fulfilled')
  })

  it('applies each selection timeout independently', async () => {
    const { llm, calls } = controlledLlm()
    const short = settled(translateSelection(selectionDeps(llm, { timeoutMs: 25 }), INPUT))
    const long = settled(translateSelection(selectionDeps(llm), INPUT))
    await waitForCalls(calls, 1)
    const shortOutcome = await short
    expect(shortOutcome.status).toBe('rejected')
    if (shortOutcome.status === 'rejected') {
      expect(shortOutcome.error).toMatchObject({
        code: 'ERR_MODEL_TIMEOUT',
        message: '翻译选中文字超过 1 秒没有完成，请重试',
      })
    }
    expect(calls[0]?.signal?.aborted).toBe(false)
    calls[0]?.resolve(REPLY)
    const longOutcome = await long
    expect(longOutcome.status).toBe('fulfilled')
    if (longOutcome.status === 'fulfilled') expect(longOutcome.value.translation).toBe(REPLY)
    expect(calls).toHaveLength(1)
  })

  it('never shares calls across different selection text/paper/document/model/brief/glossary/context keys', async () => {
    const briefA: TranslationBrief = {
      domain: '领域甲',
      focus: '焦点甲',
      terms: [{ source: 'method', target: '方法', policy: 'preferred' }],
    }
    const briefB: TranslationBrief = {
      domain: '领域乙',
      focus: '焦点乙',
      terms: [{ source: 'method', target: '办法', policy: 'preferred' }],
    }
    const glossaryA: LexiconEntry[] = [
      { term: 'bearing', zh: '轴承', oneLine: '支承部件', source: 'domain' },
    ]
    const glossaryB: LexiconEntry[] = [
      { term: 'bearing', zh: '支承', oneLine: '支承部件', source: 'domain' },
    ]
    type Variant = {
      input?: { text: string; context?: string }
      overrides?: Record<string, unknown>
    }
    const base: Variant = { input: INPUT }
    const variants: Array<[string, Variant, Variant]> = [
      [
        'text',
        { input: { text: 'The method works.' } },
        { input: { text: 'Another method is useful.' } },
      ],
      ['scope/paper', { overrides: { scopeId: 'paper-a' } }, { overrides: { scopeId: 'paper-b' } }],
      [
        'document',
        { overrides: { sourceIdentity: 'doc-a' } },
        { overrides: { sourceIdentity: 'doc-b' } },
      ],
      ['model', { overrides: { model: 'tm-a' } }, { overrides: { model: 'tm-b' } }],
      ['brief', { overrides: { brief: briefA } }, { overrides: { brief: briefB } }],
      ['glossary', { overrides: { glossary: glossaryA } }, { overrides: { glossary: glossaryB } }],
      [
        'context',
        { input: { text: INPUT.text, context: 'before alpha' } },
        { input: { text: INPUT.text, context: 'before beta' } },
      ],
    ]
    for (const [label, left, right] of variants) {
      const { llm, calls } = controlledLlm()
      const start = (variant: Variant) =>
        translateSelection(
          selectionDeps(llm, { ...base.overrides, ...variant.overrides }),
          variant.input ?? INPUT,
        )
      const first = settled(start(left))
      const second = settled(start(right))
      await waitForCalls(calls, 2)
      expect(calls, label).toHaveLength(2)
      for (const call of calls) call.resolve(REPLY)
      const [one, two] = await Promise.all([first, second])
      expect(one.status, label).toBe('fulfilled')
      expect(two.status, label).toBe('fulfilled')
    }
  })

  it('invalidates selection cache when same-length glossary entries change a required translation', async () => {
    const glossaryA: LexiconEntry[] = [
      { term: 'bearing', zh: '轴承', oneLine: '支承部件', source: 'domain' },
    ]
    const glossaryB: LexiconEntry[] = [
      { term: 'bearing', zh: '支承', oneLine: '支承部件', source: 'domain' },
    ]
    expect(translationCacheKey('Bearing analysis.', undefined, glossaryA)).not.toBe(
      translationCacheKey('Bearing analysis.', undefined, glossaryB),
    )
    const prompts: string[] = []
    const llm: LlmTextPort = {
      async complete(request) {
        prompts.push(request.user)
        return request.user.includes('支承') ? '支承良好。' : '轴承良好。'
      },
    }
    const cache = createMemoryCache()
    const first = await translateSelection(
      { llm, cache, glossary: glossaryA },
      { text: 'Bearing analysis.' },
    )
    const second = await translateSelection(
      { llm, cache, glossary: glossaryB },
      { text: 'Bearing analysis.' },
    )
    expect(first).toMatchObject({ translation: '轴承良好。', cached: false })
    expect(second).toMatchObject({ translation: '支承良好。', cached: false })
    expect(prompts).toHaveLength(2)
  })

  it('invalidates selection cache when the paper brief terms change even with the same model', async () => {
    const briefA: TranslationBrief = {
      domain: '领域甲',
      focus: '焦点甲',
      terms: [{ source: 'method', target: '方法', policy: 'preferred' }],
    }
    const briefB: TranslationBrief = {
      domain: '领域甲',
      focus: '焦点甲',
      terms: [{ source: 'method', target: '办法', policy: 'preferred' }],
    }
    const prompts: string[] = []
    const llm: LlmTextPort = {
      async complete(request) {
        prompts.push(request.user)
        return '该方法有效。'
      },
    }
    const cache = createMemoryCache()
    const base = { llm, cache, model: 'tm-brief-cache', scopeId: 'paper-brief' }
    const first = await translateSelection({ ...base, brief: briefA }, INPUT)
    const second = await translateSelection({ ...base, brief: briefB }, { text: INPUT.text })
    expect(first.cached).toBe(false)
    expect(second.cached).toBe(false)
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('办法')
  })
})

describe('T07 Host gateway in-flight selection wiring', () => {
  it('coalesces two identical gateway.translate calls and cancels only the aborted caller', async () => {
    const root = tempRoot()
    const starts: Array<{ signal: AbortSignal | undefined; release: () => void }> = []
    const service: DshLlmService = {
      stream(options) {
        let release: () => void = () => undefined
        const gate = new Promise<void>((resolve) => {
          release = resolve
        })
        starts.push({
          signal: options.signal instanceof AbortSignal ? options.signal : undefined,
          release,
        })
        return (async function* () {
          await gate
          yield { type: 'text-delta', text: '该方法有效。' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    }
    const ctx = {
      get(name: string): unknown {
        return name === 'llm' ? service : undefined
      },
      inject() {},
    }
    const gateway = createGateway(ctx, {
      dataRoot: path.join(root, 'data'),
      vaultPath: path.join(root, 'vault'),
      model: 'chat-model',
      translationModel: 'tm-host',
    })
    const firstAbort = new AbortController()
    const secondAbort = new AbortController()
    const first = settled(
      gateway.translate({ text: 'The method works.' }, { signal: firstAbort.signal }),
    )
    const second = settled(
      gateway.translate({ text: 'The method works.' }, { signal: secondAbort.signal }),
    )
    for (let index = 0; index < 100 && starts.length === 0; index += 1) {
      await Promise.resolve()
    }
    await Promise.resolve()
    expect(starts).toHaveLength(1)
    expect(starts[0]?.signal?.aborted).toBe(false)
    firstAbort.abort()
    const firstOutcome = await first
    expect(firstOutcome.status).toBe('rejected')
    if (firstOutcome.status === 'rejected') {
      expect(firstOutcome.error).toMatchObject({
        code: 'ERR_MODEL_TIMEOUT',
        message: '翻译请求已取消',
      })
    }
    expect(starts[0]?.signal?.aborted).toBe(false)
    starts[0]?.release()
    const secondOutcome = await second
    expect(secondOutcome.status).toBe('fulfilled')
    if (secondOutcome.status === 'fulfilled') {
      expect(secondOutcome.value).toMatchObject({ translation: '该方法有效。', cached: false })
    }
    expect(starts).toHaveLength(1)
  })
})
