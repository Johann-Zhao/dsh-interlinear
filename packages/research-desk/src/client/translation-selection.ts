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
  if (zhSentences.length > 0 && enSentences.length > 0) {
    const localStart = start - indentation
    const localEnd = end - indentation
    const zhStartIndex = Math.max(
      0,
      zhSentences.findIndex((span) => span.end > localStart),
    )
    const zhEndIndex = Math.max(
      zhStartIndex,
      zhSentences.findIndex((span) => span.end >= localEnd),
    )
    const mapSentence = (index: number): number =>
      Math.max(
        0,
        Math.min(
          enSentences.length - 1,
          Math.round(((index + 0.5) / zhSentences.length) * enSentences.length - 0.5),
        ),
      )
    const zhStartSpan = zhSentences[zhStartIndex] ?? zhSentences[0]
    const zhEndSpan = zhSentences[zhEndIndex] ?? zhStartSpan
    const enStartSpan = enSentences[mapSentence(zhStartIndex)] ?? enSentences[0]
    const enEndSpan = enSentences[mapSentence(zhEndIndex)] ?? enStartSpan
    if (
      zhStartSpan === undefined ||
      zhEndSpan === undefined ||
      enStartSpan === undefined ||
      enEndSpan === undefined
    ) {
      return undefined
    }
    const startRatio = Math.max(
      0,
      Math.min(
        1,
        (localStart - zhStartSpan.start) / Math.max(1, zhStartSpan.end - zhStartSpan.start),
      ),
    )
    const endRatio = Math.max(
      0,
      Math.min(1, (localEnd - zhEndSpan.start) / Math.max(1, zhEndSpan.end - zhEndSpan.start)),
    )
    // Keep the English highlight on sentence boundaries; a selected Chinese
    // sentence then maps to its corresponding English sentence instead of a
    // mid-sentence character slice.
    sourceStart = enStartSpan.start + startRatio * Math.max(1, enStartSpan.end - enStartSpan.start)
    sourceEnd = enEndSpan.start + endRatio * Math.max(1, enEndSpan.end - enEndSpan.start)
  } else {
    const length = Math.max(1, zhText.length)
    sourceStart = ((start - indentation) / length) * source.length
    sourceEnd = ((end - indentation) / length) * source.length
  }

  const sourceSpan = clampSpan(Math.floor(sourceStart), Math.ceil(sourceEnd), source.length)
  if (sourceSpan === undefined) return undefined
  // Keep the saved English quote on sentence boundaries so a Chinese selection
  // corresponds to a complete English sentence rather than a mid-word slice.
  const containingStart =
    enSentences.find((span) => span.end > sourceSpan.start)?.start ?? sourceSpan.start
  const containingEnd =
    [...enSentences].reverse().find((span) => span.start < sourceSpan.end)?.end ?? sourceSpan.end
  const expanded = clampSpan(containingStart, containingEnd, source.length) ?? sourceSpan
  const quote = source.slice(expanded.start, expanded.end).trim()
  if (quote === '') return undefined
  return {
    quote: quote.slice(0, 500),
    sourceStart: expanded.start,
    sourceEnd: expanded.end,
  }
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

export interface HighlightRange {
  start: number
  end: number
}

/** Character ranges in a translation box that should be highlighted. */
export function highlightedRanges(
  box: PositionedTranslation,
  highlights: readonly HighlightEntry[],
): HighlightRange[] {
  const chinese = box.lines.join('')
  if (chinese === '') return []
  const source = normalizeWhitespace(box.source)
  const found: HighlightRange[] = []
  for (const highlight of highlights) {
    if (highlight.zhBlockId !== undefined && highlight.zhBlockId !== box.id) continue
    if (highlight.zhQuote !== undefined && highlight.zhQuote.trim() !== '') {
      const exact = chinese.indexOf(highlight.zhQuote.trim())
      if (exact >= 0) {
        found.push({ start: exact, end: exact + highlight.zhQuote.trim().length })
        continue
      }
    }
    const quote = normalizeWhitespace(highlight.quote)
    if (quote === '' || source === '') continue
    const index = source.indexOf(quote)
    if (index < 0) continue
    const ratioStart = index / source.length
    const ratioEnd = (index + quote.length) / source.length
    const start = Math.floor(ratioStart * chinese.length)
    const end = Math.max(start + 1, Math.ceil(ratioEnd * chinese.length))
    found.push({ start, end })
  }
  found.sort((a, b) => a.start - b.start)
  const merged: HighlightRange[] = []
  for (const range of found) {
    const previous = merged.at(-1)
    if (previous !== undefined && range.start <= previous.end) {
      previous.end = Math.max(previous.end, range.end)
    } else {
      merged.push({ ...range })
    }
  }
  return merged
}

/** Map an English source quote to the matching Chinese ink text (best effort). */
export function mapSourceQuoteToChinese(
  box: PositionedTranslation,
  quote: string,
): { zhQuote: string; zhBlockId: string } | undefined {
  const source = normalizeWhitespace(box.source)
  const target = normalizeWhitespace(quote)
  if (source === '' || target === '') return undefined
  const index = source.indexOf(target)
  if (index < 0) return undefined
  const chinese = box.lines.join('')
  const indentation = /^\u3000+/u.exec(chinese)?.[0].length ?? 0
  const text = chinese.slice(indentation)
  const ratioStart = index / source.length
  const ratioEnd = (index + target.length) / source.length
  const zhStart = Math.floor(ratioStart * text.length)
  const zhEnd = Math.max(zhStart + 1, Math.ceil(ratioEnd * text.length))
  const value = text.slice(zhStart, zhEnd).trim()
  if (value === '') return undefined
  return { zhQuote: value, zhBlockId: box.id }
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
