import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createGateway } from '../../src/host/index'
import { ensureVaultLayout, noteFilePath } from '../../src/host/vault/config'
import { invalidateWorkspaceSnapshot } from '../../src/host/vault/workspace'

let root: string
let vault: string
let dataRoot: string

function makeGateway() {
  return createGateway(
    {
      get: () => undefined,
      inject: () => undefined,
    },
    { dataRoot, vaultPath: vault, model: 'offline-test' },
  )
}

function seedNote(id: string, status: string, lastPage: number): string {
  const file = noteFilePath(vault, id)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(
    file,
    [
      '---',
      'schema: 2',
      `id: ${id}`,
      `title: ${id}`,
      'authors: []',
      'tags: []',
      `status: ${status}`,
      'summary: none',
      `last_page: ${lastPage}`,
      '---',
      '',
      `# ${id}`,
      '',
    ].join('\n'),
    'utf8',
  )
  return file
}

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'rd-reading-status-'))
  vault = path.join(root, 'vault')
  dataRoot = path.join(root, 'data')
  ensureVaultLayout(vault)
})

afterEach(async () => {
  invalidateWorkspaceSnapshot(vault)
  await rm(root, { recursive: true, force: true })
})

describe('automatic reading progress → 在读', () => {
  it('legacy notes with real progress display and filter as 在读 without rewriting the note', async () => {
    const gateway = makeGateway()
    const file = seedNote('legacy-progress', '待读', 2)
    const before = readFileSync(file, 'utf8')

    const meta = await gateway.getNoteMeta('legacy-progress')
    expect(meta.status).toBe('在读')

    const result = gateway.workspace.query({ statuses: ['在读'] })
    expect(result.items.map((item) => item.id)).toEqual(['legacy-progress'])
    expect(result.items[0]?.status).toBe('在读')
    expect(result.totalMatched).toBe(1)
    expect(result.facets.status['在读']).toBe(1)
    expect(result.facets.status['待读']).toBe(0)
    // Display-only derivation: reading the library never writes the note.
    expect(readFileSync(file, 'utf8')).toBe(before)
  })

  it('paging beyond page 1 promotes 待读 → 在读, but never overrides an explicit 已读', async () => {
    const gateway = makeGateway()
    const unstarted = seedNote('unstarted-paper', '待读', 1)
    const finished = seedNote('finished-paper', '已读', 1)

    await gateway.setLastPage('unstarted-paper', 3, undefined, {
      expectedStatus: '待读',
      expectedLastPage: 1,
      hasExpectedLastPage: true,
    })
    const promoted = readFileSync(unstarted, 'utf8')
    expect(promoted).toMatch(/^status: 在读$/m)
    expect(promoted).toMatch(/^last_page: 3$/m)
    expect((await gateway.getNoteMeta('unstarted-paper')).status).toBe('在读')

    // Going back toward page 1 does not silently demote an in-progress paper.
    await gateway.setLastPage('unstarted-paper', 1, undefined, {
      expectedStatus: '在读',
      expectedLastPage: 3,
      hasExpectedLastPage: true,
    })
    expect((await gateway.getNoteMeta('unstarted-paper')).status).toBe('在读')

    await gateway.setLastPage('finished-paper', 5, undefined, {
      expectedStatus: '已读',
      expectedLastPage: 1,
      hasExpectedLastPage: true,
    })
    const stillRead = readFileSync(finished, 'utf8')
    expect(stillRead).toMatch(/^status: 已读$/m)
    expect(stillRead).toMatch(/^last_page: 5$/m)
    expect((await gateway.getNoteMeta('finished-paper')).status).toBe('已读')
  })
})
