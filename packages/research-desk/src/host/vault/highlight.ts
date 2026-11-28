/**
 * Highlight service (FR-HL-01..05): highlights live in the note's `## 高亮`
 * section as Obsidian blockquotes with block ids, so they show up in Obsidian
 * immediately and survive manual edits.
 *
 * Canonical format (one entry):
 *   > 原文句子（p.3） ^hl-01
 *   <!-- span: 1234-1256 -->          ← optional, exact text-layer offsets
 *   💡 我的想法：……                  ← optional
 *
 * The span comment keeps the exact occurrence when the same sentence/phrase
 * appears several times on one page (quote alone would anchor the first match).
 */
import { readFileSync } from 'node:fs'
import type { HighlightEntry } from '../../shared/vault.js'
import { noteFilePath } from './config.js'
import { parseNote, replaceSection, SECTION_HIGHLIGHTS, updateNoteFile } from './note.js'

export type { HighlightEntry }

export interface AddHighlightInput {
  quote: string
  page: number
  start?: number
  end?: number
  zhQuote?: string
  zhBlockId?: string
  note?: string
}

const QUOTE_LINE = /^>\s*(.*?)\s*[（(]p\.?(\d+)[）)]\s*\^([A-Za-z0-9_-]+)\s*$/
const NOTE_LINE = /^💡\s*我的想法[:：]\s*(.*)$/
const SPAN_COMMENT = /^<!--\s*span:\s*(\d+)\s*-\s*(\d+)\s*-->$/
const ZH_COMMENT = /^<!--\s*zh:\s*(\S+)\s*-->$/
/** Extract the raw `## 高亮` section text (without the heading). */
export function highlightSection(content: string): string {
  const parsed = parseNote(content)
  const lines = parsed.body.split('\n')
  const start = lines.findIndex((line) => line.trim() === SECTION_HIGHLIGHTS)
  if (start < 0) return ''
  let end = lines.length
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^##\s+/.test(lines[index] ?? '') || /^#\s+/.test(lines[index] ?? '')) {
      end = index
      break
    }
  }
  return lines.slice(start + 1, end).join('\n')
}

export function parseHighlights(content: string): HighlightEntry[] {
  const lines = highlightSection(content).split('\n')
  const entries: HighlightEntry[] = []
  for (let index = 0; index < lines.length; index += 1) {
    const line = (lines[index] ?? '').trim()
    const match = QUOTE_LINE.exec(line)
    if (match === null) continue
    const quote = (match[1] ?? '').trim()
    const page = Number(match[2])
    const id = match[3] ?? ''
    if (quote.length === 0 || !Number.isFinite(page) || id.length === 0) continue
    const entry: HighlightEntry = { id, quote, page }
    let cursor = index + 1
    const spanMatch = SPAN_COMMENT.exec((lines[cursor] ?? '').trim())
    if (spanMatch !== null) {
      const start = Number(spanMatch[1])
      const end = Number(spanMatch[2])
      if (Number.isInteger(start) && Number.isInteger(end) && end > start) {
        entry.start = start
        entry.end = end
      }
      cursor += 1
    }
    const zhMatch = ZH_COMMENT.exec((lines[cursor] ?? '').trim())
    if (zhMatch !== null) {
      try {
        const payload = JSON.parse(decodeURIComponent(zhMatch[1] ?? '')) as {
          quote?: unknown
          blockId?: unknown
        }
        if (typeof payload.quote === 'string' && payload.quote.trim() !== '') {
          entry.zhQuote = payload.quote.trim().slice(0, 500)
        }
        if (typeof payload.blockId === 'string' && payload.blockId !== '') {
          entry.zhBlockId = payload.blockId
        }
      } catch {
        // Malformed optional annotation: ignore it, keep the English highlight.
      }
      cursor += 1
    }
    const noteMatch = NOTE_LINE.exec((lines[cursor] ?? '').trim())
    if (noteMatch !== null) {
      const note = (noteMatch[1] ?? '').trim()
      if (note.length > 0) entry.note = note
      cursor += 1
    }
    index = cursor - 1
    entries.push(entry)
  }
  return entries
}

export function renderHighlights(entries: readonly HighlightEntry[]): string {
  if (entries.length === 0) return ''
  const blocks = entries.map((entry) => {
    const lines = [`> ${entry.quote}（p.${entry.page}） ^${entry.id}`]
    if (
      typeof entry.start === 'number' &&
      typeof entry.end === 'number' &&
      entry.end > entry.start
    ) {
      lines.push(`<!-- span: ${entry.start}-${entry.end} -->`)
    }
    if (entry.zhQuote !== undefined && entry.zhQuote.length > 0) {
      lines.push(
        `<!-- zh: ${encodeURIComponent(
          JSON.stringify({
            quote: entry.zhQuote,
            ...(entry.zhBlockId === undefined ? {} : { blockId: entry.zhBlockId }),
          }),
        )} -->`,
      )
    }
    if (entry.note !== undefined && entry.note.length > 0) lines.push(`💡 我的想法：${entry.note}`)
    return lines.join('\n')
  })
  return `${blocks.join('\n\n')}\n`
}

function nextHighlightId(entries: readonly HighlightEntry[]): string {
  let max = 0
  for (const entry of entries) {
    const match = /^hl-(\d+)$/.exec(entry.id)
    if (match !== null) max = Math.max(max, Number(match[1]))
  }
  return `hl-${String(max + 1).padStart(2, '0')}`
}

function sameEntry(entry: HighlightEntry, input: AddHighlightInput): boolean {
  if (entry.quote !== input.quote.replace(/\s+/g, ' ').trim() || entry.page !== input.page) {
    return false
  }
  // With offsets we can distinguish repeated phrases on the same page.
  if (input.start === undefined || input.end === undefined) return true
  return entry.start === input.start && entry.end === input.end
}

/** Add one highlight to note content; idempotent for the identical selection. */
export function addHighlightToContent(
  content: string,
  input: AddHighlightInput,
): { content: string; entry: HighlightEntry; created: boolean } {
  const quote = input.quote.replace(/\s+/g, ' ').trim()
  if (quote.length === 0) throw new Error('高亮原文为空')
  const entries = parseHighlights(content)
  const existing = entries.find((entry) => sameEntry(entry, input))
  if (existing !== undefined) return { content, entry: existing, created: false }
  const entry: HighlightEntry = {
    id: nextHighlightId(entries),
    quote,
    page: input.page,
    ...(input.start === undefined || input.end === undefined
      ? {}
      : { start: input.start, end: input.end }),
    ...(input.zhQuote === undefined || input.zhQuote.trim() === ''
      ? {}
      : { zhQuote: input.zhQuote.trim().slice(0, 500) }),
    ...(input.zhBlockId === undefined || input.zhBlockId === ''
      ? {}
      : { zhBlockId: input.zhBlockId }),
    ...(input.note === undefined ? {} : { note: input.note }),
  }
  const next = [...entries, entry]
  return {
    content: replaceSection(content, SECTION_HIGHLIGHTS, renderHighlights(next)),
    entry,
    created: true,
  }
}

export function removeHighlightFromContent(
  content: string,
  highlightId: string,
): { content: string; removed: boolean } {
  const entries = parseHighlights(content)
  const next = entries.filter((entry) => entry.id !== highlightId)
  if (next.length === entries.length) return { content, removed: false }
  return {
    content: replaceSection(content, SECTION_HIGHLIGHTS, renderHighlights(next)),
    removed: true,
  }
}

// --- File-level helpers (single source of truth = the note) ----------------

export function listHighlights(vaultRoot: string, id: string): HighlightEntry[] {
  const file = noteFilePath(vaultRoot, id)
  return parseHighlights(readFileSync(file, 'utf8'))
}

export function addHighlight(
  vaultRoot: string,
  id: string,
  input: AddHighlightInput,
): HighlightEntry[] {
  const file = noteFilePath(vaultRoot, id)
  const current = parseHighlights(readFileSync(file, 'utf8'))
  const quote = input.quote.replace(/\s+/g, ' ').trim()
  if (quote.length === 0) throw new Error('高亮原文为空')
  const existing = current.find((entry) => sameEntry(entry, input))
  if (existing !== undefined) return current
  const entry: HighlightEntry = {
    id: nextHighlightId(current),
    quote,
    page: input.page,
    ...(input.start === undefined || input.end === undefined
      ? {}
      : { start: input.start, end: input.end }),
    ...(input.zhQuote === undefined || input.zhQuote.trim() === ''
      ? {}
      : { zhQuote: input.zhQuote.trim().slice(0, 500) }),
    ...(input.zhBlockId === undefined || input.zhBlockId === ''
      ? {}
      : { zhBlockId: input.zhBlockId }),
    ...(input.note === undefined ? {} : { note: input.note }),
  }
  const next = [...current, entry]
  updateNoteFile(file, { highlights: renderHighlights(next) })
  return next
}

export function removeHighlight(
  vaultRoot: string,
  id: string,
  highlightId: string,
): HighlightEntry[] {
  const file = noteFilePath(vaultRoot, id)
  const current = parseHighlights(readFileSync(file, 'utf8'))
  const next = current.filter((entry) => entry.id !== highlightId)
  if (next.length !== current.length) {
    updateNoteFile(file, { highlights: renderHighlights(next) })
  }
  return next
}
