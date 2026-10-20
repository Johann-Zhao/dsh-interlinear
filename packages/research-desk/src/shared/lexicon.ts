/** Layered terminology dictionary shared by lookup, translation and the UI. */
export type LexiconLayer = 'personal' | 'paper' | 'domain' | 'dictionary' | 'model'

export interface LexiconEntry {
  /** English term as it appears in papers. */
  term: string
  /** Chinese name. */
  zh: string
  /** One-sentence definition (<= 40 chars for domain entries). */
  oneLine: string
  /** Longer explanation, optional. */
  explanation?: string
  /** Prerequisite concepts, each phrased as "what to learn first + where". */
  prereqs?: string[]
  source: LexiconLayer
}

export interface LookupResult {
  term: string
  layer: LexiconLayer
  entry: LexiconEntry
}
