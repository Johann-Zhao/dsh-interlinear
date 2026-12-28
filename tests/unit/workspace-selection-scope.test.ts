import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRpcHandler } from '../../src/host/rpc'
import { createWorkspace } from '../../src/host/vault/workspace'
import type { WorkspaceBatchUpdateRequest } from '../../src/shared/workspace'

let root = ''
let vault = ''
let currentVault = ''
let nowMs = 0
let service: ReturnType<typeof createWorkspace>
let handler: ReturnType<typeof createRpcHandler>

function noteContent(
  id: string,
  options: { tags?: string[]; status?: string; lastPage?: number } = {},
): string {
  const tags = options.tags ?? ['x']
  const tagBlock =
    tags.length === 0 ? 'tags: []' : `tags:\n${tags.map((tag) => `  - ${tag}`).join('\n')}`
  return [
    '---',
    `id: ${id}`,
    `title: "Paper ${id}"`,
    'authors:',
    '  - Ada',
    'year: 2025',
    tagBlock,
    `status: ${options.status ?? '待读'}`,
    ...(options.lastPage === undefined ? [] : [`last_page: ${options.lastPage}`]),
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

function add(
  id: string,
  options: { tags?: string[]; status?: string; lastPage?: number; vault?: string } = {},
): string {
  const base = options.vault ?? vault
  const file = path.join(base, 'Research', 'Papers', id, `${id}.md`)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, noteContent(id, options), 'utf8')
  return file
}

function scopeFrom(page: ReturnType<ReturnType<typeof createWorkspace>['query']>): {
  token: string
  criteriaHash: string
} {
  const scope = page.selectionScope
  expect(scope).toBeDefined()
  if (scope === undefined) throw new Error('selectionScope missing')
  expect(scope.token.length).toBeGreaterThan(0)
  expect(scope.criteriaHash).toMatch(/^[0-9a-f]{32}$/)
  return { token: scope.token, criteriaHash: scope.criteriaHash }
}

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'rd-selection-scope-'))
  vault = path.join(root, 'vault')
  currentVault = vault
  mkdirSync(path.join(vault, 'Research', 'Papers'), { recursive: true })
  nowMs = Date.parse('2026-12-25T00:00:00.000Z')
  service = createWorkspace({
    vaultRoot: () => currentVault,
    source: () => 'setting',
    now: () => new Date(nowMs),
  })
  handler = createRpcHandler({
    version: 'test',
    dataRoot: root,
    model: 'fake',
    workspace: service,
    now: () => new Date(nowMs),
  })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('D02 selection scope issuance', () => {
  it('binds token to the full matched set and canonical criteria, reuses it for cursors and ignores sort/order/limit/focus', () => {
    add('alpha', { tags: ['x'] })
    add('beta', { tags: ['x'] })
    add('gamma', { tags: ['y'] })
    const view = 'view-criteria-1'
    const first = service.query({
      tags: ['x'],
      sort: 'title',
      order: 'asc',
      limit: 1,
      focusId: 'beta',
      scopeViewId: view,
    })
    const firstScope = scopeFrom(first)
    expect(first.totalMatched).toBe(2)
    expect(first.items.map((item) => item.id)).toEqual(['alpha'])
    expect(first.selectionScope?.totalMatched).toBe(2)

    const cursor = service.query({
      tags: ['x'],
      sort: 'title',
      order: 'asc',
      limit: 1,
      cursor: first.nextCursor ?? undefined,
      scopeViewId: view,
    })
    expect(cursor.selectionScope).toMatchObject({
      token: firstScope.token,
      criteriaHash: firstScope.criteriaHash,
      totalMatched: 2,
    })
    expect(cursor.items.map((item) => item.id)).toEqual(['beta'])

    const sorted = service.query({
      tags: ['x'],
      sort: 'added',
      order: 'desc',
      limit: 50,
      scopeViewId: view,
    })
    expect(sorted.selectionScope?.criteriaHash).toBe(firstScope.criteriaHash)
    expect(sorted.selectionScope?.token).not.toBe(firstScope.token)
    expect(sorted.selectionScope?.totalMatched).toBe(2)

    const differentMembership = service.query({
      tags: ['y'],
      scopeViewId: view,
    })
    expect(differentMembership.selectionScope?.criteriaHash).not.toBe(firstScope.criteriaHash)
  })

  it('rejects a token after TTL expiry, cross-vault root changes, or malformed query scopeViewId', async () => {
    const alpha = add('alpha')
    const page = service.query({ scopeViewId: 'view-expiry-1' })
    const scope = scopeFrom(page)
    const request: WorkspaceBatchUpdateRequest = {
      selection: { ...scope, ids: ['alpha'] },
      delta: [{ op: 'add-tag', value: 'batch' }],
    }
    nowMs += 31 * 60_000
    await expect(service.updatePropertiesBatch(request)).rejects.toMatchObject({
      code: 'ERR_SELECTION_STALE',
    })
    expect(readFileSync(alpha, 'utf8')).not.toContain('batch')

    const otherVault = path.join(root, 'other-vault')
    mkdirSync(path.join(otherVault, 'Research', 'Papers'), { recursive: true })
    add('alpha', { vault: otherVault })
    currentVault = otherVault
    const otherPage = service.query({ scopeViewId: 'view-expiry-1' })
    const otherScope = scopeFrom(otherPage)
    currentVault = vault
    await expect(
      service.updatePropertiesBatch({
        selection: { ...otherScope, ids: ['alpha'] },
        delta: [{ op: 'add-tag', value: 'batch' }],
      }),
    ).rejects.toMatchObject({ code: 'ERR_SELECTION_STALE' })
    expect(readFileSync(alpha, 'utf8')).not.toContain('batch')

    const invalid = await handler(
      'library.query',
      { scopeViewId: 'bad!' },
      new AbortController().signal,
    )
    expect(invalid).toMatchObject({ ok: false, error: { code: 'ERR_VALIDATION' } })
  })
})

describe('D02 batch prevalidation and per-item semantics', () => {
  it('lets a same-view membership change invalidate the old token and rejects out-of-scope ids before any write', async () => {
    const alpha = add('alpha')
    const beta = add('beta')
    const view = 'view-filter-1'
    const all = service.query({ scopeViewId: view })
    const oldScope = scopeFrom(all)
    const onlyBeta = service.query({ q: 'beta', scopeViewId: view })
    const betaScope = scopeFrom(onlyBeta)
    await expect(
      service.updatePropertiesBatch({
        selection: { ...oldScope, ids: ['alpha', 'beta'] },
        delta: [{ op: 'add-tag', value: 'old-token-write' }],
      }),
    ).rejects.toMatchObject({ code: 'ERR_SELECTION_STALE' })
    expect(readFileSync(alpha, 'utf8')).not.toContain('old-token-write')
    expect(readFileSync(beta, 'utf8')).not.toContain('old-token-write')

    await expect(
      service.updatePropertiesBatch({
        selection: { ...betaScope, ids: ['alpha', 'beta'] },
        delta: [{ op: 'add-tag', value: 'out-of-scope' }],
      }),
    ).rejects.toMatchObject({ code: 'ERR_SELECTION_INVALID' })
    expect(readFileSync(alpha, 'utf8')).not.toContain('out-of-scope')
    expect(readFileSync(beta, 'utf8')).not.toContain('out-of-scope')

    const saved = await service.updatePropertiesBatch({
      selection: { ...betaScope, ids: ['beta'] },
      delta: [{ op: 'add-tag', value: 'inside-scope' }],
    })
    expect(saved.items).toEqual([{ id: 'beta', title: 'Paper beta', status: 'saved' }])
    expect(readFileSync(beta, 'utf8')).toContain('inside-scope')
    expect(readFileSync(alpha, 'utf8')).not.toContain('inside-scope')
  })

  it('returns ERR_VALIDATION for malformed selection/delta shapes through RPC without writing', async () => {
    const alpha = add('alpha')
    const signal = new AbortController().signal
    const pageResponse = await handler('library.query', {}, signal)
    expect(pageResponse.ok).toBe(true)
    if (!pageResponse.ok) return
    const scope = (
      pageResponse.value as { selectionScope: { token: string; criteriaHash: string } }
    ).selectionScope
    const valid = { token: scope.token, criteriaHash: scope.criteriaHash, ids: ['alpha'] }
    const cases: Array<Record<string, unknown>> = [
      { selection: valid, delta: [{ op: 'add-tag', value: 'bad-shape' }], patch: { title: 'x' } },
      {
        selection: { ...valid, ids: ['alpha', 'alpha'] },
        delta: [{ op: 'add-tag', value: 'bad-shape' }],
      },
      { selection: { ...valid, ids: [] }, delta: [{ op: 'add-tag', value: 'bad-shape' }] },
      { selection: valid, delta: [] },
      {
        selection: valid,
        delta: [{ op: 'set-status', status: '已读' }],
      },
      { selection: valid, delta: [{ op: 'unknown-op' }] },
      { selection: valid },
    ]
    for (const payload of cases) {
      const response = await handler('paper.properties.batch', payload, signal)
      expect(response, JSON.stringify(payload)).toMatchObject({
        ok: false,
        error: { code: 'ERR_VALIDATION' },
      })
    }
    expect(readFileSync(alpha, 'utf8')).not.toContain('bad-shape')
    expect(readFileSync(alpha, 'utf8')).toContain('status: 待读')
  })

  it('skips externally moved-out or missing items without writes while saving valid peers', async () => {
    const alpha = add('alpha', { tags: ['x', 'move-me'] })
    const beta = add('beta', { tags: ['x'] })
    const gamma = add('gamma', { tags: ['x'] })
    const page = service.query({ tags: ['x'], scopeViewId: 'view-move-out-1' })
    const scope = scopeFrom(page)
    // Simulate Obsidian removing alpha from the tag scope and deleting gamma.
    writeFileSync(alpha, noteContent('alpha', { tags: ['moved'] }), 'utf8')
    rmSync(gamma)
    const externalAlpha = readFileSync(alpha, 'utf8')
    const result = await service.updatePropertiesBatch({
      selection: { ...scope, ids: ['alpha', 'beta', 'gamma'] },
      delta: [{ op: 'add-tag', value: 'batch-written' }],
    })
    expect(result.aborted).toBeUndefined()
    expect(result.items).toHaveLength(3)
    expect(result.items[0]).toMatchObject({
      id: 'alpha',
      title: 'Paper alpha',
      status: 'skipped',
      reason: 'scope-changed',
    })
    expect(result.items[1]).toMatchObject({ id: 'beta', status: 'saved' })
    expect(result.items[2]).toMatchObject({
      id: 'gamma',
      status: 'skipped',
      reason: 'missing',
    })
    expect(readFileSync(alpha, 'utf8')).toBe(externalAlpha)
    expect(readFileSync(beta, 'utf8')).toContain('batch-written')
  })

  it('reports a per-item failure and continues, and enforces each paper own D03 status baseline', async () => {
    const a = add('alpha', { status: '待读' })
    const b = add('beta', { status: '在读', lastPage: 2 })
    const c = add('gamma', { status: '在读', lastPage: 3 })
    const page = service.query({ scopeViewId: 'view-partial-1' })
    const scope = scopeFrom(page)
    const failed = await service.updatePropertiesBatch({
      selection: { ...scope, ids: ['alpha', 'beta', 'gamma'] },
      itemDeltas: [
        { id: 'alpha', delta: [{ op: 'add-tag', value: 'first-saved' }] },
        {
          id: 'beta',
          delta: [{ op: 'add-project', project: 'Research/Projects/MissingProject' }],
        },
        { id: 'gamma', delta: [{ op: 'add-tag', value: 'third-saved' }] },
      ],
    })
    expect(failed.aborted).toBeUndefined()
    expect(failed.items.map((item) => [item.id, item.status])).toEqual([
      ['alpha', 'saved'],
      ['beta', 'failed'],
      ['gamma', 'saved'],
    ])
    expect(failed.items[1]).toMatchObject({ errorCode: 'ERR_VALIDATION' })
    expect(readFileSync(a, 'utf8')).toContain('first-saved')
    expect(readFileSync(b, 'utf8')).not.toContain('first-saved')
    expect(readFileSync(c, 'utf8')).toContain('third-saved')

    const markRead = await service.updatePropertiesBatch({
      selection: { ...scope, ids: ['alpha', 'beta', 'gamma'] },
      itemDeltas: [
        {
          id: 'alpha',
          delta: [
            {
              op: 'set-status',
              status: '已读',
              expectedStatus: '待读',
              expectedLastPage: null,
            },
          ],
        },
        {
          id: 'beta',
          delta: [
            {
              op: 'set-status',
              status: '已读',
              expectedStatus: '在读',
              expectedLastPage: 1,
            },
          ],
        },
        {
          id: 'gamma',
          delta: [
            {
              op: 'set-status',
              status: '已读',
              expectedStatus: '在读',
              expectedLastPage: 3,
            },
          ],
        },
      ],
    })
    expect(markRead.items.map((item) => [item.id, item.status])).toEqual([
      ['alpha', 'saved'],
      ['beta', 'conflict'],
      ['gamma', 'saved'],
    ])
    expect(readFileSync(a, 'utf8')).toContain('status: 已读')
    expect(readFileSync(b, 'utf8')).toContain('status: 在读')
    expect(readFileSync(c, 'utf8')).toContain('status: 已读')
  })

  it('stops remaining items on client AbortSignal without throwing away completed items', async () => {
    const a = add('alpha')
    const b = add('beta')
    const c = add('gamma')
    const page = service.query({ scopeViewId: 'view-abort-1' })
    const scope = scopeFrom(page)
    let signalChecks = 0
    const signal = {
      get aborted(): boolean {
        signalChecks += 1
        return signalChecks > 1
      },
    } as unknown as AbortSignal
    const result = await service.updatePropertiesBatch(
      {
        selection: { ...scope, ids: ['alpha', 'beta', 'gamma'] },
        delta: [{ op: 'add-tag', value: 'abort-batch' }],
      },
      { signal },
    )
    expect(result.aborted).toBe('cancelled')
    expect(result.items.map((item) => [item.id, item.status, item.reason])).toEqual([
      ['alpha', 'saved', undefined],
      ['beta', 'skipped', 'cancelled'],
      ['gamma', 'skipped', 'cancelled'],
    ])
    expect(readFileSync(a, 'utf8')).toContain('abort-batch')
    expect(readFileSync(b, 'utf8')).not.toContain('abort-batch')
    expect(readFileSync(c, 'utf8')).not.toContain('abort-batch')
  })

  it('stops remaining items when a same-view query invalidates the token mid-batch and reports scope-invalidated', async () => {
    const a = add('alpha')
    const b = add('beta')
    const c = add('gamma')
    const view = 'view-mid-batch-1'
    const page = service.query({ scopeViewId: view })
    const scope = scopeFrom(page)
    // The first setImmediate runs before the batch's first yield and schedules
    // one more immediate: it lands after item 1's synchronous write, before item 2.
    setImmediate(() => {
      setImmediate(() => {
        service.query({ q: 'gamma', scopeViewId: view })
      })
    })
    const result = await service.updatePropertiesBatch({
      selection: { ...scope, ids: ['alpha', 'beta', 'gamma'] },
      delta: [{ op: 'add-tag', value: 'mid-batch' }],
    })
    expect(result.aborted).toBe('scope-changed')
    expect(result.items).toMatchObject([
      { id: 'alpha', status: 'saved' },
      { id: 'beta', status: 'skipped', reason: 'scope-invalidated' },
      { id: 'gamma', status: 'skipped', reason: 'scope-invalidated' },
    ])
    expect(readFileSync(a, 'utf8')).toContain('mid-batch')
    expect(readFileSync(b, 'utf8')).not.toContain('mid-batch')
    expect(readFileSync(c, 'utf8')).not.toContain('mid-batch')
    await expect(
      service.updatePropertiesBatch({
        selection: { ...scope, ids: ['alpha'] },
        delta: [{ op: 'add-tag', value: 'after-mid' }],
      }),
    ).rejects.toMatchObject({ code: 'ERR_SELECTION_STALE' })
    expect(readFileSync(a, 'utf8')).not.toContain('after-mid')
  })

  it('keeps the legacy single-paper update endpoint compatible while RPC batch exposes item results and codes', async () => {
    const alpha = add('alpha')
    const beta = add('beta')
    const signal = new AbortController().signal
    const query = await handler('library.query', { scopeViewId: 'view-rpc-batch-1' }, signal)
    expect(query.ok).toBe(true)
    if (!query.ok) return
    const scope = (query.value as { selectionScope: { token: string; criteriaHash: string } })
      .selectionScope
    const batch = await handler(
      'paper.properties.batch',
      {
        selection: { ...scope, ids: ['alpha', 'beta'] },
        delta: [{ op: 'add-tag', value: 'rpc-batch' }],
      },
      signal,
    )
    expect(batch).toMatchObject({
      ok: true,
      value: {
        items: [
          { id: 'alpha', status: 'saved' },
          { id: 'beta', status: 'saved' },
        ],
      },
    })
    await handler('library.query', { q: 'beta', scopeViewId: 'view-rpc-batch-1' }, signal)
    const stale = await handler(
      'paper.properties.batch',
      {
        selection: { ...scope, ids: ['alpha'] },
        delta: [{ op: 'add-tag', value: 'rpc-after' }],
      },
      signal,
    )
    expect(stale).toMatchObject({ ok: false, error: { code: 'ERR_SELECTION_STALE' } })

    const single = await handler(
      'paper.properties.update',
      { id: 'alpha', delta: [{ op: 'add-tag', value: 'legacy-single' }] },
      signal,
    )
    expect(single).toMatchObject({ ok: true, value: { status: 'saved' } })
    expect(readFileSync(alpha, 'utf8')).toContain('legacy-single')
    expect(readFileSync(beta, 'utf8')).not.toContain('rpc-after')
  })
})
