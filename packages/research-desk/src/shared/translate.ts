/**
 * Plain-text block translation used by the readable mirror page.
 *
 * The RPC name (`translate.inline`) and the type prefix are kept for wire
 * compatibility with older clients, but the current client sends semantic
 * title/heading/body/caption blocks, not in-place glyph boxes. Geometry stays
 * entirely on the client: PDF points, fonts, figures and line breaks are
 * deliberately absent from requests and caches. A unit id identifies one
 * extracted block; it must never be reused for different source text.
 */
export type InlineUnitKind = 'title' | 'heading' | 'body' | 'caption'

/** Policy for a terminology item extracted for one paper. */
export type TranslationTermPolicy = 'keep' | 'strict' | 'preferred'

export interface TranslationTerm {
  source: string
  /** Required for strict/preferred; absent for keep. */
  target?: string
  policy: TranslationTermPolicy
  /** Short sense or usage reminder; never shown in the translated page. */
  note?: string
}

/** Small, source-grounded translation brief for one paper. */
export interface TranslationBrief {
  domain: string
  focus: string
  terms: TranslationTerm[]
}

/** Text-only neighbours sent alongside a bounded translation batch. */
export interface InlineTranslationContext {
  section?: string
  before?: string[]
  after?: string[]
}

export interface InlineSourceUnit {
  id: string
  text: string
  kind: InlineUnitKind
}

export interface InlineTranslatedUnit extends InlineSourceUnit {
  zh?: string
}

export interface InlineTranslationRequest {
  id: string
  page: number
  extractionVersion: string
  includeReferences?: boolean
  force?: boolean
  context?: InlineTranslationContext
  units: InlineSourceUnit[]
}

export interface InlineTranslationResult {
  page: number
  /** Translated units only; missing/invalid response items are omitted. */
  units: InlineTranslatedUnit[]
  missingIds: string[]
  cached: boolean
  skipped?: 'references' | 'empty'
}
