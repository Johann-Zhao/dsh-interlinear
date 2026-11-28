/** Pure geometry for the custom reader scroll rail (no DOM dependencies). */

export interface ScrollThumbMetrics {
  hidden: boolean
  thumbHeight: number
  thumbTop: number
  /** 0..1 scroll progress, clamped. */
  progress: number
}

export function scrollThumbMetrics(options: {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
  trackHeight: number
  minThumb?: number
}): ScrollThumbMetrics {
  const { scrollTop, scrollHeight, clientHeight, trackHeight } = options
  const minThumb = options.minThumb ?? 40
  const maxScroll = Math.max(0, scrollHeight - clientHeight)
  if (!Number.isFinite(trackHeight) || trackHeight <= 0 || maxScroll <= 0) {
    return { hidden: true, thumbHeight: 0, thumbTop: 0, progress: 0 }
  }
  const progress = Math.max(0, Math.min(1, scrollTop / maxScroll))
  const thumbHeight = Math.max(
    minThumb,
    Math.min(trackHeight, (clientHeight / scrollHeight) * trackHeight),
  )
  const thumbTop = progress * Math.max(0, trackHeight - thumbHeight)
  return { hidden: false, thumbHeight, thumbTop, progress }
}

/** Convert a thumb top offset back into a scrollTop value (drag/click). */
export function scrollTopForThumb(options: {
  thumbTop: number
  trackHeight: number
  scrollHeight: number
  clientHeight: number
  minThumb?: number
}): number {
  const { thumbTop, trackHeight, scrollHeight, clientHeight } = options
  const maxScroll = Math.max(0, scrollHeight - clientHeight)
  if (maxScroll <= 0 || !Number.isFinite(trackHeight) || trackHeight <= 0) return 0
  const metrics = scrollThumbMetrics({
    scrollTop: 0,
    scrollHeight,
    clientHeight,
    trackHeight,
    minThumb: options.minThumb,
  })
  const travel = trackHeight - metrics.thumbHeight
  if (travel <= 0) return 0
  return Math.max(0, Math.min(1, thumbTop / travel)) * maxScroll
}
