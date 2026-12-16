import { describe, expect, it } from 'vitest'
import {
  anchoredScrollPosition,
  clampRenderScale,
  clampZoom,
  MAX_RENDER_SCALE,
  MAX_ZOOM,
  MIN_ZOOM,
  nextZoomPreset,
  normalizedZoomPoint,
  zoomFromWheel,
} from '../../src/client/reader-zoom'

describe('zoom steps and wheel', () => {
  it('clamps relative zoom and actual render scale', () => {
    expect(clampZoom(0.1)).toBe(MIN_ZOOM)
    expect(clampZoom(9)).toBe(MAX_ZOOM)
    expect(clampZoom(Number.NaN)).toBe(1)
    expect(clampRenderScale(99)).toBe(MAX_RENDER_SCALE)
    expect(clampRenderScale(0)).toBe(0.1)
  })

  it('steps through presets and skips presets on the wrong side of an arbitrary wheel value', () => {
    expect(nextZoomPreset(1, 1)).toBe(1.25)
    expect(nextZoomPreset(1, -1)).toBe(0.75)
    expect(nextZoomPreset(1.13, 1)).toBe(1.25)
    expect(nextZoomPreset(1.13, -1)).toBe(1)
    expect(nextZoomPreset(3, 1)).toBe(3)
    expect(nextZoomPreset(0.5, -1)).toBe(0.5)
  })

  it('zooms in when wheel delta is negative (Ctrl+wheel up) and scales proportionally', () => {
    expect(zoomFromWheel(1, -10)).toBeGreaterThan(1)
    expect(zoomFromWheel(1, 10)).toBeLessThan(1)
    const once = zoomFromWheel(1, -5)
    const twice = zoomFromWheel(once, -5)
    expect(twice).toBeCloseTo(zoomFromWheel(1, -10), 8)
    expect(zoomFromWheel(3, -80)).toBe(MAX_ZOOM)
    expect(zoomFromWheel(0.5, 80)).toBe(MIN_ZOOM)
  })
})

describe('anchored zoom geometry', () => {
  const rect = { left: 100, top: 50, width: 800, height: 1000 }

  it('maps a cursor point to normalized page/spread coordinates', () => {
    expect(normalizedZoomPoint(rect, { clientX: 500, clientY: 550 })).toEqual({ fx: 0.5, fy: 0.5 })
    expect(normalizedZoomPoint(rect, { clientX: 0, clientY: 9000 })).toEqual({ fx: 0, fy: 1 })
    expect(normalizedZoomPoint({ ...rect, width: 0 }, { clientX: 1, clientY: 1 })).toBeUndefined()
  })

  it('keeps the page centre under the viewport centre when a centred page grows', () => {
    // Before zoom: viewport [0..1000], page 800 wide centred at x=100; scroll 0.
    // After zoom 1.5x: page 1200 wide; new scroll area 1200, viewport centre 500.
    const anchor = { page: 1, fx: 0.5, fy: 0.5, offsetX: 500, offsetY: 400 }
    const after = { left: 0, top: 0, width: 1200, height: 1500 }
    const target = anchoredScrollPosition({
      scrollLeft: 0,
      scrollTop: 0,
      rect: after,
      anchor,
      viewportLeft: 0,
      viewportTop: 0,
      maxScrollLeft: 200,
      maxScrollTop: 700,
    })
    // New page centre = 0 + 0.5*1200 = 600 -> scrollLeft 100 so it sits at 500.
    expect(target.scrollLeft).toBe(100)
    // New material y=0.5*1500=750 at viewport y=0 => scrollTop=350.
    expect(target.scrollTop).toBe(350)
  })

  it('does not force horizontal scroll while a narrower page remains auto-centred', () => {
    const anchor = { page: 1, fx: 0.5, fy: 0.5, offsetX: 500, offsetY: 400 }
    const after = { left: 120, top: 0, width: 760, height: 950 }
    const target = anchoredScrollPosition({
      scrollLeft: 0,
      scrollTop: 0,
      rect: after,
      anchor,
      viewportLeft: 0,
      viewportTop: 0,
      maxScrollLeft: 0,
      maxScrollTop: 0,
    })
    expect(target).toEqual({ scrollLeft: 0, scrollTop: 0 })
  })

  it('keeps the material point under a non-centre cursor during zoom-in', () => {
    const point = { clientX: 300, clientY: 350 }
    const before = { left: 100, top: 50, width: 400, height: 500 }
    const norm = normalizedZoomPoint(before, point)
    expect(norm).toEqual({ fx: 0.5, fy: 0.6 })
    if (norm === undefined) throw new Error('expected a normalized anchor')
    const anchor = { page: 1, ...norm, offsetX: 250, offsetY: 300 }
    // Layout after 2x zoom with scroll reset to zero:
    const after = { left: 50, top: 50, width: 800, height: 1000 }
    const result = anchoredScrollPosition({
      scrollLeft: 0,
      scrollTop: 0,
      rect: after,
      anchor,
      viewportLeft: 50,
      viewportTop: 50,
      maxScrollLeft: 500,
      maxScrollTop: 1000,
    })
    // Material point (400,600) should land at client (300,350).
    expect(50 + 400 - result.scrollLeft).toBe(300)
    expect(50 + 600 - result.scrollTop).toBe(350)
  })
})
