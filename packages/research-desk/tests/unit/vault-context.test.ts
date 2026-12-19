import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  askPaper,
  buildChatPrompt,
  buildContextSelection,
  buildContextText,
  CONTEXT_CHAR_BUDGET,
  CONTEXT_TOKEN_BUDGET,
  collectStreamAnswer,
  estimateTokens,
  finalizeChatAnswer,
  parsePageCitations,
} from '../../src/host/vault/chat'
import { noteFilePath, pdfFilePath, vaultPaths } from '../../src/host/vault/config'
import { buildPaperContext, extractKeywords, prepareContext } from '../../src/host/vault/context'
import { renderNote } from '../../src/host/vault/note'
import type { VaultReader } from '../../src/host/vault/reader'
import type { PaperContext } from '../../src/shared/vault'

let root: string
let vault: string

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'rd-ctx-'))
  vault = path.join(root, 'vault')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const pageOf = (page: number, text: string) => ({ page, text }) as never

function ctxOf(pages: Array<[number, string]>, title = 'Test Paper'): PaperContext {
  return buildPaperContext({
    id: 'x',
    title,
    authors: ['Ada'],
    pages: pages.map(([page, text]) => pageOf(page, text)),
    pageCount: pages.length,
    pdfMtimeMs: 1,
  })
}

function fakeReader(pages: string[], opts: { onOpen?: () => void } = {}): VaultReader {
  const parsed = pages.map((text, index) => pageOf(index + 1, text))
  return {
    has: () => true,
    info: () => undefined,
    open: async () => {
      opts.onOpen?.()
      return {
        record: { id: 'x', title: 'X' },
        pageCount: parsed.length,
        page: parsed[0] as never,
        pdfSize: 10,
      }
    },
    page: async (_id, pageNumber) => ({
      page: parsed[pageNumber - 1] as never,
      pageCount: parsed.length,
    }),
    pdfChunk: async () => ({ offset: 0, size: 10, base64: '', bytesRead: 0 }),
  }
}

async function seedPaper(id: string): Promise<void> {
  const dir = path.join(vaultPaths(vault).papersDir, id)
  await mkdir(dir, { recursive: true })
  await writeFile(
    path.join(dir, `${id}.md`),
    renderNote({ id, title: 'Fault Diagnosis', authors: ['Ada'] }),
    'utf8',
  )
  await writeFile(pdfFilePath(vault, id), 'fake-pdf', 'utf8')
}

describe('context', () => {
  it('extracts frequent meaningful keywords without stopwords', () => {
    const keywords = extractKeywords(
      'bearing fault diagnosis bearing fault diagnosis using transfer learning and transfer learning',
    )
    expect(keywords[0]).toBe('bearing')
    expect(keywords).toContain('transfer')
    expect(keywords).not.toContain('using')
  })

  it('builds page context with totals and keywords', () => {
    const context = buildPaperContext({
      id: 'x',
      title: 'T',
      authors: ['A'],
      pages: [pageOf(1, 'alpha beta alpha'), pageOf(2, 'gamma alpha')],
      pageCount: 2,
      pdfMtimeMs: 1,
    })
    expect(context.pageCount).toBe(2)
    expect(context.pages.map((page) => page.page)).toEqual([1, 2])
    expect(context.chars).toBe('alpha beta alpha'.length + 'gamma alpha'.length)
    expect(context.keywords[0]).toBe('alpha')
  })

  it('caches the prepared context and reuses it while the PDF is unchanged', async () => {
    await seedPaper('x')
    let opens = 0
    const reader = fakeReader(['first page', 'second page'], { onOpen: () => (opens += 1) })
    const first = await prepareContext(vault, 'x', reader)
    expect(first.cached).toBe(false)
    expect(first.context.pageCount).toBe(2)
    expect(opens).toBe(1)

    const second = await prepareContext(vault, 'x', reader)
    expect(second.cached).toBe(true)
    expect(opens).toBe(1)

    const cacheFile = path.join(vaultPaths(vault).cacheDir, 'context', 'x.json')
    expect(cacheFile.length).toBeGreaterThan(0)
    expect(await import('node:fs/promises').then((fs) => fs.readFile(cacheFile, 'utf8'))).toContain(
      'first page',
    )
  })
})

describe('context budget and coverage', () => {
  it('exports generous budgets and a CJK-aware token estimate', () => {
    expect(CONTEXT_CHAR_BUDGET).toBe(600_000)
    expect(CONTEXT_TOKEN_BUDGET).toBe(180_000)
    expect(CONTEXT_CHAR_BUDGET).toBeGreaterThan(324_000)
    // CJK ≈ 1 token/char, Latin ≈ 4 chars/token.
    const chinese = estimateTokens('中'.repeat(400))
    const english = estimateTokens('abcd'.repeat(100))
    expect(chinese).toBeGreaterThan(english)
    expect(chinese).toBeGreaterThanOrEqual(408)
    expect(english).toBeLessThan(130)
    expect(estimateTokens('')).toBeGreaterThanOrEqual(0)
  })

  it('sends a 500k-character English paper whole by default', () => {
    const pages: Array<[number, string]> = []
    for (let index = 1; index <= 10; index += 1) {
      pages.push([
        index,
        `PAGE-${index}-START ` + 'lorem ipsum '.repeat(4165) + `PAGE-${index}-END`,
      ])
    }
    const context = ctxOf(pages)
    const selection = buildContextSelection(context)
    expect(selection.coverage.truncated).toBe(false)
    expect(selection.coverage.includedPages).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(selection.coverage.omittedPages).toEqual([])
    expect(selection.coverage.sentChars).toBe(context.pages.reduce((n, p) => n + p.text.length, 0))
    expect(selection.coverage.sentChars).toBeGreaterThan(500_000)
    expect(selection.coverage.totalChars).toBe(selection.coverage.sentChars)
    expect(selection.coverage.estimatedTokens).toBeLessThan(CONTEXT_TOKEN_BUDGET)
    expect(selection.text).toContain('PAGE-10-END')
    expect(selection.text).not.toContain('超出上下文预算')
    expect(selection.text.length).toBeLessThanOrEqual(CONTEXT_CHAR_BUDGET)
  })

  it('keeps a 79-page ~324k-character English paper in one prompt', () => {
    const pages: Array<[number, string]> = []
    for (let index = 1; index <= 79; index += 1) {
      const prefix = `[page ${index}] `
      pages.push([
        index,
        prefix + 'This is a realistic English paper sentence about methods. '.repeat(71),
      ])
    }
    const context = ctxOf(pages)
    expect(context.pages.reduce((sum, page) => sum + page.text.length, 0)).toBeGreaterThan(320_000)
    const selection = buildContextSelection(context)
    expect(selection.coverage.truncated).toBe(false)
    expect(selection.coverage.includedPages).toHaveLength(79)
    expect(selection.coverage.omittedPages).toEqual([])
    expect(selection.coverage.sentChars).toBe(selection.coverage.totalChars)
    expect(selection.text).toContain('[第 79 页]')
    expect(selection.text).toContain('[page 79]')
  })

  it('default context text no longer truncates a 200k-character page', () => {
    const huge = buildPaperContext({
      id: 'x',
      title: 'Huge',
      authors: [],
      pages: [pageOf(1, 'a'.repeat(200_000))],
      pageCount: 1,
      pdfMtimeMs: 1,
    })
    const text = buildContextText(huge)
    expect(text.length).toBeGreaterThan(200_000)
    expect(text).not.toContain('超出上下文预算')
    expect(text).not.toContain('未附上第')
  })

  it('reports omitted pages and appends an explicit notice when over budget', () => {
    const pages: Array<[number, string]> = [
      [1, 'ONE ' + 'alpha '.repeat(20)],
      [2, 'TWO ' + 'beta '.repeat(20)],
      [3, 'THREE ' + 'gamma '.repeat(20)],
      [4, 'FOUR ' + 'delta '.repeat(20)],
      [5, 'FIVE ' + 'epsilon '.repeat(20)],
    ]
    const context = ctxOf(pages)
    const selection = buildContextSelection(context, { charBudget: 420, tokenBudget: 180_000 })
    expect(selection.coverage.truncated).toBe(true)
    expect(selection.coverage.includedPages.length).toBeGreaterThan(0)
    expect(selection.coverage.includedPages.length).toBeLessThan(5)
    // included must be a prefix, omitted the remaining real pages
    expect(selection.coverage.includedPages).toEqual(
      [1, 2, 3, 4, 5].slice(0, selection.coverage.includedPages.length),
    )
    expect(selection.coverage.omittedPages).toEqual(
      [1, 2, 3, 4, 5].slice(selection.coverage.includedPages.length),
    )
    expect(selection.coverage.omittedPages).not.toContain(1)
    expect(selection.coverage.totalPages).toBe(5)
    // buildPaperContext trims page text, so compare against the stored pages.
    expect(selection.coverage.totalChars).toBe(
      context.pages.reduce((sum, page) => sum + page.text.length, 0),
    )
    expect(selection.coverage.sentChars).toBe(
      context.pages
        .slice(0, selection.coverage.includedPages.length)
        .reduce((sum, page) => sum + page.text.length, 0),
    )
    expect(selection.text.length).toBeLessThanOrEqual(420)
    expect(selection.text).toContain('未附上第')
    expect(selection.text).toContain('/ 共 5 页')
    expect(selection.text).toContain('论文标题：Test Paper')
    expect(selection.text).toContain('作者：Ada')
    expect(selection.text).not.toContain('FIVE')
    // buildContextText stays string-compatible and uses the same selection.
    expect(buildContextText(context, { charBudget: 420 })).toBe(selection.text)
  })

  it('stops at the token budget for CJK-heavy pages', () => {
    const pages: Array<[number, string]> = [
      [1, '第一页内容'.repeat(200)],
      [2, '第二页内容'.repeat(200)],
      [3, '第三页内容'.repeat(200)],
    ]
    const context = ctxOf(pages)
    const selection = buildContextSelection(context, { charBudget: 600_000, tokenBudget: 1500 })
    expect(selection.coverage.truncated).toBe(true)
    expect(selection.coverage.includedPages.length).toBeGreaterThan(0)
    expect(selection.coverage.includedPages.length).toBeLessThan(3)
    expect(selection.coverage.estimatedTokens).toBeLessThanOrEqual(1500)
    expect(selection.text).toContain('未附上第')
  })
})

describe('chat prompt and citations', () => {
  const context = buildPaperContext({
    id: 'x',
    title: 'How to Read a Paper',
    authors: ['Keshav'],
    pages: [
      pageOf(
        1,
        'Pass one gives a bird view. The three-pass approach helps beginners read papers efficiently.',
      ),
      pageOf(2, 'Pass two grasps the content. Key ideas can be summarized in a few sentences.'),
      pageOf(3, 'Experiments show a 12.5% improvement over the baseline (p < 0.05).'),
    ],
    pageCount: 3,
    pdfMtimeMs: 1,
  })

  it('injects title, page markers, explicit evidence citation contract and the question', () => {
    const prompt = buildChatPrompt(context, { question: '这篇论文讲什么？', mode: 'evidence' })
    expect(prompt.user).toContain('How to Read a Paper')
    expect(prompt.user).toContain('[第 1 页]')
    expect(prompt.user).toContain('Pass one gives a bird view.')
    expect(prompt.user).toContain('这篇论文讲什么？')
    expect(prompt.system).toContain('[p.N]')
    expect(prompt.system).toContain('原文逐字短引文')
    expect(prompt.system).toContain('论文中没有提到')
    expect(prompt.system).toContain('禁止编造')
  })

  it('adds the quote chip, keeps up to 12000 chars, and keeps six long history turns', () => {
    const longQuote = 'Observation '.repeat(999) + 'ObservationZ' // 12,000 chars, no trailing space
    expect(longQuote.length).toBe(12_000)
    const prompt = buildChatPrompt(context, {
      question: '这句什么意思？',
      quoteText: longQuote,
      quotePage: 2,
      history: [
        { role: 'user', content: '最早的一轮' },
        { role: 'assistant', content: '最早的答复' },
        { role: 'user', content: '第二问：' + 'B'.repeat(3990) },
        { role: 'assistant', content: '第二答：' + 'C'.repeat(3990) },
        { role: 'user', content: '第三问：' + 'D'.repeat(5000) },
        { role: 'assistant', content: '第三答' },
        { role: 'user', content: '第四问' },
        { role: 'assistant', content: '第四答：最后一句。' },
      ],
    })
    expect(prompt.user).toContain('（p.2）')
    expect(prompt.user).toContain(longQuote)
    // Only the most recent 6 turns are kept; the oldest two are dropped.
    expect(prompt.user).not.toContain('最早的一轮')
    expect(prompt.user).not.toContain('最早的答复')
    // Each recent turn gets 4000 characters of room (not the old 800-char cap).
    expect(prompt.user).toContain('B'.repeat(3990))
    expect(prompt.user).toContain('C'.repeat(3990))
    expect(prompt.user).toContain('D'.repeat(3996))
    expect(prompt.user).not.toContain('D'.repeat(3997))
    expect(prompt.user).toContain('第四答：最后一句。')

    const overlong = buildChatPrompt(context, {
      question: 'q',
      quoteText: 'X'.repeat(20_000),
    })
    expect(overlong.user).toContain('X'.repeat(12_000))
    expect(overlong.user).not.toContain('X'.repeat(12_001))
  })

  it('attaches context coverage to streaming answers', async () => {
    async function* stream() {
      yield {
        type: 'text-delta',
        text: '三遍阅读法帮助初学者 [p.1]「The three-pass approach helps beginners read papers efficiently.」',
      }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
    const answer = await collectStreamAnswer(stream(), context)
    expect(answer.answer).toContain('三遍阅读法帮助初学者 [p.1]')
    expect(answer.answer).not.toContain('The three-pass approach helps')
    expect(answer.context?.includedPages).toEqual([1, 2, 3])
    expect(answer.context?.truncated).toBe(false)
    expect(answer.citations[0]).toMatchObject({ page: 1, verified: true, tier: 'exact' })
  })

  it('parses unique valid page citations', () => {
    expect(parsePageCitations('结论 [p.2]，方法 [p.1]，再看 [p.2]，无效 [p.99]。', 3)).toEqual([
      2, 1,
    ])
    expect(parsePageCitations('没有引用', 3)).toEqual([])
  })
})

describe('verified chat citations', () => {
  const context = buildPaperContext({
    id: 'x',
    title: 'How to Read a Paper',
    authors: ['Keshav'],
    pages: [
      pageOf(
        1,
        'Pass one gives a bird view. The three-pass approach helps beginners read papers efficiently.',
      ),
      pageOf(2, 'Pass two grasps the content. Key ideas can be summarized in a few sentences.'),
      pageOf(3, 'Experiments show a 12.5% improvement over the baseline (p < 0.05).'),
    ],
    pageCount: 3,
    pdfMtimeMs: 1,
  })

  it('verifies a verbatim quote and cleans the answer marker to the real page', () => {
    const result = finalizeChatAnswer(
      context,
      '三遍阅读法对初学者很有帮助 [p.1]「The three-pass approach helps beginners read papers efficiently.」。',
    )
    expect(result.answer).toBe('三遍阅读法对初学者很有帮助 [p.1]。')
    expect(result.citations).toHaveLength(1)
    const citation = result.citations[0]
    expect(citation).toMatchObject({ verified: true, page: 1, label: '第 1 页', tier: 'exact' })
    expect(citation?.quote).toBe('The three-pass approach helps beginners read papers efficiently.')
    expect(citation?.matchedText).toBe(
      'The three-pass approach helps beginners read papers efficiently.',
    )
    expect(citation?.claim).toBe('三遍阅读法对初学者很有帮助')
    expect(result.context?.includedPages).toEqual([1, 2, 3])
    expect(result.context?.truncated).toBe(false)
  })

  it('marks a fabricated quote unverified and strips the fabricated quote text', () => {
    const result = finalizeChatAnswer(
      context,
      '作者声称准确率提升到 99% [p.2]「The proposed module reaches 99% accuracy on every dataset.」。',
    )
    expect(result.citations).toHaveLength(1)
    expect(result.citations[0]).toMatchObject({ verified: false, page: 2 })
    expect(result.citations[0]?.reason).toContain('未在')
    expect(result.answer).toBe('作者声称准确率提升到 99% [未在原文定位]。')
    expect(result.answer).not.toContain('99% accuracy on every dataset')
    expect(result.answer).not.toContain('[p.2]')
  })

  it('locates a real quote on its actual page when the model mislabels the page', () => {
    const result = finalizeChatAnswer(
      context,
      '第一遍只是鸟瞰全文 [p.3]「Pass one gives a bird view.」',
    )
    expect(result.citations).toHaveLength(1)
    expect(result.citations[0]).toMatchObject({
      verified: true,
      page: 1,
      claimedPage: 3,
      label: '第 1 页',
      tier: 'exact',
    })
    expect(result.answer).toBe('第一遍只是鸟瞰全文 [p.1]')
  })

  it('keeps legacy no-quote markers as unverified citations but never as trusted answer citations', () => {
    const result = finalizeChatAnswer(
      context,
      '三遍阅读法 [p.1]，第二遍抓内容 [p.2]，无效 [p.99]。',
    )
    expect(result.citations.map((item) => item.page)).toEqual([1, 2])
    expect(result.citations.every((item) => item.verified === false)).toBe(true)
    expect(result.citations[0]?.reason).toContain('未提供原文引文')
    expect(result.answer).toBe(
      '三遍阅读法 [未在原文定位]，第二遍抓内容 [未在原文定位]，无效 [未在原文定位]。',
    )
  })

  it('drops an unverified out-of-range citation but cleans the marker', () => {
    const result = finalizeChatAnswer(
      context,
      '编造的内容 [p.99]「This text does not exist anywhere.」',
    )
    expect(result.citations).toEqual([])
    expect(result.answer).toBe('编造的内容 [未在原文定位]')
  })

  it('locates a real quote on its actual page even when the claimed page is out of range', () => {
    const result = finalizeChatAnswer(
      context,
      '结果显著 [p.99]「Experiments show a 12.5% improvement over the baseline (p < 0.05).」',
    )
    expect(result.citations[0]).toMatchObject({ verified: true, page: 3, claimedPage: 99 })
    expect(result.answer).toBe('结果显著 [p.3]')
  })

  it('rejects quotes shorter than four normalized characters', () => {
    const result = finalizeChatAnswer(context, '太短 [p.1]「ab」')
    expect(result.citations[0]).toMatchObject({ verified: false, page: 1 })
    expect(result.citations[0]?.reason).toContain('过短')
    expect(result.answer).toBe('太短 [未在原文定位]')
  })

  it('supports curly and straight double-quoted evidence and multiple citations', () => {
    const result = finalizeChatAnswer(
      context,
      '第一遍鸟瞰 [p.1]“Pass one gives a bird view.”；第二遍抓内容 [p.2]"Key ideas can be summarized in a few sentences."；第三遍理解 [p.2]「Pass two grasps the content.」',
    )
    expect(result.citations).toHaveLength(3)
    expect(result.citations.map((item) => item.verified)).toEqual([true, true, true])
    expect(result.citations.map((item) => item.page)).toEqual([1, 2, 2])
    expect(result.answer).toContain('[p.1]')
    expect(result.answer).toContain('[p.2]')
    expect(result.answer).not.toContain('[未在原文定位]')
  })

  it('answers through the llm port with coverage and verification results', async () => {
    const answer = await askPaper(
      context,
      { question: '核心方法？', mode: 'evidence' },
      {
        llm: {
          complete: async () =>
            '三遍阅读法帮助初学者 [p.1]「The three-pass approach helps beginners read papers efficiently.」，第二遍抓内容 [p.2]。',
        },
      },
    )
    expect(answer.answer).toContain('三遍阅读法帮助初学者 [p.1]')
    expect(answer.answer).toContain('第二遍抓内容 [未在原文定位]')
    expect(answer.citations.map((item) => item.page)).toEqual([1, 2])
    expect(answer.citations[0]?.verified).toBe(true)
    expect(answer.citations[1]?.verified).toBe(false)
    expect(answer.contextChars).toBeGreaterThan(0)
    expect(answer.context?.includedPages).toEqual([1, 2, 3])
    expect(answer.context?.truncated).toBe(false)
  })
})
