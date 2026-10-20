import { describe, expect, it } from 'vitest'
import {
  bindClaims,
  normalizeText,
  type PageSource,
  QuoteBinder,
} from '../../src/host/evidence/binder'

const rect = { x: 0, y: 0, width: 100, height: 12 }

const pages: PageSource[] = [
  {
    page: 1,
    text: 'Envelope analysis is widely used in bearing diagnostics. The pro-\nposed method outperforms the time-domain indicators on early faults. It also reports limits.',
    blocks: [
      {
        id: 'p1-b0',
        page: 1,
        start: 0,
        end: 60,
        text: 'Envelope analysis is widely used in bearing diagnostics.',
        rect,
      },
      {
        id: 'p1-b1',
        page: 1,
        start: 61,
        end: 140,
        text: 'The proposed method outperforms the time-domain indicators on early faults.',
        rect,
      },
    ],
  },
  {
    page: 2,
    text: 'Load and speed conditions change the signal. Cross-domain validation is required.',
  },
]

describe('normalizeText', () => {
  it('joins hyphen line breaks', () => {
    expect(normalizeText('diagnos-\ntics')).toBe('diagnostics')
  })

  it('collapses whitespace and normalizes smart quotes and ligatures', () => {
    expect(normalizeText('the  \u201C\uFB01nal\u201D\tresult')).toBe('the "final" result')
  })
})

describe('QuoteBinder', () => {
  const binder = new QuoteBinder(pages)

  it('binds a verbatim quote on the reported page and returns a block id', () => {
    const result = binder.bindClaim({
      text: 'method is better',
      quote: 'outperforms the time-domain indicators',
      page: 1,
    })
    expect(result.verified).toBe(true)
    expect(result.tier).toBe('exact')
    expect(result.page).toBe(1)
    expect(result.spanId).toBe('p1-b1')
  })

  it('binds across a hyphen line break as a normalized match', () => {
    const result = binder.bindClaim({ text: 'proposed method', quote: 'The proposed method' })
    expect(result.verified).toBe(true)
    expect(result.tier).toBe('normalized')
    expect(result.matchedText?.includes('pro-\nposed')).toBe(true)
  })

  it('flags a page mismatch instead of trusting the model page', () => {
    const result = binder.bindClaim({
      text: 'x',
      quote: 'Cross-domain validation is required',
      page: 2,
    })
    expect(result.verified).toBe(true)
    expect(result.page).toBe(2)
    expect(result.pageMismatch).toBe(false)

    const wrong = binder.bindClaim({
      text: 'x',
      quote: 'outperforms the time-domain indicators',
      page: 2,
    })
    expect(wrong.verified).toBe(true)
    expect(wrong.page).toBe(1)
    expect(wrong.pageMismatch).toBe(true)
  })

  it('falls back to a word window when the model adds words at the edges', () => {
    const result = binder.bindClaim({
      text: 'x',
      quote:
        'As noted earlier, the proposed method outperforms the time-domain indicators on early faults, and more.',
    })
    expect(result.verified).toBe(true)
    expect(result.tier).toBe('substring')
  })

  it('drops a quote that does not exist', () => {
    const result = binder.bindClaim({ text: 'x', quote: 'this sentence was invented by the model' })
    expect(result.verified).toBe(false)
    expect(result.reason).toContain('not found')
  })

  it('drops quotes that are too short to verify', () => {
    const result = binder.bindClaim({ text: 'x', quote: 'ab' })
    expect(result.verified).toBe(false)
  })
})

describe('bindClaims', () => {
  it('splits verified and dropped claims and reports stats', () => {
    const result = bindClaims(pages, [
      { id: 'c1', text: 'a', quote: 'bearing diagnostics', page: 1 },
      { id: 'c2', text: 'b', quote: 'The proposed method', page: 1 },
      { id: 'c3', text: 'c', quote: 'Load and speed conditions change', page: 1 },
      { id: 'c4', text: 'd', quote: 'fabricated claim text that is not in the paper' },
    ])
    expect(result.claims.map((c) => c.id)).toEqual(['c1', 'c2', 'c3'])
    expect(result.stats.total).toBe(4)
    expect(result.stats.verified).toBe(3)
    expect(result.stats.dropped).toBe(1)
    expect(result.stats.pageMismatch).toBe(1)
    expect(result.dropped[0]?.reason).toContain('not found')
  })

  it('never emits an unverified claim', () => {
    const result = bindClaims(pages, [{ text: 'x', quote: 'invented' }])
    expect(result.claims.every((c) => c.verified)).toBe(true)
    expect(result.claims).toHaveLength(0)
  })
})
