import { describe, expect, it } from 'vitest'
import { orderThumbnailPages, retainThumbnailsNear } from '../../src/client/thumbnail-queue'

describe('thumbnail priority queue', () => {
  it('starts a 100-page paper at the current page and nearby pages', () => {
    const order = orderThumbnailPages(100, 80, new Set())
    expect(order.slice(0, 7)).toEqual([80, 81, 79, 82, 78, 83, 77])
    expect(order.at(-1)).toBe(1)
  })

  it('never includes loaded or skipped pages', () => {
    const order = orderThumbnailPages(6, 1, new Set([1, 2]), new Set([3]))
    expect(order).toEqual([4, 5, 6])
  })

  it('evicts distant thumbnails and keeps pages around the current one', () => {
    const thumbs: Record<number, string> = {}
    for (let page = 1; page <= 100; page += 1) thumbs[page] = `thumb-${page}`
    const retained = retainThumbnailsNear(thumbs, 80, 5)
    expect(
      Object.keys(retained)
        .map(Number)
        .sort((a, b) => a - b),
    ).toEqual([78, 79, 80, 81, 82])
    expect(retained[100]).toBeUndefined()
  })
})
