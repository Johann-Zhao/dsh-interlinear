import { describe, expect, it } from 'vitest'
import {
  MAX_OCCURRENCES_PER_PAGE,
  MAX_SEARCH_HITS,
  searchContext,
} from '../../src/host/vault/search'
import type { PaperContext } from '../../src/shared/vault'

const pageOf = (page: number, text: string) => ({ page, text })

const context: PaperContext = {
  id: 'x',
  title: 'Demo',
  authors: [],
  pageCount: 3,
  chars: 100,
  pages: [
    pageOf(1, 'Fault diagnosis with transfer learning. Fault diagnosis is important.'),
    pageOf(2, 'Nothing relevant here.'),
    pageOf(3, 'The FAULT diagnosis result improves.'),
  ],
  keywords: [],
  preparedAt: '2026-01-01T00:00:00.000Z',
  pdfMtimeMs: 1,
}

describe('searchContext', () => {
  it('finds pages and counts occurrences case-insensitively', () => {
    const hits = searchContext(context, 'fault diagnosis')
    expect(hits.map((hit) => hit.page)).toEqual([1, 3])
    expect(hits[0]?.count).toBe(2)
    expect(hits[1]?.count).toBe(1)
    expect(hits[0]?.snippet).toContain('Fault diagnosis')
    expect(hits[0]?.occurrences.map((item) => item.ordinal)).toEqual([0, 1])
    expect(hits[0]?.occurrences[1]?.snippet).toContain('Fault diagnosis is important')
  })

  it('caps occurrences per page', () => {
    const dense: PaperContext = {
      ...context,
      pages: [pageOf(1, 'x '.repeat(MAX_OCCURRENCES_PER_PAGE + 20))],
      pageCount: 1,
    }
    const [hit] = searchContext(dense, 'x')
    expect(hit?.occurrences).toHaveLength(MAX_OCCURRENCES_PER_PAGE)
    expect(hit?.count).toBe(MAX_OCCURRENCES_PER_PAGE)
  })

  it('returns no hits for empty or missing queries', () => {
    expect(searchContext(context, '   ')).toEqual([])
    expect(searchContext(context, 'nonexistent')).toEqual([])
  })

  it('caps the result count', () => {
    const many: PaperContext = {
      ...context,
      pages: Array.from({ length: MAX_SEARCH_HITS + 20 }, (_, index) => pageOf(index + 1, 'match')),
      pageCount: MAX_SEARCH_HITS + 20,
    }
    expect(searchContext(many, 'match')).toHaveLength(MAX_SEARCH_HITS)
  })

  it('snippets are whitespace-normalized', () => {
    const hit = searchContext(context, 'result')[0]
    expect(hit?.snippet).not.toMatch(/\n/)
  })
})
