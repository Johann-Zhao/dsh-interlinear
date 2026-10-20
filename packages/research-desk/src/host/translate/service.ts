/** Selection translation with glossary consistency, chunking and cache (FR-TRANS-02/03/04). */
import { createHash } from 'node:crypto'
import { appError } from '../../shared/errors.js'
import type { LexiconEntry } from '../../shared/lexicon.js'
import {
  DEFAULT_PHM_GLOSSARY,
  glossaryEntriesFor,
  glossaryVersion,
} from '../content/phm-glossary.js'
import type { LlmTextPort } from '../llm/port.js'
import {
  buildTranslateUserPrompt,
  TRANSLATE_PROMPT_VERSION,
  TRANSLATE_SYSTEM,
} from '../llm/prompts.js'

export interface TranslationCache {
  get(key: string): string | undefined
  set(key: string, value: string): void
}

export interface TranslateDeps {
  llm: LlmTextPort
  cache?: TranslationCache
  glossary?: readonly LexiconEntry[]
  model?: string
  /** Max characters per model call (default 1200). */
  chunkChars?: number
}

export interface TranslateInput {
  text: string
  context?: string
}

export interface TranslateResult {
  translation: string
  cached: boolean
  termsUsed: string[]
  glossaryViolations: string[]
  chunks: number
  promptVersion: string
}

export function translationCacheKey(
  text: string,
  context: string | undefined,
  glossary: readonly LexiconEntry[],
): string {
  const digest = createHash('sha1')
    .update(
      [TRANSLATE_PROMPT_VERSION, glossaryVersion(glossary), context ?? '', text]
        .map((part) => part.replace(/\r\n/g, '\n').trim())
        .join('\u0000'),
    )
    .digest('hex')
  return `translate:${digest}`
}

/** Split into sentence-packed chunks no longer than `maxChars`. */
export function splitSentences(text: string, maxChars: number): string[] {
  const sentences = text
    .replace(/\r\n/g, '\n')
    .trim()
    .split(/(?<=[.!?。！？；;])\s+/)
    .filter((sentence) => sentence.trim().length > 0)
  const chunks: string[] = []
  let current = ''
  for (const sentence of sentences) {
    if (sentence.length > maxChars) {
      if (current.length > 0) {
        chunks.push(current)
        current = ''
      }
      for (let offset = 0; offset < sentence.length; offset += maxChars) {
        chunks.push(sentence.slice(offset, offset + maxChars))
      }
      continue
    }
    if (current.length + sentence.length + 1 > maxChars && current.length > 0) {
      chunks.push(current)
      current = sentence
    } else {
      current = current.length === 0 ? sentence : `${current} ${sentence}`
    }
  }
  if (current.length > 0) chunks.push(current)
  return chunks
}

function glossaryViolationsFor(
  source: string,
  translation: string,
  glossary: readonly LexiconEntry[],
): string[] {
  const lowerSource = source.toLowerCase()
  return glossary
    .filter((entry) => lowerSource.includes(entry.term.toLowerCase()))
    .filter((entry) => !translation.includes(entry.zh))
    .map((entry) => entry.term)
}

async function translateChunk(
  deps: TranslateDeps,
  chunk: string,
  glossary: readonly LexiconEntry[],
  context: string | undefined,
): Promise<string> {
  const request = {
    system: TRANSLATE_SYSTEM,
    user: buildTranslateUserPrompt({
      text: chunk,
      glossary: glossary.map((entry) => ({ term: entry.term, zh: entry.zh })),
      ...(context === undefined ? {} : { context }),
    }),
    ...(deps.model === undefined ? {} : { model: deps.model }),
  }
  const first = (await deps.llm.complete(request)).trim()
  if (glossaryViolationsFor(chunk, first, glossary).length === 0) return first

  // One stricter retry: repeat the required translations verbatim.
  const required = glossary
    .filter((entry) => chunk.toLowerCase().includes(entry.term.toLowerCase()))
    .map((entry) => `${entry.term} => ${entry.zh}`)
    .join('；')
  const second = (
    await deps.llm.complete({
      ...request,
      user: `${required}\n\n${request.user}\n\n注意：必须使用上面给出的术语译法，否则重写。`,
    })
  ).trim()
  return second
}

/**
 * Translate a selection to Chinese, enforcing the glossary and caching by
 * (text, context, glossary version, prompt version).
 */
export async function translateSelection(
  deps: TranslateDeps,
  input: TranslateInput,
): Promise<TranslateResult> {
  const text = input.text.replace(/\r\n/g, '\n').trim()
  if (text.length === 0) {
    throw appError('ERR_VALIDATION', '没有选中任何文字')
  }
  const glossary = deps.glossary ?? DEFAULT_PHM_GLOSSARY
  const relevant = glossaryEntriesFor(text, glossary)
  const key = translationCacheKey(text, input.context, glossary)

  const hit = deps.cache?.get(key)
  if (hit !== undefined) {
    return {
      translation: hit,
      cached: true,
      termsUsed: relevant.map((entry) => entry.term),
      glossaryViolations: [],
      chunks: 0,
      promptVersion: TRANSLATE_PROMPT_VERSION,
    }
  }

  const chunks = splitSentences(text, deps.chunkChars ?? 1200)
  const translated: string[] = []
  const violations = new Set<string>()
  for (const chunk of chunks) {
    const result = await translateChunk(deps, chunk, glossary, input.context)
    translated.push(result)
    for (const term of glossaryViolationsFor(chunk, result, glossary)) violations.add(term)
  }
  const translation = translated.join('')
  deps.cache?.set(key, translation)

  return {
    translation,
    cached: false,
    termsUsed: relevant.map((entry) => entry.term),
    glossaryViolations: [...violations],
    chunks: chunks.length,
    promptVersion: TRANSLATE_PROMPT_VERSION,
  }
}

/** In-memory cache used by the Host process; replaced by a disk cache in M4. */
export function createMemoryCache(): TranslationCache {
  const store = new Map<string, string>()
  return {
    get: (key) => store.get(key),
    set: (key, value) => {
      store.set(key, value)
    },
  }
}
