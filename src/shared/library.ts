/** Library domain model shared by the store, ingest pipeline, RPC layer and UI. */

export const READING_STATES = [
  'unread',
  'pass1_done',
  'pass2_done',
  'pass3_done',
  'internalized',
] as const
export type ReadingState = (typeof READING_STATES)[number]

export const ARCHIVE_STATES = ['unread', 'reading', 'read'] as const
export type ArchiveState = (typeof ARCHIVE_STATES)[number]

export const TIERS = ['close', 'skim', 'archive'] as const
export type Tier = (typeof TIERS)[number]

export const INTENTS = [
  'newcomer',
  'new_field',
  'author_push',
  'keyword_push',
  'review_or_talk',
] as const
export type Intent = (typeof INTENTS)[number]

export type MetadataSource = 'crossref' | 'openalex' | 'pdf' | 'manual'

export interface PaperMeta {
  title: string
  authors: string[]
  venue?: string
  year?: number
  doi?: string
  abstract?: string
  source: MetadataSource
}

export interface PassRecord {
  n: number
  started: string
  minutes?: number
  model?: string
  promptVersion?: string
  costCny?: number
}

export interface PaperRecord {
  schema: 1
  id: string
  title: string
  authors: string[]
  venue?: string
  year?: number
  doi?: string
  abstract?: string
  pdfPath?: string
  pdfSha1?: string
  /** Text-layer quality from the parser (FR-LIB-05). */
  parseQuality?: 'high' | 'low'
  labels: string[]
  primaryLabel?: string
  archiveState: ArchiveState
  readingState: ReadingState
  tier: Tier
  intent?: Intent
  passes: PassRecord[]
  /** Names of fields written by the human (gate for FR-NOTE-01). */
  humanFields: string[]
  nextStep?: string
  createdAt: string
  updatedAt: string
}

/** Library row used by list views; `PaperRecord` minus heavy fields. */
export interface PaperSummary {
  id: string
  title: string
  authors: string[]
  venue?: string
  year?: number
  labels: string[]
  primaryLabel?: string
  archiveState: ArchiveState
  readingState: ReadingState
  tier: Tier
  updatedAt: string
}

export function summarize(record: PaperRecord): PaperSummary {
  return {
    id: record.id,
    title: record.title,
    authors: record.authors,
    ...(record.venue === undefined ? {} : { venue: record.venue }),
    ...(record.year === undefined ? {} : { year: record.year }),
    labels: record.labels,
    ...(record.primaryLabel === undefined ? {} : { primaryLabel: record.primaryLabel }),
    archiveState: record.archiveState,
    readingState: record.readingState,
    tier: record.tier,
    updatedAt: record.updatedAt,
  }
}

/** Allowed reading-state transitions (FR-NOTE-02: no skipping levels). */
const READING_TRANSITIONS: Record<ReadingState, ReadingState[]> = {
  unread: ['pass1_done'],
  pass1_done: ['pass2_done'],
  pass2_done: ['pass3_done', 'internalized'],
  pass3_done: ['internalized'],
  internalized: [],
}

export function canAdvance(from: ReadingState, to: ReadingState): boolean {
  return READING_TRANSITIONS[from].includes(to)
}

/** Fields the human must have filled before a pass can be marked complete (FR-NOTE-01). */
export const HUMAN_GATE_FIELDS: Record<ReadingState, string[]> = {
  unread: [],
  pass1_done: ['correctness', 'clarity', 'decision'],
  pass2_done: ['six_questions'],
  pass3_done: ['reimplementation_notes'],
  internalized: ['take_home'],
}

export function missingGateFields(record: PaperRecord, to: ReadingState): string[] {
  return HUMAN_GATE_FIELDS[to].filter((field) => !record.humanFields.includes(field))
}

export interface Classification {
  labels: string[]
  primaryLabel?: string
  confidence: number
  evidence: Array<{ label: string; hits: string[] }>
}
