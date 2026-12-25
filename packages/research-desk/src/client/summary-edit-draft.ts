/**
 * Per-paper manual summary drafts. A draft carries the paper and baseline it
 * was created from, so it can never be saved against whatever paper happens
 * to be open when the user clicks save.
 */
import type { SummaryWriteIntent } from '../shared/vault.js'

export interface SummaryEditDraft {
  readonly paperId: string
  readonly baseSignature: string
  readonly markdown: string
  /** D01: vault/document/summary baseline captured when editing began. */
  readonly writeIntent?: SummaryWriteIntent
}

export class SummaryEditDraftStore {
  private readonly drafts = new Map<string, SummaryEditDraft>()

  get(paperId: string): SummaryEditDraft | undefined {
    return this.drafts.get(paperId)
  }

  save(draft: SummaryEditDraft): void {
    this.drafts.set(draft.paperId, draft)
  }

  update(paperId: string, markdown: string): SummaryEditDraft | undefined {
    const current = this.drafts.get(paperId)
    if (current === undefined) return undefined
    const next = { ...current, markdown }
    this.drafts.set(paperId, next)
    return next
  }

  discard(paperId: string): boolean {
    return this.drafts.delete(paperId)
  }

  keys(): string[] {
    return [...this.drafts.keys()]
  }
}
