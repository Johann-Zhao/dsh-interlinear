import { describe, expect, it } from 'vitest'
import {
  clampToolbarWithinBounds,
  placeReaderMenu,
  selectionAnchorVisible,
} from '../../src/client/reader-overlay'

function rect(
  left: number,
  top: number,
  right: number,
  bottom: number,
): Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'> {
  return { left, top, right, bottom }
}

describe('R06 reader menu placement', () => {
  it('clamps the 840 px wrapped-topbar menu inside the viewport', () => {
    // Measured at 840x900: trigger 49..148.3 / 65..90, menu 188.7 x 78.
    const place = placeReaderMenu(
      rect(49, 65, 148.3, 90),
      { width: 188.7, height: 78 },
      { width: 840, height: 900 },
    )
    expect(place.left).toBe(8)
    expect(place.left).toBeGreaterThanOrEqual(8)
    expect(place.left + 188.7).toBeLessThanOrEqual(840 - 8 + 0.001)
    expect(place.top).toBe(94)
    expect(place.top + 78).toBeLessThanOrEqual(900 - 8)
  })

  it('keeps the historical right-aligned placement when there is room', () => {
    const place = placeReaderMenu(
      rect(956.6, 32, 1056, 57),
      { width: 188.7, height: 78 },
      { width: 1366, height: 768 },
    )
    expect(place.left).toBeCloseTo(867.3, 5)
    expect(place.top).toBe(61)
    expect(place.left).toBeGreaterThanOrEqual(8)
    expect(place.left + 188.7).toBeLessThanOrEqual(1366 - 8)
  })

  it('flips above a low trigger and stays within the bottom edge', () => {
    const place = placeReaderMenu(
      rect(900, 700, 1000, 730),
      { width: 188.7, height: 78 },
      { width: 1024, height: 768 },
    )
    expect(place.top + 78).toBeLessThanOrEqual(768 - 8)
    expect(place.top).toBeGreaterThanOrEqual(8)
    expect(place.top + 78).toBeLessThanOrEqual(700 - 4)
    expect(place.left + 188.7).toBeLessThanOrEqual(1024 - 8)
  })

  it('opens below the whole sticky bar when a bar floor is supplied', () => {
    // 1366x768 scrolled: trigger 32..57, bar bottom 66; the dropdown must clear the bar.
    const place = placeReaderMenu(
      rect(956.6, 32, 1056, 57),
      { width: 188.7, height: 78 },
      { width: 1366, height: 768 },
      { belowTop: 70 },
    )
    expect(place.top).toBe(70)
    expect(place.top).toBeGreaterThanOrEqual(70)
    // Without a measured menu the estimate is 84 tall; the floor still applies.
    const estimate = placeReaderMenu(
      rect(49, 65, 148.3, 90),
      { width: 188, height: 84 },
      { width: 840, height: 900 },
      { belowTop: 103 },
    )
    expect(estimate.top).toBe(103)
    expect(estimate.left).toBe(8)
  })

  it('never starts above the top edge even if the menu is taller than the viewport', () => {
    const place = placeReaderMenu(
      rect(20, 20, 100, 40),
      { width: 188.7, height: 500 },
      { width: 300, height: 320 },
    )
    expect(place.left).toBe(8)
    expect(place.top).toBe(8)
  })
})

describe('R06 selection anchor and toolbar clamping', () => {
  const bounds = { left: 53, right: 985, top: 110, bottom: 760 }

  it('treats selections scrolled behind the sticky bar or above/below the viewport as gone', () => {
    // 1366x768, scrollTop 216 measurement: selection y 34..68 above bar bottom 106.
    expect(selectionAnchorVisible(rect(844.9, 34, 1032.3, 68), bounds)).toBe(false)
    // After another 220 px: y -186..-152.
    expect(selectionAnchorVisible(rect(844.9, -186, 1032.3, -152), bounds)).toBe(false)
    // Below the viewport.
    expect(selectionAnchorVisible(rect(300, 780, 420, 800), bounds)).toBe(false)
    // Fully inside the reading region.
    expect(selectionAnchorVisible(rect(300, 220, 420, 240), bounds)).toBe(true)
    // Partially visible below the bar counts while a click target remains visible.
    expect(selectionAnchorVisible(rect(300, 104, 420, 132), bounds)).toBe(true)
    // Horizontally hidden behind an overlay dock (bounds already ends at dock.left-8).
    expect(selectionAnchorVisible(rect(1000, 220, 1100, 240), bounds)).toBe(false)
    expect(selectionAnchorVisible(undefined, bounds)).toBe(false)
    expect(selectionAnchorVisible(rect(300, 220, 300, 240), bounds)).toBe(false)
  })

  it('clamps toolbar coordinates into the bounds after placement', () => {
    expect(
      clampToolbarWithinBounds({ left: 900, top: 900 }, { width: 224, height: 44 }, bounds),
    ).toEqual({ left: 761, top: 716 })
    expect(
      clampToolbarWithinBounds({ left: 10, top: 20 }, { width: 224, height: 44 }, bounds),
    ).toEqual({ left: 53, top: 110 })
    // Already inside: unchanged.
    expect(
      clampToolbarWithinBounds({ left: 300, top: 200 }, { width: 224, height: 44 }, bounds),
    ).toEqual({ left: 300, top: 200 })
  })
})
