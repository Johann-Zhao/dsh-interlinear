/** Byte-scoped summary edits and conflict signatures (no whole-note rewriting). */
import { createHash } from 'node:crypto'
import { appError } from '../../shared/errors.js'
import { parseNote, replaceSection, SECTION_SUMMARY } from './note.js'
import { frontmatterSpan, patchFrontmatterContent } from './properties.js'

interface RawLine {
  start: number
  end: number
  text: string
  eol: string
}

function rawLines(content: string): RawLine[] {
  const lines: RawLine[] = []
  let cursor = 0
  while (cursor < content.length) {
    const newline = content.indexOf('\n', cursor)
    const end = newline < 0 ? content.length : newline + 1
    let text = content.slice(cursor, newline < 0 ? content.length : newline)
    let eol = newline < 0 ? '' : '\n'
    if (text.endsWith('\r')) {
      text = text.slice(0, -1)
      eol = '\r\n'
    }
    lines.push({ start: cursor, end, text, eol })
    cursor = end
  }
  return lines
}

function rawSummarySection(content: string): {
  lines: RawLine[]
  heading?: number
  boundary?: number
} {
  const span = frontmatterSpan(content)
  if (span === undefined) {
    throw appError('ERR_NOTE_CORRUPT', '笔记缺少完整 YAML frontmatter，拒绝改写摘要')
  }
  const lines = rawLines(content)
  let bodyIndex = lines.findIndex((line) => line.start >= span.closeStart)
  if (bodyIndex < 0) bodyIndex = lines.length - 1
  let fence: string | undefined
  const headings: number[] = []
  for (let index = bodyIndex + 1; index < lines.length; index += 1) {
    const line = lines[index]?.text ?? ''
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)
    if (marker !== null) {
      const char = marker[1]?.[0] ?? '`'
      if (fence === undefined) fence = char
      else if (fence === char) fence = undefined
      continue
    }
    if (fence === undefined && line.trim() === SECTION_SUMMARY) headings.push(index)
  }
  if (headings.length > 1) {
    throw appError('ERR_NOTE_CORRUPT', '摘要标题出现多次，无法确定要修改哪一节')
  }
  const heading = headings[0]
  if (heading === undefined) return { lines }
  let boundary = lines.length
  let currentFence: string | undefined
  for (let index = heading + 1; index < lines.length; index += 1) {
    const line = lines[index]?.text ?? ''
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)
    if (marker !== null) {
      const char = marker[1]?.[0] ?? '`'
      if (currentFence === undefined) currentFence = char
      else if (currentFence === char) currentFence = undefined
      continue
    }
    if (currentFence === undefined && /^#{1,2}\s+/.test(line)) {
      boundary = index
      break
    }
  }
  if (currentFence !== undefined) {
    throw appError('ERR_NOTE_CORRUPT', '摘要节内的代码围栏未闭合，无法安全确定区块范围')
  }
  return { lines, heading, boundary }
}

/** Stable token over exactly the summary section and its provenance marker. */
export function summarySignature(content: string): string {
  const parsed = parseNote(content)
  const state = parsed.frontmatter['summary']
  const section = rawSummarySection(content)
  const raw =
    section.heading === undefined || section.boundary === undefined
      ? ''
      : content.slice(
          section.lines[section.heading]?.end ?? 0,
          section.lines[section.boundary]?.start ?? content.length,
        )
  return createHash('sha256')
    .update(JSON.stringify({ summary: state ?? null, section: raw.replace(/\r\n/g, '\n').trim() }))
    .digest('hex')
}

/** Replace only the summary section body and provenance field. */
export function replaceSummaryContent(
  content: string,
  markdown: string,
  state: 'ai' | 'edited',
): string {
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const body = markdown.replace(/\r\n/g, '\n').trim().replace(/\n/g, eol)
  const withMarker = patchFrontmatterContent(content, { summary: state })
  const section: ReturnType<typeof rawSummarySection> = rawSummarySection(withMarker)
  if (section.heading === undefined || section.boundary === undefined) {
    const prefix =
      withMarker.length === 0 || withMarker.endsWith('\n') ? withMarker : `${withMarker}${eol}`
    const spacer = prefix.endsWith(`${eol}${eol}`) || prefix.length === 0 ? '' : eol
    return `${prefix}${spacer}${SECTION_SUMMARY}${eol}${eol}${body}${eol}`
  }
  const lines = section.lines
  const headingEnd = lines[section.heading]?.end ?? withMarker.length
  const boundaryStart = lines[section.boundary]?.start ?? withMarker.length
  const isEof = section.boundary >= lines.length
  const replacement = `${eol}${body}${body.length === 0 ? '' : eol}${eol}`
  if (isEof) {
    return `${withMarker.slice(0, headingEnd)}${eol}${body}${body.length === 0 ? '' : eol}`
  }
  return `${withMarker.slice(0, headingEnd)}${replacement}${withMarker.slice(boundaryStart)}`
}

// Kept for callers that only create a fresh summary body outside an existing file.
export function renderFreshSummary(markdown: string): string {
  return replaceSection('---\nschema: 2\n---\n# Note\n', SECTION_SUMMARY, markdown)
}
