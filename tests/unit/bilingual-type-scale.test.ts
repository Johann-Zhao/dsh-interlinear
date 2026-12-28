import { describe, expect, it } from 'vitest'
import { bilingualTypeScale } from '../../src/client/bilingual/mirror-page.js'

describe('readable Chinese mirror type scale', () => {
  it('uses a smaller, continuous reading scale while keeping clear hierarchy', () => {
    const narrow = bilingualTypeScale(560)
    const fitted = bilingualTypeScale(740)
    const wide = bilingualTypeScale(920)
    const maximum = bilingualTypeScale(1200)

    expect(fitted.bodyPx).toBe(14)
    expect(narrow.bodyPx).toBe(14)
    expect(wide.bodyPx).toBeCloseTo(17.02, 5)
    expect(maximum.bodyPx).toBe(18)

    expect(fitted).toMatchObject({ titlePx: 23, headingPx: 18, captionPx: 13, metaPx: 12 })
    expect(wide.bodyPx).toBeGreaterThan(fitted.bodyPx)
    expect(maximum.bodyPx).toBeGreaterThan(wide.bodyPx)
    for (const scale of [narrow, fitted, wide, maximum]) {
      expect(scale.titlePx).toBeGreaterThan(scale.headingPx)
      expect(scale.headingPx).toBeGreaterThan(scale.bodyPx)
      expect(scale.bodyPx).toBeGreaterThan(scale.captionPx)
      expect(scale.captionPx).toBeGreaterThan(scale.metaPx)
      expect(scale.bodyPx).toBeGreaterThanOrEqual(14)
    }
  })

  it('treats invalid preview widths as a safe fitted page width', () => {
    expect(bilingualTypeScale(Number.NaN)).toEqual(bilingualTypeScale(740))
    expect(bilingualTypeScale(0)).toEqual(bilingualTypeScale(1))
    expect(bilingualTypeScale(-100)).toEqual(bilingualTypeScale(1))
  })
})
