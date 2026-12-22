/**
 * Host side of block translation for the bilingual mirror: plain text in,
 * plain text out. Geometry, fonts, boxes and layout never enter this module.
 *
 * Each paper page owns one small cache file. Independent pages therefore
 * translate concurrently, while requests touching the same page serialize and
 * merge their successful blocks without overwriting each other. A request's
 * `force` flag is an operation option only; the Host stores no sticky token.
 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { appError } from '../../shared/errors.js'
import type {
  InlineSourceUnit,
  InlineTranslatedUnit,
  InlineTranslationResult,
} from '../../shared/translate.js'
import { completeJson, type LlmTextPort } from '../llm/port.js'
import { PAPER_INLINE_PROMPT_VERSION, PAPER_INLINE_SYSTEM } from '../llm/prompts.js'

const MAX_BATCH_CHARS = 3200
const MAX_BATCH_UNITS = 28
const CALL_TIMEOUT_MS = 60_000
const CACHE_VERSION = 2

interface CacheEntry {
  sourceHash: string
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
  timeoutMs?: number
  maxBatchChars?: number
  maxBatchUnits?: number
}

/** Keyed by the page cache file, so a slow page never queues another page. */
const running = new Map<string, Promise<unknown>>()

function sourceHash(text: string): string {
  return createHash('sha256').update(text.normalize('NFKC')).digest('hex')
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
        typeof (entry as CacheEntry).zh === 'string' &&
        (entry as CacheEntry).zh.trim().length > 0
      ) {
        entries[unitId] = {
          sourceHash: (entry as CacheEntry).sourceHash,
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

function promptBatch(input: { title: string; page: number; units: readonly InlineSourceUnit[] }): {
  system: string
  user: string
} {
  const body = input.units.map((unit, index) => `[[b${index + 1}]] ${unit.text}`).join('\n\n')
  return {
    system: PAPER_INLINE_SYSTEM,
    user: `论文标题：${input.title}\n页码：${input.page}\n\n${body}\n\n只输出 JSON 对象。`,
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

/**
 * Translate requested units, reusing only entries whose complete source text
 * still hashes to the same value. Successful blocks from a partial/failed call
 * are written before returning; the caller can retry only missing ids.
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
        if (!options.force && entry !== undefined && entry.sourceHash === sourceHash(unit.text)) {
          result.set(unit.id, { ...unit, zh: entry.zh })
        } else {
          missing.push(unit)
        }
      }
      const cached = result.size > 0
      const translatedNow = new Map<string, string>()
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
            for (let attempt = 0; attempt < 2 && pending.length > 0 && !stop; attempt += 1) {
              const proposal = promptBatch({ title: context.title, page, units: pending })
              const signal = AbortSignal.timeout(timeoutMs)
              try {
                const parsed = parseResponse(
                  await completeJson(
                    options.llm,
                    {
                      system: proposal.system,
                      user: proposal.user,
                      temperature: 0.2,
                      ...(options.model === undefined ? {} : { model: options.model }),
                    },
                    { signal, retries: 0 },
                  ),
                  pending.length,
                )
                for (const [index, zh] of parsed) {
                  const unit = pending[index - 1]
                  if (unit !== undefined) translatedNow.set(unit.id, zh)
                }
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
          const zh = translatedNow.get(unit.id)
          if (zh !== undefined) nextEntries[unit.id] = { sourceHash: sourceHash(unit.text), zh }
        }
        writeCache(file, { ...cache, entries: nextEntries })
      }
      for (const unit of units) {
        const zh = translatedNow.get(unit.id)
        if (zh !== undefined && !result.has(unit.id)) result.set(unit.id, { ...unit, zh })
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
