import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { describe, expect, it } from 'vitest'
import {
  type BilingualRawItem,
  bilingualSourceUnits,
  buildBilingualModel,
} from '../../src/client/bilingual/model.js'

/**
 * Manual real-sample regressions. These require local PDFs that are never
 * bundled or committed, so they are opt-in and excluded from the core run:
 *
 *   $env:RD_REAL_PAPERS='1'
 *   $env:RD_FASTRUA_PDF='D:/path/to/nd-guo-fast-rua.pdf'  # optional
 *   npx vitest run tests/manual/real-paper-bilingual.test.ts
 *
 * Keshav and Attention default to the ignored files under tests/fixtures;
 * RD_KESHAV_PDF / RD_ATTENTION_PDF / RD_FASTRUA_PDF can point elsewhere.
 */

const util = (
  pdfjs as unknown as {
    Util: { transform(a: number[], b: number[]): number[] }
  }
).Util
const getDocument = pdfjs.getDocument

async function rawPdfItems(file: string, pageNumber: number): Promise<BilingualRawItem[]> {
  const data = new Uint8Array(readFileSync(file))
  type RawItem = {
    str?: string
    transform: number[]
    width: number
    height: number
    fontName?: string
  }
  type TestPage = {
    getViewport(options: { scale: number }): { width: number; height: number; transform: number[] }
    getTextContent(): Promise<{ items: RawItem[] }>
  }
  const loadingTask = getDocument({ data, useSystemFonts: true }) as unknown as {
    promise: Promise<{ getPage(page: number): Promise<TestPage> }>
  }
  const doc = await loadingTask.promise
  const page = await doc.getPage(pageNumber)
  const viewport = page.getViewport({ scale: 1 })
  const content = await page.getTextContent()
  const items: BilingualRawItem[] = []
  for (const raw of content.items) {
    if (typeof raw.str !== 'string' || raw.str.trim().length === 0) continue
    const transformed = util.transform(viewport.transform, raw.transform)
    const fontSize = Math.hypot(transformed[2] ?? 0, transformed[3] ?? 0)
    const aa = transformed[0] ?? 0
    const bb = transformed[1] ?? 0
    const cc = transformed[2] ?? 0
    if (
      !(fontSize > 1) ||
      Math.abs(bb) > fontSize * 0.08 ||
      Math.abs(cc) > fontSize * 0.08 ||
      Math.abs(Math.abs(aa) - fontSize) > fontSize * 0.08
    ) {
      continue
    }
    items.push({
      str: raw.str,
      transform: [fontSize, 0, 0, fontSize, transformed[4] ?? 0, transformed[5] ?? 0],
      width: raw.width,
      height: raw.height,
      fontName: raw.fontName,
    })
  }
  return items
}

const fixtures = path.resolve(import.meta.dirname, '../fixtures')
const keshav =
  process.env.RD_KESHAV_PDF ?? path.join(fixtures, 'keshav-2007-how-to-read-a-paper.pdf')
const attention =
  process.env.RD_ATTENTION_PDF ?? path.join(fixtures, 'arxiv-1706-03762-attention.pdf')
const fastRua = process.env.RD_FASTRUA_PDF ?? path.join(fixtures, 'nd-guo-fast-rua.pdf')
const hasKeshav = existsSync(keshav)
const hasAttention = existsSync(attention)
const hasFastRua = existsSync(fastRua)
const manual = process.env.RD_REAL_PAPERS === '1'

describe.runIf(manual)('manual: real-paper bilingual extraction regressions', () => {
  it('reports which local real samples are available', () => {
    expect(
      hasKeshav || hasAttention || hasFastRua,
      'RD_REAL_PAPERS=1 needs local samples: set RD_KESHAV_PDF, RD_ATTENTION_PDF or RD_FASTRUA_PDF, or place the ignored PDFs under tests/fixtures',
    ).toBe(true)
  })

  it.runIf(hasKeshav)(
    'puts the Keshav title before abstract/front matter and keeps body columns clean',
    async () => {
      const items = await rawPdfItems(keshav, 1)
      const model = buildBilingualModel({ page: 1, width: 612, height: 792, items })
      expect(model.columns).toBe(2)
      expect(model.blocks[0]?.kind).toBe('title')
      expect(model.blocks[0]?.text).toBe('How to Read a Paper')
      const meta = model.blocks.filter((block) => block.kind === 'meta')
      expect(meta.some((block) => block.text.includes('S. Keshav'))).toBe(true)
      expect(meta.some((block) => block.text.startsWith('David R.'))).toBe(true)
      expect(meta.every((block) => !block.translatable)).toBe(true)
      const abstract = model.blocks.findIndex((block) => /^ABSTRACT\b/i.test(block.text))
      expect(abstract).toBeGreaterThan(0)
      const firstParagraph = model.blocks.findIndex((block) => block.kind === 'paragraph')
      expect(firstParagraph).toBeGreaterThan(abstract)
      const bodyParagraphs = model.blocks.filter((block) => block.kind === 'paragraph')
      expect(bodyParagraphs.length).toBeGreaterThanOrEqual(8)
      for (const block of bodyParagraphs) {
        // A paragraph belongs to one column and never oscillates across the
        // page gutter between consecutive wrapped lines.
        expect(block.width).toBeLessThan(612 * 0.52)
      }
    },
  )

  it.runIf(hasAttention)(
    'keeps Attention page 1 title first and avoids page furniture',
    async () => {
      const items = await rawPdfItems(attention, 1)
      const model = buildBilingualModel({ page: 1, width: 612, height: 792, items })
      expect(model.blocks[0]?.kind).toBe('title')
      expect(model.blocks[0]?.text).toContain('Attention')
      const attribution = model.blocks.find((block) =>
        block.text.startsWith('Provided proper attribution'),
      )
      expect(attribution?.kind).toBe('meta')
      expect(attribution?.translatable).toBe(false)
      expect(model.blocks.some((block) => block.translatable && block.kind === 'title')).toBe(true)
      expect(model.columns).toBe(1)
      expect(
        bilingualSourceUnits(model).some((unit) => unit.text.includes('Provided proper')),
      ).toBe(false)
    },
  )

  it.runIf(hasFastRua)('stops merging Fast-RUA columns from page 3 onward', async () => {
    const items = await rawPdfItems(fastRua, 3)
    const model = buildBilingualModel({ page: 3, width: 612, height: 792, items })
    expect(model.columns).toBe(2)
    expect(model.blocks[0]?.kind).toBe('caption')
    expect(model.blocks[0]?.text).toContain('Figure 2.')
    const paragraphs = model.blocks.filter((block) => block.kind === 'paragraph')
    for (const block of paragraphs) expect(block.width).toBeLessThan(612 * 0.52)
    const text = paragraphs.map((block) => block.text).join('\n')
    expect(text).toContain('Embodied control')
    expect(text).toContain('Robot-use agents')
    expect(
      paragraphs.some(
        (block) => block.text.includes('Embodied control') && block.text.includes('use agents'),
      ),
    ).toBe(false)
    expect(
      model.blocks.some(
        (block) => block.text === 'Fast-RUA: Post-Training a Real-Time Robot-Use Agent',
      ),
    ).toBe(false)
    expect(model.blocks.some((block) => block.text === '3')).toBe(false)
  })

  it.runIf(hasFastRua)(
    'keeps Fast-RUA page 2 paragraphs translatable without false headings or references',
    async () => {
      const items = await rawPdfItems(fastRua, 2)
      const model = buildBilingualModel({ page: 2, width: 612, height: 792, items })
      expect(model.columns).toBe(2)
      expect(model.blocks[0]?.kind).toBe('paragraph')
      expect(
        model.blocks.some((block) => block.kind === 'heading' && block.text === '1. Introduction'),
      ).toBe(true)
      expect(
        model.blocks.some(
          (block) => block.kind === 'heading' && block.text.includes('general-purpose robot'),
        ),
      ).toBe(false)
      expect(model.blocks.every((block) => !block.reference)).toBe(true)
      expect(bilingualSourceUnits(model).length).toBeGreaterThanOrEqual(10)
    },
  )

  it.runIf(hasFastRua)(
    'recognizes Fast-RUA reference continuation pages but keeps them opt-in',
    async () => {
      const items = await rawPdfItems(fastRua, 11)
      const model = buildBilingualModel({ page: 11, width: 612, height: 792, items })
      const refs = model.blocks.filter((block) => block.reference)
      expect(refs.length).toBeGreaterThanOrEqual(15)
      expect(bilingualSourceUnits(model)).toHaveLength(0)
      expect(bilingualSourceUnits(model, true).length).toBe(refs.length)
    },
  )

  it.runIf(hasFastRua)(
    'keeps Fast-RUA page 5 display equations (2) and (3) as whole original-art regions, outside translation',
    async () => {
      const items = await rawPdfItems(fastRua, 5)
      const model = buildBilingualModel({ page: 5, width: 612, height: 792, items })
      const formulas = model.blocks.filter((block) => block.kind === 'formula')
      expect(formulas).toHaveLength(2)
      const [sft, grpo] = formulas
      expect(sft?.id).toBe('p5-formula-1')
      expect(sft?.text).toContain('SFT')
      expect(sft?.text).toContain('log')
      expect(sft?.text).toContain('(2)')
      expect(sft?.text).toContain('Ts')
      expect(sft?.x).toBeLessThan(83)
      expect(sft?.width).toBeGreaterThan(200)
      expect(sft?.height).toBeGreaterThan(30)
      expect(grpo?.id).toBe('p5-formula-2')
      expect(grpo?.text).toContain('=')
      expect(grpo?.text).toContain('(3)')
      expect(grpo?.width).toBeGreaterThan(155)
      expect(grpo?.height).toBeGreaterThan(30)
      expect(formulas.every((block) => !block.translatable)).toBe(true)

      const units = bilingualSourceUnits(model)
      expect(units.length).toBeGreaterThanOrEqual(10)
      expect(units.some((unit) => unit.id.startsWith('p5-formula'))).toBe(false)
      const beforeSft = units.find((unit) => unit.text.includes('We minimize'))
      expect(beforeSft?.text).toBe(
        'We sample equal numbers of robot-use and VQA examples. For the two sources S = {robot, VQA}, let Ts index the target tokens from source s in the current update. For token yt , ht contains the input and preceding response tokens from the same example. We minimize',
      )
      expect(units.some((unit) => /^1\s+1\s+LSFT|^1$|^\(3\)$|^,$/.test(unit.text))).toBe(false)
      const afterSft = units.find((unit) => unit.text.startsWith('Normalizing within'))
      expect(afterSft?.text).toBe(
        'Normalizing within each source gives the two tasks equal weight even when VQA responses are longer than robot-use responses.',
      )
      const afterGrpo = units.find((unit) => unit.text.startsWith('where '))
      expect(afterGrpo).toBeDefined()
      expect(afterGrpo?.text).not.toContain('Ai,t')
      // Each crop sits between the surrounding prose in reading order.
      const beforeSftBlock = model.blocks.find((block) => block.text.includes('We minimize'))
      const afterSftBlock = model.blocks.find((block) =>
        block.text.startsWith('Normalizing within'),
      )
      const afterGrpoBlock = model.blocks.find((block) => block.text.startsWith('where '))
      expect(sft?.order).toBeLessThan(afterSftBlock?.order ?? -1)
      expect(grpo?.order).toBeGreaterThan(beforeSftBlock?.order ?? -1)
      expect(grpo?.order).toBeLessThan(afterGrpoBlock?.order ?? -1)
    },
  )
})
