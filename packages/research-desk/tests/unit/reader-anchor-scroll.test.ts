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

  it('keeps first/middle/last-page fractions when the surrounding page geometry changes', () => {
    // First page: no pages above; offset 0.16 of a 1700 px page.
    expect(
      restoreAnchorScrollTop({
        scrollTop: 0,
        pageTop: 24,
        paneTop: 8,
        offset: 0.16,
        pageHeight: 1700,
      }),
    ).toBeCloseTo(24 - 8 + 0.16 * 1700, 5)

    // Middle page 5 after pages above grew: same page appears 420 px lower
    // in the scroll content and is then 1724 px tall.
    const middle = restoreAnchorScrollTop({
      scrollTop: 12900,
      pageTop: -420,
      paneTop: 0,
      offset: 0.305,
      pageHeight: 1724,
    })
    expect(middle).toBeCloseTo(12900 - 420 + 0.305 * 1724, 5)

    // Last page 8 after compare made it shorter (854 px): the same .325
    // fraction remains reachable when the trailing range is large enough.
    const last = restoreAnchorScrollTop({
      scrollTop: 6531,
      pageTop: -269,
      paneTop: 0,
      offset: 0.325,
      pageHeight: 854,
    })
    expect(last).toBeCloseTo(6531 - 269 + 0.325 * 854, 5)
    expect(last).toBeGreaterThan(6000)
  })

  it('treats a collapsed page height as at least one pixel without changing offset zero', () => {
    expect(
      restoreAnchorScrollTop({
        scrollTop: 120,
        pageTop: -30,
        paneTop: 10,
        offset: 0,
        pageHeight: 0,
      }),
    ).toBe(80)
    expect(
      restoreAnchorScrollTop({
        scrollTop: 120,
        pageTop: -30,
        paneTop: 10,
        offset: 0.5,
        pageHeight: 0,
      }),
    ).toBe(80.5)
  })
})
