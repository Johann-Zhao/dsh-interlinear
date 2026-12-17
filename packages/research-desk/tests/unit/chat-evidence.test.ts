import { describe, expect, it } from 'vitest'
import {
  buildCitationView,
  CITATION_PREVIEW_CHARS,
  CITATION_QUERY_MAX_CHARS,
  citationSearchQueries,
  citationSearchQuery,
  collapseWhitespace,
  countCitations,
  coverageStats,
  flattenSearchHits,
  formatAnswerStatus,
  formatCitationCounts,
  formatContextSummaryStatus,
  formatContextUsage,
  formatGeneratedSummaryStatus,
  formatPageSelection,
  pickCitationMatch,
  truncatePreview,
} from '../../src/client/chat-evidence.js'
import type {
  ContextCoverage,
  ContextSummary,
  EvidenceCitation,
  SearchHit,
  StoredSummary,
} from '../../src/shared/vault.js'

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, index) => from + index)
}

function coverage(patch: Partial<ContextCoverage> = {}): ContextCoverage {
  return {
    totalPages: 10,
    includedPages: range(1, 10),
    omittedPages: [],
    sentChars: 20_000,
    totalChars: 20_000,
    estimatedTokens: 5_000,
    truncated: false,
    ...patch,
  }
}

function contextSummary(patch: Partial<ContextSummary> = {}): ContextSummary {
  return {
    id: 'paper-1',
    title: 'Paper',
    pageCount: 12,
    chars: 36_400,
    keywords: ['academic'],
    cached: true,
    ...patch,
  }
}

function hit(page: number, ordinals: number[]): SearchHit {
  return {
    page,
    count: ordinals.length,
    snippet: `snippet p${page}`,
    occurrences: ordinals.map((ordinal) => ({
      ordinal,
      snippet: `snippet p${page} #${ordinal}`,
    })),
  }
}

describe('truncatePreview / collapseWhitespace', () => {
  it('collapses whitespace runs into single spaces', () => {
    expect(collapseWhitespace('  a\n\n b\t c  ')).toBe('a b c')
  })

  it('keeps short text unchanged and truncates long text within the limit', () => {
    expect(truncatePreview('short text', 20)).toBe('short text')
    const long = 'word '.repeat(80)
    const preview = truncatePreview(long, CITATION_PREVIEW_CHARS)
    expect(Array.from(preview).length).toBeLessThanOrEqual(CITATION_PREVIEW_CHARS)
    expect(preview.endsWith('…')).toBe(true)
  })

  it('does not split surrogate pairs', () => {
    const text = '😀'.repeat(120)
    const preview = truncatePreview(text, 10)
    expect(Array.from(preview).length).toBeLessThanOrEqual(10)
    expect(preview).not.toContain('\uFFFD')
  })
})

describe('buildCitationView – verified', () => {
  it('builds a verified chip from matchedText with the verified page', () => {
    const citation: EvidenceCitation = {
      id: 'c-1',
      page: 4,
      label: '第 7 页',
      claimedPage: 7,
      verified: true,
      quote: 'model paraphrase',
      matchedText: 'the actual sentence from page four',
      claim: 'claim',
      tier: 'exact',
    }
    const view = buildCitationView(citation)
    expect(view.kind).toBe('verified')
    if (view.kind !== 'verified') return
    expect(view.page).toBe(4)
    expect(view.badgeText).toBe('✓ 原文已定位 · 第 4 页')
    expect(view.evidenceText).toBe('the actual sentence from page four')
    expect(view.relocatedNote).toBe('原文实际在第 4 页')
    expect(view.highlightable).toBe(true)
  })

  it('prefers matchedText over quote and falls back to quote when matchedText is absent', () => {
    const withMatch = buildCitationView({
      page: 2,
      label: '第 2 页',
      verified: true,
      quote: 'claimed wording',
      matchedText: 'real wording',
    })
    expect(withMatch.kind === 'verified' && withMatch.evidenceText).toBe('real wording')
    const withoutMatch = buildCitationView({
      page: 2,
      label: '第 2 页',
      verified: true,
      quote: 'claimed wording',
    })
    expect(withoutMatch.kind === 'verified' && withoutMatch.evidenceText).toBe('claimed wording')
  })

  it('does not add a relocation note when claimedPage equals the verified page', () => {
    const same = buildCitationView({
      page: 3,
      label: '第 3 页',
      claimedPage: 3,
      verified: true,
      matchedText: 'quote',
    })
    expect(same.kind === 'verified' && same.relocatedNote).toBeUndefined()
    const none = buildCitationView({
      page: 3,
      label: '第 3 页',
      verified: true,
      matchedText: 'quote',
    })
    expect(none.kind === 'verified' && none.relocatedNote).toBeUndefined()
  })

  it('truncates long evidence previews to about 100 characters and collapses newlines', () => {
    const raw = `${'Evidence sentence. '.repeat(10)}\n\nsecond   paragraph`
    const view = buildCitationView({
      page: 1,
      label: '第 1 页',
      verified: true,
      matchedText: raw,
    })
    expect(view.kind).toBe('verified')
    if (view.kind !== 'verified') return
    expect(view.evidenceText).not.toContain('\n')
    expect(Array.from(view.evidenceText).length).toBeLessThanOrEqual(CITATION_PREVIEW_CHARS)
    expect(view.evidenceText.endsWith('…')).toBe(true)
  })

  it('is not highlightable when the verified citation has no text to search for', () => {
    const view = buildCitationView({ page: 1, label: '第 1 页', verified: true })
    expect(view.kind === 'verified' && view.highlightable).toBe(false)
  })
})

describe('buildCitationView – unverified', () => {
  it('renders explicit verified=false as a warning, never as a normal citation', () => {
    const view = buildCitationView({
      page: 9,
      label: '第 9 页',
      verified: false,
      reason: 'quote not found on candidate pages',
      quote: 'The model\n claimed   this sentence',
    })
    expect(view.kind).toBe('unverified')
    if (view.kind !== 'unverified') return
    expect(view.badgeText).toBe('⚠ 未在原文定位')
    expect(view.reasonText).toBe('quote not found on candidate pages')
    expect(view.quoteText).toBe('The model claimed this sentence')
    expect(view.page).toBe(9)
    expect(view.pageLabel).toBe('查看所标第 9 页')
  })

  it('treats legacy citations without verified as unverified with the fallback reason', () => {
    const view = buildCitationView({ page: 3, label: '第 3 页' })
    expect(view.kind).toBe('unverified')
    if (view.kind !== 'unverified') return
    expect(view.badgeText).toBe('⚠ 未在原文定位')
    expect(view.reasonText).toBe('未提供原文引文')
    expect(view.quoteText).toBeUndefined()
    expect(view.page).toBe(3)
    expect(view.pageLabel).toBe('查看所标第 3 页')
  })

  it('uses the fallback reason when reason is empty or whitespace', () => {
    const view = buildCitationView({ page: 2, label: '第 2 页', verified: false, reason: '   ' })
    expect(view.kind === 'unverified' && view.reasonText).toBe('未提供原文引文')
  })

  it('truncates long claimed quotes and reasons', () => {
    const view = buildCitationView({
      page: 2,
      label: '第 2 页',
      verified: false,
      reason: 'r'.repeat(200),
      quote: 'q'.repeat(300),
    })
    expect(view.kind).toBe('unverified')
    if (view.kind !== 'unverified') return
    expect(Array.from(view.quoteText ?? '').length).toBeLessThanOrEqual(CITATION_PREVIEW_CHARS)
    expect(Array.from(view.reasonText).length).toBeLessThanOrEqual(80)
    expect(view.reasonText.endsWith('…')).toBe(true)
  })

  it('only offers the claimed-page locator for a valid positive integer page', () => {
    for (const page of [0, -3, 1.5, Number.NaN]) {
      const view = buildCitationView({ page, label: '第 ? 页', verified: false })
      expect(view.kind).toBe('unverified')
      if (view.kind !== 'unverified') continue
      expect(view.page).toBeUndefined()
      expect(view.pageLabel).toBeUndefined()
    }
  })

  it('does not treat verified=true with an invalid page as a verified chip', () => {
    const view = buildCitationView({
      page: 0,
      label: '第 0 页',
      verified: true,
      matchedText: 'quote',
    })
    expect(view.kind).toBe('unverified')
    if (view.kind !== 'unverified') return
    expect(view.page).toBeUndefined()
    expect(view.reasonText).toBe('页码无效，无法定位原文')
  })
})

describe('countCitations / formatCitationCounts', () => {
  it('separates verified, explicitly unverified and legacy citations', () => {
    const citations: EvidenceCitation[] = [
      { page: 1, label: '第 1 页', verified: true, matchedText: 'a' },
      { page: 2, label: '第 2 页', verified: true, matchedText: 'b' },
      { page: 3, label: '第 3 页', verified: false, reason: 'not found' },
      { page: 4, label: '第 4 页' },
    ]
    expect(countCitations(citations)).toEqual({ total: 4, verified: 2, unverified: 2 })
    expect(formatCitationCounts(citations)).toBe('已定位引文 2 条 · 未定位 2 条')
    expect(formatCitationCounts([])).toBe('已定位引文 0 条 · 未定位 0 条')
  })
})

describe('pickCitationMatch / flattenSearchHits', () => {
  it('picks the first hit on the requested page and keeps the flattened index', () => {
    const hits = [hit(2, [0, 1]), hit(5, [0, 1, 2]), hit(7, [0])]
    expect(pickCitationMatch(hits, 5)).toEqual({
      page: 5,
      ordinal: 0,
      snippet: 'snippet p5 #0',
      index: 2,
    })
    expect(pickCitationMatch(hits, 2)?.index).toBe(0)
    expect(pickCitationMatch(hits, 7)).toEqual({
      page: 7,
      ordinal: 0,
      snippet: 'snippet p7 #0',
      index: 5,
    })
  })

  it('returns undefined when the requested page has no hit or input is invalid', () => {
    const hits = [hit(2, [0]), hit(7, [0])]
    expect(pickCitationMatch(hits, 3)).toBeUndefined()
    expect(pickCitationMatch(hits, 0)).toBeUndefined()
    expect(pickCitationMatch(hits, 1.5)).toBeUndefined()
    expect(pickCitationMatch(undefined, 2)).toBeUndefined()
    expect(pickCitationMatch([], 2)).toBeUndefined()
  })

  it('skips a same-page hit with no occurrences', () => {
    const hits: SearchHit[] = [{ page: 4, count: 0, snippet: '', occurrences: [] }, hit(4, [0])]
    expect(pickCitationMatch(hits, 4)).toMatchObject({ page: 4, ordinal: 0, index: 0 })
  })

  it('flattens hits in the same order runSearch uses', () => {
    const hits = [hit(2, [0, 1]), hit(5, [0, 1, 2])]
    expect(flattenSearchHits(hits)).toEqual([
      { page: 2, ordinal: 0, snippet: 'snippet p2 #0' },
      { page: 2, ordinal: 1, snippet: 'snippet p2 #1' },
      { page: 5, ordinal: 0, snippet: 'snippet p5 #0' },
      { page: 5, ordinal: 1, snippet: 'snippet p5 #1' },
      { page: 5, ordinal: 2, snippet: 'snippet p5 #2' },
    ])
    const match = pickCitationMatch(hits, 5)
    expect(flattenSearchHits(hits)[match?.index ?? -1]).toEqual({
      page: 5,
      ordinal: 0,
      snippet: 'snippet p5 #0',
    })
  })
})

describe('citationSearchQueries', () => {
  it('prefers matchedText, then falls back to quote', () => {
    expect(citationSearchQuery({ matchedText: 'real slice', quote: 'model quote' })).toBe(
      'real slice',
    )
    expect(citationSearchQuery({ quote: 'model quote' })).toBe('model quote')
    expect(citationSearchQuery({ matchedText: '   ', quote: 'model quote' })).toBe('model quote')
    expect(citationSearchQuery({})).toBeUndefined()
  })

  it('keeps verbatim matchedText and also offers a whitespace-collapsed fallback', () => {
    expect(
      citationSearchQueries({
        matchedText: 'first line\nsecond   line',
        quote: 'first line second line',
      }),
    ).toEqual(['first line\nsecond   line', 'first line second line'])
  })

  it('clips every candidate to the host query limit of 120 characters', () => {
    const queries = citationSearchQueries({ matchedText: `${'a'.repeat(200)}\n${'b'.repeat(50)}` })
    expect(queries.length).toBeGreaterThan(0)
    for (const query of queries) {
      expect(query.length).toBeLessThanOrEqual(CITATION_QUERY_MAX_CHARS)
      expect(query).toBe(query.trim())
    }
    expect(CITATION_QUERY_MAX_CHARS).toBe(120)
    expect(queries[0]).toBe('a'.repeat(120))
  })

  it('drops empty candidates and de-duplicates identical ones', () => {
    expect(citationSearchQueries({ matchedText: ' same text ', quote: 'same text' })).toEqual([
      'same text',
    ])
    expect(citationSearchQueries({ matchedText: '\n\t', quote: '  ' })).toEqual([])
  })
})

describe('coverage helpers', () => {
  it('detects full coverage only when not truncated and every page is present', () => {
    expect(coverageStats(coverage({ totalPages: 4, includedPages: [1, 2, 3, 4] })).full).toBe(true)
    expect(
      coverageStats(coverage({ totalPages: 4, includedPages: [1, 2, 3, 4], truncated: true })).full,
    ).toBe(false)
    expect(coverageStats(coverage({ totalPages: 4, includedPages: [1, 2, 3] })).full).toBe(false)
  })

  it('de-duplicates and sorts included pages and computes omitted pages', () => {
    const stats = coverageStats(
      coverage({ totalPages: 6, includedPages: [3, 1, 2, 2, 3], estimatedTokens: 1234.6 }),
    )
    expect(stats.includedPages).toEqual([1, 2, 3])
    expect(stats.includedCount).toBe(3)
    expect(stats.omittedCount).toBe(3)
    expect(stats.estimatedTokens).toBe(1235)
  })

  it('formats contiguous and non-contiguous page selections', () => {
    expect(formatPageSelection(range(1, 60))).toBe('第 1–60 页')
    expect(formatPageSelection([1, 2, 3, 5, 6, 8])).toBe('第 1–3、5–6、8 页')
    expect(formatPageSelection([4])).toBe('第 4 页')
    expect(formatPageSelection([])).toBe('0 页')
    expect(formatPageSelection([5, 5, 3, 4])).toBe('第 3–5 页')
  })
})

describe('formatContextSummaryStatus', () => {
  it('keeps the original fallback wording when coverage is absent', () => {
    expect(formatContextSummaryStatus(contextSummary())).toBe(
      '已读入全文 12 页 · 36k 字符 · 缓存命中',
    )
    expect(formatContextSummaryStatus(contextSummary({ cached: false, chars: 9_600 }))).toBe(
      '已读入全文 12 页 · 10k 字符 · 缓存新建',
    )
  })

  it('claims full text when coverage is complete and not truncated', () => {
    const status = formatContextSummaryStatus(
      contextSummary({
        coverage: coverage({
          totalPages: 12,
          includedPages: range(1, 12),
          sentChars: 36_400,
          totalChars: 36_400,
          estimatedTokens: 9_100,
          truncated: false,
        }),
      }),
    )
    expect(status).toBe('已读入全文 12 页 · 36k 字符 · 缓存命中')
    expect(status).not.toContain('受限')
  })

  it('reports a contiguous truncated prefix without saying 全文', () => {
    const status = formatContextSummaryStatus(
      contextSummary({
        coverage: coverage({
          totalPages: 79,
          includedPages: range(1, 60),
          omittedPages: range(61, 79),
          estimatedTokens: 48_000,
          truncated: true,
        }),
      }),
    )
    expect(status).toBe(
      '可随问题附上第 1–60 页 / 共 79 页（省略 19 页）· 约 48000 tokens · 超出单次上下文预算；长论文的定位可能不完整',
    )
    expect(status).not.toContain('全文')
    expect(status).not.toContain('已读入全文')
  })

  it('uses the actual page list/ranges when included pages are not a contiguous prefix', () => {
    const status = formatContextSummaryStatus(
      contextSummary({
        coverage: coverage({
          totalPages: 10,
          includedPages: [1, 2, 3, 5, 6, 8],
          omittedPages: [4, 7, 9, 10],
          estimatedTokens: 3_000,
          truncated: true,
        }),
      }),
    )
    expect(status).toContain('可随问题附上第 1–3、5–6、8 页 / 共 10 页（省略 4 页）')
  })

  it('handles zero included pages without claiming anything was attached', () => {
    const status = formatContextSummaryStatus(
      contextSummary({
        coverage: coverage({
          totalPages: 79,
          includedPages: [],
          omittedPages: range(1, 79),
          estimatedTokens: 0,
          truncated: true,
        }),
      }),
    )
    expect(status).toContain('可随问题附上 0 页 / 共 79 页（省略 79 页）')
    expect(status).not.toContain('全文')
  })

  it('never says 全文 when truncated=false but pages are actually missing', () => {
    const status = formatContextSummaryStatus(
      contextSummary({
        coverage: coverage({ totalPages: 10, includedPages: [1, 2, 3, 4, 5, 6, 7] }),
      }),
    )
    expect(status).not.toContain('全文')
    expect(status).toContain('可随问题附上第 1–7 页 / 共 10 页（省略 3 页）')
    expect(status).toContain('上下文覆盖不完整')
  })
})

describe('formatContextUsage / formatAnswerStatus', () => {
  const citations: EvidenceCitation[] = [
    { page: 1, label: '第 1 页', verified: true, matchedText: 'a' },
    { page: 2, label: '第 2 页', verified: false, reason: 'not found' },
  ]

  it('formats the actual attached pages and the restricted marker', () => {
    expect(formatContextUsage(coverage({ totalPages: 79, includedPages: range(1, 79) }))).toBe(
      '附上 79/79 页',
    )
    expect(
      formatContextUsage(
        coverage({
          totalPages: 79,
          includedPages: range(1, 60),
          omittedPages: range(61, 79),
          truncated: true,
        }),
      ),
    ).toBe('附上 60/79 页（受限）')
    expect(
      formatContextUsage(
        coverage({ totalPages: 10, includedPages: range(1, 8), truncated: false }),
      ),
    ).toBe('附上 8/10 页（受限）')
  })

  it('shows attached pages plus citation location counts when context coverage exists', () => {
    const status = formatAnswerStatus({
      citations,
      contextChars: 12_345,
      context: coverage({
        totalPages: 79,
        includedPages: range(1, 60),
        omittedPages: range(61, 79),
        truncated: true,
      }),
    })
    expect(status).toBe('回答完成 · 附上 60/79 页（受限） · 已定位引文 1 条 · 未定位 1 条')
    expect(status).not.toContain('引用 2 处')
  })

  it('keeps the legacy context-chars wording but still reports citation location counts', () => {
    const status = formatAnswerStatus({ citations, contextChars: 12_345 })
    expect(status).toBe('回答完成 · 上下文 12345 字符 · 已定位引文 1 条 · 未定位 1 条')
  })
})

describe('formatGeneratedSummaryStatus', () => {
  const stored: StoredSummary = { markdown: '## 要点\n- one', state: 'ai' }

  it('appends the host notice when present', () => {
    expect(
      formatGeneratedSummaryStatus({
        ...stored,
        notice: '覆盖全文 12 页 / 分 3 段 · 3 条引文已定位',
      }),
    ).toBe('摘要已生成并写入笔记（11 字符） · 覆盖全文 12 页 / 分 3 段 · 3 条引文已定位')
  })

  it('keeps the original message when notice is missing or blank', () => {
    expect(formatGeneratedSummaryStatus(stored)).toBe('摘要已生成并写入笔记（11 字符）')
    expect(formatGeneratedSummaryStatus({ ...stored, notice: '   ' })).toBe(
      '摘要已生成并写入笔记（11 字符）',
    )
  })

  it('normalises whitespace/newlines in the notice so the status stays readable', () => {
    expect(
      formatGeneratedSummaryStatus({ ...stored, notice: '  覆盖全文 12 页\n / 分 3 段  ' }),
    ).toBe('摘要已生成并写入笔记（11 字符） · 覆盖全文 12 页 / 分 3 段')
  })
})
