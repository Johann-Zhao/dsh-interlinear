import { describe, expect, it } from 'vitest'
import { sourceBlockGeometry } from '../../src/client/translation-fallback.js'
import type { ParsedPage } from '../../src/shared/documents.js'

function page(): ParsedPage {
  return {
    page: 9,
    width: 600,
    height: 800,
    text: 'alpha beta gamma delta',
    blocks: [
      {
        id: 'p9-b1',
        page: 9,
        start: 0,
        end: 10,
        text: 'alpha beta',
        rect: { x: 0, y: 0, width: 0, height: 0 },
      },
      {
        id: 'p9-b2',
        page: 9,
        start: 11,
        end: 22,
        text: 'gamma delta',
        rect: { x: 0, y: 0, width: 0, height: 0 },
      },
    ],
    lines: [
      {
        page: 9,
        text: 'alpha beta',
        start: 0,
        end: 10,
        rect: { x: 60, y: 700, width: 300, height: 20 },
        fontSize: 10,
      },
      {
        page: 9,
        text: 'gamma delta',
        start: 11,
        end: 22,
        rect: { x: 60, y: 670, width: 280, height: 20 },
        fontSize: 10,
      },
      {
        page: 9,
        text: 'other text',
        start: 23,
        end: 33,
        rect: { x: 60, y: 600, width: 200, height: 20 },
        fontSize: 10,
      },
    ],
  }
}

describe('source block fallback geometry', () => {
  it('converts parsed PDF line rects to overlay CSS coordinates', () => {
    const geometry = sourceBlockGeometry(page(), ['p9-b1', 'p9-b2'], 300, 400)
    expect(geometry).toBeDefined()
    if (geometry === undefined) throw new Error('expected geometry')
    expect(geometry.eraseRects).toHaveLength(2)
    expect(geometry.lineHeight).toBe(10)
    expect(geometry.bounds.left).toBeCloseTo(30)
    expect(geometry.bounds.top).toBeCloseTo(40)
    expect(geometry.bounds.width).toBeCloseTo(150)
    expect(geometry.bounds.height).toBeCloseTo(25)
  })

  it('ignores lines outside the requested source blocks', () => {
    const geometry = sourceBlockGeometry(page(), ['p9-b1'], 300, 400)
    expect(geometry?.eraseRects).toHaveLength(1)
  })

  it('returns undefined for empty/invalid input', () => {
    expect(sourceBlockGeometry(page(), [], 300, 400)).toBeUndefined()
    expect(sourceBlockGeometry(page(), ['missing'], 300, 400)).toBeUndefined()
    expect(sourceBlockGeometry(page(), ['p9-b1'], 0, 400)).toBeUndefined()
  })
})
