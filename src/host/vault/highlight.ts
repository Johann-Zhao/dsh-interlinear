/**
 * Highlight service (FR-HL-01..05). Two independent owned blocks exist:
 *   - `## 高亮` (legacy, schema 2): read by `parseHighlights` and written only
 *     by the legacy writers (`addHighlight*` / `removeHighlight*`);
 *   - `## 高亮引用` (schema 3): read by `parseReferenceHighlights` and written
 *     only by the `*ReferenceHighlight*` writers.
 * `parseAllHighlights` merges both (legacy first) and annotates every entry
 * with `storage`. Legacy writers never touch the reference block and reference
 * writers never touch the legacy block, so an old workbench and a new one can
 * edit the same note without erasing each other's highlights.
 *
 * Canonical format (one entry, identical inside either block):
 *   > 原文句子（p.3） ^hl-a73de921b617
 *   <!-- span: 1234-1256 -->          ← optional, exact text-layer offsets
 *   <!-- zh: ... -->                  ← optional, encoded Chinese selection
 *   💡 我的想法：……                  ← optional
 *
 * The span comment keeps the exact occurrence when the same sentence/phrase
 * appears several times on one page (quote alone would anchor the first match).
 *
 * Writes are deliberately surgical and byte-preserving:
 *   - a new highlight is allocated a fresh CSPRNG block id and inserted at the
 *     end of the section; existing entries, free links, comments, blank lines
 *     and unknown text are never re-rendered;
 *   - removing a highlight cuts only that entry's own lines (quote, its
 *     immediately following canonical annotations and its trailing blank
 *     separator lines). Unknown or ambiguous structure makes removal refuse
 *     before anything is written.
 */
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { appError } from '../../shared/errors.js'
import type { HighlightEntry, HighlightStorage } from '../../shared/vault.js'
import { noteFilePath } from './config.js'
import { parseNote, SECTION_HIGHLIGHT_REFS, SECTION_HIGHLIGHTS, updateNoteRawFile } from './note.js'

export type { HighlightEntry, HighlightStorage }
export { SECTION_HIGHLIGHT_REFS, SECTION_HIGHLIGHTS }

export interface AddHighlightInput {
  quote: string
  page: number
  start?: number
  end?: number
  zhQuote?: string
  zhBlockId?: string
  zhStart?: number
  zhEnd?: number
  note?: string
}

const QUOTE_LINE = /^>\s*(.*?)\s*[（(]p\.?(\d+)[）)]\s*\^([A-Za-z0-9_-]+)\s*$/
const NOTE_LINE = /^💡\s*我的想法[:：]\s*(.*)$/
const SPAN_COMMENT = /^<!--\s*span:\s*(\d+)\s*-\s*(\d+)\s*-->$/
const ZH_COMMENT = /^<!--\s*zh:\s*(\S+)\s*-->$/
/** ATX H1/H2 boundary, optionally indented by up to three spaces. */
const H1_H2_BOUNDARY = /^ {0,3}#{1,2}(?:[ \t]+|$)/
/** The real `## 高亮` heading (legacy block; fence handling happens in `analyzeContent`). */
const HIGHLIGHT_HEADING = /^ {0,3}##[ \t]+高亮[ \t]*$/
/** The real `## 高亮引用` heading (schema 3 reference block). */
const REFERENCE_HIGHLIGHT_HEADING = /^ {0,3}##[ \t]+高亮引用[ \t]*$/

const CORRUPT_HINT =
  '本次没有修改笔记；请先在 Obsidian 中修复「## 高亮」区块，或从 Research/.research-desk/backups/notes/ 下的备份恢复后再试。'
const CORRUPT_HINT_REFS =
  '本次没有修改笔记；请先在 Obsidian 中修复「## 高亮引用」或「## 高亮」区块，或从 Research/.research-desk/backups/notes/ 下的备份恢复后再试。'

function headingFor(kind: HighlightStorage): string {
  return kind === 'legacy' ? SECTION_HIGHLIGHTS : SECTION_HIGHLIGHT_REFS
}

function corruptError(message: string, kind: HighlightStorage = 'legacy') {
  return appError('ERR_NOTE_CORRUPT', message, kind === 'legacy' ? CORRUPT_HINT : CORRUPT_HINT_REFS)
}

// --- Raw, byte-preserving line model -----------------------------------------

interface RawLine {
  /** Offset of the first character of the line. */
  start: number
  /** Offset just past the line content (before its line terminator). */
  textEnd: number
  /** Offset just past the line terminator (or EOF for an unterminated last line). */
  end: number
  /** Line content without the `\n` / `\r\n` terminator. */
  text: string
  /** `\r\n`, `\n` or `''` (unterminated last line). */
  eol: string
}

function scanRawLines(content: string): RawLine[] {
  const lines: RawLine[] = []
  let start = 0
  for (let index = 0; index < content.length; index += 1) {
    if (content.charCodeAt(index) !== 10) continue
    const textEnd = index > start && content.charCodeAt(index - 1) === 13 ? index - 1 : index
    lines.push({
      start,
      textEnd,
      end: index + 1,
      text: content.slice(start, textEnd),
      eol: content.slice(textEnd, index + 1),
    })
    start = index + 1
  }
  if (start < content.length) {
    lines.push({
      start,
      textEnd: content.length,
      end: content.length,
      text: content.slice(start),
      eol: '',
    })
  }
  return lines
}

interface FenceState {
  char: '`' | '~'
  length: number
}

function openingFence(text: string): FenceState | undefined {
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(text)
  if (match === null) return undefined
  const run = match[1] ?? ''
  const info = match[2] ?? ''
  // CommonMark: a backtick fence's info string may not contain a backtick.
  if (run.startsWith('`') && info.includes('`')) return undefined
  return { char: run.startsWith('`') ? '`' : '~', length: run.length }
}

function closesFence(text: string, fence: FenceState): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(text)
  if (match === null) return false
  const run = match[1] ?? ''
  return run.startsWith(fence.char) && run.length >= fence.length
}

interface ContentScan {
  lines: RawLine[]
  inFence: boolean[]
  /** Physical line indexes of real `## 高亮` headings (outside code fences). */
  highlightHeadings: number[]
  /** Physical line indexes of real `## 高亮引用` headings (outside code fences). */
  referenceHeadings: number[]
  /** Physical line indexes of real H1/H2 headings (outside code fences). */
  boundaries: number[]
  /** True when a fenced code block is still open at EOF. */
  unclosedFence: boolean
}

/**
 * Scan markdown structurally without rewriting anything. YAML frontmatter (if
 * well-formed) is skipped so its contents can never be mistaken for a heading;
 * fenced code blocks are tracked so `#`/`##` lines inside them stay ordinary
 * user text. Unclosed fences are reported for the write path to reject.
 */
function analyzeContent(content: string): ContentScan {
  const lines = scanRawLines(content)
  const inFence: boolean[] = lines.map(() => false)

  let scanFrom = 0
  if (lines.length > 0 && lines[0]?.text === '---' && lines[0]?.eol !== '') {
    for (let index = 1; index < lines.length; index += 1) {
      if (/^---[ \t]*$/.test(lines[index]?.text ?? '')) {
        scanFrom = index + 1
        break
      }
    }
  }

  let fence: FenceState | undefined
  for (let index = scanFrom; index < lines.length; index += 1) {
    const text = lines[index]?.text ?? ''
    if (fence !== undefined) {
      inFence[index] = true
      if (closesFence(text, fence)) fence = undefined
      continue
    }
    const opened = openingFence(text)
    if (opened !== undefined) {
      fence = opened
      inFence[index] = true
    }
  }

  const highlightHeadings: number[] = []
  const referenceHeadings: number[] = []
  const boundaries: number[] = []
  for (let index = scanFrom; index < lines.length; index += 1) {
    if (inFence[index] === true) continue
    const text = lines[index]?.text ?? ''
    if (HIGHLIGHT_HEADING.test(text)) highlightHeadings.push(index)
    if (REFERENCE_HIGHLIGHT_HEADING.test(text)) referenceHeadings.push(index)
    if (H1_H2_BOUNDARY.test(text)) boundaries.push(index)
  }
  return {
    lines,
    inFence,
    highlightHeadings,
    referenceHeadings,
    boundaries,
    unclosedFence: fence !== undefined,
  }
}

function firstBoundaryAfter(scan: ContentScan, headingIndex: number): number | undefined {
  for (const index of scan.boundaries) {
    if (index > headingIndex) return index
  }
  return undefined
}

function sectionBodyEnd(
  scan: ContentScan,
  boundaryIndex: number | undefined,
  contentLength: number,
): number {
  return boundaryIndex === undefined
    ? contentLength
    : (scan.lines[boundaryIndex]?.start ?? contentLength)
}

function rawSectionText(content: string, kind: HighlightStorage): string {
  const scan = analyzeContent(content)
  const headingIndex = (kind === 'legacy' ? scan.highlightHeadings : scan.referenceHeadings)[0]
  if (headingIndex === undefined) return ''
  const boundaryIndex = firstBoundaryAfter(scan, headingIndex)
  const bodyStart = scan.lines[headingIndex]?.end ?? content.length
  const bodyEnd = sectionBodyEnd(scan, boundaryIndex, content.length)
  if (bodyEnd <= bodyStart) return ''
  // Read API kept compatible with the old normalised view; write paths use raw bytes.
  return content.slice(bodyStart, bodyEnd).replace(/\r\n/g, '\n')
}

/** Extract the raw `## 高亮` (legacy) section text (without the heading). */
export function highlightSection(content: string): string {
  return rawSectionText(content, 'legacy')
}

/** Extract the raw `## 高亮引用` (schema 3) section text (without the heading). */
export function referenceHighlightSection(content: string): string {
  return rawSectionText(content, 'reference')
}

// --- Parsing (tolerant / read-only) ------------------------------------------

interface RawEntry {
  entry: HighlightEntry
  /** Physical line index of the `> quote（p.N） ^id` line. */
  startLine: number
  /** Physical line index just after the entry's own (optional) annotation lines. */
  endLine: number
}

function decodeZhComment(token: string): {
  quote?: string
  blockId?: string
  start?: number
  end?: number
} {
  try {
    const payload = JSON.parse(decodeURIComponent(token)) as {
      quote?: unknown
      blockId?: unknown
      start?: unknown
      end?: unknown
    }
    const decoded: { quote?: string; blockId?: string; start?: number; end?: number } = {}
    if (typeof payload.quote === 'string' && payload.quote.trim() !== '') {
      // Never truncate user-visible translations; old long comments must round-trip verbatim.
      decoded.quote = payload.quote.trim()
    }
    if (typeof payload.blockId === 'string' && payload.blockId !== '')
      decoded.blockId = payload.blockId
    if (
      typeof payload.start === 'number' &&
      typeof payload.end === 'number' &&
      Number.isInteger(payload.start) &&
      Number.isInteger(payload.end) &&
      payload.start >= 0 &&
      payload.end > payload.start
    ) {
      decoded.start = payload.start
      decoded.end = payload.end
    }
    return decoded
  } catch {
    // Malformed optional annotation: ignore it, keep the English highlight.
    return {}
  }
}

function parseEntriesInRange(
  lines: RawLine[],
  firstLine: number,
  endLine: number,
  inFence?: readonly boolean[],
): RawEntry[] {
  const entries: RawEntry[] = []
  const textAt = (index: number): string =>
    index >= firstLine && index < endLine ? (lines[index]?.text.trim() ?? '') : ''
  for (let index = firstLine; index < endLine; index += 1) {
    // Quote-looking sample text inside a fenced code block is user content,
    // not a real Obsidian block; never display it as an entry or delete it.
    if (inFence?.[index] === true) continue
    const match = QUOTE_LINE.exec(textAt(index))
    if (match === null) continue
    const quote = (match[1] ?? '').trim()
    const page = Number(match[2])
    const id = match[3] ?? ''
    if (quote.length === 0 || !Number.isFinite(page) || id.length === 0) continue
    const entry: HighlightEntry = { id, quote, page }
    let cursor = index + 1
    const spanMatch = SPAN_COMMENT.exec(textAt(cursor))
    if (spanMatch !== null) {
      const start = Number(spanMatch[1])
      const end = Number(spanMatch[2])
      if (Number.isInteger(start) && Number.isInteger(end) && end > start) {
        entry.start = start
        entry.end = end
      }
      cursor += 1
    }
    const zhMatch = ZH_COMMENT.exec(textAt(cursor))
    if (zhMatch !== null) {
      const decoded = decodeZhComment(zhMatch[1] ?? '')
      if (decoded.quote !== undefined) entry.zhQuote = decoded.quote
      if (decoded.blockId !== undefined) entry.zhBlockId = decoded.blockId
      if (decoded.start !== undefined && decoded.end !== undefined) {
        entry.zhStart = decoded.start
        entry.zhEnd = decoded.end
      }
      cursor += 1
    }
    const noteMatch = NOTE_LINE.exec(textAt(cursor))
    if (noteMatch !== null) {
      const note = (noteMatch[1] ?? '').trim()
      if (note.length > 0) entry.note = note
      cursor += 1
    }
    entries.push({ entry, startLine: index, endLine: cursor })
    index = cursor - 1
  }
  return entries
}

function parseEntriesForKind(content: string, kind: HighlightStorage): HighlightEntry[] {
  const scan = analyzeContent(content)
  const headingIndex = (kind === 'legacy' ? scan.highlightHeadings : scan.referenceHeadings)[0]
  if (headingIndex === undefined) return []
  const boundaryIndex = firstBoundaryAfter(scan, headingIndex)
  const endLine = boundaryIndex ?? scan.lines.length
  return parseEntriesInRange(scan.lines, headingIndex + 1, endLine, scan.inFence).map(
    (raw) => raw.entry,
  )
}

/** Read only the legacy `## 高亮` block (tolerant; historical shape without `storage`). */
export function parseHighlights(content: string): HighlightEntry[] {
  return parseEntriesForKind(content, 'legacy')
}

/** Read only the schema 3 `## 高亮引用` block (tolerant; no `storage` annotation). */
export function parseReferenceHighlights(content: string): HighlightEntry[] {
  return parseEntriesForKind(content, 'reference')
}

/**
 * Merged read of both owned blocks: legacy `## 高亮` entries first, then
 * `## 高亮引用` entries. Every returned entry carries `storage`; nothing is
 * deduplicated (the same id or selection in both blocks yields two entries).
 */
export function parseAllHighlights(content: string): HighlightEntry[] {
  return [
    ...parseHighlights(content).map((entry): HighlightEntry => ({ ...entry, storage: 'legacy' })),
    ...parseReferenceHighlights(content).map(
      (entry): HighlightEntry => ({ ...entry, storage: 'reference' }),
    ),
  ]
}

/**
 * Every recognised entry of *every* real highlight heading block in the note
 * (both owned headings, including extra duplicate headings that tolerant reads
 * ignore). Used only to keep freshly allocated ids unique across the whole note,
 * so a new id can never collide with an existing id in either owned block.
 */
function allExistingHighlightEntries(content: string): HighlightEntry[] {
  const scan = analyzeContent(content)
  const headings = [...scan.highlightHeadings, ...scan.referenceHeadings].sort((a, b) => a - b)
  const entries: HighlightEntry[] = []
  for (const headingIndex of headings) {
    const boundaryIndex = firstBoundaryAfter(scan, headingIndex)
    const endLine = boundaryIndex ?? scan.lines.length
    for (const raw of parseEntriesInRange(scan.lines, headingIndex + 1, endLine, scan.inFence)) {
      entries.push(raw.entry)
    }
  }
  return entries
}

// --- Rendering (fresh sections only) -----------------------------------------

function highlightLines(entry: HighlightEntry): string[] {
  const lines = [`> ${entry.quote}（p.${entry.page}） ^${entry.id}`]
  if (
    typeof entry.start === 'number' &&
    typeof entry.end === 'number' &&
    Number.isFinite(entry.start) &&
    Number.isFinite(entry.end) &&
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
          ...(entry.zhStart === undefined || entry.zhEnd === undefined
            ? {}
            : { start: entry.zhStart, end: entry.zhEnd }),
        }),
      )} -->`,
    )
  }
  if (entry.note !== undefined && entry.note.length > 0) lines.push(`💡 我的想法：${entry.note}`)
  return lines
}

/**
 * Render a complete fresh section payload (used for newly generated notes and
 * callers that intentionally build a section from scratch). Existing notes are
 * never rewritten with this; adding/removing edits only their own bytes.
 */
export function renderHighlights(entries: readonly HighlightEntry[]): string {
  if (entries.length === 0) return ''
  const blocks = entries.map((entry) => highlightLines(entry).join('\n'))
  return `${blocks.join('\n\n')}\n`
}

// --- IDs and entry construction ---------------------------------------------

/**
 * Obsidian 1.14.4 only resolves block ids of at most 16 characters (measured in
 * a real vault: 8- and 16-character ids link/embed correctly, a 17-character id
 * falls back to embedding the whole note). `hl-` + 13 CSPRNG hex digits is
 * exactly 16 characters (52 bits); candidates are still checked against every
 * existing id in both owned blocks. Older hand-written ids longer than this are
 * kept read-only as-is and are never renumbered; only new ids use this format.
 */
export const HIGHLIGHT_ID_MAX_LENGTH = 16
const HIGHLIGHT_ID_PREFIX = 'hl-'
const ID_LENGTH_HEX = HIGHLIGHT_ID_MAX_LENGTH - HIGHLIGHT_ID_PREFIX.length
const ID_RANDOM_BYTES = Math.ceil(ID_LENGTH_HEX / 2)

function allocateHighlightId(entries: readonly HighlightEntry[]): string {
  const existing = new Set(entries.map((entry) => entry.id))
  for (let attempt = 0; attempt < 1024; attempt += 1) {
    // 7 CSPRNG bytes -> 14 hex digits; keeping the first 13 yields 52 uniform bits.
    const hex = randomBytes(ID_RANDOM_BYTES).toString('hex').slice(0, ID_LENGTH_HEX)
    const candidate = `${HIGHLIGHT_ID_PREFIX}${hex}`
    if (!existing.has(candidate)) return candidate
  }
  throw appError(
    'ERR_INTERNAL',
    '无法生成不重复的高亮块 ID，本次没有写入任何内容，请重试。',
    '请重试；若持续出现请检查系统的随机数源是否可用。',
  )
}

function normalizedQuote(quote: string): string {
  return quote.replace(/\s+/g, ' ').trim()
}

function sameEntry(entry: HighlightEntry, input: AddHighlightInput, quote: string): boolean {
  if (entry.quote !== quote || entry.page !== input.page) return false
  const inputZhQuote = input.zhQuote?.trim()
  if (inputZhQuote !== undefined && inputZhQuote !== '') {
    if (entry.zhQuote !== inputZhQuote) return false
    if (input.zhBlockId !== undefined && entry.zhBlockId !== input.zhBlockId) return false
    const hasInputSpan =
      input.zhStart !== undefined &&
      input.zhEnd !== undefined &&
      Number.isInteger(input.zhStart) &&
      Number.isInteger(input.zhEnd)
    if (hasInputSpan) return entry.zhStart === input.zhStart && entry.zhEnd === input.zhEnd
    return true
  }
  // With offsets we can distinguish repeated phrases on the same page.
  if (input.start === undefined || input.end === undefined) return true
  return entry.start === input.start && entry.end === input.end
}

function validateAddInput(input: AddHighlightInput, quote: string): void {
  if (quote.length === 0) {
    throw appError('ERR_VALIDATION', '高亮原文为空，未写入任何内容。', '请先选中原文，再保存高亮。')
  }
  if (!Number.isInteger(input.page) || input.page < 0) {
    throw appError(
      'ERR_VALIDATION',
      '高亮页码不合法，未写入任何内容。',
      '请重新定位原文页码后再保存高亮。',
    )
  }
  if (input.note !== undefined && /[\r\n]/.test(input.note)) {
    throw appError(
      'ERR_VALIDATION',
      '高亮想法只能是一行文字，未写入任何内容。',
      '请把想法中的换行改为空格后再保存。',
    )
  }
  const hasZhStart = input.zhStart !== undefined
  const hasZhEnd = input.zhEnd !== undefined
  if (
    hasZhStart !== hasZhEnd ||
    (hasZhStart &&
      (!Number.isInteger(input.zhStart) ||
        !Number.isInteger(input.zhEnd) ||
        (input.zhStart ?? -1) < 0 ||
        (input.zhEnd ?? -1) <= (input.zhStart ?? -1)))
  ) {
    throw appError(
      'ERR_VALIDATION',
      '中文高亮偏移不合法，未写入任何内容。',
      '请重新选中译文中的文字后再保存高亮。',
    )
  }
}

function buildHighlightEntry(
  entries: readonly HighlightEntry[],
  input: AddHighlightInput,
  quote: string,
): HighlightEntry {
  const zhQuote = input.zhQuote?.trim()
  const zhStart = Number.isInteger(input.zhStart) ? input.zhStart : undefined
  const zhEnd = Number.isInteger(input.zhEnd) ? input.zhEnd : undefined
  return {
    id: allocateHighlightId(entries),
    quote,
    page: input.page,
    ...(input.start === undefined || input.end === undefined
      ? {}
      : { start: input.start, end: input.end }),
    ...(zhQuote === undefined || zhQuote === '' ? {} : { zhQuote }),
    ...(input.zhBlockId === undefined || input.zhBlockId === ''
      ? {}
      : { zhBlockId: input.zhBlockId }),
    ...(zhStart === undefined || zhEnd === undefined ? {} : { zhStart, zhEnd }),
    ...(input.note === undefined ? {} : { note: input.note }),
  }
}

// --- Byte-preserving section edits -------------------------------------------

function detectEol(text: string): string {
  const lastLf = text.lastIndexOf('\n')
  if (lastLf < 1) return '\n'
  return text.charCodeAt(lastLf - 1) === 13 ? '\r\n' : '\n'
}

/** The file's original trailing-newline sequence, or `''` when it had none. */
function originalFinalEol(content: string): string {
  if (content.endsWith('\r\n')) return '\r\n'
  if (content.endsWith('\n')) return '\n'
  return ''
}

/**
 * Separator to insert before a new block at `before.length` so the block starts
 * on its own line and is separated from preceding content by a blank line.
 * Existing separators are left untouched (no extra blank line is invented).
 */
function leadingSeparator(before: string, eol: string): string {
  if (before.length === 0) return ''
  if (before.endsWith('\n')) {
    const withoutFinalEol = before.endsWith('\r\n') ? before.slice(0, -2) : before.slice(0, -1)
    const lastLineText = withoutFinalEol.slice(withoutFinalEol.lastIndexOf('\n') + 1)
    // The previous physical line is already a blank separator line.
    return lastLineText.trim() === '' ? '' : eol
  }
  // The insertion point is inside an unterminated final line.
  const lastLineText = before.slice(before.lastIndexOf('\n') + 1)
  // A whitespace-only final line becomes the blank separator once terminated.
  return lastLineText.trim() === '' ? eol : eol + eol
}

interface StrictSectionLocation {
  scan: ContentScan
  headingIndex: number
  boundaryIndex: number | undefined
  bodyEnd: number
}

/**
 * Locate the one real heading for the owned section `kind`, refusing anything
 * whose range cannot be determined unambiguously. Returns `undefined` when the
 * note has no real heading of that kind (callers may append a fresh section).
 *
 * Reference writes additionally refuse a note with duplicated legacy `## 高亮`
 * headings: the merged read would be ambiguous and fresh ids must be unique
 * across every owned block.
 */
function locateStrictSection(
  content: string,
  kind: HighlightStorage = 'legacy',
): StrictSectionLocation | undefined {
  const scan = analyzeContent(content)
  const heading = headingFor(kind)
  if (kind === 'reference' && scan.highlightHeadings.length > 1) {
    throw corruptError(
      `笔记中存在 ${scan.highlightHeadings.length} 个真实的「${SECTION_HIGHLIGHTS}」标题，无法确定应写入哪一节，已拒绝自动改写。`,
      kind,
    )
  }
  const headings = kind === 'legacy' ? scan.highlightHeadings : scan.referenceHeadings
  if (headings.length > 1) {
    throw corruptError(
      `笔记中存在 ${headings.length} 个真实的「${heading}」标题，无法确定应写入哪一节，已拒绝自动改写。`,
      kind,
    )
  }
  const headingIndex = headings[0]
  if (headingIndex === undefined) return undefined
  const boundaryIndex = firstBoundaryAfter(scan, headingIndex)
  if (boundaryIndex === undefined && scan.unclosedFence) {
    throw corruptError(
      `「${heading}」之后存在未闭合的 Markdown 代码围栏，无法确定本节边界，已拒绝自动改写。`,
      kind,
    )
  }
  return {
    scan,
    headingIndex,
    boundaryIndex,
    bodyEnd: sectionBodyEnd(scan, boundaryIndex, content.length),
  }
}

function appendNewHighlightSection(
  content: string,
  entry: HighlightEntry,
  kind: HighlightStorage = 'legacy',
): string {
  const scan = analyzeContent(content)
  const headingText = headingFor(kind)
  if (scan.unclosedFence) {
    throw corruptError(
      `笔记中存在未闭合的 Markdown 代码围栏，无法安全追加新的「${headingText}」节，已拒绝自动改写。`,
      kind,
    )
  }
  const eol = detectEol(content)
  const leading = leadingSeparator(content, eol)
  const heading = `${headingText}${eol}${eol}`
  const block = highlightLines(entry).join(eol)
  // An empty/new file gets a normal trailing newline; an existing file keeps
  // its original "ends with newline or not" style.
  const trailing = content.length === 0 ? eol : originalFinalEol(content)
  return `${content}${leading}${heading}${block}${trailing}`
}

function insertAtSectionEnd(
  content: string,
  location: StrictSectionLocation,
  entry: HighlightEntry,
): string {
  const { scan, headingIndex, boundaryIndex, bodyEnd } = location
  const eol = scan.lines[headingIndex]?.eol || detectEol(content)
  const leading = leadingSeparator(content.slice(0, bodyEnd), eol)
  const block = highlightLines(entry).join(eol)
  // Before a following heading a blank separator line is required; at EOF
  // keep the note's original final-newline style.
  const trailing = boundaryIndex !== undefined ? eol + eol : originalFinalEol(content)
  return `${content.slice(0, bodyEnd)}${leading}${block}${trailing}${content.slice(bodyEnd)}`
}

// --- Pure content operations -------------------------------------------------

/** Add one highlight to note content; idempotent for the identical selection. */
export function addHighlightToContent(
  content: string,
  input: AddHighlightInput,
): { content: string; entry: HighlightEntry; created: boolean } {
  const quote = normalizedQuote(input.quote)
  validateAddInput(input, quote)
  // Ambiguous structure (duplicate real headings, unclosed fence swallowing
  // the boundary) is rejected before a single byte is changed, even when the
  // requested selection already exists.
  const location = locateStrictSection(content)
  const existingEntries = parseHighlights(content)
  const existing = existingEntries.find((entry) => sameEntry(entry, input, quote))
  if (existing !== undefined) return { content, entry: existing, created: false }

  // Fresh ids must not collide with any id already present in either owned
  // block (legacy `## 高亮` or schema 3 `## 高亮引用`).
  const entry = buildHighlightEntry(allExistingHighlightEntries(content), input, quote)
  if (location === undefined) {
    return { content: appendNewHighlightSection(content, entry), entry, created: true }
  }
  return { content: insertAtSectionEnd(content, location, entry), entry, created: true }
}

/**
 * Add one highlight to the schema 3 `## 高亮引用` block only. The legacy
 * `## 高亮` block is never written, re-rendered or given a new section.
 *
 * Idempotent for the identical selection (same normalized quote, page and,
 * when supplied, start/end offsets) already present in *either* owned block:
 * `created: false`, `content` is the exact input string and `entry` is the
 * existing legacy/reference entry as parsed (no `storage` annotation; use
 * `parseAllHighlights` when the source block is needed).
 */
export function addReferenceHighlightToContent(
  content: string,
  input: AddHighlightInput,
): { content: string; entry: HighlightEntry; created: boolean } {
  const quote = normalizedQuote(input.quote)
  validateAddInput(input, quote)
  // Ambiguous structure is rejected before a single byte changes, even when
  // the requested selection already exists (same rule as the legacy writer).
  const location = locateStrictSection(content, 'reference')
  const existing = [...parseHighlights(content), ...parseReferenceHighlights(content)].find(
    (entry) => sameEntry(entry, input, quote),
  )
  if (existing !== undefined) return { content, entry: existing, created: false }

  // Fresh ids avoid every id already present in either owned block.
  const entry = buildHighlightEntry(allExistingHighlightEntries(content), input, quote)
  if (location === undefined) {
    return {
      content: appendNewHighlightSection(content, entry, 'reference'),
      entry,
      created: true,
    }
  }
  return { content: insertAtSectionEnd(content, location, entry), entry, created: true }
}

function removeEntryFromContent(
  content: string,
  highlightId: string,
  kind: HighlightStorage,
): { content: string; removed: boolean } {
  const heading = headingFor(kind)
  // Validate the section structure first: on a note with duplicate real
  // headings or an unclosed fence swallowing the boundary we cannot even
  // claim that the target is absent, so report corruption instead of a no-op.
  const location = locateStrictSection(content, kind)
  if (location === undefined) return { content, removed: false }
  const entries = kind === 'legacy' ? parseHighlights(content) : parseReferenceHighlights(content)
  const matches = entries.filter((entry) => entry.id === highlightId)
  // A missing id is a true no-op: no write, no backup, no error.
  if (matches.length === 0) return { content, removed: false }
  if (matches.length > 1) {
    throw corruptError(
      `块 ID「${highlightId}」在「${heading}」中出现 ${matches.length} 次，无法确定要删除哪一条；已拒绝删除，避免误删多条。`,
      kind,
    )
  }

  const { scan, headingIndex, boundaryIndex, bodyEnd } = location
  const endLine = boundaryIndex ?? scan.lines.length
  const rawEntries = parseEntriesInRange(scan.lines, headingIndex + 1, endLine, scan.inFence)
  const target = rawEntries.find((raw) => raw.entry.id === highlightId)
  if (target === undefined) return { content, removed: false }

  // The bytes after the target's own lines must be a blank separator, the
  // section boundary/EOF, or the start of another recognised entry. Anything
  // else is an unknown structure glued to this entry: refuse rather than
  // orphan or accidentally delete user content.
  const nextLine = target.endLine
  if (nextLine < endLine) {
    const nextText = (scan.lines[nextLine]?.text ?? '').trim()
    if (nextText !== '') {
      const nextIsEntry = rawEntries.some((raw) => raw.startLine === nextLine)
      if (!nextIsEntry) {
        throw corruptError(
          `块 ID「${highlightId}」后紧随无法归属的未知内容，无法确定该条目的确切范围；已拒绝删除，未改动笔记。`,
          kind,
        )
      }
    }
  }

  let start = scan.lines[target.startLine]?.start
  if (start === undefined) return { content, removed: false }
  let after = target.endLine
  while (after < endLine && (scan.lines[after]?.text ?? '').trim() === '') after += 1
  // A trailing separator after the entry is consumed above. When the entry is
  // the last non-blank content of the section and has no trailing separator
  // (e.g. the last entry at EOF from `renderHighlights`), its adjacent
  // separator is the blank run immediately before it; remove that instead so
  // no orphan separator is left behind.
  if (after === target.endLine && after === endLine) {
    let before = target.startLine
    const firstOwnBodyLine = headingIndex + 1
    while (before > firstOwnBodyLine && (scan.lines[before - 1]?.text ?? '').trim() === '') {
      before -= 1
    }
    if (before < target.startLine) {
      start = scan.lines[before]?.start ?? start
    }
  }
  const end =
    after < endLine
      ? (scan.lines[after]?.start ?? bodyEnd)
      : boundaryIndex === undefined
        ? content.length
        : (scan.lines[boundaryIndex]?.start ?? content.length)
  return { content: `${content.slice(0, start)}${content.slice(end)}`, removed: true }
}

/** Remove one entry from the legacy `## 高亮` block only (historical API). */
export function removeHighlightFromContent(
  content: string,
  highlightId: string,
): { content: string; removed: boolean } {
  return removeEntryFromContent(content, highlightId, 'legacy')
}

/** Remove one entry from the schema 3 `## 高亮引用` block only. */
export function removeReferenceHighlightFromContent(
  content: string,
  highlightId: string,
): { content: string; removed: boolean } {
  return removeEntryFromContent(content, highlightId, 'reference')
}

// --- File-level helpers (single source of truth = the note) ----------------

function assertWritableNote(content: string): void {
  const parsed = parseNote(content)
  if (parsed.missingFrontmatter || parsed.invalidFrontmatter === true) {
    throw appError(
      'ERR_NOTE_CORRUPT',
      '笔记的 YAML frontmatter 缺失或损坏，已拒绝自动写入以免覆盖你的内容。',
      '请先修复该笔记开头的 YAML frontmatter，或从 Research/.research-desk/backups/notes/ 下的备份恢复后再试。',
    )
  }
}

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
  const quote = normalizedQuote(input.quote)
  validateAddInput(input, quote)
  // Compute the insertion INSIDE the raw read-modify-write loop so every retry
  // works on the freshest bytes on disk (never a stale pre-read) and keeps
  // concurrent additions made to the same section. No change -> null (no
  // write, no backup).
  const content = updateNoteRawFile(file, (currentContent) => {
    const next = addHighlightToContent(currentContent, input)
    if (!next.created) return null
    // Only a real write needs a healthy frontmatter; idempotent adds stay pure no-ops.
    assertWritableNote(currentContent)
    return next.content
  })
  return parseHighlights(content)
}

export function removeHighlight(
  vaultRoot: string,
  id: string,
  highlightId: string,
): HighlightEntry[] {
  const file = noteFilePath(vaultRoot, id)
  const content = updateNoteRawFile(file, (currentContent) => {
    const next = removeHighlightFromContent(currentContent, highlightId)
    if (!next.removed) return null
    // Missing-id removes are no-ops; only an actual deletion requires valid frontmatter.
    assertWritableNote(currentContent)
    return next.content
  })
  return parseHighlights(content)
}

/**
 * Add one reference highlight to an explicit note file (works for any actual
 * path, e.g. after Obsidian renamed/moved the note). Uses the same CAS raw-edit
 * loop, backup and atomic replace as every other note write. An idempotent add
 * writes nothing (no backup) and returns the current content plus the existing
 * entry (`created: false`). The returned `entry` never carries `storage`; the
 * single-section parsers keep the historical shape.
 */
export function addReferenceHighlightToFile(
  absoluteFile: string,
  input: AddHighlightInput,
): { content: string; entry: HighlightEntry; created: boolean } {
  const quote = normalizedQuote(input.quote)
  validateAddInput(input, quote)
  const outcomes: Array<{ content: string; entry: HighlightEntry; created: boolean }> = []
  const content = updateNoteRawFile(absoluteFile, (currentContent) => {
    const next = addReferenceHighlightToContent(currentContent, input)
    outcomes.push(next)
    if (!next.created) return null
    // Only a real write needs a healthy frontmatter; idempotent adds stay pure no-ops.
    assertWritableNote(currentContent)
    return next.content
  })
  const outcome = outcomes.at(-1)
  if (outcome === undefined) {
    throw appError('ERR_INTERNAL', '未能计算高亮引用的写入结果，本次没有写入任何内容，请重试。')
  }
  return { content, entry: outcome.entry, created: outcome.created }
}

/**
 * Remove one entry from the `## 高亮引用` block of an explicit note file.
 * Missing id / id that only exists in the legacy block is a true no-op: the
 * content is returned unchanged and nothing is written or backed up.
 */
export function removeReferenceHighlightFromFile(
  absoluteFile: string,
  highlightId: string,
): { content: string; removed: boolean } {
  const outcomes: Array<{ content: string; removed: boolean }> = []
  const content = updateNoteRawFile(absoluteFile, (currentContent) => {
    const next = removeReferenceHighlightFromContent(currentContent, highlightId)
    outcomes.push(next)
    if (!next.removed) return null
    // Missing-id removes are no-ops; only an actual deletion requires valid frontmatter.
    assertWritableNote(currentContent)
    return next.content
  })
  const outcome = outcomes.at(-1)
  if (outcome === undefined) {
    throw appError('ERR_INTERNAL', '未能计算高亮引用的删除结果，本次没有写入任何内容，请重试。')
  }
  return { content, removed: outcome.removed }
}

/**
 * Surgically remove one legacy `## 高亮` entry from an explicit note file
 * (supports notes Obsidian renamed/moved to a custom path). Only the target
 * entry's own lines in the legacy block are cut; the `## 高亮引用` block and
 * every other byte are preserved. A missing id, or an id that only exists in
 * the reference block, is a true no-op: nothing is written or backed up.
 *
 * Returns the merged read (`parseAllHighlights`) of the resulting note, so each
 * entry carries its `storage` (`'legacy' | 'reference'`).
 */
export function removeLegacyHighlightFromFile(
  absoluteFile: string,
  highlightId: string,
): HighlightEntry[] {
  const content = updateNoteRawFile(absoluteFile, (currentContent) => {
    const next = removeHighlightFromContent(currentContent, highlightId)
    if (!next.removed) return null
    // Missing-id removes are no-ops; only an actual deletion requires valid frontmatter.
    assertWritableNote(currentContent)
    return next.content
  })
  return parseAllHighlights(content)
}

/**
 * Convenience wrappers for the conventional papers layout. Both return the
 * merged read (`parseAllHighlights`): legacy entries first, then reference
 * entries, each annotated with `storage`.
 */
export function addReferenceHighlight(
  vaultRoot: string,
  id: string,
  input: AddHighlightInput,
): HighlightEntry[] {
  const file = noteFilePath(vaultRoot, id)
  const { content } = addReferenceHighlightToFile(file, input)
  return parseAllHighlights(content)
}

export function removeReferenceHighlight(
  vaultRoot: string,
  id: string,
  highlightId: string,
): HighlightEntry[] {
  const file = noteFilePath(vaultRoot, id)
  const { content } = removeReferenceHighlightFromFile(file, highlightId)
  return parseAllHighlights(content)
}
