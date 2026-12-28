/**
 * Pure query state and facet helpers for the Obsidian-backed library workspace.
 *
 * The server owns filtering, sorting and pagination. This module only keeps a
 * canonical description of what the user asked for so the UI can submit it,
 * reset a cursor when the question changes, and read counts from `facets`
 * instead of counting the currently returned page.
 */
import type { ReadingStatus } from '../../shared/vault.js'
import type {
  WorkspaceFacets,
  WorkspaceFlag,
  WorkspacePageResult,
  WorkspacePaper,
  WorkspaceQuery,
  WorkspaceSort,
} from '../../shared/workspace.js'

/** Server default and the page size used for both the first and later pages. */
export const LIBRARY_PAGE_SIZE = 50

export type LibrarySort = Exclude<WorkspaceSort, 'status'>
export const LIBRARY_SORTS: readonly LibrarySort[] = [
  'added',
  'lastRead',
  'year',
  'highlights',
  'title',
]
export const READING_STATUSES: readonly ReadingStatus[] = ['待读', '在读', '已读']
export const WORKSPACE_FLAGS: readonly WorkspaceFlag[] = [
  'with-highlights',
  'with-summary',
  'needs-info',
]

export interface LibraryQueryState {
  /** Text currently in the search box. It is never sent until submitted. */
  draftQ: string
  /** Last submitted search text. */
  q: string
  statuses: ReadingStatus[]
  tags: string[]
  projects: string[]
  flags: WorkspaceFlag[]
  sort: LibrarySort
  order: 'asc' | 'desc'
  /** Opaque cursor for the next page of exactly the committed query. */
  cursor?: string
}

export interface WorklistCounts {
  all: number
  reading: number
  pending: number
  read: number
  withHighlights: number
  withSummary: number
  needsInfo: number
}

export function createDefaultQueryState(): LibraryQueryState {
  return {
    draftQ: '',
    q: '',
    statuses: [],
    tags: [],
    projects: [],
    flags: [],
    sort: 'added',
    order: 'desc',
  }
}

export function cloneQueryState(state: LibraryQueryState): LibraryQueryState {
  return {
    ...state,
    statuses: [...state.statuses],
    tags: [...state.tags],
    projects: [...state.projects],
    flags: [...state.flags],
  }
}

export function normalizeSearch(value: string): string {
  return value.trim().slice(0, 200)
}

export function isLibrarySort(value: unknown): value is LibrarySort {
  return typeof value === 'string' && (LIBRARY_SORTS as readonly string[]).includes(value)
}

function toggleOrdered<T extends string>(
  current: readonly T[],
  value: T,
  universe: readonly T[],
): T[] {
  const present = current.includes(value)
  const next = present ? current.filter((item) => item !== value) : [...current, value]
  const known = universe.filter((item) => next.includes(item))
  const extra = next.filter((item) => !universe.includes(item))
  return [...known, ...extra]
}

function uniqueStrings(values: readonly string[]): string[] {
  const out: string[] = []
  for (const value of values) {
    if (!out.includes(value)) out.push(value)
  }
  return out
}

/** The committed query without cursor/focus hints, in a canonical shape. */
export function effectiveQuery(state: LibraryQueryState): WorkspaceQuery {
  const q = normalizeSearch(state.q)
  const statuses = READING_STATUSES.filter((item) => state.statuses.includes(item))
  const tags = uniqueStrings(state.tags)
  const projects = uniqueStrings(state.projects)
  const flags = WORKSPACE_FLAGS.filter((item) => state.flags.includes(item))
  return {
    ...(q.length > 0 ? { q } : {}),
    ...(statuses.length > 0 ? { statuses } : {}),
    ...(tags.length > 0 ? { tags } : {}),
    ...(projects.length > 0 ? { projects } : {}),
    ...(flags.length > 0 ? { flags } : {}),
    sort: state.sort,
    order: state.order,
  }
}

export interface WorkspaceQueryOptions {
  /** Only pass the opaque cursor returned for this exact query. */
  cursor?: string
  /** Ask the server whether the previous selection still matches. */
  focusId?: string
  limit?: number
  /** D02: per-client view id used by the Host to invalidate old membership scopes. */
  scopeViewId?: string
}

export function toWorkspaceQuery(
  state: LibraryQueryState,
  options: WorkspaceQueryOptions = {},
): WorkspaceQuery {
  const query = effectiveQuery(state)
  const limit =
    typeof options.limit === 'number' && Number.isFinite(options.limit) && options.limit > 0
      ? Math.trunc(options.limit)
      : LIBRARY_PAGE_SIZE
  return {
    ...query,
    limit,
    ...(typeof options.cursor === 'string' && options.cursor.length > 0
      ? { cursor: options.cursor }
      : {}),
    ...(typeof options.focusId === 'string' && options.focusId.length > 0
      ? { focusId: options.focusId }
      : {}),
    ...(typeof options.scopeViewId === 'string' && options.scopeViewId.length > 0
      ? { scopeViewId: options.scopeViewId }
      : {}),
  }
}

/** Normalised membership criteria: only these decide which papers belong to a query. */
function membershipCriteria(
  query: Pick<WorkspaceQuery, 'q' | 'statuses' | 'tags' | 'projects' | 'flags'>,
): {
  q: string
  statuses: ReadingStatus[]
  tags: string[]
  projects: string[]
  flags: WorkspaceFlag[]
} {
  return {
    q: normalizeSearch(query.q ?? ''),
    statuses: READING_STATUSES.filter((item) => query.statuses?.includes(item)),
    tags: uniqueStrings(query.tags ?? [])
      .slice()
      .sort(),
    projects: uniqueStrings(query.projects ?? [])
      .slice()
      .sort(),
    flags: WORKSPACE_FLAGS.filter((item) => query.flags?.includes(item)),
  }
}

/**
 * Immutable identity of the papers a query can contain.
 *
 * Sort, direction, cursor, limit and focus hints describe how an answer is
 * fetched or ordered, never who belongs to it, so they are intentionally
 * absent. A selection may only survive a committed query while this key is
 * unchanged; the library itself is isolated by the per-connection session.
 */
export function queryScopeKey(
  query: Pick<WorkspaceQuery, 'q' | 'statuses' | 'tags' | 'projects' | 'flags'>,
): string {
  return JSON.stringify(membershipCriteria(query))
}

/** Membership scope of the committed query; the unsubmitted draft never participates. */
export function selectionScopeKey(state: LibraryQueryState): string {
  return queryScopeKey(effectiveQuery(state))
}

/**
 * Stable identity of the question being asked. Cursor, limit and focus hints
 * are intentionally absent: they describe how one answer is fetched, not what
 * was asked. Sorting and direction are included because they invalidate
 * cursors, unlike the narrower {@link selectionScopeKey}.
 */
export function queryKey(query: WorkspaceQuery): string {
  return JSON.stringify({
    ...membershipCriteria(query),
    sort: query.sort ?? 'added',
    order: query.order ?? 'desc',
  })
}

export function queryStateKey(state: LibraryQueryState): string {
  return queryKey(effectiveQuery(state))
}

export function setSearchDraft(state: LibraryQueryState, draftQ: string): LibraryQueryState {
  if (state.draftQ === draftQ) return state
  return { ...state, draftQ }
}

/** Commit the search box text. The draft itself never affects the query. */
export function commitSearch(
  state: LibraryQueryState,
  draftQ: string = state.draftQ,
): LibraryQueryState {
  return { ...state, draftQ, q: normalizeSearch(draftQ), cursor: undefined }
}

export function toggleStatusFilter(
  state: LibraryQueryState,
  status: ReadingStatus,
): LibraryQueryState {
  return {
    ...state,
    statuses: toggleOrdered(state.statuses, status, READING_STATUSES),
    cursor: undefined,
  }
}

export function toggleFlagFilter(state: LibraryQueryState, flag: WorkspaceFlag): LibraryQueryState {
  return {
    ...state,
    flags: toggleOrdered(state.flags, flag, WORKSPACE_FLAGS),
    cursor: undefined,
  }
}

export function toggleTagFilter(state: LibraryQueryState, tag: string): LibraryQueryState {
  const value = tag.trim().replace(/^#+/, '')
  if (value.length === 0) return state
  return {
    ...state,
    tags: toggleOrdered(state.tags, value, uniqueStrings(state.tags).slice().sort()),
    cursor: undefined,
  }
}

export function toggleProjectFilter(
  state: LibraryQueryState,
  projectKey: string,
): LibraryQueryState {
  if (projectKey.length === 0) return state
  return {
    ...state,
    projects: toggleOrdered(
      state.projects,
      projectKey,
      uniqueStrings(state.projects).slice().sort(),
    ),
    cursor: undefined,
  }
}

/** "全部" clears only the worklist dimensions; search/tags/projects survive. */
export function clearWorklistFilters(state: LibraryQueryState): LibraryQueryState {
  return { ...state, statuses: [], flags: [], cursor: undefined }
}

/** "清除条件" / "清除筛选" resets every criterion but keeps sort/order. */
export function clearAllCriteria(state: LibraryQueryState): LibraryQueryState {
  return {
    ...state,
    draftQ: '',
    q: '',
    statuses: [],
    tags: [],
    projects: [],
    flags: [],
    cursor: undefined,
  }
}

export function setLibrarySort(state: LibraryQueryState, sort: LibrarySort): LibraryQueryState {
  if (!isLibrarySort(sort) || state.sort === sort) return state
  return { ...state, sort, cursor: undefined }
}

export function setLibraryOrder(
  state: LibraryQueryState,
  order: 'asc' | 'desc',
): LibraryQueryState {
  if (state.order === order) return state
  return { ...state, order, cursor: undefined }
}

export function toggleLibraryOrder(state: LibraryQueryState): LibraryQueryState {
  return setLibraryOrder(state, state.order === 'asc' ? 'desc' : 'asc')
}

export function setQueryCursor(
  state: LibraryQueryState,
  cursor: string | undefined,
): LibraryQueryState {
  const next = typeof cursor === 'string' && cursor.length > 0 ? cursor : undefined
  if (state.cursor === next) return state
  return { ...state, cursor: next }
}

export function resetQueryCursor(state: LibraryQueryState): LibraryQueryState {
  return state.cursor === undefined ? state : { ...state, cursor: undefined }
}

export function hasActiveCriteria(criteria: {
  q?: string
  statuses?: readonly ReadingStatus[]
  tags?: readonly string[]
  projects?: readonly string[]
  flags?: readonly WorkspaceFlag[]
}): boolean {
  return countActiveCriteria(criteria) > 0
}

/** Number of selected criteria values (used for compact chip labels). */
export function countActiveCriteria(criteria: {
  q?: string
  statuses?: readonly ReadingStatus[]
  tags?: readonly string[]
  projects?: readonly string[]
  flags?: readonly WorkspaceFlag[]
}): number {
  return (
    (normalizeSearch(criteria.q ?? '').length > 0 ? 1 : 0) +
    (criteria.statuses?.length ?? 0) +
    (criteria.tags?.length ?? 0) +
    (criteria.projects?.length ?? 0) +
    (criteria.flags?.length ?? 0)
  )
}

export function isWorklistAllActive(state: LibraryQueryState): boolean {
  return state.statuses.length === 0 && state.flags.length === 0
}

export function worklistCounts(
  result: Pick<WorkspacePageResult, 'facets' | 'totalAll'> | undefined,
): WorklistCounts {
  const facets: Partial<WorkspaceFacets> = result?.facets ?? {}
  return {
    all: result?.totalAll ?? 0,
    reading: facets.status?.['在读'] ?? 0,
    pending: facets.status?.['待读'] ?? 0,
    read: facets.status?.['已读'] ?? 0,
    withHighlights: facets.flags?.['with-highlights'] ?? 0,
    withSummary: facets.flags?.['with-summary'] ?? 0,
    needsInfo: facets.flags?.['needs-info'] ?? 0,
  }
}

export function tagFacetCount(
  facets: Pick<WorkspaceFacets, 'tags'> | undefined,
  tag: string,
): number {
  if (facets === undefined) return 0
  const entry = facets.tags.find((item) => item.tag === tag)
  return entry?.count ?? 0
}

export function projectFacetCount(
  facets: Pick<WorkspaceFacets, 'projects'> | undefined,
  projectKey: string,
): number {
  if (facets === undefined) return 0
  const entry = facets.projects.find((item) => item.project.key === projectKey)
  return entry?.count ?? 0
}

/** Append a server page without duplicating a row that moved between pages. */
export function appendUniquePapers(
  existing: readonly WorkspacePaper[],
  incoming: readonly WorkspacePaper[],
): WorkspacePaper[] {
  const seen = new Set(existing.map((paper) => paper.id))
  const appended: WorkspacePaper[] = []
  for (const paper of incoming) {
    if (seen.has(paper.id)) continue
    seen.add(paper.id)
    appended.push(paper)
  }
  return [...existing, ...appended]
}

export interface RequestTracker {
  /** Start a request and return the generation that owns the next response. */
  begin(): number
  /** Invalidate every request in flight without starting another one. */
  invalidate(): void
  isCurrent(ticket: number): boolean
  current(): number
}

/** Monotonic generation counter used to ignore late responses. */
export function createRequestTracker(): RequestTracker {
  let latest = 0
  return {
    begin(): number {
      latest += 1
      return latest
    },
    invalidate(): void {
      latest += 1
    },
    isCurrent(ticket: number): boolean {
      return isLatestGeneration(ticket, latest)
    },
    current(): number {
      return latest
    },
  }
}

export function isLatestGeneration(ticket: number, latest: number): boolean {
  return ticket === latest
}
