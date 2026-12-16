import { describe, expect, it } from 'vitest'
import {
  canvasRenderRatio,
  fitPageWidth,
  type PageViewportBox,
  pageAtViewportY,
  visiblePageNumbers,
} from '../../src/client/reader-layout.js'
import {
  estimatePageTokens,
  layoutTranslationText,
  matchTranslationText,
  normalizeTranslationText,
  TRANSLATION_LINE_HEIGHT,
  translationGeometry,
  unionRects,
} from '../../src/client/translation-layout.js'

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

describe('translation layout', () => {
  const measureText = (text: string, fontSize: number): number => [...text].length * fontSize

  it('fits using the measured width and the PDF block’s preferred size', () => {
    const bounds = { width: 120, height: 37 }
    const text = '这是一段较长的标题，需要完整显示'
    const fit = layoutTranslationText(text, bounds, 19, measureText)
    expect(fit).toBeDefined()
    if (fit === undefined) throw new Error('Expected the title to fit')
    expect(fit.lines.join('')).toBe(text)
    expect(fit.fontSize).toBeGreaterThan(13)
    expect(fit.lines.length * fit.fontSize * TRANSLATION_LINE_HEIGHT).toBeLessThanOrEqual(
      bounds.height,
    )
    expect(fit.lines.every((line) => measureText(line, fit.fontSize) <= bounds.width)).toBe(true)
    expect(
      layoutTranslationText('短译文', { width: 100, height: 50 }, 32, measureText)?.fontSize,
    ).toBe(32)
    expect(layoutTranslationText(text, { width: 20, height: 15 }, 19, measureText)).toBeUndefined()
  })

  it('keeps Chinese punctuation off line starts and Latin words whole', () => {
    const punctuation = layoutTranslationText(
      '第一句。第二句，第三句！',
      { width: 50, height: 100 },
      10,
      measureText,
    )
    expect(punctuation).toBeDefined()
    if (punctuation === undefined) throw new Error('Expected punctuation text to fit')
    expect(punctuation.lines.join('')).toBe('第一句。第二句，第三句！')
    expect(punctuation.lines.every((line) => !/^[。，！？、；：]/u.test(line))).toBe(true)

    const latin = layoutTranslationText(
      '使用 Graph-as-Policy 框架',
      { width: 180, height: 100 },
      10,
      measureText,
    )
    expect(latin).toBeDefined()
    if (latin === undefined) throw new Error('Expected mixed text to fit')
    expect(latin.lines.some((line) => line.includes('Graph-as-Policy'))).toBe(true)
  })

  it('allows span and ligature normalization while rejecting fuzzy and duplicate matches', () => {
    const page = normalizeTranslationText('A ﬁgure\ncaption follows')
    expect(matchTranslationText(page, 'A figure caption')).toEqual({ start: 0, end: 15 })
    expect(matchTranslationText(page, 'igure caption')).toBeUndefined()
    expect(matchTranslationText(page, 'A diagram caption')).toBeUndefined()
    expect(
      matchTranslationText(normalizeTranslationText('a table a table'), 'a table'),
    ).toBeUndefined()
    expect(
      matchTranslationText(normalizeTranslationText('Abstract: a second part'), 'Abstract part'),
    ).toBeUndefined()
  })

  it('keeps the line-by-line erase widths and rejects geometry across columns or large gaps', () => {
    const first = { left: 18, top: 22, width: 160, height: 12 }
    const firstTail = { left: 181, top: 22, width: 20, height: 12 }
    const second = { left: 18, top: 37, width: 62, height: 12 }
    expect(translationGeometry([first, firstTail, second])).toEqual({
      bounds: { left: 18, top: 22, width: 183, height: 27 },
      eraseRects: [{ left: 18, top: 22, width: 183, height: 12 }, second],
      lineHeight: 12,
    })
    expect(translationGeometry([first, { ...second, left: 240 }])).toBeUndefined()
    expect(translationGeometry([first, { ...second, left: 240, top: 22 }])).toBeUndefined()
    expect(translationGeometry([first, { ...second, top: 80 }])).toBeUndefined()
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
