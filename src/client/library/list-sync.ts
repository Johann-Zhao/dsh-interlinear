/**
 * L03 pure helpers for keeping an accumulated library list in sync after a
 * single-paper mutation or a range revalidation. No transport or React here.
 */
import type {
  PropertyDelta,
  PropertyPatch,
  WorkspaceBatchItemResult,
  WorkspaceDetail,
  WorkspacePaper,
  WorkspaceProject,
  WorkspaceProjectRef,
} from '../../shared/workspace.js'
import { type LibrarySelection, pruneSelectionToMatching } from './selection.js'

/** Copy the list-row fields out of a detail response (drops summary/bases/etc.). */
export function paperFromDetail(detail: WorkspaceDetail): WorkspacePaper {
  return {
    id: detail.id,
    title: detail.title,
    authors: [...detail.authors],
    aliases: [...detail.aliases],
    tags: [...detail.tags],
    projects: detail.projects.map((project) => ({ ...project })),
    status: detail.status,
    summaryState: detail.summaryState,
    hasSummary: detail.hasSummary,
    highlightCount: detail.highlightCount,
    notePath: detail.notePath,
    noteRelativePath: detail.noteRelativePath,
    pdfAvailable: detail.pdfAvailable,
    incompatibleFields: [...detail.incompatibleFields],
    issues: detail.issues.map((issue) => ({ ...issue })),
    ...(detail.year === undefined ? {} : { year: detail.year }),
    ...(detail.venue === undefined ? {} : { venue: detail.venue }),
    ...(detail.doi === undefined ? {} : { doi: detail.doi }),
    ...(detail.added === undefined ? {} : { added: detail.added }),
    ...(detail.lastPage === undefined ? {} : { lastPage: detail.lastPage }),
    ...(detail.pageCount === undefined ? {} : { pageCount: detail.pageCount }),
    ...(detail.lastRead === undefined ? {} : { lastRead: detail.lastRead }),
    ...(detail.pdfPath === undefined ? {} : { pdfPath: detail.pdfPath }),
    ...(detail.pdfRelativePath === undefined ? {} : { pdfRelativePath: detail.pdfRelativePath }),
  }
}

function projectRefs(
  keys: readonly string[],
  existing: readonly WorkspaceProjectRef[],
  catalog: readonly WorkspaceProject[],
): WorkspaceProjectRef[] {
  const known = new Map<string, WorkspaceProjectRef>()
  for (const project of catalog) known.set(project.key, project)
  for (const project of existing) known.set(project.key, project)
  return keys.map((key) => {
    const ref = known.get(key)
    if (ref !== undefined) {
      return { key: ref.key, title: ref.title, managed: ref.managed }
    }
    return { key, title: key, managed: key.startsWith('Research/Projects/') }
  })
}

/** Local fallback for saved responses that omit `detail`; never mutates the input row. */
export function paperAfterPatch(
  paper: WorkspacePaper,
  patch: PropertyPatch,
  catalog: readonly WorkspaceProject[] = [],
): WorkspacePaper {
  const next: WorkspacePaper = {
    ...paper,
    authors: [...paper.authors],
    aliases: [...paper.aliases],
    tags: [...paper.tags],
    projects: paper.projects.map((project) => ({ ...project })),
    incompatibleFields: [...paper.incompatibleFields],
    issues: paper.issues.map((issue) => ({ ...issue })),
  }
  if (patch.title !== undefined) next.title = patch.title
  if (patch.aliases !== undefined) next.aliases = [...patch.aliases]
  if (patch.authors !== undefined) next.authors = [...patch.authors]
  if (patch.year !== undefined) {
    if (patch.year === null) delete next.year
    else next.year = patch.year
  }
  if (patch.venue !== undefined) {
    if (patch.venue === null) delete next.venue
    else next.venue = patch.venue
  }
  if (patch.doi !== undefined) {
    if (patch.doi === null) delete next.doi
    else next.doi = patch.doi
  }
  if (patch.tags !== undefined) next.tags = [...patch.tags]
  if (patch.projects !== undefined) {
    next.projects = projectRefs(patch.projects, paper.projects, catalog)
  }
  if (patch.status !== undefined) next.status = patch.status
  return next
}

/** Local fallback for delta responses that omit `detail`; mirrors accepted deltas only. */
export function paperAfterDeltas<T extends WorkspacePaper>(
  paper: T,
  deltas: readonly PropertyDelta[],
  catalog: readonly WorkspaceProject[] = [],
  title?: string,
): T {
  const next = {
    ...paper,
    tags: [...paper.tags],
    projects: paper.projects.map((project) => ({ ...project })),
  } as T
  for (const delta of deltas) {
    if (delta.op === 'set-status') {
      next.status = delta.status
      if (delta.status === '待读' && delta.resetLastPage === true) delete next.lastPage
    } else if (delta.op === 'add-tag') {
      if (!next.tags.includes(delta.value)) next.tags.push(delta.value)
    } else if (delta.op === 'remove-tag') {
      next.tags = next.tags.filter((tag) => tag !== delta.value)
    } else if (delta.op === 'add-project') {
      if (!next.projects.some((project) => project.key === delta.project)) {
        next.projects = [...next.projects, ...projectRefs([delta.project], next.projects, catalog)]
      }
    } else if (delta.op === 'remove-project') {
      next.projects = next.projects.filter((project) => project.key !== delta.project)
    }
  }
  if (title !== undefined) next.title = title
  return next
}

/** Synthetic authoritative detail after accepted batch deltas, including D03 bases. */
export function detailAfterAcceptedDeltas(
  detail: WorkspaceDetail,
  deltas: readonly PropertyDelta[],
  catalog: readonly WorkspaceProject[] = [],
  title?: string,
): WorkspaceDetail {
  const next = paperAfterDeltas(detail, deltas, catalog, title)
  const bases = { ...detail.bases }
  if (title !== undefined) bases.title = next.title
  for (const delta of deltas) {
    if (delta.op === 'set-status') bases.status = next.status
    else if (delta.op === 'add-tag' || delta.op === 'remove-tag') bases.tags = [...next.tags]
    else if (delta.op === 'add-project' || delta.op === 'remove-project') {
      bases.projects = next.projects.map((project) => project.key)
    }
  }
  return { ...next, bases }
}

export interface BatchDeltasRequest {
  delta?: readonly PropertyDelta[]
  itemDeltas?: ReadonlyArray<{ id: string; delta: readonly PropertyDelta[] }>
}

export interface AcceptedBatchDelta {
  id: string
  deltas: readonly PropertyDelta[]
  /** Accepted server title wins over stale local row/detail title when present. */
  title?: string
}

/**
 * S4: only server-accepted item statuses (saved/unchanged) may update local
 * rows. Conflict/failed/skipped outcomes never contribute local deltas.
 */
export function acceptedBatchDeltas(
  request: BatchDeltasRequest,
  items: readonly Pick<WorkspaceBatchItemResult, 'id' | 'status' | 'title'>[],
): AcceptedBatchDelta[] {
  const perItem =
    request.itemDeltas === undefined
      ? undefined
      : new Map(request.itemDeltas.map((entry) => [entry.id, entry.delta]))
  const accepted: AcceptedBatchDelta[] = []
  for (const item of items) {
    if (item.status !== 'saved' && item.status !== 'unchanged') continue
    const requested = perItem === undefined ? request.delta : perItem.get(item.id)
    const deltas = requested ?? []
    if (deltas.length === 0 && item.title === undefined) continue
    accepted.push({
      id: item.id,
      deltas,
      ...(item.title === undefined ? {} : { title: item.title }),
    })
  }
  return accepted
}

export interface AcceptedBatchRowUpdate extends AcceptedBatchDelta {
  paper?: WorkspacePaper
}

/** Apply only accepted batch items to already-loaded rows, preserving order. */
export function mergeAcceptedBatchRows(
  items: readonly WorkspacePaper[],
  resultItems: readonly Pick<WorkspaceBatchItemResult, 'id' | 'status' | 'title'>[],
  request: BatchDeltasRequest,
  catalog: readonly WorkspaceProject[] = [],
): { items: WorkspacePaper[]; updates: AcceptedBatchRowUpdate[] } {
  let nextItems = items as WorkspacePaper[]
  const updates: AcceptedBatchRowUpdate[] = []
  for (const accepted of acceptedBatchDeltas(request, resultItems)) {
    const current = nextItems.find((paper) => paper.id === accepted.id)
    const paper =
      current === undefined
        ? undefined
        : paperAfterDeltas(current, accepted.deltas, catalog, accepted.title)
    if (paper !== undefined) nextItems = mergeLoadedPaper(nextItems, paper)
    updates.push({ ...accepted, ...(paper === undefined ? {} : { paper }) })
  }
  return { items: nextItems, updates }
}

export interface AuthoritativePaperMutation {
  /** Returned server detail is always preferred over local reconstruction. */
  detail?: WorkspaceDetail
  /** Fallback when the server accepted a patch but did not return detail. */
  patch?: PropertyPatch
  /** Fallback when the server accepted deltas but did not return detail. */
  deltas?: readonly PropertyDelta[]
}

export function paperAfterMutation(
  paper: WorkspacePaper,
  mutation: AuthoritativePaperMutation,
  catalog: readonly WorkspaceProject[] = [],
): WorkspacePaper {
  if (mutation.detail !== undefined) return paperFromDetail(mutation.detail)
  if (mutation.patch !== undefined) return paperAfterPatch(paper, mutation.patch, catalog)
  if (mutation.deltas !== undefined) return paperAfterDeltas(paper, mutation.deltas, catalog)
  return paper
}

/** Replace one already-loaded row in place. Missing ids leave the array untouched. */
export function mergeLoadedPaper(
  items: readonly WorkspacePaper[],
  paper: WorkspacePaper,
): WorkspacePaper[] {
  const index = items.findIndex((item) => item.id === paper.id)
  if (index < 0) return items as WorkspacePaper[]
  const next = [...items]
  next[index] = paper
  return next
}

/**
 * Selected papers that were visible in the old loaded range and disappeared
 * from the fresh range. The focused id is intentionally excluded: its fate is
 * already spoken for by the server's `focus` verdict on the first page.
 */
export function droppedLoadedSelectedIds(
  previousSelection: LibrarySelection,
  previousItems: readonly Pick<WorkspacePaper, 'id'>[],
  freshItems: readonly Pick<WorkspacePaper, 'id'>[],
): string[] {
  const previousLoaded = new Set(previousItems.map((item) => item.id))
  const fresh = new Set(freshItems.map((item) => item.id))
  return previousSelection.selectedIds.filter(
    (id) => id !== previousSelection.focusedId && previousLoaded.has(id) && !fresh.has(id),
  )
}

export interface SelectionRemoval {
  selection: LibrarySelection
  changed: boolean
  notice?: NonNullable<ReturnType<typeof pruneSelectionToMatching>['notice']>
}

/** Drop only ids the caller has proven no longer belong to the filtered result. */
export function removeSelectedIds(
  selection: LibrarySelection,
  removedIds: readonly string[],
): SelectionRemoval {
  const remove = new Set(removedIds)
  const remaining = selection.selectedIds.filter((id) => !remove.has(id))
  if (remaining.length === selection.selectedIds.length) {
    return { selection, changed: false }
  }
  const pruned = pruneSelectionToMatching(selection, remaining, true)
  if (pruned.notice === undefined) return { selection, changed: false }
  return { selection: pruned.selection, changed: true, notice: pruned.notice }
}

/** Host invalid/evicted cursor errors are recoverable by rebuilding from page one. */
export function isStaleCursorError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const candidate = error as { code?: unknown; message?: unknown }
  return (
    candidate.code === 'ERR_VALIDATION' &&
    typeof candidate.message === 'string' &&
    /(?:游标|cursor)/i.test(candidate.message)
  )
}

function libraryRootIdentity(root: string): string {
  const trimmed = root.trim()
  if (/^[A-Za-z]:[\\/]/u.test(trimmed) || trimmed.startsWith('\\\\')) {
    const slashed = trimmed.replaceAll('/', '\\').replace(/\\+$/u, '')
    return slashed.toLowerCase()
  }
  return trimmed.replace(/\/+$/u, '') || '/'
}

/** True only when both roots are known and denote different vault directories. */
export function didLibraryRootChange(previousRoot: string | undefined, freshRoot: string): boolean {
  if (previousRoot === undefined || previousRoot.trim().length === 0) return false
  if (freshRoot.trim().length === 0) return false
  return libraryRootIdentity(previousRoot) !== libraryRootIdentity(freshRoot)
}
