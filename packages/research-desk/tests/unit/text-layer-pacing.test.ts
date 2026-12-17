import { describe, expect, it } from 'vitest'
import { pacedTextContentStream, TEXT_LAYER_BATCH_SIZE } from '../../src/client/text-layer-pacing'

describe('text-layer pacing', () => {
  it('slices all items into small batches, preserving order, count and metadata', async () => {
    const items = Array.from({ length: 12 }, (_, index) => ({ str: `item-${index}` }))
    const source = { items, styles: { f1: { fontFamily: 'serif' } }, lang: 'en' }
    let yields = 0
    const stream = pacedTextContentStream(source, undefined, {
      yield: async () => {
        yields += 1
      },
    })
    const reader = stream.getReader()
    const batches: unknown[][] = []
    const seenStyles: unknown[] = []
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      batches.push(value.items)
      seenStyles.push(value.styles)
      expect(value.lang).toBe('en')
    }
    expect(batches.map((batch) => batch.length)).toEqual([2, 2, 2, 2, 2, 2])
    expect(batches.flat()).toEqual(items)
    expect(TEXT_LAYER_BATCH_SIZE).toBe(2)
    // First slice starts immediately; every later slice is preceded by a yield.
    expect(yields).toBe(batches.length - 1)
    expect(new Set(seenStyles).size).toBe(1)
    expect(seenStyles[0]).toBe(source.styles)
  })

  it('handles a short final slice and a custom batch size', async () => {
    const source = { items: [1, 2, 3, 4, 5], styles: {} }
    let yields = 0
    const stream = pacedTextContentStream(source, undefined, {
      batchSize: 3,
      yield: async () => {
        yields += 1
      },
    })
    const reader = stream.getReader()
    const sizes: number[] = []
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      sizes.push(value.items.length)
    }
    expect(sizes).toEqual([3, 2])
    expect(yields).toBe(1)
  })

  it('stops enqueueing once aborted (before start and between batches)', async () => {
    const source = { items: [{ str: 'a' }, { str: 'b' }, { str: 'c' }], styles: {} }
    let yields = 0
    const pre = new AbortController()
    pre.abort()
    const aborted = pacedTextContentStream(source, pre.signal, {
      yield: async () => {
        yields += 1
      },
    })
    expect(await aborted.getReader().read()).toEqual({ value: undefined, done: true })
    expect(yields).toBe(0)

    const mid = new AbortController()
    const stream = pacedTextContentStream(source, mid.signal, {
      yield: async () => {
        yields += 1
      },
    })
    const reader = stream.getReader()
    const first = await reader.read()
    expect(first.done).toBe(false)
    expect(first.value?.items).toHaveLength(2)
    mid.abort()
    expect((await reader.read()).done).toBe(true)
    // The signal is checked before yielding again.
    expect(yields).toBe(0)
  })
})
