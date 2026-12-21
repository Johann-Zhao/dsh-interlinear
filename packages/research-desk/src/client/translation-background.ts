/**
 * Low-priority whole-paper translation warm-up.
 *
 * The Host already writes every translated page (including partial block
 * budgets) to the vault's translation cache. This client-side coordinator
 * simply feeds uncached pages in reading order while the reader is idle, one
 * bounded RPC at a time. It never blocks rendering and never writes notes.
 * On the next open, the Host summary supplies the completed pages, so this
 * coordinator issues zero model calls for them.
 */
import type { PaperTranslationSummary, TranslatedPage } from '../shared/translate.js'

export type BackgroundTranslationPhase = 'preparing' | 'translating' | 'paused' | 'done' | 'error'

export interface BackgroundTranslationStatus {
  paperId: string
  phase: BackgroundTranslationPhase
  totalPages: number
  completedPages: number
  currentPage?: number
  error?: string
}

export type BackgroundTranslationRpc = <T>(
  endpoint: string,
  payload: Record<string, unknown>,
) => Promise<T | undefined>

export interface WarmPaperTranslationsOptions {
  id: string
  pageCount: number
  rpc: BackgroundTranslationRpc
  signal: AbortSignal
  onProgress: (status: BackgroundTranslationStatus) => void
  /** Page currently being read; it gets translated first. */
  orderFrom?: number
  includeReferences?: boolean
  /** Blocks per Host batch. Smaller batches persist progress more often. */
  blockBudget?: number
  initialDelayMs?: number
  wait?: (ms: number, signal: AbortSignal) => Promise<void>
}

/** Current page first, then following pages, then the earlier pages. */
export function backgroundPageOrder(
  pageCount: number,
  orderFrom: number,
  cached: Iterable<number> = [],
): number[] {
  const total = Math.max(0, Math.floor(pageCount))
  if (total === 0) return []
  const ready = new Set(cached)
  const start = Math.min(total, Math.max(1, Math.floor(orderFrom) || 1))
  const order: number[] = []
  for (let page = start; page <= total; page += 1) {
    if (!ready.has(page)) order.push(page)
  }
  for (let page = 1; page < start; page += 1) {
    if (!ready.has(page)) order.push(page)
  }
  return order
}

/** Compact status text for the reader toolbar. */
export function formatBackgroundTranslationStatus(status: BackgroundTranslationStatus): string {
  const base = `译文缓存 ${status.completedPages}/${status.totalPages}`
  switch (status.phase) {
    case 'preparing':
      return `${base} · 正在读取`
    case 'translating':
      return `${base} · 后台翻译第 ${status.currentPage ?? '…'} 页`
    case 'paused':
      return `${base} · 稍后续译`
    case 'done':
      return `${base} · 已完成`
    case 'error':
      return `${base} · 后台翻译中断`
  }
}

function abortableWait(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve()
  return new Promise<void>((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    signal.addEventListener('abort', finish, { once: true })
  })
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Translate every not-yet-cached page in priority order. Each RPC persists
 * its successful blocks on the Host; stopping halfway therefore keeps all
 * completed batches and the next call resumes only the missing ones.
 */
export async function warmPaperTranslations(options: WarmPaperTranslationsOptions): Promise<void> {
  const { id, rpc, signal, onProgress } = options
  const totalPages = Math.max(0, Math.floor(options.pageCount))
  const completed = new Set<number>()
  let currentPage: number | undefined
  const emit = (phase: BackgroundTranslationPhase, extra: { error?: string } = {}): void => {
    if (signal.aborted) return
    onProgress({
      paperId: id,
      phase,
      totalPages,
      completedPages: completed.size,
      ...(currentPage === undefined ? {} : { currentPage }),
      ...(extra.error === undefined ? {} : { error: extra.error }),
    })
  }
  emit('preparing')
  if (totalPages === 0) {
    emit('done')
    return
  }
  const wait = options.wait ?? abortableWait
  await wait(Math.max(0, options.initialDelayMs ?? 0), signal)
  if (signal.aborted) return
  try {
    const summary = await rpc<PaperTranslationSummary>('translate.get', {
      id,
      includeReferences: options.includeReferences === true,
    })
    if (signal.aborted) return
    if (summary === undefined) throw new Error('Host 未返回译文缓存状态')
    for (const page of summary.cachedPages) {
      if (Number.isInteger(page) && page >= 1 && page <= totalPages) completed.add(page)
    }
    emit('preparing')
    const order = backgroundPageOrder(totalPages, options.orderFrom ?? 1, completed)
    const blockBudget = Math.max(1, Math.floor(options.blockBudget ?? 8))
    for (const pageNumber of order) {
      if (signal.aborted) return
      currentPage = pageNumber
      let previousMissing: number | undefined
      for (;;) {
        emit('translating')
        const result = await rpc<TranslatedPage>('translate.page', {
          id,
          page: pageNumber,
          includeReferences: options.includeReferences === true,
          blockBudget,
        })
        if (signal.aborted) return
        if (result === undefined) throw new Error(`Host 无响应（第 ${pageNumber} 页）`)
        const missing = result.missingBlockIds?.length ?? 0
        // Structured pages may finish no whole parent block in the first small
        // batch yet still have translated units; progress is measured in units.
        const remaining = result.missingUnitIds?.length ?? missing
        const progressed =
          result.blocks.length > 0 ||
          (result.units?.some((unit) => (unit.zh ?? '').trim() !== '') ?? false)
        if (remaining === 0) {
          completed.add(pageNumber)
          break
        }
        // Stop on a failed batch instead of hammering the model with the same
        // blocks. Completed batches are already durable and resume next time.
        if (!progressed || (previousMissing !== undefined && remaining >= previousMissing)) {
          throw new Error(`第 ${pageNumber} 页还有 ${missing} 段待译，请稍后重试`)
        }
        previousMissing = remaining
      }
      emit('translating')
    }
    currentPage = undefined
    emit('done')
  } catch (error) {
    if (signal.aborted) return
    emit('error', { error: errorMessage(error) })
    throw error
  }
}
