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

/**
 * Title fallback when the PDF declares no Title metadata: the largest-font line
 * near the top of page 1 that is not a section heading (titles are typeset big).
 */
function titleFromParsed(parsed: ParsedPaper, fallback: string): string {
  const declared = parsed.metadata.title?.trim()
  if (declared !== undefined && declared.length > 3) return declared

  const lines = parsed.pages[0]?.lines.slice(0, 30) ?? []
  let best: (typeof lines)[number] | undefined
  for (const line of lines) {
    const text = line.text.trim()
    if (text.length < 6 || text.length > 200) continue
    if (SECTION_HEADINGS.test(text)) continue
    if (best === undefined || line.fontSize > best.fontSize + 0.5) best = line
  }
  if (best !== undefined) return best.text.slice(0, 160)

  const heading = parsed.pages[0]?.blocks.find((block) => block.headingLevel === 1)
  if (heading !== undefined) return heading.text.slice(0, 160)
  const firstBlock = parsed.pages[0]?.blocks[0]
  if (firstBlock !== undefined) return firstBlock.text.slice(0, 120)
  return fallback
}

function authorsFromParsed(parsed: ParsedPaper): string[] {
  const author = parsed.metadata.author?.trim()
  if (author === undefined || author.length === 0) return []
  return author
    .split(/[;,]/)
    .map((name) => name.trim())
    .filter((name) => name.length > 0)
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
  const declaredTitle = titleFromParsed(parsed, fileName.replace(/\.pdf$/i, ''))
  const pageOneText = parsed.pages[0]?.text ?? ''
  const doi = extractDoi(pageOneText) ?? extractDoi(parsed.metadata.subject ?? '')

  const remote = await resolveMetadata(
    {
      ...(doi === undefined ? {} : { doi }),
      title: declaredTitle,
      authors: authorsFromParsed(parsed),
    },
    deps.http,
    deps.mailto === undefined ? {} : { mailto: deps.mailto },
  )

  const meta: PaperMeta = remote ?? {
    title: declaredTitle,
    authors: authorsFromParsed(parsed),
    ...(doi === undefined ? {} : { doi: normalizeDoi(doi) }),
    source: 'pdf',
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
