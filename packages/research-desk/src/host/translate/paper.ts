/**
 * Per-page Chinese translation for the bilingual reader.
 *
 * Design goals (approved plan):
 * - only pages the reader actually scrolls to are translated (no full-paper job);
 * - no vision model and no image tokens: figures/tables stay in the original canvas;
 * - only filtered body blocks are sent, with a per-page glossary;
 * - every finished page is cached on disk (atomic write) so a second read is free.
 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ParsedPage, TextBlock } from '../../shared/documents.js'
import { appError } from '../../shared/errors.js'
import type { LexiconEntry } from '../../shared/lexicon.js'
import type {
  PaperTranslationSummary,
  TranslatedPage,
  TranslatedUnit,
  TranslatedUnitRole,
  TranslationSkipReason,
} from '../../shared/translate.js'
import {
  analyzePageStructure,
  isHeadingBlock,
  isRunningHeaderOrFooter,
  joinUnitTexts,
  linesOfBlock,
  type PageStructure,
  segmentTranslationBlock,
} from '../../shared/translation-structure.js'
import {
  DEFAULT_PHM_GLOSSARY,
  glossaryEntriesFor,
  glossaryVersion,
} from '../content/phm-glossary.js'
import { PARSER_VERSION } from '../ingest/parse.js'
import type { LlmTextPort } from '../llm/port.js'
import { completeJson } from '../llm/port.js'
import {
  PAPER_TRANSLATE_PROMPT_VERSION,
  PAPER_TRANSLATE_SEGMENTATION_VERSION,
  PAPER_TRANSLATE_SYSTEM,
  PAPER_TRANSLATE_UNIT_SYSTEM,
  PAPER_TRANSLATE_WHOLE_BLOCK_VERSION,
} from '../llm/prompts.js'
import { vaultPaths } from '../vault/config.js'

export interface PaperTranslateContext {
  id: string
  title: string
  pdfMtimeMs: number
}

export interface TranslatePageDeps {
  llm?: LlmTextPort
  glossary?: readonly LexiconEntry[]
  model?: string
  /** Max source characters sent in one model call (default 3000). */
  maxChars?: number
  /** Per-provider-call timeout; a stalled model must not poison the page forever. */
  timeoutMs?: number
}

export interface TranslatePageOptions {
  includeReferences?: boolean
  force?: boolean
  blockBudget?: number
  cacheOnly?: boolean
  /**
   * Reader-visible units/blocks to translate first (e.g. the paragraph on
   * screen or the one a "补译本段" button refers to). Host validates ownership:
   * ids that are not pending on this page are ignored instead of failing.
   */
  priorityIds?: string[]
  /**
   * Soft source-character budget for one batch (docs/25: 400–800 for the first
   * batch). Whole units only: the first selected unit is always included even
   * when it alone exceeds the budget so every request can make progress.
   */
  maxSourceChars?: number
}

/**
 * Choose the next batch of pending items: explicit reader priorities first
 * (only ids that really are pending here, in the order given), then natural
 * reading order. A soft character budget limits the batch without ever
 * splitting a paragraph/unit; if nothing fits the first priority still runs.
 */
export function selectTranslationBatch<T extends { id: string; text: string }>(
  pending: readonly T[],
  options: { blockBudget?: number; maxSourceChars?: number; priorityIds?: readonly string[] },
): T[] {
  if (pending.length === 0) return []
  const budget = Math.max(1, Math.floor(options.blockBudget ?? pending.length))
  const byId = new Map(pending.map((item) => [item.id, item] as const))
  const ordered: T[] = []
  const seen = new Set<string>()
  for (const id of options.priorityIds ?? []) {
    const item = byId.get(id)
    if (item === undefined || seen.has(id)) continue
    ordered.push(item)
    seen.add(id)
  }
  for (const item of pending) {
    if (seen.has(item.id)) continue
    ordered.push(item)
    seen.add(item.id)
  }
  const maxChars = options.maxSourceChars
  if (maxChars === undefined) return ordered.slice(0, budget)
  const batch: T[] = []
  let chars = 0
  for (const item of ordered) {
    if (batch.length >= budget) break
    const length = item.text.trim().length
    if (batch.length > 0 && chars + length > maxChars) continue
    batch.push(item)
    chars += length
  }
  return batch
}

interface TranslationFile {
  id: string
  pdfMtimeMs: number
  parserVersion: string
  promptVersion: string
  /** Present on structured (P1) caches only. */
  segmentationVersion?: string
  glossaryVersion: string
  updatedAt: string
  pages: TranslatedPage[]
}

const MAX_PAGE_CHARS = 3000
export const TRANSLATION_CALL_TIMEOUT_MS = 60_000
const LEGACY_PROMPT_VERSION = 'paper-translate-v1'
const CJK_ALL = /[\u3400-\u9fff]/g
const MATH = /[=≈≤≥∑∫√±×÷∞∂∇+\-\u0370-\u03ff\u2190-\u21ff\u2200-\u22ff\u27c0-\u27ef\u27f0-\u27ff]/g
const EQUATION_LABEL = /^\s*(?:log|ln|exp|sin|cos|tan|max|min|arg)\b.*\(\d{1,2}[a-z]?\)\.?\s*$/i
const CONTRIBUTOR_LINE = /^(?:(?:core\s+)?contributors?\b|advisor\b|core contribution\b)[^.!?]*$/iu
const REFERENCES_HEADING =
  /^\s*(?:\d+(?:\.\d+)*\.?\s+)?(?:references|bibliography|acknowledg(?:e)?ments?)\s*[:.]?\s*$/i
const REFERENCE_ENTRY = /^\s*\[\d{1,4}\]\s+\S/
const AUTHOR_YEAR_START = /^\s*\p{Lu}[\p{L}'’-]+,\s*\p{Lu}\.?(?:\s|,)/u
const REFERENCE_SIGNAL = /(?:\b(?:19|20)\d{2}[a-z]?\b|arXiv|doi\.org|https?:\/\/|et al\.)/i
const CAPTION = /^\s*(?:fig(?:ure)?\.?\s*\d+|table\s*\d+)\s*[:.]/i
const TABLE_CAPTION = /^\s*table\s*\d+\s*[:.]/i
const DEMO_TOKEN = /<(?:eos|bos|pad|unk)>/i
const AUTHOR_EMAIL = /[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/i

function translationFile(
  vaultRoot: string,
  id: string,
  promptVersion: string = PAPER_TRANSLATE_PROMPT_VERSION,
): string {
  const dir = vaultPaths(vaultRoot).translationsDir
  return promptVersion === LEGACY_PROMPT_VERSION
    ? path.join(dir, `${id}.json`)
    : path.join(dir, promptVersion, `${id}.json`)
}

function sourceHash(page: ParsedPage): string {
  return createHash('sha1')
    .update(JSON.stringify([page.text, page.blocks.map(({ id, text }) => [id, text])]))
    .digest('hex')
}

function countMatches(value: string, regex: RegExp): number {
  return value.match(regex)?.length ?? 0
}

/** CJK-heavy pages (already Chinese) and empty/scanned pages are not translated. */
export function pageSkipReason(page: ParsedPage): TranslationSkipReason | undefined {
  const trimmed = page.text.trim()
  if (trimmed.length < 12 && !page.blocks.some((block) => block.headingLevel !== undefined)) {
    return 'empty'
  }
  const cjkCount = countMatches(trimmed, CJK_ALL)
  const englishWords = trimmed.match(/[A-Za-z]{2,}/g) ?? []
  if (cjkCount / Math.max(1, trimmed.length) > 0.3 && englishWords.length < 40) return 'chinese'
  return undefined
}

/** A page that continues a reference list without a "References" heading. */
export function looksLikeReferencePage(page: ParsedPage): boolean {
  const body = page.blocks.filter((block) => !isHeaderOrFooter(block) && block.text.trim() !== '')
  const first = body[0]
  if (first === undefined) return false
  const entries = page.lines.length > 0 ? page.lines : body
  if (
    REFERENCE_ENTRY.test(first.text) &&
    entries.filter((entry) => REFERENCE_ENTRY.test(entry.text)).length >= 2 &&
    body.filter((block) => REFERENCE_ENTRY.test(block.text)).length / body.length >= 0.5
  ) {
    return true
  }
  // Many journals use author-year reference lists without [n] markers. A
  // continuation page has no "References" heading, so recognize it by dense
  // author-initial line starts plus years/arXiv/DOIs/URLs. Body pages contain
  // citations too, but almost never start 15% of their lines with "Surname, I.".
  const nonEmpty = entries.filter((entry) => entry.text.trim() !== '')
  if (nonEmpty.length < 6) return false
  const authorLines = nonEmpty.filter((entry) => AUTHOR_YEAR_START.test(entry.text)).length
  const datedLines = nonEmpty.filter((entry) => REFERENCE_SIGNAL.test(entry.text)).length
  return (
    authorLines >= Math.max(2, nonEmpty.length * 0.15) &&
    datedLines >= Math.max(2, nonEmpty.length * 0.1)
  )
}

export function isReferencesHeading(text: string): boolean {
  return REFERENCES_HEADING.test(text.trim())
}

function hasReferencesContent(page: ParsedPage): boolean {
  return page.blocks.some((block) => startsReferences(page, block)) || looksLikeReferencePage(page)
}

function startsReferences(page: ParsedPage, block: TextBlock): boolean {
  if (isReferencesHeading(block.text)) return true
  const firstLine = page.lines.find((line) => line.start === block.start)
  return firstLine !== undefined && isReferencesHeading(firstLine.text)
}

function isCaption(text: string): boolean {
  return CAPTION.test(text)
}

function tableCaptionText(page: ParsedPage, block: TextBlock): string {
  if (!TABLE_CAPTION.test(block.text)) return block.text
  const lines = page.lines.filter((line) => line.start >= block.start && line.end <= block.end)
  const tableStarts = lines.findIndex((line, index) => {
    const previous = lines[index - 1]
    return (
      previous !== undefined &&
      /[.!?]$/.test(previous.text) &&
      previous.rect.y - line.rect.y > previous.fontSize * 2 &&
      line.fontSize <= previous.fontSize
    )
  })
  return tableStarts < 0
    ? block.text
    : lines
        .slice(0, tableStarts)
        .map(({ text }) => text)
        .join(' ')
}

function isHeaderOrFooter(block: TextBlock): boolean {
  const text = block.text.trim()
  if (/^\d{1,4}$/.test(text)) return true
  if (text.length < 12) return false
  return /^(?:advanced engineering informatics|proceedings of|ieee transactions|arxiv\s*:|preprint\b|doi\s*:)/i.test(
    text,
  )
}

/** Bump when block text in the prompt changes. */
export function isSkippableBlock(block: TextBlock): boolean {
  const text = block.text.trim()
  if (text.length === 0) return true
  if (isHeaderOrFooter(block) || block.rect.height <= 0 || DEMO_TOKEN.test(text)) return true
  if (isCaption(text)) return false
  if (!/\p{L}/u.test(text)) return true
  if (/^algorithm\s*\d+/i.test(text)) return true
  if (EQUATION_LABEL.test(text) || CONTRIBUTOR_LINE.test(text)) return true
  if (
    /^(?:[\p{L}\d_. -]+\([^)]*\)|[\p{L}\d_]+)\s*=/u.test(text) &&
    !/(?:\p{L}{2,}\s+){4}\p{L}{2,}/u.test(text)
  )
    return true
  const mathRatio = countMatches(text, MATH) / Math.max(1, text.length)
  if (mathRatio > 0.15) return true
  if (text.length <= 180 && /[=≈→←∑∫√]/u.test(text) && !/[.!?]["'”’)\]]*\s*$/u.test(text)) {
    return true
  }
  const nonSpace = text.replace(/\s/g, '')
  const digitRatio = (nonSpace.match(/\d/g)?.length ?? 0) / Math.max(1, nonSpace.length)
  if (digitRatio > 0.35) return true
  return block.headingLevel === undefined && text.length < 12
}

/** Text positioned inside a figure or table can be part of the PDF text layer. */
function visualContent(page: ParsedPage): Set<string> {
  const labels = new Set<string>()
  const blocks = page.blocks
  let tableRightAfterCaption = false
  let captionEnd: ParsedPage['lines'][number] | undefined
  let endOfDemo = -1
  let pseudocodeFont: number | undefined
  const lineByStart = new Map(page.lines.map((line) => [line.start, line]))
  for (const [index, block] of blocks.entries()) {
    const text = block.text.trim()
    const line = lineByStart.get(block.start)
    if (
      /\balgorithm\s+\d+\b/i.test(text) &&
      text.length < 95 &&
      line !== undefined &&
      !/[.!?]$/.test(text)
    ) {
      labels.add(block.id)
      pseudocodeFont = line.fontSize
      continue
    }
    if (pseudocodeFont !== undefined && line !== undefined && line.fontSize < pseudocodeFont * 0.85)
      labels.add(block.id)
    else pseudocodeFont = undefined
    if (isCaption(text)) {
      tableRightAfterCaption = TABLE_CAPTION.test(text)
      captionEnd = page.lines.find((candidate) => candidate.end === block.end)
      if (!tableRightAfterCaption && line !== undefined) {
        for (const previous of blocks.slice(0, index).reverse()) {
          const previousLine = lineByStart.get(previous.start)
          if (previousLine === undefined || previousLine.fontSize > line.fontSize * 0.82) break
          labels.add(previous.id)
        }
      }
      continue
    }
    if (
      line !== undefined &&
      captionEnd !== undefined &&
      Math.abs(captionEnd.rect.x - line.rect.x) < captionEnd.fontSize &&
      captionEnd.rect.y - line.rect.y > 0 &&
      captionEnd.rect.y - line.rect.y < captionEnd.fontSize * 1.55 &&
      line.fontSize <= captionEnd.fontSize
    ) {
      captionEnd = page.lines.find((candidate) => candidate.end === block.end)
      continue
    }
    captionEnd = undefined
    if (DEMO_TOKEN.test(text) && index >= endOfDemo) {
      endOfDemo = blocks.findIndex((candidate, next) => next > index && isCaption(candidate.text))
    }
    if (index < endOfDemo) labels.add(block.id)
    if (tableRightAfterCaption) {
      // Paragraphs and numbered sections mark the return to prose. A period in
      // a decimal value or model name does not count as sentence punctuation.
      const prose =
        /[.!?](?:\s|$)/.test(text.replace(/\b\d+\./g, '')) &&
        /(?:\p{L}{2,}\s+){4}\p{L}{2,}/u.test(text)
      const section = /^\d+(?:\.\d+)*\.?\s+\p{L}/u.test(text) && block.headingLevel !== undefined
      if (prose || section || startsReferences(page, block)) tableRightAfterCaption = false
      else labels.add(block.id)
    }
  }
  // A figure label may be the sole text above the caption on a figure-led page.
  const [first, second] = blocks
  if (
    first !== undefined &&
    second !== undefined &&
    /^fig(?:ure)?\b/i.test(second.text) &&
    isCaption(second.text) &&
    first.headingLevel === undefined &&
    first.text.length < 90 &&
    !/[.!?]$/.test(first.text) &&
    first.rect.y - second.rect.y > page.height * 0.12
  )
    labels.add(first.id)
  return labels
}

export interface FilteredPageBlocks {
  blocks: TextBlock[]
  /** True when the page contains a References/Acknowledgement heading. */
  cutAtReferences: boolean
  /**
   * Blocks deliberately kept in the original language, with the reason the
   * filter applied. Lets diagnostics/coverage avoid counting skipped prose as done.
   */
  skipped?: Array<{ id: string; reason: string }>
}

/**
 * Blocks that should be translated, in reading order. Without
 * `includeReferences`, everything from a References/Acknowledgement heading
 * onward is left in English.
 */
export function filterPageBlocks(page: ParsedPage, includeReferences = false): FilteredPageBlocks {
  const blocks: TextBlock[] = []
  const skipped: Array<{ id: string; reason: string }> = []
  const labels = visualContent(page)
  const structure = page.lines.length > 0 ? analyzePageStructure(page) : undefined
  const lineSizes = new Map(page.lines.map((line) => [line.start, line.fontSize]))
  const abstract =
    page.page === 1 ? page.blocks.findIndex((block) => /^abstract\b/i.test(block.text)) : -1
  const authorDetails =
    abstract > 0
      ? page.blocks.findIndex((block, index) => index < abstract && AUTHOR_EMAIL.test(block.text))
      : -1
  const frontLines =
    abstract > 0
      ? new Map(page.lines.map((line) => [line.start, line.fontSize]))
      : new Map<number, number>()
  const frontBlocks = page.blocks.slice(0, Math.max(0, abstract))
  const titleSize = Math.max(
    0,
    ...frontBlocks
      .filter((block) => block.headingLevel !== undefined && !isHeaderOrFooter(block))
      .map((block) => frontLines.get(block.start) ?? 0),
  )
  const titleEnd = frontBlocks.reduce(
    (end, block, index) =>
      (frontLines.get(block.start) ?? 0) >= titleSize * 0.95 &&
      !isHeaderOrFooter(block) &&
      block.headingLevel !== undefined
        ? index
        : end,
    -1,
  )
  let cutAtReferences = false
  for (const [index, block] of page.blocks.entries()) {
    if (!includeReferences && startsReferences(page, block)) {
      cutAtReferences = true
      break
    }
    if (structure !== undefined && isRunningHeaderOrFooter(page, block, structure)) {
      skipped.push({ id: block.id, reason: 'running-header' })
      continue
    }
    const titleMetadata =
      titleSize > 0 &&
      index > titleEnd &&
      index < abstract &&
      (frontLines.get(block.start) ?? titleSize) < titleSize * 0.84 &&
      !isCaption(block.text) &&
      !/[.!?]$/.test(block.text)
    const author =
      index < abstract &&
      authorDetails >= 0 &&
      (index >= authorDetails ||
        (index === authorDetails - 1 &&
          /\b(?:university|institute|department|laboratory)\b/i.test(block.text)))
    if (author) {
      skipped.push({ id: block.id, reason: 'author-affiliation' })
      continue
    }
    if (titleMetadata) {
      skipped.push({ id: block.id, reason: 'front-matter' })
      continue
    }
    if (labels.has(block.id)) {
      skipped.push({ id: block.id, reason: 'figure-or-table-label' })
      continue
    }
    const lineSize = lineSizes.get(block.start)
    if (
      structure !== undefined &&
      block.headingLevel === undefined &&
      !isCaption(block.text) &&
      lineSize !== undefined &&
      lineSize < structure.bodySize * 0.68
    ) {
      skipped.push({ id: block.id, reason: 'figure-or-table-label' })
      continue
    }
    if (isSkippableBlock(block)) {
      skipped.push({ id: block.id, reason: 'non-prose' })
      continue
    }
    const figureLabel = /\s*\p{Lu}[\p{Ll}]+-\p{Lu}[\p{Ll}]+\s+[Ll]ayer\s*\d+\s*$/u.exec(block.text)
    if (figureLabel !== null && labels.size > 0) {
      const text = block.text.slice(0, figureLabel.index).trim()
      if (text !== '') blocks.push({ ...block, text })
      continue
    }
    const text = tableCaptionText(page, block)
    blocks.push(text === block.text ? block : { ...block, text })
  }
  return { blocks, cutAtReferences, ...(skipped.length === 0 ? {} : { skipped }) }
}

/**
 * Read-only compatibility view of a whole-block v2 cache page. Old caches were
 * produced before figure-label/non-prose filtering and before author-year
 * reference pages were recognized. Recompute both from the current parsed page
 * so those stale blocks are left in the original language instead of being
 * counted as failed in-place layout. The cache file itself is never changed.
 */
export function legacyCachedPageView(
  page: ParsedPage,
  cached: TranslatedPage,
  includeReferences = false,
): TranslatedPage {
  if (cached.skipped !== undefined) return cached
  const hasReferences = hasReferencesContent(page)
  const filtered = filterPageBlocks(page, includeReferences)
  if (
    !includeReferences &&
    (looksLikeReferencePage(page) || (filtered.blocks.length === 0 && filtered.cutAtReferences))
  ) {
    return {
      page: cached.page,
      sourceHash: cached.sourceHash,
      blocks: [],
      skipped: 'references',
      includeReferences: false,
      hasReferences: true,
      updatedAt: cached.updatedAt,
    }
  }
  const allowed = new Set(filtered.blocks.map((block) => block.id))
  const blocks = cached.blocks.filter((block) => allowed.has(block.id))
  const retainedBlockIds = cached.blocks
    .filter((block) => !allowed.has(block.id))
    .map((block) => block.id)
  const { missingBlockIds: previousMissing, ...rest } = cached
  const missingBlockIds = previousMissing?.filter((id) => allowed.has(id))
  return {
    ...rest,
    ...(hasReferences ? { hasReferences: true } : {}),
    blocks,
    ...(missingBlockIds !== undefined && missingBlockIds.length > 0 ? { missingBlockIds } : {}),
    ...(retainedBlockIds.length > 0 ? { retainedBlockIds } : {}),
  }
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
  system?: string
}): { system: string; user: string } {
  const glossary =
    input.glossary.length === 0
      ? '（无固定术语）'
      : input.glossary.map((entry) => `${entry.term} => ${entry.zh}`).join('\n')
  const body = input.blocks.map((block) => `[[${block.id}]] ${block.text}`).join('\n')
  return {
    system: input.system ?? PAPER_TRANSLATE_SYSTEM,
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
  deps: TranslatePageDeps & { llm: LlmTextPort },
  input: {
    title: string
    pageNumber: number
    blocks: TextBlock[]
    glossary: readonly LexiconEntry[]
  },
): Promise<{ translated: Map<string, string>; error: unknown }> {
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
  let error: unknown
  const timeoutMs = Math.max(1, deps.timeoutMs ?? TRANSLATION_CALL_TIMEOUT_MS)
  for (const group of groups) {
    let timedOut = false
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const missing = group.filter((item) => !translated.has(item.block.id))
      if (missing.length === 0) break
      const proposal = buildPagePrompt({
        title: input.title,
        pageNumber: input.pageNumber,
        glossary: input.glossary.map((entry) => ({ term: entry.term, zh: entry.zh })),
        blocks: missing.map((item) => ({ id: item.promptId, text: item.block.text })),
      })
      const timeoutSignal = AbortSignal.timeout(timeoutMs)
      try {
        const parsed = parseTranslatedBlocks(
          await completeJson(
            deps.llm,
            {
              ...proposal,
              ...(deps.model === undefined ? {} : { model: deps.model }),
              temperature: 0.2,
            },
            { retries: 0, signal: timeoutSignal },
          ),
        )
        for (const item of missing) {
          const zh = parsed.get(item.promptId)
          if (zh !== undefined) translated.set(item.block.id, zh)
        }
      } catch (failure) {
        if (timeoutSignal.aborted) {
          error = appError(
            'ERR_MODEL_TIMEOUT',
            `翻译模型超过 ${Math.round(timeoutMs / 1000)} 秒没有完成，本批已停止；已译部分会保留，可稍后重试`,
          )
          timedOut = true
          break
        }
        error = failure
      }
    }
    if (timedOut) break
  }
  return { translated, error }
}

function readFile(file: string): TranslationFile | undefined {
  if (!existsSync(file)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as TranslationFile | null
    return parsed !== null && Array.isArray(parsed.pages) ? parsed : undefined
  } catch {
    return undefined
  }
}

function validFile(
  file: TranslationFile | undefined,
  context: PaperTranslateContext,
  glossary: readonly LexiconEntry[],
  promptVersion = PAPER_TRANSLATE_PROMPT_VERSION,
  segmentationVersion?: string,
): file is TranslationFile {
  return (
    file !== undefined &&
    file.id === context.id &&
    file.pdfMtimeMs === context.pdfMtimeMs &&
    file.parserVersion === PARSER_VERSION &&
    file.promptVersion === promptVersion &&
    (segmentationVersion === undefined || file.segmentationVersion === segmentationVersion) &&
    file.glossaryVersion === glossaryVersion(glossary)
  )
}

/** Cached page translations that are still valid for the current PDF and versions. */
export interface TranslationSummaryOptions {
  /** Whether reference pages are wanted; reference-bearing pages are judged per variant. */
  includeReferences?: boolean
}

export function getTranslationSummary(
  vaultRoot: string,
  context: PaperTranslateContext,
  glossary: readonly LexiconEntry[] = DEFAULT_PHM_GLOSSARY,
  options: TranslationSummaryOptions = {},
): PaperTranslationSummary {
  const includeReferences = options.includeReferences === true
  const segmentedStored = readFile(
    translationFile(vaultRoot, context.id, PAPER_TRANSLATE_PROMPT_VERSION),
  )
  const segmented = validFile(
    segmentedStored,
    context,
    glossary,
    PAPER_TRANSLATE_PROMPT_VERSION,
    PAPER_TRANSLATE_SEGMENTATION_VERSION,
  )
    ? segmentedStored
    : undefined
  const wholeStored = readFile(
    translationFile(vaultRoot, context.id, PAPER_TRANSLATE_WHOLE_BLOCK_VERSION),
  )
  const whole = validFile(wholeStored, context, glossary, PAPER_TRANSLATE_WHOLE_BLOCK_VERSION)
    ? wholeStored
    : undefined
  const legacyStored = readFile(translationFile(vaultRoot, context.id, LEGACY_PROMPT_VERSION))
  const legacy = validFile(legacyStored, context, glossary, LEGACY_PROMPT_VERSION)
    ? legacyStored
    : undefined
  if (segmented === undefined && whole === undefined && legacy === undefined) {
    return { cachedPages: [] }
  }
  const complete = new Set<number>()
  const partial = new Set<number>()
  const compatible = (page: Pick<TranslatedPage, 'hasReferences' | 'includeReferences'>): boolean =>
    page.hasReferences !== true || Boolean(page.includeReferences) === includeReferences
  for (const file of [segmented, whole]) {
    for (const page of file?.pages ?? []) {
      if (!compatible(page)) continue
      const done = !page.missingBlockIds?.length && !page.missingUnitIds?.length
      if (done) {
        complete.add(page.page)
        partial.delete(page.page)
      } else if (!complete.has(page.page)) {
        partial.add(page.page)
      }
    }
  }
  // Legacy v1 caches can supply individual blocks; eligibility and coverage are
  // verified against the parsed source when the page is requested.
  for (const page of legacy?.pages ?? []) {
    if (!complete.has(page.page) && !partial.has(page.page) && page.blocks.length > 0) {
      partial.add(page.page)
    }
  }
  const partialPages = [...partial].sort((a, b) => a - b)
  return {
    cachedPages: [...complete].sort((a, b) => a - b),
    ...(partialPages.length === 0 ? {} : { partialPages }),
    ...(segmented !== undefined
      ? { updatedAt: segmented.updatedAt }
      : whole !== undefined
        ? { updatedAt: whole.updatedAt }
        : legacy !== undefined
          ? { updatedAt: legacy.updatedAt }
          : {}),
  }
}

async function writePage(
  vaultRoot: string,
  context: PaperTranslateContext,
  glossary: readonly LexiconEntry[],
  page: TranslatedPage,
  promptVersion: string = PAPER_TRANSLATE_PROMPT_VERSION,
  segmentationVersion?: string,
): Promise<void> {
  const file = translationFile(vaultRoot, context.id, promptVersion)
  await fs.mkdir(path.dirname(file), { recursive: true })
  const existing = readFile(file)
  const base: TranslationFile = validFile(
    existing,
    context,
    glossary,
    promptVersion,
    segmentationVersion,
  )
    ? existing
    : {
        id: context.id,
        pdfMtimeMs: context.pdfMtimeMs,
        parserVersion: PARSER_VERSION,
        promptVersion,
        ...(segmentationVersion === undefined ? {} : { segmentationVersion }),
        glossaryVersion: glossaryVersion(glossary),
        updatedAt: new Date().toISOString(),
        pages: [],
      }
  base.updatedAt = new Date().toISOString()
  base.pages = [...base.pages.filter((item) => !samePageVariant(item, page)), page].sort(
    (a, b) => a.page - b.page,
  )
  const temporary = `${file}.${randomUUID()}.tmp`
  // Keep the read/modify/write synchronous after mkdir. Requests for separate
  // pages can complete at the same time without dropping each other's entries.
  try {
    writeFileSync(temporary, JSON.stringify(base), 'utf8')
    renameSync(temporary, file)
  } finally {
    rmSync(temporary, { force: true })
  }
}

function samePageVariant(
  a: Pick<TranslatedPage, 'page' | 'includeReferences'>,
  b: Pick<TranslatedPage, 'page' | 'includeReferences'>,
): boolean {
  return a.page === b.page && Boolean(a.includeReferences) === Boolean(b.includeReferences)
}

const runningPages = new Map<string, Promise<TranslatedPage>>()

/**
 * Translate one page (cache first). `force` bypasses a cached page.
 * The caller may pass includeReferences=false (default) to skip references.
 */
export async function translatePaperPage(
  vaultRoot: string,
  context: PaperTranslateContext,
  page: ParsedPage,
  deps: TranslatePageDeps & TranslatePageOptions,
): Promise<TranslatedPage> {
  if (deps.cacheOnly === true) return translateCachedPage(vaultRoot, context, page, deps)
  const key = JSON.stringify([vaultRoot, context.id, page.page])
  const previous = runningPages.get(key)
  const task = (previous === undefined ? Promise.resolve() : previous.catch(() => undefined)).then(
    () => translateCachedPage(vaultRoot, context, page, deps),
  )
  runningPages.set(key, task)
  try {
    return await task
  } finally {
    if (runningPages.get(key) === task) runningPages.delete(key)
  }
}

/** Whole-block v2 pipeline, kept for old caches and their partial continuations. */
async function legacyTranslateCachedPage(
  vaultRoot: string,
  context: PaperTranslateContext,
  page: ParsedPage,
  deps: TranslatePageDeps & TranslatePageOptions,
): Promise<TranslatedPage> {
  const glossary = deps.glossary ?? DEFAULT_PHM_GLOSSARY
  const hash = sourceHash(page)
  const hasReferences = hasReferencesContent(page)
  const includeReferences = hasReferences && deps.includeReferences === true
  const variant = { page: page.page, includeReferences }
  const wholeVersion = PAPER_TRANSLATE_WHOLE_BLOCK_VERSION
  const file = readFile(translationFile(vaultRoot, context.id, wholeVersion))
  const cachedPages = validFile(file, context, glossary, wholeVersion)
    ? file.pages.filter((item) => item.sourceHash === hash && item.page === page.page)
    : []
  const cached = cachedPages.find((item) => samePageVariant(item, variant))
  const force = deps.cacheOnly !== true && deps.force === true
  if (
    !force &&
    cached !== undefined &&
    (deps.cacheOnly === true || !cached.missingBlockIds?.length)
  ) {
    return legacyCachedPageView(page, cached, includeReferences)
  }

  const filtered = filterPageBlocks(page, includeReferences)
  const skip =
    !includeReferences &&
    (looksLikeReferencePage(page) || (filtered.blocks.length === 0 && filtered.cutAtReferences))
      ? 'references'
      : (pageSkipReason(page) ?? (filtered.blocks.length === 0 ? 'empty' : undefined))
  const base = {
    ...variant,
    sourceHash: hash,
    ...(hasReferences ? { hasReferences: true } : {}),
    updatedAt: new Date().toISOString(),
  }
  if (skip !== undefined) {
    const skipped: TranslatedPage = {
      ...base,
      blocks: [],
      skipped: skip,
    }
    if (deps.cacheOnly !== true) {
      await writePage(vaultRoot, context, glossary, skipped, wholeVersion)
    }
    return skipped
  }

  const fallback = cached ?? cachedPages.find((item) => item.skipped === undefined)
  const originalTexts = new Map(page.blocks.map(({ id, text }) => [id, text]))
  const translated = new Map<string, string>()
  if (cached === undefined) {
    const legacy = readFile(translationFile(vaultRoot, context.id, LEGACY_PROMPT_VERSION))
    if (validFile(legacy, context, glossary, LEGACY_PROMPT_VERSION)) {
      const legacyHash = createHash('sha1')
        .update(page.text.replace(/\r\n/g, '\n').trim())
        .digest('hex')
      const legacyPage = legacy.pages.find(
        (item) => item.page === page.page && item.sourceHash === legacyHash,
      )
      const reusableIds = new Set(
        filtered.blocks
          .filter(({ id, text }) => text === originalTexts.get(id))
          .map(({ id }) => id),
      )
      for (const { id, zh } of legacyPage?.blocks ?? []) {
        if (reusableIds.has(id) && typeof zh === 'string' && zh.trim() !== '')
          translated.set(id, zh)
      }
    }
  }
  for (const { id, zh } of fallback?.blocks ?? []) translated.set(id, zh)
  const previousMissing = new Set(fallback?.missingBlockIds)
  const pending = filtered.blocks.filter(
    (block) => force || previousMissing.has(block.id) || !translated.has(block.id),
  )
  if (deps.cacheOnly !== true && deps.llm === undefined && translated.size === 0) {
    throw appError('ERR_MODEL_TIMEOUT', '模型不可用：请检查 Harness 的模型配置')
  }
  let refreshed = new Map<string, string>()
  if (deps.cacheOnly !== true && deps.llm !== undefined && pending.length > 0) {
    const result = await translateBlocks(
      { ...deps, llm: deps.llm },
      {
        title: context.title,
        pageNumber: page.page,
        blocks: selectTranslationBatch(pending, {
          blockBudget: deps.blockBudget,
          ...(deps.maxSourceChars === undefined ? {} : { maxSourceChars: deps.maxSourceChars }),
          ...(deps.priorityIds === undefined ? {} : { priorityIds: deps.priorityIds }),
        }),
        glossary: glossaryEntriesFor(page.text, glossary),
      },
    )
    refreshed = result.translated
    if (refreshed.size === 0 && translated.size === 0) {
      throw (
        result.error ?? appError('ERR_MODEL_RESPONSE_INVALID', `第 ${page.page} 页没有可用的译文`)
      )
    }
    for (const [id, zh] of refreshed) translated.set(id, zh)
  }

  const missingBlockIds = pending
    .filter((block) => !refreshed.has(block.id))
    .map((block) => block.id)
  const result: TranslatedPage = {
    ...base,
    blocks: filtered.blocks.flatMap(({ id, text }) => {
      const zh = translated.get(id)
      if (zh === undefined) return []
      return [{ id, zh, ...(text === originalTexts.get(id) ? {} : { sourceText: text }) }]
    }),
    ...(missingBlockIds.length === 0 ? {} : { missingBlockIds }),
  }
  if (deps.cacheOnly !== true && (deps.llm !== undefined || translated.size > 0)) {
    await writePage(vaultRoot, context, glossary, result, wholeVersion)
  }
  return result
}

interface PlannedUnit {
  id: string
  parentId: string
  start: number
  end: number
  role: TranslatedUnitRole
  /** Single-line text sent to the model. */
  text: string
  /** Exact source fragment sent for this unit (also used by the client locator). */
  sourceText: string
}

function normalizeForCompare(value: string): string {
  return value.normalize('NFKC').replace(/[\s\u00ad\u200b\ufeff]/gu, '')
}

function wholeBlockRole(
  page: ParsedPage,
  block: TextBlock,
  structure: PageStructure,
): TranslatedUnitRole {
  if (/^\s*(?:fig(?:ure)?\.?|table)\s*\d+\b/i.test(block.text)) return 'caption'
  if (isHeadingBlock(page, block, structure)) return 'heading'
  const indexes = linesOfBlock(page, block)
  if (block.headingLevel !== undefined && indexes.length === 1 && block.text.length <= 160) {
    return 'heading'
  }
  if (/^\s*[•·▪◦●‣–—-]\s+/u.test(block.text)) return 'list'
  return 'body'
}

/**
 * Plan the independently translatable units of one filtered block. Offsets stay
 * in the original parsed page; a filtered block (trimmed caption prefix etc.)
 * becomes one honest unit over exactly the sent text.
 */
function planUnitsForBlock(
  page: ParsedPage,
  block: TextBlock,
  structure: PageStructure,
  originalTexts: ReadonlyMap<string, string>,
): PlannedUnit[] {
  const filteredText = block.text.trim()
  const segments = segmentTranslationBlock(page, block, structure)
  const linesJoined = segments.map((segment) => segment.text).join('\n')
  if (normalizeForCompare(linesJoined) !== normalizeForCompare(filteredText)) {
    return [
      {
        id: `${block.id}-u0`,
        parentId: block.id,
        start: block.start,
        end: block.end,
        role: wholeBlockRole(page, block, structure),
        text: filteredText,
        sourceText: filteredText,
      },
    ]
  }
  const units: PlannedUnit[] = []
  for (const [ordinal, segment] of segments.entries()) {
    const text = segment.text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== '')
      .join(' ')
    if (text === '') continue
    units.push({
      id: `${block.id}-u${ordinal}`,
      parentId: block.id,
      start: segment.start,
      end: segment.end,
      role: segment.role,
      text,
      sourceText: text,
    })
  }
  if (units.length === 0) {
    const role = wholeBlockRole(page, block, structure)
    const original = originalTexts.get(block.id) ?? filteredText
    return [
      {
        id: `${block.id}-u0`,
        parentId: block.id,
        start: block.start,
        end: block.end,
        role,
        text: filteredText || original,
        sourceText: filteredText || original,
      },
    ]
  }
  return units
}

/**
 * Translate prompt items (units or legacy blocks) through the shared batch
 * prompt: keys are local b1..bn, every returned id is validated non-empty, a
 * second attempt inside the group asks only for what is still missing.
 */
async function translatePromptItems(
  deps: TranslatePageDeps & { llm: LlmTextPort },
  input: {
    title: string
    pageNumber: number
    items: ReadonlyArray<{ id: string; text: string }>
    glossary: readonly LexiconEntry[]
    system: string
  },
): Promise<{ translated: Map<string, string>; error: unknown }> {
  const maxChars = deps.maxChars ?? MAX_PAGE_CHARS
  const groups: Array<Array<{ promptId: string; item: { id: string; text: string } }>> = []
  let current: Array<{ promptId: string; item: { id: string; text: string } }> = []
  let currentChars = 0
  for (const item of input.items) {
    const length = item.text.length
    if (current.length > 0 && currentChars + length > maxChars) {
      groups.push(current)
      current = []
      currentChars = 0
    }
    current.push({ promptId: `b${current.length + 1}`, item })
    currentChars += length
  }
  if (current.length > 0) groups.push(current)

  const translated = new Map<string, string>()
  let error: unknown
  const timeoutMs = Math.max(1, deps.timeoutMs ?? TRANSLATION_CALL_TIMEOUT_MS)
  for (const group of groups) {
    let timedOut = false
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const missing = group.filter((item) => !translated.has(item.item.id))
      if (missing.length === 0) break
      const proposal = buildPagePrompt({
        title: input.title,
        pageNumber: input.pageNumber,
        glossary: input.glossary.map((entry) => ({ term: entry.term, zh: entry.zh })),
        blocks: missing.map((item) => ({ id: item.promptId, text: item.item.text })),
        system: input.system,
      })
      const timeoutSignal = AbortSignal.timeout(timeoutMs)
      try {
        const parsed = parseTranslatedBlocks(
          await completeJson(
            deps.llm,
            {
              ...proposal,
              ...(deps.model === undefined ? {} : { model: deps.model }),
              temperature: 0.2,
            },
            { retries: 0, signal: timeoutSignal },
          ),
        )
        for (const item of missing) {
          const zh = parsed.get(item.promptId)
          if (zh !== undefined) translated.set(item.item.id, zh)
        }
      } catch (failure) {
        if (timeoutSignal.aborted) {
          error = appError(
            'ERR_MODEL_TIMEOUT',
            `翻译模型超过 ${Math.round(timeoutMs / 1000)} 秒没有完成，本批已停止；已译部分会保留，可稍后重试`,
          )
          timedOut = true
          break
        }
        error = failure
      }
    }
    if (timedOut) break
  }
  return { translated, error }
}

interface SegmentedRunInput {
  vaultRoot: string
  context: PaperTranslateContext
  page: ParsedPage
  deps: TranslatePageDeps & TranslatePageOptions
  glossary: readonly LexiconEntry[]
  hash: string
  hasReferences: boolean
  includeReferences: boolean
  variant: { page: number; includeReferences: boolean }
  force: boolean
  /** Partial v3 page being continued (same variant/source hash). */
  existing?: TranslatedPage
  /** Other v3 variants of the same page whose body units are shared. */
  siblings: readonly TranslatedPage[]
  /** Complete older translation shown until a refresh has every sub-unit. */
  staleDisplay?: TranslatedPage
}

async function runSegmentedPage(input: SegmentedRunInput): Promise<TranslatedPage> {
  const {
    vaultRoot,
    context,
    page,
    deps,
    glossary,
    hash,
    hasReferences,
    includeReferences,
    variant,
    force,
  } = input
  const filtered = filterPageBlocks(page, includeReferences)
  const skip =
    !includeReferences &&
    (looksLikeReferencePage(page) || (filtered.blocks.length === 0 && filtered.cutAtReferences))
      ? 'references'
      : (pageSkipReason(page) ?? (filtered.blocks.length === 0 ? 'empty' : undefined))
  const base = {
    ...variant,
    sourceHash: hash,
    ...(hasReferences ? { hasReferences: true } : {}),
    updatedAt: new Date().toISOString(),
  }
  if (skip !== undefined) {
    const skipped: TranslatedPage = { ...base, blocks: [], skipped: skip }
    if (deps.cacheOnly !== true) {
      await writePage(
        vaultRoot,
        context,
        glossary,
        skipped,
        PAPER_TRANSLATE_PROMPT_VERSION,
        PAPER_TRANSLATE_SEGMENTATION_VERSION,
      )
    }
    return skipped
  }

  const structure = analyzePageStructure(page)
  const originalTexts = new Map(page.blocks.map(({ id, text }) => [id, text]))
  // Legacy v1 whole-block reuse is only considered when no v3 page exists yet.
  const wholeReuse = new Map<string, string>()
  if (input.existing === undefined && input.staleDisplay?.units === undefined) {
    const legacy = readFile(translationFile(vaultRoot, context.id, LEGACY_PROMPT_VERSION))
    if (validFile(legacy, context, glossary, LEGACY_PROMPT_VERSION)) {
      const legacyHash = createHash('sha1')
        .update(page.text.replace(/\r\n/g, '\n').trim())
        .digest('hex')
      const legacyPage = legacy.pages.find(
        (item) => item.page === page.page && item.sourceHash === legacyHash,
      )
      const reusableIds = new Set(
        filtered.blocks
          .filter(({ id, text }) => text === originalTexts.get(id))
          .map(({ id }) => id),
      )
      for (const { id, zh } of legacyPage?.blocks ?? []) {
        if (reusableIds.has(id) && typeof zh === 'string' && zh.trim() !== '') {
          wholeReuse.set(id, zh)
        }
      }
    }
  }

  const parents = filtered.blocks.map((block) => {
    // A legacy v1 block (or an already persisted whole-block unit) keeps its
    // block id as unit id across calls; otherwise a refresh would re-cut it
    // into new unit ids and ask the model for the same caption again.
    const persistedWhole = input.existing?.units?.find(
      (unit) => unit.id === block.id && unit.parentId === block.id && (unit.zh ?? '').trim() !== '',
    )
    const reused = wholeReuse.get(block.id) ?? persistedWhole?.zh
    if (reused !== undefined) {
      const role = wholeBlockRole(page, block, structure)
      const text = block.text.trim()
      return {
        block,
        units: [
          {
            id: block.id,
            parentId: block.id,
            start: block.start,
            end: block.end,
            role,
            text,
            sourceText: text,
          } satisfies PlannedUnit,
        ],
      }
    }
    return { block, units: planUnitsForBlock(page, block, structure, originalTexts) }
  })
  const allUnits = parents.flatMap((parent) => parent.units)

  const knownZh = new Map<string, string>()
  for (const source of [
    ...input.siblings,
    ...(input.existing === undefined ? [] : [input.existing]),
  ]) {
    for (const unit of source.units ?? []) {
      if (typeof unit.zh === 'string' && unit.zh.trim() !== '') knownZh.set(unit.id, unit.zh)
    }
  }
  for (const [id, zh] of wholeReuse) knownZh.set(id, zh)
  const existingPending = new Set(input.existing?.missingUnitIds ?? [])
  const pendingUnits = allUnits.filter(
    (unit) => force || !knownZh.has(unit.id) || existingPending.has(unit.id),
  )
  if (deps.cacheOnly !== true && deps.llm === undefined && knownZh.size === 0) {
    throw appError('ERR_MODEL_TIMEOUT', '模型不可用：请检查 Harness 的模型配置')
  }
  let refreshed = new Map<string, string>()
  if (deps.cacheOnly !== true && deps.llm !== undefined && pendingUnits.length > 0) {
    const result = await translatePromptItems(
      { ...deps, llm: deps.llm },
      {
        title: context.title,
        pageNumber: page.page,
        items: selectTranslationBatch(
          pendingUnits.map((unit) => ({ id: unit.id, text: unit.text, unit })),
          {
            blockBudget: deps.blockBudget,
            ...(deps.maxSourceChars === undefined ? {} : { maxSourceChars: deps.maxSourceChars }),
            ...(deps.priorityIds === undefined ? {} : { priorityIds: deps.priorityIds }),
          },
        ).map(({ unit }) => ({ id: unit.id, text: unit.text })),
        glossary: glossaryEntriesFor(page.text, glossary),
        system: PAPER_TRANSLATE_UNIT_SYSTEM,
      },
    )
    refreshed = result.translated
    if (refreshed.size === 0 && knownZh.size === 0) {
      throw (
        result.error ?? appError('ERR_MODEL_RESPONSE_INVALID', `第 ${page.page} 页没有可用的译文`)
      )
    }
    for (const [id, zh] of refreshed) knownZh.set(id, zh)
  }

  const pendingIds = pendingUnits.filter((unit) => !refreshed.has(unit.id)).map((unit) => unit.id)
  const pendingIdSet = new Set(pendingIds)
  const units: TranslatedUnit[] = allUnits.map((unit) => {
    const zh = knownZh.get(unit.id)
    return {
      id: unit.id,
      parentId: unit.parentId,
      start: unit.start,
      end: unit.end,
      role: unit.role,
      ...(zh === undefined || zh.trim() === '' ? {} : { zh }),
      sourceText: unit.sourceText,
    }
  })
  // Compatible whole-block view: only parents whose every unit is available.
  const blocks: TranslatedPage['blocks'] = parents.flatMap((parent) => {
    if (parent.units.some((unit) => !knownZh.has(unit.id))) return []
    const zh = joinUnitTexts(parent.units.map((unit) => knownZh.get(unit.id) ?? ''))
    if (zh.trim() === '') return []
    const text = parent.block.text
    return [
      {
        id: parent.block.id,
        zh,
        ...(text === originalTexts.get(parent.block.id) ? {} : { sourceText: text }),
      },
    ]
  })
  const missingParentSet = new Set<string>()
  for (const parent of parents) {
    if (parent.units.some((unit) => !knownZh.has(unit.id))) missingParentSet.add(parent.block.id)
  }
  for (const unit of allUnits) {
    if (pendingIdSet.has(unit.id)) missingParentSet.add(unit.parentId)
  }
  const missingBlockIds = filtered.blocks
    .map((block) => block.id)
    .filter((id) => missingParentSet.has(id))
  const segmentedResult: TranslatedPage = {
    ...base,
    blocks,
    units,
    ...(pendingIds.length === 0 ? {} : { missingUnitIds: pendingIds }),
    ...(missingBlockIds.length === 0 ? {} : { missingBlockIds }),
    segmentationVersion: PAPER_TRANSLATE_SEGMENTATION_VERSION,
  }
  if (deps.llm !== undefined || knownZh.size > 0) {
    await writePage(
      vaultRoot,
      context,
      glossary,
      segmentedResult,
      PAPER_TRANSLATE_PROMPT_VERSION,
      PAPER_TRANSLATE_SEGMENTATION_VERSION,
    )
  }

  // While a refresh is incomplete, keep showing the previous complete
  // translation (whole v2 blocks or the previous complete v3 units). Switch to
  // the new structure only once every unit is available.
  const stale = input.staleDisplay
  if (missingBlockIds.length > 0 && stale !== undefined) {
    if (stale.units !== undefined) {
      const stalePending = pendingIds.filter((id) => stale.units?.some((unit) => unit.id === id))
      const staleParents = new Set<string>()
      for (const unit of stale.units) {
        if (stalePending.includes(unit.id)) staleParents.add(unit.parentId)
      }
      const orderedParents = filtered.blocks
        .map((block) => block.id)
        .filter((id) => staleParents.has(id))
      return {
        ...stale,
        ...(stalePending.length === 0 ? {} : { missingUnitIds: stalePending }),
        missingBlockIds: orderedParents,
      }
    }
    return { ...stale, missingBlockIds }
  }
  return segmentedResult
}

/**
 * Read-only checklist for a page with no cached translation at all. It uses
 * the same segmentation plan as a fresh v3 translation (units, roles, ids and
 * source fragments) but never calls the model and never writes a cache file.
 * The reader can therefore render the planned paragraphs as pending
 * placeholders immediately while the first model batch is in flight.
 */
export function planSegmentedChecklist(
  vaultRoot: string,
  context: PaperTranslateContext,
  page: ParsedPage,
  deps: TranslatePageDeps & TranslatePageOptions,
): TranslatedPage {
  const glossary = deps.glossary ?? DEFAULT_PHM_GLOSSARY
  const hash = sourceHash(page)
  const hasReferences = hasReferencesContent(page)
  const includeReferences = hasReferences && deps.includeReferences === true
  const variant = { page: page.page, includeReferences }
  const filtered = filterPageBlocks(page, includeReferences)
  const skip =
    !includeReferences &&
    (looksLikeReferencePage(page) || (filtered.blocks.length === 0 && filtered.cutAtReferences))
      ? 'references'
      : (pageSkipReason(page) ?? (filtered.blocks.length === 0 ? 'empty' : undefined))
  const base = {
    ...variant,
    sourceHash: hash,
    ...(hasReferences ? { hasReferences: true } : {}),
    updatedAt: new Date().toISOString(),
  }
  if (skip !== undefined) return { ...base, blocks: [], skipped: skip }
  const structure = analyzePageStructure(page)
  const originalTexts = new Map(page.blocks.map(({ id, text }) => [id, text]))
  const wholeReuse = new Map<string, string>()
  const legacy = readFile(translationFile(vaultRoot, context.id, LEGACY_PROMPT_VERSION))
  if (validFile(legacy, context, glossary, LEGACY_PROMPT_VERSION)) {
    const legacyHash = createHash('sha1')
      .update(page.text.replace(/\r\n/g, '\n').trim())
      .digest('hex')
    const legacyPage = legacy.pages.find(
      (item) => item.page === page.page && item.sourceHash === legacyHash,
    )
    const reusableIds = new Set(
      filtered.blocks.filter(({ id, text }) => text === originalTexts.get(id)).map(({ id }) => id),
    )
    for (const { id, zh } of legacyPage?.blocks ?? []) {
      if (reusableIds.has(id) && typeof zh === 'string' && zh.trim() !== '') {
        wholeReuse.set(id, zh)
      }
    }
  }
  const parents = filtered.blocks.map((block) => {
    const reused = wholeReuse.get(block.id)
    if (reused !== undefined) {
      const role = wholeBlockRole(page, block, structure)
      const text = block.text.trim()
      return {
        block,
        units: [
          {
            id: block.id,
            parentId: block.id,
            start: block.start,
            end: block.end,
            role,
            text,
            sourceText: text,
          } satisfies PlannedUnit,
        ],
      }
    }
    return { block, units: planUnitsForBlock(page, block, structure, originalTexts) }
  })
  const allUnits = parents.flatMap((parent) => parent.units)
  const knownZh = new Map(wholeReuse)
  const pendingIds = allUnits.filter((unit) => !knownZh.has(unit.id)).map((unit) => unit.id)
  const pendingSet = new Set(pendingIds)
  const units: TranslatedUnit[] = allUnits.map((unit) => {
    const zh = knownZh.get(unit.id)
    return {
      id: unit.id,
      parentId: unit.parentId,
      start: unit.start,
      end: unit.end,
      role: unit.role,
      ...(zh === undefined || zh.trim() === '' ? {} : { zh }),
      sourceText: unit.sourceText,
    }
  })
  const blocks: TranslatedPage['blocks'] = parents.flatMap((parent) => {
    if (parent.units.some((unit) => pendingSet.has(unit.id))) return []
    const zh = joinUnitTexts(parent.units.map((unit) => knownZh.get(unit.id) ?? ''))
    if (zh.trim() === '') return []
    const text = parent.block.text
    return [
      {
        id: parent.block.id,
        zh,
        ...(text === originalTexts.get(parent.block.id) ? {} : { sourceText: text }),
      },
    ]
  })
  const missingBlockIds = parents
    .filter((parent) => parent.units.some((unit) => pendingSet.has(unit.id)))
    .map((parent) => parent.block.id)
  return {
    ...base,
    blocks,
    units,
    ...(pendingIds.length === 0 ? {} : { missingUnitIds: pendingIds }),
    ...(missingBlockIds.length === 0 ? {} : { missingBlockIds }),
    segmentationVersion: PAPER_TRANSLATE_SEGMENTATION_VERSION,
  }
}

/** Route between the v3 structured pipeline and the legacy whole-block cache. */
async function translateCachedPage(
  vaultRoot: string,
  context: PaperTranslateContext,
  page: ParsedPage,
  deps: TranslatePageDeps & TranslatePageOptions,
): Promise<TranslatedPage> {
  const glossary = deps.glossary ?? DEFAULT_PHM_GLOSSARY
  const hash = sourceHash(page)
  const hasReferences = hasReferencesContent(page)
  const includeReferences = hasReferences && deps.includeReferences === true
  const variant = { page: page.page, includeReferences }
  const cacheOnly = deps.cacheOnly === true
  const force = !cacheOnly && deps.force === true

  const segmentedStored = readFile(
    translationFile(vaultRoot, context.id, PAPER_TRANSLATE_PROMPT_VERSION),
  )
  const segmentedFile = validFile(
    segmentedStored,
    context,
    glossary,
    PAPER_TRANSLATE_PROMPT_VERSION,
    PAPER_TRANSLATE_SEGMENTATION_VERSION,
  )
    ? segmentedStored
    : undefined
  const sameSource =
    segmentedFile?.pages.filter(
      (item) => item.page === page.page && item.sourceHash === hash && item.skipped === undefined,
    ) ?? []
  const segPage = sameSource.find((item) => samePageVariant(item, variant))

  const wholeStored = readFile(
    translationFile(vaultRoot, context.id, PAPER_TRANSLATE_WHOLE_BLOCK_VERSION),
  )
  const wholeFile = validFile(wholeStored, context, glossary, PAPER_TRANSLATE_WHOLE_BLOCK_VERSION)
    ? wholeStored
    : undefined
  const wholePage = wholeFile?.pages.find(
    (item) => item.page === page.page && item.sourceHash === hash && samePageVariant(item, variant),
  )

  if (cacheOnly) {
    if (segPage !== undefined) return segPage
    if (wholePage === undefined) {
      // Full miss: read-only structured checklist from the same planner as a
      // fresh v3 translation, so pending paragraphs appear before any model
      // call. Never writes a cache file by itself.
      return planSegmentedChecklist(vaultRoot, context, page, deps)
    }
    return legacyTranslateCachedPage(vaultRoot, context, page, deps)
  }
  if (!force && segPage !== undefined) {
    if (!segPage.missingUnitIds?.length && !segPage.missingBlockIds?.length) return segPage
    const staleV3 = (segPage.missingUnitIds ?? []).some((id) =>
      segPage.units?.some((unit) => unit.id === id && (unit.zh ?? '').trim() !== ''),
    )
    const wholeComplete =
      wholePage !== undefined &&
      !wholePage.missingBlockIds?.length &&
      wholePage.skipped === undefined
        ? legacyCachedPageView(page, wholePage, includeReferences)
        : undefined
    const staleDisplay = staleV3 ? segPage : wholeComplete
    return runSegmentedPage({
      vaultRoot,
      context,
      page,
      deps,
      glossary,
      hash,
      hasReferences,
      includeReferences,
      variant,
      force: false,
      existing: segPage,
      siblings: sameSource.filter((item) => item !== segPage),
      ...(staleDisplay === undefined ? {} : { staleDisplay }),
    })
  }
  if (!force && segPage === undefined && wholePage !== undefined) {
    if (!wholePage.missingBlockIds?.length) {
      return legacyCachedPageView(page, wholePage, includeReferences)
    }
    return legacyTranslateCachedPage(vaultRoot, context, page, deps)
  }

  // Forced refresh or a brand-new page: produce structured units.
  const existing = segPage
  const existingComplete =
    existing !== undefined && !existing.missingBlockIds?.length && !existing.missingUnitIds?.length
  const wholeComplete =
    wholePage !== undefined && !wholePage.missingBlockIds?.length && wholePage.skipped === undefined
      ? legacyCachedPageView(page, wholePage, includeReferences)
      : undefined
  const staleDisplay = existingComplete ? existing : wholeComplete ? wholeComplete : undefined
  return runSegmentedPage({
    vaultRoot,
    context,
    page,
    deps,
    glossary,
    hash,
    hasReferences,
    includeReferences,
    variant,
    force,
    ...(existing === undefined ? {} : { existing }),
    siblings: sameSource.filter((item) => item !== existing),
    ...(staleDisplay === undefined ? {} : { staleDisplay }),
  })
}
