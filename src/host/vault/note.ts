/**
 * Obsidian note contract v2 (ADR-0007 / FR-OBS-02/03).
 *
 * A note is YAML frontmatter + markdown body. The plugin only owns:
 *   - the frontmatter fields listed in `VaultNoteFrontmatter`
 *   - the sections `## 摘要`, `## 高亮` (schema 2) or `## 高亮引用` (schema 3),
 *     and `## AI 摘录`
 * Everything else in the file belongs to the user and must be preserved.
 */
import { randomBytes } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { appError } from '../../shared/errors.js'
import type { ReadingStatus, SummaryState } from '../../shared/vault.js'

export type { ReadingStatus, SummaryState }

export type VaultNoteSchema = 2 | 3

export interface VaultNoteFrontmatter {
  schema: VaultNoteSchema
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
export const SECTION_HIGHLIGHT_REFS = '## 高亮引用'
export const SECTION_AI = '## AI 摘录'

export interface RenderNoteOptions {
  /**
   * Note contract to render. Omitted keeps the historical `schema: 2` template
   * with an empty `## 高亮` section; `3` writes `schema: 3` with an empty
   * `## 高亮引用` section so legacy writers (which only own `## 高亮`) can
   * never overwrite the new reference block.
   */
  schema?: VaultNoteSchema
}

function today(): string {
  return new Date().toISOString().slice(0, 10)
}

export function frontmatterFor(
  seed: NoteSeed,
  options: RenderNoteOptions = {},
): VaultNoteFrontmatter {
  const fm: VaultNoteFrontmatter = {
    schema: options.schema ?? 2,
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
export function renderNote(seed: NoteSeed, options: RenderNoteOptions = {}): string {
  const schema = options.schema ?? 2
  const fm = frontmatterFor(seed, { schema })
  const yamlText = stringifyYaml(fm, { lineWidth: 100 }).trimEnd()
  const pdfLink =
    seed.pdfPath === undefined
      ? []
      : ['', `[[${seed.pdfPath.split(path.sep).join('/')}|打开原始论文]]`]
  return [
    '---',
    yamlText,
    '---',
    '',
    `# ${seed.title}`,
    ...pdfLink,
    '',
    '## 我的笔记',
    '',
    '',
    SECTION_SUMMARY,
    '',
    '> （读完点「生成摘要」，或自己写。AI 草稿会标注 summary: ai）',
    '',
    schema === 3 ? SECTION_HIGHLIGHT_REFS : SECTION_HIGHLIGHTS,
    '',
    SECTION_AI,
    '',
    '## 延伸思考',
    '',
  ].join('\n')
}

export interface ParsedNote {
  frontmatter: Record<string, unknown>
  body: string
  /**
   * True when the file did not start with a YAML frontmatter block. Kept for
   * backwards compatibility: an unclosed opening fence also reports true.
   */
  missingFrontmatter: boolean
  /**
   * True when a frontmatter block exists but its YAML is broken, unclosed or
   * not a mapping (e.g. a list/scalar). Missing frontmatter alone is not
   * "invalid": check `invalidFrontmatter || missingFrontmatter` before writing.
   */
  invalidFrontmatter?: boolean
}

/** Tolerant parser: user-edited files must never crash the tool. */
export function parseNote(content: string): ParsedNote {
  const normalized = content.replace(/\r\n/g, '\n')
  if (!normalized.startsWith('---\n')) {
    return {
      frontmatter: {},
      body: normalized,
      missingFrontmatter: true,
      invalidFrontmatter: false,
    }
  }
  // Closing fence must be a line of its own (tolerate trailing spaces/tabs).
  const closing = /\n---[ \t]*(?=\n|$)/.exec(normalized)
  if (closing === null) {
    // An opening fence without a closing one is a damaged note, not a note
    // that merely has no frontmatter.
    return {
      frontmatter: {},
      body: normalized,
      missingFrontmatter: true,
      invalidFrontmatter: true,
    }
  }
  const yamlText = normalized.slice(4, closing.index)
  const body = normalized.slice(closing.index + closing[0].length).replace(/^\n+/, '')
  try {
    const data = parseYaml(yamlText)
    if (!isFrontmatterMapping(data)) {
      return { frontmatter: {}, body, missingFrontmatter: false, invalidFrontmatter: true }
    }
    return {
      frontmatter: data,
      body,
      missingFrontmatter: false,
      invalidFrontmatter: false,
    }
  } catch {
    return { frontmatter: {}, body, missingFrontmatter: false, invalidFrontmatter: true }
  }
}

/** Only a YAML mapping is a usable frontmatter block (empty/list/scalar are not). */
function isFrontmatterMapping(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value) as unknown
  return prototype === Object.prototype || prototype === null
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

/** A function patch is evaluated against the freshly read content on every attempt. */
export type NotePatchResolver = (currentContent: string) => NotePatch | null

/**
 * Pure merge: returns the new file content. Idempotent for identical patches.
 * Refuses to rebuild the frontmatter when it is missing or damaged, so a bad
 * note is never silently rewritten with an empty object plus the patch.
 */
export function applyNotePatch(content: string, patch: NotePatch): string {
  const parsed = parseNote(content)
  if (parsed.missingFrontmatter || parsed.invalidFrontmatter === true) {
    throw appError(
      'ERR_NOTE_CORRUPT',
      '笔记的 YAML frontmatter 缺失或损坏，已拒绝自动写入以免覆盖你的内容。',
      '请先修复该笔记开头的 YAML frontmatter，或从 Research/.research-desk/backups/notes/ 下的备份恢复后再试。',
    )
  }
  let body = parsed.body
  if (patch.summary !== undefined) body = replaceSection(body, SECTION_SUMMARY, patch.summary)
  if (patch.highlights !== undefined)
    body = replaceSection(body, SECTION_HIGHLIGHTS, patch.highlights)
  if (patch.aiExcerpt !== undefined) body = replaceSection(body, SECTION_AI, patch.aiExcerpt)

  // Keep every existing field (including user-owned ones) and only override the
  // keys explicitly present in the patch. `undefined` means "leave unchanged".
  const changes = Object.fromEntries(
    Object.entries(patch.frontmatter ?? {}).filter(([, value]) => value !== undefined),
  )
  const fm = { ...parsed.frontmatter, ...changes }
  const yamlText = stringifyYaml(fm, { lineWidth: 100 }).trimEnd()
  return `---\n${yamlText}\n---\n\n${body.replace(/\s+$/, '')}\n`
}

/** How many backups are kept per note under `<vault>/Research/.research-desk/backups/notes/<id>/`. */
export const NOTE_BACKUP_RETENTION = 10

export interface WriteNoteOptions {
  /**
   * Compare-and-swap guard used by `updateNoteFile`: when the content on disk
   * no longer equals this snapshot, nothing is backed up or overwritten and a
   * conflict is reported to the caller for a retry.
   */
  expectedContent?: string
}

/** Internal signal: the file changed between our read and our write. */
export class NoteWriteConflictError extends Error {}

let lastBackupTimestamp = 0

/** Strictly increasing timestamp so backup filenames also sort chronologically. */
function nextBackupTimestamp(): number {
  const now = Date.now()
  lastBackupTimestamp = now > lastBackupTimestamp ? now : lastBackupTimestamp + 1
  return lastBackupTimestamp
}

/**
 * Where pre-overwrite backups of a note are stored. For the vault contract
 * `<vault>/Research/Papers/<id>/<id>.md` this is
 * `<vault>/Research/.research-desk/backups/notes/<id>/`. Other note paths
 * (legacy/tests) get a sibling `.research-desk/backups/notes/<id>/` directory.
 */
export function noteBackupDir(file: string): string {
  const absolute = path.resolve(file)
  const noteDir = path.dirname(absolute)
  const paperId = path.basename(noteDir)
  const papersDir = path.dirname(noteDir)
  const researchDir = path.dirname(papersDir)
  if (
    path.basename(absolute) === `${paperId}.md` &&
    path.basename(papersDir) === 'Papers' &&
    path.basename(researchDir) === 'Research'
  ) {
    return path.join(researchDir, '.research-desk', 'backups', 'notes', paperId)
  }
  return path.join(noteDir, '.research-desk', 'backups', 'notes', paperId)
}

function pruneNoteBackups(dir: string, keep: number): void {
  try {
    const entries = readdirSync(dir, { withFileTypes: true }).filter(
      (entry) => entry.isFile() && entry.name.endsWith('.md'),
    )
    if (entries.length <= keep) return
    const stamp = (name: string): number => {
      const value = Number.parseInt(name, 10)
      return Number.isFinite(value) ? value : 0
    }
    entries.sort((a, b) => stamp(b.name) - stamp(a.name) || b.name.localeCompare(a.name))
    for (const entry of entries.slice(keep)) {
      try {
        rmSync(path.join(dir, entry.name), { force: true })
      } catch {
        // Retention is best-effort; the fresh backup is already safely on disk.
      }
    }
  } catch {
    // Retention is best-effort; never fail a save because old backups could not be listed.
  }
}

/** Save the exact bytes of the existing note; throws before any overwrite happens. */
function backupExistingNote(file: string): void {
  const previous = readFileSync(file)
  const dir = noteBackupDir(file)
  mkdirSync(dir, { recursive: true })
  const destination = path.join(
    dir,
    `${nextBackupTimestamp()}-${randomBytes(6).toString('hex')}.md`,
  )
  writeFileSync(destination, previous, { flag: 'wx' })
  pruneNoteBackups(dir, NOTE_BACKUP_RETENTION)
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** Rename onto the target, retrying briefly on transient Windows locks. */
function renameReplacing(tmp: string, target: string): void {
  const attempts = 5
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(tmp, target)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      const transient = code === 'EPERM' || code === 'EACCES' || code === 'EBUSY'
      if (!transient || attempt >= attempts - 1) throw error
      sleepSync(10 * (attempt + 1))
    }
  }
}

/**
 * Atomic write (tmp + rename) so Obsidian never reads a half-written note.
 * Before replacing an existing note its exact old bytes are copied to the
 * backup directory; if the backup cannot be written, the note is left untouched.
 */
export function writeNoteAtomic(
  file: string,
  content: string,
  options: WriteNoteOptions = {},
): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const exists = existsSync(file)
  if (options.expectedContent !== undefined) {
    if (!exists || readFileSync(file, 'utf8') !== options.expectedContent) {
      throw new NoteWriteConflictError(file)
    }
  }
  if (exists) {
    backupExistingNote(file)
    if (
      options.expectedContent !== undefined &&
      readFileSync(file, 'utf8') !== options.expectedContent
    ) {
      throw new NoteWriteConflictError(file)
    }
  }
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`
  try {
    writeFileSync(tmp, content, 'utf8')
    renameReplacing(tmp, file)
  } catch (error) {
    try {
      rmSync(tmp, { force: true })
    } catch {
      // The temporary file may already have been renamed into place.
    }
    throw error
  }
}

/** Total attempts (initial try + retries) before updateNoteFile gives up on a busy note. */
export const NOTE_UPDATE_MAX_ATTEMPTS = 5

function statSignature(file: string): string {
  const stat = statSync(file)
  return `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino}`
}

/**
 * Read → merge → verify → write. Every retry re-stats, re-reads, re-evaluates
 * the patch (including function patches) and merges onto the latest content.
 * When the file keeps changing underneath us we throw a structured error
 * instead of overwriting somebody else's edit. A no-op returns without writing
 * or creating a backup.
 */
export function updateNoteFile(file: string, patch: NotePatch | NotePatchResolver): string {
  for (let attempt = 0; attempt < NOTE_UPDATE_MAX_ATTEMPTS; attempt += 1) {
    if (!existsSync(file)) {
      throw appError('ERR_NOT_FOUND', `要更新的笔记不存在或已被移走：${file}`)
    }
    const before = statSignature(file)
    const content = readFileSync(file, 'utf8')
    if (statSignature(file) !== before) continue

    let next: string
    if (typeof patch === 'function') {
      const resolved = patch(content)
      if (statSignature(file) !== before || readFileSync(file, 'utf8') !== content) continue
      if (resolved === null) return content
      next = applyNotePatch(content, resolved)
    } else {
      next = applyNotePatch(content, patch)
    }

    // Final stability check right before the write (and writeNoteAtomic checks
    // the raw content again as a compare-and-swap guard).
    if (statSignature(file) !== before || readFileSync(file, 'utf8') !== content) continue
    if (next === content) return content
    try {
      writeNoteAtomic(file, next, { expectedContent: content })
      return next
    } catch (error) {
      if (error instanceof NoteWriteConflictError) continue
      throw error
    }
  }
  throw appError(
    'ERR_INTERNAL',
    `笔记在写入过程中持续被外部修改（已重试 ${NOTE_UPDATE_MAX_ATTEMPTS} 次），已放弃写入以免覆盖：${file}`,
    '本次没有写入任何内容；请稍后重试，或先关闭正在保存该笔记的其他程序。',
  )
}

/**
 * CAS-protected raw edit for owned Markdown ranges.
 *
 * Unlike updateNoteFile, `transform` receives the original bytes-as-text and
 * returns the complete next text. It must preserve everything outside the
 * range it owns. Return `null` for an idempotent no-op. Retries always
 * recompute from the latest disk content, and backup/atomic replacement stays
 * the same as every other note write.
 */
export function updateNoteRawFile(
  file: string,
  transform: (content: string) => string | null,
): string {
  for (let attempt = 0; attempt < NOTE_UPDATE_MAX_ATTEMPTS; attempt += 1) {
    if (!existsSync(file)) {
      throw appError('ERR_NOT_FOUND', `要更新的笔记不存在或已被移走：${file}`)
    }
    const before = statSignature(file)
    const content = readFileSync(file, 'utf8')
    if (statSignature(file) !== before) continue
    const next = transform(content)
    if (next === null || next === content) return content
    if (statSignature(file) !== before || readFileSync(file, 'utf8') !== content) continue
    try {
      writeNoteAtomic(file, next, { expectedContent: content })
      return next
    } catch (error) {
      if (error instanceof NoteWriteConflictError) continue
      throw error
    }
  }
  throw appError(
    'ERR_INTERNAL',
    `笔记在写入过程中持续被外部修改（已重试 ${NOTE_UPDATE_MAX_ATTEMPTS} 次），已放弃写入以免覆盖：${file}`,
    '本次没有写入任何内容；请稍后重试，或先关闭正在保存该笔记的其他程序。',
  )
}
