import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { glossaryVersion } from '../../src/host/content/phm-glossary.js'
import { PARSER_VERSION, parsePdf } from '../../src/host/ingest/parse.js'
import type { LlmTextPort, LlmTextRequest } from '../../src/host/llm/port.js'
import { PAPER_TRANSLATE_PROMPT_VERSION } from '../../src/host/llm/prompts.js'
import {
  filterPageBlocks,
  getTranslationSummary,
  looksLikeReferencePage,
  pageSkipReason,
  translatePaperPage,
} from '../../src/host/translate/paper.js'
import { vaultPaths } from '../../src/host/vault/config.js'
import type { ParsedPage } from '../../src/shared/documents.js'

let vaultRoot: string

beforeEach(async () => {
  vaultRoot = await mkdtemp(path.join(os.tmpdir(), 'rd-translate-'))
})

afterEach(async () => {
  await rm(vaultRoot, { recursive: true, force: true })
})

interface BlockInput {
  text: string
  headingLevel?: 1 | 2 | 3
}

function makePage(page: number, blocks: BlockInput[], text?: string): ParsedPage {
  const pageText = text ?? blocks.map((block) => block.text).join('\n')
  let start = 0
  return {
    page,
    width: 595,
    height: 793,
    text: pageText,
    lines: [],
    blocks: blocks.map((block, index) => {
      const entry = {
        id: `p${page}-b${index}`,
        page,
        start,
        end: start + block.text.length,
        text: block.text,
        rect: { x: 0, y: 0, width: 100, height: 10 },
        ...(block.headingLevel === undefined ? {} : { headingLevel: block.headingLevel }),
      }
      start = entry.end + 1
      return entry
    }),
  }
}

function fakeLlm(): LlmTextPort & { calls: LlmTextRequest[] } {
  const llm = {
    calls: [] as LlmTextRequest[],
    async complete(request: LlmTextRequest): Promise<string> {
      llm.calls.push(request)
      const ids = [...request.user.matchAll(/\[\[(b\d+)\]\]/g)].map((match) => match[1])
      const result: Record<string, string> = {}
      for (const id of ids) result[id as string] = `中文 ${id}`
      return JSON.stringify(result)
    },
  }
  return llm
}

const context = { id: 'paper-1', title: 'Test Paper', pdfMtimeMs: 123 }

describe('pageSkipReason', () => {
  it('skips Chinese pages and empty pages', () => {
    expect(pageSkipReason(makePage(1, [{ text: '这是一个中文段落，'.repeat(30) }]))).toBe('chinese')
    expect(pageSkipReason(makePage(1, [{ text: 'short' }]))).toBe('empty')
    expect(
      pageSkipReason(
        makePage(1, [
          { text: 'This is a long English paragraph about bearings and faults. '.repeat(5) },
        ]),
      ),
    ).toBeUndefined()
  })
})

describe('filterPageBlocks', () => {
  it('keeps body/captions and skips formulas, tables, headers', () => {
    const page = makePage(1, [
      { text: 'Advanced Engineering Informatics 61 (2024) 102514' },
      { text: 'Intro paragraph about cloud-edge TTA and vibration signals for diagnosis.' },
      { text: 'Fig. 1. The overall framework of DtCC for cloud-edge TTA.' },
      { text: 'x = a + b = 2.0 (1)' },
      { text: 'Fault Label 0 1 2 3 4 5 6 7 8 9' },
      { text: '1. Introduction', headingLevel: 1 },
    ])
    const filtered = filterPageBlocks(page)
    expect(filtered.blocks.map((block) => block.text)).toEqual([
      'Intro paragraph about cloud-edge TTA and vibration signals for diagnosis.',
      'Fig. 1. The overall framework of DtCC for cloud-edge TTA.',
      '1. Introduction',
    ])
  })

  it('cuts everything from a References heading onward', () => {
    const page = makePage(13, [
      { text: 'Conclusion paragraph.' },
      { text: 'References', headingLevel: 1 },
      { text: '[1] A. Author, A paper title, Journal 1 (2020) 1-2.' },
    ])
    const filtered = filterPageBlocks(page)
    expect(filtered.cutAtReferences).toBe(true)
    expect(filtered.blocks).toHaveLength(1)
  })
})

describe('translatePaperPage', () => {
  const page = makePage(
    2,
    [
      { text: 'Cloud-edge test-time adaptation is useful for online fault diagnosis.' },
      { text: 'Fig. 2. Accuracy comparison on three datasets.' },
    ],
    'Cloud-edge test-time adaptation is useful for online fault diagnosis and deployment on industrial edge devices. '.repeat(
      3,
    ),
  )

  it('translates once and serves the second request from cache', async () => {
    const llm = fakeLlm()
    const first = await translatePaperPage(vaultRoot, context, page, { llm })
    expect(first.blocks).toHaveLength(2)
    expect(llm.calls).toHaveLength(1)
    const second = await translatePaperPage(vaultRoot, context, page, { llm })
    expect(second).toEqual(first)
    expect(llm.calls).toHaveLength(1)
    const summary = getTranslationSummary(vaultRoot, context)
    expect(summary.cachedPages).toEqual([2])
    const file = path.join(
      vaultPaths(vaultRoot).translationsDir,
      PAPER_TRANSLATE_PROMPT_VERSION,
      'paper-1.json',
    )
    expect(JSON.parse(await readFile(file, 'utf8')).promptVersion).toBe(
      PAPER_TRANSLATE_PROMPT_VERSION,
    )
  })

  it('retranslates when forced', async () => {
    const llm = fakeLlm()
    await translatePaperPage(vaultRoot, context, page, { llm })
    await translatePaperPage(vaultRoot, context, page, { llm, force: true })
    expect(llm.calls).toHaveLength(2)
  })

  it('reads the cache and resumes a budgeted refresh without repeating completed blocks', async () => {
    const llm = fakeLlm()
    const [body, caption] = page.blocks
    if (!body || !caption) throw new Error('fixture must contain two blocks')
    const cold = await translatePaperPage(vaultRoot, context, page, { cacheOnly: true })
    expect(cold.blocks).toEqual([])
    expect(cold.missingBlockIds).toEqual([body.id, caption.id])
    const first = await translatePaperPage(vaultRoot, context, page, { llm, blockBudget: 1 })
    expect(first.blocks.map(({ id }) => id)).toEqual([body.id])
    expect(first.missingBlockIds).toEqual([caption.id])
    expect(getTranslationSummary(vaultRoot, context).partialPages).toEqual([2])
    expect(await translatePaperPage(vaultRoot, context, page, { cacheOnly: true })).toEqual(first)
    expect(llm.calls).toHaveLength(1)
    const second = await translatePaperPage(vaultRoot, context, page, { llm, blockBudget: 1 })
    expect(second.blocks).toHaveLength(2)
    expect(second.missingBlockIds).toBeUndefined()
    expect(llm.calls[1]?.user).not.toContain(body.text)
    expect(await translatePaperPage(vaultRoot, context, page, {})).toEqual(second)
    const refreshing = await translatePaperPage(vaultRoot, context, page, {
      llm,
      force: true,
      blockBudget: 1,
    })
    expect(refreshing.blocks).toHaveLength(2)
    expect(refreshing.missingBlockIds).toEqual([caption.id])
    await translatePaperPage(vaultRoot, context, page, { llm, blockBudget: 1 })
    expect(llm.calls[3]?.user).not.toContain(body.text)
    expect(llm.calls).toHaveLength(4)
  })

  it('retains a partial response when the missing-only retry is invalid', async () => {
    const [body, caption] = page.blocks
    if (!body || !caption) throw new Error('fixture must contain two blocks')
    const requests: LlmTextRequest[] = []
    const llm = {
      async complete(request: LlmTextRequest) {
        requests.push(request)
        return requests.length === 1 ? '{"b1":"正文"}' : 'broken JSON'
      },
    }
    const first = await translatePaperPage(vaultRoot, context, page, { llm })
    expect(first.blocks).toEqual([{ id: body.id, zh: '正文' }])
    expect(first.missingBlockIds).toEqual([caption.id])
    expect(requests).toHaveLength(2)
    expect(requests[1]?.user).not.toContain(body.text)
    const next = fakeLlm()
    const second = await translatePaperPage(vaultRoot, context, page, { llm: next })
    expect(second.blocks[0]).toEqual(first.blocks[0])
    expect(second.missingBlockIds).toBeUndefined()
    expect(next.calls[0]?.user).not.toContain(body.text)
  })

  it('shares body translations across reference modes and keeps both variants', async () => {
    const llm = fakeLlm()
    const mixed = makePage(5, [
      { text: 'A complete body paragraph ends here.' },
      { text: '8. References', headingLevel: 1 },
      { text: '[1] Example reference entry with a title.' },
    ])
    const body = await translatePaperPage(vaultRoot, context, mixed, { llm })
    const withReferences = await translatePaperPage(vaultRoot, context, mixed, {
      llm,
      includeReferences: true,
    })
    expect(body.hasReferences).toBe(true)
    expect(body.blocks).toHaveLength(1)
    expect(withReferences.blocks).toHaveLength(3)
    expect(llm.calls[1]?.user).not.toContain(mixed.blocks[0]?.text)
    expect(await translatePaperPage(vaultRoot, context, mixed, { llm })).toEqual(body)
    expect(
      await translatePaperPage(vaultRoot, context, mixed, { llm, includeReferences: true }),
    ).toEqual(withReferences)
    expect(llm.calls).toHaveLength(2)
  })

  it('preserves independent pages written concurrently', async () => {
    const llm = fakeLlm()
    const another = makePage(10, [{ text: 'Another body page with a full scientific statement.' }])
    await Promise.all([
      translatePaperPage(vaultRoot, context, page, { llm }),
      translatePaperPage(vaultRoot, context, another, { llm }),
      translatePaperPage(vaultRoot, context, page, { llm }),
    ])
    expect(getTranslationSummary(vaultRoot, context).cachedPages).toEqual([2, 10])
    expect(llm.calls).toHaveLength(2)
  })

  it('stops a stalled model call at the timeout, keeps partial progress and does not poison the page', async () => {
    let sawAbort = false
    const stalled = {
      async complete(_request: LlmTextRequest, signal?: AbortSignal): Promise<string> {
        return new Promise<string>((_resolve, reject) => {
          signal?.addEventListener(
            'abort',
            () => {
              sawAbort = true
              reject(signal.reason)
            },
            { once: true },
          )
        })
      },
    }
    await expect(
      translatePaperPage(vaultRoot, context, page, { llm: stalled, timeoutMs: 15 }),
    ).rejects.toThrow('翻译模型超过')
    expect(sawAbort).toBe(true)

    const healthy = fakeLlm()
    const recovered = await translatePaperPage(vaultRoot, context, page, { llm: healthy })
    expect(recovered.blocks).toHaveLength(2)
    expect(healthy.calls).toHaveLength(1)
    expect(getTranslationSummary(vaultRoot, context).cachedPages).toEqual([2])
  })

  it('skips reference pages without calling the model', async () => {
    const llm = fakeLlm()
    const referenceBlocks = Array.from({ length: 10 }, (_, index) => ({
      text: `[${index + 1}] A. Author, A paper title, Journal, 2020.`,
    }))
    const referenceText = referenceBlocks.map((block) => block.text).join('\n')
    const refPage = makePage(14, referenceBlocks, referenceText)
    const result = await translatePaperPage(vaultRoot, context, refPage, { llm })
    expect(result.skipped).toBe('references')
    expect(llm.calls).toHaveLength(0)
  })
})

describe('looksLikeReferencePage', () => {
  it('detects continuation pages of a reference list', () => {
    const blocks = Array.from({ length: 10 }, (_, index) => ({
      text: `[${index + 1}] Author, Title, Journal, 2020.`,
    }))
    expect(looksLikeReferencePage(makePage(14, blocks))).toBe(true)
  })
})

describe('real PDF translation classification', () => {
  it('reuses eligible legacy translations offline and preserves untouched v1 pages', async () => {
    const file = new URL('../fixtures/arxiv-1706-03762-attention.pdf', import.meta.url)
    const { pages } = await parsePdf(new Uint8Array(await readFile(file)))
    const last = pages[12] as ParsedPage
    const another = makePage(16, [{ text: 'Another body page with a complete statement.' }])
    const stale = makePage(17, [{ text: 'This cached page has changed since translation.' }])
    const legacy = path.join(vaultPaths(vaultRoot).translationsDir, `${context.id}.json`)
    const oldPage = (page: ParsedPage, text = page.text) => ({
      page: page.page,
      sourceHash: createHash('sha1').update(text.replace(/\r\n/g, '\n').trim()).digest('hex'),
      blocks: page.blocks.map(({ id }) => ({ id, zh: `旧译 ${id}` })),
      updatedAt: '2026-01-15T00:00:00.000Z',
    })
    const oldContent = JSON.stringify({
      id: context.id,
      pdfMtimeMs: context.pdfMtimeMs,
      parserVersion: PARSER_VERSION,
      promptVersion: 'paper-translate-v1',
      glossaryVersion: glossaryVersion(),
      updatedAt: '2026-01-15T00:00:00.000Z',
      pages: [oldPage(last), oldPage(another), oldPage(stale, 'different source')],
    })
    await mkdir(path.dirname(legacy), { recursive: true })
    await writeFile(legacy, oldContent)

    const heading = last.blocks.find(({ text }) => text.startsWith('Attention Visualizations'))
    const caption = last.blocks.find(({ text }) => text.startsWith('Figure 3:'))
    if (!heading || !caption) throw new Error('fixture must contain heading and caption')
    const offline = await translatePaperPage(vaultRoot, context, last, {})
    expect(offline.blocks).toEqual([{ id: caption.id, zh: `旧译 ${caption.id}` }])
    expect(offline.missingBlockIds).toEqual([heading.id])
    const llm = fakeLlm()
    const refreshed = await translatePaperPage(vaultRoot, context, last, { llm })
    expect(refreshed.blocks).toHaveLength(2)
    expect(refreshed.missingBlockIds).toBeUndefined()
    expect(llm.calls).toHaveLength(1)
    expect(llm.calls[0]?.user).not.toContain(caption.text)
    expect(
      (await translatePaperPage(vaultRoot, context, another, { cacheOnly: true })).blocks,
    ).toEqual(oldPage(another).blocks)
    expect(
      (await translatePaperPage(vaultRoot, context, stale, { cacheOnly: true })).blocks,
    ).toEqual([])
    expect(await readFile(legacy, 'utf8')).toBe(oldContent)
  })

  it('keeps Attention captions and skips figure labels, tables, authors and references', async () => {
    const file = new URL('../fixtures/arxiv-1706-03762-attention.pdf', import.meta.url)
    const { pages } = await parsePdf(new Uint8Array(await readFile(file)))
    const eligible = (page: number) =>
      filterPageBlocks(pages[page - 1] as ParsedPage).blocks.map(({ text }) => text)
    expect(eligible(1).join('\n')).toContain('Attention Is All You Need')
    expect(eligible(1).join('\n')).not.toMatch(/@google\.com|arXiv:1706/)
    expect(eligible(9).join('\n')).not.toContain('4.89 25.5 80')
    expect(eligible(10).join('\n')).not.toContain('Layer normalization')
    expect(looksLikeReferencePage(pages[10] as ParsedPage)).toBe(true)
    expect(eligible(13)).toEqual(['Attention Visualizations', expect.stringMatching(/^Figure 3:/)])
    expect(eligible(14)).toEqual([expect.stringMatching(/^Figure 4:/)])
    const page = pages[12] as ParsedPage
    const translated = await translatePaperPage(vaultRoot, context, page, { llm: fakeLlm() })
    expect(translated.blocks[0]).toMatchObject({
      id: page.blocks[0]?.id,
      sourceText: 'Attention Visualizations',
    })
    expect(
      (await translatePaperPage(vaultRoot, context, page, { cacheOnly: true })).blocks,
    ).toEqual(translated.blocks)
  })

  it('preserves numbered body items and finds Keshav references', async () => {
    const file = new URL('../fixtures/keshav-2007-how-to-read-a-paper.pdf', import.meta.url)
    const { pages } = await parsePdf(new Uint8Array(await readFile(file)))
    const first = filterPageBlocks(pages[0] as ParsedPage)
      .blocks.map(({ text }) => text)
      .join('\n')
    expect(first).toContain('1. Carefully read the title')
    expect(first).not.toContain('University of Waterloo')
    expect(filterPageBlocks(pages[1] as ParsedPage).cutAtReferences).toBe(true)
    expect(looksLikeReferencePage(pages[2] as ParsedPage)).toBe(true)
  })
})
