import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_PHM_GLOSSARY, glossaryVersion } from '../../src/host/content/phm-glossary.js'
import { PARSER_VERSION, parsePdf } from '../../src/host/ingest/parse.js'
import type { LlmTextPort, LlmTextRequest } from '../../src/host/llm/port.js'
import {
  PAPER_TRANSLATE_PROMPT_VERSION,
  PAPER_TRANSLATE_SEGMENTATION_VERSION,
  PAPER_TRANSLATE_WHOLE_BLOCK_VERSION,
} from '../../src/host/llm/prompts.js'
import {
  filterPageBlocks,
  getTranslationSummary,
  legacyCachedPageView,
  looksLikeReferencePage,
  pageSkipReason,
  selectTranslationBatch,
  translatePaperPage,
} from '../../src/host/translate/paper.js'
import { vaultPaths } from '../../src/host/vault/config.js'
import type { ParsedPage, TextBlock } from '../../src/shared/documents.js'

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

function styledPage(
  pageNumber: number,
  specs: Array<{ text: string; size?: number; headingLevel?: 1 | 2 | 3 }>,
): ParsedPage {
  let text = ''
  const lines: ParsedPage['lines'] = []
  const blocks: ParsedPage['blocks'] = []
  specs.forEach((spec, index) => {
    const start = text.length
    if (index > 0) text += '\n'
    text += spec.text
    const adjusted = index === 0 ? 0 : start + 1
    const size = spec.size ?? 10
    const rect = { x: 54, y: 700 - index * 20, width: 400, height: size }
    lines.push({
      page: pageNumber,
      text: spec.text,
      start: adjusted,
      end: text.length,
      rect,
      fontSize: size,
    })
    blocks.push({
      id: `p${pageNumber}-b${index}`,
      page: pageNumber,
      start: adjusted,
      end: text.length,
      text: spec.text,
      rect,
      ...(spec.headingLevel === undefined ? {} : { headingLevel: spec.headingLevel }),
    })
  })
  return { page: pageNumber, width: 595, height: 793, text, lines, blocks }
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

  it('skips tiny figure labels, contributor credits and equation fragments', () => {
    const page = styledPage(6, [
      { text: 'Main body paragraph describes the experiment and its results.' },
      { text: 'GPT-astra 80.6%', size: 5.2 },
      { text: 'Contributors Alice Smith, Bob Jones' },
      { text: 'Advisor Jianyu Chen' },
      { text: 'log pθ (yt | ht). (2)' },
      { text: 'x + 1 = 3 and writes' },
    ])
    const filtered = filterPageBlocks(page)
    expect(filtered.blocks.map((block) => block.id)).toEqual(['p6-b0'])
    expect(filtered.skipped?.map((entry) => entry.reason)).toContain('figure-or-table-label')
    expect(filtered.skipped?.map((entry) => entry.reason)).toContain('non-prose')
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
    // Reference-bearing pages complete per variant; a body-only cache is not
    // reported as complete when the reader asked to include references.
    expect(getTranslationSummary(vaultRoot, context).cachedPages).toEqual([5])
    expect(
      getTranslationSummary(vaultRoot, context, DEFAULT_PHM_GLOSSARY, {
        includeReferences: true,
      }).cachedPages,
    ).toEqual([])
    const withReferences = await translatePaperPage(vaultRoot, context, mixed, {
      llm,
      includeReferences: true,
    })
    expect(body.hasReferences).toBe(true)
    expect(body.blocks).toHaveLength(1)
    expect(withReferences.blocks).toHaveLength(3)
    expect(llm.calls[1]?.user).not.toContain(mixed.blocks[0]?.text)
    expect(
      getTranslationSummary(vaultRoot, context, DEFAULT_PHM_GLOSSARY, {
        includeReferences: true,
      }).cachedPages,
    ).toEqual([5])
    expect(getTranslationSummary(vaultRoot, context).cachedPages).toEqual([5])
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

  it('detects author-year reference continuations without [n] markers', () => {
    const page = styledPage(
      11,
      Array.from({ length: 8 }, (_, index) => ({
        text: `Hausman, K., Ichter, B., Title ${index}, Journal, 2026.`,
      })),
    )
    expect(looksLikeReferencePage(page)).toBe(true)
  })
})

describe('legacy cache compatibility view', () => {
  const noisyPage = () =>
    styledPage(6, [
      { text: 'Main body paragraph describes the experiment and its results.' },
      { text: 'GPT-astra 80.6%', size: 5.2 },
      { text: 'Contributors Alice Smith, Bob Jones' },
      { text: 'log pθ (yt | ht). (2)' },
    ])

  it('drops non-prose old blocks from the view while preserving the cached data', () => {
    const page = noisyPage()
    const cached = {
      page: 6,
      sourceHash: 'hash',
      includeReferences: false,
      blocks: page.blocks.map(({ id }) => ({ id, zh: `旧译 ${id}` })),
      missingBlockIds: ['p6-b1'],
      updatedAt: '2026-12-01T00:00:00.000Z',
    }
    const before = JSON.stringify(cached)
    const view = legacyCachedPageView(page, cached, false)
    expect(view.blocks.map(({ id }) => id)).toEqual(['p6-b0'])
    expect(view.retainedBlockIds).toEqual(['p6-b1', 'p6-b2', 'p6-b3'])
    expect(view.missingBlockIds).toBeUndefined()
    expect(JSON.stringify(cached)).toBe(before)
  })

  it('turns a cached author-year reference continuation into an explicit skipped original page', () => {
    const page = styledPage(
      11,
      Array.from({ length: 8 }, (_, index) => ({
        text: `Hausman, K., Ichter, B., Title ${index}, Journal, 2026.`,
      })),
    )
    const cached = {
      page: 11,
      sourceHash: 'hash',
      includeReferences: false,
      blocks: page.blocks.map(({ id }) => ({ id, zh: `旧译 ${id}` })),
      updatedAt: '2026-12-01T00:00:00.000Z',
    }
    const view = legacyCachedPageView(page, cached, false)
    expect(view.skipped).toBe('references')
    expect(view.hasReferences).toBe(true)
    expect(view.blocks).toEqual([])
    expect(cached.blocks).toHaveLength(8)
  })

  it('keeps translatable body when a references section only starts mid-page', () => {
    const page = styledPage(10, [
      { text: 'Conclusion body paragraph stays translatable in place.' },
      { text: 'References', headingLevel: 1 },
      { text: 'Hausman, K., Ichter, B., Journal, 2026.' },
      { text: 'Black, K., Brown, N., Conference, 2025.' },
    ])
    const cached = {
      page: 10,
      sourceHash: 'hash',
      includeReferences: false,
      blocks: page.blocks.map(({ id }) => ({ id, zh: `旧译 ${id}` })),
      updatedAt: '2026-12-01T00:00:00.000Z',
    }
    const view = legacyCachedPageView(page, cached, false)
    expect(view.skipped).toBeUndefined()
    expect(view.hasReferences).toBe(true)
    expect(view.blocks.map(({ id }) => id)).toEqual(['p10-b0'])
    expect(view.retainedBlockIds).toEqual(['p10-b1', 'p10-b2', 'p10-b3'])
  })

  it('returns the compatibility view from the cacheOnly legacy path without rewriting the file', async () => {
    const page = noisyPage()
    const dir = vaultPaths(vaultRoot).translationsDir
    const wholeDir = path.join(dir, PAPER_TRANSLATE_WHOLE_BLOCK_VERSION)
    await mkdir(wholeDir, { recursive: true })
    const sourceHash = createHash('sha1')
      .update(JSON.stringify([page.text, page.blocks.map(({ id, text }) => [id, text])]))
      .digest('hex')
    const cached = {
      page: 6,
      includeReferences: false,
      sourceHash,
      updatedAt: '2026-12-01T00:00:00.000Z',
      blocks: page.blocks.map(({ id }) => ({ id, zh: `旧译 ${id}` })),
    }
    const content = JSON.stringify({
      id: context.id,
      pdfMtimeMs: context.pdfMtimeMs,
      parserVersion: PARSER_VERSION,
      promptVersion: PAPER_TRANSLATE_WHOLE_BLOCK_VERSION,
      glossaryVersion: glossaryVersion(),
      updatedAt: '2026-12-01T00:00:00.000Z',
      pages: [cached],
    })
    const file = path.join(wholeDir, `${context.id}.json`)
    await writeFile(file, content)
    const llm = fakeLlm()
    const view = await translatePaperPage(vaultRoot, context, page, { llm })
    expect(llm.calls).toHaveLength(0)
    expect(view.blocks.map(({ id }) => id)).toEqual(['p6-b0'])
    expect(view.retainedBlockIds).toEqual(['p6-b1', 'p6-b2', 'p6-b3'])
    expect(await readFile(file, 'utf8')).toBe(content)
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

function linedPage(pageNumber: number): ParsedPage {
  const specs: Array<{ text: string; y: number; size?: number }> = [
    { text: '1. Introduction', y: 700, size: 12 },
    { text: 'First paragraph line one discusses bearing fault diagnosis.', y: 680 },
    { text: 'line two continues the first paragraph of this page.', y: 668 },
    { text: 'Second paragraph starts with a sentence ending here.', y: 650 },
    { text: 'and it finishes with a final short line.', y: 638 },
  ]
  let text = ''
  const lines = specs.map((spec, index) => {
    if (index > 0) text += '\n'
    const start = text.length
    text += spec.text
    const size = spec.size ?? 10
    return {
      page: pageNumber,
      text: spec.text,
      start,
      end: text.length,
      rect: { x: 54, y: spec.y, width: 420, height: size },
      fontSize: size,
    }
  })
  const block: TextBlock = {
    id: `p${pageNumber}-b0`,
    page: pageNumber,
    start: 0,
    end: text.length,
    text: specs.map((spec) => spec.text).join(' '),
    rect: { x: 54, y: 638, width: 420, height: 74 },
    headingLevel: 1,
  }
  return { page: pageNumber, width: 612, height: 792, text, lines, blocks: [block] }
}

describe('structured translation units and legacy cache compatibility (P1)', () => {
  it('splits new translations into stable heading/paragraph units and stores them in v3 only', async () => {
    const page = linedPage(6)
    const llm = fakeLlm()
    const result = await translatePaperPage(vaultRoot, context, page, { llm, blockBudget: 100 })
    expect(result.units).toBeDefined()
    expect(result.units?.map((unit) => unit.role)).toEqual(['heading', 'body', 'body'])
    expect(result.units?.map((unit) => unit.id)).toEqual(['p6-b0-u0', 'p6-b0-u1', 'p6-b0-u2'])
    expect(result.units?.[0]).toMatchObject({ parentId: 'p6-b0', sourceText: '1. Introduction' })
    expect(result.units?.[1]?.sourceText).toContain('First paragraph line one')
    expect(result.units?.[1]?.start).toBe(page.lines[1]?.start)
    expect(result.units?.[1]?.end).toBe(page.lines[2]?.end)
    expect(result.units?.every((unit) => (unit.zh ?? '').trim() !== '')).toBe(true)
    expect(result.missingUnitIds).toBeUndefined()
    expect(result.missingBlockIds).toBeUndefined()
    expect(result.segmentationVersion).toBe(PAPER_TRANSLATE_SEGMENTATION_VERSION)
    expect(result.blocks).toHaveLength(1)
    expect(result.blocks[0]?.zh.split('\n')).toHaveLength(3)
    const dir = vaultPaths(vaultRoot).translationsDir
    const v3 = JSON.parse(
      await readFile(path.join(dir, PAPER_TRANSLATE_PROMPT_VERSION, `${context.id}.json`), 'utf8'),
    )
    expect(v3.promptVersion).toBe(PAPER_TRANSLATE_PROMPT_VERSION)
    expect(v3.segmentationVersion).toBe(PAPER_TRANSLATE_SEGMENTATION_VERSION)
    expect(v3.pages[0].units).toHaveLength(3)
    await expect(
      readFile(path.join(dir, PAPER_TRANSLATE_WHOLE_BLOCK_VERSION, `${context.id}.json`), 'utf8'),
    ).rejects.toThrow()
    expect(getTranslationSummary(vaultRoot, context).cachedPages).toEqual([6])
  })

  it('keeps a complete v2 whole-block cache visible until every structured unit of a forced refresh is ready', async () => {
    const page = linedPage(6)
    const dir = vaultPaths(vaultRoot).translationsDir
    const wholeDir = path.join(dir, PAPER_TRANSLATE_WHOLE_BLOCK_VERSION)
    await mkdir(wholeDir, { recursive: true })
    const sourceHash = createHash('sha1')
      .update(JSON.stringify([page.text, page.blocks.map(({ id, text }) => [id, text])]))
      .digest('hex')
    const oldBlocks = page.blocks.map(({ id }) => ({ id, zh: '旧整块译文' }))
    const v2Content = JSON.stringify({
      id: context.id,
      pdfMtimeMs: context.pdfMtimeMs,
      parserVersion: PARSER_VERSION,
      promptVersion: PAPER_TRANSLATE_WHOLE_BLOCK_VERSION,
      glossaryVersion: glossaryVersion(),
      updatedAt: '2026-12-01T00:00:00.000Z',
      pages: [
        {
          page: 6,
          includeReferences: false,
          sourceHash,
          updatedAt: '2026-12-01T00:00:00.000Z',
          blocks: oldBlocks,
        },
      ],
    })
    const wholeFile = path.join(wholeDir, `${context.id}.json`)
    await writeFile(wholeFile, v2Content)

    // A normal read keeps using the complete old cache with zero model calls.
    const llm = fakeLlm()
    expect(await translatePaperPage(vaultRoot, context, page, { llm })).toMatchObject({
      blocks: oldBlocks,
    })
    expect(llm.calls).toHaveLength(0)

    // One unit per forced-refresh call: the complete old block stays on screen.
    const first = await translatePaperPage(vaultRoot, context, page, {
      llm,
      force: true,
      blockBudget: 1,
    })
    expect(llm.calls).toHaveLength(1)
    expect(llm.calls[0]?.user).toContain('1. Introduction')
    expect(llm.calls[0]?.user).not.toContain('Second paragraph starts')
    expect(first.blocks).toEqual(oldBlocks)
    expect(first.units).toBeUndefined()
    expect(first.missingBlockIds).toEqual(['p6-b0'])
    expect(await readFile(wholeFile, 'utf8')).toBe(v2Content)
    expect(getTranslationSummary(vaultRoot, context).cachedPages).toEqual([6])

    const second = await translatePaperPage(vaultRoot, context, page, { llm, blockBudget: 1 })
    expect(llm.calls).toHaveLength(2)
    expect(second.blocks).toEqual(oldBlocks)
    expect(second.units).toBeUndefined()
    expect(second.missingBlockIds).toEqual(['p6-b0'])
    const v3File = path.join(dir, PAPER_TRANSLATE_PROMPT_VERSION, `${context.id}.json`)
    const persistedPartial = JSON.parse(await readFile(v3File, 'utf8')).pages[0]
    expect(persistedPartial.units.map((unit: { zh?: string }) => Boolean(unit.zh))).toEqual([
      true,
      true,
      false,
    ])
    expect(persistedPartial.missingUnitIds).toEqual(['p6-b0-u2'])

    const third = await translatePaperPage(vaultRoot, context, page, { llm, blockBudget: 1 })
    expect(llm.calls).toHaveLength(3)
    expect(third.units).toHaveLength(3)
    expect(third.missingUnitIds).toBeUndefined()
    expect(third.missingBlockIds).toBeUndefined()
    expect(third.blocks).toHaveLength(1)
    expect(third.blocks[0]?.zh.split('\n')).toHaveLength(3)
    expect(await readFile(wholeFile, 'utf8')).toBe(v2Content)
    expect(getTranslationSummary(vaultRoot, context).cachedPages).toEqual([6])
    // Once structured units are complete, later reads use them without the model.
    const reread = await translatePaperPage(vaultRoot, context, page, { llm })
    expect(reread.units).toHaveLength(3)
    expect(llm.calls).toHaveLength(3)
  })

  it('reports missing unit ids for a partially translated new page', async () => {
    const page = linedPage(6)
    const llm = {
      async complete(request: LlmTextRequest) {
        if (request.user.includes('First paragraph line one')) return 'broken JSON'
        return '{"b1":"引言"}'
      },
    }
    const result = await translatePaperPage(vaultRoot, context, page, { llm, blockBudget: 1 })
    expect(result.units?.map((unit) => unit.zh)).toEqual(['引言', undefined, undefined])
    expect(result.units?.[0]?.role).toBe('heading')
    expect(result.missingUnitIds).toEqual(['p6-b0-u1', 'p6-b0-u2'])
    expect(result.missingBlockIds).toEqual(['p6-b0'])
    expect(result.blocks).toEqual([])
  })
})

describe('first-paragraph speedup: checklist, priorities and character budget (docs/25 C)', () => {
  const item = (id: string, chars: number) => ({ id, text: 'x'.repeat(chars) })

  it('selectTranslationBatch puts valid priorities first and ignores unknown ids', () => {
    const pending = [item('a', 100), item('b', 300), item('c', 50), item('d', 20)]
    // c (priority) + a fit 200 chars within a 2-item budget; b is skipped.
    expect(
      selectTranslationBatch(pending, {
        priorityIds: ['c', 'ghost', 'c'],
        blockBudget: 2,
        maxSourceChars: 200,
      }).map((entry) => entry.id),
    ).toEqual(['c', 'a'])
    // Without a character budget the count budget applies as before.
    expect(selectTranslationBatch(pending, { blockBudget: 2 }).map((entry) => entry.id)).toEqual([
      'a',
      'b',
    ])
    // Unknown priorities fall back to natural order.
    expect(
      selectTranslationBatch(pending, { priorityIds: ['missing'], blockBudget: 1 }).map(
        (entry) => entry.id,
      ),
    ).toEqual(['a'])
  })

  it('always makes progress: the first prioritized unit runs even over the character budget', () => {
    const pending = [item('a', 900), item('b', 40), item('c', 40)]
    expect(
      selectTranslationBatch(pending, {
        priorityIds: ['a'],
        blockBudget: 3,
        maxSourceChars: 120,
      }).map((entry) => entry.id),
    ).toEqual(['a'])
    // A small title/heading after the lead paragraph still fits the same budget.
    expect(
      selectTranslationBatch(pending, {
        priorityIds: ['b', 'a', 'c'],
        blockBudget: 3,
        maxSourceChars: 120,
      }).map((entry) => entry.id),
    ).toEqual(['b', 'c'])
    expect(selectTranslationBatch([], { blockBudget: 2 })).toEqual([])
  })

  it('returns a read-only v3-shaped checklist on a full cache miss without writing or calling the model', async () => {
    const page = linedPage(6)
    const llm = fakeLlm()
    const checklist = await translatePaperPage(vaultRoot, context, page, { cacheOnly: true, llm })
    expect(llm.calls).toHaveLength(0)
    expect(checklist.units?.map((unit) => unit.id)).toEqual(['p6-b0-u0', 'p6-b0-u1', 'p6-b0-u2'])
    expect(checklist.units?.every((unit) => unit.zh === undefined)).toBe(true)
    expect(checklist.units?.[1]?.sourceText).toContain('First paragraph line one')
    expect(checklist.missingUnitIds).toEqual(['p6-b0-u0', 'p6-b0-u1', 'p6-b0-u2'])
    expect(checklist.missingBlockIds).toEqual(['p6-b0'])
    expect(checklist.blocks).toEqual([])
    expect(checklist.segmentationVersion).toBe(PAPER_TRANSLATE_SEGMENTATION_VERSION)
    const dir = vaultPaths(vaultRoot).translationsDir
    await expect(
      readFile(path.join(dir, PAPER_TRANSLATE_PROMPT_VERSION, `${context.id}.json`), 'utf8'),
    ).rejects.toThrow()
    await expect(
      readFile(path.join(dir, PAPER_TRANSLATE_WHOLE_BLOCK_VERSION, `${context.id}.json`), 'utf8'),
    ).rejects.toThrow()
  })

  it('translates the requested paragraph first and keeps it when the rest of the page is still pending', async () => {
    const page = linedPage(6)
    const llm = fakeLlm()
    const first = await translatePaperPage(vaultRoot, context, page, {
      llm,
      priorityIds: ['p6-b0-u2', 'p99-not-on-this-page'],
      blockBudget: 1,
      maxSourceChars: 400,
    })
    expect(llm.calls).toHaveLength(1)
    expect(llm.calls[0]?.user).toContain('[[b1]] Second paragraph starts')
    expect(llm.calls[0]?.user).not.toContain('First paragraph line one')
    expect(first.units?.map((unit) => unit.zh)).toEqual([undefined, undefined, '中文 b1'])
    expect(first.missingUnitIds).toEqual(['p6-b0-u0', 'p6-b0-u1'])
    expect(first.blocks).toEqual([])

    // The next call prioritizes the first paragraph; the already translated
    // second paragraph is not sent again.
    const second = await translatePaperPage(vaultRoot, context, page, {
      llm,
      priorityIds: ['p6-b0-u1'],
      blockBudget: 2,
      maxSourceChars: 500,
    })
    expect(llm.calls).toHaveLength(2)
    expect(llm.calls[1]?.user).toContain('First paragraph line one')
    expect(llm.calls[1]?.user).toContain('1. Introduction')
    expect(llm.calls[1]?.user).not.toContain('Second paragraph starts')
    expect(second.missingUnitIds).toBeUndefined()
    expect(second.missingBlockIds).toBeUndefined()
    expect(second.units?.every((unit) => (unit.zh ?? '').trim() !== '')).toBe(true)
    expect(second.blocks).toHaveLength(1)
  })

  it('uses the character budget from the first batch instead of a fixed two units', async () => {
    const page = linedPage(6)
    const llm = fakeLlm()
    const first = await translatePaperPage(vaultRoot, context, page, {
      llm,
      priorityIds: ['p6-b0-u2'],
      blockBudget: 3,
      maxSourceChars: 80,
    })
    // u2 is longer than 80 chars on its own: it still runs alone (progress),
    // and the two short remaining units wait for the next batch.
    expect(llm.calls).toHaveLength(1)
    expect(llm.calls[0]?.user).not.toContain('First paragraph line one')
    expect(first.missingUnitIds).toEqual(['p6-b0-u0', 'p6-b0-u1'])
  })
})
