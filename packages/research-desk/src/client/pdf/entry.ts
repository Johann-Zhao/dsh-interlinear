/**
 * Lazy-loaded PDF chunk (`lib/client.pdf.js`).
 *
 * Rendering uses pdf.js for both the canvas and the official TextLayer
 * (transparent, precisely positioned glyph runs). The TextLayer replaces the
 * old line-level overlay: DOM selections are native browser ranges and saved
 * highlights are painted from `Range.getClientRects()`, so a highlight covers
 * exactly the selected characters instead of a whole line.
 */
import { GlobalWorkerOptions, getDocument, OPS, TextLayer } from 'pdfjs-dist'
import type { ParsedPage } from '../../shared/documents.js'
import { toScreenRect } from '../../shared/selection.js'
import {
  analyzePageStructure,
  segmentTranslationBlock,
} from '../../shared/translation-structure.js'
import { PDF_WASM_ASSETS } from '../generated/pdf-wasm.js'
import { SAMPLE_PDF_BASE64, SAMPLE_PDF_NAME } from '../generated/sample-pdf.js'
import { PDF_WORKER_SOURCE } from '../generated/worker-source.js'
import { canvasRenderRatio } from '../reader-layout.js'
import { pacedTextContentStream } from '../text-layer-pacing.js'
import { selectFallbackRuns, sourceLineBoxes } from '../translation-fallback.js'
import {
  finalPaintedEraseRects,
  type LocalBoxes,
  locateNormalizedText,
  matchTranslationText,
  normalizeTranslationText,
  overlap,
  paintedEraseRects,
  type TranslationFailureReason,
  type TranslationGeometry,
  type TranslationLocateResult,
  translationGeometry,
  translationGeometryDetailed,
  translationGeometryFromLineRects,
} from '../translation-layout.js'

let workerUrl: string | undefined
/** Diagnostics: document loads and page renders (T0/T1 acceptance counters). */
let documentLoadCount = 0
let pageRenderCount = 0

export function pdfStats(): { documentLoads: number; pageRenders: number } {
  return { documentLoads: documentLoadCount, pageRenders: pageRenderCount }
}

type PdfDocument = Awaited<ReturnType<typeof getDocument>['promise']>
interface CachedDocument {
  bytes: Uint8Array
  loadingTask: ReturnType<typeof getDocument>
}

/**
 * T3: one PDF document per opened paper. Page rendering and thumbnail batches
 * share this proxy instead of re-parsing the whole file on every call.
 */
let cachedDocument: CachedDocument | undefined

async function acquireDocument(bytes: Uint8Array): Promise<PdfDocument> {
  if (cachedDocument?.bytes === bytes) {
    return cachedDocument.loadingTask.promise
  }
  void releaseDocument()
  const loadingTask = getDocument({
    data: new Uint8Array(bytes),
    // Inline wasm decoders (see InlinePdfBinaryDataFactory).
    useWorkerFetch: false,
    wasmUrl: 'inline:/',
    BinaryDataFactory: InlinePdfBinaryDataFactory as unknown as object,
  })
  documentLoadCount += 1
  cachedDocument = { bytes, loadingTask }
  try {
    return await loadingTask.promise
  } catch (error) {
    if (cachedDocument?.loadingTask === loadingTask) await releaseDocument()
    throw error
  }
}

/** Destroy the cached PDF document (called when the reader closes). */
export async function releaseDocument(): Promise<void> {
  const current = cachedDocument
  cachedDocument = undefined
  if (current === undefined) return
  try {
    await current.loadingTask.destroy?.()
  } catch {
    // best effort
  }
}

function ensureWorker(): void {
  if (workerUrl !== undefined) return
  workerUrl = URL.createObjectURL(new Blob([PDF_WORKER_SOURCE], { type: 'text/javascript' }))
  GlobalWorkerOptions.workerSrc = workerUrl
}

const wasmBytesCache = new Map<string, Uint8Array>()

/**
 * pdf.js 6 decodes JPEG2000/JBIG2 images with WebAssembly. The plugin route
 * cannot serve static asset files, so the wasm binaries are inlined at build
 * time and returned from this factory (T2: fixes missing figures).
 */
class InlinePdfBinaryDataFactory {
  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    if (kind !== 'wasmUrl') throw new Error(`缺少内联资源（${kind}）：${filename}`)
    const encoded = PDF_WASM_ASSETS[filename]
    if (encoded === undefined) throw new Error(`缺少内联 wasm：${filename}`)
    const cached = wasmBytesCache.get(filename)
    if (cached !== undefined) return cached
    const bytes = base64ToBytes(encoded)
    wasmBytesCache.set(filename, bytes)
    return bytes
  }
}

/** Minimal subset of pdf.js `web/pdf_viewer.css` needed by the TextLayer. */
const TEXT_LAYER_CSS = `
.rd-pdf-overlay { position: absolute; inset: 0; overflow: hidden; }
.rd-pdf-overlay .textLayer {
  position: absolute;
  inset: 0;
  overflow: clip;
  opacity: 1;
  line-height: 1;
  text-align: initial;
  letter-spacing: normal;
  word-spacing: normal;
  text-size-adjust: none;
  forced-color-adjust: none;
  transform-origin: 0 0;
  caret-color: CanvasText;
  z-index: 2;
}
.rd-pdf-overlay .textLayer :is(span, br) {
  color: transparent;
  position: absolute;
  white-space: pre;
  cursor: text;
  transform-origin: 0% 0%;
  user-select: text;
}
.rd-pdf-overlay .textLayer > :not(.markedContent),
.rd-pdf-overlay .textLayer .markedContent span:not(.markedContent) {
  z-index: 1;
  --font-height: 0;
  font-size: calc(var(--text-scale-factor) * var(--font-height));
  --scale-x: 1;
  --rotate: 0deg;
  transform: rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv));
}
.rd-pdf-overlay .textLayer {
  --min-font-size: 1;
  --text-scale-factor: calc(var(--total-scale-factor) * var(--min-font-size));
  --min-font-size-inv: calc(1 / var(--min-font-size));
}
.rd-pdf-overlay .textLayer .markedContent { display: contents; }
.rd-pdf-overlay .textLayer ::selection { background: rgba(0, 100, 255, 0.28); }
.rd-pdf-overlay .textLayer br::selection { background: transparent; }
`

let styleInjected = false

function ensureTextLayerStyle(): void {
  if (styleInjected) return
  styleInjected = true
  const style = document.createElement('style')
  style.dataset.rdPdf = '1'
  style.textContent = TEXT_LAYER_CSS
  document.head.appendChild(style)
}

export interface RenderOptions {
  bytes: Uint8Array
  pageNumber: number
  scale: number
  canvas: HTMLCanvasElement
  overlay: HTMLElement
  /** Parsed page from the Host (kept for translate context and fallbacks). */
  page?: ParsedPage
  /**
   * Abort signal owned by the reader's render scheduler. Aborting cancels the
   * active pdf.js RenderTask / TextLayer so pages scrolled past stop competing
   * with the page the reader is looking at.
   */
  signal?: AbortSignal
  /**
   * Record drawing bounds for translation protection. This makes pdf.js track
   * images/operations for every page, so it is only enabled while translation
   * is on; ordinary reading does not pay that cost.
   */
  collectGraphics?: boolean
  /**
   * Deferred PDF link annotations. When supplied, canvas + text layer resolve
   * first and link boxes arrive asynchronously, keeping visible-page paint off
   * the annotation/destination lookup path.
   */
  onLinks?: (links: PageLink[]) => void
  /**
   * Called as soon as the canvas has been painted (possibly seconds before the
   * transparent text layer is complete on dense pages). Lets the reader reveal
   * the visible bitmap immediately and keep building selection text behind it.
   */
  onCanvasPainted?: () => void
}

export interface RenderResult {
  pageCount: number
  width: number
  height: number
  /** Internal PDF links (TOC, cross references) and external URLs. */
  links: PageLink[]
}

export interface PageLink {
  page?: number
  url?: string
  x: number
  y: number
  width: number
  height: number
}

export interface ThumbnailResult {
  /** page number -> data URL */
  [page: number]: string
}

export interface SelectionInfo {
  text: string
  /** Selection rect in viewport coordinates. */
  rect: DOMRect
  /** Character offsets in the page text layer (stable anchor for highlights). */
  start: number
  end: number
}

export interface HighlightTarget {
  quote: string
  start?: number
  end?: number
}

export interface LocalRect {
  x: number
  y: number
  width: number
  height: number
}

function prepareOverlay(overlay: HTMLElement): {
  textLayer: HTMLElement
  highlightLayer: HTMLElement
} {
  overlay.replaceChildren()
  overlay.classList.add('rd-pdf-overlay')
  overlay.style.position = 'absolute'
  overlay.style.inset = '0'
  overlay.style.overflow = 'hidden'
  const highlightLayer = document.createElement('div')
  highlightLayer.dataset.rdHighlights = '1'
  highlightLayer.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:1'
  overlay.appendChild(highlightLayer)
  const textLayer = document.createElement('div')
  textLayer.className = 'textLayer'
  overlay.appendChild(textLayer)
  return { textLayer, highlightLayer }
}

/** Render one page into `canvas` and mount the pdf.js text layer. */
export async function renderPage(options: RenderOptions): Promise<RenderResult> {
  const signal = options.signal
  const throwIfAborted = (): void => {
    if (signal?.aborted !== true) return
    const error = new Error('PDF page render cancelled')
    error.name = 'AbortError'
    throw error
  }
  throwIfAborted()
  ensureWorker()
  ensureTextLayerStyle()
  // T3: reuse the cached document (one parse per opened paper).
  const doc = await acquireDocument(options.bytes)
  throwIfAborted()
  const page = await doc.getPage(options.pageNumber)
  throwIfAborted()
  const viewport = page.getViewport({ scale: options.scale })
  const ratio = canvasRenderRatio(viewport.width, viewport.height, window.devicePixelRatio || 1)
  const canvas = options.canvas
  canvas.width = Math.round(viewport.width * ratio)
  canvas.height = Math.round(viewport.height * ratio)
  canvas.style.width = `${Math.round(viewport.width)}px`
  canvas.style.height = `${Math.round(viewport.height)}px`
  const context = canvas.getContext('2d')
  if (context === null) throw new Error('无法创建 canvas 上下文')
  pageRenderCount += 1
  let drawingOperations: Set<number> | undefined
  const baseRenderOptions: Parameters<typeof page.render>[0] = {
    canvas,
    canvasContext: context,
    viewport,
    transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
  }
  if (options.collectGraphics === true) {
    drawingOperations = new Set<number>()
    const collected = drawingOperations
    baseRenderOptions.recordImages = true
    baseRenderOptions.recordOperations = true
    baseRenderOptions.operationsFilter = (
      index: number,
      { fnArray, argsArray }: { fnArray: number[]; argsArray: unknown[][] },
    ): boolean => {
      const op = fnArray[index]
      const path = op === OPS.constructPath && argsArray[index]?.[0] !== OPS.endPath
      if (
        path ||
        op === OPS.shadingFill ||
        op === OPS.rawFillPath ||
        GROUPED_IMAGES.has(op ?? -1)
      ) {
        collected.add(index)
      }
      return true
    }
  }
  const renderTask = page.render(baseRenderOptions)
  const cancelRender = (): void => {
    renderTask.cancel()
  }
  signal?.addEventListener('abort', cancelRender, { once: true })
  try {
    await renderTask.promise
    if (signal?.aborted !== true) options.onCanvasPainted?.()
  } finally {
    signal?.removeEventListener('abort', cancelRender)
  }
  throwIfAborted()
  // Let pending scroll/input events run between the canvas and text layers.
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  throwIfAborted()

  const { textLayer } = prepareOverlay(options.overlay)
  try {
    if (drawingOperations !== undefined) {
      graphicsByLayer.set(textLayer, collectGraphics(page, drawingOperations))
    } else {
      graphicsByLayer.delete(textLayer)
    }
    textLayer.style.setProperty('--total-scale-factor', String(options.scale))
    textLayer.style.setProperty('--min-font-size', '1')
    const textContent = await page.getTextContent()
    throwIfAborted()
    const layer = new TextLayer({
      // Feed the official TextLayer incrementally: dense pages otherwise block
      // the main thread for seconds in one synchronous item-processing task.
      textContentSource: pacedTextContentStream(textContent, signal),
      container: textLayer,
      viewport,
    })
    const cancelTextLayer = (): void => {
      layer.cancel()
    }
    signal?.addEventListener('abort', cancelTextLayer, { once: true })
    try {
      await layer.render()
    } finally {
      signal?.removeEventListener('abort', cancelTextLayer)
    }
    throwIfAborted()
    if (options.onLinks === undefined) {
      const links = await collectPageLinks(doc, page, viewport)
      throwIfAborted()
      return { pageCount: doc.numPages, width: viewport.width, height: viewport.height, links }
    }
    void collectPageLinks(doc, page, viewport)
      .then((links) => {
        if (signal?.aborted !== true) options.onLinks?.(links)
      })
      .catch(() => undefined)
    return { pageCount: doc.numPages, width: viewport.width, height: viewport.height, links: [] }
  } catch (error) {
    // An aborted/cancelled attempt may have semi-populated the overlay; the
    // next attempt rebuilds it from scratch, and a still-needed old bitmap
    // must not show half a text layer in the meantime.
    options.overlay.replaceChildren()
    if (signal?.aborted === true) throwIfAborted()
    throw error
  }
}

const GROUPED_IMAGES = new Set([
  OPS.paintImageMaskXObject,
  OPS.paintImageMaskXObjectGroup,
  OPS.paintImageMaskXObjectRepeat,
  OPS.paintSolidColorImageMask,
  OPS.paintInlineImageXObjectGroup,
  OPS.paintImageXObjectRepeat,
])

interface RecordedOperationBoxes {
  isEmpty(index: number): boolean
  minX(index: number): number
  minY(index: number): number
  maxX(index: number): number
  maxY(index: number): number
}

// PDF.js records drawing bounds as fractions of the rendered canvas.
const graphicsByLayer = new WeakMap<HTMLElement, LocalBoxes[]>()

function collectGraphics(
  page: Awaited<ReturnType<PdfDocument['getPage']>>,
  drawingOperations: ReadonlySet<number>,
): LocalBoxes[] {
  const boxes: LocalBoxes[] = []
  const add = (left: number, top: number, right: number, bottom: number): void => {
    if (right > left && bottom > top) {
      boxes.push({ left, top, width: right - left, height: bottom - top })
    }
  }
  const operations = page.recordedBBoxes as RecordedOperationBoxes | null | undefined
  if (operations !== undefined && operations !== null) {
    for (const index of drawingOperations) {
      if (operations.isEmpty(index)) continue
      add(
        operations.minX(index),
        operations.minY(index),
        operations.maxX(index),
        operations.maxY(index),
      )
    }
  }
  const images = page.imageCoordinates as ArrayLike<number> | null | undefined
  if (images !== undefined && images !== null) {
    for (let index = 0; index + 5 < images.length; index += 6) {
      const ax = images[index] as number
      const ay = images[index + 1] as number
      const bx = images[index + 2] as number
      const by = images[index + 3] as number
      const cx = images[index + 4] as number
      const cy = images[index + 5] as number
      const dx = bx + cx - ax
      const dy = by + cy - ay
      add(
        Math.min(ax, bx, cx, dx),
        Math.min(ay, by, cy, dy),
        Math.max(ax, bx, cx, dx),
        Math.max(ay, by, cy, dy),
      )
    }
  }
  return boxes
}

/** Page dimensions at scale 1, used to lay out the continuous scroll column. */
export async function pageSizes(options: {
  bytes: Uint8Array
}): Promise<Array<{ page: number; width: number; height: number }>> {
  ensureWorker()
  const doc = await acquireDocument(options.bytes)
  const sizes: Array<{ page: number; width: number; height: number }> = []
  for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
    const page = await doc.getPage(pageNumber)
    const viewport = page.getViewport({ scale: 1 })
    sizes.push({ page: pageNumber, width: viewport.width, height: viewport.height })
  }
  return sizes
}

/** Render small page previews for the page-list sidebar (shares the cached document). */
export async function renderThumbnails(options: {
  bytes: Uint8Array
  width: number
  pages: readonly number[]
}): Promise<ThumbnailResult> {
  ensureWorker()
  const doc = await acquireDocument(options.bytes)
  const result: ThumbnailResult = {}
  for (const pageNumber of options.pages) {
    if (pageNumber < 1 || pageNumber > doc.numPages) continue
    const page = await doc.getPage(pageNumber)
    const base = page.getViewport({ scale: 1 })
    const scale = Math.max(0.05, Math.min(1, options.width / base.width))
    const viewport = page.getViewport({ scale })
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(viewport.width))
    canvas.height = Math.max(1, Math.round(viewport.height))
    const context = canvas.getContext('2d')
    if (context === null) continue
    pageRenderCount += 1
    await page.render({ canvas, canvasContext: context, viewport }).promise
    result[pageNumber] = canvas.toDataURL('image/jpeg', 0.72)
  }
  return result
}

interface PdfAnnotationLike {
  subtype?: string
  url?: string
  dest?: unknown
  rect?: number[]
}

/** PDF link annotations → clickable boxes (internal page links + URLs). */
async function collectPageLinks(
  doc: Awaited<ReturnType<typeof getDocument>['promise']>,
  page: Awaited<ReturnType<typeof doc.getPage>>,
  viewport: ReturnType<Awaited<ReturnType<typeof doc.getPage>>['getViewport']>,
): Promise<PageLink[]> {
  const links: PageLink[] = []
  let annotations: PdfAnnotationLike[]
  try {
    annotations = (await page.getAnnotations()) as unknown as PdfAnnotationLike[]
  } catch {
    return links
  }
  for (const annotation of annotations) {
    if (annotation.subtype !== 'Link' || !Array.isArray(annotation.rect)) continue
    // pdf.js 6 no longer ships `viewport.convertToViewportRectangle`; apply the
    // viewport transform ourselves (rotation included).
    const matrix = (viewport as unknown as { transform: number[] }).transform
    const apply = (px: number, py: number): [number, number] => [
      px * (matrix[0] ?? 1) + py * (matrix[2] ?? 0) + (matrix[4] ?? 0),
      px * (matrix[1] ?? 0) + py * (matrix[3] ?? 1) + (matrix[5] ?? 0),
    ]
    const p1 = apply(annotation.rect[0] ?? 0, annotation.rect[1] ?? 0)
    const p2 = apply(annotation.rect[2] ?? 0, annotation.rect[3] ?? 0)
    const x = Math.min(p1[0], p2[0])
    const y = Math.min(p1[1], p2[1])
    const width = Math.abs(p2[0] - p1[0])
    const height = Math.abs(p2[1] - p1[1])
    if (width < 2 || height < 2) continue
    const box = { x, y, width, height }
    if (typeof annotation.url === 'string' && annotation.url.length > 0) {
      links.push({ url: annotation.url, ...box })
      continue
    }
    const target = await resolveDestinationPage(doc, annotation.dest)
    if (target !== undefined) links.push({ page: target, ...box })
  }
  return links
}

async function resolveDestinationPage(
  doc: Awaited<ReturnType<typeof getDocument>['promise']>,
  dest: unknown,
): Promise<number | undefined> {
  try {
    const explicit =
      typeof dest === 'string'
        ? ((await doc.getDestination(dest)) as unknown[] | null)
        : Array.isArray(dest)
          ? dest
          : null
    if (explicit === null || explicit.length === 0) return undefined
    const reference = explicit[0] as Parameters<typeof doc.getPageIndex>[0]
    const index = await doc.getPageIndex(reference)
    return index + 1
  } catch {
    return undefined
  }
}

// --- Text layer helpers: selection, quote anchoring, highlight painting -----

interface TextNodeEntry {
  node: Text
  start: number
}

function collectTextNodes(textLayer: HTMLElement): { text: string; nodes: TextNodeEntry[] } {
  const walker = document.createTreeWalker(textLayer, NodeFilter.SHOW_TEXT)
  const nodes: TextNodeEntry[] = []
  let text = ''
  let current = walker.nextNode()
  while (current !== null) {
    const node = current as Text
    nodes.push({ node, start: text.length })
    text += node.data
    current = walker.nextNode()
  }
  return { text, nodes }
}

function locate(
  nodes: TextNodeEntry[],
  offset: number,
): { node: Text; offset: number } | undefined {
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    const entry = nodes[index]
    if (entry === undefined) continue
    if (offset >= entry.start) {
      return { node: entry.node, offset: Math.min(offset - entry.start, entry.node.data.length) }
    }
  }
  return undefined
}

function rangeFromOffsets(nodes: TextNodeEntry[], start: number, end: number): Range | undefined {
  const from = locate(nodes, start)
  const to = locate(nodes, end)
  if (from === undefined || to === undefined) return undefined
  const range = document.createRange()
  try {
    range.setStart(from.node, from.offset)
    range.setEnd(to.node, to.offset)
  } catch {
    return undefined
  }
  return range
}

/** All whitespace-tolerant matches of a quote inside the page text. */
function findQuoteMatches(
  pageText: string,
  quote: string,
  maxTokens = 24,
): Array<{ start: number; end: number }> {
  const tokens = quote
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter((token) => token.length > 0)
    .slice(0, maxTokens)
    .map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  if (tokens.length === 0) return []
  const pattern = tokens.join('[\\s\\S]{0,4}')
  const matches: Array<{ start: number; end: number }> = []
  let match: RegExpExecArray | null = null
  try {
    const regex = new RegExp(pattern, 'gi')
    match = regex.exec(pageText)
    while (match !== null && matches.length < 200) {
      matches.push({ start: match.index, end: match.index + match[0].length })
      // Avoid infinite loops on zero-length matches.
      regex.lastIndex = match.index + Math.max(1, match[0].length)
      match = regex.exec(pageText)
    }
  } catch {
    return []
  }
  return matches
}

/** Whitespace-tolerant search of a quote inside the page text. */
function findQuoteOffsets(
  pageText: string,
  quote: string,
): { start: number; end: number } | undefined {
  return findQuoteMatches(pageText, quote)[0]
}

/**
 * Rectangles (in element-local coordinates) covering a quote on this page.
 * Returns [] when the quote cannot be found in the current text layer.
 */
export function findQuoteRects(container: HTMLElement, quote: string): LocalRect[] {
  const textLayer = container.querySelector<HTMLElement>('.textLayer')
  if (textLayer === null) return []
  const { text, nodes } = collectTextNodes(textLayer)
  const offsets = findQuoteOffsets(text, quote)
  if (offsets === undefined) return []
  const range = rangeFromOffsets(nodes, offsets.start, offsets.end)
  if (range === undefined) return []
  const base = container.getBoundingClientRect()
  return Array.from(range.getClientRects())
    .filter((rect) => rect.width > 0.5 && rect.height > 0.5)
    .map((rect) => ({
      x: rect.left - base.left,
      y: rect.top - base.top,
      width: rect.width,
      height: rect.height,
    }))
}

/** Rectangles for a complete, unambiguous block in the translation layer. */
export function findTextRects(container: HTMLElement, text: string): LocalRect[] {
  return (
    locateTranslationBlock(container, text)?.eraseRects.map(({ left, top, width, height }) => ({
      x: left,
      y: top,
      width,
      height,
    })) ?? []
  )
}

interface TranslationRun extends TextNodeEntry {
  rect: LocalBoxes
  fontSize: number
  rotated: boolean
}

interface TranslationPageGeometry {
  width: number
  height: number
  runs: TranslationRun[]
  graphics: LocalBoxes[]
  normalized: ReturnType<typeof normalizeTranslationText>
}

const translationPages = new WeakMap<HTMLElement, TranslationPageGeometry>()

function getTranslationPage(container: HTMLElement): TranslationPageGeometry | undefined {
  const layer = container.querySelector<HTMLElement>('.textLayer')
  if (layer === null) return undefined
  const graphics = graphicsByLayer.get(layer)
  if (graphics === undefined) return undefined
  const base = container.getBoundingClientRect()
  if (base.width <= 0 || base.height <= 0) return undefined
  const cached = translationPages.get(layer)
  if (cached?.width === base.width && cached.height === base.height) return cached
  const { text, nodes } = collectTextNodes(layer)
  const runs: TranslationRun[] = []
  const probe = document.createRange()
  const metrics = layer.ownerDocument.createElement('canvas').getContext('2d')
  if (metrics === null) return undefined
  for (const entry of nodes) {
    const trimmed = entry.node.data.trim()
    if (trimmed === '') continue
    const start = entry.node.data.indexOf(trimmed)
    probe.setStart(entry.node, start)
    probe.setEnd(entry.node, start + trimmed.length)
    const rect = probe.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) continue
    const parent = entry.node.parentElement
    if (parent === null) continue
    const angle = Number.parseFloat(parent.style.getPropertyValue('--rotate'))
    const rotated = Number.isFinite(angle) && Math.abs(angle) > 1
    const style = getComputedStyle(parent)
    const fontSize = Number.parseFloat(style.fontSize)
    metrics.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
    const ink = metrics.measureText(trimmed)
    const fontHeight = ink.fontBoundingBoxAscent + ink.fontBoundingBoxDescent
    // Adjacent PDF baselines can have overlapping typographic boxes while
    // their visible glyphs are separated by several pixels.
    const inkScale = rect.height / fontHeight
    const useInk =
      !rotated && fontHeight > 0 && ink.actualBoundingBoxAscent + ink.actualBoundingBoxDescent > 0
    const topInset = useInk
      ? Math.max(0, ink.fontBoundingBoxAscent - ink.actualBoundingBoxAscent) * inkScale
      : 0
    const bottomInset = useInk
      ? Math.max(0, ink.fontBoundingBoxDescent - ink.actualBoundingBoxDescent) * inkScale
      : 0
    runs.push({
      ...entry,
      rect: {
        left: rect.left - base.left,
        top: rect.top - base.top + topInset,
        width: rect.width,
        height: rect.height - topInset - bottomInset,
      },
      fontSize: Number.isFinite(fontSize) ? fontSize : rect.height,
      rotated,
    })
  }
  const geometry: TranslationPageGeometry = {
    width: base.width,
    height: base.height,
    runs,
    graphics: graphics.map((rect) => ({
      left: rect.left * base.width,
      top: rect.top * base.height,
      width: rect.width * base.width,
      height: rect.height * base.height,
    })),
    normalized: normalizeTranslationText(text),
  }
  translationPages.set(layer, geometry)
  return geometry
}

function containsBox(outer: LocalBoxes, inner: LocalBoxes): boolean {
  return (
    outer.left <= inner.left &&
    outer.top <= inner.top &&
    outer.left + outer.width >= inner.left + inner.width - 0.02 &&
    outer.top + outer.height >= inner.top + inner.height - 0.02
  )
}

function intersectsBox(first: LocalBoxes, second: LocalBoxes, tolerance = 0): boolean {
  const intersection = overlap(first, second)
  return intersection.width > tolerance && intersection.height > tolerance
}

/**
 * Validate everything that will actually be painted. Callers pass the FINAL
 * erase rectangles (adaptive text/graphic margins and paint padding already
 * included) — nothing is expanded again here. When `ownedRuns` is given, any
 * non-owned run touching the text box or a painted strip is rejected even if
 * it happens to be geometrically inside the strip.
 */
function inspectTranslationArea(
  page: TranslationPageGeometry,
  bounds: LocalBoxes,
  eraseRects: readonly LocalBoxes[],
  ownedRuns?: readonly LocalBoxes[],
): { ok: true } | { ok: false; reason: TranslationFailureReason } {
  const inside = (rect: LocalBoxes): boolean =>
    rect.left >= -0.02 &&
    rect.top >= -0.02 &&
    rect.left + rect.width <= page.width + 0.02 &&
    rect.top + rect.height <= page.height + 0.02
  if (!inside(bounds) || !eraseRects.every(inside)) return { ok: false, reason: 'bounds-outside' }
  const owned = ownedRuns === undefined ? undefined : new Set(ownedRuns)
  for (const graphic of page.graphics) {
    if (intersectsBox(bounds, graphic) || eraseRects.some((rect) => intersectsBox(rect, graphic))) {
      return { ok: false, reason: 'graphics-overlap' }
    }
  }
  for (const run of page.runs) {
    const { rect, rotated } = run
    const touched =
      intersectsBox(bounds, rect, 0.05) || eraseRects.some((r) => intersectsBox(r, rect, 0.05))
    if (!touched) continue
    if (rotated) return { ok: false, reason: 'erasure-incomplete' }
    if (owned !== undefined && !owned.has(rect)) {
      return { ok: false, reason: 'erasure-incomplete' }
    }
    if (!eraseRects.some((erase) => containsBox(erase, rect))) {
      return { ok: false, reason: 'erasure-incomplete' }
    }
  }
  return { ok: true }
}

/** Validate a caller-provided overlay geometry against the page's graphics/text runs. */
export function isTranslationAreaSafe(
  container: HTMLElement,
  geometry: {
    bounds: LocalBoxes
    eraseRects: readonly LocalBoxes[]
    eraseRectsAreFinal?: boolean
  },
): boolean {
  const page = getTranslationPage(container)
  if (page === undefined) return false
  // Legacy callers pass pre-final strips that TranslationInk used to expand.
  const painted =
    geometry.eraseRectsAreFinal === true
      ? geometry.eraseRects
      : paintedEraseRects(geometry.eraseRects)
  return inspectTranslationArea(page, geometry.bounds, painted).ok
}

/** True when this overlay's text layer was rendered with drawing bounds recorded. */
export function hasTranslationGraphics(container: HTMLElement): boolean {
  const layer = container.querySelector<HTMLElement>('.textLayer')
  return layer !== null && graphicsByLayer.has(layer)
}

export interface PageGraphicBox {
  /** Fractions of the page (0..1), origin top-left. */
  x: number
  y: number
  width: number
  height: number
}

/**
 * Drawing/image bounds recorded while rendering this overlay, as page
 * fractions (origin top-left). Used by the reflowing "图文阅读" layout to find
 * figure regions; returns an empty list for overlays rendered without
 * `collectGraphics`.
 */
export function translationGraphics(container: HTMLElement): PageGraphicBox[] {
  const layer = container.querySelector<HTMLElement>('.textLayer')
  const boxes = layer === null ? undefined : graphicsByLayer.get(layer)
  if (boxes === undefined) return []
  return boxes.map((rect) => ({
    x: rect.left,
    y: rect.top,
    width: rect.width,
    height: rect.height,
  }))
}

interface DirectGeometry {
  geometry?: TranslationGeometry
  reason?: TranslationFailureReason
  runs: number
  fontSizes: number[]
  /** The exact glyph runs owned by this block (used by adaptive erasure + safety). */
  ownedRuns: LocalBoxes[]
  gapRatio?: number
}

/** Fast path: locate a unique complete text and check its line rhythm/alignment. */
function directTranslationGeometry(page: TranslationPageGeometry, text: string): DirectGeometry {
  const match = locateNormalizedText(page.normalized, text)
  if (match.start === undefined || match.end === undefined) {
    return { reason: match.reason ?? 'text-missing', runs: 0, fontSizes: [], ownedRuns: [] }
  }
  const runs: LocalBoxes[] = []
  const fontSizes: number[] = []
  let covered = ''
  for (const run of page.runs) {
    const value = run.node.data
    if (run.start >= match.end || run.start + value.length <= match.start) continue
    // The Host parser assigns full PDF text items to its blocks.
    if (
      run.rotated ||
      value.slice(0, Math.max(0, match.start - run.start)).trim() !== '' ||
      value.slice(Math.min(value.length, match.end - run.start)).trim() !== ''
    ) {
      return {
        reason: run.rotated ? 'rotated' : 'glyph-mismatch',
        runs: runs.length,
        fontSizes,
        ownedRuns: runs,
      }
    }
    runs.push(run.rect)
    fontSizes.push(run.fontSize)
    covered += value
  }
  if (
    runs.length === 0 ||
    normalizeTranslationText(covered).text !== normalizeTranslationText(text).text
  ) {
    return { reason: 'glyph-mismatch', runs: runs.length, fontSizes, ownedRuns: runs }
  }
  const sorted = [...fontSizes].sort((a, b) => a - b)
  const medianFont = sorted[Math.floor(sorted.length / 2)] ?? 0
  const detail = translationGeometryDetailed(runs, medianFont, medianFont)
  if (detail.geometry === undefined) {
    return {
      reason:
        detail.reason === undefined || detail.reason === 'invalid-input'
          ? 'glyph-alignment'
          : detail.reason,
      runs: runs.length,
      fontSizes,
      ownedRuns: runs,
    }
  }
  return { geometry: detail.geometry, runs: runs.length, fontSizes, ownedRuns: runs }
}

function expandDrawingBounds(
  page: TranslationPageGeometry,
  bounds: LocalBoxes,
  eraseRects: readonly LocalBoxes[],
  lineHeight: number,
  ownedRuns: readonly LocalBoxes[],
): LocalBoxes {
  const top = bounds.top
  const bottom = top + bounds.height
  const pad = lineHeight * 0.25
  let expandedTop = Math.max(0, top - pad)
  let expandedBottom = Math.min(page.height, bottom + pad)
  for (const rect of [...page.graphics, ...page.runs.map((run) => run.rect)]) {
    if (overlap(bounds, rect).width <= 0) continue
    const rectBottom = rect.top + rect.height
    if (rectBottom <= top) expandedTop = Math.max(expandedTop, (rectBottom + top) / 2)
    if (rect.top >= bottom) expandedBottom = Math.min(expandedBottom, (rect.top + bottom) / 2)
  }
  const expanded = { ...bounds, top: expandedTop, height: expandedBottom - expandedTop }
  return inspectTranslationArea(page, expanded, eraseRects, ownedRuns).ok ? expanded : bounds
}

/**
 * Compute the FINAL painted strips from raw glyph line boxes, then validate
 * the exact rectangles the ink layer will draw (no second expansion).
 */
function finalizeGeometry(
  page: TranslationPageGeometry,
  geometry: TranslationGeometry,
  ownedRuns: readonly LocalBoxes[],
): { geometry?: TranslationGeometry; reason?: TranslationFailureReason } {
  const eraseRects = finalPaintedEraseRects({
    rawStrips: geometry.eraseRects,
    ownedRuns,
    runs: page.runs.map((run) => run.rect),
    graphics: page.graphics,
    pageWidth: page.width,
    pageHeight: page.height,
  })
  const check = inspectTranslationArea(page, geometry.bounds, eraseRects, ownedRuns)
  if (!check.ok) return { reason: check.reason }
  const bounds = expandDrawingBounds(
    page,
    geometry.bounds,
    eraseRects,
    geometry.lineHeight,
    ownedRuns,
  )
  return { geometry: { ...geometry, bounds, eraseRects, eraseRectsAreFinal: true } }
}

function medianOf(values: readonly number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] ?? 0
}

/**
 * P0 second batch: only for a uniquely matched, completely covered block whose
 * direct failure is line spacing. Validate each structural segment with the
 * same rhythm/alignment checks and real glyph strips, then merge into one safe
 * drawing rectangle for the legacy whole-block translation.
 */
function structuredTranslationGeometry(
  page: TranslationPageGeometry,
  text: string,
  parsedPage: ParsedPage,
  blockId: string,
): { geometry?: TranslationGeometry; reason?: TranslationFailureReason; segments?: number } {
  const block = parsedPage.blocks.find((candidate) => candidate.id === blockId)
  if (block === undefined) return { reason: 'unverified' }
  const segments = segmentTranslationBlock(parsedPage, block, analyzePageStructure(parsedPage))
  if (segments.length < 2) return { reason: 'unverified' }
  const normalizedFull = normalizeTranslationText(text).text
  const normalizedSegments = segments
    .map((segment) => normalizeTranslationText(segment.text).text)
    .join('')
  if (normalizedSegments !== normalizedFull) return { reason: 'unverified' }
  const parts: TranslationGeometry[] = []
  const fontSizes: number[] = []
  const ownedRuns: LocalBoxes[] = []
  for (const segment of segments) {
    const direct = directTranslationGeometry(page, segment.text)
    if (direct.geometry === undefined) {
      return { reason: direct.reason ?? 'glyph-alignment', segments: segments.length }
    }
    const finalized = finalizeGeometry(page, direct.geometry, direct.ownedRuns)
    if (finalized.geometry === undefined) {
      return { reason: finalized.reason ?? 'erasure-incomplete', segments: segments.length }
    }
    parts.push(finalized.geometry)
    fontSizes.push(...direct.fontSizes)
    ownedRuns.push(...direct.ownedRuns)
  }
  const first = parts[0]
  if (first === undefined) return { reason: 'unverified' }
  const left = Math.min(...parts.map((part) => part.bounds.left))
  const top = Math.min(...parts.map((part) => part.bounds.top))
  const right = Math.max(...parts.map((part) => part.bounds.left + part.bounds.width))
  const bottom = Math.max(...parts.map((part) => part.bounds.top + part.bounds.height))
  const eraseRects = parts.flatMap((part) => part.eraseRects)
  const sourceFontSize = medianOf(fontSizes) || first.lineHeight
  const merged: TranslationGeometry = {
    bounds: { left, top, width: right - left, height: bottom - top },
    eraseRects,
    lineHeight: sourceFontSize,
    sourceFontSize,
    eraseRectsAreFinal: true,
  }
  const check = inspectTranslationArea(page, merged.bounds, eraseRects, ownedRuns)
  if (!check.ok) return { reason: check.reason ?? 'erasure-incomplete', segments: segments.length }
  return { geometry: merged, segments: segments.length }
}

/**
 * Fallback path: parsed line rectangles limit where to look; real TextLayer
 * glyph runs inside them must spell the exact sent fragment in order.
 */
function regionTranslationGeometry(
  page: TranslationPageGeometry,
  text: string,
  parsedPage: ParsedPage,
  blockIds: readonly string[],
): { geometry?: TranslationGeometry; reason?: TranslationFailureReason } {
  const lineBoxes = sourceLineBoxes(parsedPage, blockIds, page.width, page.height)
  if (lineBoxes.length === 0) return { reason: 'unverified' }
  const runs = page.runs.map((run) => ({
    rect: run.rect,
    text: run.node.data,
    rotated: run.rotated,
    fontSize: run.fontSize,
  }))
  const selected = selectFallbackRuns(lineBoxes, runs, text)
  if (selected.geometry === undefined) {
    const reason = selected.reason
    if (reason === 'rotated') return { reason: 'rotated' }
    if (reason === 'ambiguous') return { reason: 'text-ambiguous' }
    if (reason === 'line-spacing' || reason === 'column-jump' || reason === 'glyph-alignment') {
      return { reason }
    }
    return { reason: 'glyph-mismatch' }
  }
  const ownedRuns = (selected.runIndexes ?? []).flatMap((index) => {
    const run = runs[index]
    return run === undefined ? [] : [run.rect]
  })
  const finalized = finalizeGeometry(page, selected.geometry, ownedRuns)
  if (finalized.geometry === undefined) return { reason: finalized.reason ?? 'erasure-incomplete' }
  return { geometry: finalized.geometry }
}

/**
 * When the direct text match covered every glyph exactly but its stream-order
 * grouping failed (a wide word gap, inline equation, superscript, etc.), use
 * the parsed line boxes only to assign those SAME owned runs to lines. We do
 * not re-match unrelated glyphs here; every owned run must fall into one parsed
 * line, and the resulting line boxes still go through the strict final safety
 * validation. This repairs body paragraphs without trusting formula/figure
 * labels that happen to share a parsed line region.
 */
function lineGeometryFromOwnedRuns(
  page: TranslationPageGeometry,
  parsedPage: ParsedPage,
  blockIds: readonly string[],
  ownedRuns: readonly LocalBoxes[],
  fontSizes: readonly number[],
): { geometry?: TranslationGeometry; reason?: TranslationFailureReason } {
  const lineBoxes = sourceLineBoxes(parsedPage, blockIds, page.width, page.height)
  if (lineBoxes.length === 0 || ownedRuns.length === 0) return { reason: 'unverified' }
  const groups: LocalBoxes[][] = lineBoxes.map(() => [])
  const assigned = new Set<LocalBoxes>()
  for (let index = 0; index < lineBoxes.length; index += 1) {
    const line = lineBoxes[index]
    if (line === undefined) continue
    const tolerance = Math.max(1.5, line.height * 0.55)
    const group = groups[index]
    if (group === undefined) continue
    for (const rect of ownedRuns) {
      if (assigned.has(rect)) continue
      const cx = rect.left + rect.width / 2
      const cy = rect.top + rect.height / 2
      if (
        cx >= line.left - tolerance &&
        cx <= line.left + line.width + tolerance &&
        cy >= line.top - tolerance &&
        cy <= line.top + line.height + tolerance
      ) {
        group.push(rect)
        assigned.add(rect)
      }
    }
  }
  if (assigned.size !== ownedRuns.length) return { reason: 'unverified' }
  const lineRects: LocalBoxes[] = []
  for (const group of groups) {
    const first = group[0]
    if (first === undefined) continue
    let left = first.left
    let top = first.top
    let right = left + first.width
    let bottom = top + first.height
    for (const rect of group.slice(1)) {
      left = Math.min(left, rect.left)
      top = Math.min(top, rect.top)
      right = Math.max(right, rect.left + rect.width)
      bottom = Math.max(bottom, rect.top + rect.height)
    }
    lineRects.push({ left, top, width: right - left, height: bottom - top })
  }
  if (lineRects.length === 0) return { reason: 'unverified' }
  const font = medianOf(fontSizes) || medianOf(ownedRuns.map((rect) => rect.height))
  const built = translationGeometryFromLineRects(lineRects, font, font)
  if (built.geometry === undefined) {
    return {
      reason:
        built.reason === undefined || built.reason === 'invalid-input'
          ? 'glyph-alignment'
          : built.reason,
    }
  }
  return finalizeGeometry(page, built.geometry, ownedRuns)
}

export interface TranslationLocateContext {
  page?: ParsedPage
  /** Source block ids the text came from (one id enables structural splitting). */
  blockIds?: readonly string[]
}

/**
 * Detailed entry point used by the translation layout. The legacy
 * `locateTranslationBlock` below stays for highlights/search and only runs the
 * fast path.
 */
export function locateTranslationDetailed(
  container: HTMLElement,
  text: string,
  context: TranslationLocateContext = {},
): TranslationLocateResult {
  const page = getTranslationPage(container)
  if (page === undefined) {
    return { reason: 'text-layer-not-ready', primary: 'text-layer-not-ready' }
  }
  const direct = directTranslationGeometry(page, text)
  if (direct.geometry !== undefined) {
    const finalized = finalizeGeometry(page, direct.geometry, direct.ownedRuns)
    if (finalized.geometry !== undefined) {
      return { geometry: finalized.geometry, path: 'direct', runs: direct.runs }
    }
    return {
      reason: finalized.reason ?? 'erasure-incomplete',
      primary: finalized.reason ?? 'erasure-incomplete',
      runs: direct.runs,
    }
  }
  const result: TranslationLocateResult = {
    reason: direct.reason ?? 'glyph-mismatch',
    primary: direct.reason ?? 'glyph-mismatch',
    runs: direct.runs,
  }
  const blockIds = context.blockIds ?? []
  // Only a genuine line-spacing failure on a uniquely matched, fully covered
  // block may be repaired by structural segmentation. Never relax the global
  // spacing threshold: 2.25 would join regions that belong apart.
  if (
    direct.reason === 'line-spacing' &&
    context.page !== undefined &&
    blockIds.length === 1 &&
    blockIds[0] !== undefined
  ) {
    const structured = structuredTranslationGeometry(page, text, context.page, blockIds[0])
    if (structured.geometry !== undefined) {
      return {
        ...result,
        geometry: structured.geometry,
        path: 'structured',
        reason: undefined,
        segments: structured.segments,
        runs: direct.runs,
      }
    }
    result.structured = structured.reason ?? 'unverified'
  }
  if (
    context.page !== undefined &&
    blockIds.length > 0 &&
    direct.ownedRuns.length > 0 &&
    (direct.reason === 'line-spacing' ||
      direct.reason === 'column-jump' ||
      direct.reason === 'glyph-alignment')
  ) {
    const lineGeometry = lineGeometryFromOwnedRuns(
      page,
      context.page,
      blockIds,
      direct.ownedRuns,
      direct.fontSizes,
    )
    if (lineGeometry.geometry !== undefined) {
      return {
        ...result,
        geometry: lineGeometry.geometry,
        path: 'region',
        reason: undefined,
        runs: direct.runs,
      }
    }
  }
  if (context.page !== undefined && blockIds.length > 0) {
    const region = regionTranslationGeometry(page, text, context.page, blockIds)
    if (region.geometry !== undefined) {
      return { ...result, geometry: region.geometry, path: 'region', reason: undefined }
    }
    result.fallback = region.reason ?? 'glyph-mismatch'
  }
  return result
}

/** Locate unique full-block text and return separate erase strips and a verified drawing box. */
export function locateTranslationBlock(
  container: HTMLElement,
  text: string,
): TranslationGeometry | undefined {
  const page = getTranslationPage(container)
  if (page === undefined) return undefined
  const direct = directTranslationGeometry(page, text)
  if (direct.geometry === undefined) return undefined
  return finalizeGeometry(page, direct.geometry, direct.ownedRuns).geometry
}

/** Rectangles (element-local) for an explicit text-layer offset range. */
export function rectsForRange(container: HTMLElement, start: number, end: number): LocalRect[] {
  return blockRects(container, start, end)
}

/** Alias used by the bilingual reader: the DOM rectangles of one parsed block. */
export function blockRects(container: HTMLElement, start: number, end: number): LocalRect[] {
  const textLayer = container.querySelector<HTMLElement>('.textLayer')
  if (textLayer === null) return []
  const { nodes } = collectTextNodes(textLayer)
  const range = rangeFromOffsets(nodes, start, end)
  if (range === undefined) return []
  const base = container.getBoundingClientRect()
  return Array.from(range.getClientRects())
    .filter((rect) => rect.width > 0.5 && rect.height > 0.5)
    .map((rect) => ({
      x: rect.left - base.left,
      y: rect.top - base.top,
      width: rect.width,
      height: rect.height,
    }))
}

/** Global text-layer offsets of the current DOM selection (T4: element endpoints OK). */
function selectionOffsets(
  textLayer: HTMLElement,
  range: Range,
): { start: number; end: number } | undefined {
  const { text } = collectTextNodes(textLayer)
  /** Length of the text from the start of the text layer to a boundary. */
  const boundaryOffset = (node: Node, offset: number): number | undefined => {
    const probe = document.createRange()
    try {
      probe.setStart(textLayer, 0)
      probe.setEnd(node, offset)
    } catch {
      return undefined
    }
    return Math.min(probe.toString().length, text.length)
  }
  const a = boundaryOffset(range.startContainer, range.startOffset)
  const b = boundaryOffset(range.endContainer, range.endOffset)
  if (a === undefined || b === undefined) return undefined
  const start = Math.min(a, b)
  const end = Math.max(a, b)
  if (end <= start) return undefined
  return { start, end }
}

/** Current DOM selection inside the text layer (native, character-precise). */
export function selectionInfo(container: HTMLElement): SelectionInfo | undefined {
  const selection = window.getSelection()
  if (selection === null || selection.rangeCount === 0 || selection.isCollapsed) return undefined
  const range = selection.getRangeAt(0)
  if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) {
    return undefined
  }
  const textLayer = container.querySelector<HTMLElement>('.textLayer')
  if (textLayer === null) return undefined
  const text = selection.toString()
  if (text.trim().length === 0) return undefined
  const rect = range.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) return undefined
  const offsets = selectionOffsets(textLayer, range)
  if (offsets === undefined) return undefined
  return { text, rect, start: offsets.start, end: offsets.end }
}

/** Text of the given text-layer offsets (used to validate stored highlight anchors). */
export function textForOffsets(
  container: HTMLElement,
  start: number,
  end: number,
): string | undefined {
  const textLayer = container.querySelector<HTMLElement>('.textLayer')
  if (textLayer === null) return undefined
  const { text } = collectTextNodes(textLayer)
  if (start < 0 || end > text.length || end <= start) return undefined
  return text.slice(start, end)
}

/**
 * Repaint the yellow layer from highlight targets (T5 anchoring rules):
 * - stored offsets are trusted only when the text they cover still equals the
 *   saved quote; otherwise fall back to a quote search;
 * - a quote-only anchor is painted only when it occurs exactly once, because a
 *   repeated phrase must not silently land on the first occurrence.
 * Returns counts so the UI can explain highlights that could not be located.
 */
export function paintHighlights(
  container: HTMLElement,
  targets: readonly HighlightTarget[],
): number {
  return paintHighlightsReport(container, targets).painted
}

export interface PaintHighlightsReport {
  painted: number
  ambiguous: number
  missing: number
}

export function paintHighlightsReport(
  container: HTMLElement,
  targets: readonly HighlightTarget[],
): PaintHighlightsReport {
  const layer = container.querySelector<HTMLElement>('[data-rd-highlights="1"]')
  const textLayer = container.querySelector<HTMLElement>('.textLayer')
  if (layer === null || textLayer === null) return { painted: 0, ambiguous: 0, missing: 0 }
  layer.replaceChildren()
  const { text } = collectTextNodes(textLayer)
  const normalize = (value: string): string => value.replace(/\s+/g, ' ').trim()
  const paint = (
    rects: readonly { x: number; y: number; width: number; height: number }[],
  ): number => {
    for (const rect of rects) {
      const div = document.createElement('div')
      div.style.cssText = [
        'position:absolute',
        `left:${rect.x}px`,
        `top:${rect.y}px`,
        `width:${rect.width}px`,
        `height:${rect.height}px`,
        'background:rgba(255,214,0,0.45)',
        'border-radius:2px',
      ].join(';')
      layer.appendChild(div)
    }
    return rects.length
  }
  let painted = 0
  let ambiguous = 0
  let missing = 0
  for (const target of targets) {
    const offsetText =
      target.start !== undefined && target.end !== undefined && target.end > target.start
        ? textForOffsets(container, target.start, target.end)
        : undefined
    if (offsetText !== undefined && normalize(offsetText) === normalize(target.quote)) {
      painted += paint(rectsForRange(container, target.start as number, target.end as number))
      continue
    }
    const matches = findQuoteMatches(text, target.quote)
    if (matches.length === 1) {
      const match = matches[0]
      if (match !== undefined) {
        painted += paint(rectsForRange(container, match.start, match.end))
      }
    } else if (matches.length > 1) {
      ambiguous += 1
    } else {
      missing += 1
    }
  }
  return { painted, ambiguous, missing }
}

/**
 * Paint one specific search occurrence (orange) on top of saved highlights.
 * `ordinal` follows the text-layer reading order like `occurrences` from search.
 */
export function paintSearchMatch(container: HTMLElement, quote: string, ordinal: number): number {
  const layer = container.querySelector<HTMLElement>('[data-rd-highlights="1"]')
  const textLayer = container.querySelector<HTMLElement>('.textLayer')
  if (layer === null || textLayer === null) return 0
  const { text, nodes } = collectTextNodes(textLayer)
  const matches = findQuoteMatches(text, quote)
  const target = matches[Math.max(0, Math.min(matches.length - 1, ordinal))]
  if (target === undefined) return 0
  const range = rangeFromOffsets(nodes, target.start, target.end)
  if (range === undefined) return 0
  const base = container.getBoundingClientRect()
  let painted = 0
  for (const rect of Array.from(range.getClientRects())) {
    if (rect.width <= 0.5 || rect.height <= 0.5) continue
    const div = document.createElement('div')
    div.style.cssText = [
      'position:absolute',
      `left:${rect.left - base.left}px`,
      `top:${rect.top - base.top}px`,
      `width:${rect.width}px`,
      `height:${rect.height}px`,
      'background:rgba(255,140,0,0.50)',
      'border:1px solid rgba(230,110,0,0.9)',
      'border-radius:2px',
      'box-sizing:border-box',
    ].join(';')
    layer.appendChild(div)
    painted += 1
  }
  return painted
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

function mountSampleOverlay(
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
  const pageText = mountSampleOverlay(overlay, groupLines(items), pageHeight, scale)
  return {
    name: SAMPLE_PDF_NAME,
    pageCount: doc.numPages,
    width: viewport.width,
    height: viewport.height,
    pageText,
  }
}
