import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { describe, expect, it } from 'vitest'
import {
  attachMedia,
  type BilingualRawItem,
  bilingualSourceUnits,
  buildBilingualModel,
} from '../../src/client/bilingual/model.js'

const util = (
  pdfjs as unknown as {
    Util: { transform(a: number[], b: number[]): number[] }
  }
).Util
const getDocument = pdfjs.getDocument

function line(
  str: string,
  x: number,
  baseline: number,
  size = 10,
  width = Math.max(4, str.length * size * 0.5),
  fontName = 'body',
): BilingualRawItem {
  return { str, transform: [size, 0, 0, size, x, baseline], width, height: size, fontName }
}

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

const fixture = (name: string) => path.resolve(import.meta.dirname, '../fixtures', name)
const keshav = fixture('keshav-2007-how-to-read-a-paper.pdf')
const attention = fixture('arxiv-1706-03762-attention.pdf')
const fastRua =
  '<vault-path>'

describe('column-aware bilingual page model', () => {
  it('keeps columns separate and follows left-column then right-column reading order', () => {
    const items: BilingualRawItem[] = [
      line('A Reliable Direction for Testing', 150, 60, 18, 312, 'bold'),
      line('Alice Example and Bob Example', 235, 86, 10, 140, 'meta'),
      line('Abstract', 145, 126, 12, 42, 'bold'),
      line('Left column first sentence introduces the', 72, 148, 10, 190, 'body'),
      line('method and states the first key result.', 72, 160, 10, 180, 'body'),
      line('A second paragraph on the left begins', 72, 180, 10, 188, 'body'),
      line('here and continues to its conclusion.', 72, 192, 10, 178, 'body'),
      line('Right column first sentence continues', 330, 148, 10, 192, 'body'),
      line('the abstract argument with more detail.', 330, 160, 10, 193, 'body'),
      line('and closes the right-hand discussion.', 330, 172, 10, 194, 'body'),
    ]
    const model = buildBilingualModel({ page: 1, width: 612, height: 792, items })
    expect(model.columns).toBe(2)
    expect(model.blocks[0]?.kind).toBe('title')
    expect(model.blocks[0]?.text).toBe('A Reliable Direction for Testing')
    expect(
      model.blocks.some((block) => block.kind === 'meta' && block.text.includes('Alice')),
    ).toBe(true)
    const abstractIndex = model.blocks.findIndex((block) => block.text === 'Abstract')
    expect(model.blocks[abstractIndex]?.kind).toBe('heading')
    const paragraphs = model.blocks.filter((block) => block.kind === 'paragraph')
    expect(paragraphs).toHaveLength(3)
    expect(paragraphs[0]?.text).toContain('Left column first sentence')
    expect(paragraphs[0]?.text).toContain('states the first key result')
    expect(paragraphs[0]?.text).not.toContain('Right column')
    expect(paragraphs[1]?.text).toContain('A second paragraph on the left')
    expect(paragraphs[2]?.text).toContain('Right column first sentence')
    expect(paragraphs[2]?.lane).toBe('right')
    expect(model.blocks.some((block) => block.translatable && block.kind === 'meta')).toBe(false)
  })

  it('keeps a one-column paper single-column despite right-aligned fragments', () => {
    const items: BilingualRawItem[] = []
    for (let index = 0; index < 7; index += 1) {
      items.push(
        line(`This is body line ${index} with a normal amount of prose.`, 72, 160 + index * 14),
      )
    }
    const model = buildBilingualModel({ page: 2, width: 612, height: 792, items })
    expect(model.columns).toBe(1)
    expect(model.blocks.every((block) => block.lane === 'full')).toBe(true)
    expect(model.blocks.filter((block) => block.kind === 'paragraph')).toHaveLength(1)
  })

  it('recognizes captions without swallowing a body sentence starting with Table', () => {
    const items: BilingualRawItem[] = [
      line('Table 1. Accuracy on the held-out test sets.', 72, 120, 9, 260),
      line('The measured gains hold across all three benchmarks.', 72, 130, 9, 280),
      line('Table 1 summarizes the results on the held-out sets.', 72, 180, 10, 290),
      line('It also compares the simpler baseline model.', 72, 192, 10, 230),
    ]
    const model = buildBilingualModel({ page: 2, width: 612, height: 792, items })
    const captions = model.blocks.filter((block) => block.kind === 'caption')
    expect(captions).toHaveLength(1)
    expect(captions[0]?.text).toContain('Accuracy on the held-out test sets')
    expect(captions[0]?.text).not.toContain('summarizes')
    const body = model.blocks.filter((block) => block.kind === 'paragraph')
    expect(body.map((block) => block.text).join(' ')).toContain('Table 1 summarizes')
  })

  it('excludes running headers, page numbers and tiny figure labels from translation blocks', () => {
    const items: BilingualRawItem[] = [
      line('Running Header Of The Paper', 180, 45, 9, 180, 'header'),
      line('7', 300, 745, 10, 5, 'body'),
      line('Plot label', 120, 280, 4.5, 28, 'figure'),
      line('A real paragraph describing the experiment in detail', 72, 360, 10, 280),
      line('and why its observations matter for the conclusion.', 72, 372, 10, 260),
    ]
    const model = buildBilingualModel({ page: 3, width: 612, height: 792, items })
    expect(model.blocks.map((block) => block.text)).toEqual([
      'A real paragraph describing the experiment in detail and why its observations matter for the conclusion.',
    ])
  })

  it('marks references after their heading and drops them by default', () => {
    const items: BilingualRawItem[] = [
      line('7 References', 72, 100, 12, 90, 'bold'),
      line('Alice, A. A study of reliable widgets. Journal, 2024.', 72, 126, 9, 290),
      line('Bob, B. Another study of reliable widgets. Journal, 2025.', 72, 138, 9, 290),
    ]
    const model = buildBilingualModel({ page: 9, width: 612, height: 792, items })
    const refs = model.blocks.filter((block) => block.reference)
    expect(refs).toHaveLength(1)
    expect(refs[0]?.text).toContain('Alice, A.')
    expect(refs[0]?.text).toContain('Bob, B.')
    expect(refs.every((block) => block.translatable)).toBe(true)
    expect(bilingualSourceUnits(model).map((unit) => unit.kind)).toEqual(['heading'])
    expect(bilingualSourceUnits(model, true).map((unit) => unit.kind)).toEqual(['heading', 'body'])
  })

  it('attaches original-art regions to captions and keeps them out of translation', () => {
    const items: BilingualRawItem[] = [
      line('Figure 1. Overview of the proposed pipeline.', 72, 330, 9, 300),
      line('The pipeline contains several stages and a final check.', 72, 360, 10, 290),
    ]
    const base = buildBilingualModel({ page: 2, width: 612, height: 792, items })
    // The source drawing box extends below the caption baseline; the mirror
    // crop must be clamped so original English caption glyphs never leak in.
    const model = attachMedia(base, [{ x: 0.15, y: 0.15, width: 0.7, height: 0.33 }])
    const kinds = model.blocks.map((block) => block.kind)
    expect(kinds).toEqual(['figure', 'caption', 'paragraph'])
    const figure = model.blocks[0]!
    expect(figure.captionId).toBe(model.blocks[1]?.id)
    expect(figure.translatable).toBe(false)
    expect(figure.x).toBeLessThan(100)
    expect(figure.width).toBeGreaterThan(400)
    expect(figure.y + figure.height).toBeLessThanOrEqual(model.blocks[1]?.y ?? 0)
  })

  it('keeps two side-by-side table captions separate and crops both ruled tables', () => {
    const items: BilingualRawItem[] = [
      line('Table 1. Accuracy on the left benchmark suite.', 55, 82, 9, 236),
      line('Table 2. Success rates on the right benchmark suite.', 307, 82, 9, 235),
      line('and across all held-out real-world tasks.', 307, 92, 9, 180),
      line('Model', 60, 117, 9, 28),
      line('MMMU', 162, 117, 9, 32),
      line('ERQA', 262, 117, 9, 24),
      line('Qwen', 60, 129, 9, 35),
      line('80.70', 172, 129, 9, 24),
      line('68.50', 264, 129, 9, 24),
      line('Fast-RUA', 60, 141, 9, 50),
      line('84.10', 172, 141, 9, 24),
      line('70.25', 264, 141, 9, 24),
      line('Task', 324, 117, 9, 22),
      line('Fast-RUA', 437, 117, 9, 40),
      line('(C) Drawers', 324, 137, 9, 80),
      line('50', 453, 137, 9, 10),
      line('70', 502, 137, 9, 10),
      line('(D) Sorting tubes', 324, 149, 9, 100),
      line('30', 453, 149, 9, 10),
      line('80', 502, 149, 9, 10),
      line('Overall', 324, 187, 9, 35),
      line('18', 453, 187, 9, 10),
      line('70', 502, 187, 9, 10),
    ]
    const base = buildBilingualModel({ page: 8, width: 612, height: 792, items })
    expect(base.columns).toBe(2)
    const captions = base.blocks.filter((block) => block.kind === 'caption')
    expect(captions).toHaveLength(2)
    expect(captions.map((block) => block.lane).sort()).toEqual(['left', 'right'])
    expect(captions.find((block) => block.lane === 'left')?.text).toContain('Accuracy')
    expect(captions.find((block) => block.lane === 'right')?.text).toContain('Success rates')
    expect(
      captions.some(
        (block) => block.text.includes('Accuracy') && block.text.includes('Success rates'),
      ),
    ).toBe(false)
    const rect = (x: number, y: number, width: number, height: number) => ({
      x: x / 612,
      y: y / 792,
      width: width / 612,
      height: height / 792,
    })
    const model = attachMedia(base, [
      rect(59.8, 92.8, 229.5, 6.2),
      rect(59.8, 108.3, 229.5, 6.2),
      rect(59.8, 142.3, 229.5, 6.2),
      rect(322.7, 102.1, 205.6, 6.2),
      rect(322.7, 126.8, 205.6, 6.2),
      rect(322.7, 182.5, 205.6, 6.2),
      rect(322.7, 198, 205.6, 6.2),
    ])
    const tables = model.blocks.filter((block) => block.kind === 'table')
    expect(tables).toHaveLength(2)
    expect(tables[0]?.lane).toBe('left')
    expect(tables[1]?.lane).toBe('right')
    expect(tables[0]?.height).toBeGreaterThan(50)
    expect(tables[1]?.height).toBeGreaterThan(95)
    // Dense table cells are described by the original art crop, not sent as
    // disconnected "paragraphs" to a translator.
    const units = bilingualSourceUnits(model)
    expect(units.map((unit) => unit.kind)).toEqual(['caption', 'caption'])
    expect(model.blocks.some((block) => block.kind === 'paragraph')).toBe(false)
  })
})

describe('real-paper bilingual extraction regressions', () => {
  it.runIf(existsSync(keshav))(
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

  it.runIf(existsSync(attention))(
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

  it.runIf(existsSync(fastRua))('stops merging Fast-RUA columns from page 3 onward', async () => {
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

  it.runIf(existsSync(fastRua))(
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

  it.runIf(existsSync(fastRua))(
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
})
