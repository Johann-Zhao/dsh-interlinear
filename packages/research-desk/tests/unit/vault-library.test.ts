import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { noteFilePath, pdfFilePath, vaultPaths } from '../../src/host/vault/config'
import { renderHighlights } from '../../src/host/vault/highlight'
import {
  buildCounts,
  collectLibraryItems,
  queryLibrary,
  sanitizeDisplayTitle,
} from '../../src/host/vault/library'
import { renderNote, updateNoteFile } from '../../src/host/vault/note'
import type { LibraryItem, ReadingStatus } from '../../src/shared/vault'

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

describe('sanitizeDisplayTitle', () => {
  it('strips Unicode private-use glyphs, including U+F020 around a CJK title', () => {
    expect(sanitizeDisplayTitle('\uF020虚实共生驱动的锻造压力机健康管理研究与应用\uF020')).toBe(
      '虚实共生驱动的锻造压力机健康管理研究与应用',
    )
    // Other BMP private-use code points and the supplementary private-use planes.
    expect(sanitizeDisplayTitle('A\uE123B\uF8FFC\u{F0001}D')).toBe('ABCD')
  })

  it('removes invisible format/control chars and collapses whitespace', () => {
    expect(
      sanitizeDisplayTitle('\uFEFF  Hello\u200B   world\u00AD \n\t from\u0007\u0000 PDF  '),
    ).toBe('Hello world from PDF')
    expect(sanitizeDisplayTitle('第一行\n第二行\t第三部分')).toBe('第一行 第二行 第三部分')
  })

  it('keeps legitimate punctuation, accents, math symbols and Chinese', () => {
    const title = '虚实共生：驱动的“锻造”压力机（研究）—A/B & C, 2024 [p.1] — α ≤ β'
    expect(sanitizeDisplayTitle(title)).toBe(title)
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
      // last_page: 2 on a legacy note stored as 待读 now derives 在读.
      status: '在读',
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

  it('derives 在读 from reading progress for legacy notes in rows, counts and filters', async () => {
    const cases: Array<{
      id: string
      stored: ReadingStatus
      lastPage?: number
      expected: ReadingStatus
    }> = [
      { id: 'legacy-progress', stored: '待读', lastPage: 3, expected: '在读' },
      { id: 'fresh', stored: '待读', expected: '待读' },
      { id: 'first-page', stored: '待读', lastPage: 1, expected: '待读' },
      { id: 'explicit-reading', stored: '在读', expected: '在读' },
      { id: 'finished', stored: '已读', lastPage: 9, expected: '已读' },
    ]
    for (const entry of cases) {
      const dir = path.join(vaultPaths(vault).papersDir, entry.id)
      await mkdir(dir, { recursive: true })
      const noteFile = noteFilePath(vault, entry.id)
      await writeFile(
        noteFile,
        renderNote({ id: entry.id, title: entry.id, authors: ['Ada'], tags: ['legacy'] }),
        'utf8',
      )
      updateNoteFile(noteFile, {
        frontmatter: {
          status: entry.stored,
          ...(entry.lastPage === undefined ? {} : { last_page: entry.lastPage }),
        },
      })
    }

    const items = collectLibraryItems(vault)
    expect(new Map(items.map((row) => [row.id, row.status]))).toEqual(
      new Map(cases.map((entry) => [entry.id, entry.expected])),
    )
    expect(items.find((row) => row.id === 'legacy-progress')).toMatchObject({
      status: '在读',
      lastPage: 3,
    })
    // Counts, collection filters and status sorting all consume the derived status.
    expect(buildCounts(items)).toEqual({
      all: 5,
      pending: 2,
      reading: 2,
      read: 1,
      withSummary: 0,
      withHighlights: 0,
    })
    expect(
      queryLibrary(items, { collection: 'pending' })
        .items.map((row) => row.id)
        .sort(),
    ).toEqual(['first-page', 'fresh'])
    expect(
      queryLibrary(items, { collection: 'reading' })
        .items.map((row) => row.id)
        .sort(),
    ).toEqual(['explicit-reading', 'legacy-progress'])
    expect(queryLibrary(items, { collection: 'read' }).items.map((row) => row.id)).toEqual([
      'finished',
    ])
    expect(
      queryLibrary(items, { sort: 'status', order: 'desc' }).items.map((row) => row.status),
    ).toEqual(['已读', '在读', '在读', '待读', '待读'])
  })

  it('sanitizes the display title (U+F020) without touching the note or paper id', async () => {
    const id = '2026-gap'
    const dir = path.join(vaultPaths(vault).papersDir, id)
    await mkdir(dir, { recursive: true })
    const rawTitle = '\uF020虚实共生驱动的锻造压力机健康管理研究与应用\uF020'
    const noteFile = noteFilePath(vault, id)
    await writeFile(
      noteFile,
      renderNote({ id, title: rawTitle, authors: ['张三'], year: 2026, tags: ['phm'] }),
      'utf8',
    )

    const items = collectLibraryItems(vault)
    expect(items).toHaveLength(1)
    expect(items[0]?.title).toBe('虚实共生驱动的锻造压力机健康管理研究与应用')
    expect(items[0]?.id).toBe(id)
    expect(items[0]?.file).toBe(noteFile)
    // The raw note (and therefore the Markdown heading) still keeps its original glyphs.
    expect(await readFile(noteFile, 'utf8')).toContain(`# ${rawTitle}`)
  })
})
