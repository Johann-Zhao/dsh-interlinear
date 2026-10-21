/**
 * Vault scan / index (FR-OBS-04): the library list is derived by reading note
 * frontmatter. The index cache is only an optimisation and must be rebuildable.
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type {
  ObsidianVaultEntry,
  VaultInfo,
  VaultPaperSummary,
  VaultSource,
} from '../../shared/vault.js'
import { ensureVaultLayout, vaultPaths } from './config.js'
import { parseNote } from './note.js'

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** Parse one note file into a library summary; returns undefined for broken notes. */
export function summarizeNoteFile(file: string): VaultPaperSummary | undefined {
  let content: string
  try {
    content = readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
  const parsed = parseNote(content)
  if (parsed.missingFrontmatter) return undefined
  const fm = parsed.frontmatter
  const id = asString(fm['id'])
  const title = asString(fm['title'])
  if (id === undefined || title === undefined) return undefined
  return {
    id,
    title,
    authors: asStringArray(fm['authors']),
    ...(asNumber(fm['year']) === undefined ? {} : { year: asNumber(fm['year']) }),
    tags: asStringArray(fm['tags']),
    status:
      fm['status'] === '在读' || fm['status'] === '已读' || fm['status'] === '待读'
        ? (fm['status'] as VaultPaperSummary['status'])
        : '待读',
    summary:
      fm['summary'] === 'ai' || fm['summary'] === 'edited' || fm['summary'] === 'none'
        ? (fm['summary'] as VaultPaperSummary['summary'])
        : 'none',
    file,
  }
}

/** Scan `<vault>/Research/Papers/*` and return summaries sorted by title. */
export function scanVault(vaultRoot: string): VaultPaperSummary[] {
  const paths = ensureVaultLayout(vaultRoot)
  let dirs: string[]
  try {
    dirs = readdirSync(paths.papersDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
  } catch {
    return []
  }
  const summaries: VaultPaperSummary[] = []
  for (const dir of dirs) {
    const file = path.join(paths.papersDir, dir, `${dir}.md`)
    const summary = summarizeNoteFile(file)
    if (summary !== undefined) summaries.push(summary)
  }
  return summaries.sort((a, b) => a.title.localeCompare(b.title))
}

export interface VaultInfoInput {
  vaultRoot: string
  source: VaultSource
  candidates: ObsidianVaultEntry[]
}

export function buildVaultInfo(input: VaultInfoInput): VaultInfo {
  const paths = vaultPaths(input.vaultRoot)
  return {
    vaultRoot: input.vaultRoot,
    researchRoot: paths.researchRoot,
    source: input.source,
    candidates: input.candidates.map((entry) => ({ path: entry.path, open: entry.open })),
    papers: scanVault(input.vaultRoot),
  }
}
