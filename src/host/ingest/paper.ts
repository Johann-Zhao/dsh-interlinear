/** Import pipeline: PDF bytes -> parsed -> metadata -> classified -> library record. */
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import type { ParsedPaper } from '../../shared/documents.js'
import { appError } from '../../shared/errors.js'
import type { Classification, PaperMeta, PaperRecord } from '../../shared/library.js'
import { classifyByKeywords } from '../classify/taxonomy.js'
import type { LibraryStore } from '../store/library.js'
import { extractDoi, type HttpClient, normalizeDoi, resolveMetadata } from './metadata.js'
import { parsePdf } from './parse.js'

export interface IngestDeps {
  store: LibraryStore
  /** Injected so tests never touch the network. */
  http: HttpClient
  mailto?: string
  parsed?: (bytes: Uint8Array) => Promise<ParsedPaper>
  classify?: (text: string) => Classification
}

export interface IngestInput {
  pdfPath: string
}

export type IngestResult =
  | { status: 'duplicate'; record: PaperRecord; duplicateOf: string }
  | {
      status: 'created'
      record: PaperRecord
      quality: ParsedPaper['quality']
      pageCount: number
      metadataSource: PaperMeta['source']
    }

export function sha1Hex(bytes: Uint8Array): string {
  return createHash('sha1').update(bytes).digest('hex')
}

const SECTION_HEADINGS =
  /^(abstract|introduction|related work|references|keywords|categories and subject descriptors|general terms|acknowledg)/i

/** Chinese section labels / boilerplate that must never become the title. */
const CN_SECTION_LABELS =
  /^(摘\s*要|关键词|关键字|中图分类号|文献标识码|文章编号|作者简介|基金项目|收稿日期|修回日期|引用格式|doi|第\s*\d+\s*卷|vol\.?\s*\d+)/i

const JUNK_TITLES = [
  /^microsoft\s+word\b/i,
  /^untitled\b/i,
  /^document\s*\d*$/i,
  /^paper\s*\d*$/i,
  /^[a-z0-9 ._-]{0,12}$/i,
]

const JUNK_AUTHORS =
  /^(administrator|admin|user|owner|author|microsoft|windows|dell|lenovo|hp|unknown|none)$/i

function isJunkTitle(value: string): boolean {
  const text = value.trim()
  if (text.length < 4) return true
  if (/\.(docx?|pdf|tex|indd)$/i.test(text)) return true
  return JUNK_TITLES.some((pattern) => pattern.test(text))
}

function isUsableTitleLine(text: string): boolean {
  const value = text.trim()
  if (value.length < 6 || value.length > 200) return false
  if (SECTION_HEADINGS.test(value) || CN_SECTION_LABELS.test(value)) return false
  // Salutations / running headers such as "同志：" or "To: all staff".
  if (/^(同志|大家好|尊敬的)/.test(value)) return false
  if (/[:：]$/.test(value) && value.length < 16) return false
  if (/^[（(]?\d+[）)]?$/.test(value)) return false
  return true
}

interface TitleGuess {
  title: string
  /** Index of the title line in page 1, used to look for the author line next. */
  lineIndex?: number
}

function cleanTitle(value: string): string {
  return value
    .replace(/\s+/g, ' ')
    .replace(/^["'“”‘’]+/, '')
    .replace(/[*†‡§¶]+$/g, '')
    .replace(/["'“”‘’]+$/, '')
    .trim()
    .slice(0, 160)
}

/**
 * Title fallback: prefer a sane PDF Title metadata, otherwise the largest-font
 * line(s) near the top of page 1, skipping section labels and Word-doc garbage.
 */
function titleFromParsed(parsed: ParsedPaper, fallback: string): TitleGuess {
  const declared = parsed.metadata.title?.trim()
  if (declared !== undefined && !isJunkTitle(declared)) {
    return { title: cleanTitle(declared) }
  }

  const lines = parsed.pages[0]?.lines.slice(0, 30) ?? []
  let bestIndex = -1
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (line === undefined || !isUsableTitleLine(line.text)) continue
    const best = bestIndex >= 0 ? lines[bestIndex] : undefined
    if (best === undefined || line.fontSize > best.fontSize + 0.5) bestIndex = index
  }
  if (bestIndex >= 0) {
    const best = lines[bestIndex]
    if (best === undefined) return { title: fallback }
    // CJK titles are often split across two same-size lines; join them.
    const next = lines[bestIndex + 1]
    if (
      next !== undefined &&
      /[\u4e00-\u9fff]/.test(best.text) &&
      /[\u4e00-\u9fff]/.test(next.text) &&
      Math.abs(next.fontSize - best.fontSize) <= 1.5 &&
      isUsableTitleLine(next.text) &&
      best.text.length + next.text.length <= 90
    ) {
      return { title: cleanTitle(`${best.text} ${next.text}`), lineIndex: bestIndex + 1 }
    }
    return { title: cleanTitle(best.text), lineIndex: bestIndex }
  }

  const heading = parsed.pages[0]?.blocks.find((block) => block.headingLevel === 1)
  if (heading !== undefined) return { title: cleanTitle(heading.text) }
  const firstBlock = parsed.pages[0]?.blocks[0]
  if (firstBlock !== undefined) return { title: cleanTitle(firstBlock.text.slice(0, 120)) }
  return { title: cleanTitle(fallback) }
}

function cleanAuthors(raw: string): string[] {
  return raw
    .split(/[;,，、]/)
    .map((name) => name.trim())
    .filter((name) => {
      const stripped = name.replace(/[.\s]+$/, '').trim()
      if (stripped.length < 2 || stripped.length > 60) return false
      if (!/[A-Za-z\u4e00-\u9fff]/.test(stripped)) return false
      if (/^[A-Za-z]\.?$/.test(stripped)) return false
      if (JUNK_AUTHORS.test(stripped)) return false
      return !/^\d+$/.test(stripped)
    })
}

function authorsFromParsed(parsed: ParsedPaper): string[] {
  const declared = parsed.metadata.author?.trim()
  if (declared !== undefined && declared.length > 0) {
    const cleaned = cleanAuthors(declared)
    if (cleaned.length > 0) return cleaned
  }
  return []
}

/** Best-effort year: DOI suffixes usually embed it (aei.2024, tie.2019, jme.2025). */
export function yearFromDoi(doi: string | undefined): number | undefined {
  if (doi === undefined) return undefined
  const matches = doi.match(/(?:19|20)\d{2}/g)
  if (matches === null || matches.length === 0) return undefined
  const current = new Date().getFullYear()
  const candidates = matches
    .map((value) => Number(value))
    .filter((year) => year >= 1980 && year <= current + 1)
  return candidates.length === 0 ? undefined : candidates[candidates.length - 1]
}

function titleFromFirstPageLines(parsed: ParsedPaper, titleGuess: TitleGuess): string[] {
  if (titleGuess.lineIndex === undefined) return []
  const lines = parsed.pages[0]?.lines ?? []
  const next = lines[titleGuess.lineIndex + 1]
  if (next === undefined || next.text.length > 120) return []
  if (SECTION_HEADINGS.test(next.text) || CN_SECTION_LABELS.test(next.text)) return []
  if (/^\d/.test(next.text)) return []
  // Author lines look like names separated by commas/spaces, not prose.
  if (/[。！？.!?]/.test(next.text) && next.text.length > 80) return []
  return cleanAuthors(next.text)
}

function classificationText(parsed: ParsedPaper, title: string): string {
  const abstract = parsed.pages[0]?.text.slice(0, 1200) ?? ''
  const body = parsed.pages
    .slice(1, 3)
    .map((page) => page.text)
    .join(' ')
    .slice(0, 3800)
  return `${title} ${abstract} ${body}`.toLowerCase()
}

/**
 * Import one PDF from disk into the library.
 * Idempotent by content hash and DOI; low-quality text layers are recorded, not rejected.
 */
export async function ingestPdfFile(deps: IngestDeps, input: IngestInput): Promise<IngestResult> {
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(await fs.readFile(input.pdfPath))
  } catch {
    throw appError(
      'ERR_FILE_MISSING',
      `找不到 PDF：${input.pdfPath}`,
      '检查路径后重试，或把文件拖进来。',
    )
  }

  const sha1 = sha1Hex(bytes)
  const byHash = await deps.store.findDuplicate({ sha1 })
  if (byHash !== undefined) {
    return { status: 'duplicate', record: byHash, duplicateOf: byHash.id }
  }

  const parse = deps.parsed ?? ((data: Uint8Array) => parsePdf(data))
  const parsed = await parse(bytes)
  const fileName = input.pdfPath.split(/[\\/]/).pop() ?? 'paper.pdf'
  const titleGuess = titleFromParsed(parsed, fileName.replace(/\.pdf$/i, ''))
  const declaredTitle = titleGuess.title
  const pageOneText = parsed.pages[0]?.text ?? ''
  const doi = extractDoi(pageOneText) ?? extractDoi(parsed.metadata.subject ?? '')
  const declaredAuthors = authorsFromParsed(parsed)
  const authors =
    declaredAuthors.length > 0 ? declaredAuthors : titleFromFirstPageLines(parsed, titleGuess)

  const remote = await resolveMetadata(
    {
      ...(doi === undefined ? {} : { doi }),
      title: declaredTitle,
      authors,
    },
    deps.http,
    deps.mailto === undefined ? {} : { mailto: deps.mailto },
  )

  const meta: PaperMeta = remote ?? {
    title: declaredTitle,
    authors,
    ...(doi === undefined ? {} : { doi: normalizeDoi(doi) }),
    source: 'pdf',
  }
  // Crossref is authoritative when reachable; otherwise recover the year from the DOI.
  if (meta.year === undefined) {
    const year = yearFromDoi(meta.doi ?? doi)
    if (year !== undefined) meta.year = year
  }

  if (meta.doi !== undefined) {
    const byDoi = await deps.store.findDuplicate({ doi: meta.doi })
    if (byDoi !== undefined) {
      return { status: 'duplicate', record: byDoi, duplicateOf: byDoi.id }
    }
  }

  const classify = deps.classify ?? ((text: string) => classifyByKeywords(text))
  const classification = classify(classificationText(parsed, meta.title))

  const record = await deps.store.create({
    meta,
    labels: classification.labels,
    ...(classification.primaryLabel === undefined
      ? {}
      : { primaryLabel: classification.primaryLabel }),
    tier: 'skim',
    parseQuality: parsed.quality.level,
    pdfBytes: bytes,
    pdfSha1: sha1,
  })

  return {
    status: 'created',
    record,
    quality: parsed.quality,
    pageCount: parsed.pageCount,
    metadataSource: meta.source,
  }
}

export interface AnalyzedPdf {
  bytes: Uint8Array
  sha1: string
  sha256: string
  parsed: ParsedPaper
  meta: PaperMeta
  classification: Classification
}

/**
 * Pure analysis half of import: bytes, parsing, metadata lookup and keyword
 * suggestions. Persistence is deliberately absent so the vault importer can
 * allocate identity after comparing against the current vault.
 */
export async function analyzePdfFile(
  deps: Pick<IngestDeps, 'http' | 'mailto' | 'parsed' | 'classify'>,
  input: IngestInput,
): Promise<AnalyzedPdf> {
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(await fs.readFile(input.pdfPath))
  } catch {
    throw appError(
      'ERR_FILE_MISSING',
      `找不到 PDF：${input.pdfPath}`,
      '检查路径后重试，或把文件拖进来。',
    )
  }
  const sha1 = sha1Hex(bytes)
  const parse = deps.parsed ?? ((data: Uint8Array) => parsePdf(data))
  const parsed = await parse(bytes)
  const fileName = input.pdfPath.split(/[\\/]/).pop() ?? 'paper.pdf'
  const titleGuess = titleFromParsed(parsed, fileName.replace(/\.pdf$/i, ''))
  const declaredTitle = titleGuess.title
  const pageOneText = parsed.pages[0]?.text ?? ''
  const doi = extractDoi(pageOneText) ?? extractDoi(parsed.metadata.subject ?? '')
  const declaredAuthors = authorsFromParsed(parsed)
  const authors =
    declaredAuthors.length > 0 ? declaredAuthors : titleFromFirstPageLines(parsed, titleGuess)
  const remote = await resolveMetadata(
    {
      ...(doi === undefined ? {} : { doi }),
      title: declaredTitle,
      authors,
    },
    deps.http,
    deps.mailto === undefined ? {} : { mailto: deps.mailto },
  )
  const meta: PaperMeta = remote ?? {
    title: declaredTitle,
    authors,
    ...(doi === undefined ? {} : { doi: normalizeDoi(doi) }),
    source: 'pdf',
  }
  if (meta.year === undefined) {
    const year = yearFromDoi(meta.doi ?? doi)
    if (year !== undefined) meta.year = year
  }
  const classify = deps.classify ?? ((text: string) => classifyByKeywords(text))
  return {
    bytes,
    sha1,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    parsed,
    meta,
    classification: classify(classificationText(parsed, meta.title)),
  }
}
