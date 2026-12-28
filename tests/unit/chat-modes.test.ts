import { describe, expect, it } from 'vitest'
import { formatAnswerStatus } from '../../src/client/chat-evidence'
import type { LlmTextRequest } from '../../src/host/llm/port'
import {
  askPaper,
  buildChatPrompt,
  CHAT_EXPLAIN_SYSTEM_PROMPT,
  CHAT_SYSTEM_PROMPT,
  finalizeChatAnswer,
  finalizeExplainAnswer,
  resolveChatMode,
} from '../../src/host/vault/chat'
import type { PaperContext } from '../../src/shared/vault'

const context: PaperContext = {
  id: 'chat-modes-paper',
  title: 'Learning Representations',
  authors: ['A. Author'],
  pages: [
    {
      page: 1,
      text: 'Contrastive learning pulls augmented views of the same sample together and pushes different samples apart. The model is trained with InfoNCE.',
    },
  ],
  pageCount: 1,
  chars: 150,
  keywords: ['contrastive learning', 'InfoNCE'],
  preparedAt: '2026-12-19T00:00:00.000Z',
  pdfMtimeMs: 1,
}

describe('chat answer mode routing', () => {
  it.each([
    '这个名词是什么意思？',
    '什么是自注意力？',
    '消融实验是什么？',
    '这篇文章用了什么技术？',
    '论文的主要方法用了哪些技术？',
    '这个方法为什么有效？',
    '请解释我选中的这段',
    '没听懂，能打个比方吗？',
    '不要引用原文，用大白话解释对比学习',
    '不用原文，直接讲讲这个损失函数',
    '如何理解论文里的注意力机制？',
    'What is batch normalization?',
    'How does contrastive learning work?',
    'Why does this paper use attention?',
  ])('routes learning question to own-words explanation: %s', (question) => {
    expect(resolveChatMode({ question })).toBe('explain')
  })

  it.each([
    '论文的结论和主要贡献是什么？',
    '作者报告了哪些实验结果，准确率多少？',
    '论文有没有提到在火星上采集数据？',
    '把提到 InfoNCE 的原句贴出来并注明页码',
    '作者为什么选择这个损失函数？',
    '解释一下这个结果，并引用原文',
    '第 2 页原文怎么说？',
    'What results did the authors report?',
    'Quote the exact sentence about InfoNCE and give its page.',
  ])('routes source or paper-reporting request to evidence: %s', (question) => {
    expect(resolveChatMode({ question })).toBe('evidence')
  })

  it('honours explicit overrides and defaults missing mode to automatic', () => {
    expect(resolveChatMode({ question: '这个名词是什么意思？', mode: 'evidence' })).toBe('evidence')
    expect(resolveChatMode({ question: '把第 2 页原文贴出来', mode: 'explain' })).toBe('explain')
    expect(resolveChatMode({ question: '这个名词是什么意思？', mode: 'auto' })).toBe('explain')
    expect(resolveChatMode({ question: '这个名词是什么意思？' })).toBe('explain')
  })
})

describe('explanation prompt and finalizer', () => {
  it('uses a separate tutor contract while evidence keeps the strict quotation contract', () => {
    const explain = buildChatPrompt(context, {
      question: '什么是 InfoNCE？',
      quoteText: 'The model is trained with InfoNCE.',
      quotePage: 1,
    })
    expect(explain.mode).toBe('explain')
    expect(explain.system).toBe(CHAT_EXPLAIN_SYSTEM_PROMPT)
    expect(explain.system).toContain('不需要逐字引用')
    expect(explain.system).toContain('补充背景')
    expect(explain.system).toContain('不要编造')
    expect(explain.system).not.toContain('每条事实性结论都必须紧跟')
    expect(explain.user).toContain('The model is trained with InfoNCE.')
    expect(explain.user).toContain('[第 1 页]')
    const evidence = buildChatPrompt(context, { question: '原文怎么说？', mode: 'evidence' })
    expect(evidence.mode).toBe('evidence')
    expect(evidence.system).toBe(CHAT_SYSTEM_PROMPT)
    expect(evidence.system).toContain('[p.N]「原文逐字短引文」')
  })

  it('keeps prose intact, strips stray project citation syntax and returns no evidence cards', () => {
    const answer = finalizeExplainAnswer(
      context,
      '可以把它想成“拉近相似样本、推远无关样本”。[p.1]「Contrastive learning pulls…」论文使用 InfoNCE 作为训练目标。[1]\n\n普通引用 [1]、列表项 [2] 和 [链接](https://example.com) 不应被删改。',
    )
    expect(answer.mode).toBe('explain')
    expect(answer.citations).toEqual([])
    expect(answer.answer).toContain('拉近相似样本')
    expect(answer.answer).not.toContain('[p.1]')
    expect(answer.answer).not.toContain('Contrastive learning pulls')
    expect(answer.answer).toContain('普通引用 [1]、列表项 [2]')
    expect(answer.answer).toContain('[链接](https://example.com)')
    expect(answer.contextChars).toBeGreaterThan(0)
    expect(answer.context?.includedPages).toEqual([1])
    const evidence = finalizeChatAnswer(context, '模型用 InfoNCE 训练 [p.1]。')
    expect(evidence.mode).toBe('evidence')
    expect(evidence.citations).toHaveLength(1)
  })

  it('non-streaming askPaper honours explain mode and sends the explanatory system prompt', async () => {
    const calls: LlmTextRequest[] = []
    const answer = await askPaper(
      context,
      { question: '论文用了什么训练目标？请用通俗的话解释' },
      {
        llm: {
          complete: async (request) => {
            calls.push(request)
            return '论文使用 InfoNCE 作为对比学习的训练目标。它鼓励模型认出同一事物的不同视图。'
          },
        },
      },
    )
    expect(calls).toHaveLength(1)
    expect(answer.mode).toBe('explain')
    expect(answer.citations).toEqual([])
    expect(answer.answer).toContain('鼓励模型认出')
    expect(String(calls[0]?.system)).toContain('不需要逐字引用')
  })

  it('does not show zero-citation counters for explanations but keeps evidence status unchanged', () => {
    expect(formatAnswerStatus({ mode: 'explain', citations: [], contextChars: 100 })).toBe(
      '讲解完成 · 上下文 100 字符',
    )
    expect(formatAnswerStatus({ mode: 'evidence', citations: [], contextChars: 100 })).toContain(
      '已定位引文 0 条 · 未定位 0 条',
    )
    expect(formatAnswerStatus({ citations: [], contextChars: 100 })).toContain('已定位引文 0 条')
  })
})
