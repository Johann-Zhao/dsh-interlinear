import { describe, expect, it } from 'vitest'
import { appendAiExcerpt } from '../../src/host/vault/excerpt'

const base = [
  '---',
  'id: alpha',
  'title: Alpha',
  '---',
  '',
  '## 我的笔记',
  '',
  '这是手写想法。',
  '',
  '## AI 摘录',
  '',
  '用户原来写的摘录。',
  '',
  '## 延伸思考',
  '',
  '自由链接 [[Another]]。',
  '',
].join('\n')
const input = {
  question: '这篇论文的方法是什么？',
  answer: '它使用**类脑方法**。',
  mode: 'explain' as const,
  savedAt: '2026-12-19',
}

describe('explicit AI excerpts', () => {
  it('appends only inside AI excerpts and keeps notes, highlights, unknowns', () => {
    const next = appendAiExcerpt(base, input)
    expect(next.created).toBe(true)
    expect(next.content).toContain('这是手写想法。')
    expect(next.content).toContain('用户原来写的摘录。')
    expect(next.content).toContain('自由链接 [[Another]]。')
    expect(next.content).toContain('AI 讲解')
    expect(next.content).toContain('用户主动保存')
    const excerptAt = next.content.indexOf('### 2026-12-19')
    expect(excerptAt).toBeGreaterThan(next.content.indexOf('用户原来写的摘录。'))
    expect(excerptAt).toBeLessThan(next.content.indexOf('## 延伸思考'))
  })

  it('is idempotent for the same question, answer and mode', () => {
    const once = appendAiExcerpt(base, input)
    const again = appendAiExcerpt(once.content, input)
    expect(again.created).toBe(false)
    expect(again.content).toBe(once.content)
    expect(appendAiExcerpt(once.content, { ...input, answer: `${input.answer}补充` }).created).toBe(
      true,
    )
  })

  it('labels unverified citations as AI references rather than source excerpts', () => {
    const next = appendAiExcerpt(base, {
      ...input,
      mode: 'evidence',
      citations: [
        { page: 2, label: 'x', verified: true, quote: 'verbatim quote' },
        { page: 3, label: 'y', verified: false, quote: 'invented' },
      ],
    })
    expect(next.content).toContain('原文依据')
    expect(next.content).toContain('第 2 页：verbatim quote')
    expect(next.content).not.toContain('invented')
    expect(next.content).not.toContain('## 高亮')
  })

  it('appends a missing AI section at EOF without rewriting existing content', () => {
    const noAi = base.slice(0, base.indexOf('## AI 摘录')).trimEnd()
    const next = appendAiExcerpt(noAi, input)
    expect(next.content.startsWith(noAi)).toBe(true)
    expect(next.content).toContain('## AI 摘录')
    expect(next.content).toContain('这是手写想法。')
  })
})
