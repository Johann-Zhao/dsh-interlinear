/**
 * Lazy-loaded PDF chunk (`lib/client.pdf.js`).
 * Renders a page with pdf.js and mounts an invisible text overlay whose spans
 * carry the page character offsets produced by the Host parser, so a DOM
 * selection maps exactly to `(page, charRange)` without a second text extractor.
 */
import { GlobalWorkerOptions, getDocument } from 'pdfjs-dist'
import type { ParsedPage } from '../../shared/documents.js'
import { toScreenRect } from '../../shared/selection.js'
import { SAMPLE_PDF_BASE64, SAMPLE_PDF_NAME } from '../generated/sample-pdf.js'
import { PDF_WORKER_SOURCE } from '../generated/worker-source.js'

let workerUrl: string | undefined

function ensureWorker(): void {
  if (workerUrl !== undefined) return
  workerUrl = URL.createObjectURL(new Blob([PDF_WORKER_SOURCE], { type: 'text/javascript' }))
  GlobalWorkerOptions.workerSrc = workerUrl
}

export interface RenderOptions {
  bytes: Uint8Array
  pageNumber: number
  scale: number
  canvas: HTMLCanvasElement
  overlay: HTMLElement
  /** Parsed page from the Host; provides line geometry and char offsets. */
  page?: ParsedPage
}

export interface RenderResult {
  pageCount: number
  width: number
  height: number
}

export interface SelectionRange {
  start: number
  end: number
  text: string
}

function renderOverlay(overlay: HTMLElement, page: ParsedPage | undefined, scale: number): void {
  overlay.replaceChildren()
  overlay.style.position = 'absolute'
  overlay.style.inset = '0'
  overlay.style.overflow = 'hidden'
  if (page === undefined) return
  for (const line of page.lines) {
    const rect = toScreenRect(line.rect, page.height, scale)
    const span = document.createElement('span')
    span.dataset.start = String(line.start)
    span.dataset.end = String(line.end)
    span.textContent = page.text.slice(line.start, line.end)
    span.style.position = 'absolute'
    span.style.left = `${rect.x}px`
    span.style.top = `${rect.y}px`
    span.style.width = `${Math.max(rect.width, 4)}px`
    span.style.height = `${rect.height}px`
    span.style.fontSize = `${line.fontSize * scale}px`
    span.style.lineHeight = '1'
    span.style.whiteSpace = 'pre'
    span.style.color = 'transparent'
    span.style.userSelect = 'text'
    span.style.cursor = 'text'
    overlay.appendChild(span)
  }
}

/** Render one page into `canvas` and mount the selectable overlay. */
export async function renderPage(options: RenderOptions): Promise<RenderResult> {
  ensureWorker()
  // pdf.js transfers (detaches) the buffer to its worker; always hand over a copy
  // so the caller can reuse the same bytes for the next page.
  const doc = await getDocument({ data: new Uint8Array(options.bytes) }).promise
  try {
    const page = await doc.getPage(options.pageNumber)
    const viewport = page.getViewport({ scale: options.scale })
    const ratio = Math.max(1, Math.min(3, window.devicePixelRatio || 1))
    const canvas = options.canvas
    canvas.width = Math.round(viewport.width * ratio)
    canvas.height = Math.round(viewport.height * ratio)
    canvas.style.width = `${Math.round(viewport.width)}px`
    canvas.style.height = `${Math.round(viewport.height)}px`
    const context = canvas.getContext('2d')
    if (context === null) throw new Error('无法创建 canvas 上下文')
    await page.render({
      canvas,
      canvasContext: context,
      viewport,
      transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
    }).promise
    renderOverlay(options.overlay, options.page, options.scale)
    return { pageCount: doc.numPages, width: viewport.width, height: viewport.height }
  } finally {
    const disposable = doc as unknown as { destroy?: () => Promise<void> }
    void disposable.destroy?.()
  }
}

function spanOf(node: Node): HTMLElement | undefined {
  const element = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement
  return element?.closest('span[data-start]') ?? undefined
}

function offsetWithin(span: HTMLElement, container: Node, offset: number): number {
  const prefix = document.createRange()
  prefix.selectNodeContents(span)
  try {
    prefix.setEnd(container, offset)
  } catch {
    return 0
  }
  return prefix.toString().length
}

/** Map the current DOM selection inside the overlay to a page character range. */
export function selectionToCharRange(overlay: HTMLElement): SelectionRange | undefined {
  const selection = window.getSelection()
  if (selection === null || selection.rangeCount === 0 || selection.isCollapsed) return undefined
  const range = selection.getRangeAt(0)
  if (!overlay.contains(range.startContainer) || !overlay.contains(range.endContainer))
    return undefined
  const startSpan = spanOf(range.startContainer)
  const endSpan = spanOf(range.endContainer)
  if (startSpan === undefined || endSpan === undefined) return undefined
  const start =
    Number(startSpan.dataset.start ?? '0') +
    offsetWithin(startSpan, range.startContainer, range.startOffset)
  const end =
    Number(endSpan.dataset.start ?? '0') +
    offsetWithin(endSpan, range.endContainer, range.endOffset)
  const lo = Math.min(start, end)
  const hi = Math.max(start, end)
  if (hi <= lo) return undefined
  return { start: lo, end: hi, text: selection.toString() }
}

// --- Client-side sample renderer (M1 spike only) -------------------------
// The Host RPC bridge is being fixed separately; until then the spike renders a
// build-time-embedded local fixture and builds the overlay from pdf.js text items.

interface PdfTextItem {
  str: string
  transform: number[]
  width: number
  height: number
  hasEOL?: boolean
}

function isPdfTextItem(item: unknown): item is PdfTextItem {
  return typeof (item as PdfTextItem).str === 'string'
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

interface LineDraft {
  text: string
  x: number
  x1: number
  y: number
  size: number
}

function groupLines(items: PdfTextItem[]): LineDraft[] {
  const lines: LineDraft[] = []
  let current: LineDraft | null = null
  const flush = (): void => {
    if (current !== null) {
      current.text = current.text.trim()
      if (current.text.length > 0) lines.push(current)
      current = null
    }
  }
  for (const item of items) {
    const x = item.transform[4] ?? 0
    const y = item.transform[5] ?? 0
    const size = Math.abs(item.height) || 10
    if (item.str === '') continue
    if (current === null) {
      current = { text: item.str, x, x1: x + item.width, y, size }
    } else if (Math.abs(current.y - y) <= Math.max(2, current.size * 0.5)) {
      const gap = x - current.x1
      if (gap > current.size * 0.15 && !current.text.endsWith(' ')) current.text += ' '
      current.text += item.str
      current.x1 = Math.max(current.x1, x + item.width)
      current.size = Math.max(current.size, size)
    } else {
      flush()
      current = { text: item.str, x, x1: x + item.width, y, size }
    }
    if (item.hasEOL === true) flush()
  }
  flush()
  return lines
}

function mountOverlay(
  overlay: HTMLElement,
  lines: LineDraft[],
  pageHeight: number,
  scale: number,
): string {
  overlay.replaceChildren()
  overlay.style.position = 'absolute'
  overlay.style.inset = '0'
  overlay.style.overflow = 'hidden'
  let pageText = ''
  for (const line of lines) {
    if (pageText.length > 0) pageText += '\n'
    const start = pageText.length
    pageText += line.text
    const end = pageText.length
    const rect = toScreenRect(
      { x: line.x, y: line.y, width: Math.max(0, line.x1 - line.x), height: line.size },
      pageHeight,
      scale,
    )
    const span = document.createElement('span')
    span.dataset.start = String(start)
    span.dataset.end = String(end)
    span.textContent = line.text
    span.style.position = 'absolute'
    span.style.left = `${rect.x}px`
    span.style.top = `${rect.y}px`
    span.style.width = `${Math.max(rect.width, 4)}px`
    span.style.height = `${rect.height}px`
    span.style.fontSize = `${line.size * scale}px`
    span.style.lineHeight = '1'
    span.style.whiteSpace = 'pre'
    span.style.color = 'transparent'
    span.style.userSelect = 'text'
    span.style.cursor = 'text'
    overlay.appendChild(span)
  }
  return pageText
}

export interface SampleRenderResult {
  name: string
  pageCount: number
  width: number
  height: number
  pageText: string
}

/** Render the build-embedded sample paper's first page and mount the overlay. */
export async function renderSample(
  canvas: HTMLCanvasElement,
  overlay: HTMLElement,
  scale = 1.2,
): Promise<SampleRenderResult> {
  if (SAMPLE_PDF_BASE64 === '') throw new Error('示例 PDF 未内置（fixtures 缺失）')
  ensureWorker()
  const doc = await getDocument({ data: base64ToBytes(SAMPLE_PDF_BASE64) }).promise
  const page = await doc.getPage(1)
  const viewport = page.getViewport({ scale })
  const pageHeight = page.getViewport({ scale: 1 }).height
  const ratio = Math.max(1, Math.min(3, window.devicePixelRatio || 1))
  canvas.width = Math.round(viewport.width * ratio)
  canvas.height = Math.round(viewport.height * ratio)
  canvas.style.width = `${Math.round(viewport.width)}px`
  canvas.style.height = `${Math.round(viewport.height)}px`
  const context = canvas.getContext('2d')
  if (context === null) throw new Error('无法创建 canvas 上下文')
  await page.render({
    canvas,
    canvasContext: context,
    viewport,
    transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
  }).promise
  const content = await page.getTextContent()
  const items = content.items.filter(isPdfTextItem) as PdfTextItem[]
  const pageText = mountOverlay(overlay, groupLines(items), pageHeight, scale)
  return {
    name: SAMPLE_PDF_NAME,
    pageCount: doc.numPages,
    width: viewport.width,
    height: viewport.height,
    pageText,
  }
}
