/**
 * One-time migration from the legacy `Documents/ResearchDesk` library to the
 * Obsidian vault contract (FR-OBS-04 / docs/02 §4.4).
 *
 * The legacy library is never modified or deleted: it is only read. The vault
 * gets a fresh note per paper (legacy body preserved under `## 旧笔记（迁移）`)
 * and a copy of the PDF.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import type { ReadingStatus, SummaryState } from '../../shared/vault.js'
import { ensureVaultLayout, noteFilePath, pdfFilePath } from './config.js'
import { applyNotePatch, parseNote, renderNote, writeNoteAtomic } from './note.js'

export interface MigrationItem {
  id: string
  title?: string
  status: 'created' | 'skipped' | 'error'
  noteFile?: string
  message?: string
}

export interface MigrationResult {
  items: MigrationItem[]
  created: number
  skipped: number
  failed: number
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** Map legacy reading/archive state onto the v2 three-state model. */
export function mapLegacyStatus(readingState: unknown, archiveState: unknown): ReadingStatus {
  if (readingState === 'internalized' || archiveState === 'read') return '已读'
  if (readingState === 'unread' && archiveState === 'unread') return '待读'
  return '在读'
}

/** Strip wrapping quotes left over from legacy PDF metadata. */
function cleanLegacyTitle(title: string): string {
  return title
    .replace(/^["'“”‘’]+/, '')
    .replace(/["'“”‘’]+$/, '')
    .trim()
}

/** Strip a leading `# title` heading so the legacy body can be nested. */
function stripLeadingTitle(body: string, title: string): string {
  const lines = body.split('\n')
  const firstContent = lines.findIndex((line) => line.trim().length > 0)
  if (firstContent >= 0) {
    const line = lines[firstContent]?.trim() ?? ''
    if (line.startsWith('# ') && line.includes(title.slice(0, 12))) {
      return lines
        .slice(firstContent + 1)
        .join('\n')
        .replace(/^\n+/, '')
    }
  }
  return body
}

/** Migrate every legacy paper once; existing vault notes are skipped. */
export function migrateLegacyLibrary(input: {
  dataRoot: string
  vaultRoot: string
}): MigrationResult {
  const legacyPapers = path.join(input.dataRoot, 'Papers')
  const items: MigrationItem[] = []
  ensureVaultLayout(input.vaultRoot)
  if (!existsSync(legacyPapers)) return { items, created: 0, skipped: 0, failed: 0 }

  let ids: string[] = []
  try {
    ids = readdirSync(legacyPapers, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
  } catch {
    return { items, created: 0, skipped: 0, failed: 0 }
  }

  for (const id of ids) {
    try {
      const legacyFile = path.join(legacyPapers, id, 'paper.md')
      if (!existsSync(legacyFile)) {
        items.push({ id, status: 'skipped', message: '没有 paper.md' })
        continue
      }
      const parsed = parseNote(readFileSync(legacyFile, 'utf8'))
      const fm = parsed.frontmatter
      const title = cleanLegacyTitle(asString(fm['title']) ?? id)
      const target = noteFilePath(input.vaultRoot, id)
      if (existsSync(target)) {
        items.push({ id, title, status: 'skipped', message: 'vault 中已存在同名笔记' })
        continue
      }

      const labels = asStringArray(fm['labels'])
      const createdAt = asString(fm['createdAt'])
      const pdfSource = path.join(legacyPapers, id, 'paper.pdf')
      const pdfTarget = pdfFilePath(input.vaultRoot, id)
      if (existsSync(pdfSource) && !existsSync(pdfTarget)) {
        mkdirSync(path.dirname(pdfTarget), { recursive: true })
        copyFileSync(pdfSource, pdfTarget)
      }

      const status = mapLegacyStatus(fm['readingState'], fm['archiveState'])
      const seed = {
        id,
        title,
        authors: asStringArray(fm['authors']),
        ...(asNumber(fm['year']) === undefined ? {} : { year: asNumber(fm['year']) }),
        ...(asString(fm['venue']) === undefined ? {} : { venue: asString(fm['venue']) }),
        ...(asString(fm['doi']) === undefined ? {} : { doi: asString(fm['doi']) }),
        tags: labels.length > 0 ? labels : ['未分类'],
        ...(createdAt === undefined ? {} : { added: createdAt.slice(0, 10) }),
        ...(fm['parseQuality'] === 'high' || fm['parseQuality'] === 'low'
          ? { parseQuality: fm['parseQuality'] as 'high' | 'low' }
          : {}),
        ...(existsSync(pdfTarget) ? { pdfPath: `Research/Papers/${id}/${id}.pdf` } : {}),
      }

      const legacyBody = stripLeadingTitle(parsed.body, title)
      const summaryState: SummaryState = 'none'
      let note = renderNote({ ...seed, summary: summaryState })
      const legacySection =
        legacyBody.trim().length === 0 ? '' : `## 旧笔记（迁移）\n\n${legacyBody.trim()}\n`
      if (legacySection.length > 0) note += `\n${legacySection}`
      note = applyNotePatch(note, {
        frontmatter: { schema: 2, id, status, summary: summaryState },
      })
      writeNoteAtomic(target, note)
      items.push({ id, title, status: 'created', noteFile: target })
    } catch (error) {
      items.push({
        id,
        status: 'error',
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  return {
    items,
    created: items.filter((item) => item.status === 'created').length,
    skipped: items.filter((item) => item.status === 'skipped').length,
    failed: items.filter((item) => item.status === 'error').length,
  }
}

export interface LegacyLibraryInfo {
  dataRoot: string
  papers: number
}

export function inspectLegacyLibrary(dataRoot: string): LegacyLibraryInfo {
  const legacyPapers = path.join(dataRoot, 'Papers')
  if (!existsSync(legacyPapers)) return { dataRoot, papers: 0 }
  try {
    const papers = readdirSync(legacyPapers, { withFileTypes: true }).filter(
      (entry) => entry.isDirectory() && statSync(path.join(legacyPapers, entry.name)).isDirectory(),
    )
    return { dataRoot, papers: papers.length }
  } catch {
    return { dataRoot, papers: 0 }
  }
}
