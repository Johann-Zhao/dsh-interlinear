import { describe, expect, it } from 'vitest'
import {
  planInlineReadingView,
  planReaderLayout,
  READER_CHAT_DOCK_MIN_WIDTH,
  READER_INLINE_TWO_COLUMN_MIN_WIDTH,
  READER_PANE_HORIZONTAL_CHROME,
  readerSidePanelsFitTogether,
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

  it('R03: uses the measured pane width and one 340 px dock floor everywhere', () => {
    // 840 panel → 742 px reader content (840 − 98 chrome), not the 840 outer box.
    const p840 = planReaderLayout({
      availableWidth: 840 - READER_PANE_HORIZONTAL_CHROME,
      inlineMode: false,
      chatOpen: true,
      thumbsOpen: false,
    })
    expect(READER_CHAT_DOCK_MIN_WIDTH).toBe(340)
    expect(p840.chatDockWidth).toBe(340)
    // 742 − 340 = 402 < 420: overlay drawer instead of a 422 px in-flow pane.
    expect(p840.chatInFlow).toBe(false)
    expect(p840.reservedRight).toBe(0)

    // 880 panel → 782 − 340 = 442 ≥ 420: still fits in flow above the floor.
    const p880 = planReaderLayout({
      availableWidth: 880 - READER_PANE_HORIZONTAL_CHROME,
      inlineMode: false,
      chatOpen: true,
      thumbsOpen: false,
    })
    expect(p880.chatDockWidth).toBe(340)
    expect(p880.chatInFlow).toBe(true)
    expect(p880.reservedRight).toBe(340)

    // Measured CSS px columns from the 125 % and sidebar audit states.
    const p1024 = planReaderLayout({
      availableWidth: 1024 - READER_PANE_HORIZONTAL_CHROME,
      inlineMode: false,
      chatOpen: true,
      thumbsOpen: false,
    })
    expect(p1024.chatDockWidth).toBe(340)
    expect(p1024.chatInFlow).toBe(true)
    const p1126 = planReaderLayout({
      availableWidth: 1126 - READER_PANE_HORIZONTAL_CHROME,
      inlineMode: true,
      chatOpen: true,
      thumbsOpen: false,
    })
    expect(p1126.chatDockWidth).toBe(370)
    expect(p1126.chatInFlow).toBe(false)
    const p1600 = planReaderLayout({
      availableWidth: 1600 - READER_PANE_HORIZONTAL_CHROME,
      inlineMode: true,
      chatOpen: true,
      thumbsOpen: false,
    })
    expect(p1600.chatDockWidth).toBe(420)
    expect(p1600.chatInFlow).toBe(true)
    expect(p1600.reservedRight).toBe(420)
  })

  it('R03: keeps both side panels open only when both reserve real width', () => {
    // 1600 panel → 1502: 1502−420=1082, −216=866 ≥ 760 → both in flow.
    expect(readerSidePanelsFitTogether(1600 - READER_PANE_HORIZONTAL_CHROME, true)).toBe(true)
    // 1536 panel → 1438: 1438−420=1018, −216=802 ≥ 760 → both in flow.
    expect(readerSidePanelsFitTogether(1536 - READER_PANE_HORIZONTAL_CHROME, true)).toBe(true)
    // 1366 panel → 1268: 1268−420=848, −216=632 < 760 → one drawer at a time.
    expect(readerSidePanelsFitTogether(1366 - READER_PANE_HORIZONTAL_CHROME, true)).toBe(false)
    expect(readerSidePanelsFitTogether(1280 - READER_PANE_HORIZONTAL_CHROME, true)).toBe(false)
    expect(readerSidePanelsFitTogether(840 - READER_PANE_HORIZONTAL_CHROME, true)).toBe(false)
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
