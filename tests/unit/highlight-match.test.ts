import { describe, expect, it } from 'vitest'
import {
  findMatchingHighlight,
  findMatchingZhHighlight,
  HIGHLIGHT_TOGGLE_THRESHOLD,
  scoreHighlightMatch,
  scoreZhHighlightMatch,
} from '../../src/client/highlight-match.js'
import type { HighlightEntry } from '../../src/shared/vault.js'

const QUOTE = 'cloud edge test time adaptation'
const CHINESE_SENTENCE = '机器人从经验中学习。它随时间改进。'

function entry(patch: Partial<HighlightEntry>): HighlightEntry {
  return {
    id: 'hl-1',
    page: 1,
    quote: QUOTE,
    ...patch,
  }
}

const selection = {
  page: 1,
  text: QUOTE,
  start: 100,
  end: 135,
}

/** A selection without text-layer offsets, like a translation selection. */
function textOnly(text: string, page = 1) {
  return { page, text }
}

describe('scoreHighlightMatch with offset anchors', () => {
  it('returns 1 for the same stored span', () => {
    const highlight = entry({ start: 100, end: 135 })
    expect(scoreHighlightMatch(highlight, selection)).toBe(1)
  })

  it('rejects a different page even when the quote and span match', () => {
    const highlight = entry({ page: 2, start: 100, end: 135 })
    expect(scoreHighlightMatch(highlight, selection)).toBe(0)
  })

  it('rejects unrelated text at another span on the same page', () => {
    const highlight = entry({
      quote: 'a completely different sentence about pruning',
      start: 400,
      end: 440,
    })
    expect(scoreHighlightMatch(highlight, selection)).toBe(0)
  })

  it('does not toggle for the old slightly narrower span (both directions must be >= 0.9)', () => {
    // 27 chars shared: 27/35 of the highlight and 27/27 of the selection.
    const highlight = entry({ start: 104, end: 131 })
    const score = scoreHighlightMatch(highlight, selection)
    expect(score).toBeCloseTo(27 / 35, 10)
    expect(score).toBeLessThan(HIGHLIGHT_TOGGLE_THRESHOLD)
    expect(findMatchingHighlight([highlight], selection)).toBeUndefined()
  })

  it('matches a slightly trimmed selection whose overlap still covers both sides >= 0.9', () => {
    // 33 chars shared: 33/35 of the highlight and 33/33 of the selection.
    const highlight = entry({ start: 100, end: 135 })
    const trimmed = { ...selection, start: 101, end: 134 }
    const score = scoreHighlightMatch(highlight, trimmed)
    expect(score).toBeCloseTo(33 / 35, 10)
    expect(score).toBeGreaterThanOrEqual(HIGHLIGHT_TOGGLE_THRESHOLD)
    expect(findMatchingHighlight([highlight], trimmed)?.id).toBe('hl-1')
  })

  it('accepts a score of exactly the 0.9 threshold and rejects just below it', () => {
    // Highlight [100, 200) vs selection [110, 200): 90 chars shared,
    // highlight coverage = 90/100 = 0.9, selection coverage = 90/90 = 1.
    const highlight = entry({ start: 100, end: 200 })
    const atThreshold = { ...selection, start: 110, end: 200 }
    expect(scoreHighlightMatch(highlight, atThreshold)).toBe(HIGHLIGHT_TOGGLE_THRESHOLD)
    expect(findMatchingHighlight([highlight], atThreshold)?.id).toBe('hl-1')

    // [111, 200): highlight coverage = 89/100 = 0.89 < 0.9.
    const justBelow = { ...selection, start: 111, end: 200 }
    const score = scoreHighlightMatch(highlight, justBelow)
    expect(score).toBeCloseTo(89 / 100, 10)
    expect(score).toBeLessThan(HIGHLIGHT_TOGGLE_THRESHOLD)
    expect(findMatchingHighlight([highlight], justBelow)).toBeUndefined()
  })

  it.each([
    {
      label: 'shorter selection inside the highlight, touching its end',
      highlightStart: 100,
      highlightEnd: 135,
      selectionStart: 110,
      selectionEnd: 135,
    },
    {
      label: 'shorter selection inside the highlight, touching its start',
      highlightStart: 100,
      highlightEnd: 135,
      selectionStart: 100,
      selectionEnd: 120,
    },
    {
      label: 'selection that only overlaps the right edge',
      highlightStart: 100,
      highlightEnd: 135,
      selectionStart: 125,
      selectionEnd: 150,
    },
    {
      label: 'selection that contains the highlight and extends right',
      highlightStart: 100,
      highlightEnd: 135,
      selectionStart: 100,
      selectionEnd: 150,
    },
    {
      label: 'selection that contains the highlight on both sides',
      highlightStart: 100,
      highlightEnd: 135,
      selectionStart: 90,
      selectionEnd: 150,
    },
    {
      label: 'stored highlight contained in the selection, wider on the right',
      highlightStart: 110,
      highlightEnd: 135,
      selectionStart: 100,
      selectionEnd: 135,
    },
    {
      label: 'selection wider on both sides than a narrow highlight',
      highlightStart: 100,
      highlightEnd: 135,
      selectionStart: 90,
      selectionEnd: 150,
    },
  ])('does not toggle: $label', (row) => {
    const highlight = entry({ start: row.highlightStart, end: row.highlightEnd })
    const candidate = {
      ...selection,
      start: row.selectionStart,
      end: row.selectionEnd,
    }
    const score = scoreHighlightMatch(highlight, candidate)
    expect(score).toBeGreaterThanOrEqual(0)
    expect(score).toBeLessThan(HIGHLIGHT_TOGGLE_THRESHOLD)
    expect(findMatchingHighlight([highlight], candidate)).toBeUndefined()
  })

  it.each([
    ['a single word', 'time', 116, 120],
    ['two words', 'cloud edge', 100, 110],
    ['three trailing words', 'test time adaptation', 111, 135],
    ['four of five words', 'cloud edge test time', 100, 120],
  ])(
    'does not toggle when the user selects %s inside a highlighted sentence',
    (_label, text, start, end) => {
      const highlight = entry({ start: 100, end: 135, quote: QUOTE })
      const withOffsets = {
        page: 1,
        text: text as string,
        start: start as number,
        end: end as number,
      }
      expect(scoreHighlightMatch(highlight, withOffsets)).toBeLessThan(HIGHLIGHT_TOGGLE_THRESHOLD)

      const highlightOnly = { page: 1, text: text as string }
      expect(scoreHighlightMatch(highlight, highlightOnly)).toBeLessThan(HIGHLIGHT_TOGGLE_THRESHOLD)
      expect(findMatchingHighlight([highlight], withOffsets)).toBeUndefined()
      expect(findMatchingHighlight([highlight], highlightOnly)).toBeUndefined()
    },
  )

  it('does not use token/text fallback when both offsets are present but barely overlap', () => {
    // Same words, hyphenated: the old token fallback would call this a match.
    // [130, 170) and [100, 135) share 5 chars: 5/40 of the highlight and
    // 5/35 of the selection, so the weaker direction is 0.125.
    const highlight = entry({ quote: 'cloud-edge test-time adaptation', start: 130, end: 170 })
    const score = scoreHighlightMatch(highlight, selection)
    expect(score).toBeCloseTo(5 / 40, 10)
    expect(score).toBeLessThan(HIGHLIGHT_TOGGLE_THRESHOLD)
    expect(findMatchingHighlight([highlight], selection)).toBeUndefined()
  })

  it('does not fall back to tokens when the saved offsets drifted to another location', () => {
    // Old test expected >= 0.6 via token overlap. [900, 940) and [100, 135)
    // do not intersect at all, so the repeated sentence is at another place.
    const highlight = entry({ quote: 'cloud-edge test-time adaptation', start: 900, end: 940 })
    expect(scoreHighlightMatch(highlight, selection)).toBe(0)
    expect(findMatchingHighlight([highlight], selection)).toBeUndefined()
  })

  it('selecting the second occurrence of a repeated sentence does not match the first', () => {
    const first = entry({ id: 'hl-first', start: 100, end: 135 })
    const second = entry({ id: 'hl-second', start: 400, end: 435 })
    const atSecond = { page: 1, text: QUOTE, start: 400, end: 435 }
    const atFirst = { page: 1, text: QUOTE, start: 100, end: 135 }
    expect(scoreHighlightMatch(first, atSecond)).toBe(0)
    expect(scoreHighlightMatch(second, atSecond)).toBe(1)
    expect(findMatchingHighlight([first], atSecond)).toBeUndefined()
    expect(findMatchingHighlight([first, second], atSecond)?.id).toBe('hl-second')
    expect(findMatchingHighlight([first, second], atFirst)?.id).toBe('hl-first')
  })

  it('scores malformed stored offsets as 0 instead of falling through to text', () => {
    const empty = entry({ start: 120, end: 120 })
    const reversed = entry({ start: 135, end: 100 })
    const negative = entry({ start: -10, end: 120 })
    expect(scoreHighlightMatch(empty, selection)).toBe(0)
    expect(scoreHighlightMatch(reversed, selection)).toBe(0)
    expect(scoreHighlightMatch(negative, selection)).toBe(0)
  })

  it('scores malformed selection offsets as 0 even when the quote is identical', () => {
    const highlight = entry({ start: 100, end: 135 })
    expect(scoreHighlightMatch(highlight, { ...selection, start: 100, end: 100 })).toBe(0)
    expect(scoreHighlightMatch(highlight, { ...selection, start: 140, end: 100 })).toBe(0)
    expect(scoreHighlightMatch(highlight, { ...selection, start: Number.NaN })).toBe(0)
  })
})

describe('scoreHighlightMatch text fallback (no comparable offsets)', () => {
  it('matches legacy quote-only highlights by exact text', () => {
    const highlight = entry({})
    expect(scoreHighlightMatch(highlight, selection)).toBe(1)
    expect(scoreHighlightMatch(highlight, textOnly(QUOTE))).toBe(1)
    expect(findMatchingHighlight([highlight], textOnly(QUOTE))?.id).toBe('hl-1')
  })

  it('matches a translated selection that has no offsets against an offset highlight', () => {
    const highlight = entry({ start: 100, end: 135 })
    expect(scoreHighlightMatch(highlight, textOnly(QUOTE))).toBe(1)
    expect(findMatchingHighlight([highlight], textOnly(QUOTE))?.id).toBe('hl-1')
  })

  it('matches legacy quote-only highlights when only case, punctuation or hyphenation differs', () => {
    const highlight = entry({ quote: 'Cloud-Edge, Test-Time Adaptation.' })
    expect(scoreHighlightMatch(highlight, textOnly('cloud edge test time adaptation'))).toBe(1)
    expect(
      scoreHighlightMatch(highlight, textOnly('  CLOUD—EDGE / test time   ADAPTATION!  ')),
    ).toBe(1)
    expect(findMatchingHighlight([highlight], textOnly('cloud edge test time adaptation'))).toBe(
      highlight,
    )
  })

  it('matches hyphen/comma variants when offsets are missing on either side', () => {
    const highlight = entry({ quote: 'cloud-edge test-time adaptation' })
    const variant = textOnly('cloud edge, test time adaptation.')
    expect(scoreHighlightMatch(highlight, variant)).toBeGreaterThanOrEqual(
      HIGHLIGHT_TOGGLE_THRESHOLD,
    )
    // The selection has its own offsets while the legacy highlight has none.
    const legacy = entry({ quote: 'cloud-edge test-time adaptation' })
    const withSelectionOffsets = {
      page: 1,
      text: 'cloud edge, test time adaptation.',
      start: 20,
      end: 55,
    }
    expect(scoreHighlightMatch(legacy, withSelectionOffsets)).toBeGreaterThanOrEqual(
      HIGHLIGHT_TOGGLE_THRESHOLD,
    )
  })

  it('uses multiset token Jaccard when canonical text differs but tokens agree', () => {
    const highlight = entry({ quote: 'adaptation time test edge cloud' })
    expect(scoreHighlightMatch(highlight, textOnly(QUOTE))).toBe(1)
  })

  it('does not match legacy quote-only highlights against a word or phrase inside the quote', () => {
    const highlight = entry({})
    for (const fragment of ['time', 'cloud edge', 'cloud edge test time', 'cloud edge pruning']) {
      const score = scoreHighlightMatch(highlight, textOnly(fragment))
      expect(score, fragment).toBeGreaterThanOrEqual(0)
      expect(score, fragment).toBeLessThan(HIGHLIGHT_TOGGLE_THRESHOLD)
      expect(findMatchingHighlight([highlight], textOnly(fragment)), fragment).toBeUndefined()
    }
  })

  it('scores partial token overlap as shared / union', () => {
    const highlight = entry({})
    // {cloud, edge, pruning} vs the five highlight tokens: shared 2, union 6.
    expect(scoreHighlightMatch(highlight, textOnly('cloud edge pruning'))).toBeCloseTo(2 / 6, 10)
  })

  it('rejects a proper subset or superset even when raw Jaccard reaches 0.9 on a long sentence', () => {
    const quote = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet'
    const highlight = entry({ quote })
    const missingOneWord = textOnly('alpha bravo charlie delta echo foxtrot golf hotel india')
    const oneExtraWord = textOnly(
      'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo',
    )
    // Raw Jaccard would be 9/10 = 0.9 and 10/11 ≈ 0.909, but these are a
    // shorter and a longer selection, not the highlighted sentence.
    expect(scoreHighlightMatch(highlight, missingOneWord)).toBeLessThan(HIGHLIGHT_TOGGLE_THRESHOLD)
    expect(scoreHighlightMatch(highlight, oneExtraWord)).toBeLessThan(HIGHLIGHT_TOGGLE_THRESHOLD)
    expect(findMatchingHighlight([highlight], missingOneWord)).toBeUndefined()
    expect(findMatchingHighlight([highlight], oneExtraWord)).toBeUndefined()
  })

  it('never lets a dropped single-letter word match by token set equality', () => {
    const highlight = entry({ quote: 'a new method' })
    expect(scoreHighlightMatch(highlight, textOnly('new method'))).toBeLessThan(
      HIGHLIGHT_TOGGLE_THRESHOLD,
    )
    expect(findMatchingHighlight([highlight], textOnly('new method'))).toBeUndefined()
    expect(
      scoreHighlightMatch(entry({ quote: 'new method' }), textOnly('a new method')),
    ).toBeLessThan(HIGHLIGHT_TOGGLE_THRESHOLD)
  })

  it('keeps technical symbols significant (C++ is not C)', () => {
    const highlight = entry({ quote: 'C++' })
    expect(scoreHighlightMatch(highlight, textOnly('c++'))).toBe(1)
    expect(scoreHighlightMatch(highlight, textOnly('C'))).toBeLessThan(HIGHLIGHT_TOGGLE_THRESHOLD)
    expect(findMatchingHighlight([highlight], textOnly('C'))).toBeUndefined()
  })

  it('does not match Chinese substrings against a whole highlighted sentence', () => {
    const highlight = entry({ quote: CHINESE_SENTENCE })
    for (const fragment of [
      '从经验中学习',
      '它随时间改进。',
      '随',
      '时间改进',
      '机器人从经验中学习。',
    ]) {
      const score = scoreHighlightMatch(highlight, textOnly(fragment))
      expect(score, fragment).toBeGreaterThanOrEqual(0)
      expect(score, fragment).toBeLessThan(HIGHLIGHT_TOGGLE_THRESHOLD)
      expect(findMatchingHighlight([highlight], textOnly(fragment)), fragment).toBeUndefined()
    }
  })

  it('matches the identical Chinese sentence and punctuation-only variants', () => {
    const highlight = entry({ quote: CHINESE_SENTENCE })
    expect(scoreHighlightMatch(highlight, textOnly(CHINESE_SENTENCE))).toBe(1)
    expect(findMatchingHighlight([highlight], textOnly(CHINESE_SENTENCE))?.id).toBe('hl-1')
    // Chinese full stop / exclamation mark changes, plus a missing inner comma
    // in the highlight variant, are punctuation-only differences.
    const punctuated = entry({ quote: '机器人，从经验中学习！它随时间改进.' })
    expect(scoreHighlightMatch(punctuated, textOnly('机器人从经验中学习。它随时间改进。'))).toBe(1)
  })

  it('handles empty, whitespace-only, punctuation-only and single-character text safely', () => {
    const emptyQuote = entry({ quote: '' })
    expect(scoreHighlightMatch(emptyQuote, textOnly(''))).toBe(0)
    expect(scoreHighlightMatch(entry({ quote: '   ' }), textOnly('\n\t'))).toBe(0)
    expect(scoreHighlightMatch(entry({ quote: '...' }), textOnly('...'))).toBe(0)
    expect(scoreHighlightMatch(entry({ quote: '++' }), textOnly('++'))).toBe(0)
    expect(scoreHighlightMatch(entry({ quote: '##' }), textOnly('##'))).toBe(0)
    expect(findMatchingHighlight([emptyQuote], textOnly(''))).toBeUndefined()

    const single = entry({ quote: 'A' })
    expect(scoreHighlightMatch(single, textOnly('a'))).toBe(1)
    expect(scoreHighlightMatch(single, textOnly('b'))).toBe(0)
    expect(scoreHighlightMatch(entry({ quote: 'a b' }), textOnly('a'))).toBeLessThan(
      HIGHLIGHT_TOGGLE_THRESHOLD,
    )
    expect(scoreHighlightMatch(entry({ quote: '好' }), textOnly('好'))).toBe(1)
    expect(scoreHighlightMatch(entry({ quote: '好' }), textOnly('好学'))).toBeLessThan(
      HIGHLIGHT_TOGGLE_THRESHOLD,
    )
  })

  it('does not match across different pages even when quote-only text is identical', () => {
    const highlight = entry({ page: 2 })
    expect(scoreHighlightMatch(highlight, textOnly(QUOTE, 1))).toBe(0)
  })
})

describe('findMatchingHighlight', () => {
  it('returns the best overlapping highlight', () => {
    const unrelated = entry({ id: 'hl-2', quote: 'pruning strategy', start: 400, end: 420 })
    const target = entry({ id: 'hl-3', start: 100, end: 135 })
    expect(findMatchingHighlight([unrelated, target], selection)?.id).toBe('hl-3')
  })

  it('returns the highest-scoring match even when several qualify', () => {
    const slightlyTrimmed = entry({ id: 'hl-trimmed', start: 101, end: 134 })
    const exact = entry({ id: 'hl-exact', start: 100, end: 135 })
    expect(findMatchingHighlight([slightlyTrimmed, exact], selection)?.id).toBe('hl-exact')
    expect(findMatchingHighlight([exact, slightlyTrimmed], selection)?.id).toBe('hl-exact')
  })

  it('keeps the earlier entry when scores tie', () => {
    const first = entry({ id: 'hl-first', start: 100, end: 135 })
    const second = entry({ id: 'hl-second', start: 100, end: 135 })
    expect(findMatchingHighlight([first, second], selection)?.id).toBe('hl-first')
  })

  it('returns undefined when nothing matches; it never falls back to a lower-scoring entry', () => {
    const unrelated = entry({ id: 'hl-2', quote: 'pruning strategy', start: 400, end: 420 })
    const narrower = entry({ id: 'hl-narrow', start: 104, end: 131 })
    expect(findMatchingHighlight([unrelated], selection)).toBeUndefined()
    expect(findMatchingHighlight([unrelated, narrower], selection)).toBeUndefined()
    expect(findMatchingHighlight([], selection)).toBeUndefined()
  })

  it('only exposes cancel when the pure score reaches the exported threshold', () => {
    expect(HIGHLIGHT_TOGGLE_THRESHOLD).toBe(0.9)
    const highlight = entry({ start: 100, end: 135 })
    // [104, 134): 30/35 of the highlight but only 30/30 of the selection → 6/7.
    const below = { ...selection, start: 104, end: 134 }
    expect(scoreHighlightMatch(highlight, below)).toBeCloseTo(6 / 7, 10)
    expect(findMatchingHighlight([highlight], below)).toBeUndefined()
    // Any selection the pure score places at/above the threshold is returned.
    const candidates = [
      { start: 100, end: 135 },
      { start: 101, end: 134 },
      { start: 100, end: 136 },
    ]
    for (const candidate of candidates) {
      const score = scoreHighlightMatch(highlight, { ...selection, ...candidate })
      expect(findMatchingHighlight([highlight], { ...selection, ...candidate }) !== undefined).toBe(
        score >= HIGHLIGHT_TOGGLE_THRESHOLD,
      )
    }
  })
})

describe('Chinese highlight identity inside a translated block', () => {
  const ZH = '机器人从经验中学习。它随时间改进。'
  const zhEntry = (patch: Partial<HighlightEntry> = {}): HighlightEntry => ({
    id: 'hl-zh',
    page: 2,
    quote: 'The English source paragraph that owns this translation.',
    zhQuote: ZH,
    zhBlockId: 'p2-b7',
    zhStart: 0,
    zhEnd: ZH.length,
    ...patch,
  })
  const zhSelection = {
    page: 2,
    blockId: 'p2-b7',
    quote: ZH,
    start: 0,
    end: ZH.length,
  }

  it('matches the same page, block and offsets', () => {
    expect(scoreZhHighlightMatch(zhEntry(), zhSelection)).toBe(1)
    expect(findMatchingZhHighlight([zhEntry()], zhSelection)?.id).toBe('hl-zh')
  })

  it('does not reuse an English source anchor to collapse different Chinese sentences', () => {
    const other = zhEntry({
      id: 'hl-other',
      zhQuote: '第二句结论。',
      zhStart: ZH.length,
      zhEnd: ZH.length + 6,
    })
    expect(scoreZhHighlightMatch(other, zhSelection)).toBe(0)
    expect(findMatchingZhHighlight([other], zhSelection)).toBeUndefined()
  })

  it('distinguishes the same repeated phrase at different positions in the block', () => {
    const repeated = zhEntry({ zhStart: 9, zhEnd: 11, zhQuote: '它随' })
    expect(
      scoreZhHighlightMatch(repeated, {
        page: 2,
        blockId: 'p2-b7',
        quote: '它随',
        start: 0,
        end: 2,
      }),
    ).toBe(0)
  })

  it('never treats a contained phrase as the whole saved highlight', () => {
    const inside = { ...zhSelection, quote: '机器人', start: 0, end: 3 }
    expect(scoreZhHighlightMatch(zhEntry(), inside)).toBeLessThan(HIGHLIGHT_TOGGLE_THRESHOLD)
    expect(findMatchingZhHighlight([zhEntry()], inside)).toBeUndefined()
  })

  it('supports legacy highlights without offsets by exact canonical Chinese text', () => {
    const legacy = zhEntry({ id: 'hl-old', zhStart: undefined, zhEnd: undefined })
    expect(findMatchingZhHighlight([legacy], zhSelection)?.id).toBe('hl-old')
    expect(
      findMatchingZhHighlight([legacy], { ...zhSelection, quote: '机器人从经验中学习' }),
    ).toBeUndefined()
  })

  it('requires the owning block and rejects malformed spans instead of falling back', () => {
    expect(findMatchingZhHighlight([zhEntry({ zhBlockId: 'p2-b8' })], zhSelection)).toBeUndefined()
    expect(
      findMatchingZhHighlight([zhEntry({ zhBlockId: undefined })], zhSelection),
    ).toBeUndefined()
    expect(findMatchingZhHighlight([zhEntry({ page: 3 })], zhSelection)).toBeUndefined()
    expect(scoreZhHighlightMatch(zhEntry({ zhStart: 5, zhEnd: 3 }), zhSelection)).toBe(0)
    expect(scoreZhHighlightMatch(zhEntry({ zhStart: 0, zhEnd: 999 }), zhSelection)).toBeLessThan(
      HIGHLIGHT_TOGGLE_THRESHOLD,
    )
    expect(scoreZhHighlightMatch(zhEntry({ zhStart: Number.NaN }), zhSelection)).toBe(0)
  })
})
