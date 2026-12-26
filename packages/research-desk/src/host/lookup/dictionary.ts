/**
 * Layered terminology lookup (FR-LOOK-05):
 * personal dictionary > paper glossary > PHM domain pack > model explanation.
 */

import { isAppError } from '../../shared/errors.js'
import type { LexiconEntry, LookupResult } from '../../shared/lexicon.js'

export interface LookupPorts {
  personal?: ReadonlyMap<string, LexiconEntry>
  paper?: ReadonlyMap<string, LexiconEntry>
  domain?: readonly LexiconEntry[]
  /** Bundled offline dictionary (single words, no model call). */
  dictionary?: (term: string) => LexiconEntry | undefined
  /** Last resort: ask the model; receives the surrounding sentence as context. */
  model?: (term: string, context?: string) => Promise<string>
}

export interface LookupOptions {
  /**
   * Selection translation must not spend a model call on a term explanation
   * before the translation itself. Local dictionary layers only.
   */
  localOnly?: boolean
}

export function normalizeTerm(term: string): string {
  return term.toLowerCase().replace(/\s+/g, ' ').trim()
}

function firstSentence(text: string, limit = 60): string {
  const cleaned = text.replace(/\s+/g, ' ').trim()
  const match = /^(.+?[。.!?])(\s|$)/.exec(cleaned)
  const sentence = match?.[1] ?? cleaned
  return sentence.slice(0, limit)
}

function domainIndex(entries: readonly LexiconEntry[]): Map<string, LexiconEntry> {
  const index = new Map<string, LexiconEntry>()
  for (const entry of entries) index.set(normalizeTerm(entry.term), entry)
  return index
}

/**
 * Resolve a term through the layer stack.
 * Returns undefined only when every layer misses (including no model port).
 */
export async function lookupTerm(
  term: string,
  ports: LookupPorts,
  context?: string,
  options: LookupOptions = {},
): Promise<LookupResult | undefined> {
  const key = normalizeTerm(term)
  if (key.length === 0) return undefined

  const personal = ports.personal?.get(key)
  if (personal !== undefined) return { term, layer: 'personal', entry: personal }

  const paper = ports.paper?.get(key)
  if (paper !== undefined) return { term, layer: 'paper', entry: paper }

  const domain = ports.domain === undefined ? undefined : domainIndex(ports.domain).get(key)
  if (domain !== undefined) return { term, layer: 'domain', entry: domain }

  const dictionary = ports.dictionary?.(key)
  if (dictionary !== undefined) return { term, layer: 'dictionary', entry: dictionary }

  if (options.localOnly === true || ports.model === undefined) return undefined
  try {
    const explanation = await ports.model(term, context)
    if (explanation.trim().length === 0) return undefined
    const entry: LexiconEntry = {
      term,
      zh: '',
      oneLine: firstSentence(explanation),
      explanation: explanation.trim(),
      source: 'model',
    }
    return { term, layer: 'model', entry }
  } catch (error) {
    if (
      isAppError(error) &&
      (error.code === 'ERR_MODEL_AUTH' || error.code === 'ERR_MODEL_CONFIG')
    ) {
      throw error
    }
    return undefined
  }
}
