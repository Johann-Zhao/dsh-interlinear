/**
 * Vault-backed paper reader (FR-READ-01): opens PDFs that live inside the
 * Obsidian vault (`Research/Papers/<id>/<id>.pdf`), so migrated notes are
 * readable without the legacy library. Parse results are cached per paper.
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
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
  pdfSize: number
}

export interface VaultReader {
  has(id: string): boolean
  info(id: string): VaultPaperInfo | undefined
  open(id: string): Promise<VaultOpenResult>
  page(id: string, pageNumber: number): Promise<{ page: ParsedPage; pageCount: number }>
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

/** Resolve the PDF path for a vault paper (frontmatter pdf_path or the convention). */
function resolveVaultPdf(vaultRoot: string, id: string): string {
  const file = noteFilePath(vaultRoot, id)
  const parsed = parseNote(readFileSync(file, 'utf8'))
  const relative =
    typeof parsed.frontmatter['pdf_path'] === 'string' ? parsed.frontmatter['pdf_path'] : ''
  if (relative.length > 0) {
    const absolute = path.isAbsolute(relative) ? relative : path.resolve(vaultRoot, relative)
    if (existsSync(absolute)) return absolute
  }
  return pdfFilePath(vaultRoot, id)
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
    has: (id) => existsSync(noteFilePath(vaultRoot, id)),
    info: (id) => readVaultPaper(vaultRoot, id),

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
        pdfSize: statSync(pdf).size,
      }
    },

    async page(id, pageNumber) {
      const parsed = await loadParsed(id)
      const page = parsed.pages.find((candidate) => candidate.page === pageNumber)
      if (page === undefined) throw appError('ERR_NOT_FOUND', `第 ${pageNumber} 页不存在`)
      return { page, pageCount: parsed.pageCount }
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
