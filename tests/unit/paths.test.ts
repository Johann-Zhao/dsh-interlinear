import { describe, expect, it } from 'vitest'
import { paperId, slugify, uniqueId } from '../../src/host/store/paths'
import type { PaperMeta } from '../../src/shared/library'

const meta: PaperMeta = {
  title: 'Rolling element bearing diagnostics — A tutorial',
  authors: ['Randall, S.', 'Antoni, J.'],
  venue: 'MSSP',
  year: 2011,
  doi: '10.1016/j.ymssp.2010.07.017',
  source: 'crossref',
}

describe('slugify', () => {
  it('strips diacritics and punctuation', () => {
    expect(slugify('Café — naïve: a test!')).toBe('cafe-naive-a-test')
  })

  it('limits length and trims trailing separators', () => {
    expect(slugify('x'.repeat(60)).length).toBe(40)
    expect(slugify('abc---')).toBe('abc')
  })
})

describe('paperId', () => {
  it('builds YYYY_firstAuthor_keywords', () => {
    const id = paperId(meta)
    expect(id.startsWith('2011-randall-')).toBe(true)
    expect(id).toMatch(/^[a-z0-9-]+$/)
  })

  it('handles missing year and authors', () => {
    const id = paperId({ title: 'Attention Is All You Need', authors: [], source: 'pdf' })
    expect(id.startsWith('nd-anon-')).toBe(true)
  })

  it('uses the last token of a Western name as the surname', () => {
    const id = paperId({
      title: 'How to Read a Paper',
      authors: ['S. Keshav'],
      year: 2007,
      source: 'pdf',
    })
    expect(id.startsWith('2007-keshav-')).toBe(true)
  })
})

describe('uniqueId', () => {
  it('appends a numeric suffix on collision', () => {
    const base = paperId(meta)
    expect(uniqueId(base, new Set())).toBe(base)
    expect(uniqueId(base, new Set([base]))).toBe(`${base}-2`)
    expect(uniqueId(base, new Set([base, `${base}-2`]))).toBe(`${base}-3`)
  })
})
