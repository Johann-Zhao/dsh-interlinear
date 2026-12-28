/**
 * Offline English→Chinese dictionary (bundled ECDICT subset, MIT).
 * Used for instant single-word translation so a plain word never costs a model call.
 */
import fs from 'node:fs'
import type { LexiconEntry } from '../../shared/lexicon.js'

let cache: Map<string, string> | undefined
let loadFailed = false

const CANDIDATE_URLS = [
  './resources/dict.json',
  '../resources/dict.json',
  '../../../resources/dict.json',
]

function load(): Map<string, string> | undefined {
  if (cache !== undefined) return cache
  if (loadFailed) return undefined
  for (const relative of CANDIDATE_URLS) {
    try {
      const url = new URL(relative, import.meta.url)
      const raw = fs.readFileSync(url, 'utf8')
      const pairs = JSON.parse(raw) as Array<[string, string]>
      const map = new Map<string, string>()
      for (const pair of pairs) {
        if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string') {
          map.set(pair[0].toLowerCase(), pair[1])
        }
      }
      cache = map
      return map
    } catch {
      // try next location
    }
  }
  loadFailed = true
  return undefined
}

/** Candidate base forms for inflected words (papers are full of plurals/participles). */
export function dictionaryVariants(term: string): string[] {
  const word = term.toLowerCase().trim()
  const variants = new Set<string>([word])
  if (word.length > 3 && word.endsWith('ies')) variants.add(`${word.slice(0, -3)}y`)
  if (word.length > 3 && word.endsWith('es')) variants.add(word.slice(0, -2))
  if (word.length > 3 && word.endsWith('s')) variants.add(word.slice(0, -1))
  if (word.length > 4 && word.endsWith('ed')) {
    variants.add(word.slice(0, -2))
    variants.add(word.slice(0, -1))
  }
  if (word.length > 5 && word.endsWith('ing')) {
    variants.add(word.slice(0, -3))
    variants.add(`${word.slice(0, -3)}e`)
  }
  if (word.length > 5 && word.endsWith('ly')) variants.add(word.slice(0, -2))
  return [...variants]
}

export function lookupOfflineDictionary(term: string): LexiconEntry | undefined {
  const dict = load()
  if (dict === undefined) return undefined
  for (const variant of dictionaryVariants(term)) {
    const translation = dict.get(variant)
    if (translation === undefined) continue
    const firstSense = translation.split(/[；;]/)[0]?.trim() ?? translation
    return {
      term,
      zh: firstSense,
      oneLine: translation,
      source: 'dictionary',
    }
  }
  return undefined
}
