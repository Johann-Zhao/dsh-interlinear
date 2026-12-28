import { describe, expect, it } from 'vitest'
import { bindClaims } from '../../src/host/evidence/binder'
import { assertTextLayer, parsePdf } from '../../src/host/ingest/parse'
import {
  buildFixturePaper,
  LONG_FIXTURE_PAGES,
  LONG_FIXTURE_TITLE,
  READING_FIXTURE_PAGES,
  READING_FIXTURE_TITLE,
} from '../helpers/generated-paper'

const readingPaper = buildFixturePaper()
const longPaper = buildFixturePaper({
  pageCount: LONG_FIXTURE_PAGES,
  title: LONG_FIXTURE_TITLE,
})

describe('parsePdf / generated three-page reading fixture', () => {
  it('extracts pages, lines, blocks and reports a healthy text layer', async () => {
    const parsed = await parsePdf(readingPaper)
    expect(parsed.pageCount).toBe(READING_FIXTURE_PAGES)
    expect(parsed.pages[0]?.text).toContain(READING_FIXTURE_TITLE)
    expect(parsed.pages[0]?.text).toContain('Abstract')
    expect(parsed.pages[0]?.text).toContain('Keywords:')
    expect(parsed.pages[1]?.text).toContain('E = m c^2 + p x + k')
    expect(parsed.blocks.length).toBeGreaterThan(10)
    expect(parsed.quality.level).toBe('high')
    expect(parsed.quality.averageCharsPerPage).toBeGreaterThan(300)
    expect(assertTextLayer.bind(null, parsed)).not.toThrow()
  }, 60_000)

  it('keeps every line offset consistent with the page text', async () => {
    const parsed = await parsePdf(readingPaper)
    for (const page of parsed.pages) {
      for (const line of page.lines) {
        expect(page.text.slice(line.start, line.end)).toBe(line.text)
      }
      for (const block of page.blocks) {
        expect(block.start).toBeGreaterThanOrEqual(0)
        expect(block.end).toBeLessThanOrEqual(page.text.length)
        expect(block.end).toBeGreaterThan(block.start)
      }
    }
  })

  it('binds a quote taken from the parsed generated page', async () => {
    const parsed = await parsePdf(readingPaper)
    const pages = parsed.pages.map((page) => ({
      page: page.page,
      text: page.text,
      blocks: page.blocks,
    }))
    const firstBlock = parsed.pages[0]?.blocks[0]
    expect(firstBlock).toBeDefined()
    const quote = (firstBlock?.text ?? '').slice(0, 60)
    const result = bindClaims(pages, [{ id: 'generated', text: 'x', quote, page: 1 }])
    expect(result.stats.verified).toBe(1)
    expect(result.claims[0]?.page).toBe(1)
    expect(result.claims[0]?.matchedText?.length).toBeGreaterThan(10)
  })
})

describe('parsePdf / generated fifteen-page two-column fixture', () => {
  it('handles a generated 15-page two-column paper within the time budget', async () => {
    const started = Date.now()
    const parsed = await parsePdf(longPaper)
    const elapsed = Date.now() - started
    expect(parsed.pageCount).toBe(LONG_FIXTURE_PAGES)
    expect(parsed.quality.level).toBe('high')
    expect(parsed.blocks.length).toBeGreaterThan(100)
    expect(parsed.pages[0]?.text).toContain('Attention')
    expect(elapsed).toBeLessThan(30_000)
  }, 120_000)

  it('binds quotes from a middle page', async () => {
    const parsed = await parsePdf(longPaper)
    const pages = parsed.pages.map((page) => ({
      page: page.page,
      text: page.text,
      blocks: page.blocks,
    }))
    const page = parsed.pages[6]
    const block = page?.blocks[2]
    expect(block).toBeDefined()
    const quote = (block?.text ?? '').slice(0, 80)
    const result = bindClaims(pages, [{ id: 'mid', text: 'x', quote, page: page?.page }])
    expect(result.stats.verified).toBe(1)
    expect(result.claims[0]?.page).toBe(page?.page)
  })
})

describe('generated PDF fixture availability', () => {
  it('builds deterministic, self-contained PDF bytes without local sample files', () => {
    const first = buildFixturePaper()
    const second = buildFixturePaper()
    expect(first.subarray(0, 5).toString('latin1')).toBe('%PDF-')
    expect(Buffer.compare(first, second)).toBe(0)
    expect(first.length).toBeGreaterThan(4096)
    expect(longPaper.length).toBeGreaterThan(first.length)
    expect(longPaper.subarray(0, 5).toString('latin1')).toBe('%PDF-')
  })
})
