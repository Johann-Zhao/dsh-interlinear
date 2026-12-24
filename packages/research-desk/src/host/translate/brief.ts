/**
 * Per-paper translation brief and terminology ledger.
 *
 * One strong-model call reads a bounded excerpt of the parsed paper. The
 * result is schema-checked, grounded against the source text and cached by
 * source fingerprint + model + prompt version. Failure is non-fatal: callers
 * continue with a generic academic translation instead of blocking reading.
 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type {
  TranslationBrief,
  TranslationTerm,
  TranslationTermPolicy,
} from '../../shared/translate.js'
import { completeJson, type LlmTextPort } from '../llm/port.js'
import { TRANSLATION_BRIEF_PROMPT_VERSION, TRANSLATION_BRIEF_SYSTEM } from '../llm/prompts.js'
import { createVaultReader } from '../vault/reader.js'
import { termOccurs } from './checks.js'

const CACHE_VERSION = 1
const MAX_TERMS = 24
const BRIEF_SOURCE_CHARS = 24_000
const DEFAULT_TIMEOUT_MS = 60_000
const FAILED_BRIEF_COOLDOWN_MS = 5 * 60_000

interface StoredPaperBrief {
  version: typeof CACHE_VERSION
  promptVersion: typeof TRANSLATION_BRIEF_PROMPT_VERSION
  model: string
  sourceHash: string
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
}

const briefRuns = new Map<string, Promise<TranslationBrief | undefined>>()
const failedBriefUntil = new Map<string, number>()
const failedBriefScopeUntil = new Map<string, number>()

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex')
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

/** Versioned by model so two model routes can never share an in-flight/cache entry. */
function briefFile(vaultRoot: string, id: string, model: string): string {
  return path.join(
    briefDir(vaultRoot),
    `${digest(id).slice(0, 32)}-${digest(model).slice(0, 12)}-brief.json`,
  )
}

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
export function sanitizeTranslationBrief(
  value: unknown,
  fullSourceText: string,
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
    if (!termOccurs(fullSourceText, source)) continue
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
  expected: { model: string; sourceHash: string },
  fullSourceText: string,
): TranslationBrief | undefined {
  if (!existsSync(file)) return undefined
  try {
    const raw = asRecord(JSON.parse(readFileSync(file, 'utf8')))
    if (
      raw?.version !== CACHE_VERSION ||
      raw.promptVersion !== TRANSLATION_BRIEF_PROMPT_VERSION ||
      raw.model !== expected.model ||
      raw.sourceHash !== expected.sourceHash
    ) {
      return undefined
    }
    return sanitizeTranslationBrief(raw.brief, fullSourceText)
  } catch {
    return undefined
  }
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
  legacyFile: string,
  context: PaperBriefContext,
  fullText: string,
  excerpt: string,
  sourceHash: string,
  deps: PaperBriefDeps & { llm: LlmTextPort; model: string },
): Promise<TranslationBrief | undefined> {
  const cached =
    readCachedBrief(file, { model: deps.model, sourceHash }, fullText) ??
    readCachedBrief(legacyFile, { model: deps.model, sourceHash }, fullText)
  if (cached !== undefined) return cached
  const timeoutMs = Math.max(20, deps.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  try {
    const raw = await completeJson(
      deps.llm,
      {
        system: TRANSLATION_BRIEF_SYSTEM,
        user: `论文标题：${context.title}\n\n原文摘录：\n${excerpt}\n\n请只输出约定的 JSON 对象。`,
        model: deps.model,
        temperature: 0.1,
      },
      { signal: AbortSignal.timeout(timeoutMs), retries: 0 },
    )
    const brief = sanitizeTranslationBrief(raw, fullText)
    if (brief === undefined) return undefined
    writeBrief(file, {
      version: CACHE_VERSION,
      promptVersion: TRANSLATION_BRIEF_PROMPT_VERSION,
      model: deps.model,
      sourceHash,
      brief,
    })
    return brief
  } catch {
    // Missing/failed preparation must not block generic academic translation.
    return undefined
  }
}

/**
 * Load or create the brief for one paper. Concurrent pages share one call;
 * a model/transport failure yields undefined and is not cached as a brief.
 */
export async function preparePaperBrief(
  vaultRoot: string,
  context: PaperBriefContext,
  deps: PaperBriefDeps,
): Promise<TranslationBrief | undefined> {
  const llm = deps.llm
  if (llm === undefined) return undefined
  const model = deps.model ?? 'default'
  const file = briefFile(vaultRoot, context.id, model)
  const legacy = legacyBriefFile(vaultRoot, context.id)
  const runKey = `${file}\u0000${digest(context.title)}`
  const existing = briefRuns.get(runKey)
  if (existing !== undefined) return existing
  const scopeKey = `${path.resolve(vaultRoot)}\u0000${context.id}\u0000${model}`
  if ((failedBriefScopeUntil.get(scopeKey) ?? 0) > Date.now()) return undefined
  const run = (async (): Promise<TranslationBrief | undefined> => {
    let pages: Array<{ page: number; text: string }>
    try {
      pages = (await createVaultReader(vaultRoot).fullText?.(context.id)) ?? []
    } catch {
      return undefined
    }
    if (pages.length === 0) return undefined
    const fullText = pages.map((page) => page.text).join('\n')
    const excerpt = buildBriefExcerpt(pages)
    if (excerpt.trim().length === 0) return undefined
    const sourceHash = digest(`${context.title}\u0000${fullText}`)
    const failureKey = `${file}\u0000${model}\u0000${sourceHash}`
    if ((failedBriefUntil.get(failureKey) ?? 0) > Date.now()) return undefined
    try {
      const brief = await createBrief(file, legacy, context, fullText, excerpt, sourceHash, {
        ...deps,
        llm,
        model,
      })
      if (brief === undefined) {
        failedBriefUntil.set(failureKey, Date.now() + FAILED_BRIEF_COOLDOWN_MS)
        failedBriefScopeUntil.set(scopeKey, Date.now() + FAILED_BRIEF_COOLDOWN_MS)
      } else {
        failedBriefUntil.delete(failureKey)
        failedBriefScopeUntil.delete(scopeKey)
      }
      return brief
    } catch {
      failedBriefUntil.set(failureKey, Date.now() + FAILED_BRIEF_COOLDOWN_MS)
      failedBriefScopeUntil.set(scopeKey, Date.now() + FAILED_BRIEF_COOLDOWN_MS)
      return undefined
    }
  })()
  briefRuns.set(runKey, run)
  try {
    return await run
  } finally {
    if (briefRuns.get(runKey) === run) briefRuns.delete(runKey)
  }
}
