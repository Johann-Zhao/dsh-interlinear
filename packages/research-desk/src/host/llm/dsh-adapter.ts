/**
 * Production LlmTextPort: wraps the DSH `llm.stream` service.
 * Streams text deltas, ignores reasoning deltas, and maps terminal errors to AppError.
 */
import { appError } from '../../shared/errors.js'
import type { LlmTextPort, LlmTextRequest } from './port.js'

export interface DshLlmService {
  stream(options: Record<string, unknown>): AsyncIterable<Record<string, unknown>>
}

export interface DshLlmAdapterOptions {
  llm: DshLlmService
  /** DSH provider route, e.g. `deepseek-official` (DeepSeek official API). */
  provider: string
  /** Default model id, e.g. `deepseek-flash`. */
  model: string
}

function userMessage(text: string): Record<string, unknown> {
  return { role: 'user', content: [{ type: 'text', text }] }
}

/** Collect one text-only completion from the chunk stream. */
export async function collectText(
  stream: AsyncIterable<Record<string, unknown>>,
  onFirstDelta?: (chars: number) => void,
): Promise<string> {
  let text = ''
  let sawFirstDelta = false
  for await (const chunk of stream) {
    const type = chunk.type
    if (type === 'text-delta' && typeof chunk.text === 'string') {
      if (!sawFirstDelta && chunk.text.length > 0) {
        sawFirstDelta = true
        try {
          onFirstDelta?.(chunk.text.length)
        } catch {
          // A timing observer must never break the model call.
        }
      }
      text += chunk.text
      continue
    }
    if (type === 'finish') {
      const reason = chunk.reason as { kind?: string; failure?: { message?: string } } | undefined
      if (reason?.kind === 'error' || reason?.kind === 'aborted') {
        throw appError(
          'ERR_MODEL_TIMEOUT',
          `模型调用失败：${reason.failure?.message ?? reason.kind}`,
        )
      }
    }
  }
  return text
}

export function createDshLlmPort(options: DshLlmAdapterOptions): LlmTextPort {
  return {
    async complete(request: LlmTextRequest, signal?: AbortSignal): Promise<string> {
      const stream = options.llm.stream({
        provider: options.provider,
        model: request.model ?? options.model,
        messages: [userMessage(request.user)],
        ...(request.system === undefined ? {} : { system: request.system }),
        ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
        ...(signal === undefined ? {} : { signal }),
      })
      const text = await collectText(stream, request.onFirstDelta)
      if (text.trim().length === 0) {
        throw appError('ERR_MODEL_RESPONSE_INVALID', '模型返回为空')
      }
      return text
    },
  }
}
