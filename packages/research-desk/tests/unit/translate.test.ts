import { describe, expect, it } from 'vitest'
import { DEFAULT_PHM_GLOSSARY } from '../../src/host/content/phm-glossary'
import type { LlmTextPort } from '../../src/host/llm/port'
import {
  createMemoryCache,
  splitSentences,
  translateSelection,
  translationCacheKey,
} from '../../src/host/translate/service'

function fakeLlm(reply: (user: string) => string): LlmTextPort & { calls: string[] } {
  const llm = {
    calls: [] as string[],
    async complete(request: { user: string }) {
      llm.calls.push(request.user)
      return reply(request.user)
    },
  }
  return llm
}

describe('splitSentences', () => {
  it('packs sentences under the limit', () => {
    const text = 'First sentence. Second sentence. Third sentence.'
    const chunks = splitSentences(text, 30)
    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(31)
  })

  it('hard-splits an oversized single sentence', () => {
    const chunks = splitSentences('x'.repeat(25), 10)
    expect(chunks).toHaveLength(3)
    expect(chunks.every((chunk) => chunk.length <= 10)).toBe(true)
  })

  it('keeps short text in one chunk', () => {
    expect(splitSentences('One sentence.', 1200)).toEqual(['One sentence.'])
  })
})

describe('translateSelection', () => {
  it('returns a compliant translation using the required terms', async () => {
    const llm = fakeLlm(() => '包络谱是分析剩余使用寿命的常用方法。')
    const result = await translateSelection(
      { llm, glossary: DEFAULT_PHM_GLOSSARY },
      { text: 'Envelope spectrum is commonly used for remaining useful life analysis.' },
    )
    expect(result.cached).toBe(false)
    expect(result.glossaryViolations).toEqual([])
    expect(result.termsUsed).toEqual(['remaining useful life', 'envelope spectrum'])
    expect(result.translation).toContain('包络谱')
    expect(llm.calls).toHaveLength(1)
  })

  it('serves the second identical request from cache', async () => {
    const llm = fakeLlm(() => '包络谱。')
    const cache = createMemoryCache()
    const input = { text: 'Envelope spectrum.', context: 'section 3' }
    await translateSelection({ llm, cache }, input)
    const second = await translateSelection({ llm, cache }, input)
    expect(second.cached).toBe(true)
    expect(llm.calls).toHaveLength(1)
  })

  it('retries once when a required term is missing, then reports the violation', async () => {
    const llm = fakeLlm(() => '这是一个分析方法。')
    const result = await translateSelection(
      { llm, glossary: DEFAULT_PHM_GLOSSARY },
      { text: 'Envelope spectrum analysis.' },
    )
    expect(result.glossaryViolations).toContain('envelope spectrum')
    expect(llm.calls).toHaveLength(2)
    expect(llm.calls[1]).toContain('envelope spectrum')
    expect(llm.calls[1]).toContain('包络谱')
    expect(result.qualityIssues?.some((issue) => issue.code === 'missing_strict_term')).toBe(true)
  })

  it('uses a stricter prompt on the retry', async () => {
    let attempt = 0
    const llm = fakeLlm(() => {
      attempt += 1
      return attempt === 1 ? '方法很好。' : '包络谱方法很好。'
    })
    const result = await translateSelection(
      { llm, glossary: DEFAULT_PHM_GLOSSARY },
      { text: 'Envelope spectrum method is good.' },
    )
    expect(result.glossaryViolations).toEqual([])
    expect(llm.calls).toHaveLength(2)
  })

  it('chunks long selections into several model calls', async () => {
    const llm = fakeLlm(() => '译文。')
    const text = Array.from(
      { length: 6 },
      (_, index) => `Sentence number ${index + 1} about bearings.`,
    ).join(' ')
    const result = await translateSelection({ llm, chunkChars: 40 }, { text })
    expect(result.chunks).toBeGreaterThan(1)
    expect(llm.calls.length).toBe(result.chunks)
  })

  it('rejects empty selections', async () => {
    const llm = fakeLlm(() => '')
    await expect(translateSelection({ llm }, { text: '   ' })).rejects.toMatchObject({
      code: 'ERR_VALIDATION',
    })
  })

  it('times out a hanging selection call with a structured error', async () => {
    let seen: AbortSignal | undefined
    const llm: LlmTextPort = {
      complete: (_request, signal) => {
        seen = signal
        return new Promise<string>(() => {})
      },
    }
    await expect(
      translateSelection({ llm, timeoutMs: 25 }, { text: 'A hanging selection sentence.' }),
    ).rejects.toMatchObject({
      code: 'ERR_MODEL_TIMEOUT',
      message: '翻译选中文字超过 1 秒没有完成，请重试',
    })
    expect(seen?.aborted).toBe(true)
  })

  it('aborts the model call when the connection signal cancels the selection', async () => {
    const controller = new AbortController()
    let seen: AbortSignal | undefined
    let calls = 0
    const llm: LlmTextPort = {
      complete: (_request, signal) => {
        calls += 1
        seen = signal
        return new Promise<string>((_resolve, reject) => {
          signal?.addEventListener(
            'abort',
            () => reject(new DOMException('aborted', 'AbortError')),
            { once: true },
          )
        })
      },
    }
    const pending = translateSelection(
      { llm, signal: controller.signal, timeoutMs: 5_000 },
      { text: 'This selection is cancelled.' },
    )
    controller.abort()
    await expect(pending).rejects.toMatchObject({
      code: 'ERR_MODEL_TIMEOUT',
      message: '翻译请求已取消',
    })
    expect(calls).toBe(1)
    expect(seen?.aborted).toBe(true)
  })

  it('does not call the model when the selection starts already cancelled', async () => {
    const controller = new AbortController()
    controller.abort()
    let calls = 0
    const llm: LlmTextPort = {
      complete: async () => {
        calls += 1
        return '不应调用。'
      },
    }
    await expect(
      translateSelection({ llm, signal: controller.signal }, { text: 'Never translated.' }),
    ).rejects.toMatchObject({ code: 'ERR_MODEL_TIMEOUT', message: '翻译请求已取消' })
    expect(calls).toBe(0)
  })

  it('builds a stable cache key insensitive to line endings', () => {
    const a = translationCacheKey('line one\r\nline two', 'ctx', DEFAULT_PHM_GLOSSARY)
    const b = translationCacheKey('line one\nline two', 'ctx', DEFAULT_PHM_GLOSSARY)
    expect(a).toBe(b)
    expect(a.startsWith('translate:')).toBe(true)
  })
})
