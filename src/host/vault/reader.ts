/**
 * Vault-backed paper reader (FR-READ-01): opens PDFs that live inside the
 * Obsidian vault (`Research/Papers/<id>/<id>.pdf` or the note's checked
 * `pdf_path`), so migrated notes are readable without the legacy library.
 *
 * D04: the reader no longer guesses a file on its own. Every entry goes through
 * `document-identity.ts` (unique note + checked real PDF path + content hash),
 * returns a `DocumentRef` when it answers, and never falls back to another
 * file when an explicit `pdf_path` is invalid. Parse caches are reused only
 * when their content SHA-256 and file binding match; legacy mtime-only caches
 * are rebuilt instead of trusted.
 *
 * E02: long-lived in-memory state is only a lightweight text snapshot (page
 * text, sizes, page count). Full parsed geometry is a bounded, short-lived
 * by-product used by open/page and is discarded on change/expiry/eviction.
 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ParsedPage, ParsedPaper } from '../../shared/documents.js'
import { appError } from '../../shared/errors.js'
import { diag, diagnosticsEnabled } from '../diagnostics.js'
import { PARSER_VERSION, parsePdf } from '../ingest/parse.js'
import { ensureVaultLayout, isSafePaperId, vaultPaths } from './config.js'
import {
  buildDocumentRef,
  type DocumentRef,
  discoverPaperNotes,
  inspectPdfIdentity,
  type LocatedPaperNote,
  locatePaperNote,
  pdfFileKey,
  pdfResolutionError,
  resolvePaperPdf,
  type VaultPdfIdentity,
} from './document-identity.js'
import {
  createPaperTextSnapshot,
  type PaperTextSnapshot,
  TEXT_SNAPSHOT_LIMITS,
} from './text-snapshot.js'

export type { DocumentRef, VaultPdfIdentity } from './document-identity.js'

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
  /** SHA-256 of the exact PDF bytes this response was built from (D04). */
  contentSha256?: string
  document?: DocumentRef
}

export interface VaultPageResult {
  page: ParsedPage
  pageCount: number
  contentSha256?: string
  document?: DocumentRef
}

export interface VaultDocumentText {
  pages: Array<{ page: number; text: string }>
  document: DocumentRef
}

export interface VaultReader {
  has(id: string): boolean
  info(id: string): VaultPaperInfo | undefined
  open(id: string): Promise<VaultOpenResult>
  page(id: string, pageNumber: number): Promise<VaultPageResult>
  /** Parsed plain text for host-side analysis such as a per-paper translation brief. */
  fullText?(id: string): Promise<Array<{ page: number; text: string }>>
  /** Content-identity bound whole-paper text read used by context/brief. */
  readText?(id: string): Promise<VaultDocumentText>
  /** Current content identity of the paper PDF (throws readable errors). */
  identify?(id: string): Promise<DocumentRef>
  pdfChunk(
    id: string,
    offset: number,
    length: number,
  ): Promise<{ offset: number; size: number; base64: string; bytesRead: number }>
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
  /**
   * Diagnostic classification only (never affects what is returned):
   * - memory: served from the retained snapshot/geometry without disk reads;
   * - parse-cache: rebuilt the snapshot from a validated disk parse cache;
   * - parsed: the PDF was actually parsed to build this snapshot.
   */
  cacheKind: 'memory' | 'parse-cache' | 'parsed'
}

type TextReadSource = 'fullText' | 'readText' | 'open' | 'page' | 'identify'

/**
 * Deterministic, read-only observation seam for E02. Counters describe real
 * work performed by VaultReader since the last reset; reading them never
 * changes cache policy or returns cached state. They are process-local and
 * contain no paths, paper ids or document text.
 */
export interface VaultReaderRuntimeStats {
  readersCreated: number
  openCalls: number
  pageCalls: number
  readTextCalls: number
  fullTextCalls: number
  identifyCalls: number
  pdfChunkCalls: number
  pdfChunkBytes: number
  geometryHits: number
  geometryMisses: number
  snapshotHits: number
  inflightJoins: number
  parseCacheReadAttempts: number
  parseCacheHits: number
  parseCacheWrites: number
  pdfReadCalls: number
  pdfBytesRead: number
  parsePdfCalls: number
}

function emptyReaderRuntimeStats(): VaultReaderRuntimeStats {
  return {
    readersCreated: 0,
    openCalls: 0,
    pageCalls: 0,
    readTextCalls: 0,
    fullTextCalls: 0,
    identifyCalls: 0,
    pdfChunkCalls: 0,
    pdfChunkBytes: 0,
    geometryHits: 0,
    geometryMisses: 0,
    snapshotHits: 0,
    inflightJoins: 0,
    parseCacheReadAttempts: 0,
    parseCacheHits: 0,
    parseCacheWrites: 0,
    pdfReadCalls: 0,
    pdfBytesRead: 0,
    parsePdfCalls: 0,
  }
}

let readerRuntimeStats = emptyReaderRuntimeStats()

/** Reset counters only; never clears snapshots, geometry or in-flight loads. */
export function resetVaultReaderRuntimeStats(): void {
  readerRuntimeStats = emptyReaderRuntimeStats()
}

/** Detached read-only snapshot of E02 counters for tests and diagnostics. */
export function vaultReaderRuntimeStats(): Readonly<VaultReaderRuntimeStats> {
  return { ...readerRuntimeStats }
}

function textReadTiming(): number | undefined {
  // E02 opt-in timing: disabled adds only this boolean check, no clock/alloc.
  return diagnosticsEnabled() ? performance.now() : undefined
}

function emitTextRead(
  source: TextReadSource,
  startedAt: number | undefined,
  loaded: LoadedPaper,
): void {
  if (startedAt === undefined) return
  const snapshot = loaded.snapshot
  diag('text-read', {
    source,
    status:
      loaded.cacheKind === 'memory'
        ? 'hit'
        : loaded.cacheKind === 'parse-cache'
          ? 'rebuilt'
          : 'miss',
    cacheHit: loaded.cacheKind !== 'parsed',
    durationMs: Math.max(0, performance.now() - startedAt),
    pageCount: snapshot.pageCount,
    chars: snapshot.totalChars,
    version: PARSER_VERSION,
  })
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

/**
 * A parse cache record is trusted without re-reading the PDF only when it is
 * bound to the parser generation, the content SHA-256 AND the full settled
 * stat identity (path, size, nanosecond mtime/ctime, inode, device). Records
 * without a hash (legacy three-field caches) never match and are rebuilt.
 */
function cachedFullyMatches(cached: CachedParseRecord, target: VaultPdfTarget): boolean {
  return (
    typeof cached.contentSha256 === 'string' &&
    cached.contentSha256.length > 0 &&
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

function noteToInfo(note: LocatedPaperNote): VaultPaperInfo {
  const fm = note.frontmatter
  const title = typeof fm['title'] === 'string' ? fm['title'] : note.id
  const authors = Array.isArray(fm['authors'])
    ? fm['authors'].filter((item): item is string => typeof item === 'string')
    : []
  return {
    id: note.id,
    title,
    authors,
    ...(typeof fm['year'] === 'number' ? { year: fm['year'] } : {}),
    tags: Array.isArray(fm['tags'])
      ? fm['tags'].filter((item): item is string => typeof item === 'string')
      : [],
  }
}

function buildVaultPdfTarget(pdfPath: string): VaultPdfTarget | undefined {
  const identity = inspectPdfIdentity(pdfPath)
  if (identity === undefined) return undefined
  return { ...identity, fileKey: pdfFileKey(identity) }
}

/**
 * Current resolved PDF path and stat identity for compatibility with callers
 * that only need a lightweight sync probe. Never falls back from a bad explicit
 * binding; returns undefined for any missing/invalid/duplicate paper.
 */
export function inspectVaultPdf(vaultRoot: string, id: string): VaultPdfIdentity | undefined {
  try {
    const note = locatePaperNote(vaultRoot, id)
    const resolution = resolvePaperPdf(vaultRoot, id, note.file, note.frontmatter)
    if (resolution.status !== 'ok') return undefined
    return inspectPdfIdentity(resolution.pdfPath)
  } catch {
    return undefined
  }
}

/**
 * Resolve the real PDF path for one paper or throw a readable error. An
 * explicit invalid `pdf_path` is an error, never a reason to open the
 * conventional path.
 */
export function resolveVaultPdf(vaultRoot: string, id: string): string {
  const note = locatePaperNote(vaultRoot, id)
  const resolution = resolvePaperPdf(vaultRoot, id, note.file, note.frontmatter)
  if (resolution.status !== 'ok') throw pdfResolutionError(id, resolution)
  return resolution.pdfPath
}

function missingPdfError(id: string): ReturnType<typeof appError> {
  return appError('ERR_FILE_MISSING', `vault 中找不到论文 PDF：${id}`, '重新导入或修正 pdf_path')
}

export function createVaultReader(vaultRoot: string): VaultReader {
  ensureVaultLayout(vaultRoot)
  readerRuntimeStats.readersCreated += 1

  const rootKey = path.resolve(vaultRoot)
  const docKeyFor = (id: string): string => `${rootKey}\u0000${id}`
  const parseCacheFile = (id: string): string =>
    path.join(vaultPaths(vaultRoot).cacheDir, 'parse', `${id}.json`)

  const isTargetStillCurrent = (target: VaultPdfTarget): boolean => {
    const current = buildVaultPdfTarget(target.pdfPath)
    return current !== undefined && current.fileKey === target.fileKey
  }

  const assertTargetStillCurrent = (target: VaultPdfTarget): void => {
    if (!isTargetStillCurrent(target)) throw new PaperChangedDuringLoad()
  }

  /** Resolve note + PDF fresh from disk; throws readable validation/missing errors. */
  const resolveTarget = (id: string): { target: VaultPdfTarget; notePath: string } => {
    const note = locatePaperNote(vaultRoot, id)
    const resolution = resolvePaperPdf(vaultRoot, id, note.file, note.frontmatter)
    if (resolution.status !== 'ok') throw pdfResolutionError(id, resolution)
    const target = buildVaultPdfTarget(resolution.pdfPath)
    if (target === undefined) throw missingPdfError(id)
    return { target, notePath: note.file }
  }

  const readPaper = async (
    target: VaultPdfTarget,
    id: string,
    docKey: string,
    cacheFile: string,
    notePath: string,
  ): Promise<LoadedPaper> => {
    let bytes: Buffer | undefined
    let contentSha256: string | undefined
    const loadBytes = async (): Promise<Buffer> => {
      if (bytes === undefined) {
        try {
          bytes = await fs.readFile(target.pdfPath)
          readerRuntimeStats.pdfReadCalls += 1
          readerRuntimeStats.pdfBytesRead += bytes.length
        } catch {
          throw missingPdfError(id)
        }
        contentSha256 = createHash('sha256').update(bytes).digest('hex')
      }
      return bytes
    }
    let cached: CachedParseRecord | undefined
    readerRuntimeStats.parseCacheReadAttempts += 1
    try {
      const value: unknown = JSON.parse(await fs.readFile(cacheFile, 'utf8'))
      if (typeof value === 'object' && value !== null) cached = value as CachedParseRecord
    } catch {
      // cache miss/corrupt is normal
    }
    let parsed: ParsedPaper | undefined
    let parseFromCache = false
    const cachedSha =
      typeof cached?.contentSha256 === 'string' && cached.contentSha256.length > 0
        ? cached.contentSha256
        : undefined
    if (cached !== undefined) {
      const candidate = cached.parsed
      if (
        cachedSha !== undefined &&
        isUsableParsedPaper(candidate) &&
        cachedFullyMatches(cached, target)
      ) {
        // Fully bound hit: parser + content hash + settled stat all match.
        assertTargetStillCurrent(target)
        parsed = candidate
        parseFromCache = true
        contentSha256 = cachedSha
      } else if (
        cached.parserVersion === PARSER_VERSION &&
        isUsableParsedPaper(candidate) &&
        cachedSha !== undefined
      ) {
        // Metadata changed (touch/copy) but bytes may be identical: hash the
        // real PDF and reuse the cached parse only when content proves equal.
        await loadBytes()
        assertTargetStillCurrent(target)
        if (contentSha256 === cachedSha) {
          parsed = candidate
          parseFromCache = true
        }
      }
    }
    if (parsed === undefined) {
      const pdfBytes = await loadBytes()
      readerRuntimeStats.parsePdfCalls += 1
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
      readerRuntimeStats.parseCacheWrites += 1
      assertTargetStillCurrent(target)
      parsed = nextParsed
      contentSha256 = digest
    }
    const resolvedParsed = parsed
    const resolvedSha = contentSha256 ?? cachedSha
    if (resolvedSha === undefined) throw appError('ERR_INTERNAL', '无法确认 PDF 内容身份，请重试')
    const document = buildDocumentRef({
      paperId: id,
      vaultRoot: rootKey,
      notePath,
      identity: target,
      contentSha256: resolvedSha,
      parserVersion: PARSER_VERSION,
    })
    const snapshot = createPaperTextSnapshot({
      docKey,
      fileKey: target.fileKey,
      document,
      parsed: resolvedParsed,
    })
    putSnapshot(snapshot)
    // Full geometry is only a single short-lived cache entry; the long-lived
    // cache above stores text/dimensions only.
    rememberGeometry(snapshot, resolvedParsed)
    if (parseFromCache) readerRuntimeStats.parseCacheHits += 1
    return {
      snapshot,
      parsed: resolvedParsed,
      cacheKind: parseFromCache ? 'parse-cache' : 'parsed',
    }
  }

  const loadPaper = async (id: string, wantGeometry: boolean): Promise<LoadedPaper> => {
    const docKey = docKeyFor(id)
    const cacheFile = parseCacheFile(id)
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const { target, notePath } = resolveTarget(id)
      const requestKey = `${docKey}\u0000${target.fileKey}\u0000${PARSER_VERSION}`
      const geometry = peekGeometry(requestKey)
      if (geometry !== undefined) {
        readerRuntimeStats.geometryHits += 1
        putSnapshot(geometry.snapshot)
        return { snapshot: geometry.snapshot, parsed: geometry.parsed, cacheKind: 'memory' }
      }
      if (wantGeometry) readerRuntimeStats.geometryMisses += 1
      // Text-only callers can keep using the snapshot after geometry expires.
      // open/page ask for geometry and reload it once from the parse cache.
      const memory = snapshots.get(docKey)
      if (!wantGeometry && memory !== undefined && memory.requestKey === requestKey) {
        readerRuntimeStats.snapshotHits += 1
        touchSnapshot(docKey)
        return { snapshot: memory, cacheKind: 'memory' }
      }
      let task = inflightLoads.get(requestKey)
      if (task === undefined) {
        const loader = readPaper(target, id, docKey, cacheFile, notePath)
        if (inflightLoads.size < TEXT_SNAPSHOT_LIMITS.maxInflightPapers) {
          inflightLoads.set(requestKey, loader)
          const release = (): void => {
            if (inflightLoads.get(requestKey) === loader) inflightLoads.delete(requestKey)
          }
          loader.then(release, release)
        }
        task = loader
      } else {
        readerRuntimeStats.inflightJoins += 1
      }
      let loaded: LoadedPaper
      try {
        loaded = await task
      } catch (error) {
        if (error instanceof PaperChangedDuringLoad) continue
        throw error
      }
      let after: VaultPdfTarget | undefined
      try {
        after = resolveTarget(id).target
      } catch (error) {
        // A note rebound/missing during the read: retry so the final error, if
        // it persists, is the readable resolution error rather than "retry".
        if (attempt === 2) throw error
        continue
      }
      if (after.fileKey !== target.fileKey) continue
      putSnapshot(loaded.snapshot)
      return loaded
    }
    // Surface the current readable reason when one exists.
    resolveTarget(id)
    throw appError('ERR_INTERNAL', 'PDF 在读取期间持续变化，请重试')
  }

  const readTextOf = async (
    id: string,
    source: 'fullText' | 'readText',
  ): Promise<VaultDocumentText> => {
    const startedAt = textReadTiming()
    const loaded = await loadPaper(id, false)
    emitTextRead(source, startedAt, loaded)
    return {
      pages: loaded.snapshot.pages.map((page) => ({ page: page.page, text: page.text })),
      document: loaded.snapshot.document,
    }
  }

  return {
    has: (id) => {
      if (!isSafePaperId(id)) return false
      try {
        const { byId } = discoverPaperNotes(rootKey)
        const bucket = byId.get(id)
        if (bucket !== undefined && bucket.length > 0) return true
        return existsSync(path.join(rootKey, 'Research', 'Papers', id, `${id}.md`))
      } catch {
        return false
      }
    },
    info: (id) => {
      try {
        return noteToInfo(locatePaperNote(vaultRoot, id))
      } catch {
        return undefined
      }
    },

    async open(id) {
      readerRuntimeStats.openCalls += 1
      const startedAt = textReadTiming()
      const info = noteToInfo(locatePaperNote(vaultRoot, id))
      const loaded = await loadPaper(id, true)
      emitTextRead('open', startedAt, loaded)
      const parsed = loaded.parsed
      const page = parsed?.pages[0]
      if (parsed === undefined || page === undefined) {
        throw appError('ERR_PARSE_FAILED', '这篇 PDF 没有可读页面')
      }
      const document = loaded.snapshot.document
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
        contentSha256: document.contentSha256,
        document,
      }
    },

    async page(id, pageNumber) {
      readerRuntimeStats.pageCalls += 1
      const startedAt = textReadTiming()
      const loaded = await loadPaper(id, true)
      emitTextRead('page', startedAt, loaded)
      const page = loaded.parsed?.pages.find((candidate) => candidate.page === pageNumber)
      if (page === undefined) throw appError('ERR_NOT_FOUND', `第 ${pageNumber} 页不存在`)
      const document = loaded.snapshot.document
      return {
        page,
        pageCount: loaded.snapshot.pageCount,
        contentSha256: document.contentSha256,
        document,
      }
    },

    readText: (id) => {
      readerRuntimeStats.readTextCalls += 1
      return readTextOf(id, 'readText')
    },

    async fullText(id) {
      readerRuntimeStats.fullTextCalls += 1
      return (await readTextOf(id, 'fullText')).pages
    },

    async identify(id) {
      readerRuntimeStats.identifyCalls += 1
      const startedAt = textReadTiming()
      const loaded = await loadPaper(id, false)
      emitTextRead('identify', startedAt, loaded)
      return loaded.snapshot.document
    },

    async pdfChunk(id, offset, length) {
      readerRuntimeStats.pdfChunkCalls += 1
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const { target } = resolveTarget(id)
        const pdf = target.pdfPath
        let handle: Awaited<ReturnType<typeof fs.open>>
        try {
          handle = await fs.open(pdf, 'r')
        } catch {
          throw missingPdfError(id)
        }
        try {
          const stat = await handle.stat({ bigint: true })
          if (!stat.isFile()) throw missingPdfError(id)
          const size = Number(stat.size)
          if (offset < 0 || offset >= size) throw appError('ERR_VALIDATION', 'offset 超出文件范围')
          const safeLength = Math.max(1, Math.min(length, 1024 * 1024, size - offset))
          const buffer = Buffer.alloc(safeLength)
          const { bytesRead } = await handle.read(buffer, 0, safeLength, offset)
          if (!isTargetStillCurrent(target)) continue
          readerRuntimeStats.pdfChunkBytes += bytesRead
          return {
            offset,
            size,
            base64: buffer.subarray(0, bytesRead).toString('base64'),
            bytesRead,
          }
        } finally {
          await handle.close()
        }
      }
      throw appError('ERR_INTERNAL', 'PDF 在读取期间持续变化，请重试')
    },
  }
}
