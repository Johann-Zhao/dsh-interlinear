/**
 * Selection translation with the same professional rules, scoped terms and
 * deterministic checks as page translation. It keeps the legacy plain-text
 * return shape because the selection popover renders plain Chinese.
 */
import { createHash } from 'node:crypto'
import { isDiagnosticRequestId, newDiagnosticRequestId } from '../../shared/diagnostics.js'
import { appError, isAppError } from '../../shared/errors.js'
import type { LexiconEntry } from '../../shared/lexicon.js'
import type {
  TranslationBrief,
  TranslationBriefStatus,
  TranslationTerm,
} from '../../shared/translate.js'
import { SELECTION_TRANSLATE_TIMEOUT_MS } from '../../shared/translate.js'
import { glossaryEntriesFor, glossaryVersion } from '../content/phm-glossary.js'
import { diag, diagnosticsEnabled } from '../diagnostics.js'
import type { LlmTextPort, LlmTextRequest } from '../llm/port.js'
import {
  buildTranslateUserPrompt,
  TRANSLATE_PROMPT_VERSION,
  TRANSLATE_SYSTEM,
} from '../llm/prompts.js'
import {
  type BlockQualityReport,
  inspectTranslation,
  type QualityIssue,
  relevantTerms,
  repairInstructions,
} from './checks.js'
import { completeSharedModelCall, sharedModelKey } from './inflight-model.js'

export interface TranslationCache {
  get(key: string): string | undefined
  set(key: string, value: string): void
}

export interface TranslateDeps {
  llm: LlmTextPort
  cache?: TranslationCache
  /** Optional explicit glossary; only entries matching the text are applied. */
  glossary?: readonly LexiconEntry[]
  /** Source-grounded per-paper brief/ledger. */
  brief?: TranslationBrief
  /** DocumentRef.contentKey of the paper PDF the selection was read from (D04). */
  sourceIdentity?: string
  /** Paper scope for in-flight coalescing only; never changes the cache recipe. */
  scopeId?: string
  model?: string
  /** Max characters per model call (default 1200). */
  chunkChars?: number
  /** Random id correlating opt-in timing diagnostics (never part of any key). */
  requestId?: string
  /** Connection cancellation (client aborted the request or left/closes). */
  signal?: AbortSignal
  /** Overall deadline for all model calls of this selection (default 60s). */
  timeoutMs?: number
}

export interface TranslateInput {
  text: string
  /** Already-local source context; never translated as part of this selection. */
  context?: string
}

export interface TranslateResult {
  translation: string
  cached: boolean
  termsUsed: string[]
  glossaryViolations: string[]
  warnings?: string[]
  qualityIssues?: QualityIssue[]
  chunks: number
  promptVersion: string
  /** T07: set by the Host gateway; cached selections keep their original recipe. */
  briefStatus?: TranslationBriefStatus
}

export interface ModelDeadlineOptions<T> {
  parent?: AbortSignal
  timeoutMs: number
  timeoutMessage: string
  cancelMessage: string
  run: (signal: AbortSignal) => Promise<T>
}

/**
 * One overall deadline plus parent cancellation for a bounded model call
 * sequence. The signal is forwarded to the adapter, and racing the abort
 * promise also settles promptly when an adapter ignores the signal.
 */
export async function runWithModelDeadline<T>(options: ModelDeadlineOptions<T>): Promise<T> {
  const parent = options.parent
  const parentAborted = (): boolean => parent?.aborted === true
  if (parentAborted()) throw appError('ERR_MODEL_TIMEOUT', options.cancelMessage)
  const controller = new AbortController()
  let expired = false
  let rejectAborted: ((reason: unknown) => void) | undefined
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAborted = reject
  })
  const interrupt = (message: string): void => {
    rejectAborted?.(appError('ERR_MODEL_TIMEOUT', message))
    if (!controller.signal.aborted) controller.abort()
  }
  const onParentAbort = (): void => interrupt(options.cancelMessage)
  parent?.addEventListener('abort', onParentAbort, { once: true })
  const timeoutMs = Math.max(20, options.timeoutMs)
  const timer = setTimeout(() => {
    expired = true
    interrupt(options.timeoutMessage)
  }, timeoutMs)
  try {
    return await Promise.race([options.run(controller.signal), aborted])
  } catch (error) {
    if (expired) throw appError('ERR_MODEL_TIMEOUT', options.timeoutMessage)
    if (parentAborted()) throw appError('ERR_MODEL_TIMEOUT', options.cancelMessage)
    throw error
  } finally {
    clearTimeout(timer)
    parent?.removeEventListener('abort', onParentAbort)
  }
}

function legacyTerms(
  text: string,
  glossary: readonly LexiconEntry[] | undefined,
): TranslationTerm[] {
  if (glossary === undefined || glossary.length === 0) return []
  return glossaryEntriesFor(text, glossary).map((entry) => ({
    source: entry.term,
    target: entry.zh,
    policy: 'strict' as const,
  }))
}

interface SelectionDiagnostic {
  requestId: string
  emit: (data: Record<string, unknown>) => void
}

/** Opt-in timing correlation; disabled -> undefined and no clock/random work. */
function beginSelectionDiagnostic(candidate: unknown): SelectionDiagnostic | undefined {
  if (!diagnosticsEnabled()) return undefined
  const requestId = isDiagnosticRequestId(candidate) ? candidate : newDiagnosticRequestId()
  const origin = Date.now()
  return {
    requestId,
    emit: (data) => {
      diag('selection-attempt', {
        requestId,
        elapsedMs: Date.now() - origin,
        ...data,
      })
    },
  }
}

export function translationCacheKey(
  text: string,
  context: string | undefined,
  glossary: readonly LexiconEntry[],
  options: { model?: string; brief?: TranslationBrief; sourceIdentity?: string } = {},
): string {
  const glossaryFingerprint = createHash('sha1').update(JSON.stringify(glossary)).digest('hex')
  const digest = createHash('sha1')
    .update(
      [
        TRANSLATE_PROMPT_VERSION,
        glossaryVersion(glossary),
        glossaryFingerprint,
        options.model ?? '',
        options.sourceIdentity ?? '',
        options.brief === undefined ? '' : JSON.stringify(options.brief),
        context ?? '',
        text,
      ]
        .map((part) => part.replace(/\r\n/g, '\n').trim())
        .join('\u0000'),
    )
    .digest('hex')
  return `translate:${digest}`
}

/**
 * T07: identity of one selection recipe for in-flight provider coalescing.
 * The exact prompt (text, context, terms, repair instructions) is hashed with
 * this scope by sharedModelKey. paper/scopeId and document identity are both
 * explicit so different papers/documents can never share a call.
 */
function selectionModelScope(deps: TranslateDeps, context: string | undefined): string {
  return JSON.stringify([
    'selection',
    deps.scopeId ?? '',
    deps.sourceIdentity ?? '',
    deps.model ?? '',
    TRANSLATE_PROMPT_VERSION,
    glossaryVersion(deps.glossary ?? []),
    deps.glossary ?? [],
    deps.brief ?? null,
    context ?? '',
  ])
}

/** Split into sentence-packed chunks no longer than `maxChars`. */
export function splitSentences(text: string, maxChars: number): string[] {
  const sentences = text
    .replace(/\r\n/g, '\n')
    .trim()
    .split(/(?<=[.!?。！？；;])\s+/)
    .filter((sentence) => sentence.trim().length > 0)
  const chunks: string[] = []
  let current = ''
  for (const sentence of sentences) {
    if (sentence.length > maxChars) {
      if (current.length > 0) {
        chunks.push(current)
        current = ''
      }
      for (let offset = 0; offset < sentence.length; offset += maxChars) {
        chunks.push(sentence.slice(offset, offset + maxChars))
      }
      continue
    }
    if (current.length + sentence.length + 1 > maxChars && current.length > 0) {
      chunks.push(current)
      current = sentence
    } else {
      current = current.length === 0 ? sentence : `${current} ${sentence}`
    }
  }
  if (current.length > 0) chunks.push(current)
  return chunks
}

async function translateChunk(
  deps: TranslateDeps,
  chunk: string,
  terms: readonly TranslationTerm[],
  context: string | undefined,
  diagnostics: SelectionDiagnostic | undefined,
  chunkIndex: number,
  signal: AbortSignal,
  scopeKey: string,
): Promise<{ zh: string; report: BlockQualityReport; attempts: number }> {
  const legacy = (terms ?? [])
    .filter((term) => term.policy === 'strict')
    .map((term) => ({ term: term.source, zh: term.target ?? '' }))
  const request = {
    system: TRANSLATE_SYSTEM,
    user: buildTranslateUserPrompt({
      text: chunk,
      glossary: legacy,
      terms,
      ...(deps.brief === undefined ? {} : { brief: deps.brief }),
      ...(context === undefined ? {} : { context }),
    }),
    ...(deps.model === undefined ? {} : { model: deps.model }),
  }
  const callModel = async (input: LlmTextRequest, attempt: 1 | 2): Promise<string> => {
    if (signal.aborted) throw appError('ERR_MODEL_TIMEOUT', '翻译请求已取消')
    if (diagnostics === undefined) {
      const text = await completeSharedModelCall({
        key: sharedModelKey(scopeKey, input),
        llm: deps.llm,
        request: input,
        signal,
        cancelError: () => appError('ERR_MODEL_TIMEOUT', '翻译请求已取消'),
      })
      if (signal.aborted) throw appError('ERR_MODEL_TIMEOUT', '翻译请求已取消')
      return text
    }
    const meta = { attempt, batch: chunkIndex, blocks: 1, chars: chunk.length }
    diagnostics.emit({ stage: 'model-start', ...meta })
    const modelStartedAt = Date.now()
    let sawDelta = false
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
      const text = await completeSharedModelCall({
        key: sharedModelKey(scopeKey, input),
        llm: deps.llm,
        request: { ...input, onFirstDelta },
        signal,
        cancelError: () => appError('ERR_MODEL_TIMEOUT', '翻译请求已取消'),
      })
      if (signal.aborted) throw appError('ERR_MODEL_TIMEOUT', '翻译请求已取消')
      diagnostics.emit({
        stage: 'model-complete',
        ...meta,
        status: 'ok',
        chars: text.length,
        durationMs: Date.now() - modelStartedAt,
      })
      return text
    } catch (error) {
      diagnostics.emit({
        stage: 'model-complete',
        ...meta,
        status: 'failed',
        errorCode: isAppError(error) ? error.code : 'ERR_INTERNAL',
        durationMs: Date.now() - modelStartedAt,
      })
      throw error
    }
  }
  const first = (await callModel(request, 1)).trim()
  const firstCheckStartedAt = diagnostics === undefined ? 0 : Date.now()
  const firstReport = inspectTranslation(chunk, first, terms, 'body')
  diagnostics?.emit({
    stage: 'check',
    attempt: 1,
    batch: chunkIndex,
    status: firstReport.ok ? 'accepted' : 'rejected',
    blocks: 1,
    rejectedBlocks: firstReport.ok ? 0 : 1,
    durationMs: Date.now() - firstCheckStartedAt,
  })
  if (firstReport.ok) return { zh: first, report: firstReport, attempts: 1 }
  // One targeted repair only. No fixed draft→rewrite pipeline and no loop.
  const repair = repairInstructions([
    { id: 'selection', source: chunk, translation: first, report: firstReport },
  ])
  const second = (
    await callModel(
      {
        ...request,
        user: buildTranslateUserPrompt({
          text: chunk,
          glossary: legacy,
          terms,
          ...(deps.brief === undefined ? {} : { brief: deps.brief }),
          ...(context === undefined ? {} : { context }),
          repair,
        }),
      },
      2,
    )
  ).trim()
  const secondCheckStartedAt = diagnostics === undefined ? 0 : Date.now()
  const secondReport = inspectTranslation(chunk, second, terms, 'body')
  diagnostics?.emit({
    stage: 'check',
    attempt: 2,
    batch: chunkIndex,
    status: secondReport.ok ? 'accepted' : 'rejected',
    blocks: 1,
    rejectedBlocks: secondReport.ok ? 0 : 1,
    durationMs: Date.now() - secondCheckStartedAt,
  })
  return secondReport.issues.length <= firstReport.issues.length
    ? { zh: second, report: secondReport, attempts: 2 }
    : { zh: first, report: firstReport, attempts: 2 }
}

/**
 * Translate one selection. Cached entries contain only accepted translations;
 * a block still violating a hard check after its one repair is returned with
 * explicit issues for the popover but is never cached as accepted.
 */
export async function translateSelection(
  deps: TranslateDeps,
  input: TranslateInput,
): Promise<TranslateResult> {
  const text = input.text.replace(/\r\n/g, '\n').trim()
  if (text.length === 0) throw appError('ERR_VALIDATION', '没有选中任何文字')
  const diagnostics = beginSelectionDiagnostic(deps.requestId)
  const explicitGlossary = deps.glossary ?? []
  const combined: TranslationTerm[] = [
    ...legacyTerms(text, explicitGlossary),
    ...relevantTerms(text, deps.brief?.terms),
  ]
  const seenTerms = new Set<string>()
  const terms = combined.filter((term) => {
    const key = `${term.source.toLowerCase()}\u0000${term.policy}\u0000${term.target ?? ''}`
    if (seenTerms.has(key)) return false
    seenTerms.add(key)
    return true
  })
  const relevant = relevantTerms(text, terms)
  const key = translationCacheKey(text, input.context, explicitGlossary, {
    ...(deps.model === undefined ? {} : { model: deps.model }),
    ...(deps.brief === undefined ? {} : { brief: deps.brief }),
    ...(deps.sourceIdentity === undefined ? {} : { sourceIdentity: deps.sourceIdentity }),
  })
  const scopeKey = selectionModelScope(deps, input.context)

  const cacheStartedAt = diagnostics === undefined ? 0 : Date.now()
  const hit = deps.cache?.get(key)
  if (hit !== undefined) {
    diagnostics?.emit({
      stage: 'cache',
      status: 'hit',
      cacheHit: true,
      chars: text.length,
      durationMs: Date.now() - cacheStartedAt,
    })
    return {
      translation: hit,
      cached: true,
      termsUsed: relevant.map((entry) => entry.source),
      glossaryViolations: [],
      warnings: [],
      qualityIssues: [],
      chunks: 0,
      promptVersion: TRANSLATE_PROMPT_VERSION,
    }
  }
  diagnostics?.emit({
    stage: 'cache',
    status: 'miss',
    cacheHit: false,
    chars: text.length,
    durationMs: Date.now() - cacheStartedAt,
  })

  const chunks = splitSentences(text, deps.chunkChars ?? 1200)
  const translated: string[] = []
  const issues: QualityIssue[] = []
  const warnings: string[] = []
  let chunkIndex = 0
  const timeoutMs = Math.max(20, deps.timeoutMs ?? SELECTION_TRANSLATE_TIMEOUT_MS)
  await runWithModelDeadline({
    ...(deps.signal === undefined ? {} : { parent: deps.signal }),
    timeoutMs,
    timeoutMessage: `翻译选中文字超过 ${Math.max(1, Math.round(timeoutMs / 1000))} 秒没有完成，请重试`,
    cancelMessage: '翻译请求已取消',
    run: async (signal) => {
      for (const chunk of chunks) {
        chunkIndex += 1
        const result = await translateChunk(
          deps,
          chunk,
          terms,
          input.context,
          diagnostics,
          chunkIndex,
          signal,
          scopeKey,
        )
        translated.push(result.zh)
        issues.push(...result.report.issues)
        warnings.push(...result.report.warnings)
      }
    },
  })
  const accepted = issues.length === 0
  const translation = translated.join('')
  if (accepted) deps.cache?.set(key, translation)
  return {
    translation,
    cached: false,
    termsUsed: relevant.map((entry) => entry.source),
    glossaryViolations: [
      ...new Set(
        issues
          .filter((issue) => issue.code === 'missing_strict_term')
          .flatMap((issue) => (issue.term === undefined ? [] : [issue.term])),
      ),
    ],
    warnings: [...new Set(warnings)],
    qualityIssues: issues,
    chunks: chunks.length,
    promptVersion: TRANSLATE_PROMPT_VERSION,
  }
}

/** In-memory cache used by the Host process; replaced by a disk cache in M4. */
export function createMemoryCache(): TranslationCache {
  const store = new Map<string, string>()
  return {
    get: (key) => store.get(key),
    set: (key, value) => {
      store.set(key, value)
    },
  }
}
