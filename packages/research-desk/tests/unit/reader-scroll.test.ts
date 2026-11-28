import { describe, expect, it } from 'vitest'
import { scrollThumbMetrics, scrollTopForThumb } from '../../src/client/reader-scroll.js'

describe('reader scroll rail', () => {
  it('hides when there is nothing to scroll', () => {
    expect(
      scrollThumbMetrics({
        scrollTop: 0,
        scrollHeight: 500,
        clientHeight: 500,
        trackHeight: 300,
      }).hidden,
    ).toBe(true)
    expect(
      scrollThumbMetrics({
        scrollTop: 0,
        scrollHeight: 2000,
        clientHeight: 500,
        trackHeight: 0,
      }).hidden,
    ).toBe(true)
  })

  it('computes a proportional thumb with a minimum height', () => {
    const metrics = scrollThumbMetrics({
      scrollTop: 750,
      scrollHeight: 2000,
      clientHeight: 500,
      trackHeight: 300,
    })
    expect(metrics.hidden).toBe(false)
    expect(metrics.progress).toBeCloseTo(0.5)
    expect(metrics.thumbHeight).toBe(75)
    expect(metrics.thumbTop).toBeCloseTo(112.5)
  })

  it('round-trips thumb positions and clamps the extremes', () => {
    expect(
      scrollTopForThumb({
        thumbTop: 112.5,
        trackHeight: 300,
        scrollHeight: 2000,
        clientHeight: 500,
      }),
    ).toBeCloseTo(750)
    expect(
      scrollTopForThumb({
        thumbTop: -100,
        trackHeight: 300,
        scrollHeight: 2000,
        clientHeight: 500,
      }),
    ).toBe(0)
    expect(
      scrollTopForThumb({
        thumbTop: 9999,
        trackHeight: 300,
        scrollHeight: 2000,
        clientHeight: 500,
      }),
    ).toBe(1500)
  })
})
