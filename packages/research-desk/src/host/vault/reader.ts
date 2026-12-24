/**
 * Vault-backed paper reader (FR-READ-01): opens PDFs that live inside the
 * Obsidian vault (`Research/Papers/<id>/<id>.pdf`), so migrated notes are
 * readable without the legacy library. Parse results are cached per paper.
 *
 * E02: long-lived in-memory state is only a lightweight text snapshot (page
 * text, sizes, page count). Full parsed geometry is a bounded, short-lived
 * by-product used by open/page and is discarded on change/expiry/eviction.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ParsedPage, ParsedPaper } from '../../shared/documents.js'
import { appError } from '../../shared/errors.js'
import { PARSER_VERSION, parsePdf } from '../ingest/parse.js'
import { ensureVaultLayout, noteFilePath, pdfFilePath, vaultPaths } from './config.js'
import { parseNote } from './note.js'
import {
  createPaperTextSnapshot,
  type PaperTextSnapshot,
  TEXT_SNAPSHOT_LIMITS,
} from './text-snapshot.js'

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

/** File identity used to bind a cache entry to one real PDF file. */
export interface VaultPdfIdentity {
  readonly pdfPath: string
  readonly pdfSize: number
  readonly mtimeMs: number
  readonly mtimeNs: string
  readonly ctimeNs: string
  readonly ino: string
  readonly dev: string
}

interface VaultPdfTarget extends VaultPdfIdentity {
  readonly fileKey: string
}

interface CachedParseRecord {
  mtimeMs?: unknown
  parserVersion?: unknown
  parsed?: unknown
  pdfPath?: unknown
  pdfSize?: unknown
  mtimeNs?: unknown
  ctimeNs?: unknown
  ino?: unknown
  dev?: unknown
  contentSha256?: unknown
}

interface ParseCacheWrite {
  mtimeMs: number
  parserVersion: string
  parsed: ParsedPaper
  pdfPath: string
  pdfSize: number
  mtimeNs: string
  ctimeNs: string
  ino: string
  dev: string
  contentSha256: string
}

interface LoadedPaper {
  snapshot: PaperTextSnapshot
  parsed?: ParsedPaper
}

interface GeometryEntry {
  snapshot: PaperTextSnapshot
  parsed: ParsedPaper
  timer: ReturnType<typeof setTimeout> | undefined
}

class PaperChangedDuringLoad extends Error {}

/** Long-lived cache: text snaps, never page geometry. Bounded LRU. */
const snapshots = new Map<string, PaperTextSnapshot>()
/** Whole-document in-flight loads keyed by paper + file identity + parser. */
const inflightLoads = new Map<string, Promise<LoadedPaper>>()
/** At most one parsed geometry (TEXT_SNAPSHOT_LIMITS.maxGeometryPapers). */
let geometryEntry: GeometryEntry | undefined

function dropGeometry(): void {
  if (geometryEntry === undefined) return
  if (geometryEntry.timer !== undefined) clearTimeout(geometryEntry.timer)
  geometryEntry = undefined
}

function armGeometryTimer(entry: GeometryEntry): void {
  if (entry.timer !== undefined) clearTimeout(entry.timer)
  const timer = setTimeout(() => {
    if (geometryEntry === entry) geometryEntry = undefined
  }, TEXT_SNAPSHOT_LIMITS.geometryIdleTtlMs)
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) timer.unref()
  entry.timer = timer
}

function rememberGeometry(snapshot: PaperTextSnapshot, parsed: ParsedPaper): void {
  if (geometryEntry !== undefined && geometryEntry.snapshot.requestKey !== snapshot.requestKey) {
    dropGeometry()
  }
  if (geometryEntry === undefined) {
    const entry: GeometryEntry = { snapshot, parsed, timer: undefined }
    geometryEntry = entry
    armGeometryTimer(entry)
    return
  }
  geometryEntry.snapshot = snapshot
  geometryEntry.parsed = parsed
  armGeometryTimer(geometryEntry)
}

function peekGeometry(requestKey: string): GeometryEntry | undefined {
  if (geometryEntry === undefined) return undefined
  if (geometryEntry.snapshot.requestKey !== requestKey) {
    dropGeometry()
    return undefined
  }
  armGeometryTimer(geometryEntry)
  return geometryEntry
}

function touchSnapshot(docKey: string): void {
  const existing = snapshots.get(docKey)
  if (existing === undefined) return
  snapshots.delete(docKey)
  snapshots.set(docKey, existing)
}

function putSnapshot(snapshot: PaperTextSnapshot): void {
  snapshots.delete(snapshot.docKey)
  snapshots.set(snapshot.docKey, snapshot)
  let totalChars = 0
  for (const entry of snapshots.values()) totalChars += entry.totalChars
  while (
    snapshots.size > TEXT_SNAPSHOT_LIMITS.maxCachedPapers ||
    (totalChars > TEXT_SNAPSHOT_LIMITS.maxCachedChars && snapshots.size > 1)
  ) {
    const oldestKey = snapshots.keys().next().value
    if (oldestKey === undefined) break
    const oldest = snapshots.get(oldestKey)
    snapshots.delete(oldestKey)
    totalChars -= oldest?.totalChars ?? 0
  }
}

function isUsableParsedPaper(value: unknown): value is ParsedPaper {
  if (typeof value !== 'object' || value === null) return false
  const pages = (value as { pages?: unknown }).pages
  if (!Array.isArray(pages) || pages.length === 0) return false
  return pages.every((page) => {
    if (typeof page !== 'object' || page === null) return false
    const record = page as Record<string, unknown>
    return typeof record.page === 'number' && typeof record.text === 'string'
  })
}

const FILE_BINDING_FIELDS = ['pdfPath', 'pdfSize', 'mtimeNs', 'ctimeNs', 'ino', 'dev'] as const

function hasFileBinding(cached: CachedParseRecord): boolean {
  return FILE_BINDING_FIELDS.some((field) => cached[field] !== undefined)
}

/** New cache records bind parser, path, size and nanosecond stat identity. */
function cachedFullyMatches(cached: CachedParseRecord, target: VaultPdfTarget): boolean {
  return (
    cached.parserVersion === PARSER_VERSION &&
    cached.mtimeMs === target.mtimeMs &&
    cached.pdfPath === target.pdfPath &&
    cached.pdfSize === target.pdfSize &&
    cached.mtimeNs === target.mtimeNs &&
    cached.ctimeNs === target.ctimeNs &&
    cached.ino === target.ino &&
    cached.dev === target.dev
  )
}

/** Backward compatibility for existing `{mtimeMs, parserVersion, parsed}` files. */
function cachedLegacyMatches(cached: CachedParseRecord, target: VaultPdfTarget): boolean {
  return (
    !hasFileBinding(cached) &&
    cached.parserVersion === PARSER_VERSION &&
    cached.mtimeMs === target.mtimeMs
  )
}

async function writeParseCacheAtomic(cacheFile: string, record: ParseCacheWrite): Promise<void> {
  await fs.mkdir(path.dirname(cacheFile), { recursive: true })
  const tmp = `${cacheFile}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  try {
    await fs.writeFile(tmp, JSON.stringify(record), 'utf8')
    await fs.rename(tmp, cacheFile)
  } catch (error) {
    await fs.rm(tmp, { force: true }).catch(() => undefined)
    throw error
  }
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
export function resolveVaultPdf(vaultRoot: string, id: string): string {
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

function buildVaultPdfTarget(pdfPath: string): VaultPdfTarget | undefined {
  try {
    const stat = statSync(pdfPath, { bigint: true })
    if (!stat.isFile()) return undefined
    const identity: VaultPdfIdentity = {
      pdfPath,
      pdfSize: Number(stat.size),
      // Match Node's non-bigint statSync().mtimeMs rounding exactly (legacy
      // parse caches store that number) instead of converting nanoseconds as
      // one large float first.
      mtimeMs: Number(stat.mtimeNs / 1_000_000n) + Number(stat.mtimeNs % 1_000_000n) / 1_000_000,
      mtimeNs: stat.mtimeNs.toString(),
      ctimeNs: stat.ctimeNs.toString(),
      ino: stat.ino.toString(),
      dev: stat.dev.toString(),
    }
    return {
      ...identity,
      fileKey: JSON.stringify([
        identity.pdfPath,
        identity.pdfSize,
        identity.mtimeNs,
        identity.ctimeNs,
        identity.ino,
        identity.dev,
      ]),
    }
  } catch {
    return undefined
  }
}

function readVaultPdfTarget(vaultRoot: string, id: string): VaultPdfTarget | undefined {
  return buildVaultPdfTarget(resolveVaultPdf(vaultRoot, id))
}

/** Current resolved PDF path and stat identity, shared with context validation. */
export function inspectVaultPdf(vaultRoot: string, id: string): VaultPdfIdentity | undefined {
  return readVaultPdfTarget(vaultRoot, id)
}

function missingPdfError(id: string): ReturnType<typeof appError> {
  return appError('ERR_FILE_MISSING', `vault 中找不到论文 PDF：${id}`, '重新导入或修正 pdf_path')
}

export function createVaultReader(vaultRoot: string): VaultReader {
  ensureVaultLayout(vaultRoot)

  const rootKey = path.resolve(vaultRoot)
  const docKeyFor = (id: string): string => `${rootKey}\u0000${id}`
  const parseCacheFile = (id: string): string =>
    path.join(vaultPaths(vaultRoot).cacheDir, 'parse', `${id}.json`)

  const assertTargetStillCurrent = (target: VaultPdfTarget): void => {
    const current = buildVaultPdfTarget(target.pdfPath)
    if (current === undefined || current.fileKey !== target.fileKey) {
      throw new PaperChangedDuringLoad()
    }
  }

  async function readPaper(
    target: VaultPdfTarget,
    id: string,
    docKey: string,
    cacheFile: string,
  ): Promise<LoadedPaper> {
    let bytes: Buffer | undefined
    let contentSha256: string | undefined
    const loadBytes = async (): Promise<Buffer> => {
      if (bytes === undefined) {
        try {
          bytes = await fs.readFile(target.pdfPath)
        } catch {
          throw missingPdfError(id)
        }
        contentSha256 = createHash('sha256').update(bytes).digest('hex')
      }
      return bytes
    }
    let cached: CachedParseRecord | undefined
    try {
      const value: unknown = JSON.parse(await fs.readFile(cacheFile, 'utf8'))
      if (typeof value === 'object' && value !== null) cached = value as CachedParseRecord
    } catch {
      // cache miss/corrupt is normal
    }
    let parsed: ParsedPaper | undefined
    if (cached !== undefined) {
      const candidate = cached.parsed
      if (
        isUsableParsedPaper(candidate) &&
        (cachedFullyMatches(cached, target) || cachedLegacyMatches(cached, target))
      ) {
        assertTargetStillCurrent(target)
        parsed = candidate
      } else if (
        cached.parserVersion === PARSER_VERSION &&
        isUsableParsedPaper(candidate) &&
        typeof cached.contentSha256 === 'string' &&
        cached.contentSha256.length > 0
      ) {
        // Metadata changed (touch/copy) but bytes may be identical: hash the
        // real PDF and reuse the cached parse only when content proves equal.
        await loadBytes()
        assertTargetStillCurrent(target)
        if (contentSha256 === cached.contentSha256) parsed = candidate
      }
    }
    if (parsed === undefined) {
      const pdfBytes = await loadBytes()
      const nextParsed = await parsePdf(new Uint8Array(pdfBytes))
      assertTargetStillCurrent(target)
      const digest = contentSha256 ?? createHash('sha256').update(pdfBytes).digest('hex')
      await writeParseCacheAtomic(cacheFile, {
        mtimeMs: target.mtimeMs,
        parserVersion: PARSER_VERSION,
        parsed: nextParsed,
        pdfPath: target.pdfPath,
        pdfSize: target.pdfSize,
        mtimeNs: target.mtimeNs,
        ctimeNs: target.ctimeNs,
        ino: target.ino,
        dev: target.dev,
        contentSha256: digest,
      })
      assertTargetStillCurrent(target)
      parsed = nextParsed
    }
    const resolvedParsed = parsed
    const snapshot = createPaperTextSnapshot({
      docKey,
      fileKey: target.fileKey,
      pdfPath: target.pdfPath,
      pdfSize: target.pdfSize,
      mtimeMs: target.mtimeMs,
      parserVersion: PARSER_VERSION,
      parsed: resolvedParsed,
    })
    putSnapshot(snapshot)
    // Full geometry is only a single short-lived cache entry; the long-lived
    // cache above stores text/dimensions only.
    rememberGeometry(snapshot, resolvedParsed)
    return { snapshot, parsed: resolvedParsed }
  }

  async function loadPaper(id: string, wantGeometry: boolean): Promise<LoadedPaper> {
    const docKey = docKeyFor(id)
    const cacheFile = parseCacheFile(id)
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const target = readVaultPdfTarget(vaultRoot, id)
      if (target === undefined) throw missingPdfError(id)
      const requestKey = `${docKey}\u0000${target.fileKey}\u0000${PARSER_VERSION}`
      const geometry = peekGeometry(requestKey)
      if (geometry !== undefined) {
        putSnapshot(geometry.snapshot)
        return { snapshot: geometry.snapshot, parsed: geometry.parsed }
      }
      // Text-only callers can keep using the snapshot after geometry expires.
      // open/page ask for geometry and reload it once from the parse cache.
      const memory = snapshots.get(docKey)
      if (!wantGeometry && memory !== undefined && memory.requestKey === requestKey) {
        touchSnapshot(docKey)
        return { snapshot: memory }
      }
      let task = inflightLoads.get(requestKey)
      if (task === undefined) {
        const loader = readPaper(target, id, docKey, cacheFile)
        if (inflightLoads.size < TEXT_SNAPSHOT_LIMITS.maxInflightPapers) {
          inflightLoads.set(requestKey, loader)
          const release = (): void => {
            if (inflightLoads.get(requestKey) === loader) inflightLoads.delete(requestKey)
          }
          loader.then(release, release)
        }
        task = loader
      }
      let loaded: LoadedPaper
      try {
        loaded = await task
      } catch (error) {
        if (error instanceof PaperChangedDuringLoad) continue
        throw error
      }
      const after = readVaultPdfTarget(vaultRoot, id)
      if (after === undefined || after.fileKey !== target.fileKey) continue
      putSnapshot(loaded.snapshot)
      return loaded
    }
    throw appError('ERR_INTERNAL', 'PDF 在读取期间持续变化，请重试')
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
      const loaded = await loadPaper(id, true)
      const parsed = loaded.parsed
      const page = parsed?.pages[0]
      if (parsed === undefined || page === undefined) {
        throw appError('ERR_PARSE_FAILED', '这篇 PDF 没有可读页面')
      }
      return {
        record: { id: info.id, title: info.title },
        pageCount: loaded.snapshot.pageCount,
        page,
        pageSizes: loaded.snapshot.pages.map((item) => ({
          page: item.page,
          width: item.width,
          height: item.height,
        })),
        pdfSize: loaded.snapshot.pdfSize,
      }
    },

    async page(id, pageNumber) {
      const loaded = await loadPaper(id, true)
      const page = loaded.parsed?.pages.find((candidate) => candidate.page === pageNumber)
      if (page === undefined) throw appError('ERR_NOT_FOUND', `第 ${pageNumber} 页不存在`)
      return { page, pageCount: loaded.snapshot.pageCount }
    },

    async fullText(id) {
      const loaded = await loadPaper(id, false)
      return loaded.snapshot.pages.map((page) => ({ page: page.page, text: page.text }))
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
