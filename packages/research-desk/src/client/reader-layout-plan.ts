export interface ReaderLayoutInput {
  /**
   * Usable reading width in CSS px: the reader pane's content width BEFORE
   * side-panel reservations (measured pane width + reservedRight). It already
   * excludes window/sidebar chrome, page-root padding and section padding, so
   * it is neither the viewport nor the outer page-root box.
   */
  availableWidth: number
  inlineMode: boolean
  chatOpen: boolean
  thumbsOpen: boolean
}

export interface ReaderLayoutPlan {
  chatDockWidth: number
  chatInFlow: boolean
  thumbsInFlow: boolean
  /** Room the scroll container should reserve to the right of the text. */
  reservedRight: number
}

const THUMB_RAIL_WIDTH = 216

/**
 * R03: one source for the AI dock width. The CSS dock uses the planned width
 * verbatim (no separate min-width that could disagree on narrow panels).
 */
export const READER_CHAT_DOCK_MIN_WIDTH = 340
export const READER_CHAT_DOCK_MAX_WIDTH = 420

/**
 * R03 fallback before the pane ResizeObserver has reported: page-root
 * horizontal padding (28 × 2) + section padding (20 × 2) + borders (1 × 2).
 * Only used for the first unmeasured render, never for steady layout.
 */
export const READER_PANE_HORIZONTAL_CHROME = 98

/**
 * Decide whether side panels can take real layout width without crushing the
 * reading column. When they cannot, they remain drawers layered over the
 * reader; the text is never scaled down to make room.
 */
export function planReaderLayout(input: ReaderLayoutInput): ReaderLayoutPlan {
  const width = Math.max(0, input.availableWidth)
  const dock = Math.min(
    READER_CHAT_DOCK_MAX_WIDTH,
    Math.max(READER_CHAT_DOCK_MIN_WIDTH, Math.round(width * 0.36)),
  )
  // Two readable Chinese/English pages need roughly 360 px each plus gap and
  // page padding. Single-page reading can remain usable around 420 px.
  const minimumReader = input.inlineMode ? 760 : 420
  const chatInFlow = input.chatOpen && width - dock >= minimumReader
  const withoutChat = width - (chatInFlow ? dock : 0)
  const thumbsInFlow = input.thumbsOpen && withoutChat - THUMB_RAIL_WIDTH >= minimumReader
  return {
    chatDockWidth: dock,
    chatInFlow,
    thumbsInFlow,
    reservedRight: (chatInFlow ? dock : 0) + (thumbsInFlow ? THUMB_RAIL_WIDTH : 0),
  }
}

/**
 * R03: both side panels may stay open only when both can reserve real in-flow
 * space. Otherwise the UI keeps one drawer at a time, so the rail and the AI
 * dock never stack over the reading column or each other.
 */
export function readerSidePanelsFitTogether(availableWidth: number, inlineMode: boolean): boolean {
  const plan = planReaderLayout({
    availableWidth,
    inlineMode,
    chatOpen: true,
    thumbsOpen: true,
  })
  return plan.chatInFlow && plan.thumbsInFlow
}

export const READER_THUMB_RAIL_WIDTH = THUMB_RAIL_WIDTH

/**
 * Below this measured reader width, fitting two side-by-side pages would shrink
 * both below a readable body size. The reader keeps one full-width page and
 * offers an explicit 原文 / 中文 toggle instead of continuously shrinking text.
 */
export const READER_INLINE_TWO_COLUMN_MIN_WIDTH = 960

export interface InlineReadingViewPlan {
  /** True only after the reader has been measured and is too narrow for two columns. */
  single: boolean
  pagesPerRow: 1 | 2
}

export function planInlineReadingView(
  inlineMode: boolean,
  measuredReaderWidth: number,
): InlineReadingViewPlan {
  const single =
    inlineMode &&
    measuredReaderWidth > 0 &&
    measuredReaderWidth < READER_INLINE_TWO_COLUMN_MIN_WIDTH
  return { single, pagesPerRow: inlineMode && !single ? 2 : 1 }
}
