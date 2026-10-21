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
