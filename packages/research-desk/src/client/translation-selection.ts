import type { HighlightEntry } from '../shared/vault.js'
import type { PositionedTranslation } from './translation-page.js'

/** Map a DOM boundary inside [root] to a character offset in root.textContent. */
export function textOffsetWithin(
  root: HTMLElement,
  node: Node,
  offset: number,
): number | undefined {
  if (!root.contains(node)) return undefined
  if (node === root) {
    let total = 0
    for (let index = 0; index < offset && index < root.childNodes.length; index += 1) {
      total += root.childNodes[index]?.textContent?.length ?? 0
    }
    return total
  }
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_ALL)
  let total = 0
  while (walker.nextNode()) {
    const current = walker.currentNode
    if (current === node) {
      if (current.nodeType === Node.TEXT_NODE) return total + offset
      let extra = 0
      for (let index = 0; index < offset && index < current.childNodes.length; index += 1) {
        extra += current.childNodes[index]?.textContent?.length ?? 0
      }
      return total + extra
    }
    if (current.nodeType === Node.TEXT_NODE) total += (current as Text).data.length
  }
  return undefined
}

interface SentenceSpan {
  start: number
  end: number
}

const sentencePattern = /[^。！？.!?;；]+[。！？.!?;；]?/gu

export function splitSentences(text: string): SentenceSpan[] {
  const spans: SentenceSpan[] = []
  let offset = 0
  for (const match of text.matchAll(sentencePattern)) {
    const value = match[0]
    if (value.trim() === '') {
      offset += value.length
      continue
    }
    const start = (match.index ?? 0) + value.search(/\S/u)
    const end = (match.index ?? 0) + value.trimEnd().length
    if (end > start) spans.push({ start, end })
    offset += value.length
  }
  if (spans.length === 0 && text.trim() !== '') spans.push({ start: 0, end: text.length })
  return spans
}

function wordStart(text: string, index: number): number {
  let start = Math.max(0, Math.min(text.length, index))
  while (start > 0 && /\S/u.test(text[start - 1] ?? '') && /\S/u.test(text[start] ?? '')) {
    start -= 1
  }
  return start
}

function wordEnd(text: string, index: number): number {
  let end = Math.max(0, Math.min(text.length, index))
  while (end < text.length && /\S/u.test(text[end] ?? '') && /\S/u.test(text[end - 1] ?? '')) {
    end += 1
  }
  return end
}

function clampSpan(start: number, end: number, length: number): SentenceSpan | undefined {
  const from = Math.max(0, Math.min(length, start))
  const to = Math.max(0, Math.min(length, end))
  if (to <= from) return undefined
  return { start: from, end: to }
}

/** Find the source-text range corresponding to a Chinese selection. */
export function mapTranslatedSelection(
  box: PositionedTranslation,
  chineseStart: number,
  chineseEnd: number,
): { quote: string; sourceStart: number; sourceEnd: number } | undefined {
  const source = box.source.trim()
  if (source === '') return undefined
  const chinese = box.lines.join('')
  if (chinese === '') return undefined
  const indentation = /^\u3000+/u.exec(chinese)?.[0].length ?? 0
  const start = Math.max(indentation, Math.min(chinese.length, chineseStart))
  const end = Math.max(start, Math.min(chinese.length, chineseEnd))
  if (end <= start) return undefined
  const selected = chinese.slice(start, end)
  if (selected.trim() === '') return undefined
  const zhText = chinese.slice(indentation)

  const zhSentences = splitSentences(zhText)
  const enSentences = splitSentences(source)
  let sourceStart: number
  let sourceEnd: number
  if (zhSentences.length > 0 && zhSentences.length === enSentences.length) {
    const localStart = start - indentation
    const localEnd = end - indentation
    const index = Math.max(
      0,
      zhSentences.findIndex((span) => span.end > localStart && span.start < localEnd),
    )
    const zhSpan = zhSentences[index] ?? zhSentences[0]
    const enSpan = enSentences[index] ?? enSentences[0]
    if (zhSpan === undefined || enSpan === undefined) return undefined
    const zhLength = Math.max(1, zhSpan.end - zhSpan.start)
    const ratioStart = Math.max(0, (localStart - zhSpan.start) / zhLength)
    const ratioEnd = Math.min(1, (localEnd - zhSpan.start) / zhLength)
    sourceStart = enSpan.start + ratioStart * (enSpan.end - enSpan.start)
    sourceEnd = enSpan.start + ratioEnd * (enSpan.end - enSpan.start)
  } else {
    const length = Math.max(1, zhText.length)
    sourceStart = ((start - indentation) / length) * source.length
    sourceEnd = ((end - indentation) / length) * source.length
  }

  const span = clampSpan(
    wordStart(source, Math.floor(sourceStart)),
    wordEnd(source, Math.ceil(sourceEnd)),
    source.length,
  )
  if (span === undefined) return undefined
  const quote = source.slice(span.start, span.end).trim()
  if (quote === '') return undefined
  return {
    quote: quote.slice(0, 500),
    sourceStart: span.start,
    sourceEnd: span.end,
  }
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

/** Chinese ink line indices covered by stored highlights (line-level tint). */
export function highlightedLineIndexes(
  box: PositionedTranslation,
  highlights: readonly HighlightEntry[],
): Set<number> {
  const lines = box.lines
  const chineseLength = lines.join('').length
  if (chineseLength === 0) return new Set()
  const source = normalizeWhitespace(box.source)
  if (source === '') return new Set()
  const result = new Set<number>()
  for (const highlight of highlights) {
    const quote = normalizeWhitespace(highlight.quote)
    if (quote === '') continue
    const index = source.indexOf(quote)
    if (index < 0) continue
    const ratioStart = index / source.length
    const ratioEnd = (index + quote.length) / source.length
    const zhStart = Math.floor(ratioStart * chineseLength)
    const zhEnd = Math.max(zhStart + 1, Math.ceil(ratioEnd * chineseLength))
    let offset = 0
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
      const length = lines[lineIndex]?.length ?? 0
      if (offset < zhEnd && offset + length > zhStart) result.add(lineIndex)
      offset += length
    }
  }
  return result
}
