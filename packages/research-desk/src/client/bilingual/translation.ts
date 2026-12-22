/**
 * Pure client-side state and batching for progressive block translation.
 * Network IO is injected so ordering, partial responses, failures and retries
 * are testable without a real model.
 */
import type { InlineSourceUnit, InlineTranslationResult } from '../../shared/translate.js'

export interface PageTranslationState {
  /** Successful Chinese by block id. Never cleared by a failed retry. */
  zh: Readonly<Record<string, string>>
  /** Human-readable error by block id; only shown where no Chinese exists. */
  failed: Readonly<Record<string, string>>
}

export const EMPTY_TRANSLATION_STATE: PageTranslationState = { zh: {}, failed: {} }

export interface BatchOptions {
  maxChars?: number
  maxUnits?: number
}

/** Split in reading order into small visible increments for first paint. */
export function translationBatches(
  units: readonly InlineSourceUnit[],
  options: BatchOptions = {},
): InlineSourceUnit[][] {
  const maxChars = Math.max(120, options.maxChars ?? 1600)
  const maxUnits = Math.max(1, options.maxUnits ?? 6)
  const result: InlineSourceUnit[][] = []
  let batch: InlineSourceUnit[] = []
  let chars = 0
  for (const unit of units) {
    if (batch.length > 0 && (batch.length >= maxUnits || chars + unit.text.length > maxChars)) {
      result.push(batch)
      batch = []
      chars = 0
    }
    batch.push(unit)
    chars += unit.text.length
  }
  if (batch.length > 0) result.push(batch)
  return result
}

export function errorMessageOf(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim()
  if (typeof error === 'string' && error.trim()) return error.trim()
  return '翻译暂时失败，可以只重试未完成部分'
}

/**
 * Merge one response without ever deleting an earlier successful translation.
 * Missing ids only become failed when that block has no usable Chinese yet.
 */
export function applyTranslationResult(
  state: PageTranslationState,
  requestedIds: readonly string[],
  result: InlineTranslationResult,
): PageTranslationState {
  const zh = { ...state.zh }
  const failed = { ...state.failed }
  for (const id of requestedIds) delete failed[id]
  for (const unit of result.units) {
    const value = typeof unit.zh === 'string' ? unit.zh.trim() : ''
    if (value) {
      zh[unit.id] = value
      delete failed[unit.id]
    }
  }
  for (const id of result.missingIds) {
    if (zh[id] === undefined) failed[id] = '模型没有返回这一段的译文'
  }
  return { zh, failed }
}

export function applyTranslationFailure(
  state: PageTranslationState,
  requestedIds: readonly string[],
  message: string,
): PageTranslationState {
  const failed = { ...state.failed }
  for (const id of requestedIds) if (state.zh[id] === undefined) failed[id] = message
  return { zh: state.zh, failed }
}

/** Ids still worth requesting for this selection (cached/local zh skipped). */
export function unfinishedUnitIds(
  units: readonly InlineSourceUnit[],
  state: PageTranslationState,
): string[] {
  return units
    .filter((unit) => (state.zh[unit.id] ?? '').trim().length === 0)
    .map((unit) => unit.id)
}

export interface TranslateCallbacks {
  onChange(state: PageTranslationState): void
  /** True before starting the next batch stops the remaining unstarted work. */
  isCancelled?: () => boolean
  onError?: (message: string, ids: string[]) => void
}

/**
 * Sequentially request batches. Each completed batch publishes immediately;
 * a transport/model error stops this run but keeps everything already shown.
 */
export async function translateInBatches(
  units: readonly InlineSourceUnit[],
  request: (batch: InlineSourceUnit[]) => Promise<InlineTranslationResult>,
  initial: PageTranslationState,
  callbacks: TranslateCallbacks,
  options: BatchOptions = {},
): Promise<PageTranslationState> {
  let state = initial
  const work = translationBatches(units, options)
  for (let index = 0; index < work.length; index += 1) {
    if (callbacks.isCancelled?.() === true) break
    const batch = work[index]
    if (batch === undefined) continue
    const ids = batch.map((unit) => unit.id)
    try {
      const result = await request(batch)
      state = applyTranslationResult(state, ids, result)
      callbacks.onChange(state)
    } catch (error) {
      if (callbacks.isCancelled?.() === true) break
      const message = errorMessageOf(error)
      state = applyTranslationFailure(state, ids, message)
      callbacks.onChange(state)
      callbacks.onError?.(message, ids)
      break
    }
  }
  return state
}
