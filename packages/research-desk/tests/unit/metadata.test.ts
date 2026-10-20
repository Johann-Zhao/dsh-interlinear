import { describe, expect, it } from 'vitest'
import {
  extractDoi,
  fetchCrossrefByDoi,
  type HttpClient,
  normalizeDoi,
  parseCrossrefSearch,
  parseCrossrefWork,
  resolveMetadata,
} from '../../src/host/ingest/metadata'

const crossrefPayload = {
  message: {
    title: ['Rolling element bearing diagnostics — A tutorial'],
    author: [
      { family: 'Randall', given: 'Robert B.' },
      { family: 'Antoni', given: 'Jérôme' },
    ],
    'container-title': ['Mechanical Systems and Signal Processing'],
    issued: { 'date-parts': [[2011, 2]] },
    DOI: '10.1016/J.YMSSP.2010.07.017',
    abstract: '<jats:p>Envelope analysis is <jats:bold>widely</jats:bold> used.</jats:p>',
  },
}

const failingHttp: HttpClient = {
  fetchJson: async () => {
    throw new Error('offline')
  },
}

describe('DOI normalization', () => {
  it('extracts a DOI from prose', () => {
    expect(extractDoi('see https://doi.org/10.1016/j.ymssp.2010.07.017 for details')).toBe(
      '10.1016/j.ymssp.2010.07.017',
    )
  })

  it('normalizes prefixes, case and trailing punctuation', () => {
    expect(normalizeDoi('doi:10.1016/J.YMSSP.2010.07.017.')).toBe('10.1016/j.ymssp.2010.07.017')
    expect(normalizeDoi('not-a-doi')).toBeUndefined()
  })

  it('returns undefined when no DOI exists', () => {
    expect(extractDoi('a paper without any identifier')).toBeUndefined()
  })
})

describe('parseCrossrefWork', () => {
  it('maps title, authors, venue, year, DOI and strips JATS tags', () => {
    const meta = parseCrossrefWork(crossrefPayload)
    expect(meta?.title).toBe('Rolling element bearing diagnostics — A tutorial')
    expect(meta?.authors).toEqual(['Randall, Robert B.', 'Antoni, Jérôme'])
    expect(meta?.venue).toBe('Mechanical Systems and Signal Processing')
    expect(meta?.year).toBe(2011)
    expect(meta?.doi).toBe('10.1016/j.ymssp.2010.07.017')
    expect(meta?.abstract).toBe('Envelope analysis is widely used.')
    expect(meta?.source).toBe('crossref')
  })

  it('tolerates malformed payloads', () => {
    expect(parseCrossrefWork({})).toBeUndefined()
    expect(parseCrossrefWork(null)).toBeUndefined()
    expect(parseCrossrefWork({ message: { title: ['No authors'] } })?.authors).toEqual([])
  })

  it('parses a search response', () => {
    const results = parseCrossrefSearch({ message: { items: [crossrefPayload.message, {}] } })
    expect(results).toHaveLength(1)
    expect(results[0]?.year).toBe(2011)
  })
})

describe('network helpers', () => {
  it('returns undefined instead of throwing when Crossref is unreachable', async () => {
    expect(await fetchCrossrefByDoi('10.1016/j.ymssp.2010.07.017', failingHttp)).toBeUndefined()
  })

  it('rejects malformed DOI input', async () => {
    await expect(fetchCrossrefByDoi('not-a-doi', failingHttp)).rejects.toMatchObject({
      code: 'ERR_VALIDATION',
    })
  })
})

describe('resolveMetadata', () => {
  it('uses Crossref for a known DOI', async () => {
    const http: HttpClient = { fetchJson: async () => crossrefPayload }
    const meta = await resolveMetadata(
      { doi: '10.1016/j.ymssp.2010.07.017', title: 'irrelevant' },
      http,
    )
    expect(meta?.source).toBe('crossref')
    expect(meta?.authors).toHaveLength(2)
  })

  it('falls back to PDF-declared fields when offline', async () => {
    const meta = await resolveMetadata(
      { title: 'How to Read a Paper', authors: ['Keshav, S.'], year: 2007 },
      failingHttp,
    )
    expect(meta).toEqual({
      title: 'How to Read a Paper',
      authors: ['Keshav, S.'],
      year: 2007,
      source: 'pdf',
    })
  })

  it('returns undefined without any usable title', async () => {
    expect(await resolveMetadata({}, failingHttp)).toBeUndefined()
  })
})
