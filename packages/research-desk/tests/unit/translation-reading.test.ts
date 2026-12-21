import { describe, expect, it } from 'vitest'
import { TranslatedRightPage } from '../../src/client/translation-reading.js'

describe('TranslatedRightPage layout guard (docs/24)', () => {
  const props = {
    page: 1,
    rendered: true,
    left: 671,
    width: 659,
    height: 853,
  } as const

  it('keeps the translation bitmap out of normal flow so continuous text starts at the page top', () => {
    const tree = TranslatedRightPage({
      ...props,
      mode: 'continuous',
      children: 'content',
    }) as unknown as {
      type: string
      props: {
        'data-rd-translated-face': number
        'data-rd-translation-mode': string
        children: Array<{ type: string; props: { style: Record<string, unknown> } }>
      }
    }
    expect(tree.type).toBe('div')
    expect(tree.props['data-rd-translated-face']).toBe(1)
    expect(tree.props['data-rd-translation-mode']).toBe('continuous')
    const canvas = tree.props.children[0]
    expect(canvas?.type).toBe('canvas')
    expect(canvas?.props.style).toMatchObject({
      position: 'absolute',
      inset: 0,
      display: 'block',
      width: '100%',
      height: '100%',
      visibility: 'hidden',
    })
    expect(tree.props.children[1]).toBe('content')
  })

  it('shows the bitmap only for in-place/original pages while always keeping it absolute', () => {
    for (const [mode, visibility] of [
      ['in-place', 'visible'],
      ['original', 'visible'],
      ['continuous', 'hidden'],
    ] as const) {
      const tree = TranslatedRightPage({
        ...props,
        mode,
        children: null,
      }) as unknown as {
        props: { children: Array<{ props: { style: Record<string, unknown> } }> }
      }
      const canvasStyle = tree.props.children[0]?.props.style
      expect(canvasStyle?.position).toBe('absolute')
      expect(canvasStyle?.visibility).toBe(visibility)
    }
  })
})
