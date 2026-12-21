/**
 * Cold-page priority order (docs/25 §4): put the paragraph the reader is
 * looking at first, keep a short title/heading in the same 400–800 character
 * budget when it fits, then fill with the rest of the visible page and finally
 * the remaining pending units in reading order. Pure so the ordering is
 * unit-testable without a DOM; the Host enforces the real character budget and
 * validates that every id still belongs to the page.
 */
import type { ParsedPage } from '../shared/documents.js'
import type { TranslatedPage } from '../shared/translate.js'
import { blockRectOf } from './translation-reflow.js'
import { classifyPageRoles, type TranslationBlockRole } from './translation-roles.js'

export interface PageViewportFraction {
  /** Normalised (0..1) top-left page fractions of the visible slice. */
  top: number
  bottom: number
}

interface Candidate {
  id: string
  role: TranslationBlockRole
  chars: number
  top: number
  bottom: number
}

const PARAGRAPH_ROLES = new Set<TranslationBlockRole>(['body', 'abstract', 'keywords'])

function isVisible(candidate: Candidate, viewport: PageViewportFraction | undefined): boolean {
  if (viewport === undefined) return false
  if (viewport.bottom <= viewport.top) return false
  return candidate.bottom > viewport.top && candidate.top < viewport.bottom
}

export function coldStartPriorityIds(
  page: ParsedPage,
  translated: TranslatedPage | undefined,
  viewport?: PageViewportFraction,
): string[] {
  if (translated === undefined) return []
  const candidates: Candidate[] = []
  if (translated.units !== undefined) {
    const missing = new Set(translated.missingUnitIds ?? [])
    for (const unit of translated.units) {
      const hasText = (unit.zh ?? '').trim() !== ''
      if (hasText && !missing.has(unit.id)) continue
      const parent = page.blocks.find((block) => block.id === unit.parentId)
      const rect = parent === undefined ? undefined : blockRectOf(page, parent)
      const source = unit.sourceText ?? parent?.text ?? page.text.slice(unit.start, unit.end)
      candidates.push({
        id: unit.id,
        role: unit.role as TranslationBlockRole,
        chars: source.trim().length,
        top: rect?.y ?? 1,
        bottom: rect === undefined ? 1 : rect.y + rect.height,
      })
    }
  } else {
    const blockById = new Map(page.blocks.map((block) => [block.id, block] as const))
    const roles = classifyPageRoles(page)
    for (const id of translated.missingBlockIds ?? []) {
      const block = blockById.get(id)
      if (block === undefined) continue
      const role = roles.get(id) ?? 'body'
      if (role === 'header') continue
      const rect = blockRectOf(page, block)
      candidates.push({
        id,
        role,
        chars: block.text.trim().length,
        top: rect.y,
        bottom: rect.y + rect.height,
      })
    }
  }
  if (candidates.length === 0) return []

  const ordered: Candidate[] = []
  const taken = new Set<string>()
  const take = (list: readonly Candidate[]): void => {
    for (const candidate of list) {
      if (taken.has(candidate.id)) continue
      ordered.push(candidate)
      taken.add(candidate.id)
    }
  }
  const visibleParagraphs = candidates.filter(
    (candidate) => PARAGRAPH_ROLES.has(candidate.role) && isVisible(candidate, viewport),
  )
  const lead =
    visibleParagraphs[0] ??
    candidates.find((candidate) => PARAGRAPH_ROLES.has(candidate.role) && candidate.chars >= 30)
  if (lead !== undefined) take([lead])
  // A short title/heading goes into the same first budget when it fits.
  take(
    candidates.filter(
      (candidate) =>
        (candidate.role === 'title' || candidate.role === 'heading') && candidate.chars <= 80,
    ),
  )
  take(visibleParagraphs.slice(1))
  take(candidates.filter((candidate) => isVisible(candidate, viewport)))
  take(candidates)
  return ordered.map((candidate) => candidate.id)
}
