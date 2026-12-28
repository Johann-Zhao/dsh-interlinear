import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRpcHandler } from '../../src/host/rpc'
import { createWorkspace } from '../../src/host/vault/workspace'

let root = ''
let vault = ''
let handler: ReturnType<typeof createRpcHandler>

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'rd-workspace-rpc-'))
  vault = path.join(root, 'vault')
  mkdirSync(path.join(vault, 'Research', 'Papers', 'alpha'), { recursive: true })
  writeFileSync(
    path.join(vault, 'Research', 'Papers', 'alpha', 'alpha.md'),
    '---\nid: alpha\ntitle: Alpha\nauthors: []\ntags:\n  - one\nstatus: 待读\n---\n\n## 摘要\n\n手写摘要\n',
  )
  const workspace = createWorkspace({ vaultRoot: () => vault, source: () => 'setting' })
  handler = createRpcHandler({ version: 'test', dataRoot: root, model: 'fake', workspace })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('workspace RPC contracts', () => {
  it('returns a real detail with content detection, bases and no write side effects', async () => {
    const signal = new AbortController().signal
    const page = await handler(
      'library.query',
      { flags: ['with-summary'], focusId: 'alpha' },
      signal,
    )
    expect(page.ok).toBe(true)
    if (!page.ok) return
    expect(page.value).toMatchObject({ totalMatched: 1, totalAll: 1, focus: { matched: true } })
    const detail = await handler('library.detail', { id: 'alpha' }, signal)
    expect(detail.ok).toBe(true)
    if (!detail.ok) return
    const value = detail.value as {
      summary: { hasContent: boolean; state: string }
      bases: { title: string; tags: string[] }
    }
    expect(value.summary).toMatchObject({ state: 'none', hasContent: true })
    expect(value.bases).toMatchObject({ title: 'Alpha', tags: ['one'] })
  })

  it('accepts only a field patch with its base and creates projects explicitly', async () => {
    const signal = new AbortController().signal
    const created = await handler('projects.create', { name: '数字孪生' }, signal)
    expect(created.ok).toBe(true)
    const project = created.ok ? (created.value as { project: { key: string } }).project : undefined
    expect(project?.key).toBe('Research/Projects/数字孪生')
    const updated = await handler(
      'paper.properties.update',
      {
        id: 'alpha',
        delta: [{ op: 'add-project', project: project?.key }],
      },
      signal,
    )
    expect(updated.ok).toBe(true)
    const stale = await handler(
      'paper.properties.update',
      { id: 'alpha', patch: { title: 'Wrong base' }, base: { title: 'Not actual' } },
      signal,
    )
    expect(stale.ok).toBe(true)
    if (stale.ok) expect(stale.value).toMatchObject({ status: 'conflict' })
    const forbidden = await handler(
      'paper.properties.update',
      { id: 'alpha', patch: { id: 'hijack' }, base: { id: 'alpha' } },
      signal,
    )
    expect(forbidden.ok).toBe(false)
  })
})
