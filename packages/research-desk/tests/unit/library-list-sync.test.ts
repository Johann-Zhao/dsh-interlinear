import { describe, expect, it } from 'vitest'
import {
  acceptedBatchDeltas,
  detailAfterAcceptedDeltas,
  didLibraryRootChange,
  droppedLoadedSelectedIds,
  isStaleCursorError,
  mergeAcceptedBatchRows,
  mergeLoadedPaper,
  paperAfterDeltas,
  paperAfterMutation,
  paperAfterPatch,
  paperFromDetail,
  removeSelectedIds,
} from '../../src/client/library/list-sync'
import { callLibraryRpc } from '../../src/client/library/rpc'
import type { ClientConnection } from '../../src/shared/rpc'
import type {
  PropertyDelta,
  PropertyPatch,
  WorkspaceDetail,
  WorkspacePaper,
  WorkspaceProject,
} from '../../src/shared/workspace'

function paper(id: string, overrides: Partial<WorkspacePaper> = {}): WorkspacePaper {
  return {
    id,
    title: `Paper ${id}`,
    authors: ['Ada Lovelace'],
    aliases: [],
    year: 2024,
    venue: 'Journal',
    doi: '10.1000/base',
    tags: ['ml', 'fixture'],
    projects: [{ key: 'Research/Projects/agents', title: '智能体', managed: true }],
    status: '待读',
    lastPage: 7,
    pageCount: 10,
    summaryState: 'none',
    hasSummary: false,
    highlightCount: 0,
    notePath: `C:\\vault\\Research\\Papers\\${id}\\${id}.md`,
    noteRelativePath: `Research/Papers/${id}/${id}.md`,
    pdfPath: `C:\\vault\\Research\\Papers\\${id}\\${id}.pdf`,
    pdfRelativePath: `Research/Papers/${id}/${id}.pdf`,
    pdfAvailable: true,
    incompatibleFields: [],
    issues: [],
    ...overrides,
  }
}

function detail(id: string, overrides: Partial<WorkspaceDetail> = {}): WorkspaceDetail {
  return {
    ...paper(id),
    summary: { state: 'none', hasContent: false, markdown: '' },
    highlights: [],
    note: { hasMyNotesSection: false },
    related: [],
    bases: { title: `Paper ${id}`, status: '待读' },
    ...overrides,
  }
}

const catalog: WorkspaceProject[] = [
  {
    key: 'Research/Projects/robotics',
    title: '机器人学',
    managed: true,
    file: 'C:\\vault\\Research\\Projects\\robotics.md',
  },
  {
    key: 'papers/Reading List',
    title: 'Reading',
    managed: false,
    file: 'C:\\vault\\papers\\Reading List.md',
  },
]

describe('L03 local mutation merge helpers', () => {
  it('converts an authoritative detail response into a row without detail-only fields', () => {
    const source = detail('p051', { lastRead: '2026-12-26', added: '2026-01-01' })
    const row = paperFromDetail(source)
    expect(row).toMatchObject({
      id: 'p051',
      title: 'Paper p051',
      status: '待读',
      lastPage: 7,
      added: '2026-01-01',
      lastRead: '2026-12-26',
    })
    expect('summary' in row).toBe(false)
    expect('highlights' in row).toBe(false)
    expect('note' in row).toBe(false)
    expect('related' in row).toBe(false)
    expect('bases' in row).toBe(false)
    expect(Object.keys(row).sort()).toEqual(
      [
        'added',
        'aliases',
        'authors',
        'doi',
        'hasSummary',
        'highlightCount',
        'id',
        'incompatibleFields',
        'issues',
        'lastPage',
        'lastRead',
        'notePath',
        'noteRelativePath',
        'pageCount',
        'pdfAvailable',
        'pdfPath',
        'pdfRelativePath',
        'projects',
        'status',
        'summaryState',
        'tags',
        'title',
        'venue',
        'year',
      ].sort(),
    )
  })

  it('replaces only the matching loaded row and leaves missing ids/other pages untouched', () => {
    const first = paper('p120')
    const second = paper('p051')
    const items = [first, second]
    const updated = paperFromDetail(detail('p051', { title: 'Saved title', status: '在读' }))
    const merged = mergeLoadedPaper(items, updated)
    expect(merged).not.toBe(items)
    expect(merged).toHaveLength(2)
    expect(merged[0]).toBe(first)
    expect(merged[1]).toMatchObject({ id: 'p051', title: 'Saved title', status: '在读' })
    expect(merged[1]?.notePath).toBe(second.notePath)
    expect(mergeLoadedPaper(items, paper('p999'))).toBe(items)
  })

  it('updates saved patch fields, removes null optionals and resolves project keys without mutation', () => {
    const original = paper('p1')
    const snapshot = structuredClone(original)
    const patch: PropertyPatch = {
      title: 'Renamed',
      authors: ['Grace Hopper'],
      aliases: ['GH'],
      tags: ['new-tag'],
      year: null,
      venue: null,
      doi: null,
      projects: ['Research/Projects/robotics', 'papers/Reading List', 'Research/Projects/new'],
      status: '已读',
    }
    const next = paperAfterPatch(original, patch, catalog)
    expect(next).toMatchObject({
      title: 'Renamed',
      authors: ['Grace Hopper'],
      aliases: ['GH'],
      tags: ['new-tag'],
      status: '已读',
    })
    expect('year' in next).toBe(false)
    expect('venue' in next).toBe(false)
    expect('doi' in next).toBe(false)
    expect(next.projects).toEqual([
      { key: 'Research/Projects/robotics', title: '机器人学', managed: true },
      { key: 'papers/Reading List', title: 'Reading', managed: false },
      { key: 'Research/Projects/new', title: 'Research/Projects/new', managed: true },
    ])
    expect(original).toEqual(snapshot)
    expect(original.projects).toHaveLength(1)
  })

  it('applies accepted deltas locally, including status reset and tag/project idempotence', () => {
    const original = paper('p1', { lastPage: 7 })
    const snapshot = structuredClone(original)
    const deltas: PropertyDelta[] = [
      { op: 'set-status', status: '已读', expectedStatus: '待读', expectedLastPage: 7 },
      { op: 'add-tag', value: 'external' },
      { op: 'add-tag', value: 'ml' },
      { op: 'remove-tag', value: 'fixture' },
      {
        op: 'add-project',
        project: 'Research/Projects/agents',
      },
      { op: 'add-project', project: 'Research/Projects/robotics' },
      { op: 'remove-project', project: 'Research/Projects/missing' },
    ]
    const next = paperAfterDeltas(original, deltas, catalog)
    expect(next.status).toBe('已读')
    expect(next.lastPage).toBe(7)
    expect(next.tags).toEqual(['ml', 'external'])
    expect(next.projects).toEqual([
      { key: 'Research/Projects/agents', title: '智能体', managed: true },
      { key: 'Research/Projects/robotics', title: '机器人学', managed: true },
    ])
    expect(original).toEqual(snapshot)

    const reset = paperAfterDeltas(
      original,
      [
        {
          op: 'set-status',
          status: '待读',
          resetLastPage: true,
          expectedStatus: '在读',
          expectedLastPage: 7,
        },
      ],
      catalog,
    )
    expect(reset.status).toBe('待读')
    expect('lastPage' in reset).toBe(false)
  })

  it('prefers returned detail over local patch/delta fallbacks', () => {
    const original = paper('p1')
    const authoritative = detail('p1', { title: 'Server exact', tags: ['server'] })
    const merged = paperAfterMutation(
      original,
      { detail: authoritative, patch: { title: 'Draft guess' }, deltas: [] },
      catalog,
    )
    expect(merged.title).toBe('Server exact')
    expect(merged.tags).toEqual(['server'])
    expect(merged).toEqual(paperFromDetail(authoritative))
    expect(paperAfterMutation(original, { patch: { title: 'Fallback' } }).title).toBe('Fallback')
    expect(
      paperAfterMutation(original, {
        deltas: [{ op: 'add-tag', value: 'delta-only' }],
      }).tags,
    ).toContain('delta-only')
    expect(paperAfterMutation(original, {})).toBe(original)
  })
})

describe('L03 loaded-range selection and recovery helpers', () => {
  it('verifies only non-focused selected rows that were loaded before and vanished', () => {
    const previousItems = [paper('p120'), paper('p119'), paper('p101'), paper('p100')]
    const freshItems = [paper('p120'), paper('p119'), paper('p102'), paper('p100')]
    expect(
      droppedLoadedSelectedIds(
        {
          focusedId: 'p120',
          selectedIds: ['p120', 'p119', 'p101', 'p099'],
          anchorId: 'p120',
        },
        previousItems,
        freshItems,
      ),
    ).toEqual(['p101'])
    expect(
      droppedLoadedSelectedIds({ selectedIds: ['p101'] }, previousItems, previousItems),
    ).toEqual([])
  })

  it('drops only proven missing ids, keeps selection order and reports removed ids', () => {
    const selection = {
      focusedId: 'p120',
      selectedIds: ['p120', 'p119', 'p118'],
      anchorId: 'p120',
    }
    const removed = removeSelectedIds(selection, ['p118'])
    expect(removed.changed).toBe(true)
    expect(removed.selection).toEqual({
      focusedId: 'p120',
      selectedIds: ['p120', 'p119'],
      anchorId: 'p120',
    })
    expect(removed.notice).toMatchObject({ reason: 'not-matching', removedIds: ['p118'] })
    expect(removeSelectedIds(selection, ['p999'])).toEqual({ selection, changed: false })
    expect(removeSelectedIds(selection, []).changed).toBe(false)
  })

  it('recognizes only cursor-shaped validation errors as recoverable stale cursors', () => {
    expect(
      isStaleCursorError({ code: 'ERR_VALIDATION', message: '分页游标已失效，请回到第一页刷新' }),
    ).toBe(true)
    expect(
      isStaleCursorError({
        code: 'ERR_VALIDATION',
        message: '论文库已变化或分页游标不匹配，请从第一页重新加载',
      }),
    ).toBe(true)
    expect(isStaleCursorError({ code: 'ERR_VALIDATION', message: 'limit must be positive' })).toBe(
      false,
    )
    expect(isStaleCursorError({ code: 'ERR_INTERNAL', message: '分页游标已失效' })).toBe(false)
    expect(isStaleCursorError(new Error('分页游标已失效'))).toBe(false)
    expect(isStaleCursorError(null)).toBe(false)
  })

  it('detects a different vault root without false positives for Windows casing/separators', () => {
    expect(didLibraryRootChange(undefined, 'C:\\vault')).toBe(false)
    expect(didLibraryRootChange('', 'C:\\vault')).toBe(false)
    expect(didLibraryRootChange('C:\\vault', 'C:/VAULT/')).toBe(false)
    expect(didLibraryRootChange('C:\\vault', 'D:\\vault')).toBe(true)
    expect(didLibraryRootChange('/home/me/vault', '/home/me/vault/')).toBe(false)
    expect(didLibraryRootChange('/home/me/vault', '/home/me/Vault')).toBe(true)
  })

  it('keeps structured RPC failure codes so stale-cursor recovery can classify them', async () => {
    const structured = {
      rpc: {
        call: async () => ({
          ok: false,
          error: { code: 'ERR_VALIDATION', message: '分页游标已失效，请回到第一页刷新' },
        }),
      },
    } as unknown as ClientConnection
    await expect(callLibraryRpc(structured, 'library.query', {})).rejects.toMatchObject({
      name: 'ClientRpcError',
      code: 'ERR_VALIDATION',
      message: '分页游标已失效，请回到第一页刷新',
    })

    const rejected = {
      rpc: {
        call: async () => {
          throw { code: 'ERR_VALIDATION', message: '分页游标已过期' }
        },
      },
    } as unknown as ClientConnection
    await expect(callLibraryRpc(rejected, 'library.query', {})).rejects.toMatchObject({
      code: 'ERR_VALIDATION',
      message: '分页游标已过期',
    })

    const plain = {
      rpc: {
        call: async () => ({
          ok: false,
          error: { message: '普通失败' },
        }),
      },
    } as unknown as ClientConnection
    await expect(callLibraryRpc(plain, 'library.query', {})).rejects.toMatchObject({
      message: '普通失败',
    })
  })
})

describe('L03 S4 accepted batch local merge', () => {
  const markRead = [
    {
      op: 'set-status' as const,
      status: '已读' as const,
      expectedStatus: '待读' as const,
      expectedLastPage: 7,
    },
  ]

  it('only returns saved/unchanged items and chooses shared vs per-item deltas', () => {
    const shared = [{ op: 'add-tag' as const, value: 'accepted' }]
    const resultItems = [
      { id: 'p1', status: 'saved' as const },
      { id: 'p2', status: 'conflict' as const },
      { id: 'p3', status: 'failed' as const },
      { id: 'p4', status: 'skipped' as const },
      { id: 'p5', status: 'unchanged' as const },
    ]
    expect(acceptedBatchDeltas({ delta: shared }, resultItems)).toEqual([
      { id: 'p1', deltas: shared },
      { id: 'p5', deltas: shared },
    ])
    const perItem = [
      { id: 'p1', delta: markRead },
      { id: 'p2', delta: markRead },
      { id: 'p4', delta: markRead },
    ]
    expect(acceptedBatchDeltas({ delta: shared, itemDeltas: perItem }, resultItems)).toEqual([
      { id: 'p1', deltas: markRead },
    ])
    expect(
      acceptedBatchDeltas({ delta: shared }, [
        { id: 'p1', status: 'conflict' },
        { id: 'p2', status: 'failed' },
      ]),
    ).toEqual([])
    expect(acceptedBatchDeltas({ delta: [] }, [{ id: 'p1', status: 'saved' }])).toEqual([])
  })

  it('merges only server-accepted rows and never writes conflict/failed/skipped rows', () => {
    const p1 = paper('p1')
    const p2 = paper('p2')
    const p3 = paper('p3')
    const p4 = paper('p4')
    const other = paper('p9', { title: 'Untouched other page' })
    const items = [p1, p2, p3, p4, other]
    const result = mergeAcceptedBatchRows(
      items,
      [
        { id: 'p1', status: 'saved' },
        { id: 'p2', status: 'conflict' },
        { id: 'p3', status: 'failed' },
        { id: 'p4', status: 'unchanged' },
        { id: 'hidden', status: 'saved' },
      ],
      { delta: [{ op: 'add-tag', value: 'batch-ok' }] },
    )
    expect(result.items).not.toBe(items)
    expect(result.items.map((entry) => entry.id)).toEqual(['p1', 'p2', 'p3', 'p4', 'p9'])
    expect(result.items[0]?.tags).toEqual(['ml', 'fixture', 'batch-ok'])
    expect(result.items[1]).toBe(p2)
    expect(result.items[2]).toBe(p3)
    expect(result.items[3]?.tags).toEqual(['ml', 'fixture', 'batch-ok'])
    expect(result.items[4]).toBe(other)
    expect(p1.tags).toEqual(['ml', 'fixture'])
    expect(result.updates.map((update) => [update.id, update.paper !== undefined])).toEqual([
      ['p1', true],
      ['p4', true],
      ['hidden', false],
    ])
  })

  it('updates focused detail and D03 bases only for accepted delta fields', () => {
    const original = detail('p1')
    const before = structuredClone(original)
    const next = detailAfterAcceptedDeltas(
      original,
      [
        ...markRead,
        { op: 'add-tag', value: 'accepted' },
        { op: 'add-project', project: 'Research/Projects/robotics' },
      ],
      catalog,
    )
    expect(next.status).toBe('已读')
    expect(next.tags).toEqual(['ml', 'fixture', 'accepted'])
    expect(next.projects.map((project) => project.key)).toEqual([
      'Research/Projects/agents',
      'Research/Projects/robotics',
    ])
    expect(next.bases.status).toBe('已读')
    expect(next.bases.tags).toEqual(['ml', 'fixture', 'accepted'])
    expect(next.bases.projects).toEqual(['Research/Projects/agents', 'Research/Projects/robotics'])
    expect(next.summary).toEqual(original.summary)
    expect(next.highlights).toBe(original.highlights)
    expect(next.note).toBe(original.note)
    expect(next.related).toBe(original.related)
    expect(next.bases.title).toBe(original.bases.title)
    expect(original).toEqual(before)
  })

  it('carries accepted server titles (including title-only outcomes) and ignores rejected titles', () => {
    const shared = [{ op: 'add-tag' as const, value: 'title-case' }]
    expect(
      acceptedBatchDeltas({ delta: shared }, [
        { id: 'p1', status: 'saved', title: '服务器新标题' },
        { id: 'p2', status: 'conflict', title: '冲突标题不落地' },
        { id: 'p3', status: 'failed', title: '失败标题不落地' },
        { id: 'p4', status: 'skipped', title: '跳过标题不落地' },
        { id: 'p5', status: 'unchanged', title: '未改动服务器标题' },
      ]),
    ).toEqual([
      { id: 'p1', deltas: shared, title: '服务器新标题' },
      { id: 'p5', deltas: shared, title: '未改动服务器标题' },
    ])
    expect(
      acceptedBatchDeltas({}, [
        { id: 'p1', status: 'saved', title: '仅服务器标题' },
        { id: 'p2', status: 'failed', title: '拒绝' },
      ]),
    ).toEqual([{ id: 'p1', deltas: [], title: '仅服务器标题' }])
  })

  it('writes accepted server titles to loaded rows/detail/bases without touching rejected rows', () => {
    const p1 = paper('p1', { title: '旧本地标题' })
    const p2 = paper('p2', { title: '冲突旧标题' })
    const p3 = paper('p3', { title: '仅增量旧标题' })
    const result = mergeAcceptedBatchRows(
      [p1, p2, p3],
      [
        { id: 'p1', status: 'saved', title: '服务器优先标题' },
        { id: 'p2', status: 'conflict', title: '不能写入的标题' },
        { id: 'p3', status: 'unchanged', title: '仅标题更新' },
        { id: 'hidden', status: 'saved', title: '隐藏项标题' },
      ],
      { delta: [{ op: 'add-tag', value: 's4-title' }] },
    )
    expect(result.items.map((entry) => entry.title)).toEqual([
      '服务器优先标题',
      '冲突旧标题',
      '仅标题更新',
    ])
    expect(result.items[1]).toBe(p2)
    expect(result.items[0]?.tags).toEqual(['ml', 'fixture', 's4-title'])
    expect(result.items[2]?.tags).toEqual(['ml', 'fixture', 's4-title'])
    expect(p1.title).toBe('旧本地标题')
    expect(result.updates.map((entry) => [entry.id, entry.title, entry.paper?.title])).toEqual([
      ['p1', '服务器优先标题', '服务器优先标题'],
      ['p3', '仅标题更新', '仅标题更新'],
      ['hidden', '隐藏项标题', undefined],
    ])

    const original = detail('p1', {
      title: '旧详情标题',
      bases: { title: '旧基线标题', status: '待读' },
    })
    const next = detailAfterAcceptedDeltas(
      original,
      [...markRead, { op: 'add-tag', value: 's4-title' }],
      catalog,
      '服务器优先标题',
    )
    expect(next.title).toBe('服务器优先标题')
    expect(next.bases.title).toBe('服务器优先标题')
    expect(next.status).toBe('已读')
    expect(next.bases.status).toBe('已读')
    expect(next.bases.tags).toEqual(['ml', 'fixture', 's4-title'])
    expect(next.summary).toBe(original.summary)
    expect(original.title).toBe('旧详情标题')
    expect(original.bases.title).toBe('旧基线标题')

    const noTitle = detailAfterAcceptedDeltas(original, [], catalog)
    expect(noTitle.title).toBe('旧详情标题')
    expect(noTitle.bases.title).toBe('旧基线标题')
  })

  it('handles direct title-only row/detail merges with empty deltas and preserves rejected rows', () => {
    const loaded = paper('p1', { title: '旧行标题' })
    const rejected = paper('p2', { title: '冲突旧标题' })
    const merged = mergeAcceptedBatchRows(
      [loaded, rejected],
      [
        { id: 'p1', status: 'saved', title: '仅服务器标题' },
        { id: 'p2', status: 'conflict', title: '冲突拒绝标题' },
        { id: 'hidden', status: 'unchanged', title: '隐藏项标题' },
      ],
      {},
    )
    expect(merged.items.map((entry) => entry.title)).toEqual(['仅服务器标题', '冲突旧标题'])
    expect(merged.items[0]?.tags).toEqual(loaded.tags)
    expect(merged.items[1]).toBe(rejected)
    expect(merged.updates).toEqual([
      { id: 'p1', deltas: [], title: '仅服务器标题', paper: merged.items[0] },
      { id: 'hidden', deltas: [], title: '隐藏项标题' },
    ])
    expect(loaded.title).toBe('旧行标题')

    const original = detail('p1', {
      title: '旧详情标题',
      bases: { title: '旧基线标题', status: '待读' },
    })
    const titleOnly = detailAfterAcceptedDeltas(original, [], catalog, '仅服务器标题')
    expect(titleOnly.title).toBe('仅服务器标题')
    expect(titleOnly.bases).toEqual({ title: '仅服务器标题', status: '待读' })
    expect(titleOnly.status).toBe(original.status)
    expect(titleOnly.tags).toEqual(original.tags)
    expect(titleOnly.projects).toEqual(original.projects)
    expect(titleOnly.summary).toBe(original.summary)
    expect(original.title).toBe('旧详情标题')
  })
})
