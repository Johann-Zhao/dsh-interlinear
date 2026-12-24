import { describe, expect, it } from 'vitest'
import { restoreAnchorScrollTop } from '../../src/client/reader-layout.js'

describe('R01/R02 anchored scroll restoration', () => {
  const anchor = { paneTop: 8, offset: 0.8, pageHeight: 850 }

  it('restores the same paragraph after a layout change that reset the pane to the top', () => {
    // While scrolled to 900, the page top is 900 px above where it would be at scroll 0.
    const before = restoreAnchorScrollTop({ ...anchor, scrollTop: 900, pageTop: -672 })
    expect(before).toBeCloseTo(900, 5)
    // Layout reset scrolled to 0 and the page top became 228; anchor is 680 px down.
    const after = restoreAnchorScrollTop({ ...anchor, scrollTop: 0, pageTop: 228 })
    expect(after).toBeCloseTo(900, 5)
  })

  it('aligns a zero offset with the captured pane top', () => {
    expect(
      restoreAnchorScrollTop({
        scrollTop: 100,
        pageTop: -50,
        paneTop: 8,
        offset: 0,
        pageHeight: 500,
      }),
    ).toBeCloseTo(42, 5)
  })

  it('never produces a negative scroll offset when the anchor is already at the top', () => {
    expect(
      restoreAnchorScrollTop({ scrollTop: 0, pageTop: 20, paneTop: 8, offset: 0, pageHeight: 300 }),
    ).toBe(12)
    expect(
      restoreAnchorScrollTop({
        scrollTop: 0,
        pageTop: 4,
        paneTop: 8,
        offset: 0,
        pageHeight: 0,
      }),
    ).toBe(0)
  })
})
