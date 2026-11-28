/**
 * PDF text extraction with page/char layout, section blocks and outline.
 * Uses `pdfjs-dist` (Apache-2.0) in Node; the legacy build initialises cleanly
 * inside the Electron host process (see ADR-0005).
 */

import type {
  OutlineEntry,
  ParsedPage,
  ParsedPaper,
  Rect,
  TextBlock,
  TextLine,
} from '../../shared/documents.js'
import { appError } from '../../shared/errors.js'

/** Minimal structural types for the pdf.js API we use (keeps the module decoupled). */
interface PdfTextItem {
  str: string
  transform: number[]
  width: number
  height: number
  hasEOL?: boolean
}

interface PdfTextContent {
  items: Array<PdfTextItem | { type: string }>
}

interface PdfPageProxy {
  getTextContent(): Promise<PdfTextContent>
  getViewport(params: { scale: number }): { width: number; height: number }
}

interface PdfOutlineItem {
  title: string
  dest: unknown
  items?: PdfOutlineItem[]
}

interface PdfDocumentProxy {
  numPages: number
  getPage(pageNumber: number): Promise<PdfPageProxy>
  getOutline(): Promise<PdfOutlineItem[] | null>
  getDestination(name: string): Promise<unknown[] | null>
  getPageIndex(ref: unknown): Promise<number>
  getMetadata(): Promise<{ info?: { Title?: string; Author?: string; Subject?: string } } | null>
}

interface PdfjsModule {
  getDocument(params: Record<string, unknown>): { promise: Promise<PdfDocumentProxy> }
}

let cachedPdfjs: Promise<PdfjsModule> | undefined

function loadPdfjs(): Promise<PdfjsModule> {
  cachedPdfjs ??= import('pdfjs-dist/legacy/build/pdf.mjs').then(
    (mod) => mod as unknown as PdfjsModule,
  )
  return cachedPdfjs
}

const MAX_BLOCKS_PER_PAGE = 400
/** Bump when block layout changes so the vault parse cache is rebuilt. */
export const PARSER_VERSION = 'parse-v2'

function isTextItem(item: PdfTextItem | { type: string }): item is PdfTextItem {
  return typeof (item as PdfTextItem).str === 'string'
}

function horizontallyAligned(a: Rect, b: Rect): boolean {
  const left = Math.max(a.x, b.x)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const overlap = right - left
  return overlap > Math.min(a.width, b.width) * 0.5
}

function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0
    ? ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
    : (sorted[mid] ?? 0)
}

interface LineDraft {
  text: string
  rect: Rect
  fontSize: number
}

function buildLines(items: PdfTextItem[]): LineDraft[] {
  const lines: LineDraft[] = []
  let current: { text: string; x0: number; x1: number; y: number; size: number } | null = null

  const flush = (): void => {
    if (current === null) return
    const text = current.text.trim()
    if (text.length > 0) {
      lines.push({
        text,
        rect: {
          x: current.x0,
          y: current.y,
          width: Math.max(0, current.x1 - current.x0),
          height: current.size,
        },
        fontSize: current.size,
      })
    }
    current = null
  }

  for (const item of items) {
    const x = item.transform[4] ?? 0
    const y = item.transform[5] ?? 0
    const size = Math.abs(item.height) || Math.abs(item.transform[3] ?? 0) || 10
    if (item.str === '') continue
    if (current === null) {
      current = { text: item.str, x0: x, x1: x + item.width, y, size }
    } else if (Math.abs(current.y - y) <= Math.max(2, current.size * 0.5)) {
      const gap = x - current.x1
      if (gap > current.size * 0.15 && !current.text.endsWith(' ')) current.text += ' '
      current.text += item.str
      current.x1 = Math.max(current.x1, x + item.width)
      current.size = Math.max(current.size, size)
    } else {
      flush()
      current = { text: item.str, x0: x, x1: x + item.width, y, size }
    }
    if (item.hasEOL === true) flush()
  }
  flush()
  return lines
}

function isHeadingCandidate(line: LineDraft, bodySize: number): 1 | 2 | 3 | undefined {
  const text = line.text
  if (text.length > 90) return undefined
  if (/^\d+(\.\d+)*\s+\S/.test(text) && text.length <= 80)
    return text.split(' ')[0]?.includes('.') ? 2 : 1
  if (
    /^(abstract|introduction|related work|method|methods|approach|experiment|experiments|evaluation|results|discussion|conclusion|conclusions|references|acknowledg)/i.test(
      text,
    )
  ) {
    return 1
  }
  if (line.fontSize > bodySize * 1.2 && text.length <= 80) return 2
  return undefined
}

interface BlockDraft {
  text: string
  start: number
  end: number
  rect: Rect
  headingLevel?: 1 | 2 | 3
  lastY: number
  lastSize: number
}

function buildPage(pageNumber: number, lines: LineDraft[]): ParsedPage {
  const bodySize = median(lines.map((l) => l.fontSize))
  const pageLines: TextLine[] = []
  const blocks: TextBlock[] = []
  let text = ''
  let block: BlockDraft | null = null
  let blockIndex = 0

  const flushBlock = (): void => {
    if (block === null) return
    const trimmed = block.text.trim()
    if (trimmed.length > 0 && blocks.length < MAX_BLOCKS_PER_PAGE) {
      blocks.push({
        id: `p${pageNumber}-b${blockIndex}`,
        page: pageNumber,
        start: block.start,
        end: block.end,
        text: trimmed,
        rect: block.rect,
        ...(block.headingLevel === undefined ? {} : { headingLevel: block.headingLevel }),
      })
      blockIndex += 1
    }
    block = null
  }

  lines.forEach((line, index) => {
    if (text.length > 0) text += '\n'
    const start = text.length
    text += line.text
    const end = text.length
    pageLines.push({
      page: pageNumber,
      text: line.text,
      start,
      end,
      rect: line.rect,
      fontSize: line.fontSize,
    })

    const prev = lines[index - 1]
    const gap = prev === undefined ? Infinity : prev.rect.y - line.rect.y
    const headingLevel = isHeadingCandidate(line, bodySize)
    const newParagraph =
      block === null ||
      headingLevel !== undefined ||
      !Number.isFinite(gap) ||
      gap > Math.max(line.fontSize * 1.9, bodySize * 1.9 + 1) ||
      Math.abs(line.fontSize - (block?.lastSize ?? line.fontSize)) > bodySize * 0.25 ||
      (prev !== undefined && !horizontallyAligned(prev.rect, line.rect))

    if (newParagraph) {
      flushBlock()
      block = {
        text: line.text,
        start,
        end,
        rect: { ...line.rect },
        ...(headingLevel === undefined ? {} : { headingLevel }),
        lastY: line.rect.y,
        lastSize: line.fontSize,
      }
      return
    }
    const current = block as BlockDraft
    current.text += ` ${line.text}`
    current.end = end
    current.rect = {
      x: Math.min(current.rect.x, line.rect.x),
      y: Math.min(current.rect.y, line.rect.y),
      width: Math.max(current.rect.width, line.rect.x + line.rect.width - current.rect.x),
      height: current.rect.height + (current.lastY - line.rect.y),
    }
    current.lastY = line.rect.y
    current.lastSize = line.fontSize
  })
  flushBlock()

  return { page: pageNumber, width: 0, height: 0, text, lines: pageLines, blocks }
}

async function resolveOutlinePage(doc: PdfDocumentProxy, dest: unknown): Promise<number | null> {
  try {
    let resolved = dest
    if (typeof resolved === 'string') resolved = await doc.getDestination(resolved)
    if (!Array.isArray(resolved) || resolved.length === 0) return null
    const first = resolved[0]
    if (typeof first === 'number') return first + 1
    if (typeof first === 'object' && first !== null) return (await doc.getPageIndex(first)) + 1
    return null
  } catch {
    return null
  }
}

async function flattenOutline(
  doc: PdfDocumentProxy,
  items: PdfOutlineItem[],
): Promise<OutlineEntry[]> {
  const result: OutlineEntry[] = []
  for (const item of items) {
    result.push({
      title: item.title.trim(),
      page: await resolveOutlinePage(doc, item.dest),
      children: item.items === undefined ? [] : await flattenOutline(doc, item.items),
    })
  }
  return result
}

export interface ParseOptions {
  /** Minimum average characters/page to call the text layer healthy. */
  minAverageChars?: number
}

/** Parse a PDF buffer into pages, blocks and outline. Throws AppError on failure. */
export async function parsePdf(
  bytes: Uint8Array,
  options: ParseOptions = {},
): Promise<ParsedPaper> {
  const pdfjs = await loadPdfjs()
  let doc: PdfDocumentProxy | undefined
  try {
    const loading = pdfjs.getDocument({
      // Copy: pdf.js transfers (detaches) the buffer to its worker, and callers
      // still need the original bytes afterwards (hashing, library storage).
      data: new Uint8Array(bytes),
      useWorkerFetch: false,
      isEvalSupported: false,
      disableFontFace: true,
      verbosity: 0,
    })
    doc = await loading.promise

    const pages: ParsedPage[] = []
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
      const page = await doc.getPage(pageNumber)
      const content = await page.getTextContent()
      const lines = buildLines(content.items.filter(isTextItem))
      const parsed = buildPage(pageNumber, lines)
      const viewport = page.getViewport({ scale: 1 })
      parsed.width = viewport.width
      parsed.height = viewport.height
      pages.push(parsed)
    }

    const rawOutline = await doc.getOutline()
    const outline = rawOutline === null ? [] : await flattenOutline(doc, rawOutline)
    const meta = await doc.getMetadata()
    const blocks = pages.flatMap((p) => p.blocks)

    const pagesWithText = pages.filter((p) => p.text.trim().length > 40).length
    const totalChars = pages.reduce((sum, p) => sum + p.text.length, 0)
    const averageCharsPerPage = pages.length === 0 ? 0 : Math.round(totalChars / pages.length)
    const minAverage = options.minAverageChars ?? 300
    const reasons: string[] = []
    if (pagesWithText / Math.max(1, pages.length) < 0.9) reasons.push('部分页面没有文本层')
    if (averageCharsPerPage < minAverage) reasons.push('每页文字过少，可能是扫描版')

    return {
      pageCount: pages.length,
      pages,
      blocks,
      outline,
      metadata: {
        ...(meta?.info?.Title === undefined ? {} : { title: meta.info.Title }),
        ...(meta?.info?.Author === undefined ? {} : { author: meta.info.Author }),
        ...(meta?.info?.Subject === undefined ? {} : { subject: meta.info.Subject }),
      },
      quality: {
        level: reasons.length === 0 ? 'high' : 'low',
        pagesWithText,
        averageCharsPerPage,
        reasons,
      },
    }
  } catch (error) {
    if (error instanceof Error && /password/i.test(error.message)) {
      throw appError('ERR_PARSE_FAILED', 'PDF 已加密，暂不支持解密。')
    }
    const message = error instanceof Error ? error.message : String(error)
    throw appError('ERR_PARSE_FAILED', `解析失败：${message}`)
  } finally {
    if (doc !== undefined) {
      try {
        await (doc as unknown as { destroy?: () => Promise<void> }).destroy?.()
      } catch {
        // ignore dispose failures
      }
    }
  }
}

/** True when the document has no usable text layer (scanned PDF). */
export function hasNoTextLayer(parsed: ParsedPaper): boolean {
  return parsed.pages.every((page) => page.text.trim().length < 40)
}

export function assertTextLayer(parsed: ParsedPaper): void {
  if (hasNoTextLayer(parsed)) {
    throw appError('ERR_NO_TEXT_LAYER', '这是扫描版或图片型 PDF，没有可用的文本层。')
  }
}
