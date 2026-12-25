/**
 * Completion contract shared by Host chat stream consumers.
 *
 * DSH `llm.stream` yields raw StreamChunks and terminates with a `finish`
 * chunk whose reason is a FinishReason:
 *   { kind: 'stop' } | { kind: 'tool-calls' } | { kind: 'max-tokens' }
 *   | { kind: 'aborted', failure } | { kind: 'error', failure }
 * (see `@deepseek-ai/dsh-llm` FinishReasonMap). A provider/legacy route may
 * also use a foreign kind such as `length`.
 *
 * Only an explicit `stop` proves the answer is complete. EOF without a
 * finish, truncation (`max-tokens` / `length`), `tool-calls`, `aborted`,
 * `error`, repeat/unknown finish reasons, text after the finish, and blank
 * text all fail. Partial text is never returned as an answer; callers keep
 * it only as visible draft/diagnostic state and must not save or finalize it.
 */
import { appError, type ErrorCode } from '../../shared/errors.js'

export interface CollectCompleteStreamOptions {
  /** Called with the accumulated raw text after each text-delta. */
  onText?: (text: string) => void
  /** Cooperative cancellation checked between chunks and after the stream ends. */
  isCancelled?: () => boolean
}

interface FinishReasonShape {
  kind?: string
  failure?: { message?: string }
}

const SAFE_FINISH_KIND = /^[A-Za-z0-9_.-]{1,40}$/

function readFinishReason(value: unknown): FinishReasonShape | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as { kind?: unknown; failure?: unknown }
  const kind = typeof record.kind === 'string' ? record.kind : undefined
  let message: string | undefined
  if (typeof record.failure === 'object' && record.failure !== null) {
    const raw = (record.failure as { message?: unknown }).message
    if (typeof raw === 'string' && raw.length > 0) message = raw
  }
  return {
    ...(kind === undefined ? {} : { kind }),
    ...(message === undefined ? {} : { failure: { message } }),
  }
}

function finishError(reason: FinishReasonShape | undefined): {
  code: ErrorCode
  message: string
} {
  const kind = reason?.kind
  if (kind === 'error' || kind === 'aborted') {
    return {
      code: 'ERR_MODEL_TIMEOUT',
      message: `模型调用失败：${reason?.failure?.message ?? kind}`,
    }
  }
  if (kind === 'max-tokens' || kind === 'length') {
    return {
      code: 'ERR_MODEL_RESPONSE_INVALID',
      message: `模型输出被截断（finish: ${kind}），本次回答不完整，不能作为完整回答保存`,
    }
  }
  if (kind === 'tool-calls') {
    return {
      code: 'ERR_MODEL_RESPONSE_INVALID',
      message: '模型流停在工具调用（finish: tool-calls），本次没有返回完整文本回答',
    }
  }
  if (kind === undefined) {
    return {
      code: 'ERR_MODEL_RESPONSE_INVALID',
      message: '模型流未正常完成：终止 finish 缺少 kind，回答不完整',
    }
  }
  const safe = SAFE_FINISH_KIND.test(kind) ? kind : 'unknown'
  return {
    code: 'ERR_MODEL_RESPONSE_INVALID',
    message: `模型流未正常完成（finish: ${safe}），本次回答不完整，不能作为完整回答保存`,
  }
}

/**
 * Consume one raw `llm.stream` and return its text only when the stream
 * proves normal completion: exactly one `finish` chunk with kind `stop`, no
 * text after that finish, and non-blank accumulated text. Otherwise throws an
 * AppError whose message names the missing/unsupported finish for diagnosis.
 */
export async function collectCompleteStreamText(
  stream: AsyncIterable<Record<string, unknown>>,
  options: CollectCompleteStreamOptions = {},
): Promise<string> {
  let text = ''
  let finishCount = 0
  let finishReason: FinishReasonShape | undefined
  let textAfterFinish = false
  for await (const raw of stream) {
    if (options.isCancelled?.() === true) {
      throw appError('ERR_MODEL_TIMEOUT', '已取消生成')
    }
    if (typeof raw !== 'object' || raw === null) continue
    const chunk = raw as { type?: unknown; text?: unknown; reason?: unknown }
    if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
      if (finishCount > 0) {
        textAfterFinish = true
        continue
      }
      text += chunk.text
      options.onText?.(text)
      continue
    }
    if (chunk.type === 'finish') {
      finishCount += 1
      if (finishCount === 1) finishReason = readFinishReason(chunk.reason)
      // Other chunk types (reasoning-delta, usage, block-*) never count as answer text.
    }
  }
  if (options.isCancelled?.() === true) {
    throw appError('ERR_MODEL_TIMEOUT', '已取消生成')
  }
  if (finishCount === 0) {
    throw appError(
      'ERR_MODEL_RESPONSE_INVALID',
      '模型流意外结束：没有收到终止 finish，本次回答不完整，不能作为完整回答保存',
    )
  }
  if (finishCount > 1) {
    throw appError(
      'ERR_MODEL_RESPONSE_INVALID',
      '模型流出现多个终止 finish，无法确认回答完整，本次回答不能保存',
    )
  }
  if (textAfterFinish) {
    throw appError(
      'ERR_MODEL_RESPONSE_INVALID',
      '模型流在终止 finish 之后仍输出文本，回答不完整，本次回答不能保存',
    )
  }
  const reason = finishReason ?? readFinishReason(undefined)
  if (reason?.kind !== 'stop') {
    const failure = finishError(reason)
    throw appError(failure.code, failure.message)
  }
  if (text.trim().length === 0) {
    throw appError('ERR_MODEL_RESPONSE_INVALID', '模型返回为空')
  }
  return text
}
