export interface ReaderLayoutInput {
  /** Measured width of the workbench panel, not window.innerWidth. */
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
 * Decide whether side panels can take real layout width without crushing the
 * reading column. When they cannot, they remain drawers layered over the
 * reader; the text is never scaled down to make room.
 */
export function planReaderLayout(input: ReaderLayoutInput): ReaderLayoutPlan {
  const width = Math.max(0, input.availableWidth)
  const dock = Math.min(420, Math.max(320, Math.round(width * 0.36)))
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
