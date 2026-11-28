/**
 * Per-page Chinese translation for the bilingual reader.
 *
 * Design goals (approved plan):
 * - only pages the reader actually scrolls to are translated (no full-paper job);
 * - no vision model and no image tokens: figures/tables stay in the original canvas;
 * - only filtered body blocks are sent, with a per-page glossary;
 * - every finished page is cached on disk (atomic write) so a second read is free.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ParsedPage, TextBlock } from '../../shared/documents.js'
import { appError } from '../../shared/errors.js'
import type { LexiconEntry } from '../../shared/lexicon.js'
import type {
  PaperTranslationSummary,
  TranslatedPage,
  TranslationSkipReason,
} from '../../shared/translate.js'
import {
  DEFAULT_PHM_GLOSSARY,
  glossaryEntriesFor,
  glossaryVersion,
} from '../content/phm-glossary.js'
import { PARSER_VERSION } from '../ingest/parse.js'
import type { LlmTextPort } from '../llm/port.js'
import { completeJson } from '../llm/port.js'
import { PAPER_TRANSLATE_PROMPT_VERSION, PAPER_TRANSLATE_SYSTEM } from '../llm/prompts.js'
import { vaultPaths } from '../vault/config.js'

export interface PaperTranslateContext {
  id: string
  title: string
  pdfMtimeMs: number
}

export interface TranslatePageDeps {
  llm: LlmTextPort
  glossary?: readonly LexiconEntry[]
  model?: string
  /** Max source characters sent in one model call (default 3000). */
  maxChars?: number
}

interface TranslationFile {
  id: string
  pdfMtimeMs: number
  parserVersion: string
  promptVersion: string
  glossaryVersion: string
  updatedAt: string
  pages: TranslatedPage[]
}

const MAX_PAGE_CHARS = 3000
const CJK_ALL = /[\u3400-\u9fff]/g
const MATH = /[=≈≤≥∑∫√±×÷∞∂∇+-]/g
const REFERENCES_HEADING = /^\s*(?:references|bibliography|acknowledg(?:e)?ments?)\s*$/i
const CAPTION = /^\s*(?:fig(?:ure)?\.?\s*\d+|table\s*\d+)\b/i

function translationFile(vaultRoot: string, id: string): string {
  return path.join(vaultPaths(vaultRoot).translationsDir, `${id}.json`)
}

function sourceHash(page: ParsedPage): string {
  return createHash('sha1').update(page.text.replace(/\r\n/g, '\n').trim()).digest('hex')
}

function countMatches(value: string, regex: RegExp): number {
  return value.match(regex)?.length ?? 0
}

/** CJK-heavy pages (already Chinese) and empty/scanned pages are not translated. */
export function pageSkipReason(page: ParsedPage): TranslationSkipReason | undefined {
  const trimmed = page.text.trim()
  if (trimmed.length < 120) return 'empty'
  const cjkCount = countMatches(trimmed, CJK_ALL)
  const englishWords = trimmed.match(/[A-Za-z]{2,}/g) ?? []
  if (cjkCount / Math.max(1, trimmed.length) > 0.3 && englishWords.length < 40) return 'chinese'
  return undefined
}

/** A page that continues a reference list without a "References" heading. */
export function looksLikeReferencePage(page: ParsedPage): boolean {
  if (page.blocks.length === 0) return false
  const referenceBlocks = page.blocks.filter((block) => /^\s*\[\d{1,4}\]\s+\S/.test(block.text))
  // Inline citations in the body do not start a block; reference entries do.
  return referenceBlocks.length >= 3 && referenceBlocks.length / page.blocks.length >= 0.35
}

export function isReferencesHeading(text: string): boolean {
  return REFERENCES_HEADING.test(text.trim())
}

function hasReferencesContent(page: ParsedPage): boolean {
  return (
    page.blocks.some((block) => isReferencesHeading(block.text)) || looksLikeReferencePage(page)
  )
}

function isCaption(text: string): boolean {
  return CAPTION.test(text)
}

function isHeaderOrFooter(block: TextBlock): boolean {
  const text = block.text.trim()
  if (/^\d{1,4}$/.test(text)) return true
  if (text.length < 12) return false
  return /^(?:advanced engineering informatics|proceedings of|ieee transactions|arxiv|preprint|doi:)/i.test(
    text,
  )
}

/** Bump when block text in the prompt changes. */
export function isSkippableBlock(block: TextBlock): boolean {
  const text = block.text.trim()
  if (text.length === 0) return true
  if (block.headingLevel !== undefined || isCaption(text)) return false
  if (isHeaderOrFooter(block)) return true
  if (text.length < 12) return true
  if (/^algorithm\s*\d+/i.test(text)) return true
  const mathRatio = countMatches(text, MATH) / Math.max(1, text.length)
  if (mathRatio > 0.15) return true
  const nonSpace = text.replace(/\s/g, '')
  const digitRatio = (nonSpace.match(/\d/g)?.length ?? 0) / Math.max(1, nonSpace.length)
  return digitRatio > 0.35 && text.length > 25
}

export interface FilteredPageBlocks {
  blocks: TextBlock[]
  /** True when the page contains a References/Acknowledgement heading. */
  cutAtReferences: boolean
}

/**
 * Blocks that should be translated, in reading order. Without
 * `includeReferences`, everything from a References/Acknowledgement heading
 * onward is left in English.
 */
export function filterPageBlocks(page: ParsedPage, includeReferences = false): FilteredPageBlocks {
  const blocks: TextBlock[] = []
  let cutAtReferences = false
  for (const block of page.blocks) {
    if (!includeReferences && isReferencesHeading(block.text)) {
      cutAtReferences = true
      break
    }
    if (isSkippableBlock(block)) continue
    blocks.push(block)
  }
  return { blocks, cutAtReferences }
}

interface PromptBlock {
  id: string
  text: string
}

function buildPagePrompt(input: {
  title: string
  pageNumber: number
  glossary: ReadonlyArray<{ term: string; zh: string }>
  blocks: PromptBlock[]
}): { system: string; user: string } {
  const glossary =
    input.glossary.length === 0
      ? '（无固定术语）'
      : input.glossary.map((entry) => `${entry.term} => ${entry.zh}`).join('\n')
  const body = input.blocks.map((block) => `[[${block.id}]] ${block.text}`).join('\n')
  return {
    system: PAPER_TRANSLATE_SYSTEM,
    user: `论文标题：${input.title}\n本页：第 ${input.pageNumber} 页\n\n术语表：\n${glossary}\n\n待翻译块：\n${body}\n\n只输出 JSON，例如 {"b1":"译文","b2":"译文"}；键必须与上面的 [[b1]] 等编号一致。`,
  }
}

function parseTranslatedBlocks(raw: unknown): Map<string, string> {
  const result = new Map<string, string>()
  if (typeof raw !== 'object' || raw === null) return result
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'string' && value.trim().length > 0) {
      result.set(key, value.trim())
    }
  }
  return result
}

async function translateBlocks(
  deps: TranslatePageDeps,
  input: {
    title: string
    pageNumber: number
    blocks: TextBlock[]
    glossary: readonly LexiconEntry[]
  },
): Promise<Map<string, string>> {
  const maxChars = deps.maxChars ?? MAX_PAGE_CHARS
  const groups: Array<Array<{ promptId: string; block: TextBlock }>> = []
  let current: Array<{ promptId: string; block: TextBlock }> = []
  let currentChars = 0
  for (const block of input.blocks) {
    const length = block.text.length
    if (current.length > 0 && currentChars + length > maxChars) {
      groups.push(current)
      current = []
      currentChars = 0
    }
    current.push({ promptId: `b${current.length + 1}`, block })
    currentChars += length
  }
  if (current.length > 0) groups.push(current)

  const translated = new Map<string, string>()
  for (const group of groups) {
    const proposal = buildPagePrompt({
      title: input.title,
      pageNumber: input.pageNumber,
      glossary: input.glossary.map((entry) => ({ term: entry.term, zh: entry.zh })),
      blocks: group.map((item) => ({ id: item.promptId, text: item.block.text })),
    })
    const request = {
      system: proposal.system,
      user: proposal.user,
      ...(deps.model === undefined ? {} : { model: deps.model }),
      temperature: 0.2,
    }
    let parsed = parseTranslatedBlocks(await completeJson(deps.llm, request))
    // One retry if the model skipped blocks (still partial results are kept).
    if (group.some((item) => !parsed.has(item.promptId))) {
      parsed = parseTranslatedBlocks(await completeJson(deps.llm, request))
    }
    for (const item of group) {
      const zh = parsed.get(item.promptId)
      if (zh !== undefined) translated.set(item.block.id, zh)
    }
  }
  return translated
}

function readFile(vaultRoot: string, id: string): TranslationFile | undefined {
  const file = translationFile(vaultRoot, id)
  if (!existsSync(file)) return undefined
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as TranslationFile
  } catch {
    return undefined
  }
}

function validFile(
  file: TranslationFile | undefined,
  context: PaperTranslateContext,
  glossary: readonly LexiconEntry[],
): file is TranslationFile {
  return (
    file !== undefined &&
    file.pdfMtimeMs === context.pdfMtimeMs &&
    file.parserVersion === PARSER_VERSION &&
    file.promptVersion === PAPER_TRANSLATE_PROMPT_VERSION &&
    file.glossaryVersion === glossaryVersion(glossary)
  )
}

/** Cached page translations that are still valid for the current PDF and versions. */
export function getTranslationSummary(
  vaultRoot: string,
  context: PaperTranslateContext,
  glossary: readonly LexiconEntry[] = DEFAULT_PHM_GLOSSARY,
): PaperTranslationSummary {
  const file = readFile(vaultRoot, context.id)
  if (!validFile(file, context, glossary)) return { cachedPages: [] }
  return {
    cachedPages: file.pages.map((page) => page.page).sort((a, b) => a - b),
    updatedAt: file.updatedAt,
  }
}

async function writePage(
  vaultRoot: string,
  context: PaperTranslateContext,
  glossary: readonly LexiconEntry[],
  page: TranslatedPage,
): Promise<void> {
  const file = translationFile(vaultRoot, context.id)
  await fs.mkdir(path.dirname(file), { recursive: true })
  const existing = readFile(vaultRoot, context.id)
  const base: TranslationFile = validFile(existing, context, glossary)
    ? existing
    : {
        id: context.id,
        pdfMtimeMs: context.pdfMtimeMs,
        parserVersion: PARSER_VERSION,
        promptVersion: PAPER_TRANSLATE_PROMPT_VERSION,
        glossaryVersion: glossaryVersion(glossary),
        updatedAt: new Date().toISOString(),
        pages: [],
      }
  base.updatedAt = new Date().toISOString()
  base.pages = [...base.pages.filter((item) => item.page !== page.page), page].sort(
    (a, b) => a.page - b.page,
  )
  const temporary = `${file}.tmp`
  await fs.writeFile(temporary, JSON.stringify(base), 'utf8')
  await fs.rename(temporary, file)
}

/**
 * Translate one page (cache first). `force` bypasses a cached page.
 * The caller may pass includeReferences=false (default) to skip references.
 */
export async function translatePaperPage(
  vaultRoot: string,
  context: PaperTranslateContext,
  page: ParsedPage,
  deps: TranslatePageDeps & { includeReferences?: boolean; force?: boolean },
): Promise<TranslatedPage> {
  const glossary = deps.glossary ?? DEFAULT_PHM_GLOSSARY
  const hash = sourceHash(page)
  const includeReferences = deps.includeReferences ?? false
  const referencesPage = hasReferencesContent(page)
  if (deps.force !== true) {
    const file = readFile(vaultRoot, context.id)
    if (validFile(file, context, glossary)) {
      const cached = file.pages.find((item) => item.page === page.page)
      if (
        cached !== undefined &&
        cached.sourceHash === hash &&
        (!referencesPage || (cached.includeReferences ?? false) === includeReferences) &&
        !(cached.skipped === 'references' && !referencesPage)
      ) {
        return cached
      }
    }
  }

  const skip = pageSkipReason(page)
  if (skip !== undefined) {
    const skipped: TranslatedPage = {
      page: page.page,
      sourceHash: hash,
      blocks: [],
      skipped: skip,
      updatedAt: new Date().toISOString(),
    }
    await writePage(vaultRoot, context, glossary, skipped)
    return skipped
  }

  if (!includeReferences && looksLikeReferencePage(page)) {
    const skipped: TranslatedPage = {
      page: page.page,
      sourceHash: hash,
      blocks: [],
      skipped: 'references',
      includeReferences,
      updatedAt: new Date().toISOString(),
    }
    await writePage(vaultRoot, context, glossary, skipped)
    return skipped
  }
  const filtered = filterPageBlocks(page, includeReferences)
  if (!includeReferences && filtered.blocks.length === 0 && filtered.cutAtReferences) {
    const skipped: TranslatedPage = {
      page: page.page,
      sourceHash: hash,
      blocks: [],
      skipped: 'references',
      includeReferences,
      updatedAt: new Date().toISOString(),
    }
    await writePage(vaultRoot, context, glossary, skipped)
    return skipped
  }

  const pageGlossary = glossaryEntriesFor(page.text, glossary)
  let translated = new Map<string, string>()
  if (filtered.blocks.length > 0) {
    translated = await translateBlocks(deps, {
      title: context.title,
      pageNumber: page.page,
      blocks: filtered.blocks,
      glossary: pageGlossary,
    })
  }

  if (translated.size === 0) {
    throw appError('ERR_MODEL_RESPONSE_INVALID', `第 ${page.page} 页没有可用的译文`)
  }

  const result: TranslatedPage = {
    page: page.page,
    sourceHash: hash,
    blocks: filtered.blocks
      .filter((block) => translated.has(block.id))
      .map((block) => ({ id: block.id, zh: translated.get(block.id) as string })),
    includeReferences,
    updatedAt: new Date().toISOString(),
  }
  await writePage(vaultRoot, context, glossary, result)
  return result
}
