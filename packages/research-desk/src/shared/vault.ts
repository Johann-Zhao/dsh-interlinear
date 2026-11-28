/** Shared vault types (Obsidian data layer, ADR-0007). */
export type VaultSource = 'config' | 'setting' | 'obsidian-open' | 'obsidian-first' | 'fallback'

export type ReadingStatus = '待读' | '在读' | '已读'
export type SummaryState = 'none' | 'ai' | 'edited'

/** One highlight entry stored in the note's `## 高亮` section. */
export interface HighlightEntry {
  /** Block id, e.g. `hl-01`. */
  id: string
  quote: string
  page: number
  /** Exact offsets in the page's text layer (disambiguates repeated phrases). */
  start?: number
  end?: number
  /** Chinese text selected in the translated page (for bilingual highlight sync). */
  zhQuote?: string
  /** Translation block id that owns zhQuote (validated when painting Chinese). */
  zhBlockId?: string
  note?: string
}

export interface ObsidianVaultEntry {
  path: string
  open: boolean
}

export interface VaultPaperSummary {
  id: string
  title: string
  authors: string[]
  year?: number
  tags: string[]
  status: ReadingStatus
  summary: SummaryState
  /** Absolute path of the note file. */
  file: string
}

export interface VaultInfo {
  vaultRoot: string
  researchRoot: string
  source: VaultSource
  candidates: ObsidianVaultEntry[]
  papers: VaultPaperSummary[]
}

// --- Library view (M7: Zotero-style three-pane list) ------------------------

/** Smart collections (tags + status replace Zotero's nested folders). */
export const LIBRARY_COLLECTIONS = [
  'all',
  'pending',
  'reading',
  'read',
  'with-summary',
  'with-highlights',
  'recent',
] as const
export type LibraryCollection = (typeof LIBRARY_COLLECTIONS)[number]

export const LIBRARY_SORTS = ['added', 'title', 'year', 'status', 'highlights'] as const
export type LibrarySort = (typeof LIBRARY_SORTS)[number]

/** One row in the library table (derived from the note; nothing extra stored). */
export interface LibraryItem extends VaultPaperSummary {
  added?: string
  lastPage?: number
  pageCount?: number
  fileSize?: number
  highlightCount: number
  hasSummary: boolean
}

export interface LibraryCounts {
  all: number
  pending: number
  reading: number
  read: number
  withSummary: number
  withHighlights: number
}

export interface LibraryQuery {
  collection?: LibraryCollection
  /** Title / author / tag substring search. */
  q?: string
  tag?: string
  sort?: LibrarySort
  order?: 'asc' | 'desc'
  offset?: number
  limit?: number
}

export interface LibraryPageResult {
  items: LibraryItem[]
  total: number
  counts: LibraryCounts
}

// --- AI chat (ADR-0008: whole-paper context, no RAG yet) --------------------

export interface PaperContextPage {
  page: number
  text: string
}

/** Cached whole-paper reading context (`Research/.research-desk/context/<id>.json`). */
export interface PaperContext {
  id: string
  title: string
  authors: string[]
  pageCount: number
  chars: number
  pages: PaperContextPage[]
  keywords: string[]
  preparedAt: string
  pdfMtimeMs: number
}

export interface ContextSummary {
  id: string
  title: string
  pageCount: number
  chars: number
  keywords: string[]
  cached: boolean
}

export interface ChatQuestion {
  question: string
  /** Selected text attached as a quote chip. */
  quoteText?: string
  quotePage?: number
  history?: Array<{ role: 'user' | 'assistant'; content: string }>
}

export interface ChatAnswer {
  answer: string
  citations: Array<{ page: number; label: string }>
  contextChars: number
  keywords: string[]
}

/** Summary stored in the note's `## 摘要` section. */
export interface StoredSummary {
  markdown: string
  state: SummaryState
}

/** Streaming chat: `chat.start` returns a job after warming the context. */
export interface ChatJob {
  jobId: string
}

export interface ChatJobStatus {
  /** Answer text collected so far (grows while streaming). */
  text: string
  done: boolean
  answer?: ChatAnswer
  error?: string
}

/** One page-level full-text search hit. */
export interface SearchOccurrence {
  /** Zero-based ordinal within the page (paint order). */
  ordinal: number
  snippet: string
}

export interface SearchHit {
  page: number
  /** Occurrences of the query on this page. */
  count: number
  snippet: string
  /** Every occurrence on the page, in reading order. */
  occurrences: SearchOccurrence[]
}

/** Note metadata the user can edit (T4.3). */
export interface NoteMeta {
  id: string
  tags: string[]
  status: ReadingStatus
  title: string
  authors: string[]
  year?: number
  venue?: string
}
