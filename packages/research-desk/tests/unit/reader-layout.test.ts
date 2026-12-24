import { describe, expect, it } from 'vitest'
import {
  canvasRenderRatio,
  fitPageWidth,
  type PageViewportBox,
  pageAtViewportY,
  pdfFaceLayout,
  visiblePageNumbers,
  visualRectToLocal,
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

describe('pdfFaceLayout', () => {
  const page = { pageWidth: 600, pageHeight: 800 }

  it('is an identity box when the generated face already has the target scale', () => {
    expect(
      pdfFaceLayout({
        ...page,
        faceScale: 0.91,
        targetWidth: 546,
        targetHeight: 728,
      }),
    ).toEqual({ width: 546, height: 728, scaleX: 1, scaleY: 1, transformed: false })
  })

  it('scales the whole old face into a smaller preview slot and back out', () => {
    const preview = pdfFaceLayout({
      ...page,
      faceScale: 1,
      targetWidth: 546,
      targetHeight: 728,
    })
    expect(preview).toMatchObject({ width: 600, height: 800, transformed: true })
    expect(preview.scaleX).toBeCloseTo(0.91, 8)
    expect(preview.scaleY).toBeCloseTo(0.91, 8)
    expect(preview.width * preview.scaleX).toBeCloseTo(546, 8)
    expect(preview.height * preview.scaleY).toBeCloseTo(728, 8)

    const enlarged = pdfFaceLayout({
      ...page,
      faceScale: 0.91,
      targetWidth: 600,
      targetHeight: 800,
    })
    expect(enlarged.width).toBe(546)
    expect(enlarged.scaleX).toBeCloseTo(600 / 546, 8)
    expect(enlarged.width * enlarged.scaleX).toBeCloseTo(600, 8)
  })

  it('handles independent rounding and invalid values with safe bounds', () => {
    const rounded = pdfFaceLayout({
      pageWidth: 611,
      pageHeight: 793,
      faceScale: 1.137,
      targetWidth: 701,
      targetHeight: 902,
    })
    expect(rounded.width).toBe(695)
    expect(rounded.height).toBe(902)
    expect(rounded.width * rounded.scaleX).toBeCloseTo(701, 8)
    expect(rounded.height * rounded.scaleY).toBeCloseTo(902, 8)
    expect(
      pdfFaceLayout({
        ...page,
        faceScale: Number.NaN,
        targetWidth: -1,
        targetHeight: 0,
      }),
    ).toMatchObject({ width: 600, height: 800 })
    expect(
      pdfFaceLayout({
        pageWidth: 1,
        pageHeight: 1,
        faceScale: 0.01,
        targetWidth: 80,
        targetHeight: 100,
      }),
    ).toMatchObject({ width: 80, height: 100 })
  })
})

describe('visualRectToLocal', () => {
  const localOverlay = { left: 100, top: 200, width: 600, height: 800 }

  it('keeps local highlight coordinates unchanged without a face transform', () => {
    expect(
      visualRectToLocal({ left: 140, top: 260, width: 120, height: 18 }, localOverlay, 600, 800),
    ).toEqual({ x: 40, y: 60, width: 120, height: 18 })
  })

  it('divides the face transform out exactly once when painting inside a scaled face', () => {
    const scaleX = 546 / 600
    const scaleY = 728 / 800
    const visualBase = {
      left: 30,
      top: 50,
      width: 600 * scaleX,
      height: 800 * scaleY,
    }
    const local = visualRectToLocal(
      {
        left: visualBase.left + 40 * scaleX,
        top: visualBase.top + 60 * scaleY,
        width: 120 * scaleX,
        height: 18 * scaleY,
      },
      visualBase,
      600,
      800,
    )
    expect(local.x).toBeCloseTo(40, 8)
    expect(local.y).toBeCloseTo(60, 8)
    expect(local.width).toBeCloseTo(120, 8)
    expect(local.height).toBeCloseTo(18, 8)
  })

  it('falls back to viewport offsets if the local container has no measured size', () => {
    expect(
      visualRectToLocal(
        { left: 11, top: 22, width: 3, height: 4 },
        { left: 10, top: 20, width: 0, height: 0 },
        0,
        0,
      ),
    ).toEqual({ x: 1, y: 2, width: 3, height: 4 })
  })
})
