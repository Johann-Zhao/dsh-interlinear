import { describe, expect, it } from 'vitest'
import { placeSelectionToolbar, placeTranslationPopover } from '../../src/client/popover-placement'

const bounds = { left: 8, right: 1000, top: 72, bottom: 700 }
const rect = (left: number, top: number, right: number, bottom: number) => ({
  left,
  top,
  right,
  bottom,
})

describe('reader popover placement', () => {
  it('flips the selection toolbar above near the bottom edge', () => {
    expect(placeSelectionToolbar(rect(300, 680, 420, 696), bounds)).toEqual({
      left: 300,
      top: 628,
    })
  })

  it('keeps the toolbar inside a reduced right boundary for an open AI dock', () => {
    const placed = placeSelectionToolbar(rect(700, 200, 820, 216), bounds)
    assertBounds(placed.left, placed.left + 224, bounds.left, bounds.right)
    expect(placed.top).toBe(224)
  })

  it('opens a long translation on the left when the right side has no room', () => {
    const placed = placeTranslationPopover(rect(900, 300, 990, 320), bounds)
    expect(placed.x).toBe(590)
    expect(placed.maxHeight).toBeGreaterThanOrEqual(160)
    assertBounds(placed.x, placed.x + placed.width, bounds.left, bounds.right)
    assertBounds(placed.y, placed.y + placed.maxHeight, bounds.top, bounds.bottom)
  })

  it('keeps a lower popover inside the viewport and scrollable', () => {
    const placed = placeTranslationPopover(rect(200, 660, 320, 690), bounds)
    assertBounds(placed.y, placed.y + placed.maxHeight, bounds.top, bounds.bottom)
    expect(placed.maxHeight).toBeGreaterThanOrEqual(120)
  })
})

function assertBounds(start: number, end: number, min: number, max: number): void {
  expect(start).toBeGreaterThanOrEqual(min)
  expect(end).toBeLessThanOrEqual(max)
}
