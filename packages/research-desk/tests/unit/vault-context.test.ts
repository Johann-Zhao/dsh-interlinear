import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  askPaper,
  buildChatPrompt,
  buildContextText,
  parsePageCitations,
} from '../../src/host/vault/chat'
import { noteFilePath, pdfFilePath, vaultPaths } from '../../src/host/vault/config'
import { buildPaperContext, extractKeywords, prepareContext } from '../../src/host/vault/context'
import { renderNote } from '../../src/host/vault/note'
import type { VaultReader } from '../../src/host/vault/reader'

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

describe('chat prompt and citations', () => {
  const context = buildPaperContext({
    id: 'x',
    title: 'How to Read a Paper',
    authors: ['Keshav'],
    pages: [pageOf(1, 'Pass one gives a bird view.'), pageOf(2, 'Pass two grasps the content.')],
    pageCount: 2,
    pdfMtimeMs: 1,
  })

  it('injects title, page markers and the question into the prompt', () => {
    const prompt = buildChatPrompt(context, { question: '这篇论文讲什么？' })
    expect(prompt.user).toContain('How to Read a Paper')
    expect(prompt.user).toContain('[第 1 页]')
    expect(prompt.user).toContain('Pass one gives a bird view.')
    expect(prompt.user).toContain('这篇论文讲什么？')
    expect(prompt.system).toContain('[p.N]')
  })

  it('adds the quote chip and recent history', () => {
    const prompt = buildChatPrompt(context, {
      question: '这句什么意思？',
      quoteText: 'Pass two grasps the content.',
      quotePage: 2,
      history: [
        { role: 'user', content: '第一问' },
        { role: 'assistant', content: '第一答' },
      ],
    })
    expect(prompt.user).toContain('（p.2）')
    expect(prompt.user).toContain('Pass two grasps the content.')
    expect(prompt.user).toContain('第一答')
  })

  it('truncates context above the character budget', () => {
    const huge = buildPaperContext({
      id: 'x',
      title: 'Huge',
      authors: [],
      pages: [pageOf(1, 'a'.repeat(200_000))],
      pageCount: 1,
      pdfMtimeMs: 1,
    })
    const text = buildContextText(huge)
    expect(text).toContain('超出上下文预算')
  })

  it('parses unique valid page citations', () => {
    expect(parsePageCitations('结论 [p.2]，方法 [p.1]，再看 [p.2]，无效 [p.99]。', 3)).toEqual([
      2, 1,
    ])
    expect(parsePageCitations('没有引用', 3)).toEqual([])
  })

  it('answers through the llm port and keeps citations', async () => {
    const answer = await askPaper(
      context,
      { question: '核心方法？' },
      {
        llm: {
          complete: async () => '三遍阅读法 [p.1]，第二遍抓内容 [p.2]。',
        },
      },
    )
    expect(answer.answer).toContain('三遍阅读法')
    expect(answer.citations.map((item) => item.page)).toEqual([1, 2])
    expect(answer.contextChars).toBeGreaterThan(0)
  })
})
