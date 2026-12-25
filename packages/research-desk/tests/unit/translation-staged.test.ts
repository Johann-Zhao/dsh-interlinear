import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createGateway } from '../../src/host/index'
import type { LlmTextPort, LlmTextRequest } from '../../src/host/llm/port'
import { createRpcHandler, type LibraryGateway } from '../../src/host/rpc'
import {
  repairInlineTranslation,
  translateInlineAttempt,
  translateInlineUnits,
} from '../../src/host/translate/inline'
import { appError } from '../../src/shared/errors'
import { RPC_METHODS } from '../../src/shared/rpc'
import type {
  InlineSourceUnit,
  InlineTranslationAttemptResult,
  InlineTranslationRepairResult,
} from '../../src/shared/translate'

const roots: string[] = []
function tempRoot(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'rd-staged-'))
  roots.push(root)
  return root
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const context = { id: 'staged-paper', title: 'Staged Paper' }
const unit = (
  id: string,
  text: string,
  kind: InlineSourceUnit['kind'] = 'body',
): InlineSourceUnit => ({ id, text, kind })
const good = unit('good', 'The method works.')
const bad = unit('bad', 'Accuracy reaches 95.4% in 2026.')
const BAD_ZH = '准确率明显提高。'
const FIXED_ZH = '2026 年准确率达到 95.4%。'

function cacheEntries(
  root: string,
  id: string,
  page: number,
): Record<string, { zh: string; qualityKey: string; sourceHash: string }> {
  const file = path.join(
    root,
    'Research',
    '.research-desk',
    'translations',
    'paper-quality-v1',
    `${createHash('sha256').update(id).digest('hex').slice(0, 32)}-p${page}.json`,
  )
  if (!existsSync(file)) return {}
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
    entries: Record<string, { zh: string; qualityKey: string; sourceHash: string }>
  }
  return parsed.entries
}

function idsIn(request: LlmTextRequest): string[] {
  return [...request.user.matchAll(/\[\[(b\d+)\]\]/g)].flatMap((match) => {
    const id = match[1]
    return id === undefined ? [] : [id]
  })
}

function fakeLlm(
  handler: (
    request: LlmTextRequest,
    index: number,
    signal?: AbortSignal,
  ) => string | Promise<string>,
): LlmTextPort & { requests: LlmTextRequest[] } {
  const requests: LlmTextRequest[] = []
  return {
    requests,
    async complete(request, signal) {
      requests.push(request)
      return await handler(request, requests.length, signal)
    },
  }
}

function only<T>(items: readonly T[]): T {
  const item = items[0]
  if (item === undefined) throw new Error('expected one item')
  return item
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index]
  if (item === undefined) throw new Error(`missing item at ${index}`)
  return item
}

function tokenOf(attempt: { repairToken?: string }): string {
  if (attempt.repairToken === undefined) throw new Error('expected a repair token')
  return attempt.repairToken
}

describe('staged page translation: first pass publishes accepted blocks', () => {
  it('returns and persists passing blocks before repair, then repairs only the failed block once', async () => {
    const root = tempRoot()
    const llm = fakeLlm((_request, index) =>
      index === 1
        ? JSON.stringify({ b1: '该方法有效。', b2: BAD_ZH })
        : JSON.stringify({ b1: FIXED_ZH }),
    )
    const attempt = await translateInlineAttempt(root, context, 3, [good, bad], {
      llm,
      model: 'quality-model',
    })
    expect(attempt.units).toEqual([{ ...good, zh: '该方法有效。' }])
    expect(attempt.missingIds).toEqual(['bad'])
    expect(attempt.cached).toBe(false)
    expect(attempt.rejected).toHaveLength(1)
    const rejected = only(attempt.rejected)
    expect(rejected.id).toBe('bad')
    expect(rejected.attempts).toBe(1)
    expect(rejected.issues.length).toBeGreaterThanOrEqual(2)
    expect(rejected.issues.every((issue) => issue.code === 'missing_number')).toBe(true)
    expect(JSON.stringify(rejected)).not.toContain('Accuracy reaches')
    expect(JSON.stringify(rejected)).not.toContain(BAD_ZH)
    expect(JSON.stringify(rejected)).not.toContain(FIXED_ZH)
    expect(attempt.repairToken).toMatch(/^[0-9a-f-]{36}$/)
    for (const sensitive of ['Accuracy reaches', BAD_ZH, '该方法有效']) {
      expect(attempt.repairToken).not.toContain(sensitive)
    }
    expect(llm.requests).toHaveLength(1)

    const beforeRepair = cacheEntries(root, context.id, 3)
    expect(Object.keys(beforeRepair)).toEqual(['good'])
    expect(beforeRepair.good?.zh).toBe('该方法有效。')
    expect(beforeRepair.bad).toBeUndefined()

    const repaired = await repairInlineTranslation(tokenOf(attempt), {
      vaultRoot: root,
      id: context.id,
      page: 3,
      model: 'quality-model',
    })
    expect(llm.requests).toHaveLength(2)
    const repairRequest = at(llm.requests, 1)
    expect(idsIn(repairRequest)).toEqual(['b1'])
    expect(repairRequest.user).toContain('Accuracy reaches 95.4% in 2026.')
    expect(repairRequest.user).not.toContain('The method works.')
    expect(repairRequest.user).toContain('上次译文的具体问题')
    expect(repairRequest.user).toContain('关键数字')
    expect(repaired.units).toEqual([{ ...bad, zh: FIXED_ZH }])
    expect(repaired.missingIds).toEqual([])
    expect(repaired.rejected).toEqual([])
    expect(repaired.error).toBeUndefined()

    const afterRepair = cacheEntries(root, context.id, 3)
    expect(Object.keys(afterRepair).sort()).toEqual(['bad', 'good'])
    expect(afterRepair.good?.zh).toBe('该方法有效。')
    expect(afterRepair.bad?.zh).toBe(FIXED_ZH)

    await expect(
      repairInlineTranslation(tokenOf(attempt), {
        vaultRoot: root,
        id: context.id,
        page: 3,
        model: 'quality-model',
      }),
    ).rejects.toMatchObject({ code: 'ERR_NOT_FOUND' })
    expect(llm.requests).toHaveLength(2)
    expect(Object.keys(cacheEntries(root, context.id, 3)).sort()).toEqual(['bad', 'good'])
  })

  it('keeps accepted cache visible while repair is pending and after repair still fails', async () => {
    const root = tempRoot()
    let release: (() => void) | undefined
    let started: (() => void) | undefined
    const repairStarted = new Promise<void>((resolve) => {
      started = resolve
    })
    const llm = fakeLlm(async (_request, index) => {
      if (index === 1) return JSON.stringify({ b1: '该方法有效。', b2: BAD_ZH })
      started?.()
      await new Promise<void>((resolve) => {
        release = resolve
      })
      return JSON.stringify({ b1: BAD_ZH })
    })
    const attempt = await translateInlineAttempt(root, context, 5, [good, bad], { llm })
    const pending = repairInlineTranslation(tokenOf(attempt), {
      vaultRoot: root,
      id: context.id,
      page: 5,
    })
    await repairStarted
    expect(Object.keys(cacheEntries(root, context.id, 5))).toEqual(['good'])
    expect(attempt.units.map((item) => item.id)).toEqual(['good'])
    release?.()
    const repaired = await pending
    expect(repaired.units).toEqual([])
    expect(repaired.missingIds).toEqual(['bad'])
    expect(repaired.rejected).toHaveLength(1)
    expect(repaired.rejected[0]?.id).toBe('bad')
    expect(repaired.rejected[0]?.attempts).toBe(2)
    expect(repaired.rejected[0]?.issues.some((issue) => issue.code === 'missing_number')).toBe(true)
    expect(repaired.error).toBeUndefined()
    const after = cacheEntries(root, context.id, 5)
    expect(Object.keys(after)).toEqual(['good'])
    expect(after.good?.zh).toBe('该方法有效。')

    await expect(
      repairInlineTranslation(tokenOf(attempt), {
        vaultRoot: root,
        id: context.id,
        page: 5,
      }),
    ).rejects.toMatchObject({ code: 'ERR_NOT_FOUND' })
    expect(Object.keys(cacheEntries(root, context.id, 5))).toEqual(['good'])
  })

  it('returns rejected/missing on repair timeout without throwing or deleting accepted cache', async () => {
    const root = tempRoot()
    const llm = fakeLlm((_request, index, signal) => {
      if (index === 1) return JSON.stringify({ b1: '该方法有效。', b2: BAD_ZH })
      return new Promise<string>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), {
          once: true,
        })
      })
    })
    const attempt = await translateInlineAttempt(root, context, 6, [good, bad], {
      llm,
      timeoutMs: 30,
    })
    expect(attempt.repairToken).toBeDefined()
    const repaired = await repairInlineTranslation(tokenOf(attempt), {
      vaultRoot: root,
      id: context.id,
      page: 6,
    })
    expect(repaired.units).toEqual([])
    expect(repaired.missingIds).toEqual(['bad'])
    expect(repaired.rejected[0]?.id).toBe('bad')
    expect(repaired.error?.code).toBe('ERR_MODEL_TIMEOUT')
    expect(repaired.error?.message).not.toContain('Accuracy')
    expect(Object.keys(cacheEntries(root, context.id, 6))).toEqual(['good'])
    await expect(
      repairInlineTranslation(tokenOf(attempt), {
        vaultRoot: root,
        id: context.id,
        page: 6,
      }),
    ).rejects.toMatchObject({ code: 'ERR_NOT_FOUND' })
    expect(Object.keys(cacheEntries(root, context.id, 6))).toEqual(['good'])
  })

  it('returns a cancelled repair without throwing or deleting accepted cache', async () => {
    const root = tempRoot()
    const llm = fakeLlm((_request, index) =>
      index === 1
        ? JSON.stringify({ b1: '该方法有效。', b2: BAD_ZH })
        : JSON.stringify({ b1: FIXED_ZH }),
    )
    const attempt = await translateInlineAttempt(root, context, 7, [good, bad], { llm })
    const controller = new AbortController()
    controller.abort()
    const repaired = await repairInlineTranslation(tokenOf(attempt), {
      vaultRoot: root,
      id: context.id,
      page: 7,
      signal: controller.signal,
    })
    expect(llm.requests).toHaveLength(1)
    expect(repaired.units).toEqual([])
    expect(repaired.missingIds).toEqual(['bad'])
    expect(repaired.error?.code).toBe('ERR_MODEL_TIMEOUT')
    expect(repaired.error?.message).toContain('取消')
    expect(repaired.rejected[0]?.attempts).toBe(1)
    expect(Object.keys(cacheEntries(root, context.id, 7))).toEqual(['good'])
  })
})

describe('repair token binding', () => {
  it('rejects cross-paper/page/model/vault bindings without consuming the rightful token', async () => {
    const root = tempRoot()
    const otherRoot = tempRoot()
    const llm = fakeLlm((_request, index) =>
      index === 1 ? JSON.stringify({ b1: BAD_ZH }) : JSON.stringify({ b1: FIXED_ZH }),
    )
    const attempt = await translateInlineAttempt(root, context, 8, [bad], {
      llm,
      model: 'quality-model',
    })
    const token = tokenOf(attempt)
    for (const binding of [
      { id: 'other-paper' },
      { page: 9 },
      { model: 'other-model' },
      { vaultRoot: otherRoot },
    ]) {
      await expect(
        repairInlineTranslation(token, {
          vaultRoot: root,
          id: context.id,
          page: 8,
          model: 'quality-model',
          ...binding,
        }),
      ).rejects.toMatchObject({ code: 'ERR_VALIDATION' })
    }
    expect(llm.requests).toHaveLength(1)
    const repaired = await repairInlineTranslation(token, {
      vaultRoot: root,
      id: context.id,
      page: 8,
      model: 'quality-model',
    })
    expect(repaired.units.map((item) => item.id)).toEqual(['bad'])
    expect(llm.requests).toHaveLength(2)
  })

  it('rejects expired tokens and keeps already accepted cache', async () => {
    const root = tempRoot()
    let clock = 1000
    const llm = fakeLlm((_request, index) =>
      index === 1
        ? JSON.stringify({ b1: '该方法有效。', b2: BAD_ZH })
        : JSON.stringify({ b1: FIXED_ZH }),
    )
    const attempt = await translateInlineAttempt(root, context, 9, [good, bad], {
      llm,
      repairTtlMs: 500,
      now: () => clock,
    })
    expect(attempt.repairToken).toBeDefined()
    clock += 500
    await expect(
      repairInlineTranslation(tokenOf(attempt), {
        vaultRoot: root,
        id: context.id,
        page: 9,
        now: () => clock,
      }),
    ).rejects.toMatchObject({ code: 'ERR_NOT_FOUND' })
    expect(llm.requests).toHaveLength(1)
    expect(Object.keys(cacheEntries(root, context.id, 9))).toEqual(['good'])
  })
})

describe('first-pass error and rejection handling', () => {
  it('returns accepted blocks from earlier batches when a later batch times out', async () => {
    const root = tempRoot()
    const llm = fakeLlm((_request, index, signal) => {
      if (index === 1) return JSON.stringify({ b1: '第一段已译' })
      return new Promise<string>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), {
          once: true,
        })
      })
    })
    const units = [
      unit('a', `A ${'x'.repeat(260)}`),
      unit('b', `B ${'y'.repeat(440)}`),
      unit('c', `C ${'z'.repeat(440)}`),
    ]
    const attempt = await translateInlineAttempt(root, context, 10, units, {
      llm,
      maxBatchChars: 400,
      timeoutMs: 30,
    })
    expect(attempt.units.map((item) => item.id)).toEqual(['a'])
    expect(attempt.missingIds).toEqual(['b', 'c'])
    expect(attempt.rejected).toEqual([])
    expect(attempt.repairToken).toBeUndefined()
    expect(attempt.error).toMatchObject({ code: 'ERR_MODEL_TIMEOUT' })
    expect(attempt.error?.message).toContain('没有完成')
    expect(attempt.error?.message).toContain('已返回成功的段落')
    expect(llm.requests).toHaveLength(2)
    expect(Object.keys(cacheEntries(root, context.id, 10))).toEqual(['a'])
  })

  it('summarises a later batch failure without leaking raw provider text', async () => {
    const root = tempRoot()
    const secret = 'SECRET-RAW-PROVIDER-TEXT-with-prompt-and-answer'
    const llm = fakeLlm((_request, index) => {
      if (index === 1) return JSON.stringify({ b1: '第一段已译' })
      throw new Error(secret)
    })
    const attempt = await translateInlineAttempt(root, context, 13, [good, bad], {
      llm,
      maxBatchUnits: 1,
    })
    expect(attempt.units.map((item) => item.id)).toEqual(['good'])
    expect(attempt.missingIds).toEqual(['bad'])
    expect(attempt.rejected).toEqual([])
    expect(attempt.repairToken).toBeUndefined()
    expect(attempt.pendingIds).toBeUndefined()
    expect(attempt.error).toEqual({
      code: 'ERR_INTERNAL',
      message: '翻译调用失败，已保留通过的段落。',
    })
    expect(JSON.stringify(attempt)).not.toContain(secret)
    expect(JSON.stringify(attempt.error)).not.toContain('SECRET')
  })

  it('summarises a later unavailable-model AppError safely', async () => {
    const root = tempRoot()
    const llm = fakeLlm((_request, index) => {
      if (index === 1) return JSON.stringify({ b1: '第一段已译' })
      throw appError('ERR_MODEL_UNAVAILABLE', '敏感内部提示：密钥、提示词和回答正文都不应外泄')
    })
    const attempt = await translateInlineAttempt(root, context, 14, [good, bad], {
      llm,
      maxBatchUnits: 1,
    })
    expect(attempt.units.map((item) => item.id)).toEqual(['good'])
    expect(attempt.missingIds).toEqual(['bad'])
    expect(attempt.error).toEqual({
      code: 'ERR_MODEL_UNAVAILABLE',
      message: '翻译模型尚不可用，已保留通过的段落。',
    })
    expect(JSON.stringify(attempt)).not.toContain('敏感内部提示')
  })

  it('throws the original first-pass error when no block passed', async () => {
    const root = tempRoot()
    const timeoutLlm = fakeLlm(
      (_request, _index, signal) =>
        new Promise<string>((_resolve, reject) => {
          signal?.addEventListener(
            'abort',
            () => reject(new DOMException('aborted', 'AbortError')),
            { once: true },
          )
        }),
    )
    await expect(
      translateInlineAttempt(root, context, 11, [bad], { llm: timeoutLlm, timeoutMs: 25 }),
    ).rejects.toMatchObject({ code: 'ERR_MODEL_TIMEOUT' })
    expect(Object.keys(cacheEntries(root, context.id, 11))).toEqual([])

    const failing = fakeLlm(() => {
      throw new Error('上游模型错误')
    })
    await expect(
      translateInlineAttempt(root, context, 11, [bad], { llm: failing }),
    ).rejects.toThrow('上游模型错误')
    expect(Object.keys(cacheEntries(root, context.id, 11))).toEqual([])
  })

  it('returns rejected blocks and a token instead of throwing when all first-pass candidates fail checks', async () => {
    const root = tempRoot()
    const llm = fakeLlm((_request, index) =>
      index === 1 ? JSON.stringify({ b1: BAD_ZH }) : JSON.stringify({ b1: FIXED_ZH }),
    )
    const attempt = await translateInlineAttempt(root, context, 12, [bad], { llm })
    expect(attempt.units).toEqual([])
    expect(attempt.missingIds).toEqual(['bad'])
    expect(attempt.rejected).toHaveLength(1)
    expect(attempt.repairToken).toBeDefined()
    expect(attempt.error).toBeUndefined()
    expect(Object.keys(cacheEntries(root, context.id, 12))).toEqual([])
    const repaired = await repairInlineTranslation(tokenOf(attempt), {
      vaultRoot: root,
      id: context.id,
      page: 12,
    })
    expect(repaired.units).toEqual([{ ...bad, zh: FIXED_ZH }])
    expect(Object.keys(cacheEntries(root, context.id, 12))).toEqual(['bad'])
  })
})

describe('legacy translateInlineUnits remains a staged composition', () => {
  it('returns the same accepted set after repairing only the failed block', async () => {
    const root = tempRoot()
    const llm = fakeLlm((_request, index) =>
      index === 1
        ? JSON.stringify({ b1: '该方法有效。', b2: BAD_ZH })
        : JSON.stringify({ b1: FIXED_ZH }),
    )
    const result = await translateInlineUnits(root, context, 13, [good, bad], {
      llm,
      model: 'quality-model',
    })
    expect(result).toEqual({
      page: 13,
      units: [
        { ...good, zh: '该方法有效。' },
        { ...bad, zh: FIXED_ZH },
      ],
      missingIds: [],
      cached: false,
    })
    expect(result).not.toHaveProperty('rejected')
    expect(result).not.toHaveProperty('repairToken')
    expect(llm.requests).toHaveLength(2)
    expect(idsIn(at(llm.requests, 1))).toEqual(['b1'])
    const cached = await translateInlineUnits(root, context, 13, [good, bad], {
      llm,
      model: 'quality-model',
    })
    expect(cached).toEqual({
      page: 13,
      units: [
        { ...good, zh: '该方法有效。' },
        { ...bad, zh: FIXED_ZH },
      ],
      missingIds: [],
      cached: true,
    })
    expect(llm.requests).toHaveLength(2)
  })

  it('keeps legacy recovery when the first malformed response is followed by valid JSON', async () => {
    const root = tempRoot()
    const llm = fakeLlm((_request, index) =>
      index === 1 ? '这不是 JSON' : JSON.stringify({ b1: '该方法有效。' }),
    )
    const result = await translateInlineUnits(root, context, 14, [good], { llm })
    expect(result.units).toEqual([{ ...good, zh: '该方法有效。' }])
    expect(llm.requests).toHaveLength(2)
  })
})

describe('staged translation RPC contract', () => {
  const signal = new AbortController().signal

  it('registers the new endpoints', () => {
    expect(RPC_METHODS).toContain('translate.attempt')
    expect(RPC_METHODS).toContain('translate.repair')
  })

  it('forwards attempt params, repair token and the handler AbortSignal', async () => {
    const seenAttempt: Array<{
      id: string
      request: Record<string, unknown>
      options?: { signal?: AbortSignal }
    }> = []
    const seenRepair: unknown[] = []
    const attemptResult: InlineTranslationAttemptResult = {
      page: 2,
      units: [],
      missingIds: ['u1'],
      cached: false,
      rejected: [
        { id: 'u1', issues: [{ code: 'missing_number', message: '缺少数值' }], attempts: 1 },
      ],
      repairToken: 'opaque-token',
    }
    const repairResult: InlineTranslationRepairResult = {
      id: 'paper-one',
      page: 2,
      units: [],
      missingIds: ['u1'],
      cached: false,
      rejected: [
        { id: 'u1', issues: [{ code: 'missing_number', message: '缺少数值' }], attempts: 2 },
      ],
    }
    const fake = {
      translateInlineAttempt: async (
        id: string,
        request: unknown,
        options?: { signal?: AbortSignal },
      ) => {
        seenAttempt.push({
          id,
          request: request as Record<string, unknown>,
          ...(options === undefined ? {} : { options }),
        })
        return attemptResult
      },
      translateInlineRepair: async (request: unknown, options?: { signal?: AbortSignal }) => {
        seenRepair.push({ request, options })
        return repairResult
      },
    } as unknown as LibraryGateway
    const rpc = createRpcHandler({
      version: 'test',
      dataRoot: 'C:/tmp',
      model: 'default',
      library: fake,
    })
    const request = {
      id: 'paper-one',
      page: 2,
      extractionVersion: 'bilingual-v2',
      units: [{ id: 'u1', text: 'Accuracy reaches 95.4%.', kind: 'body' }],
      context: { section: '3 Method', before: ['Previous.'] },
      force: true,
    }
    const attempt = await rpc('translate.attempt', request, signal)
    expect(attempt).toEqual({ ok: true, value: attemptResult })
    expect(seenAttempt).toHaveLength(1)
    const call = seenAttempt[0] as {
      id: string
      request: Record<string, unknown>
      options: { signal?: AbortSignal }
    }
    expect(call.id).toBe('paper-one')
    expect(call.request).toMatchObject({
      id: 'paper-one',
      page: 2,
      extractionVersion: 'bilingual-v2',
      force: true,
      units: request.units,
      context: { section: '3 Method', before: ['Previous.'] },
    })
    expect(call.options.signal).toBe(signal)
    expect(call.request).not.toHaveProperty('acceptDeferredPartial')

    // Only an explicit true opt-in is retained; missing/other values keep the
    // legacy request shape while the connection signal still passes through.
    const optedIn = await rpc(
      'translate.attempt',
      { ...request, acceptDeferredPartial: true },
      signal,
    )
    expect(optedIn).toEqual({ ok: true, value: attemptResult })
    expect(seenAttempt[1]).toMatchObject({
      id: 'paper-one',
      request: { acceptDeferredPartial: true },
      options: { signal },
    })
    const nonBoolean = await rpc(
      'translate.attempt',
      { ...request, acceptDeferredPartial: 'yes' },
      signal,
    )
    expect(nonBoolean).toEqual({ ok: true, value: attemptResult })
    expect(seenAttempt[2]?.request).not.toHaveProperty('acceptDeferredPartial')
    expect(seenAttempt[2]?.options?.signal).toBe(signal)

    const repair = await rpc(
      'translate.repair',
      { repairToken: 'opaque-token', id: 'paper-one', page: 2 },
      signal,
    )
    expect(repair).toEqual({ ok: true, value: repairResult })
    expect(seenRepair).toEqual([
      {
        request: { repairToken: 'opaque-token', id: 'paper-one', page: 2 },
        options: { signal },
      },
    ])
    await rpc('translate.repair', { repairToken: 'only-token' }, signal)
    expect(seenRepair[1]).toEqual({
      request: { repairToken: 'only-token' },
      options: { signal },
    })
  })

  it('validates staged translation parameters and missing gateway support', async () => {
    const fake = {} as unknown as LibraryGateway
    const rpc = createRpcHandler({
      version: 'test',
      dataRoot: 'C:/tmp',
      model: 'default',
      library: fake,
    })
    const requestUnit = { id: 'u1', text: 'Text here.', kind: 'body' }
    const base = { id: 'paper-one', page: 1, extractionVersion: 'v1', units: [requestUnit] }
    const invalidPage = await rpc('translate.attempt', { ...base, page: 0 }, signal)
    expect(invalidPage).toEqual(
      expect.objectContaining({
        ok: false,
        error: expect.objectContaining({ code: 'ERR_VALIDATION' }),
      }),
    )
    const invalidKind = await rpc(
      'translate.attempt',
      { ...base, units: [{ ...requestUnit, kind: 'image' }] },
      signal,
    )
    expect(invalidKind).toEqual(
      expect.objectContaining({
        ok: false,
        error: expect.objectContaining({ code: 'ERR_VALIDATION' }),
      }),
    )
    const missingToken = await rpc('translate.repair', {}, signal)
    expect(missingToken).toEqual(
      expect.objectContaining({
        ok: false,
        error: expect.objectContaining({ code: 'ERR_VALIDATION' }),
      }),
    )
    const longToken = await rpc('translate.repair', { repairToken: 'x'.repeat(201) }, signal)
    expect(longToken).toEqual(
      expect.objectContaining({
        ok: false,
        error: expect.objectContaining({ code: 'ERR_VALIDATION' }),
      }),
    )
    const badPage = await rpc('translate.repair', { repairToken: 'tok', page: 0 }, signal)
    expect(badPage).toEqual(
      expect.objectContaining({
        ok: false,
        error: expect.objectContaining({ code: 'ERR_VALIDATION' }),
      }),
    )
    const unavailable = await rpc('translate.attempt', base, signal)
    expect(unavailable).toEqual(
      expect.objectContaining({
        ok: false,
        error: expect.objectContaining({ code: 'ERR_NOT_FOUND' }),
      }),
    )
    const unavailableRepair = await rpc('translate.repair', { repairToken: 'tok' }, signal)
    expect(unavailableRepair).toEqual(
      expect.objectContaining({
        ok: false,
        error: expect.objectContaining({ code: 'ERR_NOT_FOUND' }),
      }),
    )
  })
})

describe('host gateway repair wiring', () => {
  it('redeems a staged token through createGateway and enforces paper/page binding', async () => {
    const root = tempRoot()
    const vault = path.resolve(path.join(root, 'vault'))
    mkdirSync(vault, { recursive: true })
    const dataRoot = path.join(root, 'data')
    const llm = fakeLlm((_request, index) =>
      index === 1
        ? JSON.stringify({ b1: '该方法有效。', b2: BAD_ZH })
        : JSON.stringify({ b1: FIXED_ZH }),
    )
    const attempt = await translateInlineAttempt(
      vault,
      { id: 'wire-paper', title: 'Wire Paper' },
      4,
      [good, bad],
      { llm, model: 'deepseek-flash' },
    )
    const gateway = createGateway(
      {
        get(): unknown {
          return undefined
        },
        inject() {},
      },
      {
        dataRoot,
        vaultPath: vault,
        model: 'deepseek-flash',
        translationModel: 'deepseek-flash',
      },
    )
    await expect(
      gateway.translateInlineRepair({
        repairToken: tokenOf(attempt),
        id: 'other-paper',
        page: 4,
      }),
    ).rejects.toMatchObject({ code: 'ERR_VALIDATION' })
    const repaired = await gateway.translateInlineRepair({
      repairToken: tokenOf(attempt),
      id: 'wire-paper',
      page: 4,
    })
    expect(repaired.units).toEqual([{ ...bad, zh: FIXED_ZH }])
    expect(Object.keys(cacheEntries(vault, 'wire-paper', 4)).sort()).toEqual(['bad', 'good'])
    expect(llm.requests).toHaveLength(2)
  })
})

describe('T07 deferred partial inside one page cache', () => {
  const cachedUnit = unit('a', 'The method works.')
  const missingUnit = unit('b', 'A second paragraph appears.')

  it('returns cached blocks with pendingIds without a model call, then generates only the missing block once', async () => {
    const root = tempRoot()
    const warmer = fakeLlm(() => JSON.stringify({ b1: '该方法有效。' }))
    const seeded = await translateInlineAttempt(root, context, 21, [cachedUnit], {
      llm: warmer,
      model: 'quality-model',
    })
    expect(seeded.units).toEqual([{ ...cachedUnit, zh: '该方法有效。' }])
    expect(warmer.requests).toHaveLength(1)

    const forbidden = fakeLlm(() => {
      throw new Error('the deferred partial must not call the model')
    })
    const deferred = await translateInlineAttempt(root, context, 21, [cachedUnit, missingUnit], {
      llm: forbidden,
      model: 'quality-model',
      deferPartial: true,
    })
    expect(deferred).toMatchObject({
      cached: true,
      missingIds: ['b'],
      pendingIds: ['b'],
      rejected: [],
    })
    expect(deferred.units).toEqual([{ ...cachedUnit, zh: '该方法有效。' }])
    expect(forbidden.requests).toHaveLength(0)
    expect(Object.keys(cacheEntries(root, context.id, 21))).toEqual(['a'])

    // Follow-up carries only the pending block and generates exactly that block.
    const later = fakeLlm(() => JSON.stringify({ b1: '第二段已译。' }))
    const resumed = await translateInlineAttempt(root, context, 21, [missingUnit], {
      llm: later,
      model: 'quality-model',
    })
    expect(resumed).toMatchObject({ cached: false, missingIds: [], rejected: [] })
    expect(resumed.pendingIds).toBeUndefined()
    expect(resumed.units).toEqual([{ ...missingUnit, zh: '第二段已译。' }])
    expect(later.requests).toHaveLength(1)
    expect(idsIn(at(later.requests, 0))).toEqual(['b1'])
    expect(Object.keys(cacheEntries(root, context.id, 21)).sort()).toEqual(['a', 'b'])

    // A complete request now serves both accepted blocks with zero model work.
    const full = fakeLlm(() => {
      throw new Error('a full cache hit must not call the model')
    })
    const complete = await translateInlineAttempt(root, context, 21, [cachedUnit, missingUnit], {
      llm: full,
      model: 'quality-model',
    })
    expect(complete).toMatchObject({ cached: true, missingIds: [], rejected: [] })
    expect(complete.pendingIds).toBeUndefined()
    expect(complete.units).toEqual([
      { ...cachedUnit, zh: '该方法有效。' },
      { ...missingUnit, zh: '第二段已译。' },
    ])
    expect(full.requests).toHaveLength(0)
  })

  it('keeps the default internal attempt settled when a legacy partial hit has no opt-in', async () => {
    const root = tempRoot()
    const seeded = await translateInlineAttempt(root, context, 24, [cachedUnit], {
      llm: fakeLlm(() => JSON.stringify({ b1: '该方法有效。' })),
      model: 'quality-model',
    })
    expect(seeded.units).toHaveLength(1)

    const llm = fakeLlm(() => JSON.stringify({ b1: '第二段已译。' }))
    const settled = await translateInlineAttempt(root, context, 24, [cachedUnit, missingUnit], {
      llm,
      model: 'quality-model',
    })
    expect(settled).toMatchObject({ cached: false, missingIds: [], rejected: [] })
    expect(settled.pendingIds).toBeUndefined()
    expect(settled.units).toEqual([
      { ...cachedUnit, zh: '该方法有效。' },
      { ...missingUnit, zh: '第二段已译。' },
    ])
    expect(llm.requests).toHaveLength(1)
    expect(idsIn(at(llm.requests, 0))).toEqual(['b1'])
  })

  it('keeps legacy translateInlineUnits settled when the cache has a partial hit', async () => {
    const root = tempRoot()
    const seeded = await translateInlineAttempt(root, context, 22, [cachedUnit], {
      llm: fakeLlm(() => JSON.stringify({ b1: '该方法有效。' })),
      model: 'quality-model',
    })
    expect(seeded.units).toHaveLength(1)

    const llm = fakeLlm(() => JSON.stringify({ b1: '第二段已译。' }))
    const result = await translateInlineUnits(root, context, 22, [cachedUnit, missingUnit], {
      llm,
      model: 'quality-model',
    })
    expect(result.units).toEqual([
      { ...cachedUnit, zh: '该方法有效。' },
      { ...missingUnit, zh: '第二段已译。' },
    ])
    expect(result.missingIds).toEqual([])
    expect(result.pendingIds).toBeUndefined()
    expect(llm.requests).toHaveLength(1)
    expect(idsIn(at(llm.requests, 0))).toEqual(['b1'])
  })

  it('reports model unavailability for cached blocks that still have missing work', async () => {
    const root = tempRoot()
    const seeded = await translateInlineAttempt(root, context, 23, [cachedUnit], {
      llm: fakeLlm(() => JSON.stringify({ b1: '该方法有效。' })),
      model: 'quality-model',
    })
    expect(seeded.units).toHaveLength(1)

    const partial = await translateInlineAttempt(root, context, 23, [cachedUnit, missingUnit], {
      model: 'quality-model',
      deferPartial: false,
    })
    expect(partial.units).toEqual([{ ...cachedUnit, zh: '该方法有效。' }])
    expect(partial.missingIds).toEqual(['b'])
    expect(partial.pendingIds).toBeUndefined()
    expect(partial.repairToken).toBeUndefined()
    expect(partial.error).toEqual({
      code: 'ERR_MODEL_UNAVAILABLE',
      message: '翻译模型尚不可用，已保留通过的段落。',
    })
    expect(Object.keys(cacheEntries(root, context.id, 23))).toEqual(['a'])
  })
})
