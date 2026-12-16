import { describe, expect, it } from 'vitest'
import type { PositionedTranslation } from '../../src/client/translation-page.js'
import {
  highlightedLineIndexes,
  highlightedRanges,
  mapSourceQuoteToChinese,
  mapTranslatedSelection,
  splitSentences,
} from '../../src/client/translation-selection.js'

function box(overrides: Partial<PositionedTranslation> = {}): PositionedTranslation {
  return {
    id: 'p1-b1',
    sourceIds: ['p1-b1'],
    lines: ['机器人从经验中学习。它随时间改', '进。'],
    source: 'The robot learns from experience. It improves over time.',
    bounds: { left: 10, top: 20, width: 200, height: 30 },
    eraseRects: [{ left: 10, top: 20, width: 200, height: 30 }],
    lineHeight: 12,
    fontSize: 12,
    heading: false,
    title: false,
    caption: false,
    fontFamily: 'serif',
    ...overrides,
  }
}

describe('translation selection mapping', () => {
  it('splits sentences for alignment', () => {
    const spans = splitSentences('第一句。第二句！')
    expect(spans).toHaveLength(2)
    expect(spans[0]).toEqual({ start: 0, end: 4 })
    expect(spans[1]).toEqual({ start: 4, end: 8 })
  })

  it('maps a selected Chinese sentence to its English sentence', () => {
    const value = box()
    const text = value.lines.join('')
    const start = text.indexOf('它随时间')
    const mapping = mapTranslatedSelection(value, start, text.length)
    expect(mapping).toBeDefined()
    expect(mapping?.quote).toContain('It improves over time')
    expect(mapping?.quote).not.toContain('The robot')
  })

  it('ignores the first-line indentation and maps a selection inside a line', () => {
    const value = box({
      lines: ['\u3000\u3000机器人从经验中', '学习。它随时间改进。'],
    })
    const text = value.lines.join('')
    const start = text.indexOf('经验中')
    const mapping = mapTranslatedSelection(value, start, start + '经验中'.length)
    expect(mapping).toBeDefined()
    expect(mapping?.quote).toContain('learns from experience')
  })

  it('falls back to proportional mapping when sentence counts differ', () => {
    const value = box({
      lines: ['阿尔法贝塔伽马德尔塔'],
      source: 'Alpha beta gamma delta',
    })
    const text = value.lines.join('')
    const start = text.indexOf('贝塔')
    const mapping = mapTranslatedSelection(value, start, start + '贝塔伽马'.length)
    expect(mapping).toBeDefined()
    expect(value.source).toContain(mapping?.quote ?? '')
  })

  it('rejects empty selections', () => {
    const value = box()
    expect(mapTranslatedSelection(value, 4, 4)).toBeUndefined()
    expect(mapTranslatedSelection(value, 0, 0)).toBeUndefined()
  })

  it('tints only the Chinese lines covered by a stored highlight', () => {
    const value = box()
    const covered = highlightedLineIndexes(value, [
      { id: 'hl-01', page: 1, quote: 'improves over time' },
    ])
    expect(covered.size).toBeGreaterThan(0)
    expect(covered.has(1)).toBe(true)
    expect(
      highlightedLineIndexes(value, [{ id: 'hl-02', page: 1, quote: 'not present in source' }])
        .size,
    ).toBe(0)
  })

  it('prefers the exact stored Chinese quote over a proportional guess', () => {
    const value = box()
    const ranges = highlightedRanges(value, [
      {
        id: 'hl-03',
        page: 1,
        quote: 'The robot learns from experience.',
        zhQuote: '随时间改进',
        zhBlockId: value.id,
      },
    ])
    const text = value.lines.join('')
    expect(ranges).toHaveLength(1)
    expect(text.slice(ranges[0]?.start, ranges[0]?.end)).toBe('随时间改进')
  })

  it('maps an English quote back to Chinese for bilingual sync', () => {
    const value = box()
    const mapped = mapSourceQuoteToChinese(value, 'It improves over time.')
    expect(mapped).toBeDefined()
    expect(mapped?.zhBlockId).toBe(value.id)
    expect(mapped?.zhQuote).toBe('它随时间改进。')
    expect(value.lines.join('')).toContain(mapped?.zhQuote ?? '')
  })

  it('maps a full multi-sentence English quote to the same-index Chinese sentences', () => {
    const value = box()
    const mapped = mapSourceQuoteToChinese(value, value.source)
    expect(mapped).toEqual({ zhQuote: '机器人从经验中学习。它随时间改进。', zhBlockId: value.id })
  })

  it('does not persist a ratio guess for a partial English phrase', () => {
    const value = box()
    expect(mapSourceQuoteToChinese(value, 'It improves over time')).toBeUndefined()
    expect(mapSourceQuoteToChinese(value, 'improves over time')).toBeUndefined()
    expect(mapSourceQuoteToChinese(value, 'The robot learns')).toBeUndefined()
  })

  it('does not persist a guess when Chinese and English sentence counts differ', () => {
    const value = box({
      lines: ['机器人从经验中学习它随时间改进'],
      source: 'The robot learns from experience. It improves over time.',
    })
    expect(mapSourceQuoteToChinese(value, 'It improves over time.')).toBeUndefined()
  })

  it('rejects empty or unrelated English quotes', () => {
    const value = box()
    expect(mapSourceQuoteToChinese(value, '')).toBeUndefined()
    expect(mapSourceQuoteToChinese(value, '   ')).toBeUndefined()
    expect(mapSourceQuoteToChinese(value, 'Not in this paragraph.')).toBeUndefined()
  })
})
