import { describe, expect, it } from 'vitest'
import {
  fitPageWidth,
  type PageViewportBox,
  pageAtViewportY,
  visiblePageNumbers,
} from '../../src/client/reader-layout.js'
import { estimatePageTokens, fitFontSize, unionRects } from '../../src/client/translation-layout.js'

describe('fitPageWidth', () => {
  it('fits one page to the reader width', () => {
    expect(fitPageWidth({ availableWidth: 1000, maxPageWidth: 600, pagesPerRow: 1, zoom: 1 })).toBe(
      (1000 - 8) / 1,
    )
  })

  it('halves the width for the bilingual pair', () => {
    const single = fitPageWidth({
      availableWidth: 1000,
      maxPageWidth: 600,
      pagesPerRow: 1,
      zoom: 1,
    })
    const pair = fitPageWidth({
      availableWidth: 1000,
      maxPageWidth: 600,
      pagesPerRow: 2,
      zoom: 1,
      gap: 12,
    })
    expect(pair).toBe((1000 - 12 - 8) / 2)
    expect(pair).toBeLessThan(single)
  })

  it('applies zoom and never goes below the minimum width', () => {
    expect(
      fitPageWidth({ availableWidth: 100, maxPageWidth: 600, pagesPerRow: 1, zoom: 0.5 }),
    ).toBe(200)
  })
})

const boxes: PageViewportBox[] = [
  { page: 1, top: 0, bottom: 700 },
  { page: 2, top: 712, bottom: 1412 },
  { page: 3, top: 1424, bottom: 2124 },
]

describe('pageAtViewportY', () => {
  it('returns the page containing the reading position', () => {
    expect(pageAtViewportY(boxes, 350)).toBe(1)
    expect(pageAtViewportY(boxes, 1000)).toBe(2)
    expect(pageAtViewportY(boxes, 2000)).toBe(3)
  })

  it('falls back to the nearest page above', () => {
    expect(pageAtViewportY(boxes, 5000)).toBe(3)
    expect(pageAtViewportY([], 10)).toBeUndefined()
  })
})

describe('visiblePageNumbers', () => {
  it('returns visible pages plus one neighbour', () => {
    expect(visiblePageNumbers(boxes, 1000, 1200, 1)).toEqual([1, 2, 3])
    expect(visiblePageNumbers(boxes, 0, 600, 1)).toEqual([1, 2])
  })
})

describe('translation layout', () => {
  it('shrinks the font until the Chinese block roughly fits', () => {
    const big = fitFontSize('这是测试译文。'.repeat(20), 200, 80)
    const small = fitFontSize('短译文', 200, 20)
    expect(big).toBeLessThanOrEqual(13)
    expect(small).toBeGreaterThanOrEqual(8.5)
    expect(fitFontSize('x', 0, 10)).toBe(8.5)
  })

  it('unions the line rectangles of a block', () => {
    expect(
      unionRects([
        { x: 10, y: 20, width: 100, height: 12 },
        { x: 10, y: 34, width: 80, height: 12 },
      ]),
    ).toEqual({ left: 10, top: 20, width: 100, height: 26 })
    expect(unionRects([])).toBeUndefined()
  })

  it('estimates page tokens from characters', () => {
    expect(estimatePageTokens(4000)).toBe(2200)
    expect(estimatePageTokens(0)).toBe(100)
  })
})
