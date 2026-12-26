/** Shared vault types (Obsidian data layer, ADR-0007). */
export type VaultSource = 'config' | 'setting' | 'obsidian-open' | 'obsidian-first' | 'fallback'

export type ReadingStatus = '待读' | '在读' | '已读'
export type SummaryState = 'none' | 'ai' | 'edited'

/**
 * User-visible reading status derived from both stored metadata and real progress.
 * `已读` is always an explicit user decision; otherwise reading beyond page 1
 * means the paper is in progress even if an older note still stores `待读`.
 */
export function effectiveReadingStatus(stored: unknown, lastPage?: number): ReadingStatus {
  if (stored === '已读') return '已读'
  if (stored === '在读') return '在读'
  return typeof lastPage === 'number' && Number.isFinite(lastPage) && lastPage > 1 ? '在读' : '待读'
}

/** Which owned note section an entry lives in (legacy `## 高亮` or schema 3 `## 高亮引用`). */
export type HighlightStorage = 'legacy' | 'reference'

/** One highlight entry stored in the note's `## 高亮` or `## 高亮引用` section. */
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
  /** Exact selected UTF-16 offsets inside the rendered Chinese block text. */
  zhStart?: number
  zhEnd?: number
  note?: string
  /**
   * Annotation added only by the merged reader (`parseAllHighlights`); the
   * single-section parsers and writers keep the historical shape without it.
   */
  storage?: HighlightStorage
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
  /** Parser generation used to extract these pages; older caches are refreshed. */
  parserVersion?: string
}

export interface ContextSummary {
  id: string
  title: string
  pageCount: number
  chars: number
  keywords: string[]
  cached: boolean
  /** Which pages fit in one chat prompt under the current context budget. */
  coverage?: ContextCoverage
}

/** Requested answer style; `auto` routes learning questions to `explain`. */
export type ChatRequestMode = 'auto' | 'explain' | 'evidence'
/** Resolved style recorded on every new answer. */
export type ChatMode = Exclude<ChatRequestMode, 'auto'>

export interface ChatQuestion {
  question: string
  /** Selected text attached as a quote chip. */
  quoteText?: string
  quotePage?: number
  history?: Array<{ role: 'user' | 'assistant'; content: string }>
  /** Omitted by older clients → auto. */
  mode?: ChatRequestMode
}

/** How much of a paper's extracted text actually fits in a model prompt. */
export interface ContextCoverage {
  totalPages: number
  includedPages: number[]
  omittedPages: number[]
  /** Characters sent (paper body only, excluding prompt boilerplate). */
  sentChars: number
  /** Total characters extracted from the PDF. */
  totalChars: number
  /** Cheap model-agnostic estimate; CJK ≈ 1 token/char, Latin ≈ 4 chars/token. */
  estimatedTokens: number
  truncated: boolean
}

/**
 * One citation returned with an AI answer.
 *
 * `verified` is deliberately optional for backwards compatibility: only an
 * explicit `true` means the quote was found in the real page text.
 */
export interface EvidenceCitation {
  id?: string
  /** Verified page when the quote matched; otherwise the model-claimed page. */
  page: number
  label: string
  /** The page the model claimed (differs from `page` when the quote was found elsewhere). */
  claimedPage?: number
  verified?: boolean
  /** Short verbatim quote supplied by the model. */
  quote?: string
  /** The claim sentence this evidence supports. */
  claim?: string
  /** How the quote was matched against the page text. */
  tier?: 'exact' | 'normalized' | 'substring'
  /** The exact text located on the page. */
  matchedText?: string
  /** Why the citation could not be verified. */
  reason?: string
}

export interface ChatAnswer {
  answer: string
  citations: EvidenceCitation[]
  contextChars: number
  keywords: string[]
  /** `explain`: own-words tutoring, no quotation contract; missing = legacy evidence answer. */
  mode?: ChatMode
  /** Coverage of the paper text actually included in this question's prompt. */
  context?: ContextCoverage
}

/**
 * D01 write intent: the exact vault/paper/document/summary version a user saw.
 * Override requests must send this baseline back; the Host rechecks all parts
 * against the current disk state before replacing an existing summary.
 */
export interface SummaryWriteIntent {
  vaultRoot: string
  paperId: string
  documentKey: string
  sourceFingerprint: string
  baseSignature: string
}

/** Summary stored in the note's `## 摘要` section. */
export interface StoredSummary {
  markdown: string
  state: SummaryState
  /** Optional one-line provenance shown after generation (coverage, mapping). */
  notice?: string
  /** True when the section has real content, independent of where it was last recorded. */
  hasContent?: boolean
  /** Snapshot token required to save over the exact section the user read. */
  signature?: string
  /** Baseline captured by `summary.get`; not stored in the note itself. */
  writeIntent?: SummaryWriteIntent
}

export interface SummaryDraft {
  draftId: string
  markdown: string
  notice?: string
  /** Source baseline this AI draft is bound to. */
  writeIntent?: SummaryWriteIntent
}

export interface SummaryWriteConflict {
  summaryChanged: boolean
  sourceChanged: boolean
  current: StoredSummary
  draftMarkdown: string
  /** The disk baseline the user is asked to confirm before an override. */
  baseSignature: string
  /** Confirmed baseline; echoed back on `override:true`. */
  writeIntent: SummaryWriteIntent
}

export type SummaryWriteResult =
  | { status: 'saved'; summary: StoredSummary }
  | { status: 'conflict'; conflict: SummaryWriteConflict }

export interface AiExcerptSaveResult {
  created: boolean
  marker: string
}

/** Streaming chat: `chat.start` returns a job after warming the context. */
export interface ChatJob {
  jobId: string
}

export interface ChatJobStatus {
  /** Answer text collected so far (grows while streaming). */
  text: string
  done: boolean
  /** Resolved answer style, available while text is still streaming. */
  mode?: ChatMode
  answer?: ChatAnswer
  error?: string
  /** Safe structured code for a failed chat job (e.g. ERR_MODEL_AUTH/CONFIG). */
  errorCode?: string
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
