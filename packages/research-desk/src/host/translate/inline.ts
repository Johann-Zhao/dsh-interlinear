/**
 * Host side of quality-gated block translation for the bilingual mirror:
 * plain text in, plain text out. Geometry, fonts, boxes and layout never enter
 * this module.
 *
 * Each page owns one versioned cache file. Independent pages may run at once;
 * requests touching the same page serialize and merge successful blocks.
 * Only blocks that pass deterministic checks are written as accepted output.
 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { appError } from '../../shared/errors.js'
import type {
  InlineSourceUnit,
  InlineTranslatedUnit,
  InlineTranslationContext,
  InlineTranslationResult,
  TranslationBrief,
} from '../../shared/translate.js'
import { completeJson, type LlmTextPort } from '../llm/port.js'
import {
  buildInlineUserPrompt,
  PAPER_INLINE_PROMPT_VERSION,
  PAPER_INLINE_SYSTEM,
} from '../llm/prompts.js'
import {
  type BlockQualityReport,
  inspectTranslation,
  type RepairTarget,
  relevantTerms,
  repairInstructions,
  termDependency,
} from './checks.js'

const MAX_BATCH_CHARS = 3200
const MAX_BATCH_UNITS = 28
const CALL_TIMEOUT_MS = 60_000
const CACHE_VERSION = 3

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
  entries: Record<string, CacheEntry>
}

export interface InlineTranslateDeps {
  llm?: LlmTextPort
  model?: string
  brief?: TranslationBrief
  context?: InlineTranslationContext
  timeoutMs?: number
  maxBatchChars?: number
  maxBatchUnits?: number
}

/** Keyed by the page cache file, so a slow page never queues another page. */
const running = new Map<string, Promise<unknown>>()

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

function cachePath(vaultRoot: string, id: string, page: number): string {
  return path.join(
    vaultRoot,
    'Research',
    '.research-desk',
    'translations',
    PAPER_INLINE_PROMPT_VERSION,
    `${createHash('sha256').update(id).digest('hex').slice(0, 32)}-p${page}.json`,
  )
}

function readCache(file: string, id: string, page: number): InlineCacheFile {
  const empty: InlineCacheFile = {
    version: CACHE_VERSION,
    id,
    promptVersion: PAPER_INLINE_PROMPT_VERSION,
    page,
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
  return appError(
    'ERR_MODEL_TIMEOUT',
    `翻译模型超过 ${Math.max(1, Math.round(timeoutMs / 1000))} 秒没有完成，已返回成功的段落`,
  )
}

function reportError(targets: readonly RepairTarget[]) {
  const first = targets[0]
  const message = first?.report.issues[0]?.message ?? '译文没有通过质量检查'
  return appError('ERR_MODEL_RESPONSE_INVALID', `译文未通过质量检查：${message}`)
}

/**
 * Translate requested units, reusing accepted entries whose source and quality
 * dependency still match. Successful blocks from a partial/failed call are
 * persisted before returning; callers can retry only missing ids.
 */
export async function translateInlineUnits(
  vaultRoot: string,
  context: { id: string; title: string },
  page: number,
  requested: readonly InlineSourceUnit[],
  options: InlineTranslateDeps & { force?: boolean } = {},
): Promise<InlineTranslationResult> {
  const units = requested.filter(
    (unit) =>
      typeof unit.id === 'string' &&
      unit.id.length > 0 &&
      unit.id.length <= 160 &&
      typeof unit.text === 'string' &&
      unit.text.trim().length > 0,
  )
  if (units.length === 0) {
    return { page, units: [], missingIds: [], cached: true, skipped: 'empty' }
  }
  const file = cachePath(vaultRoot, context.id, page)
  const key = file
  const previous = running.get(key)
  const task = (previous === undefined ? Promise.resolve() : previous.catch(() => undefined)).then(
    async (): Promise<InlineTranslationResult> => {
      const cache = readCache(file, context.id, page)
      const pageEntries = cache.entries
      const result = new Map<string, InlineTranslatedUnit>()
      const missing: InlineSourceUnit[] = []
      for (const unit of units) {
        const entry = pageEntries[unit.id]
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
      const translatedNow = new Map<string, { zh: string; qualityKey: string }>()
      let lastError: unknown
      if (missing.length > 0) {
        if (options.llm === undefined) {
          if (result.size === 0) {
            throw appError('ERR_MODEL_UNAVAILABLE', '翻译模型尚不可用，请稍后重试')
          }
        } else {
          const maxChars = Math.max(400, options.maxBatchChars ?? MAX_BATCH_CHARS)
          const maxUnits = Math.max(1, options.maxBatchUnits ?? MAX_BATCH_UNITS)
          const batches: InlineSourceUnit[][] = []
          let batch: InlineSourceUnit[] = []
          let chars = 0
          for (const unit of missing) {
            if (
              batch.length > 0 &&
              (batch.length >= maxUnits || chars + unit.text.length > maxChars)
            ) {
              batches.push(batch)
              batch = []
              chars = 0
            }
            batch.push(unit)
            chars += unit.text.length
          }
          if (batch.length > 0) batches.push(batch)
          const timeoutMs = Math.max(20, options.timeoutMs ?? CALL_TIMEOUT_MS)
          let stop = false
          for (const group of batches) {
            let pending = group
            let failedReports: RepairTarget[] = []
            for (let attempt = 0; attempt < 2 && pending.length > 0 && !stop; attempt += 1) {
              const repair =
                failedReports.length === 0 ? undefined : repairInstructions(failedReports)
              const proposal = promptBatch(
                {
                  title: context.title,
                  page,
                  units: pending,
                  ...(options.brief === undefined ? {} : { brief: options.brief }),
                  ...(options.context === undefined ? {} : { context: options.context }),
                },
                repair,
              )
              const signal = AbortSignal.timeout(timeoutMs)
              try {
                const parsed = parseResponse(
                  await completeJson(
                    options.llm,
                    {
                      system: proposal.system,
                      user: proposal.user,
                      temperature: 0.1,
                      ...(options.model === undefined ? {} : { model: options.model }),
                    },
                    { signal, retries: 0 },
                  ),
                  pending.length,
                )
                const nextReports: RepairTarget[] = []
                for (const [index, zh] of parsed) {
                  const unit = pending[index - 1]
                  if (unit === undefined) continue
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
                  } else {
                    nextReports.push({ id: unit.id, source: unit.text, translation: zh, report })
                  }
                }
                failedReports = nextReports
                lastError = nextReports.length > 0 ? reportError(nextReports) : undefined
              } catch (error) {
                lastError = error
                if (signal.aborted) {
                  lastError = timeoutError(timeoutMs)
                  stop = true
                }
              }
              pending = pending.filter((unit) => !translatedNow.has(unit.id))
              if (signal.aborted) stop = true
            }
            if (stop) break
          }
        }
      }
      if (translatedNow.size > 0) {
        const nextEntries = { ...pageEntries }
        for (const unit of units) {
          const accepted = translatedNow.get(unit.id)
          if (accepted !== undefined) {
            nextEntries[unit.id] = {
              sourceHash: sourceHash(unit.text),
              qualityKey: accepted.qualityKey,
              zh: accepted.zh,
            }
          }
        }
        writeCache(file, { ...cache, entries: nextEntries })
      }
      for (const unit of units) {
        const accepted = translatedNow.get(unit.id)
        if (accepted !== undefined && !result.has(unit.id)) {
          result.set(unit.id, { ...unit, zh: accepted.zh })
        }
      }
      const missingIds = units.filter((unit) => !result.has(unit.id)).map((unit) => unit.id)
      if (result.size === 0 && lastError !== undefined) throw lastError
      if (result.size === 0 && missingIds.length > 0) {
        throw appError('ERR_MODEL_RESPONSE_INVALID', '模型没有返回可用的译文')
      }
      return {
        page,
        units: units.flatMap((unit) => {
          const item = result.get(unit.id)
          return item === undefined ? [] : [item]
        }),
        missingIds,
        cached: cached && translatedNow.size === 0,
      }
    },
  )
  running.set(key, task)
  try {
    return await task
  } finally {
    if (running.get(key) === task) running.delete(key)
  }
}
