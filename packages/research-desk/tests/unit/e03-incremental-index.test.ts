import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as noteModule from '../../src/host/vault/note.js'
import {
  createWorkspace,
  invalidateWorkspaceSnapshot,
  scanWorkspace,
} from '../../src/host/vault/workspace'

const roots: string[] = []

function note(id: string): string {
  return [
    '---',
    `id: ${id}`,
    `title: "Paper ${id}"`,
    'authors:',
    '  - Alice',
    'year: 2025',
    'tags:',
    '  - deep-learning',
    '  - review',
    'status: 待读',
    'added: 2026-01-01',
    'summary: none',
    '---',
    '',
    `# Paper ${id}`,
    '',
    '## 摘要',
    '',
    '## 高亮',
    '',
    '## 延伸思考',
    '',
  ].join('\n')
}

function retitledNote(id: string, title: string): string {
  return note(id).split(`Paper ${id}`).join(title)
}

function newVault(count: number): {
  root: string
  vault: string
  service: ReturnType<typeof createWorkspace>
} {
  const root = mkdtempSync(path.join(os.tmpdir(), 'rd-e03-'))
  roots.push(root)
  const vault = path.join(root, 'vault')
  for (let index = 0; index < count; index += 1) {
    const id = `p${String(index).padStart(3, '0')}`
    const dir = path.join(vault, 'Research', 'Papers', id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, `${id}.md`), note(id), 'utf8')
  }
  const service = createWorkspace({ vaultRoot: () => vault, source: () => 'setting' })
  return { root, vault, service }
}

type ProgressStatus = '待读' | '在读' | '已读'

function baseline(
  status: ProgressStatus,
  lastPage: number | null,
): {
  expectedStatus: ProgressStatus
  expectedLastPage: number | null
  hasExpectedLastPage: true
} {
  return { expectedStatus: status, expectedLastPage: lastPage, hasExpectedLastPage: true }
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('E03 incremental snapshot after note-only saves', () => {
  it('updates a saved reading position in the warm snapshot and persisted index without rescanning 500 notes', () => {
    const { vault, service } = newVault(500)
    const initial = service.query({ limit: 50 })
    expect(initial.totalAll).toBe(500)
    expect(initial.items).toHaveLength(50)

    const parseSpy = vi.spyOn(noteModule, 'parseNote')
    parseSpy.mockClear()
    expect(service.recordReadingPosition('p250', 7, baseline('待读', null))).toBe(7)
    const after = service.query({ limit: 50, fresh: true })
    expect(after.totalAll).toBe(500)
    const paper = service.detail('p250')
    expect(paper).toMatchObject({ id: 'p250', lastPage: 7, status: '在读' })
    // One parse for the pre-write status check, one for the patched note.
    // A full rebuild would parse hundreds of unrelated notes.
    expect(parseSpy.mock.calls.length).toBeLessThan(30)

    // The persisted workspace index carries the new fingerprint, last_page and
    // status, so dropping the warm snapshot restores them without a scan.
    invalidateWorkspaceSnapshot(vault)
    parseSpy.mockClear()
    const cold = service.query({ limit: 50 })
    expect(parseSpy.mock.calls.length).toBe(0)
    expect(cold.totalAll).toBe(500)
    expect(service.detail('p250')).toMatchObject({
      lastPage: 7,
      status: '在读',
    })
    // detail() reads the summary sections of this one paper; it must not scan
    // the other 499 notes.
    expect(parseSpy.mock.calls.length).toBeLessThan(5)
  }, 30_000)

  it('keeps title, tags, highlights and last page in sync across consecutive saves', () => {
    const { vault, service } = newVault(60)
    expect(service.query({}).totalAll).toBe(60)
    const parseSpy = vi.spyOn(noteModule, 'parseNote')
    parseSpy.mockClear()

    expect(
      service.updateProperties({
        id: 'p010',
        patch: { title: 'Renamed Alpha', tags: ['agents', 'very-long-tag-name'] },
        base: { title: 'Paper p010', tags: ['deep-learning', 'review'] },
      }).status,
    ).toBe('saved')
    service.addHighlight('p010', { quote: '跨页结论还要回看', page: 2 })
    expect(service.recordReadingPosition('p010', 3, baseline('待读', null))).toBe(3)
    for (let page = 4; page <= 6; page += 1) {
      expect(service.recordReadingPosition('p010', page, baseline('在读', page - 1))).toBe(page)
    }

    const saved = service.query({ fresh: true })
    expect(saved.totalAll).toBe(60)
    const item = saved.items.find((paper) => paper.id === 'p010')
    expect(item).toMatchObject({
      title: 'Renamed Alpha',
      status: '在读',
      lastPage: 6,
      highlightCount: 1,
      tags: ['agents', 'very-long-tag-name'],
    })
    expect(saved.facets.status['在读']).toBe(1)
    expect(saved.facets.tags).toEqual(
      expect.arrayContaining([
        { tag: 'agents', count: 1 },
        { tag: 'very-long-tag-name', count: 1 },
      ]),
    )
    // Each write parses only its own note (plus the pre-write status check),
    // never all 60 notes.
    expect(parseSpy.mock.calls.length).toBeLessThan(60)

    const full = scanWorkspace(vault)
    const fromScan = full.papers.find((entry) => entry.paper.id === 'p010')?.paper
    expect(fromScan).toMatchObject({
      title: 'Renamed Alpha',
      status: '在读',
      lastPage: 6,
      highlightCount: 1,
      tags: ['agents', 'very-long-tag-name'],
    })
    expect(saved.issues).toEqual(
      expect.arrayContaining(
        full.papers
          .find((entry) => entry.paper.id === 'p010')
          ?.paper.issues.map((issue) => expect.objectContaining({ code: issue.code })) ?? [],
      ),
    )
  }, 20_000)

  it('keeps highlight add/remove counts current without rebuilding, and still detects later external edits', () => {
    const { vault, service } = newVault(20)
    expect(service.query({}).totalAll).toBe(20)
    const parseSpy = vi.spyOn(noteModule, 'parseNote')
    parseSpy.mockClear()

    const entries = service.addHighlight('p003', { quote: '第一处', page: 2 })
    expect(service.detail('p003').highlightCount).toBe(1)
    const entryId = entries[0]?.id ?? ''
    service.removeHighlight('p003', entryId)
    const changed = service.recordReadingPosition('p003', 4, baseline('待读', null))
    expect(changed).toBe(4)
    expect(service.detail('p003')).toMatchObject({ highlightCount: 0, lastPage: 4, status: '在读' })
    expect(parseSpy.mock.calls.length).toBeLessThan(20)

    // An edit made outside Research Desk changes the fingerprint; the next
    // refresh must notice it and rebuild from the authoritative notes.
    const file = path.join(vault, 'Research', 'Papers', 'p003', 'p003.md')
    const external = readFileSync(file, 'utf8').replace(
      'title: "Paper p003"',
      'title: "External rename"',
    )
    writeFileSync(file, external, 'utf8')
    parseSpy.mockClear()
    const refreshed = service.query({ fresh: true })
    expect(refreshed.items.find((item) => item.id === 'p003')?.title).toBe('External rename')
    expect(parseSpy.mock.calls.length).toBeGreaterThan(5)
  })

  it('can save before any query warmed a snapshot and still serves the new position', () => {
    const { service } = newVault(3)
    expect(
      service.recordReadingPosition('p001', 2, {
        expectedStatus: '待读',
        expectedLastPage: null,
        hasExpectedLastPage: true,
      }),
    ).toBe(2)
    const page = service.query({})
    expect(page.items.find((item) => item.id === 'p001')).toMatchObject({
      lastPage: 2,
      status: '在读',
    })
  })
})

describe('E03 external edits around internal note-only saves', () => {
  it('does not hide an unrelated external edit behind a saved reading position', () => {
    const { vault, service } = newVault(3)
    expect(service.query({}).totalAll).toBe(3)
    const externalTitle = 'External title saved by Obsidian before progress save'
    const externalFile = path.join(vault, 'Research', 'Papers', 'p002', 'p002.md')
    writeFileSync(externalFile, retitledNote('p002', externalTitle), 'utf8')

    // Internal save on a different note must not pair the old p002 snapshot
    // with a freshly computed fingerprint that already contains p002's new stat.
    expect(service.recordReadingPosition('p000', 4, baseline('待读', null))).toBe(4)
    expect(readFileSync(externalFile, 'utf8')).toContain(externalTitle)

    const fresh = service.query({ limit: 50, fresh: true })
    expect(fresh.items.find((item) => item.id === 'p002')?.title).toBe(externalTitle)
    expect(fresh.items.find((item) => item.id === 'p000')).toMatchObject({
      lastPage: 4,
      status: '在读',
    })
    const ordinary = service.query({ limit: 50 })
    expect(ordinary.items.find((item) => item.id === 'p002')?.title).toBe(externalTitle)

    // A cold reload must read the external title from the persisted index,
    // not merely from a repaired in-memory snapshot.
    invalidateWorkspaceSnapshot(vault)
    const parseSpy = vi.spyOn(noteModule, 'parseNote')
    parseSpy.mockClear()
    const reloaded = service.query({ limit: 50 })
    expect(reloaded.items.find((item) => item.id === 'p002')?.title).toBe(externalTitle)
    expect(reloaded.items.find((item) => item.id === 'p000')).toMatchObject({
      lastPage: 4,
      status: '在读',
    })
    expect(parseSpy.mock.calls.length).toBe(0)
    expect(readFileSync(externalFile, 'utf8')).toContain(externalTitle)
  }, 30_000)

  it('rebuilds on the next ordinary query when the internal save follows an external edit', () => {
    const { vault, service } = newVault(3)
    expect(service.query({}).totalAll).toBe(3)
    const externalTitle = 'External title must survive the warm-TTL path'
    const externalFile = path.join(vault, 'Research', 'Papers', 'p002', 'p002.md')
    writeFileSync(externalFile, retitledNote('p002', externalTitle), 'utf8')

    expect(service.recordReadingPosition('p000', 4, baseline('待读', null))).toBe(4)
    // Deliberately no `fresh: true`: fallback must have dropped the warm
    // snapshot so even the short-TTL ordinary read sees the external title.
    const ordinary = service.query({})
    expect(ordinary.items.find((item) => item.id === 'p002')?.title).toBe(externalTitle)
    expect(readFileSync(externalFile, 'utf8')).toContain(externalTitle)
  }, 30_000)

  it('falls back when another note is added or removed before an internal save', () => {
    const { vault, service } = newVault(3)
    expect(service.query({}).totalAll).toBe(3)
    const addedDir = path.join(vault, 'Research', 'Papers', 'p003')
    mkdirSync(addedDir, { recursive: true })
    writeFileSync(path.join(addedDir, 'p003.md'), note('p003'), 'utf8')

    expect(service.recordReadingPosition('p000', 2, baseline('待读', null))).toBe(2)
    const afterAdd = service.query({ fresh: true })
    expect(afterAdd.totalAll).toBe(4)
    expect(afterAdd.items.find((item) => item.id === 'p003')?.title).toBe('Paper p003')

    rmSync(addedDir, { recursive: true, force: true })
    expect(service.recordReadingPosition('p001', 3, baseline('待读', null))).toBe(3)
    const afterRemove = service.query({ fresh: true })
    expect(afterRemove.totalAll).toBe(3)
    expect(afterRemove.items.some((item) => item.id === 'p003')).toBe(false)
  }, 30_000)

  it('keeps an external same-note edit when a progress save re-reads the latest note', () => {
    const { vault, service } = newVault(3)
    expect(service.query({}).totalAll).toBe(3)
    const frozenNow = Date.now()
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(frozenNow)
    const externalTitle = 'External same-note edit wins over stale cache'
    const externalFile = path.join(vault, 'Research', 'Papers', 'p002', 'p002.md')
    writeFileSync(externalFile, retitledNote('p002', externalTitle), 'utf8')

    // D03: progress writes rebuild from the latest bytes before comparing
    // baselines, so the external title is preserved and only the page changes.
    expect(service.recordReadingPosition('p002', 5, baseline('待读', null))).toBe(5)
    expect(readFileSync(externalFile, 'utf8')).toContain(externalTitle)
    expect(readFileSync(externalFile, 'utf8')).toMatch(/^last_page: 5$/m)

    // Once the stale warm snapshot expires, the external edit is discovered
    // and remains intact in the rebuilt snapshot.
    nowSpy.mockReturnValue(frozenNow + 1000)
    const refreshed = service.query({})
    expect(refreshed.items.find((item) => item.id === 'p002')?.title).toBe(externalTitle)
    expect(readFileSync(externalFile, 'utf8')).toContain(externalTitle)
  }, 30_000)
})
