/**
 * Obsidian note contract v2 (ADR-0007 / FR-OBS-02/03).
 *
 * A note is YAML frontmatter + markdown body. The plugin only owns:
 *   - the frontmatter fields listed in `VaultNoteFrontmatter`
 *   - the three sections `## 摘要`, `## 高亮`, `## AI 摘录`
 * Everything else in the file belongs to the user and must be preserved.
 */
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import type { ReadingStatus, SummaryState } from '../../shared/vault.js'

export type { ReadingStatus, SummaryState }

export interface VaultNoteFrontmatter {
  schema: 2
  id: string
  title: string
  authors: string[]
  year?: number
  venue?: string
  doi?: string
  tags: string[]
  status: ReadingStatus
  added: string
  summary?: SummaryState
  parse_quality?: 'high' | 'low'
  pdf_path?: string
  last_page?: number
}

export interface NoteSeed {
  id: string
  title: string
  authors: string[]
  year?: number
  venue?: string
  doi?: string
  tags?: string[]
  serial?: string
  summary?: SummaryState
  parseQuality?: 'high' | 'low'
  pdfPath?: string
  added?: string
}

export const SECTION_SUMMARY = '## 摘要'
export const SECTION_HIGHLIGHTS = '## 高亮'
export const SECTION_AI = '## AI 摘录'

function today(): string {
  return new Date().toISOString().slice(0, 10)
}

export function frontmatterFor(seed: NoteSeed): VaultNoteFrontmatter {
  const fm: VaultNoteFrontmatter = {
    schema: 2,
    id: seed.id,
    title: seed.title,
    authors: seed.authors,
    tags: seed.tags ?? ['未分类'],
    status: '待读',
    added: seed.added ?? today(),
    summary: seed.summary ?? 'none',
  }
  if (seed.year !== undefined) fm.year = seed.year
  if (seed.venue !== undefined) fm.venue = seed.venue
  if (seed.doi !== undefined) fm.doi = seed.doi
  if (seed.parseQuality !== undefined) fm.parse_quality = seed.parseQuality
  if (seed.pdfPath !== undefined) fm.pdf_path = seed.pdfPath
  return fm
}

/** Render a fresh note for a newly imported paper (FR-OBS-02). */
export function renderNote(seed: NoteSeed): string {
  const fm = frontmatterFor(seed)
  const yamlText = stringifyYaml(fm, { lineWidth: 100 }).trimEnd()
  return [
    '---',
    yamlText,
    '---',
    '',
    `# ${seed.title}`,
    '',
    SECTION_SUMMARY,
    '',
    '> （读完点「生成摘要」，或自己写。AI 草稿会标注 summary: ai）',
    '',
    SECTION_HIGHLIGHTS,
    '',
    SECTION_AI,
    '',
  ].join('\n')
}

export interface ParsedNote {
  frontmatter: Record<string, unknown>
  body: string
  /** True when the file did not start with a YAML frontmatter block. */
  missingFrontmatter: boolean
}

/** Tolerant parser: user-edited files must never crash the tool. */
export function parseNote(content: string): ParsedNote {
  const normalized = content.replace(/\r\n/g, '\n')
  if (!normalized.startsWith('---\n')) {
    return { frontmatter: {}, body: normalized, missingFrontmatter: true }
  }
  const end = normalized.indexOf('\n---', 4)
  if (end < 0) return { frontmatter: {}, body: normalized, missingFrontmatter: true }
  const yamlText = normalized.slice(4, end)
  const body = normalized.slice(end + 4).replace(/^\n+/, '')
  try {
    const data = parseYaml(yamlText)
    return {
      frontmatter:
        typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {},
      body,
      missingFrontmatter: false,
    }
  } catch {
    return { frontmatter: {}, body: normalized, missingFrontmatter: true }
  }
}

/** Find a `## heading` section and return [start, end) line indexes. */
function sectionRange(lines: string[], heading: string): [number, number] | undefined {
  const start = lines.findIndex((line) => line.trim() === heading)
  if (start < 0) return undefined
  let end = lines.length
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (/^##\s+/.test(line) || /^#\s+/.test(line)) {
      end = index
      break
    }
  }
  return [start, end]
}

function trimBlankEdges(lines: string[]): string[] {
  let start = 0
  let end = lines.length
  while (start < end && lines[start]?.trim() === '') start += 1
  while (end > start && lines[end - 1]?.trim() === '') end -= 1
  return lines.slice(start, end)
}

/** Replace (or append) one section, preserving every other byte of the body. */
export function replaceSection(body: string, heading: string, content: string): string {
  const lines = body.split('\n')
  const range = sectionRange(lines, heading)
  const payload = [`${heading}`, '', ...trimBlankEdges(content.split('\n')), '']
  if (range === undefined) {
    const base = body.replace(/\s+$/, '')
    return `${base}\n\n${payload.join('\n')}`
  }
  const [start, end] = range
  const next = [...lines.slice(0, start), ...payload, ...lines.slice(end)]
  return next.join('\n')
}

export interface NotePatch {
  frontmatter?: Partial<VaultNoteFrontmatter>
  summary?: string
  highlights?: string
  aiExcerpt?: string
}

/** Pure merge: returns the new file content. Idempotent for identical patches. */
export function applyNotePatch(content: string, patch: NotePatch): string {
  const parsed = parseNote(content)
  let body = parsed.body
  if (patch.summary !== undefined) body = replaceSection(body, SECTION_SUMMARY, patch.summary)
  if (patch.highlights !== undefined)
    body = replaceSection(body, SECTION_HIGHLIGHTS, patch.highlights)
  if (patch.aiExcerpt !== undefined) body = replaceSection(body, SECTION_AI, patch.aiExcerpt)

  const fm = { ...parsed.frontmatter, ...(patch.frontmatter ?? {}) }
  const yamlText = stringifyYaml(fm, { lineWidth: 100 }).trimEnd()
  return `---\n${yamlText}\n---\n\n${body.replace(/\s+$/, '')}\n`
}

/** Atomic write (tmp + rename) so Obsidian never reads a half-written note. */
export function writeNoteAtomic(file: string, content: string): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(tmp, content, 'utf8')
  renameSync(tmp, file)
}

/**
 * Read → merge → write, re-reading once if the file changed underneath us
 * (Obsidian may have saved while the plugin was preparing its update).
 */
export function updateNoteFile(file: string, patch: NotePatch): string {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const before = statSync(file)
    const content = readFileSync(file, 'utf8')
    const next = applyNotePatch(content, patch)
    const after = statSync(file)
    if (after.mtimeMs !== before.mtimeMs && attempt === 0) continue
    if (next !== content) writeNoteAtomic(file, next)
    return next
  }
  throw new Error(`笔记在写入过程中被外部修改：${file}`)
}
