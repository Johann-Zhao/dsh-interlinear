import { describe, expect, it } from 'vitest'
import {
  beginCitation,
  beginCitationReturn,
  beginUserSearch,
  citationGenerationCurrent,
  createSearchNavigationState,
  highlightForPage,
  resetSearchNavigation,
  searchGenerationCurrent,
} from '../../src/client/search-navigation'

describe('A03 search and citation generations', () => {
  it('a newer user search invalidates older search jumps and pending citations', () => {
    const state = createSearchNavigationState()
    const firstSearch = beginUserSearch(state)
    const pendingCitation = beginCitation(state)
    expect(searchGenerationCurrent(state, firstSearch)).toBe(false)
    expect(citationGenerationCurrent(state, pendingCitation)).toBe(true)
    const secondSearch = beginUserSearch(state)
    expect(searchGenerationCurrent(state, secondSearch)).toBe(true)
    expect(searchGenerationCurrent(state, firstSearch)).toBe(false)
    expect(citationGenerationCurrent(state, pendingCitation)).toBe(false)
  })

  it('a citation jump cancels pending user searches and earlier citation jumps', () => {
    const state = createSearchNavigationState()
    const pendingSearch = beginUserSearch(state)
    const earlierCitation = beginCitation(state)
    expect(searchGenerationCurrent(state, pendingSearch)).toBe(false)
    expect(citationGenerationCurrent(state, earlierCitation)).toBe(true)
    const newestCitation = beginCitation(state)
    expect(citationGenerationCurrent(state, newestCitation)).toBe(true)
    expect(citationGenerationCurrent(state, earlierCitation)).toBe(false)
    // An older search navigation cannot become current again.
    expect(searchGenerationCurrent(state, pendingSearch)).toBe(false)
  })

  it('leaving citation mode cancels pending citation work without invalidating search', () => {
    const state = createSearchNavigationState()
    const search = beginUserSearch(state)
    const pendingCitation = beginCitation(state)
    const newerSearch = beginUserSearch(state)
    expect(searchGenerationCurrent(state, search)).toBe(false)
    expect(searchGenerationCurrent(state, newerSearch)).toBe(true)
    const citationAfterReturn = beginCitationReturn(state)
    expect(citationGenerationCurrent(state, pendingCitation)).toBe(false)
    expect(citationGenerationCurrent(state, citationAfterReturn)).toBe(true)
    expect(searchGenerationCurrent(state, newerSearch)).toBe(true)
  })

  it('paper reset invalidates every in-flight jump in both modes', () => {
    const state = createSearchNavigationState()
    const search = beginUserSearch(state)
    const citation = beginCitation(state)
    resetSearchNavigation(state)
    expect(searchGenerationCurrent(state, search)).toBe(false)
    expect(citationGenerationCurrent(state, citation)).toBe(false)
    const next = beginUserSearch(state)
    expect(searchGenerationCurrent(state, next)).toBe(true)
    expect(searchGenerationCurrent(state, search)).toBe(false)
  })
})

describe('A03 highlight selection', () => {
  const searchMatches = [
    { page: 1, ordinal: 0, snippet: 'page' },
    { page: 1, ordinal: 1, snippet: 'page' },
    { page: 2, ordinal: 0, snippet: 'page' },
  ]

  it('temporary citation wins only on its page; search wins elsewhere', () => {
    const paint = {
      citationMark: { page: 1, ordinal: 0, query: 'citation quote', snippet: 'citation quote' },
      searchQuery: ' page ',
      searchMatches,
      searchIndex: 2,
    }
    expect(highlightForPage(paint, 1)).toEqual({
      kind: 'citation',
      query: 'citation quote',
      ordinal: 0,
    })
    expect(highlightForPage(paint, 2)).toEqual({ kind: 'search', query: 'page', ordinal: 0 })
    expect(highlightForPage(paint, 3)).toEqual({ kind: 'none' })
  })

  it('clearing the citation restores the selected search match on its page', () => {
    const paint = {
      citationMark: undefined,
      searchQuery: 'page',
      searchMatches,
      searchIndex: 1,
    }
    expect(highlightForPage(paint, 1)).toEqual({ kind: 'search', query: 'page', ordinal: 1 })
    expect(highlightForPage(paint, 2)).toEqual({ kind: 'none' })
  })

  it('no query or no selected match paints nothing even with stale hits', () => {
    expect(
      highlightForPage(
        { citationMark: undefined, searchQuery: '   ', searchMatches, searchIndex: 0 },
        1,
      ),
    ).toEqual({ kind: 'none' })
    expect(
      highlightForPage(
        { citationMark: undefined, searchQuery: 'page', searchMatches: [], searchIndex: 0 },
        1,
      ),
    ).toEqual({ kind: 'none' })
  })
})
