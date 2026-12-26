/**
 * T03: one pure description of what the persistent translation toolbar says
 * and which controls are real for the current snapshot. "Busy" is derived from
 * actual in-flight work, never from counts alone, so a finished page with
 * missing blocks shows a retry action instead of an endless spinner.
 */

import type { InlineTranslationWaitingPhase } from '../../shared/translate.js'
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

export type InlineTranslationErrorClass = 'retryable' | 'unavailable' | 'configuration'

const CONFIGURATION_CODE_PATTERN =
  /(?:AUTH|CONFIG|CREDENTIAL|PERMISSION|FORBIDDEN|API_?KEY|UNAUTHORIZED|ACCESS_DENIED|ACCOUNT|DISABLED|(?:^|_)KEY(?:_|$))/i

/**
 * T09b: only well-known model/config/auth codes are treated as non-retryable.
 * Missing or unknown codes stay retryable, preserving T03 behavior for old
 * snapshots and transient timeouts/format/internal failures.
 */
export function classifyInlineTranslationError(
  code: string | undefined,
): InlineTranslationErrorClass {
  if (typeof code !== 'string') return 'retryable'
  const normalized = code.trim().toUpperCase()
  if (normalized.length === 0) return 'retryable'
  if (normalized === 'ERR_MODEL_UNAVAILABLE') return 'unavailable'
  if (CONFIGURATION_CODE_PATTERN.test(normalized)) return 'configuration'
  return 'retryable'
}

const UNAVAILABLE_NOTICE = {
  label: '翻译模型不可用 · 请检查账号或模型配置后重开',
  detail: '翻译模型暂不可用，请检查账号登录、模型与接口配置后重开本页；也可稍后重试。',
} as const

const CONFIGURATION_NOTICE = {
  label: '翻译模型鉴权或配置有误 · 请检查账号与模型后重开',
  detail: '模型鉴权或配置有误，请检查账号权限、模型与接口配置后重开本页；也可稍后重试。',
} as const

/** Safe fixed copy for non-retryable model errors; also used by selection UI. */
export function fixedTranslationErrorNotice(
  code: string | undefined,
): { label: string; detail: string } | undefined {
  const errorClass = classifyInlineTranslationError(code)
  if (errorClass === 'retryable') return undefined
  return errorClass === 'unavailable' ? UNAVAILABLE_NOTICE : CONFIGURATION_NOTICE
}

const WAITING_PHASE_LABELS: Record<InlineTranslationWaitingPhase, string> = {
  cache: '正在读取缓存…',
  brief: '正在准备简报…',
  'first-batch': '正在生成首批译文…',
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
  const { translated, pending, failed, total, state, refreshing, error, errorCode } = status
  const mediaNote = status.mediaFallback === true ? ' · 图像未就绪，先译正文' : ''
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
        (translated > 0
          ? `已停止 · 已保留 ${translated} 段${remaining > 0 ? ` · 还有 ${remaining} 段` : ''}`
          : `已停止 · 还有 ${remaining} 段`) + mediaNote,
      tone: 'muted',
      busy: false,
      ...(remaining > 0
        ? { canRetry: true, retryLabel: `补译剩余 ${remaining} 段` }
        : { canRedo: true }),
    }
  }
  const errorClass = classifyInlineTranslationError(errorCode)
  if (errorClass !== 'retryable') {
    const notice = errorClass === 'unavailable' ? UNAVAILABLE_NOTICE : CONFIGURATION_NOTICE
    return {
      ...base,
      label: `${notice.label}${mediaNote}`,
      tone: 'error',
      busy: false,
      canStop: false,
      canRetry: false,
      canRedo: false,
      detail: notice.detail,
    }
  }
  if (status.waitingPhase !== undefined) {
    const waitingLabel = WAITING_PHASE_LABELS[status.waitingPhase]
    if (waitingLabel !== undefined) {
      return {
        ...base,
        label: `${waitingLabel}${mediaNote}`,
        tone: 'busy',
        busy: working,
        canStop: working,
        canRetry: false,
        canRedo: false,
      }
    }
  }
  if (refreshing) {
    return {
      ...base,
      label: `正在重译本页 · 旧稿仍保留 ${translated}/${total} 段${mediaNote}`,
      tone: 'busy',
      busy: working,
      canStop: working,
    }
  }
  if (working && state === 'repairing') {
    return {
      ...base,
      label: `正在核对 ${inFlight} 段 · 已通过 ${translated}/${total} 段${mediaNote}`,
      tone: 'busy',
      busy: true,
      canStop: true,
    }
  }
  if (working) {
    return {
      ...base,
      label: `${status.retrying === true ? '正在补译' : '正在翻译'} ${inFlight} 段 · 已完成 ${translated}/${total} 段${mediaNote}`,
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
      label: `正在准备翻译 · 共 ${total} 段${mediaNote}`,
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
      label: `重译失败 · 已保留旧稿 ${translated}/${total} 段${mediaNote}`,
      tone: 'error',
      busy: false,
      canRetry: true,
      retryLabel: '重试重译',
    }
  }
  if (state === 'complete') {
    return {
      ...base,
      label:
        status.mediaFallback === true
          ? `右页已译 ${translated}/${total} 段 · 图像未就绪，先译正文`
          : `右页已译 ${translated}/${total} 段 · 可读中文版式`,
      tone: 'normal',
      busy: false,
      canRedo: true,
    }
  }
  if (remaining > 0) {
    if (translated === 0) {
      if (error !== undefined && status.retrying === true) {
        return {
          ...base,
          label: `补译失败 · 还有 ${remaining} 段${mediaNote}`,
          tone: 'error',
          busy: false,
          canRetry: true,
          retryLabel: `补译剩余 ${remaining} 段`,
        }
      }
      return {
        ...base,
        label: `翻译未完成 · 还有 ${remaining} 段${mediaNote}`,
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
        label: `已暂停 · 已保留 ${translated} 段 · 还有 ${remaining} 段${mediaNote}`,
        tone: 'muted',
        busy: false,
        canRetry: true,
        retryLabel: `补译剩余 ${remaining} 段`,
      }
    }
    if (error !== undefined && status.retrying === true) {
      return {
        ...base,
        label: `补译失败 · 已保留 ${translated} 段 · 还有 ${remaining} 段${mediaNote}`,
        tone: 'error',
        busy: false,
        canRetry: true,
        retryLabel: `补译剩余 ${remaining} 段`,
      }
    }
    return {
      ...base,
      label: `已保留 ${translated} 段 · 还有 ${remaining} 段${mediaNote}`,
      tone: error === undefined && failed === 0 ? 'normal' : 'error',
      busy: false,
      ...(state === 'waitingRetry'
        ? { canRetry: true, retryLabel: `补译剩余 ${remaining} 段` }
        : {}),
    }
  }
  return {
    ...base,
    label:
      status.mediaFallback === true
        ? `右页已译 ${translated}/${total} 段 · 图像未就绪，先译正文`
        : `右页已译 ${translated}/${total} 段 · 可读中文版式`,
    tone: error === undefined ? 'normal' : 'error',
    busy: false,
    ...(error === undefined ? { canRedo: true } : {}),
  }
}
