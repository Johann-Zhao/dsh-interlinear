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
export const TRANSLATION_CALL_TIMEOUT_MS = 60_000
const LEGACY_PROMPT_VERSION = 'paper-translate-v1'
const CJK_ALL = /[\u3400-\u9fff]/g
const MATH = /[=≈≤≥∑∫√±×÷∞∂∇+-]/g
const REFERENCES_HEADING =
  /^\s*(?:\d+(?:\.\d+)*\.?\s+)?(?:references|bibliography|acknowledg(?:e)?ments?)\s*[:.]?\s*$/i
const REFERENCE_ENTRY = /^\s*\[\d{1,4}\]\s+\S/
const CAPTION = /^\s*(?:fig(?:ure)?\.?\s*\d+|table\s*\d+)\s*[:.]/i
const TABLE_CAPTION = /^\s*table\s*\d+\s*[:.]/i
const DEMO_TOKEN = /<(?:eos|bos|pad|unk)>/i
const AUTHOR_EMAIL = /[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/i

function translationFile(vaultRoot: string, id: string, legacy = false): string {
  const dir = vaultPaths(vaultRoot).translationsDir
  return path.join(legacy ? dir : path.join(dir, PAPER_TRANSLATE_PROMPT_VERSION), `${id}.json`)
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
  if (first === undefined || !REFERENCE_ENTRY.test(first.text)) return false
  const entries = page.lines.length > 0 ? page.lines : body
  return (
    entries.filter((entry) => REFERENCE_ENTRY.test(entry.text)).length >= 2 &&
    body.filter((block) => REFERENCE_ENTRY.test(block.text)).length / body.length >= 0.5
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
  if (
    /^(?:[\p{L}\d_. -]+\([^)]*\)|[\p{L}\d_]+)\s*=/u.test(text) &&
    !/(?:\p{L}{2,}\s+){4}\p{L}{2,}/u.test(text)
  )
    return true
  const mathRatio = countMatches(text, MATH) / Math.max(1, text.length)
  if (mathRatio > 0.15) return true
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
}

/**
 * Blocks that should be translated, in reading order. Without
 * `includeReferences`, everything from a References/Acknowledgement heading
 * onward is left in English.
 */
export function filterPageBlocks(page: ParsedPage, includeReferences = false): FilteredPageBlocks {
  const blocks: TextBlock[] = []
  const labels = visualContent(page)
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
    if (author || titleMetadata || labels.has(block.id) || isSkippableBlock(block)) continue
    const figureLabel = /\s*\p{Lu}[\p{Ll}]+-\p{Lu}[\p{Ll}]+\s+[Ll]ayer\s*\d+\s*$/u.exec(block.text)
    if (figureLabel !== null && labels.size > 0) {
      const text = block.text.slice(0, figureLabel.index).trim()
      if (text !== '') blocks.push({ ...block, text })
      continue
    }
    const text = tableCaptionText(page, block)
    blocks.push(text === block.text ? block : { ...block, text })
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
): file is TranslationFile {
  return (
    file !== undefined &&
    file.id === context.id &&
    file.pdfMtimeMs === context.pdfMtimeMs &&
    file.parserVersion === PARSER_VERSION &&
    file.promptVersion === promptVersion &&
    file.glossaryVersion === glossaryVersion(glossary)
  )
}

/** Cached page translations that are still valid for the current PDF and versions. */
export function getTranslationSummary(
  vaultRoot: string,
  context: PaperTranslateContext,
  glossary: readonly LexiconEntry[] = DEFAULT_PHM_GLOSSARY,
): PaperTranslationSummary {
  const stored = readFile(translationFile(vaultRoot, context.id))
  const file = validFile(stored, context, glossary) ? stored : undefined
  const legacyStored = readFile(translationFile(vaultRoot, context.id, true))
  const legacy = validFile(legacyStored, context, glossary, LEGACY_PROMPT_VERSION)
    ? legacyStored
    : undefined
  if (file === undefined && legacy === undefined) return { cachedPages: [] }
  const pages = file?.pages ?? []
  const current = new Set(pages.map(({ page }) => page))
  const complete = new Set(
    pages.filter((page) => !page.missingBlockIds?.length).map((page) => page.page),
  )
  // Legacy caches can supply individual blocks. Eligibility and coverage are
  // verified against the parsed source when the page is requested.
  const partial = new Set([...current].filter((page) => !complete.has(page)))
  for (const page of legacy?.pages ?? []) {
    if (!current.has(page.page) && page.blocks.length > 0) partial.add(page.page)
  }
  const partialPages = [...partial].sort((a, b) => a - b)
  return {
    cachedPages: [...complete].sort((a, b) => a - b),
    ...(partialPages.length === 0 ? {} : { partialPages }),
    ...(file !== undefined
      ? { updatedAt: file.updatedAt }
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
): Promise<void> {
  const file = translationFile(vaultRoot, context.id)
  await fs.mkdir(path.dirname(file), { recursive: true })
  const existing = readFile(file)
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
  const file = readFile(translationFile(vaultRoot, context.id))
  const cachedPages = validFile(file, context, glossary)
    ? file.pages.filter((item) => item.sourceHash === hash && item.page === page.page)
    : []
  const cached = cachedPages.find((item) => samePageVariant(item, variant))
  const force = deps.cacheOnly !== true && deps.force === true
  if (
    !force &&
    cached !== undefined &&
    (deps.cacheOnly === true || !cached.missingBlockIds?.length)
  ) {
    return cached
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
    if (deps.cacheOnly !== true) await writePage(vaultRoot, context, glossary, skipped)
    return skipped
  }

  const fallback = cached ?? cachedPages.find((item) => item.skipped === undefined)
  const originalTexts = new Map(page.blocks.map(({ id, text }) => [id, text]))
  const translated = new Map<string, string>()
  if (cached === undefined) {
    const legacy = readFile(translationFile(vaultRoot, context.id, true))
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
        blocks: pending.slice(0, deps.blockBudget),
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
    await writePage(vaultRoot, context, glossary, result)
  }
  return result
}
