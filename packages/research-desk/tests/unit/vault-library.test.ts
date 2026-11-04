import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { noteFilePath, pdfFilePath, vaultPaths } from '../../src/host/vault/config'
import { renderHighlights } from '../../src/host/vault/highlight'
import { buildCounts, collectLibraryItems, queryLibrary } from '../../src/host/vault/library'
import { renderNote, updateNoteFile } from '../../src/host/vault/note'
import type { LibraryItem } from '../../src/shared/vault'

function item(overrides: Partial<LibraryItem> & Pick<LibraryItem, 'id' | 'title'>): LibraryItem {
  return {
    authors: [],
    tags: [],
    status: '待读',
    summary: 'none',
    file: `/notes/${overrides.id}.md`,
    highlightCount: 0,
    hasSummary: false,
    ...overrides,
  }
}

const sample: LibraryItem[] = [
  item({
    id: 'a',
    title: 'Bearing Fault Diagnosis',
    authors: ['Hu'],
    year: 2020,
    tags: ['fault-diagnosis', 'deep-learning'],
    status: '在读',
    added: '2026-10-20',
    highlightCount: 3,
    hasSummary: true,
    summary: 'ai',
  }),
  item({
    id: 'b',
    title: 'Digital Twin Review',
    authors: ['Zhu'],
    year: 2022,
    tags: ['digital-twin'],
    status: '待读',
    added: '2026-10-21',
  }),
  item({
    id: 'c',
    title: 'How to Read a Paper',
    authors: ['Keshav'],
    tags: ['review'],
    status: '已读',
    added: '2026-10-19',
    highlightCount: 1,
  }),
]

describe('queryLibrary', () => {
  it('filters by smart collection', () => {
    expect(queryLibrary(sample, { collection: 'reading' }).items.map((row) => row.id)).toEqual([
      'a',
    ])
    expect(queryLibrary(sample, { collection: 'pending' }).items.map((row) => row.id)).toEqual([
      'b',
    ])
    expect(queryLibrary(sample, { collection: 'read' }).items.map((row) => row.id)).toEqual(['c'])
    expect(queryLibrary(sample, { collection: 'with-summary' }).items.map((row) => row.id)).toEqual(
      ['a'],
    )
    expect(
      queryLibrary(sample, { collection: 'with-highlights' }).items.map((row) => row.id),
    ).toEqual(['a', 'c'])
  })

  it('searches title/author/tag/year and filters by tag', () => {
    expect(queryLibrary(sample, { q: 'bearing' }).items.map((row) => row.id)).toEqual(['a'])
    expect(queryLibrary(sample, { q: 'keshav' }).items.map((row) => row.id)).toEqual(['c'])
    expect(queryLibrary(sample, { q: 'digital-twin' }).items.map((row) => row.id)).toEqual(['b'])
    expect(queryLibrary(sample, { q: '2022' }).items.map((row) => row.id)).toEqual(['b'])
    expect(queryLibrary(sample, { tag: 'review' }).items.map((row) => row.id)).toEqual(['c'])
  })

  it('sorts by added/title/year/status/highlights and paginates', () => {
    expect(
      queryLibrary(sample, { sort: 'title', order: 'asc' }).items.map((row) => row.id),
    ).toEqual(['a', 'b', 'c'])
    expect(
      queryLibrary(sample, { sort: 'year', order: 'desc' }).items.map((row) => row.id),
    ).toEqual(['b', 'a', 'c'])
    expect(
      queryLibrary(sample, { sort: 'highlights', order: 'desc' }).items.map((row) => row.id),
    ).toEqual(['a', 'c', 'b'])
    const page = queryLibrary(sample, { sort: 'added', order: 'desc', offset: 1, limit: 1 })
    expect(page.total).toBe(3)
    expect(page.items).toHaveLength(1)
  })

  it('builds counts for the sidebar', () => {
    expect(buildCounts(sample)).toEqual({
      all: 3,
      pending: 1,
      reading: 1,
      read: 1,
      withSummary: 1,
      withHighlights: 2,
    })
  })
})

describe('collectLibraryItems', () => {
  let root: string
  let vault: string

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'rd-lib-'))
    vault = path.join(root, 'vault')
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('derives rows from notes: highlights, summary state, added, last page, size', async () => {
    const id = '2024-demo'
    const dir = path.join(vaultPaths(vault).papersDir, id)
    await mkdir(dir, { recursive: true })
    await writeFile(
      noteFilePath(vault, id),
      renderNote({ id, title: 'Demo Paper', authors: ['Ada'], year: 2024, tags: ['phm'] }),
      'utf8',
    )
    await writeFile(pdfFilePath(vault, id), '%PDF-1.4 demo', 'utf8')
    updateNoteFile(noteFilePath(vault, id), {
      highlights: renderHighlights([
        { id: 'hl-01', quote: 'a', page: 1 },
        { id: 'hl-02', quote: 'b', page: 2 },
      ]),
      summary: '**一句话**：x [p.1]',
      frontmatter: { summary: 'ai', last_page: 2, added: '2026-10-20' },
    })

    const items = collectLibraryItems(vault)
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      id,
      title: 'Demo Paper',
      authors: ['Ada'],
      year: 2024,
      tags: ['phm'],
      status: '待读',
      summary: 'ai',
      hasSummary: true,
      highlightCount: 2,
      lastPage: 2,
      added: '2026-10-20',
    })
    expect(items[0]?.fileSize).toBeGreaterThan(0)
  })

  it('returns an empty list for a fresh vault', async () => {
    await mkdir(vault, { recursive: true })
    expect(collectLibraryItems(vault)).toEqual([])
  })
})
