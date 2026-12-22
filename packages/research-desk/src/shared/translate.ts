/**
 * Single-page, in-place translation (paper-inline-v1).
 *
 * Geometry stays entirely on the client: PDF points, glyph boxes and line
 * breaks depend on the renderer and are deliberately absent from requests and
 * caches. A unit id is stable for one extracted source range; it is not a
 * layout id and must never be reused for different source text.
 */
export type InlineUnitKind = 'title' | 'heading' | 'body' | 'caption'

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
