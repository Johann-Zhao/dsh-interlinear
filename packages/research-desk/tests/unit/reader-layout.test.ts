import { describe, expect, it } from 'vitest'
import {
  canvasRenderRatio,
  fitPageWidth,
  type PageViewportBox,
  pageAtViewportY,
  visiblePageNumbers,
} from '../../src/client/reader-layout.js'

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

describe('canvasRenderRatio', () => {
  it('keeps the display DPR within the 1–3 range for ordinary pages', () => {
    expect(canvasRenderRatio(900, 1200, 2)).toBe(2)
    expect(canvasRenderRatio(900, 1200, 0.8)).toBe(1)
    // Higher DPR is capped at 3x, and the 8M-pixel budget trims it further.
    const highDpr = canvasRenderRatio(900, 1200, 4)
    expect(highDpr).toBeGreaterThan(2.7)
    expect(highDpr).toBeLessThanOrEqual(3)
  })

  it('caps the backing store at ~8M pixels for very large zoomed pages', () => {
    const width = 5100
    const height = 6500
    const ratio = canvasRenderRatio(width, height, 2)
    expect(ratio).toBeLessThan(1)
    expect(ratio).toBeGreaterThanOrEqual(0.5)
    expect(Math.round(width * ratio) * Math.round(height * ratio)).toBeLessThanOrEqual(9_000_000)
  })

  it('never drops below a readable 0.5x floor', () => {
    expect(canvasRenderRatio(30_000, 30_000, 2)).toBe(0.5)
  })
})
