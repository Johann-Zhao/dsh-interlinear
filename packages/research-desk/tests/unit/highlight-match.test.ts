import { describe, expect, it } from 'vitest'
import { findMatchingHighlight, scoreHighlightMatch } from '../../src/client/highlight-match.js'
import type { HighlightEntry } from '../../src/shared/vault.js'

function entry(patch: Partial<HighlightEntry>): HighlightEntry {
  return {
    id: 'hl-1',
    page: 1,
    quote: 'cloud edge test time adaptation',
    ...patch,
  }
}

const selection = {
  page: 1,
  text: 'cloud edge test time adaptation',
  start: 100,
  end: 135,
}

describe('scoreHighlightMatch', () => {
  it('returns 1 for the same stored span', () => {
    const highlight = entry({ start: 100, end: 135 })
    expect(scoreHighlightMatch(highlight, selection)).toBe(1)
  })

  it('matches a slightly wider selection around the same span', () => {
    const highlight = entry({ start: 104, end: 131 })
    expect(scoreHighlightMatch(highlight, selection)).toBeGreaterThanOrEqual(0.6)
  })

  it('rejects a different page even when the quote matches', () => {
    const highlight = entry({ page: 2, start: 100, end: 135 })
    expect(scoreHighlightMatch(highlight, selection)).toBe(0)
  })

  it('rejects unrelated text on the same page', () => {
    const highlight = entry({
      quote: 'a completely different sentence about pruning',
      start: 400,
      end: 440,
    })
    expect(scoreHighlightMatch(highlight, selection)).toBe(0)
  })

  it('matches legacy quote-only highlights by exact text', () => {
    const highlight = entry({})
    expect(scoreHighlightMatch(highlight, selection)).toBe(1)
  })

  it('matches a translated selection that has no text-layer offsets', () => {
    const highlight = entry({})
    expect(scoreHighlightMatch(highlight, { page: 1, text: highlight.quote })).toBe(1)
  })

  it('uses token overlap when offsets drifted', () => {
    const highlight = entry({ quote: 'cloud-edge test-time adaptation', start: 900, end: 940 })
    expect(scoreHighlightMatch(highlight, selection)).toBeGreaterThanOrEqual(0.6)
  })
})

describe('findMatchingHighlight', () => {
  it('returns the best overlapping highlight', () => {
    const unrelated = entry({ id: 'hl-2', quote: 'pruning strategy', start: 400, end: 420 })
    const target = entry({ id: 'hl-3', start: 100, end: 135 })
    expect(findMatchingHighlight([unrelated, target], selection)?.id).toBe('hl-3')
  })

  it('returns undefined when nothing overlaps', () => {
    const unrelated = entry({ id: 'hl-2', quote: 'pruning strategy', start: 400, end: 420 })
    expect(findMatchingHighlight([unrelated], selection)).toBeUndefined()
  })
})
