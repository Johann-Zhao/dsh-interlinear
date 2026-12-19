import { describe, expect, it } from 'vitest'
import {
  type PositionedTranslation,
  reuseTranslationLayout,
} from '../../src/client/translation-page'

describe('zoom-stable Chinese translation layout', () => {
  const prior: PositionedTranslation = {
    id: 'p9-b4',
    sourceIds: ['p9-b4'],
    translated: '对比学习拉近同一实例的不同视图，并把不同实例推开，从而学到更有区分度的特征。',
    source: 'Contrastive learning pulls different views of the same instance together.',
    lines: ['对比学习拉近同一实例的不同视图，并把不', '同实例推开，从而学到更有区分度的特征。'],
    bounds: { left: 80, top: 240, width: 320, height: 96 },
    eraseRects: [{ left: 80, top: 240, width: 320, height: 96 }],
    lineHeight: 30,
    fontSize: 25,
    heading: false,
    title: false,
    caption: false,
    fontFamily: 'serif',
  }

  it.each([0.5, 0.67, 0.8, 1, 1.25, 1.5, 2, 3])(
    'keeps exactly the accepted Chinese lines and scales type at zoom %s×',
    (scale) => {
      const reused = reuseTranslationLayout(prior, {
        left: prior.bounds.left * scale,
        top: prior.bounds.top * scale,
        width: prior.bounds.width * scale,
        height: prior.bounds.height * scale,
      })
      expect(reused?.lines).toEqual(prior.lines)
      expect(reused?.fontSize).toBeCloseTo(prior.fontSize * scale, 8)
    },
  )

  it('uses the tighter dimension for rounded geometry and refuses invalid plans', () => {
    const reused = reuseTranslationLayout(prior, {
      left: 0,
      top: 0,
      width: prior.bounds.width * 1.25 - 0.2,
      height: prior.bounds.height * 1.25,
    })
    expect(reused?.lines).toEqual(prior.lines)
    expect(reused?.fontSize).toBeLessThan(prior.fontSize * 1.25)
    expect(reuseTranslationLayout(undefined, prior.bounds)).toBeUndefined()
    expect(reuseTranslationLayout({ ...prior, fontSize: 0 }, prior.bounds)).toBeUndefined()
    expect(reuseTranslationLayout(prior, { ...prior.bounds, width: 0 })).toBeUndefined()
  })
})
