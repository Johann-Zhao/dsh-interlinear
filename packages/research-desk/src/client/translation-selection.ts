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
  for (const match of text.matchAll(sentencePattern)) {
    const value = match[0]
    if (value.trim() === '') continue
    const start = (match.index ?? 0) + value.search(/\S/u)
    const end = (match.index ?? 0) + value.trimEnd().length
    if (end > start) spans.push({ start, end })
  }
  if (spans.length === 0 && text.trim() !== '') spans.push({ start: 0, end: text.length })
  return spans
}

function clampSpan(start: number, end: number, length: number): SentenceSpan | undefined {
  const from = Math.max(0, Math.min(length, start))
  const to = Math.max(0, Math.min(length, end))
  if (to <= from) return undefined
  return { start: from, end: to }
}

/**
 * Find a best-effort English quote for a Chinese selection.
 *
 * Sentence counts and character ratios are heuristics only, not an alignment
 * proof. The UI persists the actual Chinese selection text (zhQuote/zhBlockId)
 * verbatim, so a wrong guess here can only affect the English quote shown for
 * that Chinese highlight. Never use this result as an exact cross-lingual
 * anchor; true sentence-span alignment needs aligned MT output from the Host.
 */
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
    // P1 uses unit ids; an older anchor referencing the parent block still
    // applies to that block's units. A continuous paragraph may group several
    // legacy line fragments, so any grouped internal source id also matches.
    if (
      highlight.zhBlockId !== undefined &&
      highlight.zhBlockId !== box.id &&
      highlight.zhBlockId !== box.parentId &&
      !box.sourceIds.includes(highlight.zhBlockId)
    ) {
      continue
    }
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

/**
 * Map an English source quote back to Chinese ink text for bilingual sync.
 *
 * The returned anchor is persisted as an exact zhQuote, so this is deliberately
 * conservative: it returns a value only when both sides of the box split into
 * the same number of sentences AND the quote is exactly one or more complete
 * English sentences (whitespace-normalized). The same-index Chinese sentence
 * span is then used. Partial phrases, mismatched sentence counts and other
 * cases where positional correspondence is doubtful return undefined: the
 * highlight is still saved with its English quote and offsets, just without a
 * Chinese anchor. A character-ratio guess is never persisted.
 */
export function mapSourceQuoteToChinese(
  box: PositionedTranslation,
  quote: string,
): { zhQuote: string; zhBlockId: string } | undefined {
  const source = normalizeWhitespace(box.source)
  const target = normalizeWhitespace(quote)
  if (source === '' || target === '') return undefined
  const chinese = box.lines.join('')
  const indentation = /^\u3000+/u.exec(chinese)?.[0].length ?? 0
  const zhText = chinese.slice(indentation)
  if (zhText === '') return undefined

  const zhSentences = splitSentences(zhText)
  const enSentences = splitSentences(source)
  if (enSentences.length === 0 || zhSentences.length !== enSentences.length) return undefined

  for (let startIndex = 0; startIndex < enSentences.length; startIndex += 1) {
    const startSpan = enSentences[startIndex]
    if (startSpan === undefined) continue
    for (let endIndex = startIndex; endIndex < enSentences.length; endIndex += 1) {
      const endSpan = enSentences[endIndex]
      if (endSpan === undefined) continue
      if (source.slice(startSpan.start, endSpan.end) !== target) continue
      const zhStartSpan = zhSentences[startIndex]
      const zhEndSpan = zhSentences[endIndex]
      if (zhStartSpan === undefined || zhEndSpan === undefined) return undefined
      const value = zhText.slice(zhStartSpan.start, zhEndSpan.end).trim()
      if (value === '') return undefined
      return { zhQuote: value, zhBlockId: box.id }
    }
  }
  return undefined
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
