/** Per-page Chinese translation for the bilingual reader (stored in the vault cache). */

export type TranslationSkipReason = 'references' | 'empty' | 'chinese'

export interface TranslatedBlock {
  /** Block id from the parsed page (e.g. `p3-b5`). */
  id: string
  zh: string
  /** Portion of the original block used when adjoining visual text was removed. */
  sourceText?: string
}

export interface TranslatedPage {
  page: number
  /** Hash of the page text this translation was produced from. */
  sourceHash: string
  blocks: TranslatedBlock[]
  skipped?: TranslationSkipReason
  /** Whether reference blocks were included (only meaningful for reference pages). */
  includeReferences?: boolean
  /** The original page includes an acknowledgements or references section. */
  hasReferences?: boolean
  /** Eligible blocks that still need a translation or a requested refresh. */
  missingBlockIds?: string[]
  updatedAt: string
}

export interface PaperTranslationSummary {
  /** Pages that already have a valid cached translation. */
  cachedPages: number[]
  /** Pages with usable cached results and some blocks still pending. */
  partialPages?: number[]
  updatedAt?: string
}
