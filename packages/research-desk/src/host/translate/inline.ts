/**
 * Host side of quality-gated block translation for the bilingual mirror:
 * plain text in, plain text out. Geometry, fonts, boxes and layout never enter
 * this module.
 *
 * Each page owns one versioned cache file. Independent requests may run at
 * once; identical in-flight provider calls share one T07 call while every
 * cache writer merges the latest disk entries before publishing accepted
 * blocks. Only blocks that pass deterministic checks are written as accepted
 * output.
 *
 * Translation is staged:
 * 1. `translateInlineAttempt` performs one first pass per batch, persists
 *    passing blocks immediately and returns a one-shot repair token for the
 *    remaining failed blocks.
 * 2. `repairInlineTranslation` consumes that token, sends only the failed
 *    blocks and their issue details into one targeted repair pass, and again
 *    persists only blocks that pass checks.
 * `translateInlineUnits` composes these two steps for the legacy RPC.
 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { isDiagnosticRequestId, newDiagnosticRequestId } from '../../shared/diagnostics.js'
import { appError, type ErrorCode, isAppError } from '../../shared/errors.js'
import type {
  InlineRejectedUnit,
  InlineSourceUnit,
  InlineTranslatedUnit,
  InlineTranslationAttemptResult,
  InlineTranslationContext,
  InlineTranslationError,
  InlineTranslationRepairResult,
  InlineTranslationResult,
  TranslationBrief,
  TranslationBriefStatus,
} from '../../shared/translate.js'
import { diag, diagnosticsEnabled } from '../diagnostics.js'
import { type LlmTextPort, type LlmTextRequest, parseJsonObject } from '../llm/port.js'
import {
  buildInlineUserPrompt,
  PAPER_INLINE_PROMPT_VERSION,
  PAPER_INLINE_SYSTEM,
} from '../llm/prompts.js'
import type { DocumentRef } from '../vault/document-identity.js'
import { createVaultReader } from '../vault/reader.js'
import {
  type BlockQualityReport,
  inspectTranslation,
  type RepairTarget,
  relevantTerms,
  repairInstructions,
  termDependency,
} from './checks.js'
import { completeSharedModelCall, sharedModelKey } from './inflight-model.js'

const MAX_BATCH_CHARS = 3200
const MAX_BATCH_UNITS = 28
const CALL_TIMEOUT_MS = 60_000
const CACHE_VERSION = 3
const REPAIR_TOKEN_TTL_MS = 120_000
const MAX_REPAIR_TOKEN_LENGTH = 200
const MAX_PENDING_REPAIRS = 256

interface CacheEntry {
  sourceHash: string
  /** Prompt + model + brief + only the terms relevant to this source block. */
  qualityKey: string
  zh: string
}

interface InlineCacheFile {
  version: typeof CACHE_VERSION
  id: string
  promptVersion: string
  page: number
  /** DocumentRef.contentKey when this page cache is bound to one PDF content. */
  documentKey?: string
  entries: Record<string, CacheEntry>
}

export interface InlineTranslateDeps {
  llm?: LlmTextPort
  model?: string
  brief?: TranslationBrief
  /** T07: optional response metadata only; never part of the cache key. */
  briefStatus?: TranslationBriefStatus
  /** Content identity of the PDF the request's page text came from (D04). */
  document?: DocumentRef
  context?: InlineTranslationContext
  timeoutMs?: number
  maxBatchChars?: number
  maxBatchUnits?: number
  /** Optional explicit cancellation from the RPC handler. */
  signal?: AbortSignal
  /** Lifetime of the in-memory one-shot repair token (default 120s). */
  repairTtlMs?: number
  /**
   * T07b: opt-in only when true. When a non-forced request has both accepted
   * cache hits and missing blocks, return cached blocks immediately with
   * `pendingIds` instead of waiting for brief/model work on the missing blocks;
   * callers then request only pending ids. Omitted/false (the internal and
   * legacy default) returns the settled result without `pendingIds`.
   */
  deferPartial?: boolean
  /** Test clock; defaults to Date.now. */
  now?: () => number
  /** Random id correlating opt-in timing diagnostics (never part of any key). */
  requestId?: string
  /** Host RPC arrival in epoch ms, shared by all diagnostic events of this call. */
  diagnosticStartedAt?: number
}

/** Expected binding assertions for redeeming a repair token. */
export interface InlineRepairOptions {
  vaultRoot?: string
  id?: string
  page?: number
  model?: string
  signal?: AbortSignal
  /** Optional timeout override; defaults to the value captured at attempt time. */
  timeoutMs?: number
  /** Test clock; defaults to the attempt clock or Date.now. */
  now?: () => number
  /** Random id correlating opt-in timing diagnostics (never part of any key). */
  requestId?: string
  /** Host RPC arrival in epoch ms for diagnostic elapsed time. */
  diagnosticStartedAt?: number
}

interface PendingFailure {
  unit: InlineSourceUnit
  /** Present only when a model candidate failed deterministic checks. */
  target?: RepairTarget
  summary: InlineRejectedUnit
}

interface RepairRecord {
  vaultRoot: string
  id: string
  title: string
  page: number
  model: string | undefined
  schema: typeof CACHE_VERSION
  promptVersion: string
  documentKey?: string
  llm: LlmTextPort
  brief?: TranslationBrief
  briefStatus?: TranslationBriefStatus
  context?: InlineTranslationContext
  timeoutMs: number
  maxBatchChars: number
  maxBatchUnits: number
  failures: PendingFailure[]
  expiresAt: number
  now?: () => number
  requestId?: string
  diagnosticStartedAt?: number
}

/** Opaque single-use tokens; records keep source text only in process memory. */
const repairRecords = new Map<string, RepairRecord>()
/** Marks errors raised by our own call timeout (not provider-reported failures). */
const timeoutErrors = new WeakSet<object>()

function sourceHash(text: string): string {
  return createHash('sha256').update(text.normalize('NFKC')).digest('hex')
}

function qualityKey(
  text: string,
  model: string | undefined,
  brief: TranslationBrief | undefined,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        PAPER_INLINE_PROMPT_VERSION,
        model ?? '',
        brief?.domain ?? '',
        brief?.focus ?? '',
        termDependency(text, brief?.terms),
      ]),
    )
    .digest('hex')
}

function documentTag(documentKey: string): string {
  return createHash('sha256').update(documentKey).digest('hex').slice(0, 16)
}

function cachePath(vaultRoot: string, id: string, page: number, documentKey?: string): string {
  const idTag = createHash('sha256').update(id).digest('hex').slice(0, 32)
  const contentTag = documentKey === undefined ? '' : `-${documentTag(documentKey)}`
  return path.join(
    vaultRoot,
    'Research',
    '.research-desk',
    'translations',
    PAPER_INLINE_PROMPT_VERSION,
    `${idTag}${contentTag}-p${page}.json`,
  )
}

function readCache(file: string, id: string, page: number, documentKey?: string): InlineCacheFile {
  const empty: InlineCacheFile = {
    version: CACHE_VERSION,
    id,
    promptVersion: PAPER_INLINE_PROMPT_VERSION,
    page,
    ...(documentKey === undefined ? {} : { documentKey }),
    entries: {},
  }
  if (!existsSync(file)) return empty
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<InlineCacheFile>
    if (
      parsed.version !== CACHE_VERSION ||
      parsed.id !== id ||
      parsed.page !== page ||
      parsed.promptVersion !== PAPER_INLINE_PROMPT_VERSION ||
      parsed.documentKey !== documentKey ||
      typeof parsed.entries !== 'object' ||
      parsed.entries === null ||
      Array.isArray(parsed.entries)
    ) {
      return empty
    }
    const entries: Record<string, CacheEntry> = {}
    for (const [unitId, entry] of Object.entries(parsed.entries)) {
      if (
        typeof entry === 'object' &&
        entry !== null &&
        typeof (entry as CacheEntry).sourceHash === 'string' &&
        typeof (entry as CacheEntry).qualityKey === 'string' &&
        typeof (entry as CacheEntry).zh === 'string' &&
        (entry as CacheEntry).zh.trim().length > 0
      ) {
        entries[unitId] = {
          sourceHash: (entry as CacheEntry).sourceHash,
          qualityKey: (entry as CacheEntry).qualityKey,
          zh: (entry as CacheEntry).zh,
        }
      }
    }
    return { ...empty, entries }
  } catch {
    return empty
  }
}

function writeCache(file: string, value: InlineCacheFile): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    renameSync(temporary, file)
  } catch (error) {
    try {
      rmSync(temporary, { force: true })
    } catch {
      // best effort cleanup only
    }
    throw error
  }
}

function promptBatch(
  input: {
    title: string
    page: number
    units: readonly InlineSourceUnit[]
    brief?: TranslationBrief
    context?: InlineTranslationContext
  },
  repair?: string,
): { system: string; user: string } {
  return {
    system: PAPER_INLINE_SYSTEM,
    user: buildInlineUserPrompt({
      title: input.title,
      page: input.page,
      units: input.units,
      ...(input.brief === undefined ? {} : { brief: input.brief }),
      ...(input.brief === undefined
        ? {}
        : { terms: relevantTerms(input.units.map((u) => u.text).join('\n'), input.brief.terms) }),
      ...(input.context === undefined ? {} : { context: input.context }),
      ...(repair === undefined ? {} : { repair }),
    }),
  }
}

function parseResponse(raw: unknown, batchSize: number): Map<number, string> {
  const translated = new Map<number, string>()
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return translated
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const match = /^b(\d+)$/.exec(key)
    if (match === null || typeof value !== 'string') continue
    const index = Number(match[1])
    if (!Number.isInteger(index) || index < 1 || index > batchSize) continue
    const zh = value.trim()
    if (zh.length > 0) translated.set(index, zh)
  }
  return translated
}

function timeoutError(timeoutMs: number) {
  const error = appError(
    'ERR_MODEL_TIMEOUT',
    `翻译模型超过 ${Math.max(1, Math.round(timeoutMs / 1000))} 秒没有完成，已返回成功的段落`,
  )
  timeoutErrors.add(error)
  return error
}

function abortError() {
  return appError('ERR_MODEL_TIMEOUT', '翻译请求已取消，已保留通过的段落')
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

/**
 * Identity of the translation recipe. The exact batch prompt (which carries
 * unit source text/kind, page, title, brief terms and neighbour context) is
 * hashed separately by sharedModelKey; this scope binds the call to one
 * paper/document/model/prompt generation and language.
 */
function inlineModelScope(input: {
  vaultRoot: string
  id: string
  title: string
  page: number
  documentKey?: string
  model?: string
  brief?: TranslationBrief
  context?: InlineTranslationContext
}): string {
  return JSON.stringify([
    'inline',
    path.resolve(input.vaultRoot),
    input.id,
    input.title,
    input.page,
    input.documentKey ?? '',
    input.model ?? '',
    PAPER_INLINE_PROMPT_VERSION,
    input.brief ?? null,
    input.context ?? null,
  ])
}

interface InlineDiagnosticContext {
  requestId: string
  emit: (data: Record<string, unknown>) => void
}

/**
 * Opt-in timing correlation. Disabled -> undefined and no clock/random work.
 * Only random request ids, stage/status names and block/char counts are logged.
 */
function beginInlineDiagnostic(
  candidate: unknown,
  page: number,
  startedAt?: number,
): InlineDiagnosticContext | undefined {
  if (!diagnosticsEnabled()) return undefined
  const requestId = isDiagnosticRequestId(candidate) ? candidate : newDiagnosticRequestId()
  const origin = startedAt ?? Date.now()
  return {
    requestId,
    emit: (data) => {
      diag('page-attempt', {
        requestId,
        page,
        elapsedMs: Date.now() - origin,
        ...data,
      })
    },
  }
}

function validUnits(requested: readonly InlineSourceUnit[]): InlineSourceUnit[] {
  return requested.filter(
    (unit) =>
      typeof unit.id === 'string' &&
      unit.id.length > 0 &&
      unit.id.length <= 160 &&
      typeof unit.text === 'string' &&
      unit.text.trim().length > 0,
  )
}

function batchUnits(
  units: readonly InlineSourceUnit[],
  maxChars: number,
  maxUnits: number,
): InlineSourceUnit[][] {
  const batches: InlineSourceUnit[][] = []
  let batch: InlineSourceUnit[] = []
  let chars = 0
  for (const unit of units) {
    if (batch.length > 0 && (batch.length >= maxUnits || chars + unit.text.length > maxChars)) {
      batches.push(batch)
      batch = []
      chars = 0
    }
    batch.push(unit)
    chars += unit.text.length
  }
  if (batch.length > 0) batches.push(batch)
  return batches
}

/**
 * Run one model completion with both the request-local timeout and the
 * caller's cancellation signal. The returned error never includes model text.
 */
async function completeWithBudget(
  llm: LlmTextPort,
  request: LlmTextRequest,
  timeoutMs: number,
  outerSignal?: AbortSignal,
  onResponse?: (text: string) => void,
  scopeKey?: string,
): Promise<unknown> {
  const text = await completeSharedModelCall({
    key: sharedModelKey(scopeKey ?? '', request),
    llm,
    request,
    ...(outerSignal === undefined ? {} : { signal: outerSignal }),
    timeoutMs,
    timeoutError: () => timeoutError(timeoutMs),
    cancelError: () => abortError(),
  })
  onResponse?.(text)
  return parseJsonObject(text)
}

/**
 * Run one observable model call for a staged pass. Disabled diagnostics take
 * the exact original path without creating callbacks, reading clocks or
 * attaching observer fields to the request.
 */
async function completeObserved(
  llm: LlmTextPort,
  request: LlmTextRequest,
  timeoutMs: number,
  outerSignal: AbortSignal | undefined,
  diagnostics: InlineDiagnosticContext | undefined,
  meta: { attempt: 1 | 2; batch: number; blocks: number; chars: number },
  scopeKey?: string,
): Promise<unknown> {
  if (diagnostics === undefined) {
    return completeWithBudget(llm, request, timeoutMs, outerSignal, undefined, scopeKey)
  }
  diagnostics.emit({ stage: 'model-start', ...meta })
  const modelStartedAt = Date.now()
  let sawDelta = false
  let hasResponse = false
  let rawChars = 0
  const onFirstDelta = (chars: number): void => {
    if (sawDelta) return
    sawDelta = true
    diagnostics.emit({
      stage: 'first-delta',
      ...meta,
      chars,
      durationMs: Date.now() - modelStartedAt,
    })
  }
  try {
    const result = await completeWithBudget(
      llm,
      { ...request, onFirstDelta },
      timeoutMs,
      outerSignal,
      (text) => {
        hasResponse = true
        rawChars = text.length
      },
      scopeKey,
    )
    diagnostics.emit({
      stage: 'model-complete',
      ...meta,
      status: 'ok',
      ...(hasResponse ? { chars: rawChars } : {}),
      durationMs: Date.now() - modelStartedAt,
    })
    return result
  } catch (error) {
    const cancelled = isAborted(outerSignal)
    const timedOut =
      !cancelled && typeof error === 'object' && error !== null && timeoutErrors.has(error)
    diagnostics.emit({
      stage: 'model-complete',
      ...meta,
      status: cancelled ? 'cancelled' : timedOut ? 'timeout' : 'failed',
      ...(hasResponse ? { chars: rawChars } : {}),
      durationMs: Date.now() - modelStartedAt,
      ...(cancelled ? {} : { errorCode: isAppError(error) ? error.code : 'ERR_INTERNAL' }),
    })
    throw error
  }
}

function missingOutputSummary(id: string, attempts: number): InlineRejectedUnit {
  return {
    id,
    issues: [{ code: 'missing_output', message: '模型没有返回该块的有效译文。' }],
    attempts,
  }
}

function persistAccepted(
  file: string,
  cache: InlineCacheFile,
  requested: readonly InlineSourceUnit[],
  accepted: ReadonlyMap<string, { zh: string; qualityKey: string }>,
): void {
  if (accepted.size === 0) return
  // T07: identical requests now run concurrently and share only the provider
  // call, not the cache write. Re-read the latest file synchronously so one
  // request can never overwrite entries accepted by another request.
  const fresh = readCache(file, cache.id, cache.page, cache.documentKey)
  const entries = { ...fresh.entries }
  for (const unit of requested) {
    const item = accepted.get(unit.id)
    if (item === undefined) continue
    entries[unit.id] = {
      sourceHash: sourceHash(unit.text),
      qualityKey: item.qualityKey,
      zh: item.zh,
    }
  }
  writeCache(file, { ...fresh, entries })
  cache.entries = entries
}

function pruneRepairRecords(nowMs: number): void {
  for (const [token, record] of repairRecords) {
    if (nowMs >= record.expiresAt) repairRecords.delete(token)
  }
  while (repairRecords.size >= MAX_PENDING_REPAIRS) {
    const oldest = repairRecords.keys().next().value
    if (oldest === undefined) break
    repairRecords.delete(oldest)
  }
}

function snapshotBrief(brief: TranslationBrief | undefined): TranslationBrief | undefined {
  if (brief === undefined) return undefined
  return {
    domain: brief.domain,
    focus: brief.focus,
    terms: brief.terms.map((term) => ({
      source: term.source,
      policy: term.policy,
      ...(term.target === undefined ? {} : { target: term.target }),
      ...(term.note === undefined ? {} : { note: term.note }),
    })),
  }
}

function snapshotContext(
  context: InlineTranslationContext | undefined,
): InlineTranslationContext | undefined {
  if (context === undefined) return undefined
  return {
    ...(context.section === undefined ? {} : { section: context.section }),
    ...(context.before === undefined ? {} : { before: [...context.before] }),
    ...(context.after === undefined ? {} : { after: [...context.after] }),
  }
}

function repairErrorSummary(
  error: unknown,
  timeoutMs: number,
  timedOut: boolean,
  aborted: boolean,
): { code: string; message: string } {
  if (aborted) {
    return { code: 'ERR_MODEL_TIMEOUT', message: '翻译请求已取消，已保留通过的段落。' }
  }
  if (timedOut) {
    return {
      code: 'ERR_MODEL_TIMEOUT',
      message: `翻译模型超过 ${Math.max(1, Math.round(timeoutMs / 1000))} 秒没有完成，已返回成功的段落`,
    }
  }
  if (isAppError(error)) {
    if (error.code === 'ERR_MODEL_RESPONSE_INVALID') {
      return {
        code: error.code,
        message: '返修模型返回格式不合法，已保留通过的段落。',
      }
    }
    if (error.code === 'ERR_MODEL_TIMEOUT') {
      return { code: error.code, message: '翻译模型没有完成返修，已保留通过的段落。' }
    }
    if (error.code === 'ERR_MODEL_UNAVAILABLE') {
      return { code: error.code, message: '翻译模型尚不可用，已保留通过的段落。' }
    }
    if (error.code === 'ERR_MODEL_AUTH') {
      return { code: error.code, message: '翻译模型鉴权失败，已保留通过的段落。' }
    }
    if (error.code === 'ERR_MODEL_CONFIG') {
      return { code: error.code, message: '翻译模型配置有误，已保留通过的段落。' }
    }
  }
  return { code: 'ERR_INTERNAL', message: '返修调用失败，已保留通过的段落。' }
}

/**
 * Safe user-facing reason when a first pass accepted some blocks but a later
 * batch could not run (timeout, cancellation, unavailable model, malformed
 * response). Never forwards the raw error text: provider errors may contain
 * prompt or answer fragments, so only the code and a fixed summary are kept.
 */
function attemptErrorSummary(
  error: unknown,
  timeoutMs: number,
  timedOut: boolean,
  aborted: boolean,
): InlineTranslationError {
  if (aborted) {
    return { code: 'ERR_MODEL_TIMEOUT', message: '翻译请求已取消，已保留通过的段落。' }
  }
  if (timedOut) {
    return {
      code: 'ERR_MODEL_TIMEOUT',
      message: `翻译模型超过 ${Math.max(1, Math.round(timeoutMs / 1000))} 秒没有完成，已返回成功的段落`,
    }
  }
  if (isAppError(error)) {
    if (error.code === 'ERR_MODEL_RESPONSE_INVALID') {
      return {
        code: error.code,
        message: '翻译模型返回格式不合法，已保留通过的段落。',
      }
    }
    if (error.code === 'ERR_MODEL_TIMEOUT') {
      return { code: error.code, message: '翻译模型没有完成本次回答，已保留通过的段落。' }
    }
    if (error.code === 'ERR_MODEL_UNAVAILABLE') {
      return { code: error.code, message: '翻译模型尚不可用，已保留通过的段落。' }
    }
    if (error.code === 'ERR_MODEL_AUTH') {
      return { code: error.code, message: '翻译模型鉴权失败，已保留通过的段落。' }
    }
    if (error.code === 'ERR_MODEL_CONFIG') {
      return { code: error.code, message: '翻译模型配置有误，已保留通过的段落。' }
    }
    return { code: error.code, message: '翻译调用失败，已保留通过的段落。' }
  }
  return { code: 'ERR_INTERNAL', message: '翻译调用失败，已保留通过的段落。' }
}

/**
 * First pass only: reuse accepted cache entries, generate remaining units
 * once (no inline repair), check every returned block and persist passing
 * blocks immediately. Failed blocks are summarized without source/candidate
 * text and bound to a short-lived single-use repair token.
 */
export async function translateInlineAttempt(
  vaultRoot: string,
  context: { id: string; title: string },
  page: number,
  requested: readonly InlineSourceUnit[],
  options: InlineTranslateDeps & { force?: boolean } = {},
): Promise<InlineTranslationAttemptResult> {
  const units = validUnits(requested)
  const diagnostics = beginInlineDiagnostic(options.requestId, page, options.diagnosticStartedAt)
  if (units.length === 0) {
    diagnostics?.emit({ stage: 'empty', attempt: 1, status: 'skipped', blocks: requested.length })
    return {
      page,
      units: [],
      missingIds: [],
      cached: true,
      skipped: 'empty',
      rejected: [],
      ...(options.briefStatus === undefined ? {} : { briefStatus: options.briefStatus }),
    }
  }
  const documentKey = options.document?.contentKey
  const file = cachePath(vaultRoot, context.id, page, documentKey)
  const requestedAt = diagnostics === undefined ? 0 : Date.now()
  const scopeKey = inlineModelScope({
    vaultRoot,
    id: context.id,
    title: context.title,
    page,
    ...(documentKey === undefined ? {} : { documentKey }),
    ...(options.model === undefined ? {} : { model: options.model }),
    ...(options.brief === undefined ? {} : { brief: options.brief }),
    ...(options.context === undefined ? {} : { context: options.context }),
  })
  return (async (): Promise<InlineTranslationAttemptResult> => {
    if (diagnostics !== undefined) {
      diagnostics.emit({
        stage: 'queue',
        attempt: 1,
        durationMs: Date.now() - requestedAt,
      })
    }
    const cacheStartedAt = diagnostics === undefined ? 0 : Date.now()
    const cache = readCache(file, context.id, page, documentKey)
    const result = new Map<string, InlineTranslatedUnit>()
    const missing: InlineSourceUnit[] = []
    for (const unit of units) {
      const entry = cache.entries[unit.id]
      const dependency = qualityKey(unit.text, options.model, options.brief)
      if (
        !options.force &&
        entry !== undefined &&
        entry.sourceHash === sourceHash(unit.text) &&
        entry.qualityKey === dependency
      ) {
        result.set(unit.id, { ...unit, zh: entry.zh })
      } else {
        missing.push(unit)
      }
    }
    const cached = result.size > 0
    if (diagnostics !== undefined) {
      diagnostics.emit({
        stage: 'cache',
        attempt: 1,
        status: options.force
          ? 'forced'
          : missing.length === 0
            ? 'hit'
            : result.size > 0
              ? 'partial'
              : 'miss',
        cacheHit: result.size > 0,
        blocks: units.length,
        cachedBlocks: result.size,
        missingBlocks: missing.length,
        durationMs: Date.now() - cacheStartedAt,
      })
    }
    // T07: never hold already accepted blocks behind brief/model work for the
    // rest of the request. Return the cached subset now; the caller merges and
    // displays it, then asks again for only the pending ids. This branch only
    // fires when at least one block was genuinely accepted from cache, so the
    // follow-up request cannot defer the same blocks forever.
    if (options.deferPartial === true && !options.force && result.size > 0 && missing.length > 0) {
      const pendingIds = missing.map((unit) => unit.id)
      diagnostics?.emit({
        stage: 'defer',
        attempt: 1,
        status: 'cached-partial',
        blocks: pendingIds.length,
        cachedBlocks: result.size,
        missingBlocks: pendingIds.length,
      })
      return {
        page,
        units: units.flatMap((unit) => {
          const item = result.get(unit.id)
          return item === undefined ? [] : [item]
        }),
        missingIds: [...pendingIds],
        pendingIds,
        cached: true,
        rejected: [],
        ...(options.briefStatus === undefined ? {} : { briefStatus: options.briefStatus }),
      }
    }
    const translatedNow = new Map<string, { zh: string; qualityKey: string }>()
    const failures = new Map<string, PendingFailure>()
    let lastError: unknown
    let lastErrorTimedOut = false
    if (missing.length > 0) {
      if (options.llm === undefined) {
        if (result.size === 0) {
          throw appError('ERR_MODEL_UNAVAILABLE', '翻译模型尚不可用，请稍后重试')
        }
        // Cached/accepted blocks exist but the model cannot run the rest.
        // The partial result below carries a safe summary for the missing ids.
        lastError = appError('ERR_MODEL_UNAVAILABLE', '翻译模型尚不可用，请稍后重试')
      } else {
        const maxChars = Math.max(400, options.maxBatchChars ?? MAX_BATCH_CHARS)
        const maxUnits = Math.max(1, options.maxBatchUnits ?? MAX_BATCH_UNITS)
        const batches = batchUnits(missing, maxChars, maxUnits)
        const timeoutMs = Math.max(20, options.timeoutMs ?? CALL_TIMEOUT_MS)
        let batchIndex = 0
        for (const batch of batches) {
          if (isAborted(options.signal)) {
            lastError = abortError()
            break
          }
          batchIndex += 1
          const batchChars = batch.reduce((sum, unit) => sum + unit.text.length, 0)
          const proposal = promptBatch({
            title: context.title,
            page,
            units: batch,
            ...(options.brief === undefined ? {} : { brief: options.brief }),
            ...(options.context === undefined ? {} : { context: options.context }),
          })
          let raw: unknown
          try {
            raw = await completeObserved(
              options.llm,
              {
                system: proposal.system,
                user: proposal.user,
                temperature: 0.1,
                ...(options.model === undefined ? {} : { model: options.model }),
              },
              timeoutMs,
              options.signal,
              diagnostics,
              { attempt: 1, batch: batchIndex, blocks: batch.length, chars: batchChars },
              scopeKey,
            )
          } catch (error) {
            lastError = error
            lastErrorTimedOut =
              typeof error === 'object' && error !== null && timeoutErrors.has(error)
            break
          }
          const checkStartedAt = diagnostics === undefined ? 0 : Date.now()
          const parsed = parseResponse(raw, batch.length)
          let batchAccepted = false
          let acceptedCount = 0
          for (let index = 0; index < batch.length; index += 1) {
            const unit = batch[index]
            if (unit === undefined) continue
            const zh = parsed.get(index + 1)
            if (zh === undefined) {
              failures.set(unit.id, {
                unit: { ...unit },
                summary: missingOutputSummary(unit.id, 1),
              })
              continue
            }
            const report: BlockQualityReport = inspectTranslation(
              unit.text,
              zh,
              options.brief?.terms ?? [],
              unit.kind,
            )
            if (report.ok) {
              translatedNow.set(unit.id, {
                zh,
                qualityKey: qualityKey(unit.text, options.model, options.brief),
              })
              batchAccepted = true
              acceptedCount += 1
            } else {
              failures.set(unit.id, {
                unit: { ...unit },
                target: { id: unit.id, source: unit.text, translation: zh, report },
                summary: { id: unit.id, issues: report.issues, attempts: 1 },
              })
            }
          }
          if (diagnostics !== undefined) {
            diagnostics.emit({
              stage: 'check',
              attempt: 1,
              batch: batchIndex,
              status:
                acceptedCount === batch.length
                  ? 'accepted'
                  : acceptedCount === 0
                    ? 'rejected'
                    : 'partial',
              blocks: batch.length,
              rejectedBlocks: batch.length - acceptedCount,
              durationMs: Date.now() - checkStartedAt,
            })
          }
          // Publish accepted blocks before the next batch starts or the call fails.
          if (batchAccepted) persistAccepted(file, cache, units, translatedNow)
        }
      }
    }
    for (const unit of units) {
      const accepted = translatedNow.get(unit.id)
      if (accepted !== undefined && !result.has(unit.id)) {
        result.set(unit.id, { ...unit, zh: accepted.zh })
      }
    }
    const pendingFailures: PendingFailure[] = []
    for (const unit of units) {
      if (result.has(unit.id)) continue
      const failure = failures.get(unit.id)
      if (failure !== undefined) pendingFailures.push(failure)
    }
    const missingIds = units.filter((unit) => !result.has(unit.id)).map((unit) => unit.id)
    if (result.size === 0 && lastError !== undefined) throw lastError
    const partialError =
      result.size > 0 && lastError !== undefined
        ? attemptErrorSummary(
            lastError,
            Math.max(20, options.timeoutMs ?? CALL_TIMEOUT_MS),
            lastErrorTimedOut,
            isAborted(options.signal),
          )
        : undefined

    let repairToken: string | undefined
    if (pendingFailures.length > 0 && options.llm !== undefined) {
      const now = options.now ?? Date.now
      const issuedAt = now()
      const ttl = Math.max(1, options.repairTtlMs ?? REPAIR_TOKEN_TTL_MS)
      pruneRepairRecords(issuedAt)
      const token = randomUUID()
      const brief = snapshotBrief(options.brief)
      const neighbourContext = snapshotContext(options.context)
      repairRecords.set(token, {
        vaultRoot,
        id: context.id,
        title: context.title,
        page,
        model: options.model,
        schema: CACHE_VERSION,
        promptVersion: PAPER_INLINE_PROMPT_VERSION,
        ...(documentKey === undefined ? {} : { documentKey }),
        llm: options.llm,
        ...(brief === undefined ? {} : { brief }),
        ...(options.briefStatus === undefined ? {} : { briefStatus: options.briefStatus }),
        ...(neighbourContext === undefined ? {} : { context: neighbourContext }),
        timeoutMs: Math.max(20, options.timeoutMs ?? CALL_TIMEOUT_MS),
        maxBatchChars: Math.max(400, options.maxBatchChars ?? MAX_BATCH_CHARS),
        maxBatchUnits: Math.max(1, options.maxBatchUnits ?? MAX_BATCH_UNITS),
        failures: pendingFailures,
        expiresAt: issuedAt + ttl,
        ...(options.now === undefined ? {} : { now: options.now }),
        ...(diagnostics === undefined
          ? {}
          : {
              requestId: diagnostics.requestId,
              diagnosticStartedAt: options.diagnosticStartedAt ?? requestedAt,
            }),
      })
      repairToken = token
    }

    return {
      page,
      units: units.flatMap((unit) => {
        const item = result.get(unit.id)
        return item === undefined ? [] : [item]
      }),
      missingIds,
      cached: cached && translatedNow.size === 0,
      rejected: pendingFailures.map((failure) => failure.summary),
      ...(repairToken === undefined ? {} : { repairToken }),
      ...(partialError === undefined ? {} : { error: partialError }),
      ...(options.briefStatus === undefined ? {} : { briefStatus: options.briefStatus }),
    }
  })()
}

/**
 * Consume one repair token and run exactly one targeted repair pass over the
 * failed blocks it binds. Cancellation, timeout and model errors are returned
 * as `error`, `rejected` and `missingIds`; accepted cache entries are never
 * removed. A token can be redeemed only once.
 */
export async function repairInlineTranslation(
  repairToken: string,
  options: InlineRepairOptions = {},
): Promise<InlineTranslationRepairResult> {
  if (typeof repairToken !== 'string' || repairToken.length === 0) {
    throw appError('ERR_VALIDATION', 'repairToken 参数缺失')
  }
  if (repairToken.length > MAX_REPAIR_TOKEN_LENGTH) {
    throw appError('ERR_VALIDATION', 'repairToken 参数不合法')
  }
  const record = repairRecords.get(repairToken)
  if (record === undefined) {
    throw appError('ERR_NOT_FOUND', '返修令牌不存在或已被使用，请重新翻译。')
  }
  const diagnostics = beginInlineDiagnostic(
    options.requestId ?? record.requestId,
    record.page,
    options.diagnosticStartedAt ?? record.diagnosticStartedAt,
  )
  const now = options.now ?? record.now ?? Date.now
  if (now() >= record.expiresAt) {
    repairRecords.delete(repairToken)
    throw appError('ERR_NOT_FOUND', '返修令牌已过期，请重新翻译。')
  }
  if (record.schema !== CACHE_VERSION || record.promptVersion !== PAPER_INLINE_PROMPT_VERSION) {
    repairRecords.delete(repairToken)
    throw appError('ERR_NOT_FOUND', '返修令牌已失效，请重新翻译。')
  }
  if (
    (options.vaultRoot !== undefined && options.vaultRoot !== record.vaultRoot) ||
    (options.id !== undefined && options.id !== record.id) ||
    (options.page !== undefined && options.page !== record.page) ||
    (options.model !== undefined && options.model !== record.model)
  ) {
    throw appError('ERR_VALIDATION', '返修令牌与当前请求不匹配，已拒绝返修。')
  }
  if (record.documentKey !== undefined) {
    // A late repair for old bytes must never be written into (or validated
    // against) a different PDF content identity.
    let currentKey: string | undefined
    try {
      currentKey = (await createVaultReader(record.vaultRoot).identify?.(record.id))?.contentKey
    } catch {
      currentKey = undefined
    }
    if (currentKey !== record.documentKey) {
      repairRecords.delete(repairToken)
      throw appError(
        'ERR_VALIDATION',
        '原文 PDF 已变化或无法确认，返修结果未写入，请重新翻译。',
        '请重新打开论文后再翻译。',
      )
    }
  }
  // Consume before awaiting anything: concurrent or repeated calls fail.
  repairRecords.delete(repairToken)

  const file = cachePath(record.vaultRoot, record.id, record.page, record.documentKey)
  const requestedAt = diagnostics === undefined ? 0 : Date.now()
  const scopeKey = inlineModelScope({
    vaultRoot: record.vaultRoot,
    id: record.id,
    title: record.title,
    page: record.page,
    ...(record.documentKey === undefined ? {} : { documentKey: record.documentKey }),
    ...(record.model === undefined ? {} : { model: record.model }),
    ...(record.brief === undefined ? {} : { brief: record.brief }),
    ...(record.context === undefined ? {} : { context: record.context }),
  })
  return (async (): Promise<InlineTranslationRepairResult> => {
    if (diagnostics !== undefined) {
      diagnostics.emit({
        stage: 'queue',
        attempt: 2,
        durationMs: Date.now() - requestedAt,
      })
    }
    const cache = readCache(file, record.id, record.page, record.documentKey)
    const acceptedNow = new Map<string, { zh: string; qualityKey: string }>()
    const pending = record.failures
    const batches = batchUnits(
      pending.map((failure) => failure.unit),
      record.maxBatchChars,
      record.maxBatchUnits,
    )
    const remaining: PendingFailure[] = []
    let error: { code: string; message: string } | undefined
    let cursor = 0
    let batchIndex = 0
    for (const batch of batches) {
      const start = cursor
      const groupFailures = pending.slice(start, start + batch.length)
      cursor = start + batch.length
      if (isAborted(options.signal)) {
        remaining.push(...pending.slice(start))
        error = { code: 'ERR_MODEL_TIMEOUT', message: '翻译请求已取消，已保留通过的段落。' }
        break
      }
      batchIndex += 1
      const batchChars = batch.reduce((sum, unit) => sum + unit.text.length, 0)
      const targets = groupFailures.flatMap((failure) =>
        failure.target === undefined ? [] : [failure.target],
      )
      const repair = targets.length > 0 ? repairInstructions(targets) : undefined
      const proposal = promptBatch(
        {
          title: record.title,
          page: record.page,
          units: batch,
          ...(record.brief === undefined ? {} : { brief: record.brief }),
          ...(record.context === undefined ? {} : { context: record.context }),
        },
        repair,
      )
      const timeoutMs = Math.max(20, options.timeoutMs ?? record.timeoutMs)
      let raw: unknown
      try {
        raw = await completeObserved(
          record.llm,
          {
            system: proposal.system,
            user: proposal.user,
            temperature: 0.1,
            ...(record.model === undefined ? {} : { model: record.model }),
          },
          timeoutMs,
          options.signal,
          diagnostics,
          { attempt: 2, batch: batchIndex, blocks: batch.length, chars: batchChars },
          scopeKey,
        )
      } catch (caught) {
        remaining.push(...pending.slice(start))
        error = repairErrorSummary(
          caught,
          timeoutMs,
          typeof caught === 'object' &&
            caught !== null &&
            timeoutErrors.has(caught) &&
            !isAborted(options.signal),
          isAborted(options.signal),
        )
        break
      }
      const checkStartedAt = diagnostics === undefined ? 0 : Date.now()
      const parsed = parseResponse(raw, batch.length)
      let acceptedCount = 0
      for (let index = 0; index < batch.length; index += 1) {
        const unit = batch[index]
        const failure = groupFailures[index]
        if (unit === undefined || failure === undefined) continue
        const zh = parsed.get(index + 1)
        if (zh === undefined) {
          remaining.push({
            unit,
            summary: missingOutputSummary(unit.id, 2),
          })
          continue
        }
        const report: BlockQualityReport = inspectTranslation(
          unit.text,
          zh,
          record.brief?.terms ?? [],
          unit.kind,
        )
        if (report.ok) {
          acceptedNow.set(unit.id, {
            zh,
            qualityKey: qualityKey(unit.text, record.model, record.brief),
          })
          acceptedCount += 1
        } else {
          remaining.push({
            unit,
            target: { id: unit.id, source: unit.text, translation: zh, report },
            summary: { id: unit.id, issues: report.issues, attempts: 2 },
          })
        }
      }
      if (diagnostics !== undefined) {
        diagnostics.emit({
          stage: 'check',
          attempt: 2,
          batch: batchIndex,
          status:
            acceptedCount === batch.length
              ? 'accepted'
              : acceptedCount === 0
                ? 'rejected'
                : 'partial',
          blocks: batch.length,
          rejectedBlocks: batch.length - acceptedCount,
          durationMs: Date.now() - checkStartedAt,
        })
      }
    }
    if (acceptedNow.size > 0) {
      persistAccepted(
        file,
        cache,
        pending.map((failure) => failure.unit),
        acceptedNow,
      )
    }
    const units = pending.flatMap((failure) => {
      const accepted = acceptedNow.get(failure.unit.id)
      return accepted === undefined ? [] : [{ ...failure.unit, zh: accepted.zh }]
    })
    if (diagnostics !== undefined) {
      diagnostics.emit({
        stage: 'repair-done',
        attempt: 2,
        status:
          error === undefined
            ? remaining.length === 0
              ? 'ok'
              : 'partial'
            : isAborted(options.signal)
              ? 'cancelled'
              : 'failed',
        blocks: pending.length,
        translatedBlocks: acceptedNow.size,
        rejectedBlocks: remaining.length,
        durationMs: Date.now() - requestedAt,
        ...(error === undefined ? {} : { errorCode: error.code }),
      })
    }
    return {
      id: record.id,
      page: record.page,
      units,
      missingIds: remaining.map((failure) => failure.unit.id),
      cached: false,
      rejected: remaining.map((failure) => failure.summary),
      ...(error === undefined ? {} : { error }),
      ...(record.briefStatus === undefined ? {} : { briefStatus: record.briefStatus }),
    }
  })()
}

/**
 * Legacy `translate.inline` behavior, expressed as staged first pass plus one
 * targeted repair. It keeps returning only accepted units and missing ids, and
 * still surfaces a hard failure when no block could be accepted.
 */
export async function translateInlineUnits(
  vaultRoot: string,
  context: { id: string; title: string },
  page: number,
  requested: readonly InlineSourceUnit[],
  options: InlineTranslateDeps & { force?: boolean } = {},
): Promise<InlineTranslationResult> {
  // Legacy one-shot composition must return a settled result: it keeps the
  // old behavior (cached hits plus generated/repaired missing blocks) and is
  // not the deferred-partial protocol used by `translate.attempt` clients.
  const attemptOnce = () =>
    translateInlineAttempt(vaultRoot, context, page, requested, {
      ...options,
      deferPartial: false,
    })
  let attempt: InlineTranslationAttemptResult
  try {
    attempt = await attemptOnce()
  } catch (error) {
    if (
      isAborted(options.signal) ||
      (typeof error === 'object' && error !== null && timeoutErrors.has(error)) ||
      (isAppError(error) &&
        (error.message === abortError().message ||
          error.code === 'ERR_MODEL_UNAVAILABLE' ||
          error.code === 'ERR_MODEL_AUTH' ||
          error.code === 'ERR_MODEL_CONFIG'))
    ) {
      throw error
    }
    // Legacy inline retried the same batch once on non-timeout call/parse errors.
    attempt = await attemptOnce()
  }

  let units = attempt.units
  let missingIds = attempt.missingIds
  let cached = attempt.cached
  const skipped = attempt.skipped
  if (attempt.repairToken !== undefined) {
    const repaired = await repairInlineTranslation(attempt.repairToken, {
      vaultRoot,
      id: context.id,
      page,
      ...(options.model === undefined ? {} : { model: options.model }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.requestId === undefined ? {} : { requestId: options.requestId }),
      ...(options.diagnosticStartedAt === undefined
        ? {}
        : { diagnosticStartedAt: options.diagnosticStartedAt }),
    })
    if (repaired.units.length > 0) {
      const accepted = new Map<string, InlineTranslatedUnit>()
      for (const unit of attempt.units) accepted.set(unit.id, unit)
      for (const unit of repaired.units) accepted.set(unit.id, unit)
      const valid = validUnits(requested)
      units = valid.flatMap((unit) => {
        const item = accepted.get(unit.id)
        return item === undefined ? [] : [item]
      })
      missingIds = valid.filter((unit) => !accepted.has(unit.id)).map((unit) => unit.id)
      cached = false
    }
    if (units.length === 0) {
      if (repaired.error !== undefined) {
        throw appError(repaired.error.code as ErrorCode, repaired.error.message)
      }
      const checkIssue = repaired.rejected
        .flatMap((unit) => unit.issues)
        .find((issue) => issue.code !== 'missing_output')
      if (checkIssue !== undefined) {
        throw appError('ERR_MODEL_RESPONSE_INVALID', `译文未通过质量检查：${checkIssue.message}`)
      }
      throw appError('ERR_MODEL_RESPONSE_INVALID', '模型没有返回可用的译文')
    }
  }
  return {
    page,
    units,
    missingIds,
    cached,
    ...(skipped === undefined ? {} : { skipped }),
    ...(options.briefStatus === undefined ? {} : { briefStatus: options.briefStatus }),
  }
}
