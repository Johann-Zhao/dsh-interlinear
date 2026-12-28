import { describe, expect, it } from 'vitest'
import type { PageSource } from '../../src/host/evidence/binder'
import type { LlmTextPort } from '../../src/host/llm/port'
import { buildFiveCUserPrompt } from '../../src/host/llm/prompts'
import { prefillFiveC } from '../../src/host/read/fivec'

const rect = { x: 0, y: 0, width: 100, height: 12 }

const pages: PageSource[] = [
  {
    page: 1,
    text: 'Bearing fault diagnosis is important for industry. Envelope spectrum is widely used in industry.',
    blocks: [
      {
        id: 'p1-b1',
        page: 1,
        start: 0,
        end: 44,
        text: 'Bearing fault diagnosis is important for industry.',
        rect,
      },
      {
        id: 'p1-b2',
        page: 1,
        start: 45,
        end: 96,
        text: 'Envelope spectrum is widely used in industry.',
        rect,
      },
    ],
  },
  {
    page: 2,
    text: 'Our method outperforms the baseline on cross-domain tests.',
    blocks: [
      {
        id: 'p2-b1',
        page: 2,
        start: 0,
        end: 58,
        text: 'Our method outperforms the baseline on cross-domain tests.',
        rect,
      },
    ],
  },
]

function fakeLlm(payload: unknown): LlmTextPort & { calls: number } {
  const port = {
    calls: 0,
    async complete() {
      port.calls += 1
      return typeof payload === 'string' ? payload : JSON.stringify(payload)
    },
  }
  return port
}

describe('buildFiveCUserPrompt', () => {
  it('marks pages and caps the text length', () => {
    const prompt = buildFiveCUserPrompt({ title: 'T', pages, maxChars: 80 })
    expect(prompt.text).toContain('[[page 1]]')
    expect(prompt.sentChars).toBeLessThanOrEqual(80)
    expect(prompt.truncated).toBe(true)
  })

  it('does not truncate short papers', () => {
    const prompt = buildFiveCUserPrompt({ title: 'T', pages, maxChars: 10_000 })
    expect(prompt.truncated).toBe(false)
    expect(prompt.text).toContain('[[page 2]]')
  })
})

describe('prefillFiveC', () => {
  it('keeps only bound citations and drops fabricated ones', async () => {
    const llm = fakeLlm({
      category: '方法',
      context: [
        { text: '故障诊断很重要', quote: 'Bearing fault diagnosis is important', page: 1 },
        { text: '编造内容', quote: 'This sentence does not exist in the paper', page: 1 },
      ],
      contributions: [
        { text: '方法优于基线', quote: 'outperforms the baseline on cross-domain tests', page: 2 },
        { text: '引用另一段', quote: 'Envelope spectrum is widely used', page: 9 },
      ],
    })
    const draft = await prefillFiveC({ llm }, { title: 'Bearing paper', pages })
    expect(draft.category).toBe('方法')
    expect(draft.context).toHaveLength(1)
    expect(draft.context[0]?.id).toBe('ctx-1')
    expect(draft.contributions).toHaveLength(2)
    expect(draft.contributions[0]?.page).toBe(2)
    expect(draft.contributions[1]?.pageMismatch).toBe(true)
    expect(draft.stats).toMatchObject({ total: 4, verified: 3, dropped: 1 })
    expect(draft.dropped).toBe(1)
    expect(draft.promptVersion).toBe('fivec-v1')
  })

  it('rejects a structured but schema-invalid response', async () => {
    const llm = fakeLlm({ category: '', context: [], contributions: [] })
    await expect(prefillFiveC({ llm }, { title: 'T', pages })).rejects.toMatchObject({
      code: 'ERR_MODEL_RESPONSE_INVALID',
    })
  })

  it('rejects malformed JSON after the retry budget', async () => {
    const llm = fakeLlm('这里没有 JSON')
    await expect(prefillFiveC({ llm }, { title: 'T', pages })).rejects.toMatchObject({
      code: 'ERR_MODEL_RESPONSE_INVALID',
    })
    expect(llm.calls).toBe(2)
  })
})
