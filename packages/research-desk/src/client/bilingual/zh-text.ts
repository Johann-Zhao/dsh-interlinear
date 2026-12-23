/**
 * Browser-side Chinese selection and persistent highlight helpers.
 *
 * The mirror page is ordinary React-owned HTML. We never wrap/split its text
 * nodes for annotations: selections are measured as block-local offsets and
 * saved marks are painted with the CSS Custom Highlight API. React may replace
 * the text on each translation batch/zoom; the effect simply rebuilds Ranges.
 */
import type { HighlightEntry } from '../../shared/vault.js'

export interface ZhBlockSelection {
  text: string
  /** UTF-16 offsets in the block's concatenated rendered text. */
  start: number
  end: number
  rect: DOMRect
}

export interface ZhArticleSelection extends ZhBlockSelection {
  page: number
  blockId: string
  block: HTMLElement
}

export function renderedTextNodes(root: Node): Text[] {
  const nodes: Text[] = []
  const doc = root.ownerDocument ?? document
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let current = walker.nextNode()
  while (current !== null) {
    if (current.nodeType === Node.TEXT_NODE && (current as Text).data.length > 0) {
      nodes.push(current as Text)
    }
    current = walker.nextNode()
  }
  return nodes
}

function boundaryInNodes(
  nodes: readonly Text[],
  offset: number,
): { node: Text; offset: number } | undefined {
  if (!Number.isInteger(offset) || offset < 0) return undefined
  let remaining = offset
  for (const node of nodes) {
    const length = node.data.length
    if (remaining <= length) return { node, offset: remaining }
    remaining -= length
  }
  return undefined
}

/** Native DOM Range for a block-local text span (not a whole-page offset). */
export function rangeForTextOffsets(root: Node, start: number, end: number): Range | undefined {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) {
    return undefined
  }
  const nodes = renderedTextNodes(root)
  const from = boundaryInNodes(nodes, start)
  const to = boundaryInNodes(nodes, end)
  if (from === undefined || to === undefined) return undefined
  const range = (root.ownerDocument ?? document).createRange()
  try {
    range.setStart(from.node, from.offset)
    range.setEnd(to.node, to.offset)
  } catch {
    return undefined
  }
  return range.collapsed ? undefined : range
}

/** Resolve a saved Chinese highlight against the block's current text. */
export function locateZhHighlightRange(
  block: Node,
  highlight: Pick<HighlightEntry, 'zhQuote' | 'zhStart' | 'zhEnd'>,
): Range | undefined {
  const quote = highlight.zhQuote ?? ''
  if (quote.trim() === '') return undefined
  const text = block.textContent ?? ''
  let start: number | undefined
  let end: number | undefined
  if (highlight.zhStart !== undefined || highlight.zhEnd !== undefined) {
    // Offsets were captured from this exact rendering. If the translation
    // changed and they no longer match, do not paint an unrelated sentence.
    if (
      highlight.zhStart === undefined ||
      highlight.zhEnd === undefined ||
      !Number.isInteger(highlight.zhStart) ||
      !Number.isInteger(highlight.zhEnd) ||
      text.slice(highlight.zhStart, highlight.zhEnd) !== quote
    ) {
      return undefined
    }
    start = highlight.zhStart
    end = highlight.zhEnd
  } else {
    // Backward compatibility for highlights saved before offsets existed.
    const index = text.indexOf(quote)
    if (index < 0) return undefined
    start = index
    end = index + quote.length
  }
  return rangeForTextOffsets(block, start, end)
}

function boundaryWithinBlock(block: HTMLElement, node: Node, offset: number): number | undefined {
  if (node !== block && !block.contains(node)) return undefined
  try {
    const prefix = (block.ownerDocument ?? document).createRange()
    prefix.selectNodeContents(block)
    prefix.setEnd(node, offset)
    return prefix.toString().length
  } catch {
    return undefined
  }
}

/** Trim whitespace while preserving offsets into the owning translation block. */
export function selectionInsideZhBlock(
  range: Range,
  block: HTMLElement,
): ZhBlockSelection | undefined {
  if (range.collapsed) return undefined
  if (
    (range.startContainer !== block && !block.contains(range.startContainer)) ||
    (range.endContainer !== block && !block.contains(range.endContainer))
  ) {
    return undefined
  }
  const raw = range.toString()
  if (raw.trim().length === 0) return undefined
  const startOffset = boundaryWithinBlock(block, range.startContainer, range.startOffset)
  const endOffset = boundaryWithinBlock(block, range.endContainer, range.endOffset)
  if (startOffset === undefined || endOffset === undefined) return undefined
  const leading = raw.length - raw.trimStart().length
  const trailing = raw.length - raw.trimEnd().length
  const start = startOffset + leading
  const end = endOffset - trailing
  if (end <= start) return undefined
  const rect = range.getBoundingClientRect()
  if (rect.width <= 0 && rect.height <= 0) return undefined
  return { text: raw.slice(leading, raw.length - trailing), start, end, rect }
}

/**
 * Current selection when both endpoints are inside one translated block of
 * one mirror article. Cross-block selection is deliberately not persisted to
 * a single block id; callers can treat the absence as "no menu".
 */
export function zhSelectionFromDom(
  selection: Selection,
  article: HTMLElement,
): ZhArticleSelection | undefined {
  if (selection.rangeCount === 0 || selection.isCollapsed) return undefined
  const range = selection.getRangeAt(0)
  const startElement =
    range.startContainer instanceof Element
      ? range.startContainer
      : range.startContainer.parentElement
  const block = startElement?.closest<HTMLElement>('[data-rd-zh="1"]')
  if (block === null || block === undefined || !article.contains(block)) return undefined
  const blockId = block.dataset.rdBlock
  const page = Number(article.dataset.rdMirrorPage)
  if (blockId === undefined || !Number.isInteger(page)) return undefined
  const inside = selectionInsideZhBlock(range, block)
  if (inside === undefined) return undefined
  return { ...inside, page, blockId, block }
}

interface HighlightRegistryLike {
  set(name: string, value: unknown): void
  delete(name: string): boolean
}

type HighlightConstructor = new (...ranges: Range[]) => unknown

const HIGHLIGHT_NAME = 'rd-zh-highlights'
/** All mounted mirror articles contribute Ranges to this one native highlight. */
const paintedRanges = new Map<string, Range>()

function registryAndConstructor():
  | {
      registry: HighlightRegistryLike
      Highlight: HighlightConstructor
    }
  | undefined {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistryLike } }).CSS
  const Highlight = (globalThis as { Highlight?: HighlightConstructor }).Highlight
  if (css?.highlights === undefined || typeof Highlight !== 'function') return undefined
  return { registry: css.highlights, Highlight }
}

function publishRange(key: string | undefined, range: Range | undefined): void {
  if (key === undefined) return
  const native = registryAndConstructor()
  if (native === undefined) return
  if (range === undefined) paintedRanges.delete(key)
  else paintedRanges.set(key, range)
  try {
    if (paintedRanges.size === 0) native.registry.delete(HIGHLIGHT_NAME)
    else native.registry.set(HIGHLIGHT_NAME, new native.Highlight(...paintedRanges.values()))
  } catch {
    // Older Chromium without the API keeps the native selection/menu; this
    // only degrades the persistent tint, never the article itself.
  }
}

/**
 * Register all saved Chinese highlights for one mirror page. Returns a cleanup
 * that removes just this article's ranges. `matched` counts Ranges resolved
 * even when the runtime lacks the native API.
 */
export function paintZhHighlights(
  article: HTMLElement,
  paperId: string,
  page: number,
  highlights: readonly HighlightEntry[],
): () => void {
  const keys: string[] = []
  let matched = 0
  for (const highlight of highlights) {
    if (
      highlight.page !== page ||
      highlight.zhQuote === undefined ||
      highlight.zhBlockId === undefined
    )
      continue
    const block = [...article.querySelectorAll<HTMLElement>('[data-rd-zh="1"]')].find(
      (element) => element.dataset.rdBlock === highlight.zhBlockId,
    )
    if (block === undefined) continue
    const range = locateZhHighlightRange(block, highlight)
    if (range === undefined) continue
    matched += 1
    const key = `rd-zh:${paperId}:${page}:${highlight.id}`
    const native = registryAndConstructor()
    if (native === undefined) continue
    keys.push(key)
    publishRange(key, range)
  }
  article.dataset.rdZhHighlights = String(matched)
  return () => {
    for (const key of keys) publishRange(key, undefined)
    article.dataset.rdZhHighlights = '0'
  }
}
