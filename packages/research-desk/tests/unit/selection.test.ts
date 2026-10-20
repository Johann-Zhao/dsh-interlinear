import { describe, expect, it } from 'vitest'
import type { ParsedPage } from '../../src/shared/documents'
import {
  findLineAtOffset,
  normalizeCharRange,
  pageMarginRegions,
  placePanelInMargin,
  toScreenRect,
} from '../../src/shared/selection'

const page: ParsedPage = {
  page: 1,
  width: 600,
  height: 800,
  text: 'first line here\nsecond line\nthird',
  lines: [
    {
      page: 1,
      text: 'first line here',
      start: 0,
      end: 15,
      rect: { x: 50, y: 700, width: 120, height: 12 },
      fontSize: 12,
    },
    {
      page: 1,
      text: 'second line',
      start: 16,
      end: 27,
      rect: { x: 50, y: 680, width: 100, height: 12 },
      fontSize: 12,
    },
    {
      page: 1,
      text: 'third',
      start: 28,
      end: 33,
      rect: { x: 50, y: 660, width: 40, height: 12 },
      fontSize: 12,
    },
  ],
  blocks: [],
}

describe('toScreenRect', () => {
  it('flips the PDF baseline and applies the scale', () => {
    const screen = toScreenRect({ x: 50, y: 700, width: 120, height: 12 }, 800, 2)
    expect(screen).toEqual({
      x: 100,
      y: (800 - 700) * 2 - 12 * 0.8 * 2,
      width: 240,
      height: 24,
    })
    expect(screen.y).toBeCloseTo(180.8)
  })

  it('keeps a line near the top of the page at a positive y', () => {
    const screen = toScreenRect({ x: 10, y: 780, width: 100, height: 10 }, 800, 1.5)
    expect(screen.y).toBeCloseTo((800 - 780) * 1.5 - 10 * 0.8 * 1.5)
    expect(screen.y).toBeGreaterThan(0)
  })
})

describe('findLineAtOffset', () => {
  it('finds the line that owns the offset', () => {
    expect(findLineAtOffset(page, 0)?.text).toBe('first line here')
    expect(findLineAtOffset(page, 14)?.text).toBe('first line here')
    expect(findLineAtOffset(page, 20)?.text).toBe('second line')
    expect(findLineAtOffset(page, 32)?.text).toBe('third')
  })

  it('returns undefined for out-of-range offsets', () => {
    expect(findLineAtOffset(page, 999)).toBeUndefined()
  })
})

describe('normalizeCharRange', () => {
  it('orders reversed selections and clamps to the page', () => {
    const range = normalizeCharRange(page, 27, 16)
    expect(range).toEqual({ page: 1, start: 16, end: 27, text: 'second line' })
  })

  it('clamps past the end of the page', () => {
    const range = normalizeCharRange(page, 28, 999)
    expect(range?.end).toBe(page.text.length)
  })

  it('rejects empty ranges', () => {
    expect(normalizeCharRange(page, 5, 5)).toBeUndefined()
  })
})

describe('pageMarginRegions / placePanelInMargin', () => {
  const bodyPage: ParsedPage = {
    page: 1,
    width: 600,
    height: 800,
    text: 'body',
    lines: [
      {
        page: 1,
        text: 'body',
        start: 0,
        end: 4,
        rect: { x: 220, y: 700, width: 160, height: 12 },
        fontSize: 12,
      },
    ],
    blocks: [],
  }

  it('derives the four margins from the text bounding box', () => {
    const regions = pageMarginRegions(bodyPage, 1)
    const keys = regions.map((region) => region.key)
    expect(keys).toEqual(['left', 'right', 'top', 'bottom'])
    const left = regions.find((region) => region.key === 'left')
    const right = regions.find((region) => region.key === 'right')
    expect(left?.width).toBeCloseTo(220)
    expect(right?.x).toBeCloseTo(380)
    expect(right?.width).toBeCloseTo(220)
  })

  it('places the panel into the margin nearest to the selection', () => {
    const regions = pageMarginRegions(bodyPage, 1)
    const side = placePanelInMargin(regions, { x: 60, y: 300 }, { width: 320, maxHeight: 160 })
    expect(side?.region.key).toBe('left')
    expect(side?.x).toBeGreaterThanOrEqual(0)
    expect(side?.x).toBeLessThan(220)
    expect(side?.width).toBeLessThanOrEqual(320)

    const bottom = placePanelInMargin(regions, { x: 300, y: 795 }, { width: 320, maxHeight: 160 })
    expect(bottom?.region.key).toBe('bottom')
    expect(bottom?.y).toBeGreaterThanOrEqual(0)
  })

  it('returns undefined when every margin is too narrow', () => {
    const narrow: ParsedPage = {
      ...bodyPage,
      lines: [
        { ...bodyPage.lines[0]!, rect: { x: 4, y: 790, width: 592, height: 12 } },
        { ...bodyPage.lines[0]!, start: 4, end: 8, rect: { x: 4, y: 20, width: 592, height: 12 } },
      ],
    }
    const regions = pageMarginRegions(narrow, 1)
    expect(
      placePanelInMargin(regions, { x: 300, y: 400 }, { width: 320, maxHeight: 160 }),
    ).toBeUndefined()
  })
})
