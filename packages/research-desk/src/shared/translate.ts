/** Per-page Chinese translation for the bilingual reader (stored in the vault cache). */

export type TranslationSkipReason = 'references' | 'empty' | 'chinese'

export interface TranslatedBlock {
  /** Block id from the parsed page (e.g. `p3-b5`). */
  id: string
  zh: string
  /** Portion of the original block used when adjoining visual text was removed. */
  sourceText?: string
}

export type TranslatedUnitRole =
  | 'title'
  | 'heading'
  | 'body'
  | 'list'
  | 'caption'
  | 'abstract'
  | 'keywords'

/**
 * One independently translatable structural unit (P1). Units keep the parent
 * parsed block id so highlights, notes and page anchors remain unchanged.
 */
export interface TranslatedUnit {
  /** Stable unit id derived from the parent block and its ordinal (e.g. `p3-b32-u1`). */
  id: string
  /** Parent parsed block id. */
  parentId: string
  /** Character offsets in the parsed page text (inclusive start, exclusive end). */
  start: number
  end: number
  role: TranslatedUnitRole
  /** Chinese translation; absent while the unit is still pending. */
  zh?: string
  /** Exact source fragment sent for this unit (when it differs from the raw page slice). */
  sourceText?: string
}

export interface TranslatedPage {
  page: number
  /** Hash of the page text this translation was produced from. */
  sourceHash: string
  blocks: TranslatedBlock[]
  /**
   * Structured translation units (P1). Present for new translations; older
   * whole-block caches legitimately omit it. Units include pending ones (no zh).
   */
  units?: TranslatedUnit[]
  /** Units still needing translation or a requested refresh. */
  missingUnitIds?: string[]
  /** Segmentation policy version; separates new caches from whole-block v2. */
  segmentationVersion?: string
  skipped?: TranslationSkipReason
  /** Whether reference blocks were included (only meaningful for reference pages). */
  includeReferences?: boolean
  /** The original page includes an acknowledgements or references section. */
  hasReferences?: boolean
  /** Eligible blocks that still need a translation or a requested refresh. */
  missingBlockIds?: string[]
  /**
   * Legacy-cache view only: blocks kept in the original language because the
   * current filter classifies them as figure labels / non-prose. Not persisted.
   */
  retainedBlockIds?: string[]
  updatedAt: string
}

export interface PaperTranslationSummary {
  /** Pages that already have a valid cached translation. */
  cachedPages: number[]
  /** Pages with usable cached results and some blocks still pending. */
  partialPages?: number[]
  updatedAt?: string
}
