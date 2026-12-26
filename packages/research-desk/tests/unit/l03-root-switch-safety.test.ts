import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createWorkspace } from '../../src/host/vault/workspace'

const roots: string[] = []

function paperNote(id: string, extra = ''): string {
  return [
    '---',
    `id: ${id}`,
    `title: "Fixture ${id}"`,
    'authors:',
    '  - Alice',
    'year: 2025',
    'status: 待读',
    'summary: none',
    ...(extra.length === 0 ? [] : [extra]),
    '---',
    '',
    `# Fixture ${id}`,
    '',
  ].join('\n')
}

function makeVault(ids: string[]): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'rd-l03-root-'))
  roots.push(root)
  const vault = path.join(root, 'vault')
  for (const id of ids) {
    const dir = path.join(vault, 'Research', 'Papers', id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, `${id}.md`), paperNote(id), 'utf8')
  }
  return vault
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('L03 root binding and project-derived diagnostics', () => {
  it('rejects an old-root cursor after the same workspace switches to another vault', () => {
    const vaultA = makeVault(['a1', 'a2'])
    const vaultB = makeVault(['b1', 'b2'])
    let active = vaultA
    const service = createWorkspace({ vaultRoot: () => active, source: () => 'setting' })

    const pageA = service.query({ limit: 1 })
    expect(pageA.items.map((item) => item.id).sort()).toEqual(['a1'])
    expect(pageA.nextCursor).toEqual(expect.any(String))
    const nextA = service.query({ limit: 1, cursor: pageA.nextCursor ?? undefined })
    expect(nextA.items.map((item) => item.id)).toEqual(['a2'])

    active = vaultB
    expect(() => service.query({ limit: 1, cursor: pageA.nextCursor ?? undefined })).toThrowError(
      /论文库已变化或分页游标不匹配/,
    )
    try {
      service.query({ limit: 1, cursor: pageA.nextCursor ?? undefined })
    } catch (error) {
      expect(error).toMatchObject({ code: 'ERR_VALIDATION' })
    }

    // A fresh first page under B is valid and exposes only B rows, never A.
    const pageB = service.query({ limit: 1 })
    expect(pageB.items.map((item) => item.id)).toEqual(['b1'])
    expect(pageB.totalAll).toBe(2)
    expect(pageB.vault.root).toBe(vaultB)
    // Cursor from B keeps working independently from the old A snapshot.
    const nextB = service.query({ limit: 1, cursor: pageB.nextCursor ?? undefined })
    expect(nextB.items.map((item) => item.id)).toEqual(['b2'])
  })

  it('rebuilds all papers project diagnostics after external project rename + one link patch', () => {
    const vault = makeVault([])
    const papersDir = path.join(vault, 'Research', 'Papers')
    const projectsDir = path.join(vault, 'Research', 'Projects')
    mkdirSync(projectsDir, { recursive: true })
    writeFileSync(path.join(projectsDir, 'Gamma.md'), '# Gamma\n', 'utf8')
    for (const id of ['p001', 'p002']) {
      const dir = path.join(papersDir, id)
      mkdirSync(dir, { recursive: true })
      writeFileSync(
        path.join(dir, `${id}.md`),
        paperNote(id, 'rd_projects:\n  - "[[Research/Projects/Alpha]]"'),
        'utf8',
      )
    }
    writeFileSync(path.join(projectsDir, 'Alpha.md'), '# Alpha\n', 'utf8')
    const service = createWorkspace({ vaultRoot: () => vault, source: () => 'setting' })
    const initial = service.query({})
    expect(initial.issues.filter((issue) => issue.code === 'project-unresolved')).toHaveLength(0)

    // External rename makes every existing Alpha reference unresolved.
    renameSync(path.join(projectsDir, 'Alpha.md'), path.join(projectsDir, 'Beta.md'))
    // A legitimate project patch on one paper triggers adoptScannedProjects.
    const saved = service.updateProperties({
      id: 'p001',
      delta: [{ op: 'add-project', project: 'Research/Projects/Beta' }],
    })
    expect(saved.status).toBe('saved')
    const p001Text = readFileSync(path.join(papersDir, 'p001', 'p001.md'), 'utf8')
    expect(p001Text).toContain('Research/Projects/Beta')

    // Ordinary query (not fresh) must rebuild derived state: the untouched
    // p002 now reports its missing Alpha link, and p001 still reports Alpha
    // as unresolved while Beta resolves to the renamed project note.
    const after = service.query({})
    const p002 = after.items.find((item) => item.id === 'p002')
    expect(p002?.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'project-unresolved',
          id: 'p002',
          field: 'projects',
          message: expect.stringContaining('Research/Projects/Alpha'),
        }),
      ]),
    )
    const p001 = after.items.find((item) => item.id === 'p001')
    expect(p001?.issues.some((issue) => issue.code === 'project-unresolved')).toBe(true)
    expect(p001?.projects.map((project) => project.key)).toEqual(
      expect.arrayContaining(['Research/Projects/Alpha', 'Research/Projects/Beta']),
    )
  })

  it('clears/creates unresolved diagnostics for untouched papers after external project add/delete + patch', () => {
    const vault = makeVault([])
    const papersDir = path.join(vault, 'Research', 'Papers')
    const projectsDir = path.join(vault, 'Research', 'Projects')
    mkdirSync(projectsDir, { recursive: true })
    writeFileSync(path.join(projectsDir, 'Gamma.md'), '# Gamma\n', 'utf8')
    const dir = path.join(papersDir, 'p001')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      path.join(dir, 'p001.md'),
      paperNote('p001', 'rd_projects:\n  - "[[Research/Projects/Delta]]"'),
      'utf8',
    )
    const dir2 = path.join(papersDir, 'p002')
    mkdirSync(dir2, { recursive: true })
    writeFileSync(path.join(dir2, 'p002.md'), paperNote('p002'), 'utf8')
    const service = createWorkspace({ vaultRoot: () => vault, source: () => 'setting' })
    expect(service.query({}).items.find((item) => item.id === 'p001')?.issues).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'project-unresolved' })]),
    )

    // External project addition should clear p001's stale unresolved warning
    // once a link patch adopts the changed Projects catalog.
    writeFileSync(path.join(projectsDir, 'Delta.md'), '# Delta\n', 'utf8')
    const linked = service.updateProperties({
      id: 'p002',
      delta: [{ op: 'add-project', project: 'Research/Projects/Delta' }],
    })
    expect(linked.status).toBe('saved')
    const resolved = service.query({})
    expect(
      resolved.items
        .find((item) => item.id === 'p001')
        ?.issues.some((issue) => issue.code === 'project-unresolved'),
    ).toBe(false)

    // External removal should re-expose the warning on the untouched p002.
    rmSync(path.join(projectsDir, 'Delta.md'))
    const patched = service.updateProperties({
      id: 'p001',
      delta: [{ op: 'add-project', project: 'Research/Projects/Gamma' }],
    })
    expect(patched.status).toBe('saved')
    const unresolved = service.query({})
    expect(
      unresolved.items
        .find((item) => item.id === 'p002')
        ?.issues.some((issue) => issue.code === 'project-unresolved'),
    ).toBe(true)
  })
})
