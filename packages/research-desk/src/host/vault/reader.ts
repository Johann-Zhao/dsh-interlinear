/**
 * Vault-backed paper reader (FR-READ-01): opens PDFs that live inside the
 * Obsidian vault (`Research/Papers/<id>/<id>.pdf`), so migrated notes are
 * readable without the legacy library. Parse results are cached per paper.
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ParsedPage, ParsedPaper } from '../../shared/documents.js'
import { appError } from '../../shared/errors.js'
import { PARSER_VERSION, parsePdf } from '../ingest/parse.js'
import { ensureVaultLayout, noteFilePath, pdfFilePath, vaultPaths } from './config.js'
import { parseNote } from './note.js'

export interface VaultPaperInfo {
  id: string
  title: string
  authors: string[]
  year?: number
  tags: string[]
}

export interface VaultOpenResult {
  record: { id: string; title: string }
  pageCount: number
  page: ParsedPage
  /** Cheap geometry for every page, already available from the parsed paper. */
  pageSizes?: Array<{ page: number; width: number; height: number }>
  pdfSize: number
}

export interface VaultReader {
  has(id: string): boolean
  info(id: string): VaultPaperInfo | undefined
  open(id: string): Promise<VaultOpenResult>
  page(id: string, pageNumber: number): Promise<{ page: ParsedPage; pageCount: number }>
  /** Parsed plain text for host-side analysis such as a per-paper translation brief. */
  fullText?(id: string): Promise<Array<{ page: number; text: string }>>
  pdfChunk(
    id: string,
    offset: number,
    length: number,
  ): Promise<{ offset: number; size: number; base64: string; bytesRead: number }>
}

function readVaultPaper(vaultRoot: string, id: string): VaultPaperInfo | undefined {
  const file = noteFilePath(vaultRoot, id)
  if (!existsSync(file)) return undefined
  const parsed = parseNote(readFileSync(file, 'utf8'))
  const fm = parsed.frontmatter
  const title = typeof fm['title'] === 'string' ? fm['title'] : id
  const authors = Array.isArray(fm['authors'])
    ? fm['authors'].filter((item): item is string => typeof item === 'string')
    : []
  return {
    id,
    title,
    authors,
    ...(typeof fm['year'] === 'number' ? { year: fm['year'] } : {}),
    tags: Array.isArray(fm['tags'])
      ? fm['tags'].filter((item): item is string => typeof item === 'string')
      : [],
  }
}

/** True when `candidate` is strictly below `root` (path.relative based). */
function isWithinRoot(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return (
    relative.length > 0 &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  )
}

/**
 * Resolve the PDF path for a vault paper (frontmatter pdf_path or the convention).
 * `pdf_path` is user-editable, so it is untrusted: absolute or relative values
 * must resolve inside `<vault>/Research/`, and symlinks must not escape it
 * (checked with realpath). Anything invalid/outside is ignored and we fall
 * back to the conventional `<vault>/Research/Papers/<id>/<id>.pdf`.
 */
function resolveVaultPdf(vaultRoot: string, id: string): string {
  // Validates the id even when the note below is unreadable.
  const fallback = pdfFilePath(vaultRoot, id)
  const file = noteFilePath(vaultRoot, id)
  let stored = ''
  try {
    const parsed = parseNote(readFileSync(file, 'utf8'))
    stored =
      typeof parsed.frontmatter['pdf_path'] === 'string' ? parsed.frontmatter['pdf_path'] : ''
  } catch {
    return fallback
  }
  if (stored.length === 0 || stored.includes('\0')) return fallback
  const researchRoot = path.resolve(vaultPaths(vaultRoot).researchRoot)
  const absolute = path.isAbsolute(stored) ? path.resolve(stored) : path.resolve(vaultRoot, stored)
  if (!isWithinRoot(researchRoot, absolute)) return fallback
  try {
    const realResearchRoot = realpathSync(researchRoot)
    const realCandidate = realpathSync(absolute)
    if (!isWithinRoot(realResearchRoot, realCandidate)) return fallback
    if (!statSync(realCandidate).isFile()) return fallback
    return realCandidate
  } catch {
    // Missing target (or a broken link): use the conventional vault PDF path.
    return fallback
  }
}

export function createVaultReader(vaultRoot: string): VaultReader {
  ensureVaultLayout(vaultRoot)

  const parseCacheFile = (id: string): string =>
    path.join(vaultPaths(vaultRoot).cacheDir, 'parse', `${id}.json`)

  async function loadParsed(id: string): Promise<ParsedPaper> {
    const pdf = resolveVaultPdf(vaultRoot, id)
    if (!existsSync(pdf)) {
      throw appError('ERR_FILE_MISSING', `vault 中找不到论文 PDF：${id}`, '重新导入或修正 pdf_path')
    }
    const mtimeMs = statSync(pdf).mtimeMs
    const cacheFile = parseCacheFile(id)
    try {
      const cached = JSON.parse(await fs.readFile(cacheFile, 'utf8')) as {
        mtimeMs?: number
        parserVersion?: string
        parsed?: ParsedPaper
      }
      if (
        cached.parserVersion === PARSER_VERSION &&
        cached.mtimeMs === mtimeMs &&
        cached.parsed?.pages?.length
      ) {
        return cached.parsed
      }
    } catch {
      // cache miss is normal
    }
    const parsed = await parsePdf(new Uint8Array(await fs.readFile(pdf)))
    await fs.mkdir(path.dirname(cacheFile), { recursive: true })
    await fs.writeFile(
      cacheFile,
      JSON.stringify({ mtimeMs, parserVersion: PARSER_VERSION, parsed }),
      'utf8',
    )
    return parsed
  }

  return {
    has: (id) => {
      try {
        return existsSync(noteFilePath(vaultRoot, id))
      } catch {
        // Invalid ids are simply "not in the vault" for read-only probes.
        return false
      }
    },
    info: (id) => {
      try {
        return readVaultPaper(vaultRoot, id)
      } catch {
        return undefined
      }
    },

    async open(id) {
      const info = readVaultPaper(vaultRoot, id)
      if (info === undefined) throw appError('ERR_NOT_FOUND', `vault 中没有这篇论文：${id}`)
      const parsed = await loadParsed(id)
      const page = parsed.pages[0]
      if (page === undefined) throw appError('ERR_PARSE_FAILED', '这篇 PDF 没有可读页面')
      const pdf = resolveVaultPdf(vaultRoot, id)
      return {
        record: { id: info.id, title: info.title },
        pageCount: parsed.pageCount,
        page,
        pageSizes: parsed.pages.map((item) => ({
          page: item.page,
          width: item.width,
          height: item.height,
        })),
        pdfSize: statSync(pdf).size,
      }
    },

    async page(id, pageNumber) {
      const parsed = await loadParsed(id)
      const page = parsed.pages.find((candidate) => candidate.page === pageNumber)
      if (page === undefined) throw appError('ERR_NOT_FOUND', `第 ${pageNumber} 页不存在`)
      return { page, pageCount: parsed.pageCount }
    },

    async fullText(id) {
      const parsed = await loadParsed(id)
      return parsed.pages.map((page) => ({ page: page.page, text: page.text }))
    },

    async pdfChunk(id, offset, length) {
      const pdf = resolveVaultPdf(vaultRoot, id)
      const size = (await fs.stat(pdf)).size
      if (offset < 0 || offset >= size) throw appError('ERR_VALIDATION', 'offset 超出文件范围')
      const safeLength = Math.max(1, Math.min(length, 1024 * 1024, size - offset))
      const handle = await fs.open(pdf, 'r')
      try {
        const buffer = Buffer.alloc(safeLength)
        const { bytesRead } = await handle.read(buffer, 0, safeLength, offset)
        return { offset, size, base64: buffer.subarray(0, bytesRead).toString('base64'), bytesRead }
      } finally {
        await handle.close()
      }
    },
  }
}
