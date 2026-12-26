/**
 * Per-paper translation brief and terminology ledger.
 *
 * One strong-model call reads a bounded excerpt of the parsed paper. The
 * result is schema-checked, grounded against the source text and cached by
 * source fingerprint + model + prompt version. Failure is non-fatal: callers
 * continue with a generic academic translation instead of blocking reading.
 *
 * D04: real papers bind the brief to the unified DocumentRef contentKey
 * (`parserVersion:contentSha256`) in both the content-addressed file name and
 * the stored record. Legacy model-versioned files remain readable only for
 * unbound/custom readers; they are never trusted for a real content identity.
 */
import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  type Stats,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import type {
  TranslationBrief,
  TranslationTerm,
  TranslationTermPolicy,
} from '../../shared/translate.js'
import { completeJson, type LlmTextPort } from '../llm/port.js'
import { TRANSLATION_BRIEF_PROMPT_VERSION, TRANSLATION_BRIEF_SYSTEM } from '../llm/prompts.js'
import type { DocumentRef } from '../vault/document-identity.js'
import { createVaultReader, type VaultReader } from '../vault/reader.js'
import { termOccurs } from './checks.js'
import { runWithModelDeadline } from './service.js'

const CACHE_VERSION = 1
const MAX_TERMS = 24
const BRIEF_SOURCE_CHARS = 24_000
const DEFAULT_TIMEOUT_MS = 60_000
const FAILED_BRIEF_COOLDOWN_MS = 5 * 60_000

function isSignalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

interface StoredPaperBrief {
  version: typeof CACHE_VERSION
  promptVersion: typeof TRANSLATION_BRIEF_PROMPT_VERSION
  model: string
  sourceHash: string
  /** DocumentRef.contentKey (`parserVersion:contentSha256`) for real papers. */
  contentKey?: string
  /** Fast-hit binding for note title changes without re-reading the PDF text. */
  titleHash?: string
  /** Digest of the sanitized brief; detects malformed/tampered fast records. */
  briefDigest?: string
  brief: TranslationBrief
}

export interface PaperBriefContext {
  id: string
  title: string
}

export interface PaperBriefDeps {
  llm?: LlmTextPort
  model?: string
  timeoutMs?: number
  /** Parent cancellation (RPC/request signal, timer abort or connection close). */
  signal?: AbortSignal
  /** Shared reader; when omitted a VaultReader bound to the same vault is used. */
  reader?: VaultReader
  /** Refuse to prepare a brief for a different PDF content identity (late reply guard). */
  expectedContentKey?: string
  /** Already-resolved document identity; lets cache hits skip full-text reads. */
  document?: DocumentRef
}

/**
 * Inputs for a read-only brief lookup. There is deliberately no LLM port:
 * callers on a hot translation-cache path must never start model work or
 * touch the failure cooldown just to discover whether a valid brief exists.
 */
export interface PaperBriefReadDeps {
  model?: string
  reader?: VaultReader
  /** Already-resolved document identity; avoids a second identify on hot paths. */
  document?: DocumentRef
  expectedContentKey?: string
}

interface BriefRun {
  controller: AbortController
  promise: Promise<TranslationBrief | undefined>
  waiters: Set<symbol>
}

const briefRuns = new Map<string, BriefRun>()
const failedBriefUntil = new Map<string, number>()
const failedBriefScopeUntil = new Map<string, number>()

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export interface PaperBriefCacheSnapshot {
  file: string
  size: number
  sha256: string
}

/** A brief cache larger than this is not a normal small JSON record. */
export const MAX_PAPER_BRIEF_CACHE_BYTES = 1024 * 1024

/**
 * Result of looking for a real disk-backed brief cache file:
 * - `not-backed-by-disk`: no cache file exists at the content-addressed path
 *   (e.g. an in-memory/custom provider result);
 * - `capture-failed`: the path exists but cannot safely be snapshotted
 *   (symlink/non-regular file, empty/oversized/invalid size, read error/race).
 */
export type PaperBriefCacheSnapshotResult =
  | { status: 'ok'; snapshot: PaperBriefCacheSnapshot }
  | { status: 'not-backed-by-disk' }
  | { status: 'capture-failed' }

/**
 * T07/T03 follow-up: return whether the paper-scoped five-minute failure
 * cooldown is currently active. This only reads the existing in-memory
 * cooldown state; it never arms, refreshes or extends the cooldown.
 */
export function paperBriefFailureCoolingDown(
  vaultRoot: string,
  id: string,
  model: string,
  contentKey?: string,
): boolean {
  const scopeKey = `${path.resolve(vaultRoot)}\u0000${id}\u0000${model}\u0000${contentKey ?? ''}`
  return (failedBriefScopeUntil.get(scopeKey) ?? 0) > Date.now()
}

/**
 * Capture the real content-addressed brief cache file for a successful
 * preparation. The snapshot is only a small cache-file identity (size plus
 * SHA-256 of the brief JSON), never the PDF or parsed full text.
 */
export function snapshotPaperBriefCache(
  vaultRoot: string,
  context: PaperBriefContext,
  model: string,
  contentKey: string,
): PaperBriefCacheSnapshotResult {
  const file = path.resolve(briefFile(vaultRoot, context.id, model, contentKey))
  let stat: Stats
  try {
    stat = lstatSync(file)
  } catch (error) {
    return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
      ? { status: 'not-backed-by-disk' }
      : { status: 'capture-failed' }
  }
  if (
    stat.isSymbolicLink() ||
    !stat.isFile() ||
    stat.size <= 0 ||
    stat.size > MAX_PAPER_BRIEF_CACHE_BYTES
  ) {
    return { status: 'capture-failed' }
  }
  try {
    const raw = readFileSync(file)
    if (raw.length !== stat.size || raw.length > MAX_PAPER_BRIEF_CACHE_BYTES) {
      return { status: 'capture-failed' }
    }
    return {
      status: 'ok',
      snapshot: { file, size: raw.length, sha256: createHash('sha256').update(raw).digest('hex') },
    }
  } catch {
    return { status: 'capture-failed' }
  }
}

/**
 * Lightweight reuse check: the regular, non-symlink cache file must still
 * exist within the size cap, have the same size and the same small-content
 * digest. Content hashing avoids relying on filesystem mtime granularity
 * (notably on Windows) while never re-reading or re-parsing the source PDF or
 * full text. This treats the local cache as non-malicious data: it detects
 * deletion/replacement/rewrites between the two adjacent requests, but is not
 * an authenticity check against a party that rewrites the normal cache record
 * and recomputes its stored digest.
 */
export function isPaperBriefCacheSnapshotCurrent(snapshot: PaperBriefCacheSnapshot): boolean {
  if (snapshot.size <= 0 || snapshot.size > MAX_PAPER_BRIEF_CACHE_BYTES) return false
  try {
    const stat = lstatSync(snapshot.file)
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size !== snapshot.size) return false
    const raw = readFileSync(snapshot.file)
    if (raw.length !== snapshot.size || raw.length > MAX_PAPER_BRIEF_CACHE_BYTES) return false
    return createHash('sha256').update(raw).digest('hex') === snapshot.sha256
  } catch {
    return false
  }
}

function briefDir(vaultRoot: string): string {
  return path.join(
    vaultRoot,
    'Research',
    '.research-desk',
    'translations',
    'paper-quality-v1',
    'briefs',
  )
}

/**
 * Versioned by model AND content identity so two model routes or two PDF
 * contents can never share an in-flight/cache entry. Without a content
 * identity (custom/legacy readers) the model-versioned name is kept.
 */
function briefFile(vaultRoot: string, id: string, model: string, contentKey?: string): string {
  const modelTag = digest(model).slice(0, 12)
  const idTag = digest(id).slice(0, 32)
  const name =
    contentKey === undefined
      ? `${idTag}-${modelTag}-brief.json`
      : `${idTag}-${modelTag}-${digest(`brief\0${contentKey}`).slice(0, 16)}-brief.json`
  return path.join(briefDir(vaultRoot), name)
}

/** Pre-T07 unversioned brief file: read-only compatibility for unbound readers. */
function legacyBriefFile(vaultRoot: string, id: string): string {
  return path.join(briefDir(vaultRoot), `${digest(id).slice(0, 32)}-brief.json`)
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function hasHan(value: string): boolean {
  return /\p{Script=Han}/u.test(value)
}

/** Validate an untrusted model/cache value into a bounded brief. */
function sanitizeBriefValue(
  value: unknown,
  fullSourceText: string | undefined,
): TranslationBrief | undefined {
  const raw = asRecord(value)
  if (raw === undefined) return undefined
  const domain = typeof raw.domain === 'string' ? raw.domain.trim().slice(0, 240) : ''
  const focus = typeof raw.focus === 'string' ? raw.focus.trim().slice(0, 800) : ''
  if (!domain || !focus || !Array.isArray(raw.terms)) return undefined
  const seen = new Set<string>()
  const terms: TranslationTerm[] = []
  for (const item of raw.terms.slice(0, MAX_TERMS * 2)) {
    if (terms.length >= MAX_TERMS) break
    const entry = asRecord(item)
    if (entry === undefined) continue
    const source = typeof entry.source === 'string' ? entry.source.trim().replace(/\s+/g, ' ') : ''
    if (source.length < 2 || source.length > 100) continue
    if (fullSourceText !== undefined && !termOccurs(fullSourceText, source)) continue
    const identity = source.toLowerCase()
    if (seen.has(identity)) continue
    const rawPolicy = entry.policy
    if (rawPolicy !== 'keep' && rawPolicy !== 'strict' && rawPolicy !== 'preferred') continue
    const policy: TranslationTermPolicy = rawPolicy
    const target = typeof entry.target === 'string' ? entry.target.trim().slice(0, 120) : ''
    const note = typeof entry.note === 'string' ? entry.note.trim().slice(0, 320) : ''
    if (policy !== 'keep' && (!target || !hasHan(target))) continue
    if (policy !== 'keep' && target.toLowerCase() === source.toLowerCase()) continue
    seen.add(identity)
    terms.push({
      source,
      policy,
      ...(policy === 'keep' ? {} : { target }),
      ...(note ? { note } : {}),
    })
  }
  if (terms.length === 0) return undefined
  return { domain, focus, terms }
}

export function sanitizeTranslationBrief(
  value: unknown,
  fullSourceText: string,
): TranslationBrief | undefined {
  return sanitizeBriefValue(value, fullSourceText)
}

/** Deterministic bounded mixture of opening pages, section starts and ending. */
export function buildBriefExcerpt(
  pages: ReadonlyArray<{ page: number; text: string }>,
  maxChars = BRIEF_SOURCE_CHARS,
): string {
  const useful = pages
    .map((page) => ({ page: page.page, text: page.text.replace(/\s+/g, ' ').trim() }))
    .filter((page) => page.text.length > 0)
  const full = useful.map((page) => `[p${page.page}] ${page.text}`).join('\n')
  if (full.length <= maxChars) return full
  const openingBudget = Math.min(14_000, Math.floor(maxChars * 0.6))
  const middleBudget = Math.max(0, maxChars - openingBudget - 2_200)
  const parts: string[] = []
  let used = 0
  let next = 0
  for (; next < useful.length; next += 1) {
    const page = useful[next]
    if (page === undefined) break
    const entry = `[p${page.page}] ${page.text}`
    if (parts.length === 0 && entry.length > openingBudget) {
      parts.push(entry.slice(0, openingBudget))
      used += openingBudget
      next += 1
      break
    }
    if (used + entry.length + 1 > openingBudget && parts.length > 0) break
    parts.push(entry)
    used += entry.length + 1
  }
  const lastIndex = useful.length - 1
  let middleUsed = 0
  for (let index = next; index < lastIndex; index += 1) {
    const page = useful[index]
    if (page === undefined) continue
    const room = Math.min(360, middleBudget - middleUsed)
    if (room <= 0) break
    const entry = `[p${page.page} 节选] ${page.text.slice(0, room)}`
    parts.push(entry)
    middleUsed += entry.length + 1
  }
  const last = useful[lastIndex]
  if (last !== undefined && lastIndex >= next) {
    const remaining = Math.max(0, maxChars - used - middleUsed - 2)
    if (remaining > 0) parts.push(`[p${last.page} 末尾] ${last.text.slice(-remaining)}`)
  }
  return parts.join('\n').slice(0, maxChars)
}

function readCachedBrief(
  file: string,
  expected: { model: string; sourceHash: string; contentKey?: string; titleHash?: string },
  fullSourceText: string,
): TranslationBrief | undefined {
  if (!existsSync(file)) return undefined
  try {
    const raw = asRecord(JSON.parse(readFileSync(file, 'utf8')))
    if (
      raw?.version !== CACHE_VERSION ||
      raw.promptVersion !== TRANSLATION_BRIEF_PROMPT_VERSION ||
      raw.model !== expected.model ||
      raw.sourceHash !== expected.sourceHash ||
      (expected.contentKey !== undefined && raw.contentKey !== expected.contentKey) ||
      (raw.titleHash !== undefined &&
        (expected.titleHash === undefined || raw.titleHash !== expected.titleHash)) ||
      (raw.briefDigest !== undefined &&
        (asRecord(raw.brief) === undefined ||
          briefDigest(asRecord(raw.brief) as unknown as TranslationBrief) !== raw.briefDigest))
    ) {
      return undefined
    }
    return sanitizeTranslationBrief(raw.brief, fullSourceText)
  } catch {
    return undefined
  }
}

function titleDigest(title: string): string {
  return digest(`brief-title\u0000${title}`)
}

function briefDigest(brief: TranslationBrief): string {
  return digest(`brief-body\u0000${JSON.stringify(brief)}`)
}

/**
 * T07 fast hit for a content-addressed brief. The document contentKey binds
 * the parsed source text (parserVersion + PDF SHA-256), the title hash binds
 * note metadata, and the brief digest rejects altered/incomplete records.
 * Older records without these bindings deliberately miss and fall back to the
 * full-text verification path.
 */
function readFastCachedBrief(
  file: string,
  context: PaperBriefContext,
  model: string,
  contentKey: string,
): TranslationBrief | undefined {
  if (!existsSync(file)) return undefined
  try {
    const raw = asRecord(JSON.parse(readFileSync(file, 'utf8')))
    if (
      raw?.version !== CACHE_VERSION ||
      raw.promptVersion !== TRANSLATION_BRIEF_PROMPT_VERSION ||
      raw.model !== model ||
      raw.contentKey !== contentKey ||
      typeof raw.sourceHash !== 'string' ||
      raw.sourceHash.length === 0 ||
      raw.titleHash !== titleDigest(context.title) ||
      typeof raw.briefDigest !== 'string'
    ) {
      return undefined
    }
    const record = asRecord(raw.brief)
    if (
      record === undefined ||
      briefDigest(record as unknown as TranslationBrief) !== raw.briefDigest
    ) {
      return undefined
    }
    return sanitizeBriefValue(record, undefined)
  } catch {
    return undefined
  }
}

/**
 * T07: Load an already-cached brief without ever calling a model. The record
 * must still match the current model, title, full source text and (for real
 * papers) content identity. Missing, stale or malformed files are simply
 * absent; this function never writes a brief or arms the failure cooldown.
 *
 * When the caller already knows the document identity and no cache file
 * exists, the paper text is not read or parsed at all, so a hot briefless page
 * cache never waits behind brief preparation.
 */
export async function loadCachedPaperBrief(
  vaultRoot: string,
  context: PaperBriefContext,
  deps: PaperBriefReadDeps = {},
): Promise<TranslationBrief | undefined> {
  const model = deps.model ?? 'default'
  const reader = deps.reader ?? createVaultReader(vaultRoot)
  let document = deps.document
  if (document === undefined && typeof reader.identify === 'function') {
    try {
      document = await reader.identify(context.id)
    } catch {
      return undefined
    }
  }
  if (
    document !== undefined &&
    deps.expectedContentKey !== undefined &&
    document.contentKey !== deps.expectedContentKey
  ) {
    return undefined
  }
  const declaredFile = briefFile(vaultRoot, context.id, model, document?.contentKey)
  const declaredLegacy =
    document === undefined || document.contentKey === undefined
      ? legacyBriefFile(vaultRoot, context.id)
      : undefined
  if (
    document !== undefined &&
    !existsSync(declaredFile) &&
    (declaredLegacy === undefined || !existsSync(declaredLegacy))
  ) {
    return undefined
  }
  if (document?.contentKey !== undefined) {
    // The supplied/identified DocumentRef already binds current PDF bytes.
    // Trust only new, fully digest-bound records; everything else falls back
    // to the full-text validation below.
    const fast = readFastCachedBrief(declaredFile, context, model, document.contentKey)
    if (fast !== undefined) return fast
  }
  let pages: Array<{ page: number; text: string }>
  try {
    if (typeof reader.readText === 'function') {
      const read = await reader.readText(context.id)
      pages = read.pages
      document = read.document ?? document
    } else {
      pages = (await reader.fullText?.(context.id)) ?? []
    }
  } catch {
    return undefined
  }
  if (pages.length === 0) return undefined
  if (
    document !== undefined &&
    deps.expectedContentKey !== undefined &&
    document.contentKey !== deps.expectedContentKey
  ) {
    return undefined
  }
  const contentKey = document?.contentKey
  const file = briefFile(vaultRoot, context.id, model, contentKey)
  const legacy = contentKey === undefined ? legacyBriefFile(vaultRoot, context.id) : undefined
  const fullText = pages.map((page) => page.text).join('\n')
  const sourceHash =
    contentKey === undefined
      ? digest(`${context.title}\u0000${fullText}`)
      : digest(`${contentKey}\u0000${context.title}\u0000${fullText}`)
  const expected = {
    model,
    sourceHash,
    titleHash: titleDigest(context.title),
    ...(contentKey === undefined ? {} : { contentKey }),
  }
  return (
    readCachedBrief(file, expected, fullText) ??
    (legacy === undefined ? undefined : readCachedBrief(legacy, expected, fullText))
  )
}

function writeBrief(file: string, stored: StoredPaperBrief): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, `${JSON.stringify(stored, null, 2)}\n`, 'utf8')
    renameSync(temporary, file)
  } catch (error) {
    try {
      rmSync(temporary, { force: true })
    } catch {
      // best-effort temp cleanup
    }
    throw error
  }
}

async function createBrief(
  file: string,
  legacyFile: string | undefined,
  context: PaperBriefContext,
  fullText: string,
  excerpt: string,
  sourceHash: string,
  contentKey: string | undefined,
  deps: PaperBriefDeps & { llm: LlmTextPort; model: string },
): Promise<{ brief?: TranslationBrief; cancelled: boolean }> {
  if (isSignalAborted(deps.signal)) return { cancelled: true }
  const expected = {
    model: deps.model,
    sourceHash,
    titleHash: titleDigest(context.title),
    ...(contentKey === undefined ? {} : { contentKey }),
  }
  const cached =
    readCachedBrief(file, expected, fullText) ??
    (contentKey === undefined && legacyFile !== undefined
      ? readCachedBrief(legacyFile, expected, fullText)
      : undefined)
  if (cached !== undefined) return { brief: cached, cancelled: false }
  const timeoutMs = Math.max(20, deps.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  try {
    const raw = await runWithModelDeadline({
      ...(deps.signal === undefined ? {} : { parent: deps.signal }),
      timeoutMs,
      timeoutMessage: `论文简报生成超过 ${Math.max(1, Math.round(timeoutMs / 1000))} 秒，已停止等待`,
      cancelMessage: '论文简报生成已取消',
      run: (signal) =>
        completeJson(
          deps.llm,
          {
            system: TRANSLATION_BRIEF_SYSTEM,
            user: `论文标题：${context.title}\n\n原文摘录：\n${excerpt}\n\n请只输出约定的 JSON 对象。`,
            model: deps.model,
            temperature: 0.1,
          },
          { signal, retries: 0 },
        ),
    })
    if (isSignalAborted(deps.signal)) return { cancelled: true }
    const brief = sanitizeTranslationBrief(raw, fullText)
    if (brief === undefined) return { cancelled: false }
    if (isSignalAborted(deps.signal)) return { cancelled: true }
    writeBrief(file, {
      version: CACHE_VERSION,
      promptVersion: TRANSLATION_BRIEF_PROMPT_VERSION,
      model: deps.model,
      sourceHash,
      ...(contentKey === undefined ? {} : { contentKey }),
      titleHash: titleDigest(context.title),
      briefDigest: briefDigest(brief),
      brief,
    })
    return { brief, cancelled: false }
  } catch {
    // Missing/failed preparation must not block generic academic translation.
    return { cancelled: isSignalAborted(deps.signal) }
  }
}

/**
 * Load or create the brief for one paper. Concurrent pages share one call;
 * a model/transport failure yields undefined and is not cached as a brief.
 * D04: the brief is read from one fixed reader snapshot and bound to its
 * DocumentRef.contentKey; a late reply cannot satisfy another PDF content.
 */
export async function preparePaperBrief(
  vaultRoot: string,
  context: PaperBriefContext,
  deps: PaperBriefDeps,
): Promise<TranslationBrief | undefined> {
  const llm = deps.llm
  if (llm === undefined) return undefined
  const parent = deps.signal
  if (isSignalAborted(parent)) return undefined
  const model = deps.model ?? 'default'
  // T07: callers that already resolved the document identity can be turned
  // away during the failure cooldown without reading (or re-parsing) the
  // whole paper just to recompute the same scope key.
  if (
    deps.expectedContentKey !== undefined &&
    (failedBriefScopeUntil.get(
      `${path.resolve(vaultRoot)}\u0000${context.id}\u0000${model}\u0000${deps.expectedContentKey}`,
    ) ?? 0) > Date.now()
  ) {
    return undefined
  }
  const reader = deps.reader ?? createVaultReader(vaultRoot)
  let knownDocument = deps.document
  if (
    knownDocument === undefined &&
    deps.expectedContentKey !== undefined &&
    typeof reader.identify === 'function'
  ) {
    try {
      const identified = await reader.identify(context.id)
      if (identified.contentKey === deps.expectedContentKey) knownDocument = identified
    } catch {
      // Fall through to the normal read/error handling below.
    }
  }
  if (isSignalAborted(parent)) return undefined
  if (
    knownDocument?.contentKey !== undefined &&
    (deps.expectedContentKey === undefined || deps.expectedContentKey === knownDocument.contentKey)
  ) {
    const fast = readFastCachedBrief(
      briefFile(vaultRoot, context.id, model, knownDocument.contentKey),
      context,
      model,
      knownDocument.contentKey,
    )
    if (fast !== undefined) return fast
  }
  let pages: Array<{ page: number; text: string }>
  let document: DocumentRef | undefined = knownDocument
  try {
    if (typeof reader.readText === 'function') {
      const read = await reader.readText(context.id)
      pages = read.pages
      document = read.document ?? document
    } else {
      pages = (await reader.fullText?.(context.id)) ?? []
    }
  } catch {
    return undefined
  }
  if (isSignalAborted(parent)) return undefined
  if (pages.length === 0) return undefined
  if (
    document !== undefined &&
    deps.expectedContentKey !== undefined &&
    document.contentKey !== deps.expectedContentKey
  ) {
    return undefined
  }
  const contentKey = document?.contentKey
  const file = briefFile(vaultRoot, context.id, model, contentKey)
  const legacy = contentKey === undefined ? legacyBriefFile(vaultRoot, context.id) : undefined
  const runKey = `${file}\u0000${digest(context.title)}`
  const scopeKey = `${path.resolve(vaultRoot)}\u0000${context.id}\u0000${model}\u0000${deps.expectedContentKey ?? contentKey ?? ''}`
  let run = briefRuns.get(runKey)
  if (run === undefined) {
    if ((failedBriefScopeUntil.get(scopeKey) ?? 0) > Date.now()) return undefined
    const controller = new AbortController()
    const created: BriefRun = {
      controller,
      promise: Promise.resolve(undefined),
      waiters: new Set(),
    }
    created.promise = (async (): Promise<TranslationBrief | undefined> => {
      const fullText = pages.map((page) => page.text).join('\n')
      const excerpt = buildBriefExcerpt(pages)
      if (excerpt.trim().length === 0) return undefined
      const sourceHash =
        contentKey === undefined
          ? digest(`${context.title}\u0000${fullText}`)
          : digest(`${contentKey}\u0000${context.title}\u0000${fullText}`)
      const failureKey = `${file}\u0000${model}\u0000${sourceHash}`
      if ((failedBriefUntil.get(failureKey) ?? 0) > Date.now()) return undefined
      try {
        const outcome = await createBrief(
          file,
          legacy,
          context,
          fullText,
          excerpt,
          sourceHash,
          contentKey,
          {
            ...deps,
            signal: controller.signal,
            llm,
            model,
          },
        )
        if (outcome.brief === undefined) {
          // A caller cancellation is not a model failure: do not poison the
          // next retry with the five-minute failure cooldown.
          if (!outcome.cancelled) {
            failedBriefUntil.set(failureKey, Date.now() + FAILED_BRIEF_COOLDOWN_MS)
            failedBriefScopeUntil.set(scopeKey, Date.now() + FAILED_BRIEF_COOLDOWN_MS)
          }
          return undefined
        }
        failedBriefUntil.delete(failureKey)
        failedBriefScopeUntil.delete(scopeKey)
        return outcome.brief
      } catch {
        if (!controller.signal.aborted) {
          failedBriefUntil.set(failureKey, Date.now() + FAILED_BRIEF_COOLDOWN_MS)
          failedBriefScopeUntil.set(scopeKey, Date.now() + FAILED_BRIEF_COOLDOWN_MS)
        }
        return undefined
      }
    })()
    briefRuns.set(runKey, created)
    const cleanup = (): void => {
      if (briefRuns.get(runKey) === created) briefRuns.delete(runKey)
    }
    void created.promise.then(cleanup, cleanup)
    run = created
  }
  const activeRun = run
  const waiter = Symbol(runKey)
  activeRun.waiters.add(waiter)
  const release = (): void => {
    activeRun.waiters.delete(waiter)
    if (activeRun.waiters.size === 0 && !activeRun.controller.signal.aborted) {
      activeRun.controller.abort()
    }
  }
  if (parent === undefined) {
    try {
      return await activeRun.promise
    } finally {
      activeRun.waiters.delete(waiter)
    }
  }
  if (isSignalAborted(parent)) {
    release()
    return undefined
  }
  return new Promise<TranslationBrief | undefined>((resolve) => {
    let settled = false
    const complete = (value: TranslationBrief | undefined): void => {
      if (settled) return
      settled = true
      parent.removeEventListener('abort', onAbort)
      activeRun.waiters.delete(waiter)
      resolve(value)
    }
    const onAbort = (): void => {
      if (settled) return
      settled = true
      parent.removeEventListener('abort', onAbort)
      release()
      resolve(undefined)
    }
    parent.addEventListener('abort', onAbort, { once: true })
    activeRun.promise.then(
      (brief) => complete(brief),
      () => complete(undefined),
    )
  })
}
