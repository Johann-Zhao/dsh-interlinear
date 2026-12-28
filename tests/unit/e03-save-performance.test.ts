import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const fsMeter = vi.hoisted(() => ({
  stat: 0,
  readdir: 0,
  indexWrites: 0,
  indexBytes: 0,
  failIndexRenames: 0,
}))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    statSync: (...args: Parameters<typeof actual.statSync>) => {
      fsMeter.stat += 1
      return actual.statSync(...args)
    },
    readdirSync: (...args: Parameters<typeof actual.readdirSync>) => {
      fsMeter.readdir += 1
      return actual.readdirSync(...args)
    },
    writeFileSync: (
      file: Parameters<typeof actual.writeFileSync>[0],
      data: Parameters<typeof actual.writeFileSync>[1],
      options?: Parameters<typeof actual.writeFileSync>[2],
    ) => {
      if (String(file).includes('workspace-index-v')) {
        fsMeter.indexWrites += 1
        fsMeter.indexBytes +=
          typeof data === 'string' ? Buffer.byteLength(data) : (data as Uint8Array).byteLength
      }
      return actual.writeFileSync(file, data, options as never)
    },
    renameSync: (
      from: Parameters<typeof actual.renameSync>[0],
      to: Parameters<typeof actual.renameSync>[1],
    ) => {
      if (String(to).includes('workspace-index-v') && fsMeter.failIndexRenames > 0) {
        fsMeter.failIndexRenames -= 1
        throw Object.assign(new Error('simulated index rename failure'), { code: 'EPERM' })
      }
      return actual.renameSync(from, to)
    },
  }
})

import * as noteModule from '../../src/host/vault/note.js'
import { createWorkspace, invalidateWorkspaceSnapshot } from '../../src/host/vault/workspace.js'

const roots: string[] = []

function note(id: string, title = `Paper ${id}`): string {
  return [
    '---',
    `id: ${id}`,
    `title: "${title}"`,
    'authors:',
    '  - Alice',
    'year: 2025',
    'tags:',
    '  - agents',
    'status: 待读',
    'added: 2026-01-01',
    'summary: none',
    '---',
    '',
    `# ${title}`,
    '',
    '## 摘要',
    '',
    '## 高亮',
    '',
    '## 扩展思考',
    '',
  ].join('\n')
}

function seed(count: number): { root: string; vault: string } {
  const root = mkdtempSync(path.join(os.tmpdir(), 'rd-e03-perf-'))
  roots.push(root)
  const vault = path.join(root, 'vault')
  for (let index = 0; index < count; index += 1) {
    const id = `p${String(index).padStart(3, '0')}`
    const dir = path.join(vault, 'Research', 'Papers', id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, `${id}.md`), note(id), 'utf8')
  }
  return { root, vault }
}

type Status = '待读' | '在读' | '已读'
interface StoredIndexShape {
  root: string
  papers: { paper: { id: string; lastPage?: number } }[]
}

function baseline(status: Status, lastPage: number | null) {
  return { expectedStatus: status, expectedLastPage: lastPage, hasExpectedLastPage: true }
}

function resetMeter(): void {
  fsMeter.stat = 0
  fsMeter.readdir = 0
  fsMeter.indexWrites = 0
  fsMeter.indexBytes = 0
}

afterEach(() => {
  vi.restoreAllMocks()
  fsMeter.failIndexRenames = 0
  invalidateWorkspaceSnapshot()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('E03 hot-save bounds and durability', () => {
  it('500-note vault: five saves avoid whole-vault stat/readdir and coalesce one index write', async () => {
    const { vault } = seed(500)
    const service = createWorkspace({ vaultRoot: () => vault, source: () => 'setting' })
    expect(service.query({ limit: 50 }).totalAll).toBe(500)

    const parseSpy = vi.spyOn(noteModule, 'parseNote')
    parseSpy.mockClear()
    resetMeter()
    let status: Status = '待读'
    let lastPage: number | null = null
    for (let page = 2; page <= 6; page += 1) {
      expect(service.recordReadingPosition('p250', page, baseline(status, lastPage))).toBe(page)
      status = '在读'
      lastPage = page
    }
    const during = {
      stat: fsMeter.stat,
      readdir: fsMeter.readdir,
      indexWrites: fsMeter.indexWrites,
      indexBytes: fsMeter.indexBytes,
      parse: parseSpy.mock.calls.length,
    }
    console.info('E03_HOT_SAVE_5', JSON.stringify(during))
    expect(during.stat).toBeLessThan(150)
    expect(during.readdir).toBeLessThan(10)
    expect(during.indexWrites).toBe(0)
    expect(during.parse).toBeLessThan(40)

    // A bounded debounce writes the complete latest index once for all five
    // saves, not one full JSON rewrite per save.
    await new Promise((resolve) => setTimeout(resolve, 180))
    const persisted = { writes: fsMeter.indexWrites, bytes: fsMeter.indexBytes }
    console.info('E03_INDEX_COALESCED', JSON.stringify(persisted))
    expect(persisted.writes).toBe(1)
    expect(persisted.bytes).toBeGreaterThan(0)
    expect(persisted.bytes).toBeLessThan(2_000_000)

    parseSpy.mockClear()
    invalidateWorkspaceSnapshot(vault)
    const cold = service.query({ q: 'Paper p250', limit: 50 })
    expect(parseSpy.mock.calls.length).toBe(0)
    expect(cold.items.find((item) => item.id === 'p250')).toMatchObject({
      lastPage: 6,
      status: '在读',
    })
  }, 30_000)

  it('rapid saves around an external edit never freeze the stale other note', async () => {
    const { vault } = seed(30)
    const service = createWorkspace({ vaultRoot: () => vault, source: () => 'setting' })
    expect(service.query({ limit: 50 }).totalAll).toBe(30)
    const externalFile = path.join(vault, 'Research', 'Papers', 'p002', 'p002.md')
    const externalTitle = 'External rewrite during rapid saves'
    const parseSpy = vi.spyOn(noteModule, 'parseNote')

    expect(service.recordReadingPosition('p000', 2, baseline('待读', null))).toBe(2)
    writeFileSync(
      externalFile,
      readFileSync(externalFile, 'utf8').replace('Paper p002', externalTitle),
      'utf8',
    )
    for (let page = 3; page <= 7; page += 1) {
      expect(service.recordReadingPosition('p000', page, baseline('在读', page - 1))).toBe(page)
    }
    expect(readFileSync(externalFile, 'utf8')).toContain(externalTitle)
    const ordinary = service.query({ limit: 50 })
    expect(ordinary.items.find((item) => item.id === 'p002')?.title).toBe(externalTitle)
    expect(ordinary.items.find((item) => item.id === 'p000')).toMatchObject({
      lastPage: 7,
      status: '在读',
    })

    // A cold process after the validation persisted both changes.
    invalidateWorkspaceSnapshot(vault)
    parseSpy.mockClear()
    const cold = createWorkspace({ vaultRoot: () => vault, source: () => 'setting' }).query({
      limit: 50,
    })
    expect(parseSpy.mock.calls.length).toBe(0)
    expect(cold.items.find((item) => item.id === 'p002')?.title).toBe(externalTitle)
    expect(cold.items.find((item) => item.id === 'p000')).toMatchObject({ lastPage: 7 })
  }, 30_000)

  it('project link patches only scan Projects, keep conflicts, and detect external project/note changes', () => {
    const { vault } = seed(500)
    const service = createWorkspace({ vaultRoot: () => vault, source: () => 'setting' })
    const project = service.createProject('Agents Lab')
    expect(service.query({ limit: 50 }).totalAll).toBe(500)
    const parseSpy = vi.spyOn(noteModule, 'parseNote')
    parseSpy.mockClear()
    resetMeter()

    const saved = service.updateProperties({
      id: 'p010',
      delta: [{ op: 'add-project', project: project.project.key }],
    })
    expect(saved.status).toBe('saved')
    expect(saved.detail?.projects.map((entry) => entry.key)).toEqual([project.project.key])
    const projectParse = parseSpy.mock.calls.length
    console.info(
      'E03_PROJECT_PATCH',
      JSON.stringify({ parse: projectParse, stat: fsMeter.stat, readdir: fsMeter.readdir }),
    )
    expect(projectParse).toBeLessThan(10)
    expect(fsMeter.stat).toBeLessThan(100)
    expect(fsMeter.readdir).toBeLessThan(20)

    // Unknown project is still rejected without parsing the other 499 papers.
    parseSpy.mockClear()
    expect(() =>
      service.updateProperties({
        id: 'p010',
        patch: { projects: ['Research/Projects/Does Not Exist'] },
      }),
    ).toThrow(/找不到课题笔记/)
    expect(parseSpy.mock.calls.length).toBeLessThan(10)

    // An externally added project note is visible to the next link patch
    // through the Projects-only scan, without parsing paper notes.
    const projectsDir = path.join(vault, 'Research', 'Projects')
    const externalProject = 'ExternalProject'
    const externalProjectKey = `Research/Projects/${externalProject}`
    const externalProjectFile = path.join(projectsDir, `${externalProject}.md`)
    writeFileSync(externalProjectFile, '# External Project\n', 'utf8')
    const linkedExternal = service.updateProperties({
      id: 'p011',
      delta: [{ op: 'add-project', project: externalProjectKey }],
    })
    expect(linkedExternal.status).toBe('saved')
    expect(linkedExternal.detail?.projects.map((entry) => entry.key)).toContain(externalProjectKey)
    rmSync(externalProjectFile, { force: true })
    expect(() =>
      service.updateProperties({
        id: 'p010',
        patch: { projects: [externalProjectKey] },
      }),
    ).toThrow(/找不到课题笔记/)

    // Cross-paper external title change is observed on validation, while the
    // saved project remains linked.
    const external = path.join(vault, 'Research', 'Papers', 'p020', 'p020.md')
    writeFileSync(
      external,
      readFileSync(external, 'utf8').replace('Paper p020', 'External project-scope title'),
      'utf8',
    )
    const refreshed = service.query({ limit: 50, fresh: true })
    expect(refreshed.items.find((item) => item.id === 'p020')?.title).toBe(
      'External project-scope title',
    )
    expect(refreshed.items.find((item) => item.id === 'p010')?.projects[0]?.key).toBe(
      project.project.key,
    )
  }, 30_000)

  it('isolates roots, recovers from corrupt index, and leaves no damage on atomic write failure', async () => {
    const left = seed(12)
    const right = seed(12)
    const serviceLeft = createWorkspace({
      vaultRoot: () => left.vault,
      source: () => 'setting',
    })
    const serviceRight = createWorkspace({
      vaultRoot: () => right.vault,
      source: () => 'setting',
    })
    const rightExternal = path.join(right.vault, 'Research', 'Papers', 'p005', 'p005.md')
    writeFileSync(
      rightExternal,
      readFileSync(rightExternal, 'utf8').replace('Paper p005', 'Right root external title'),
      'utf8',
    )
    expect(serviceLeft.query({}).totalAll).toBe(12)
    expect(serviceRight.query({ fresh: true }).totalAll).toBe(12)
    expect(serviceLeft.recordReadingPosition('p000', 3, baseline('待读', null))).toBe(3)
    expect(serviceRight.recordReadingPosition('p001', 4, baseline('待读', null))).toBe(4)
    await new Promise((resolve) => setTimeout(resolve, 180))
    const leftIndex = path.join(left.vault, 'Research', '.research-desk', 'workspace-index-v1.json')
    const rightIndex = path.join(
      right.vault,
      'Research',
      '.research-desk',
      'workspace-index-v1.json',
    )
    const leftStored = JSON.parse(readFileSync(leftIndex, 'utf8')) as StoredIndexShape
    const rightStored = JSON.parse(readFileSync(rightIndex, 'utf8')) as StoredIndexShape
    expect(leftStored.papers.find((entry) => entry.paper.id === 'p000')?.paper.lastPage).toBe(3)
    expect(rightStored.papers.find((entry) => entry.paper.id === 'p001')?.paper.lastPage).toBe(4)

    // Failed atomic rename keeps the previous complete index file intact and
    // cleans the temporary file; a later cold read rebuilds from notes.
    invalidateWorkspaceSnapshot()
    fsMeter.failIndexRenames = 1
    expect(serviceLeft.recordReadingPosition('p000', 5, baseline('在读', 3))).toBe(5)
    await new Promise((resolve) => setTimeout(resolve, 180))
    expect(JSON.parse(readFileSync(leftIndex, 'utf8')).root).toBe(left.vault)
    expect(readdirSync(path.dirname(leftIndex)).some((name) => name.includes('.tmp-'))).toBe(false)
    invalidateWorkspaceSnapshot()
    const recovered = serviceLeft.query({})
    expect(recovered.items.find((item) => item.id === 'p000')).toMatchObject({ lastPage: 5 })
    expect(fsMeter.failIndexRenames).toBe(0)

    // Corrupt derived index is disposable: next cold read rebuilds and rewrites.
    writeFileSync(leftIndex, '{not valid json', 'utf8')
    invalidateWorkspaceSnapshot()
    const parseSpy = vi.spyOn(noteModule, 'parseNote')
    parseSpy.mockClear()
    const corruptRecovered = serviceLeft.query({ limit: 50 })
    expect(parseSpy.mock.calls.length).toBeGreaterThan(5)
    expect(corruptRecovered.items.find((item) => item.id === 'p000')?.lastPage).toBe(5)
    expect(JSON.parse(readFileSync(leftIndex, 'utf8')).root).toBe(left.vault)

    // Right root still has only its own root/title/page; no left state leaked.
    invalidateWorkspaceSnapshot()
    parseSpy.mockClear()
    const rightCold = serviceRight.query({ limit: 50 })
    expect(parseSpy.mock.calls.length).toBe(0)
    expect(rightCold.items.find((item) => item.id === 'p005')?.title).toBe(
      'Right root external title',
    )
    expect(rightCold.items.find((item) => item.id === 'p001')?.lastPage).toBe(4)
    expect(JSON.parse(readFileSync(rightIndex, 'utf8')).root).toBe(right.vault)
  }, 30_000)
})
