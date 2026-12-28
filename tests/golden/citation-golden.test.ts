import { describe, expect, it } from 'vitest'
import { buildChatPrompt, CHAT_SYSTEM_PROMPT, finalizeChatAnswer } from '../../src/host/vault/chat'
import { buildPaperContext } from '../../src/host/vault/context'
import type { ChatAnswer, PaperContext } from '../../src/shared/vault'

/**
 * Offline golden set for answer citation verification (FR-CHAT / FR-EVID).
 * Every case is pure: fake page text + a model answer, no network or LLM call.
 */

interface CitationExpectation {
  page: number
  verified: boolean
  claimedPage?: number
  tier?: 'exact' | 'normalized' | 'substring'
  reasonIncludes?: string
  quote?: string
  claimIncludes?: string
}

interface CitationCase {
  name: string
  pages: Array<[number, string]>
  answer: string
  expected: {
    citations: CitationExpectation[]
    answerExact?: string
    answerIncludes?: string[]
    answerExcludes?: string[]
  }
}

function contextOf(pages: Array<[number, string]>): PaperContext {
  return buildPaperContext({
    id: 'golden',
    title: 'Golden Citation Paper',
    authors: ['Ada Lovelace'],
    pages: pages.map(([page, text]) => ({ page, text }) as never),
    pageCount: Math.max(pages.length, ...pages.map(([page]) => page)),
    pdfMtimeMs: 1,
  })
}

function checkCase(testCase: CitationCase): void {
  const result: ChatAnswer = finalizeChatAnswer(contextOf(testCase.pages), testCase.answer)
  expect(result.citations).toHaveLength(testCase.expected.citations.length)
  testCase.expected.citations.forEach((expected, index) => {
    const actual = result.citations[index]
    expect(actual, `citation #${index + 1}`).toBeDefined()
    expect(actual?.page).toBe(expected.page)
    expect(actual?.verified).toBe(expected.verified)
    expect(actual?.label).toBe(`第 ${expected.page} 页`)
    if (expected.claimedPage !== undefined) {
      expect(actual?.claimedPage).toBe(expected.claimedPage)
    }
    if (expected.tier !== undefined) expect(actual?.tier).toBe(expected.tier)
    if (expected.reasonIncludes !== undefined) {
      expect(actual?.reason).toContain(expected.reasonIncludes)
    }
    if (expected.quote !== undefined) expect(actual?.quote).toBe(expected.quote)
    if (expected.claimIncludes !== undefined) {
      expect(actual?.claim).toContain(expected.claimIncludes)
    }
  })
  if (testCase.expected.answerExact !== undefined) {
    expect(result.answer).toBe(testCase.expected.answerExact)
  }
  for (const text of testCase.expected.answerIncludes ?? []) {
    expect(result.answer).toContain(text)
  }
  for (const text of testCase.expected.answerExcludes ?? []) {
    expect(result.answer).not.toContain(text)
  }
  expect(result.answer).not.toMatch(/\[p\.99\]/)
}

const cases: CitationCase[] = [
  // --- exact / normalization -------------------------------------------------
  {
    name: 'exact short technical term (single word, 5 chars)',
    pages: [[2, 'We optimize the model with AdamW and a cosine decay schedule.']],
    answer: '训练使用 AdamW 优化器 [p.2]「AdamW」',
    expected: {
      citations: [{ page: 2, verified: true, tier: 'exact', quote: 'AdamW' }],
      answerExact: '训练使用 AdamW 优化器 [p.2]',
      answerExcludes: ['「AdamW」'],
    },
  },
  {
    name: 'exact full English sentence',
    pages: [[1, 'Pass one gives a bird view of the paper.']],
    answer: '第一遍鸟瞰全文 [p.1]「Pass one gives a bird view of the paper.」',
    expected: {
      citations: [
        {
          page: 1,
          verified: true,
          tier: 'exact',
          quote: 'Pass one gives a bird view of the paper.',
          claimIncludes: '第一遍鸟瞰全文',
        },
      ],
      answerExact: '第一遍鸟瞰全文 [p.1]',
    },
  },
  {
    name: 'leading/trailing spaces inside delimiters are trimmed',
    pages: [[1, 'Pass one gives a bird view of the paper.']],
    answer: '结论 [p.1]「   Pass one gives a bird view of the paper.   」',
    expected: {
      citations: [
        {
          page: 1,
          verified: true,
          tier: 'exact',
          quote: 'Pass one gives a bird view of the paper.',
        },
      ],
      answerExact: '结论 [p.1]',
    },
  },
  {
    name: 'case-insensitive quote still verifies',
    pages: [[1, 'The proposed method improves accuracy by 4.2%.']],
    answer: '方法提升了准确率 [p.1]「the proposed method improves accuracy by 4.2%.」',
    expected: {
      citations: [{ page: 1, verified: true }],
      answerExact: '方法提升了准确率 [p.1]',
    },
  },
  {
    name: 'collapsed whitespace and newlines normalize',
    pages: [[1, 'We use contrastive   pretraining\nwith a lightweight objective.']],
    answer: '采用对比预训练 [p.1]「We use contrastive pretraining with a lightweight objective.」',
    expected: {
      citations: [{ page: 1, verified: true, tier: 'normalized' }],
      answerExact: '采用对比预训练 [p.1]',
    },
  },
  {
    name: 'hyphenated line break normalizes to one word',
    pages: [[1, 'We propose an unsupervised diagnos-\ntics framework for bearings.']],
    answer:
      '提出无监督诊断框架 [p.1]「We propose an unsupervised diagnostics framework for bearings.」',
    expected: {
      citations: [{ page: 1, verified: true, tier: 'normalized' }],
      answerExact: '提出无监督诊断框架 [p.1]',
    },
  },
  {
    name: 'ligatures (fi/fl) normalize to plain letters',
    pages: [[1, 'Our \uFB01ne-grained \uFB02ow matching layer is lightweight.']],
    answer: '提出细粒度流匹配层 [p.1]「Our fine-grained flow matching layer is lightweight.」',
    expected: {
      citations: [{ page: 1, verified: true, tier: 'normalized' }],
      answerExact: '提出细粒度流匹配层 [p.1]',
    },
  },
  {
    name: 'smart quotes normalize to straight quotes',
    pages: [[1, 'They call it \u201Cself-supervised learning\u201D in practice.']],
    answer: '这被称为自监督学习 [p.1]「They call it "self-supervised learning" in practice.」',
    expected: {
      citations: [{ page: 1, verified: true, tier: 'normalized' }],
      answerExact: '这被称为自监督学习 [p.1]',
    },
  },
  {
    name: 'smart apostrophe and em dash normalize',
    pages: [[1, 'It isn\u2019t an end-to-end solution \u2014 it is a starting point.']],
    answer: "这不是端到端方案 [p.1]「It isn't an end-to-end solution - it is a starting point.」",
    expected: {
      citations: [{ page: 1, verified: true, tier: 'normalized' }],
      answerExact: '这不是端到端方案 [p.1]',
    },
  },
  {
    name: 'non-breaking spaces normalize to regular spaces',
    pages: [[1, 'The method reaches state\u00A0of\u00A0the\u00A0art results.']],
    answer: '达到最先进水平 [p.1]「The method reaches state of the art results.」',
    expected: {
      citations: [{ page: 1, verified: true, tier: 'normalized' }],
      answerExact: '达到最先进水平 [p.1]',
    },
  },
  {
    name: 'fuzzy substring tier accepts a quote with an extra leading transition word (>=80% verbatim)',
    pages: [[1, 'The three-pass approach helps beginners read papers efficiently.']],
    answer:
      '三遍法对初学者有效 [p.1]「Overall, the three-pass approach helps beginners read papers efficiently.」',
    expected: {
      citations: [
        {
          page: 1,
          verified: true,
          tier: 'substring',
          quote: 'Overall, the three-pass approach helps beginners read papers efficiently.',
        },
      ],
      answerExact: '三遍法对初学者有效 [p.1]',
    },
  },
  // --- wrong page labels -----------------------------------------------------
  {
    name: 'quote claimed on page 3 but actually exists on page 2 -> real page 2',
    pages: [
      [1, 'Pass one gives a bird view.'],
      [2, 'Key ideas can be summarized in a few sentences.'],
      [3, 'Experiments confirm the method.'],
    ],
    answer: '要点可以总结成几句话 [p.3]「Key ideas can be summarized in a few sentences.」',
    expected: {
      citations: [
        {
          page: 2,
          claimedPage: 3,
          verified: true,
          tier: 'exact',
          quote: 'Key ideas can be summarized in a few sentences.',
        },
      ],
      answerExact: '要点可以总结成几句话 [p.2]',
      answerExcludes: ['[p.3]'],
    },
  },
  {
    name: 'Chinese quote mislabeled page 1 -> actual page 2',
    pages: [
      [1, '本文提出了一种基于注意力机制的故障诊断方法。'],
      [2, '实验在三个数据集上验证了该方法的有效性。'],
    ],
    answer: '实验验证有效 [p.1]「实验在三个数据集上验证了该方法的有效性。」',
    expected: {
      citations: [{ page: 2, claimedPage: 1, verified: true, tier: 'exact' }],
      answerExact: '实验验证有效 [p.2]',
    },
  },
  {
    name: 'real quote with an out-of-range claimed page [p.99] still locates the real page',
    pages: [
      [1, 'Pass one gives a bird view.'],
      [2, 'Key ideas can be summarized in a few sentences.'],
    ],
    answer: '要点可总结 [p.99]「Key ideas can be summarized in a few sentences.」',
    expected: {
      citations: [{ page: 2, claimedPage: 99, verified: true, tier: 'exact' }],
      answerExact: '要点可总结 [p.2]',
    },
  },
  // --- fabricated / rewritten / malformed ------------------------------------
  {
    name: 'fabricated English quote is unverified and stripped from the answer',
    pages: [
      [1, 'Pass one gives a bird view.'],
      [2, 'Key ideas can be summarized in a few sentences.'],
    ],
    answer:
      '作者声称量子优化器无需训练 [p.2]「The proposed quantum optimizer achieves 99.9% accuracy without any training data.」',
    expected: {
      citations: [{ page: 2, verified: false, reasonIncludes: '未在' }],
      answerExact: '作者声称量子优化器无需训练 [未在原文定位]',
      answerExcludes: ['[p.2]', 'quantum optimizer', '99.9%'],
    },
  },
  {
    name: 'paraphrased/rewritten quote does not verify',
    pages: [[1, 'Our method reduces the training time by 38% on standard benchmarks.']],
    answer:
      '训练时间降低了38% [p.1]「Our approach cuts training time by 38% on benchmark datasets.」',
    expected: {
      citations: [{ page: 1, verified: false, reasonIncludes: '仅部分重合' }],
      answerExact: '训练时间降低了38% [未在原文定位]',
      answerExcludes: ['benchmark datasets', '[p.1]'],
    },
  },
  {
    name: 'Unicode ellipsis inside quote is rejected as non-verbatim',
    pages: [[1, 'First, we collect 120 samples. Second, we train a small classifier.']],
    answer: '先采样再训练 [p.1]「we collect 120 samples … we train a small classifier」',
    expected: {
      citations: [{ page: 1, verified: false, reasonIncludes: '省略号' }],
      answerExact: '先采样再训练 [未在原文定位]',
      answerExcludes: ['…', '120 samples'],
    },
  },
  {
    name: 'ASCII ellipsis inside quote is rejected as non-verbatim',
    pages: [[1, 'First, we collect 120 samples. Second, we train a small classifier.']],
    answer: '先采样再训练 [p.1]「we collect 120 samples ... we train a small classifier」',
    expected: {
      citations: [{ page: 1, verified: false, reasonIncludes: '省略号' }],
      answerExact: '先采样再训练 [未在原文定位]',
      answerExcludes: ['...', '120 samples'],
    },
  },
  {
    name: 'quote shorter than four normalized characters is rejected',
    pages: [[1, 'Pass one gives a bird view.']],
    answer: '短引文 [p.1]「ab」',
    expected: {
      citations: [{ page: 1, verified: false, reasonIncludes: '过短' }],
      answerExact: '短引文 [未在原文定位]',
      answerExcludes: ['「ab」'],
    },
  },
  {
    name: 'fabricated out-of-range citation is dropped and marked unverified',
    pages: [[1, 'Pass one gives a bird view.']],
    answer: '编造 [p.99]「This sentence was never written anywhere in the paper.」',
    expected: {
      citations: [],
      answerExact: '编造 [未在原文定位]',
      answerExcludes: ['[p.99]', 'never written'],
    },
  },
  // --- legacy markers / no quote --------------------------------------------
  {
    name: 'legacy [p.N] without quote -> unverified citation kept for legal page, answer [未在原文定位]',
    pages: [[1, 'Pass one gives a bird view.']],
    answer: '结论 [p.1]。',
    expected: {
      citations: [{ page: 1, verified: false, claimedPage: 1, reasonIncludes: '未提供原文引文' }],
      answerExact: '结论 [未在原文定位]。',
      answerExcludes: ['[p.1]'],
    },
  },
  {
    name: 'empty quote brackets [p.1]「」 count as missing evidence',
    pages: [[1, 'Pass one gives a bird view.']],
    answer: '结论 [p.1]「」',
    expected: {
      citations: [{ page: 1, verified: false, reasonIncludes: '未提供原文引文' }],
      answerExact: '结论 [未在原文定位]',
    },
  },
  {
    name: 'legacy out-of-range [p.99] without quote is dropped, answer marked [未在原文定位]',
    pages: [[1, 'Pass one gives a bird view.']],
    answer: '结论 [p.99]。',
    expected: {
      citations: [],
      answerExact: '结论 [未在原文定位]。',
      answerExcludes: ['[p.99]'],
    },
  },
  // --- multiple claims / evidence -------------------------------------------
  {
    name: 'multiple conclusions each with their own evidence',
    pages: [
      [1, 'Pass one gives a bird view.'],
      [2, 'Key ideas can be summarized in a few sentences.'],
      [3, 'Experiments confirm the method.'],
    ],
    answer:
      '第一遍鸟瞰全文 [p.1]「Pass one gives a bird view.」；第二遍抓要点 [p.2]「Key ideas can be summarized in a few sentences.」；实验验证方法 [p.3]「Experiments confirm the method.」',
    expected: {
      citations: [
        { page: 1, verified: true, tier: 'exact', claimIncludes: '第一遍鸟瞰全文' },
        { page: 2, verified: true, tier: 'exact', claimIncludes: '第二遍抓要点' },
        { page: 3, verified: true, tier: 'exact', claimIncludes: '实验验证方法' },
      ],
      answerExact: '第一遍鸟瞰全文 [p.1]；第二遍抓要点 [p.2]；实验验证方法 [p.3]',
    },
  },
  {
    name: 'mixed answer keeps verified [p.N] but marks fabricated evidence [未在原文定位]',
    pages: [[1, 'Pass one gives a bird view.']],
    answer:
      '鸟瞰全文 [p.1]「Pass one gives a bird view.」；但其准确率超过99% [p.1]「Its accuracy exceeds 99% on every benchmark.」',
    expected: {
      citations: [
        { page: 1, verified: true, tier: 'exact' },
        { page: 1, verified: false, reasonIncludes: '未在' },
      ],
      answerExact: '鸟瞰全文 [p.1]；但其准确率超过99% [未在原文定位]',
      answerExcludes: ['exceeds 99%', 'Its accuracy'],
    },
  },
  {
    name: 'verified, fabricated and verified markers in one answer stay in order',
    pages: [
      [1, 'Pass one gives a bird view.'],
      [2, 'Key ideas can be summarized in a few sentences.'],
    ],
    answer:
      '鸟瞰 [p.1]「Pass one gives a bird view.」；编造 [p.2]「Fabricated evidence sentence for the second claim.」；要点 [p.2]「Key ideas can be summarized in a few sentences.」',
    expected: {
      citations: [
        { page: 1, verified: true, tier: 'exact' },
        { page: 2, verified: false, reasonIncludes: '仅部分重合' },
        { page: 2, verified: true, tier: 'exact' },
      ],
      answerExact: '鸟瞰 [p.1]；编造 [未在原文定位]；要点 [p.2]',
      answerExcludes: ['Fabricated evidence'],
    },
  },
  // --- Chinese pages ---------------------------------------------------------
  {
    name: 'Chinese page exact quote verifies',
    pages: [[1, '本文提出了一种基于注意力机制的故障诊断方法。']],
    answer: '论文提出注意力故障诊断方法 [p.1]「基于注意力机制的故障诊断方法」',
    expected: {
      citations: [
        {
          page: 1,
          verified: true,
          tier: 'exact',
          quote: '基于注意力机制的故障诊断方法',
        },
      ],
      answerExact: '论文提出注意力故障诊断方法 [p.1]',
    },
  },
  {
    name: 'Chinese fabricated quote is rejected',
    pages: [[1, '本文提出了一种基于注意力机制的故障诊断方法。']],
    answer: '论文使用量子神经网络 [p.1]「本文使用量子神经网络实现零样本诊断」',
    expected: {
      citations: [{ page: 1, verified: false, reasonIncludes: '未在' }],
      answerExact: '论文使用量子神经网络 [未在原文定位]',
      answerExcludes: ['量子神经网络实现零样本诊断', '[p.1]'],
    },
  },
  // --- numbers / symbols -----------------------------------------------------
  {
    name: 'finance numbers and symbols (%, p<, €, decimal) verify exactly',
    pages: [
      [
        3,
        'The portfolio returned 12.5% in Q3, with a Sharpe ratio of 1.87 (p < 0.01) and €4.2M AUM.',
      ],
    ],
    answer:
      '组合收益为12.5% [p.3]「The portfolio returned 12.5% in Q3, with a Sharpe ratio of 1.87 (p < 0.01) and €4.2M AUM.」',
    expected: {
      citations: [
        {
          page: 3,
          verified: true,
          tier: 'exact',
          quote:
            'The portfolio returned 12.5% in Q3, with a Sharpe ratio of 1.87 (p < 0.01) and €4.2M AUM.',
        },
      ],
      answerExact: '组合收益为12.5% [p.3]',
    },
  },
  {
    name: 'altered financial digit (91.2% -> 91.8%) is not verified',
    pages: [[3, 'Accuracy rose from 87.3% to 91.2% on the test set.']],
    answer: '准确率升到91.8% [p.3]「Accuracy rose from 87.3% to 91.8% on the test set.」',
    expected: {
      citations: [{ page: 3, verified: false, reasonIncludes: '仅部分重合' }],
      answerExact: '准确率升到91.8% [未在原文定位]',
      answerExcludes: ['91.8% on the test set', '[p.3]'],
    },
  },
]

describe('golden citation verification (offline, no model calls)', () => {
  it.each(cases.map((testCase) => [testCase.name, testCase] as const))('%s', (_name, testCase) => {
    checkCase(testCase)
  })

  it('has at least 24 distinct golden cases', () => {
    expect(cases.length).toBeGreaterThanOrEqual(24)
    expect(new Set(cases.map((item) => item.name)).size).toBe(cases.length)
  })
})

describe('prompt contract for questions the paper does not answer', () => {
  const paper = contextOf([
    [1, 'This paper studies bearing fault diagnosis under limited labels.'],
    [2, 'Experiments are run on three bearing datasets collected in a factory.'],
  ])

  it('requires the model to say “论文中没有提到” and forbids fabrication', () => {
    expect(CHAT_SYSTEM_PROMPT).toContain('论文中没有提到')
    expect(CHAT_SYSTEM_PROMPT).toContain('禁止编造')
    expect(CHAT_SYSTEM_PROMPT).toContain('只依据我给你的论文原文回答')
    expect(CHAT_SYSTEM_PROMPT).toContain('[p.N]「原文逐字短引文」')
    expect(CHAT_SYSTEM_PROMPT).toContain('不改写')
    expect(CHAT_SYSTEM_PROMPT).toContain('不加省略号')
    expect(CHAT_SYSTEM_PROMPT).toContain('未附上的页面')
    // Every substantive claim needs its own verbatim quote; no page-only
    // assertions when no verbatim support can be found.
    expect(CHAT_SYSTEM_PROMPT).toContain('每条事实性结论都必须紧跟属于自己的原文引用')
    expect(CHAT_SYSTEM_PROMPT).toContain('每个分点、每项技术细节都要各自附逐字短引文')
    expect(CHAT_SYSTEM_PROMPT).toContain('不能用一句笼统的话支撑多条没有引文的技术细节')
    expect(CHAT_SYSTEM_PROMPT).toContain('不要用只标页码、没有逐字引文的断言来回答')
  })

  it('renders an unanswerable question with the real paper context and no network call', () => {
    const prompt = buildChatPrompt(paper, {
      question: '论文是否报告了在火星上采集轴承数据的实验？如果没有，请明确说明。',
      history: [{ role: 'user', content: '这篇论文的数据来自哪里？' }],
    })
    expect(prompt.system).toBe(CHAT_SYSTEM_PROMPT)
    expect(prompt.user).toContain('[第 1 页]')
    expect(prompt.user).toContain('bearing fault diagnosis under limited labels')
    expect(prompt.user).toContain('[第 2 页]')
    expect(prompt.user).toContain('火星上采集轴承数据')
    expect(prompt.user).toContain('这篇论文的数据来自哪里？')
    // The model must not be told to guess when the paper is silent.
    expect(prompt.system).toContain('论文中没有提到')
  })

  it('a fabricated answer to a not-in-paper question is never shown as a trusted citation', () => {
    const result = finalizeChatAnswer(
      paper,
      '论文提到在火星上采集了数据 [p.2]「We collected bearing data on Mars with a rover.」',
    )
    expect(result.answer).toBe('论文提到在火星上采集了数据 [未在原文定位]')
    expect(result.citations).toHaveLength(1)
    expect(result.citations[0]?.verified).toBe(false)
  })
})
