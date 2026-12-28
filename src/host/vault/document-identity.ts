/**
 * One Host-side document resolver shared by the vault reader, whole-paper
 * context, search, translations, chat and library metadata (D04).
 *
 * Every paper is addressed by its frontmatter id, never by a guessed filename:
 * - the note is the unique `.md` under `Research/Papers` whose frontmatter
 *   declares that id (duplicate ids fail closed);
 * - an explicit `pdf_path` must resolve to a regular file strictly inside
 *   `<vault>/Research` after realpath (symlinks may not escape); an invalid or
 *   missing explicit binding throws instead of falling back to the convention;
 * - only a note without `pdf_path` uses `<noteDir>/<id>.pdf`, then
 *   `Research/Papers/<id>/<id>.pdf`.
 *
 * `DocumentRef` is the content identity of one actual read: paper id, the
 * resolved real PDF path + stat identity, SHA-256 of the bytes that were read
 * and the parser generation. Cache keys bind to `contentKey`
 * (`<parserVersion>:<contentSha256>`), not to a filename or mtime.
 */
import { createHash } from 'node:crypto'
import {
  type BigIntStats,
  type Dirent,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { type AppError, appError } from '../../shared/errors.js'
import { assertSafePaperId, isSafePaperId, vaultPaths } from './config.js'
import { type ParsedNote, parseNote } from './note.js'

/** Stat identity of one resolved, real PDF path. */
export interface VaultPdfIdentity {
  readonly pdfPath: string
  readonly pdfSize: number
  readonly mtimeMs: number
  readonly mtimeNs: string
  readonly ctimeNs: string
  readonly ino: string
  readonly dev: string
}

/** Unified document identity: paper + actual file + content bytes + parser. */
export interface DocumentRef extends VaultPdfIdentity {
  readonly paperId: string
  readonly vaultRoot: string
  readonly notePath: string
  readonly contentSha256: string
  readonly parserVersion: string
  /** `<parserVersion>:<contentSha256>`; the cache-key anchor for derived data. */
  readonly contentKey: string
}

export interface DiscoveredPaperNote {
  readonly id: string
  readonly file: string
  readonly relativePath: string
  readonly content: string
  readonly parsed: ParsedNote
}

export interface LocatedPaperNote {
  readonly id: string
  readonly file: string
  readonly relativePath: string
  readonly content: string
  readonly parsed: ParsedNote
  readonly frontmatter: Record<string, unknown>
}

/** Result of resolving the PDF of one note; `missing` means a convention path was expected. */
export type PaperPdfResolution =
  | { readonly status: 'ok'; readonly pdfPath: string }
  | { readonly status: 'invalid'; readonly declared: unknown }
  | { readonly status: 'outside'; readonly declared: string }
  | { readonly status: 'declared-missing'; readonly declared: string }
  | { readonly status: 'missing' }

function toPosix(value: string): string {
  return value.split(path.sep).join('/')
}

/** True when `candidate` is strictly below `root` (same rule as workspace). */
export function isStrictlyInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

function safeRealpath(target: string): string | undefined {
  try {
    return realpathSync(target)
  } catch {
    return undefined
  }
}

function isRegularFile(target: string): boolean {
  try {
    return statSync(target).isFile()
  } catch {
    return false
  }
}

function listFiles(
  root: string,
  options: { skipHidden: boolean },
): Array<{ file: string; relative: string }> {
  if (!safeRealpath(root)) return []
  const rootReal = safeRealpath(root)
  if (rootReal === undefined) return []
  const files: Array<{ file: string; relative: string }> = []
  const visit = (dir: string): void => {
    if (dir !== root) {
      try {
        if (!isStrictlyInside(rootReal, realpathSync(dir))) return
      } catch {
        return
      }
    }
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      if (options.skipHidden && entry.name.startsWith('.')) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) visit(full)
      else if (entry.isFile())
        files.push({ file: full, relative: toPosix(path.relative(root, full)) })
    }
  }
  visit(root)
  return files.sort((a, b) => a.relative.localeCompare(b.relative))
}

/**
 * Enumerate every readable paper note in the vault. Duplicate ids are kept in
 * `byId` buckets so callers can fail closed instead of picking one file.
 */
export function discoverPaperNotes(vaultRoot: string): {
  notes: DiscoveredPaperNote[]
  byId: Map<string, DiscoveredPaperNote[]>
} {
  const root = path.resolve(vaultRoot)
  const notes: DiscoveredPaperNote[] = []
  const byId = new Map<string, DiscoveredPaperNote[]>()
  const papersDir = path.join(root, 'Research', 'Papers')
  for (const found of listFiles(papersDir, { skipHidden: true })) {
    if (!found.file.toLowerCase().endsWith('.md')) continue
    let content: string
    try {
      content = readFileSync(found.file, 'utf8')
    } catch {
      continue
    }
    const parsed = parseNote(content)
    if (parsed.missingFrontmatter || parsed.invalidFrontmatter === true) continue
    const rawId = parsed.frontmatter['id']
    if (!isSafePaperId(rawId)) continue
    const note: DiscoveredPaperNote = {
      id: rawId,
      file: found.file,
      relativePath: toPosix(path.relative(root, found.file)),
      content,
      parsed,
    }
    notes.push(note)
    const bucket = byId.get(rawId) ?? []
    bucket.push(note)
    byId.set(rawId, bucket)
  }
  return { notes, byId }
}

/**
 * Locate the unique note for one paper id. Duplicate ids throw ERR_VALIDATION
 * (never pick the first one); missing ids throw ERR_NOT_FOUND.
 *
 * Read-only compatibility: when the canonical `<id>/<id>.md` exists but its
 * YAML is damaged (or missing frontmatter), the scan cannot see an id; that
 * note stays readable from its canonical path. It never stands in for another
 * paper id and is never treated as a workspace-writable paper.
 */
export function locatePaperNote(vaultRoot: string, id: string): LocatedPaperNote {
  const safeId = assertSafePaperId(id)
  const root = path.resolve(vaultRoot)
  const { byId } = discoverPaperNotes(root)
  const bucket = byId.get(safeId) ?? []
  if (bucket.length > 1) {
    throw appError(
      'ERR_VALIDATION',
      `论文 id ${safeId} 对应 ${bucket.length} 份笔记，已停止读取与写入；请先保留唯一一份`,
      '请在知识库的 Research/Papers 中只保留一份声明该 id 的笔记。',
    )
  }
  const found = bucket[0]
  if (found !== undefined) {
    return {
      id: found.id,
      file: found.file,
      relativePath: found.relativePath,
      content: found.content,
      parsed: found.parsed,
      frontmatter: found.parsed.frontmatter,
    }
  }
  const canonical = path.join(root, 'Research', 'Papers', safeId, `${safeId}.md`)
  try {
    const content = readFileSync(canonical, 'utf8')
    const parsed = parseNote(content)
    const rawId = parsed.frontmatter['id']
    if (typeof rawId !== 'string' || !isSafePaperId(rawId)) {
      return {
        id: safeId,
        file: canonical,
        relativePath: `Research/Papers/${safeId}/${safeId}.md`,
        content,
        parsed,
        frontmatter: parsed.frontmatter,
      }
    }
  } catch {
    // Missing canonical note falls through to ERR_NOT_FOUND below.
  }
  throw appError('ERR_NOT_FOUND', `vault 中没有这篇论文：${safeId}`, '它可能已被移动、改名或删除。')
}

function resolveInsideResearch(
  vaultRoot: string,
  researchReal: string | undefined,
  candidate: string,
): { state: 'ok'; path: string } | { state: 'missing' | 'outside' } {
  const research = path.join(vaultRoot, 'Research')
  if (!isStrictlyInside(research, path.resolve(candidate))) return { state: 'outside' }
  if (!isRegularFile(candidate)) return { state: 'missing' }
  const real = safeRealpath(candidate)
  if (real === undefined || researchReal === undefined || !isStrictlyInside(researchReal, real)) {
    return { state: 'outside' }
  }
  return { state: 'ok', path: real }
}

/**
 * Resolve the PDF of one note. `pdf_path` is user-editable and untrusted:
 * absolute or relative values must resolve inside `<vault>/Research`, the
 * target must be a regular file, and symlinks may not escape after realpath.
 * An explicit but unusable binding never falls back to the convention path.
 */
export function resolvePaperPdf(
  vaultRoot: string,
  id: string,
  noteFile: string,
  frontmatter: Record<string, unknown>,
): PaperPdfResolution {
  const root = path.resolve(vaultRoot)
  const researchReal = safeRealpath(path.join(root, 'Research'))
  const declared = frontmatter['pdf_path']
  if (declared !== undefined && declared !== null && declared !== '') {
    if (typeof declared !== 'string' || declared.includes('\0')) {
      return { status: 'invalid', declared }
    }
    const candidate = path.isAbsolute(declared)
      ? path.resolve(declared)
      : path.resolve(root, declared)
    const resolved = resolveInsideResearch(root, researchReal, candidate)
    if (resolved.state !== 'ok') {
      return resolved.state === 'outside'
        ? { status: 'outside', declared }
        : { status: 'declared-missing', declared }
    }
    return { status: 'ok', pdfPath: resolved.path }
  }
  const candidates = [
    path.join(path.dirname(noteFile), `${id}.pdf`),
    path.join(root, 'Research', 'Papers', id, `${id}.pdf`),
  ]
  for (const candidate of candidates) {
    const resolved = resolveInsideResearch(root, researchReal, candidate)
    if (resolved.state === 'ok') return { status: 'ok', pdfPath: resolved.path }
  }
  return { status: 'missing' }
}

/** Convert a failed PDF resolution into a readable, typed Host error. */
export function pdfResolutionError(
  id: string,
  resolution: Exclude<PaperPdfResolution, { status: 'ok' }>,
): AppError {
  switch (resolution.status) {
    case 'invalid':
      return appError(
        'ERR_VALIDATION',
        `论文 ${id} 的 pdf_path 不是有效路径，已拒绝读取`,
        '请在笔记中把 pdf_path 修正为 Research 内实际存在的 PDF，或删除该属性改用约定路径。',
      )
    case 'outside':
      return appError(
        'ERR_VALIDATION',
        `论文 ${id} 声明的 pdf_path 指向 Research 之外或符号链接越界，已拒绝读取`,
        '请把 PDF 移入知识库的 Research 目录并重新关联。',
      )
    case 'declared-missing':
      return appError(
        'ERR_FILE_MISSING',
        `论文 ${id} 声明的 PDF 不存在：${resolution.declared}`,
        '请修正笔记中的 pdf_path 或重新关联 PDF。',
      )
    case 'missing':
      return appError(
        'ERR_FILE_MISSING',
        `vault 中找不到论文 PDF：${id}`,
        '重新导入或修正 pdf_path',
      )
  }
}

/** Shared failing helper: returns the real PDF path or throws a readable error. */
export function resolvePaperPdfOrThrow(
  vaultRoot: string,
  id: string,
  noteFile: string,
  frontmatter: Record<string, unknown>,
): string {
  const resolution = resolvePaperPdf(vaultRoot, id, noteFile, frontmatter)
  if (resolution.status !== 'ok') throw pdfResolutionError(id, resolution)
  return resolution.pdfPath
}

/** Build one stat identity from an already-open/stat'ed bigint stat. */
export function pdfIdentityFromStat(pdfPath: string, stat: BigIntStats): VaultPdfIdentity {
  return {
    pdfPath,
    pdfSize: Number(stat.size),
    // Match Node's non-bigint statSync().mtimeMs rounding (legacy caches store it).
    mtimeMs: Number(stat.mtimeNs / 1_000_000n) + Number(stat.mtimeNs % 1_000_000n) / 1_000_000,
    mtimeNs: stat.mtimeNs.toString(),
    ctimeNs: stat.ctimeNs.toString(),
    ino: stat.ino.toString(),
    dev: stat.dev.toString(),
  }
}

/** Current stat identity of a real PDF path, or undefined if it is not a file. */
export function inspectPdfIdentity(pdfPath: string): VaultPdfIdentity | undefined {
  try {
    const stat = statSync(pdfPath, { bigint: true })
    if (!stat.isFile()) return undefined
    return pdfIdentityFromStat(pdfPath, stat)
  } catch {
    return undefined
  }
}

/** Stable key of the path + stat identity (never content; see DocumentRef). */
export function pdfFileKey(identity: VaultPdfIdentity): string {
  return JSON.stringify([
    identity.pdfPath,
    identity.pdfSize,
    identity.mtimeNs,
    identity.ctimeNs,
    identity.ino,
    identity.dev,
  ])
}

export function samePdfIdentity(first: VaultPdfIdentity, second: VaultPdfIdentity): boolean {
  return (
    first.pdfPath === second.pdfPath &&
    first.pdfSize === second.pdfSize &&
    first.mtimeNs === second.mtimeNs &&
    first.ctimeNs === second.ctimeNs &&
    first.ino === second.ino &&
    first.dev === second.dev
  )
}

export function buildDocumentRef(input: {
  paperId: string
  vaultRoot: string
  notePath: string
  identity: VaultPdfIdentity
  contentSha256: string
  parserVersion: string
}): DocumentRef {
  return {
    paperId: input.paperId,
    vaultRoot: path.resolve(input.vaultRoot),
    notePath: input.notePath,
    ...input.identity,
    contentSha256: input.contentSha256,
    parserVersion: input.parserVersion,
    contentKey: `${input.parserVersion}:${input.contentSha256}`,
  }
}

/**
 * Read the current bytes of one paper once, hash them, and return a fixed
 * DocumentRef. Used for identity checks without a parser (custom readers,
 * summary drafts, translations, AI excerpt guards). Retries if the note,
 * resolved path or stat changes while the bytes are being read.
 */
export async function readCurrentDocument(
  vaultRoot: string,
  id: string,
  parserVersion: string,
): Promise<DocumentRef> {
  const root = path.resolve(vaultRoot)
  let lastError: unknown
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const note = locatePaperNote(root, id)
      const pdfPath = resolvePaperPdfOrThrow(root, id, note.file, note.frontmatter)
      const before = inspectPdfIdentity(pdfPath)
      if (before === undefined) {
        throw appError(
          'ERR_FILE_MISSING',
          `vault 中找不到论文 PDF：${id}`,
          '重新导入或修正 pdf_path',
        )
      }
      let bytes: Buffer
      try {
        bytes = await fs.readFile(pdfPath)
      } catch {
        throw appError(
          'ERR_FILE_MISSING',
          `vault 中找不到论文 PDF：${id}`,
          '重新导入或修正 pdf_path',
        )
      }
      const contentSha256 = createHash('sha256').update(bytes).digest('hex')
      const after = inspectPdfIdentity(pdfPath)
      if (after === undefined || pdfFileKey(after) !== pdfFileKey(before)) continue
      // The note may have been rebound while its bytes were read.
      const stillResolved = resolvePaperPdfOrThrow(root, id, note.file, note.frontmatter)
      if (stillResolved !== pdfPath) continue
      return buildDocumentRef({
        paperId: id,
        vaultRoot: root,
        notePath: note.file,
        identity: after,
        contentSha256,
        parserVersion,
      })
    } catch (error) {
      lastError = error
      if (isTerminalResolutionError(error)) throw error
    }
  }
  if (lastError !== undefined && isTerminalResolutionError(lastError)) throw lastError
  throw appError('ERR_INTERNAL', 'PDF 在读取期间持续变化，请重试')
}

function isTerminalResolutionError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    typeof (error as { code?: unknown }).code === 'string' &&
    typeof (error as { message?: unknown }).message === 'string' &&
    typeof (error as { hint?: unknown }).hint === 'string'
  )
}

/**
 * Page count from the parse cache only when the cache record is explicitly
 * content-bound and its resolved path/stat identity still matches the PDF.
 * Legacy mtime-only records return undefined and are rebuilt by the reader.
 */
export function readVerifiedParsePageCount(
  vaultRoot: string,
  id: string,
  pdfPath: string,
): number | undefined {
  const identity = inspectPdfIdentity(pdfPath)
  if (identity === undefined) return undefined
  const file = path.join(vaultPaths(vaultRoot).cacheDir, 'parse', `${id}.json`)
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as {
      parsed?: { pageCount?: unknown }
      pdfPath?: unknown
      pdfSize?: unknown
      mtimeNs?: unknown
      ctimeNs?: unknown
      ino?: unknown
      dev?: unknown
      contentSha256?: unknown
    }
    if (typeof raw.contentSha256 !== 'string' || raw.contentSha256.length === 0) return undefined
    if (raw.pdfPath !== identity.pdfPath) return undefined
    if (raw.pdfSize !== identity.pdfSize) return undefined
    if (raw.mtimeNs !== identity.mtimeNs) return undefined
    if (raw.ctimeNs !== identity.ctimeNs) return undefined
    if (raw.ino !== identity.ino) return undefined
    if (raw.dev !== identity.dev) return undefined
    const value = raw.parsed?.pageCount
    return typeof value === 'number' && Number.isFinite(value) && value > 0
      ? Math.trunc(value)
      : undefined
  } catch {
    return undefined
  }
}
