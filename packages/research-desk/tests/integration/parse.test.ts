import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { bindClaims } from '../../src/host/evidence/binder'
import { assertTextLayer, parsePdf } from '../../src/host/ingest/parse'

const fixtures = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures')
const keshavPath = path.join(fixtures, 'keshav-2007-how-to-read-a-paper.pdf')
const arxivPath = path.join(fixtures, 'arxiv-1706-03762-attention.pdf')
const hasKeshav = fs.existsSync(keshavPath)
const hasArxiv = fs.existsSync(arxivPath)

function readBytes(file: string): Uint8Array {
  return new Uint8Array(fs.readFileSync(file))
}

describe.skipIf(!hasKeshav)('parsePdf / keshav', () => {
  it('extracts pages, lines, blocks and reports a healthy text layer', async () => {
    const parsed = await parsePdf(readBytes(keshavPath))
    expect(parsed.pageCount).toBe(3)
    expect(parsed.pages[0]?.text).toContain('How to Read a Paper')
    expect(parsed.blocks.length).toBeGreaterThan(10)
    expect(parsed.quality.level).toBe('high')
    expect(parsed.quality.averageCharsPerPage).toBeGreaterThan(300)
    expect(assertTextLayer.bind(null, parsed)).not.toThrow()
  }, 60_000)

  it('keeps every line offset consistent with the page text', async () => {
    const parsed = await parsePdf(readBytes(keshavPath))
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

  it('binds a real quote taken from the parsed page', async () => {
    const parsed = await parsePdf(readBytes(keshavPath))
    const pages = parsed.pages.map((page) => ({
      page: page.page,
      text: page.text,
      blocks: page.blocks,
    }))
    const firstBlock = parsed.pages[0]?.blocks[0]
    expect(firstBlock).toBeDefined()
    const quote = (firstBlock?.text ?? '').slice(0, 60)
    const result = bindClaims(pages, [{ id: 'real', text: 'x', quote, page: 1 }])
    expect(result.stats.verified).toBe(1)
    expect(result.claims[0]?.page).toBe(1)
    expect(result.claims[0]?.matchedText?.length).toBeGreaterThan(10)
  })
})

describe.skipIf(!hasArxiv)('parsePdf / arxiv two-column paper', () => {
  it('handles a 15-page two-column paper within the time budget', async () => {
    const started = Date.now()
    const parsed = await parsePdf(readBytes(arxivPath))
    const elapsed = Date.now() - started
    expect(parsed.pageCount).toBe(15)
    expect(parsed.quality.level).toBe('high')
    expect(parsed.blocks.length).toBeGreaterThan(100)
    expect(parsed.pages[0]?.text).toContain('Attention')
    expect(elapsed).toBeLessThan(30_000)
  }, 120_000)

  it('binds quotes from a middle page', async () => {
    const parsed = await parsePdf(readBytes(arxivPath))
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

describe('fixtures availability', () => {
  it('reports which fixtures are present (they are local-only, never committed)', () => {
    expect({ hasKeshav, hasArxiv }).toEqual({
      hasKeshav: expect.any(Boolean),
      hasArxiv: expect.any(Boolean),
    })
  })
})
