import { describe, expect, it } from 'vitest'
import {
  planInlineReadingView,
  planReaderLayout,
  READER_INLINE_TWO_COLUMN_MIN_WIDTH,
} from '../../src/client/reader-layout-plan'

describe('reader layout planning from measured width', () => {
  it('docks AI only when enough readable width remains', () => {
    const wide = planReaderLayout({
      availableWidth: 1366,
      inlineMode: true,
      chatOpen: true,
      thumbsOpen: false,
    })
    expect(wide.chatInFlow).toBe(true)
    expect(wide.reservedRight).toBeGreaterThanOrEqual(320)

    const narrow = planReaderLayout({
      availableWidth: 900,
      inlineMode: true,
      chatOpen: true,
      thumbsOpen: false,
    })
    expect(narrow.chatInFlow).toBe(false)
    expect(narrow.reservedRight).toBe(0)
  })

  it('never reserves a second rail when only one can fit', () => {
    const plan = planReaderLayout({
      availableWidth: 900,
      inlineMode: false,
      chatOpen: true,
      thumbsOpen: true,
    })
    expect(plan.chatInFlow).toBe(true)
    expect(plan.thumbsInFlow).toBe(false)
    expect(plan.reservedRight).toBe(plan.chatDockWidth)
  })

  it('keeps both panels as drawers in narrow reading', () => {
    const plan = planReaderLayout({
      availableWidth: 640,
      inlineMode: true,
      chatOpen: true,
      thumbsOpen: true,
    })
    expect(plan.chatInFlow).toBe(false)
    expect(plan.thumbsInFlow).toBe(false)
    expect(plan.reservedRight).toBe(0)
  })
})

describe('R03 narrow inline reading view', () => {
  it('uses one full-width page below the measured threshold and two columns above it', () => {
    expect(planInlineReadingView(true, 0)).toEqual({ single: false, pagesPerRow: 2 })
    expect(planInlineReadingView(true, 560)).toEqual({ single: true, pagesPerRow: 1 })
    expect(planInlineReadingView(true, 840)).toEqual({ single: true, pagesPerRow: 1 })
    expect(planInlineReadingView(true, READER_INLINE_TWO_COLUMN_MIN_WIDTH - 1)).toEqual({
      single: true,
      pagesPerRow: 1,
    })
    expect(planInlineReadingView(true, READER_INLINE_TWO_COLUMN_MIN_WIDTH)).toEqual({
      single: false,
      pagesPerRow: 2,
    })
    expect(planInlineReadingView(true, 1366)).toEqual({ single: false, pagesPerRow: 2 })
  })

  it('keeps ordinary single-column reading and unmeasured widths unchanged', () => {
    expect(planInlineReadingView(false, 560)).toEqual({ single: false, pagesPerRow: 1 })
    expect(planInlineReadingView(false, 1366)).toEqual({ single: false, pagesPerRow: 1 })
  })
})
