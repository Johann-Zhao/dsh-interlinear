/**
 * First-page translation scheduling.
 *
 * Rendering always uses `model.blocks` in reading order; this module only
 * reorders the units handed to a translation session/batcher. The first batch
 * therefore opens with substantive prose (abstract or first-section body)
 * instead of a title, headings or front matter, while the mirror page and all
 * block ids stay exactly where they were.
 */
import { type BilingualPageModel, type BilingualSourceUnit, bilingualSourceUnits } from './model.js'

export interface FirstPagePriorityOptions {
  /**
   * Block ids currently in the viewport. Only prose (`kind === 'body'`) units
   * are promoted, in their existing reading order.
   */
  visibleIds?: Iterable<string>
  /**
   * Explicit preferred block ids (for example the reader's restored anchor).
   * Like `visibleIds`, only prose units are promoted. Unknown ids are ignored.
   */
  preferredIds?: Iterable<string>
}

export interface FirstPageUnitsOptions extends FirstPagePriorityOptions {
  /** Same meaning as the second argument of `bilingualSourceUnits`. */
  includeReferences?: boolean
}

function toIdSet(ids: Iterable<string> | undefined): Set<string> {
  const set = new Set<string>()
  if (ids === undefined) return set
  for (const id of ids) {
    if (typeof id === 'string' && id.length > 0) set.add(id)
  }
  return set
}

/**
 * Pure ordering for translation batches. Returns a new array and never mutates
 * or drops units: every unit appears exactly once, so short prose is kept too.
 *
 * Ordering:
 * 1. Prose units in `preferredIds`/`visibleIds` lead, in existing reading order.
 * 2. Without such a prose unit, the first prose unit in reading order leads.
 * 3. Every remaining unit (title, headings, captions, other prose) keeps its
 *    original reading order after the lead.
 *
 * A prose unit is a `BilingualSourceUnit` with `kind === 'body'` (abstract or
 * section paragraphs; reference entries only when the caller included them).
 * Title/heading/caption units are never promoted ahead of prose and never
 * removed. Pages without prose units keep their input order.
 */
export function prioritizeFirstPageUnits(
  units: readonly BilingualSourceUnit[],
  options: FirstPagePriorityOptions = {},
): BilingualSourceUnit[] {
  if (units.length === 0) return []
  const preferred = toIdSet(options.preferredIds)
  const visible = toIdSet(options.visibleIds)
  let lead = units.filter(
    (unit) => unit.kind === 'body' && (preferred.has(unit.id) || visible.has(unit.id)),
  )
  if (lead.length === 0) {
    const first = units.find((unit) => unit.kind === 'body')
    lead = first === undefined ? [] : [first]
  }
  if (lead.length === 0) return [...units]
  const promoted = new Set(lead.map((unit) => unit.id))
  return [...lead, ...units.filter((unit) => !promoted.has(unit.id))]
}

/**
 * Build the page's eligible units with `bilingualSourceUnits` and apply
 * first-page priority ordering. Front matter (`kind === 'meta'`) is not a
 * source unit, so it never takes a batch slot or budget character.
 */
export function bilingualFirstPageUnits(
  model: BilingualPageModel,
  options: FirstPageUnitsOptions = {},
): BilingualSourceUnit[] {
  return prioritizeFirstPageUnits(
    bilingualSourceUnits(model, options.includeReferences ?? false),
    options,
  )
}
