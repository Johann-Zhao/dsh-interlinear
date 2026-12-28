/**
 * Pure geometry/UX rules for document zoom and pan.
 *
 * The interaction model follows mature PDF/word processors (PDF.js viewer,
 * Word/Zotero-style zoom): zoom is visual immediately, the page point under
 * the cursor/viewport centre stays put, and crisp re-rasterization happens
 * after the gesture settles. Native scroll containers provide both scrollbars,
 * wheel/trackpad scrolling and edge clamping.
 */

/** Zoom factor is relative to fit-to-width: 100% === current fit width. */
export const MIN_ZOOM = 0.5
export const MAX_ZOOM = 3
export const ZOOM_STEP_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3] as const

/** Actual PDF viewport scale limits (CSS pixels per PDF point). */
export const MIN_RENDER_SCALE = 0.1
export const MAX_RENDER_SCALE = 8
/** Quiet period after the last zoom input before expensive raster work starts. */
export const ZOOM_SETTLE_MS = 160

export function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, value))
}

export function clampRenderScale(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.max(MIN_RENDER_SCALE, Math.min(MAX_RENDER_SCALE, value))
}

/** Next/previous keyboard/button zoom preset, skipping presets on the wrong side. */
export function nextZoomPreset(current: number, direction: 1 | -1): number {
  const value = clampZoom(current)
  if (direction > 0) {
    return ZOOM_STEP_PRESETS.find((step) => step > value + 0.001) ?? MAX_ZOOM
  }
  for (let index = ZOOM_STEP_PRESETS.length - 1; index >= 0; index -= 1) {
    const step = ZOOM_STEP_PRESETS[index] as number
    if (step < value - 0.001) return step
  }
  return MIN_ZOOM
}

/**
 * Ctrl+wheel / pinch zoom. Trackpads send many small deltas; exponential
 * scaling feels proportional and clamping one event's delta prevents jumps.
 */
export function zoomFromWheel(current: number, deltaY: number): number {
  const delta = Math.max(-80, Math.min(80, Number.isFinite(deltaY) ? deltaY : 0))
  return clampZoom(current * Math.exp(-delta * 0.0022))
}

export interface ZoomRect {
  left: number
  top: number
  width: number
  height: number
}

export interface ZoomPoint {
  clientX: number
  clientY: number
}

export interface ZoomAnchor {
  /** Wrapper/page whose rendered rectangle the normalized point belongs to. */
  page: number
  /** Normalized material point on the page/spread that must stay under the cursor. */
  fx: number
  fy: number
  /** Cursor/viewport-centre offset from the pane's left/top viewport edges. */
  offsetX: number
  offsetY: number
}

/** Map a viewport point onto a page/spread rect as normalized 0..1 coordinates. */
export function normalizedZoomPoint(
  rect: ZoomRect,
  point: ZoomPoint,
): { fx: number; fy: number } | undefined {
  if (rect.width <= 0 || rect.height <= 0) return undefined
  const fx = Math.max(0, Math.min(1, (point.clientX - rect.left) / rect.width))
  const fy = Math.max(0, Math.min(1, (point.clientY - rect.top) / rect.height))
  return { fx, fy }
}

/**
 * Scroll offsets that keep the anchored material point under the same cursor/
 * viewport position after layout has resized. `rect` is the page/spread rect
 * at the current scroll position; `viewportLeft/Top` are the scroll viewport
 * edges. Browsers clamp the returned values to their native scroll range.
 */
export function anchoredScrollPosition(input: {
  scrollLeft: number
  scrollTop: number
  rect: ZoomRect
  anchor: ZoomAnchor
  viewportLeft: number
  viewportTop: number
  maxScrollLeft?: number
  maxScrollTop?: number
}): { scrollLeft: number; scrollTop: number } {
  const { rect, anchor, viewportLeft, viewportTop } = input
  const anchorX = input.scrollLeft + rect.left + anchor.fx * rect.width
  const anchorY = input.scrollTop + rect.top + anchor.fy * rect.height
  let scrollLeft = anchorX - (viewportLeft + anchor.offsetX)
  let scrollTop = anchorY - (viewportTop + anchor.offsetY)
  if (input.maxScrollLeft !== undefined) {
    scrollLeft = Math.max(0, Math.min(Math.max(0, input.maxScrollLeft), scrollLeft))
  }
  if (input.maxScrollTop !== undefined) {
    scrollTop = Math.max(0, Math.min(Math.max(0, input.maxScrollTop), scrollTop))
  }
  return { scrollLeft, scrollTop }
}
