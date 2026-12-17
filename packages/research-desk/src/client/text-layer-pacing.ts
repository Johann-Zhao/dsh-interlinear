/**
 * Text-layer pacing for dense PDF pages.
 *
 * `page.getTextContent()` returns all items at once. When handed that object
 * directly, pdf.js' official TextLayer processes every item in one synchronous
 * task (measuring/positioning and attaching a span per item). Measured on real
 * papers this kept the renderer main thread busy for 1–2.6 s per page, freezing
 * clicks, hover and scrolling even though the canvas had already been painted
 * by the worker in ~30–60 ms.
 *
 * This module wraps the same TextContent in a ReadableStream that releases two
 * items per batch and yields to the event loop between batches. TextLayer still
 * owns all DOM geometry: selections, highlights and citation mapping are
 * unchanged. In live testing on 136/236/191-item pages, two-item batches kept
 * the renderer responsive (final run: only two 54/61 ms tasks over the 50 ms
 * observer threshold, vs. multi-second blocking before), while total wall time
 * stayed comparable.
 */

/** Items released to TextLayer per main-thread slice. */
export const TEXT_LAYER_BATCH_SIZE = 2

interface SchedulerLike {
  yield?: () => Promise<void>
}

/** Give input, paint and other page work a turn between text-layer slices. */
export async function yieldToMainThread(): Promise<void> {
  const scheduler = (globalThis as { scheduler?: SchedulerLike }).scheduler
  if (typeof scheduler?.yield === 'function') {
    try {
      await scheduler.yield()
      return
    } catch {
      // Fall back to a timer if scheduler.yield is unavailable in this context.
    }
  }
  await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 0))
}

export interface TextContentLike {
  items: unknown[]
  styles: Record<string, unknown>
  lang?: string | null
}

export interface TextLayerPacingOptions {
  batchSize?: number
  yield?: () => Promise<void>
}

/**
 * Turn a pdf.js TextContent into a ReadableStream of small slices. The stream
 * only advances when its consumer (the official TextLayer) reads again, and
 * always yields before releasing the next slice.
 */
export function pacedTextContentStream<T extends TextContentLike>(
  textContent: T,
  signal?: AbortSignal,
  options: TextLayerPacingOptions = {},
): ReadableStream<T> {
  const batchSize = Math.max(1, Math.floor(options.batchSize ?? TEXT_LAYER_BATCH_SIZE))
  const yieldNow = options.yield ?? yieldToMainThread
  const total = textContent.items.length
  let index = 0
  let cancelled = false
  const isAborted = (): boolean => signal?.aborted === true
  return new ReadableStream<T>({
    async pull(controller) {
      if (cancelled) return
      if (isAborted()) {
        controller.close()
        return
      }
      if (index > 0) {
        await yieldNow()
        if (cancelled) return
        if (isAborted()) {
          controller.close()
          return
        }
      }
      const items = textContent.items.slice(index, index + batchSize)
      index += items.length
      controller.enqueue({ ...textContent, items } as T)
      if (index >= total) controller.close()
    },
    cancel() {
      cancelled = true
    },
  })
}
