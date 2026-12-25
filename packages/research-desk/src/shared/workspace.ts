/**
 * Shared contracts for the Obsidian-backed library workspace.
 *
 * These types deliberately describe the user's vault, not an index: a paper is
 * identified by its frontmatter id and its paths are the files that currently
 * exist inside the selected vault.
 */
import type { HighlightEntry, ReadingStatus, SummaryState } from './vault.js'

export type WorkspaceSort = 'added' | 'title' | 'year' | 'status' | 'highlights' | 'lastRead'

export type WorkspaceFlag = 'with-summary' | 'with-highlights' | 'needs-info'

export interface WorkspaceProjectRef {
  /** Vault-relative note path without `.md`, using forward slashes. */
  key: string
  title: string
  /** Managed project notes live under Research/Projects. */
  managed: boolean
}

export interface WorkspaceIssue {
  code:
    | 'note-unreadable'
    | 'frontmatter-invalid'
    | 'id-missing'
    | 'id-invalid'
    | 'id-duplicate'
    | 'field-type'
    | 'pdf-path-invalid'
    | 'pdf-missing'
    | 'pdf-outside-research'
    | 'project-unresolved'
    | 'project-duplicate'
  message: string
  severity: 'warning' | 'blocking'
  noteRelativePath?: string
  field?: string
  id?: string
}

export interface WorkspaceProject extends WorkspaceProjectRef {
  /** Absolute path to the user-maintained project note. */
  file: string
}

export interface WorkspacePaper {
  id: string
  title: string
  authors: string[]
  year?: number
  venue?: string
  doi?: string
  aliases: string[]
  tags: string[]
  projects: WorkspaceProjectRef[]
  status: ReadingStatus
  added?: string
  lastPage?: number
  pageCount?: number
  lastRead?: string
  summaryState: SummaryState
  hasSummary: boolean
  highlightCount: number
  /** Absolute path of the actual note file. */
  notePath: string
  /** Vault-relative POSIX path used in Obsidian links. */
  noteRelativePath: string
  pdfPath?: string
  pdfRelativePath?: string
  pdfAvailable: boolean
  /** False when a present value has an incompatible YAML type; editing that field is disabled. */
  incompatibleFields: string[]
  issues: WorkspaceIssue[]
}

export interface WorkspaceFacets {
  status: Record<ReadingStatus, number>
  flags: Record<WorkspaceFlag, number>
  tags: Array<{ tag: string; count: number }>
  projects: Array<{ project: WorkspaceProjectRef; count: number }>
}

export interface WorkspaceQuery {
  q?: string
  statuses?: ReadingStatus[]
  tags?: string[]
  projects?: string[]
  flags?: WorkspaceFlag[]
  sort?: WorkspaceSort
  order?: 'asc' | 'desc'
  limit?: number
  /** Opaque cursor returned by the previous page for exactly this query. */
  cursor?: string
  /** Lets the server decide whether a selection is still in the full result set. */
  focusId?: string
  /** Bypass the short in-process read cache (manual refresh / window focus). */
  fresh?: boolean
}

export interface WorkspacePageResult {
  items: WorkspacePaper[]
  /** Number of papers matching all active criteria. */
  totalMatched: number
  /** Number of unique valid paper ids in the library, independent of filters. */
  totalAll: number
  facets: WorkspaceFacets
  nextCursor: string | null
  snapshotId: string
  issues: WorkspaceIssue[]
  projects: WorkspaceProject[]
  vault: {
    root: string
    researchRoot: string
    source: string
    checkedAt: string
  }
  focus?: {
    matched: boolean
    neighborId?: string
    reason?: 'filtered-out' | 'missing'
  }
}

export interface WorkspaceStoredSummary {
  state: SummaryState
  hasContent: boolean
  markdown: string
}

export interface WorkspaceNotePreview {
  hasMyNotesSection: boolean
  mine?: string
}

export interface WorkspaceDetail extends WorkspacePaper {
  summary: WorkspaceStoredSummary
  highlights: HighlightEntry[]
  note: WorkspaceNotePreview
  related: WorkspacePaper[]
  /** Immutable values captured with this read; property edits submit the fields they touched. */
  bases: Record<string, unknown>
}

/** Property names a user may change. Identity and file locations are intentionally absent. */
export type EditableProperty =
  | 'title'
  | 'aliases'
  | 'authors'
  | 'year'
  | 'venue'
  | 'doi'
  | 'tags'
  | 'projects'
  | 'status'

export type PropertyPatch = Partial<{
  title: string
  aliases: string[]
  authors: string[]
  year: number | null
  venue: string | null
  doi: string | null
  tags: string[]
  /** Canonical project keys; use the dedicated delta operations for quick edits. */
  projects: string[]
  status: ReadingStatus
}>

export type PropertyDelta =
  | { op: 'add-tag' | 'remove-tag'; value: string }
  | { op: 'add-project' | 'remove-project'; project: string }
  | {
      op: 'set-status'
      status: ReadingStatus
      resetLastPage?: boolean
      /** D03: status the client last observed. Required; there is no shared fallback. */
      expectedStatus: ReadingStatus
      /** D03: page value the client last observed (null = no saved page). */
      expectedLastPage: number | null
    }

export interface PropertyConflict {
  field: EditableProperty
  current: unknown
  draft: unknown
  /** D03: why a status/progress delta did not match its baseline. */
  reason?: 'baseline-mismatch'
  currentLastPage?: number | null
  draftLastPage?: number | null
}

export interface PropertyUpdateRequest {
  id: string
  patch?: PropertyPatch
  /** Last-read values for every key in patch; a changed field is never overwritten implicitly. */
  base?: Record<string, unknown>
  delta?: PropertyDelta[]
}

export interface PropertyUpdateResult {
  status: 'saved' | 'unchanged' | 'conflict'
  detail?: WorkspaceDetail
  conflicts?: PropertyConflict[]
}

/** D03 result of `paper.lastPage.set`, including the freshly saved note detail. */
export interface LastPageUpdateResult {
  status: 'saved'
  page: number
  detail: WorkspaceDetail
}

export interface ProjectCreateResult {
  project: WorkspaceProject
  created: boolean
}

export type WorkspaceImportStatus = 'created' | 'duplicate' | 'conflict' | 'error' | 'unchanged'

export interface WorkspaceImportOutcome {
  status: WorkspaceImportStatus
  file: string
  id?: string
  title?: string
  message: string
  existingId?: string
  existingTitle?: string
}

export type ProjectNoteTemplate = 'papers' | 'blank'

export type ObsidianBaseState = 'missing' | 'installed' | 'modified' | 'blocked'

export interface ObsidianBaseStatus {
  /** Vault-relative POSIX path of the optional Base asset. */
  relativePath: string
  state: ObsidianBaseState
  /** True only when installation may write without replacing anything. */
  canInstall: boolean
  message: string
}
