import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { LlmTextPort, LlmTextRequest } from '../../src/host/llm/port.js'
import {
  filterPageBlocks,
  getTranslationSummary,
  looksLikeReferencePage,
  pageSkipReason,
  translatePaperPage,
} from '../../src/host/translate/paper.js'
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
    const file = path.join(vaultRoot, 'Research/.research-desk/translations/paper-1.json')
    expect(JSON.parse(await readFile(file, 'utf8')).promptVersion).toBe('paper-translate-v1')
  })

  it('retranslates when forced', async () => {
    const llm = fakeLlm()
    await translatePaperPage(vaultRoot, context, page, { llm })
    await translatePaperPage(vaultRoot, context, page, { llm, force: true })
    expect(llm.calls).toHaveLength(2)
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
