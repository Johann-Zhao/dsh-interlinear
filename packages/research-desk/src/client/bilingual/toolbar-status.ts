/**
 * T03: one pure description of what the persistent translation toolbar says
 * and which controls are real for the current snapshot. "Busy" is derived from
 * actual in-flight work, never from counts alone, so a finished page with
 * missing blocks shows a retry action instead of an endless spinner.
 */
import type { BilingualPageStatus } from './mirror-page.js'

export type InlineToolbarTone = 'normal' | 'busy' | 'error' | 'muted'

export interface InlineToolbarModel {
  label: string
  tone: InlineToolbarTone
  /** Show a spinner/animation only while an actual request or extraction runs. */
  busy: boolean
  canStop: boolean
  canRetry: boolean
  retryLabel?: string
  canRedo: boolean
  /** Tooltip for the status; carries the concrete error when there is one. */
  detail?: string
}

export function inlineToolbarModel(status: BilingualPageStatus | undefined): InlineToolbarModel {
  if (status === undefined) {
    return {
      label: '正在准备右页…',
      tone: 'normal',
      busy: false,
      canStop: false,
      canRetry: false,
      canRedo: false,
    }
  }
  const { translated, pending, failed, total, state, refreshing, error } = status
  const remaining = pending + failed
  const inFlight = status.inFlight ?? (state === 'translating' || state === 'repairing' ? 1 : 0)
  const working = inFlight > 0
  const extracting = status.phase === 'extracting'
  const base = {
    canStop: false,
    canRetry: false,
    canRedo: false,
    ...(error === undefined ? {} : { detail: error }),
  }
  if (extracting) {
    return { ...base, label: '正在整理右页版式…', tone: 'busy', busy: true }
  }
  if (total === 0) {
    return { ...base, label: '本页没有可译正文（可能是扫描图片）', tone: 'muted', busy: false }
  }
  if (state === 'cancelled') {
    return {
      ...base,
      label:
        translated > 0
          ? `已停止 · 已保留 ${translated} 段${remaining > 0 ? ` · 还有 ${remaining} 段` : ''}`
          : `已停止 · 还有 ${remaining} 段`,
      tone: 'muted',
      busy: false,
      ...(remaining > 0
        ? { canRetry: true, retryLabel: `补译剩余 ${remaining} 段` }
        : { canRedo: true }),
    }
  }
  if (refreshing) {
    return {
      ...base,
      label: `正在重译本页 · 旧稿仍保留 ${translated}/${total} 段`,
      tone: 'busy',
      busy: working,
      canStop: working,
    }
  }
  if (working && state === 'repairing') {
    return {
      ...base,
      label: `正在核对 ${inFlight} 段 · 已通过 ${translated}/${total} 段`,
      tone: 'busy',
      busy: true,
      canStop: true,
    }
  }
  if (working) {
    return {
      ...base,
      label: `正在翻译 ${inFlight} 段 · 已完成 ${translated}/${total} 段`,
      tone: 'busy',
      busy: true,
      canStop: true,
    }
  }
  // `idle`/`empty` with a non-zero local total means the page already knows
  // its blocks, but the session snapshot has not synchronized its units yet
  // (for example while the page is still waiting for media/layout bounds).
  // Nothing has been attempted, so this is preparation — never "0/N translated".
  if (state === 'queued' || state === 'idle' || state === 'empty') {
    return {
      ...base,
      label: `正在准备翻译 · 共 ${total} 段`,
      tone: 'busy',
      busy: false,
    }
  }
  // A forced refresh can finish with every old block still displayed while
  // the refresh itself failed. Keep the old draft count but make the failure
  // explicit in the same place the user is looking.
  if (error !== undefined && pending === 0 && failed === 0 && translated === total) {
    return {
      ...base,
      label: `重译失败 · 已保留旧稿 ${translated}/${total} 段`,
      tone: 'error',
      busy: false,
      canRetry: true,
      retryLabel: '重试重译',
    }
  }
  if (state === 'complete') {
    return {
      ...base,
      label: `右页已译 ${translated}/${total} 段 · 可读中文版式`,
      tone: 'normal',
      busy: false,
      canRedo: true,
    }
  }
  if (remaining > 0) {
    if (translated === 0) {
      return {
        ...base,
        label: `翻译未完成 · 还有 ${remaining} 段`,
        tone: error === undefined ? 'normal' : 'error',
        busy: false,
        ...(state === 'waitingRetry' || state === 'paused'
          ? { canRetry: true, retryLabel: `补译剩余 ${remaining} 段` }
          : {}),
      }
    }
    if (state === 'paused') {
      return {
        ...base,
        label: `已暂停 · 已保留 ${translated} 段 · 还有 ${remaining} 段`,
        tone: 'muted',
        busy: false,
        canRetry: true,
        retryLabel: `补译剩余 ${remaining} 段`,
      }
    }
    return {
      ...base,
      label: `已保留 ${translated} 段 · 还有 ${remaining} 段`,
      tone: error === undefined && failed === 0 ? 'normal' : 'error',
      busy: false,
      ...(state === 'waitingRetry'
        ? { canRetry: true, retryLabel: `补译剩余 ${remaining} 段` }
        : {}),
    }
  }
  return {
    ...base,
    label: `右页已译 ${translated}/${total} 段 · 可读中文版式`,
    tone: error === undefined ? 'normal' : 'error',
    busy: false,
    ...(error === undefined ? { canRedo: true } : {}),
  }
}
