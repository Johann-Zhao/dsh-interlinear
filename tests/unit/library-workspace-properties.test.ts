import { describe, expect, it } from 'vitest'
import {
  addProjectDelta,
  addTagDelta,
  batchDeltasFor,
  buildBatchRequest,
  buildDeltaRequest,
  buildPatchRequest,
  buildPropertyPatch,
  formatConflictValue,
  needsResetPagePrompt,
  normalizePropertyForm,
  normalizeTag,
  type PropertyFormValues,
  parseLineList,
  parseYearInput,
  planPropertySave,
  planStatusChange,
  propertyFormFromDetail,
  propertyValueForClipboard,
  quickStatusDelta,
  removeProjectDelta,
  sameFormValues,
  samePropertyValue,
  summarizeUpdateResult,
} from '../../src/client/library/properties'
import {
  applyFocusOutcome,
  clickSelection,
  createSelection,
  emptySelection,
  focusPaperFromDetail,
  isMultiSelected,
  type LibrarySelection,
  moveSelection,
  resolveInitialFocus,
  singleSelection,
} from '../../src/client/library/selection'
import { createLibrarySession, librarySessionStore } from '../../src/client/library/store'
import type { ClientConnection } from '../../src/shared/rpc'
import type { WorkspaceDetail, WorkspacePaper } from '../../src/shared/workspace'

function paper(overrides: Partial<WorkspacePaper> = {}): WorkspacePaper {
  return {
    id: 'p1',
    title: 'Old Title',
    authors: ['Ada Lovelace'],
    year: 2024,
    venue: 'Nature',
    doi: '10.1/x',
    aliases: ['Old alias'],
    tags: ['agents'],
    projects: [{ key: 'Research/Projects/A', title: 'A', managed: true }],
    status: '在读',
    lastPage: 5,
    pageCount: 13,
    summaryState: 'none',
    hasSummary: false,
    highlightCount: 0,
    notePath: 'C:\\Vault\\Research\\Papers\\p1\\p1.md',
    noteRelativePath: 'Research/Papers/p1/p1.md',
    pdfAvailable: true,
    pdfRelativePath: 'Research/Papers/p1/p1.pdf',
    incompatibleFields: [],
    issues: [],
    ...overrides,
  }
}

function detail(overrides: Partial<WorkspaceDetail> = {}): WorkspaceDetail {
  const base = paper(overrides)
  return {
    ...base,
    summary: { state: 'none', hasContent: false, markdown: '' },
    highlights: [],
    note: { hasMyNotesSection: false },
    related: [],
    bases: {
      title: base.title,
      aliases: base.aliases,
      authors: base.authors,
      year: base.year ?? null,
      venue: base.venue ?? null,
      doi: base.doi ?? null,
      tags: base.tags,
      projects: base.projects.map((project) => project.key),
      status: base.status,
    },
    ...overrides,
  }
}

function formOf(overrides: Partial<PropertyFormValues> = {}): PropertyFormValues {
  return { ...propertyFormFromDetail(detail()), ...overrides }
}

describe('property form parsing', () => {
  it('builds one-per-line textareas and nullable scalar fields from a detail', () => {
    const form = propertyFormFromDetail(detail())
    expect(form).toEqual({
      title: 'Old Title',
      aliases: 'Old alias',
      authors: 'Ada Lovelace',
      year: '2024',
      venue: 'Nature',
      doi: '10.1/x',
      tags: 'agents',
      projects: ['Research/Projects/A'],
      status: '在读',
    })
    const sparse = propertyFormFromDetail(
      detail({
        aliases: ['a', 'b'],
        authors: [],
        year: undefined,
        venue: undefined,
        doi: undefined,
        tags: [],
        projects: [],
      }),
    )
    expect(sparse.aliases).toBe('a\nb')
    expect(sparse.authors).toBe('')
    expect(sparse.year).toBe('')
    expect(sparse.venue).toBe('')
    expect(sparse.doi).toBe('')
    expect(sparse.tags).toBe('')
    expect(sparse.projects).toEqual([])
    expect(sameFormValues(form, propertyFormFromDetail(detail()))).toBe(true)
    expect(sameFormValues(form, { ...form, title: 'Changed' })).toBe(false)
  })

  it('splits one-per-line arrays, trims, drops blanks/duplicates and strips tag hashes', () => {
    expect(parseLineList(' Ada \n\n Bob \r\nAda\n  ')).toEqual(['Ada', 'Bob'])
    expect(parseLineList('#agents\nml\n##agents', { stripLeadingHash: true })).toEqual([
      'agents',
      'ml',
    ])
    expect(parseLineList('', { stripLeadingHash: true })).toEqual([])
    expect(normalizeTag('  ##agents ')).toBe('agents')
  })

  it('parses years strictly and turns empty strings into null', () => {
    expect(parseYearInput('')).toEqual({ ok: true, value: null })
    expect(parseYearInput('  ')).toEqual({ ok: true, value: null })
    expect(parseYearInput(' 2024 ')).toEqual({ ok: true, value: 2024 })
    for (const invalid of ['24', '2024.5', 'abc', '0999', '2201', '2024年']) {
      expect(parseYearInput(invalid).ok).toBe(false)
    }
  })

  it('validates and normalises the whole form; empty optional strings become null', () => {
    const normalized = normalizePropertyForm(
      formOf({
        title: '  New  ',
        aliases: ' a \n\n b\nb',
        authors: '',
        year: '',
        venue: '  ',
        doi: ' ',
        tags: '#agents\n\nml',
        projects: [' k1 ', 'k1'],
      }),
    )
    expect(normalized).toEqual({
      ok: true,
      values: {
        title: 'New',
        aliases: ['a', 'b'],
        authors: [],
        year: null,
        venue: null,
        doi: null,
        tags: ['agents', 'ml'],
        projects: ['k1'],
        status: '在读',
      },
    })
    const bad = normalizePropertyForm(formOf({ title: '   ', year: '20245' }))
    expect(bad.ok).toBe(false)
    if (!bad.ok) {
      expect(bad.errors.title).toBeTruthy()
      expect(bad.errors.year).toBeTruthy()
    }
  })
})

describe('dirty-field patches carry their captured bases', () => {
  it('submits only changed fields, each with base from the captured detail', () => {
    const current = detail()
    const base = { ...current.bases }
    const form = propertyFormFromDetail(current)
    expect(buildPropertyPatch({ detail: current, base, form })).toEqual({
      ok: true,
      changed: false,
      fields: [],
    })

    const edited = {
      ...form,
      title: '  New Title ',
      authors: 'Ada Lovelace\nGrace Hopper',
      year: '',
      venue: '   ',
      tags: '##agents\nnew-tag',
    }
    const built = buildPropertyPatch({ detail: current, base, form: edited })
    expect(built.ok).toBe(true)
    if (!built.ok || !built.changed) throw new Error('expected changes')
    expect(built.fields).toEqual(['title', 'authors', 'year', 'venue', 'tags'])
    expect(built.patch).toEqual({
      title: 'New Title',
      authors: ['Ada Lovelace', 'Grace Hopper'],
      year: null,
      venue: null,
      tags: ['agents', 'new-tag'],
    })
    expect(built.base).toEqual({
      title: 'Old Title',
      authors: ['Ada Lovelace'],
      year: 2024,
      venue: 'Nature',
      tags: ['agents'],
    })
    expect(built.patch.doi).toBeUndefined()
    expect(built.patch.status).toBeUndefined()
    expect(built.patch.aliases).toBeUndefined()
    expect(built.base.doi).toBeUndefined()
    expect(base.title).toBe('Old Title')
  })

  it('never sends incompatible fields and can skip fields handled by a delta', () => {
    const current = detail({ incompatibleFields: ['year', 'authors', 'projects'] })
    const form = formOf({ year: '1999', authors: 'Changed', title: 'New', status: '已读' })
    const withoutSkip = buildPropertyPatch({
      detail: current,
      base: current.bases,
      form: { ...form, projects: ['Research/Projects/B'] },
    })
    expect(withoutSkip.ok).toBe(true)
    if (!withoutSkip.ok || !withoutSkip.changed) throw new Error('expected title/status only')
    expect(withoutSkip.fields).toEqual(['title', 'status'])
    expect(withoutSkip.patch).toEqual({ title: 'New', status: '已读' })
    const skipped = buildPropertyPatch({
      detail: current,
      base: current.bases,
      form,
      skip: ['status'],
    })
    expect(skipped.ok).toBe(true)
    if (!skipped.ok || !skipped.changed) throw new Error('expected title only')
    expect(skipped.fields).toEqual(['title'])
    expect(skipped.patch).toEqual({ title: 'New' })
    expect(skipped.base).toEqual({ title: 'Old Title' })
  })

  it('returns validation errors before building anything', () => {
    const result = buildPropertyPatch({
      detail: detail(),
      base: detail().bases,
      form: formOf({ title: ' ', year: '20x4' }),
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.errors.title).toBeTruthy()
      expect(result.errors.year).toBeTruthy()
    }
    expect(samePropertyValue(['a'], ['a'])).toBe(true)
    expect(samePropertyValue(['a'], ['b'])).toBe(false)
    expect(samePropertyValue(null, undefined)).toBe(false)
  })

  it('builds patch and delta requests without mixing them', () => {
    expect(buildPatchRequest('p1', { title: 'X' }, { title: 'Old' })).toEqual({
      id: 'p1',
      patch: { title: 'X' },
      base: { title: 'Old' },
    })
    const delta = [
      {
        op: 'set-status' as const,
        status: '已读' as const,
        expectedStatus: '在读' as const,
        expectedLastPage: 5,
      },
    ]
    expect(buildDeltaRequest('p1', delta)).toEqual({
      id: 'p1',
      delta,
    })
  })

  it('copies explicit selection ids/tokens and both D02 batch delta shapes', () => {
    const selection = { token: 'token-1', criteriaHash: 'a'.repeat(32), ids: ['p1', 'p2'] }
    const addTag = [{ op: 'add-tag' as const, value: 'agents' }]
    const shared = buildBatchRequest(selection, { delta: addTag })
    selection.ids.push('p3')
    addTag.push({ op: 'add-tag', value: 'later' })
    expect(shared).toEqual({
      selection: { token: 'token-1', criteriaHash: 'a'.repeat(32), ids: ['p1', 'p2'] },
      delta: [{ op: 'add-tag', value: 'agents' }],
    })
    expect('itemDeltas' in shared).toBe(false)

    const perItem = [
      {
        id: 'p1',
        delta: [
          {
            op: 'set-status' as const,
            status: '已读' as const,
            expectedStatus: '待读' as const,
            expectedLastPage: null,
          },
        ],
      },
      {
        id: 'p2',
        delta: [
          {
            op: 'set-status' as const,
            status: '已读' as const,
            expectedStatus: '在读' as const,
            expectedLastPage: 3,
          },
        ],
      },
    ]
    const markRead = buildBatchRequest(
      { token: 'token-2', criteriaHash: 'b'.repeat(32), ids: ['p1', 'p2'] },
      { itemDeltas: perItem },
    )
    ;(perItem[0]!.delta as Array<Record<string, unknown>>).push({
      op: 'set-status',
      status: '待读',
      expectedStatus: '已读',
      expectedLastPage: 4,
    })
    expect(markRead).toEqual({
      selection: { token: 'token-2', criteriaHash: 'b'.repeat(32), ids: ['p1', 'p2'] },
      itemDeltas: [
        {
          id: 'p1',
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
          id: 'p2',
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
    expect('delta' in markRead).toBe(false)
  })
})

describe('待读 reset confirmation and property save plan', () => {
  it('plans quick status changes and only sets resetLastPage after an explicit reset choice', () => {
    expect(planStatusChange('在读', '在读', 5)).toEqual({ kind: 'unchanged' })
    expect(planStatusChange('已读', '在读', 5)).toEqual({
      kind: 'apply',
      delta: [{ op: 'set-status', status: '已读', expectedStatus: '在读', expectedLastPage: 5 }],
    })
    expect(planStatusChange('待读', '在读', 1)).toEqual({
      kind: 'apply',
      delta: [{ op: 'set-status', status: '待读', expectedStatus: '在读', expectedLastPage: 1 }],
    })
    expect(planStatusChange('待读', '在读', undefined)).toEqual({
      kind: 'apply',
      delta: [{ op: 'set-status', status: '待读', expectedStatus: '在读', expectedLastPage: null }],
    })
    expect(planStatusChange('待读', '在读', 5)).toEqual({
      kind: 'confirm-reset',
      delta: [{ op: 'set-status', status: '待读', expectedStatus: '在读', expectedLastPage: 5 }],
    })
    expect(planStatusChange('待读', '已读', 2)).toEqual({
      kind: 'confirm-reset',
      delta: [{ op: 'set-status', status: '待读', expectedStatus: '已读', expectedLastPage: 2 }],
    })
    expect(
      quickStatusDelta('待读', {
        resetLastPage: true,
        baseline: { status: '在读', lastPage: 5 },
      }),
    ).toEqual([
      {
        op: 'set-status',
        status: '待读',
        resetLastPage: true,
        expectedStatus: '在读',
        expectedLastPage: 5,
      },
    ])
    expect(quickStatusDelta('待读', { baseline: { status: '在读', lastPage: null } })).toEqual([
      { op: 'set-status', status: '待读', expectedStatus: '在读', expectedLastPage: null },
    ])
    expect(
      quickStatusDelta('在读', {
        resetLastPage: true,
        baseline: { status: '已读', lastPage: 2 },
      }),
    ).toEqual([{ op: 'set-status', status: '在读', expectedStatus: '已读', expectedLastPage: 2 }])
    expect(needsResetPagePrompt('待读', 2)).toBe(true)
    expect(needsResetPagePrompt('待读', 1)).toBe(false)
    expect(needsResetPagePrompt('待读', undefined)).toBe(false)
    expect(needsResetPagePrompt('已读', 8)).toBe(false)
  })

  it('asks before saving a status reset and keeps other changed fields for after the delta', () => {
    const current = detail()
    const plan = planPropertySave(
      current,
      current.bases,
      formOf({ status: '待读', title: 'New Title' }),
    )
    expect(plan.kind).toBe('ask-reset')
    if (plan.kind !== 'ask-reset') throw new Error('expected ask-reset')
    expect(plan.statusDelta).toEqual([
      { op: 'set-status', status: '待读', expectedStatus: '在读', expectedLastPage: 5 },
    ])
    expect(plan.statusBaseline).toEqual({ status: '在读', lastPage: 5 })
    expect(plan.patch).toEqual({ title: 'New Title' })
    expect(plan.base).toEqual({ title: 'Old Title' })
    expect(plan.fields).toEqual(['title'])
    const onlyStatus = planPropertySave(current, current.bases, formOf({ status: '待读' }))
    expect(onlyStatus).toMatchObject({
      kind: 'ask-reset',
      statusDelta: [
        { op: 'set-status', status: '待读', expectedStatus: '在读', expectedLastPage: 5 },
      ],
      statusBaseline: { status: '在读', lastPage: 5 },
    })
    expect(onlyStatus.kind === 'ask-reset' ? onlyStatus.patch : 'unexpected').toBeUndefined()
  })

  it('uses a normal patch when no reset is required, and reports invalid/unchanged drafts', () => {
    const current = detail({ lastPage: 1 })
    const plan = planPropertySave(current, current.bases, formOf({ status: '待读' }))
    expect(plan).toEqual({
      kind: 'patch',
      patch: { status: '待读' },
      base: { status: '在读' },
      fields: ['status'],
    })
    expect(planPropertySave(detail(), detail().bases, formOf())).toEqual({ kind: 'unchanged' })
    expect(planPropertySave(detail(), detail().bases, formOf({ title: '' })).kind).toBe('invalid')
    const cleared = planPropertySave(
      detail({ lastPage: undefined }),
      detail({ lastPage: undefined }).bases,
      formOf({ status: '待读' }),
    )
    expect(cleared).toMatchObject({
      kind: 'patch',
      patch: { status: '待读' },
      base: { status: '在读' },
    })
  })

  it('formats conflicts and clipboard values without turning null into text', () => {
    expect(formatConflictValue('title', 'Current')).toBe('Current')
    expect(formatConflictValue('title', '')).toBe('（空）')
    expect(formatConflictValue('year', null)).toBe('（空）')
    expect(formatConflictValue('authors', ['Ada', 'Grace'])).toBe('Ada、Grace')
    expect(formatConflictValue('tags', ['a', 'b'])).toBe('a、b')
    expect(formatConflictValue('projects', ['Research/Projects/A', 'Research/Projects/B'])).toBe(
      'Research/Projects/A\nResearch/Projects/B',
    )
    expect(propertyValueForClipboard('title', 'Draft Title')).toBe('Draft Title')
    expect(propertyValueForClipboard('authors', ['Ada', 'Grace'])).toBe('Ada\nGrace')
    expect(propertyValueForClipboard('year', null)).toBe('')
    expect(propertyValueForClipboard('tags', [])).toBe('')
    expect(propertyValueForClipboard('year', 2024)).toBe('2024')
  })
})

describe('quick deltas and batch operations', () => {
  it('builds single-purpose deltas and rejects empty values', () => {
    expect(addProjectDelta(' Research/Projects/A ')).toEqual([
      { op: 'add-project', project: 'Research/Projects/A' },
    ])
    expect(removeProjectDelta('Research/Projects/A')).toEqual([
      { op: 'remove-project', project: 'Research/Projects/A' },
    ])
    expect(addProjectDelta(' ')).toEqual([])
    expect(addTagDelta(' ##agents ')).toEqual([{ op: 'add-tag', value: 'agents' }])
    expect(addTagDelta('#')).toEqual([])
    expect(batchDeltasFor({ kind: 'add-project', project: 'Research/Projects/A' })).toEqual([
      { op: 'add-project', project: 'Research/Projects/A' },
    ])
    expect(batchDeltasFor({ kind: 'add-tag', tag: '#agents' })).toEqual([
      { op: 'add-tag', value: 'agents' },
    ])
    expect(batchDeltasFor({ kind: 'add-tag', tag: '  ' })).toBeUndefined()
    expect(batchDeltasFor({ kind: 'mark-read' })).toBeUndefined()
    expect(batchDeltasFor({ kind: 'mark-read' }, { status: '在读', lastPage: 5 })).toEqual([
      { op: 'set-status', status: '已读', expectedStatus: '在读', expectedLastPage: 5 },
    ])
    expect(batchDeltasFor({ kind: 'mark-read' }, { status: '待读', lastPage: null })).toEqual([
      { op: 'set-status', status: '已读', expectedStatus: '待读', expectedLastPage: null },
    ])
  })

  it('summarises per-item outcomes, including conflicts and failures', () => {
    const texts = { saved: '已追加课题', unchanged: '已包含该课题，无需更改' }
    expect(summarizeUpdateResult({ status: 'saved' }, texts)).toEqual({
      ok: true,
      message: '已追加课题',
    })
    expect(summarizeUpdateResult({ status: 'unchanged' }, texts)).toEqual({
      ok: true,
      message: '已包含该课题，无需更改',
    })
    expect(summarizeUpdateResult({ status: 'conflict' }, texts)).toEqual({
      ok: false,
      message: '与当前内容冲突，未写入',
    })
  })
})

describe('selection reducer', () => {
  const ids = ['a', 'b', 'c', 'd']
  it('plain click selects one row; Ctrl toggles; Shift selects a range; Ctrl+Shift adds it', () => {
    const initial = createSelection('a')
    expect(clickSelection(initial, 'c', ids)).toEqual({
      focusedId: 'c',
      selectedIds: ['c'],
      anchorId: 'c',
    })
    const toggled = clickSelection(initial, 'c', ids, { toggle: true })
    expect(toggled).toEqual({ focusedId: 'c', selectedIds: ['a', 'c'], anchorId: 'a' })
    expect(isMultiSelected(toggled)).toBe(true)
    const removedFocused = clickSelection(toggled, 'c', ids, { toggle: true })
    expect(removedFocused).toEqual({ focusedId: 'a', selectedIds: ['a'], anchorId: 'a' })
    expect(clickSelection(singleSelection('a'), 'a', ids, { toggle: true })).toEqual(
      emptySelection(),
    )
    const ranged = clickSelection(singleSelection('b'), 'd', ids, { range: true })
    expect(ranged).toEqual({ focusedId: 'd', selectedIds: ['b', 'c', 'd'], anchorId: 'b' })
    const extended = clickSelection(ranged, 'a', ids, { range: true, toggle: true })
    expect(extended).toEqual({ focusedId: 'a', selectedIds: ['a', 'b', 'c', 'd'], anchorId: 'b' })
    expect(clickSelection(initial, 'c', ids, { range: true })).toEqual({
      focusedId: 'c',
      selectedIds: ['a', 'b', 'c'],
      anchorId: 'a',
    })
  })

  it('moves focus with arrow keys and extends the selection with Shift', () => {
    expect(moveSelection(createSelection('b'), ids, 1)).toEqual(singleSelection('c'))
    expect(moveSelection(createSelection('b'), ids, -1)).toEqual(singleSelection('a'))
    expect(moveSelection(createSelection('a'), ids, -1)).toEqual(singleSelection('a'))
    expect(moveSelection(createSelection('d'), ids, 1)).toEqual(singleSelection('d'))
    expect(moveSelection(emptySelection(), ids, 1)).toEqual(singleSelection('a'))
    expect(moveSelection(emptySelection(), ids, -1)).toEqual(singleSelection('d'))
    const extended = moveSelection(createSelection('b'), ids, 1, true)
    expect(extended).toEqual({ focusedId: 'c', selectedIds: ['b', 'c'], anchorId: 'b' })
    const extendedTwice = moveSelection(extended, ids, 1, true)
    expect(extendedTwice).toEqual({ focusedId: 'd', selectedIds: ['b', 'c', 'd'], anchorId: 'b' })
    expect(moveSelection(createSelection('a'), [], 1)).toEqual(emptySelection())
  })

  it('applies server focus outcomes: filtered/missing selects neighbor or clears with a notice', () => {
    const selection: LibrarySelection = { focusedId: 'a', selectedIds: ['a', 'b'], anchorId: 'a' }
    expect(applyFocusOutcome(selection, { matched: true })).toEqual({ selection })
    const neighbor = applyFocusOutcome(
      selection,
      { matched: false, reason: 'filtered-out', neighborId: 'z' },
      [{ id: 'a' }],
    )
    expect(neighbor.selection).toEqual(singleSelection('z'))
    expect(neighbor.notice?.reason).toBe('filtered-out')
    expect(neighbor.notice?.message).toContain('移出当前筛选')
    expect(neighbor.notice?.previousId).toBe('a')
    expect(neighbor.notice?.neighborId).toBe('z')
    const missing = applyFocusOutcome(singleSelection('a'), {
      matched: false,
      reason: 'missing',
      neighborId: 'b',
    })
    expect(missing.selection).toEqual(singleSelection('b'))
    expect(missing.notice?.message).toContain('不在当前论文库')
    const none = applyFocusOutcome(singleSelection('a'), { matched: false, reason: 'filtered-out' })
    expect(none.selection).toEqual(emptySelection())
    expect(none.notice?.message).toContain('没有可改选')
    expect(applyFocusOutcome(selection, undefined)).toEqual({ selection })
  })

  it('restores last viewed only when the server says it still matches, else first row', () => {
    const items = [{ id: 'first' }, { id: 'last' }]
    expect(resolveInitialFocus('last', items, { matched: true })).toBe('last')
    expect(resolveInitialFocus('last', items, { matched: false, neighborId: 'x' })).toBe('first')
    expect(resolveInitialFocus('last', items)).toBe('last')
    expect(resolveInitialFocus('gone', items)).toBe('first')
    expect(resolveInitialFocus(undefined, items)).toBe('first')
    expect(resolveInitialFocus('last', [])).toBeUndefined()
    expect(focusPaperFromDetail(createSelection('a'), 'z')).toEqual(singleSelection('z'))
  })
})

describe('in-memory session store', () => {
  it('reuses a session per connection and keeps state across unmount-like calls', () => {
    const first: ClientConnection = { rpc: { call: async () => ({ ok: true, value: null }) } }
    const second: ClientConnection = { rpc: { call: async () => ({ ok: true, value: null }) } }
    const session = librarySessionStore.get(first)
    session.query = { ...session.query, q: 'robot', draftQ: 'robot', statuses: ['在读'] }
    session.scrollTop = 320
    session.selection = singleSelection('p1')
    session.tab = 'highlights'
    session.items = [paper()]
    session.lastViewedId = 'p1'
    expect(librarySessionStore.get(first)).toBe(session)
    expect(librarySessionStore.get(first).query.q).toBe('robot')
    expect(librarySessionStore.get(first).scrollTop).toBe(320)
    expect(librarySessionStore.get(first).selection.focusedId).toBe('p1')
    expect(librarySessionStore.get(first).tab).toBe('highlights')
    expect(librarySessionStore.get(second)).not.toBe(session)
    expect(librarySessionStore.get(second).query.q).toBe('')
    expect(librarySessionStore.get(undefined)).toBe(librarySessionStore.get(undefined))
    librarySessionStore.clear(first)
    expect(librarySessionStore.get(first)).not.toBe(session)
    expect(createLibrarySession().query).toMatchObject({ q: '', sort: 'added', order: 'desc' })
  })
})
