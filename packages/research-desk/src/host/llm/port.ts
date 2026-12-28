/** Model port: the only place the Host talks to a model, always as JSON-in/JSON-out. */
import { appError } from '../../shared/errors.js'

export interface LlmTextRequest {
  system: string
  user: string
  /** Optional provider route overriding the port's default (e.g. opencode-go). */
  provider?: string
  model?: string
  /** Optional DSH reasoning effort id supported by the selected model. */
  reasoningEffort?: string
  /** Optional DSH session affinity id, required by providers such as opencode-go. */
  sessionId?: string
  temperature?: number
  /**
   * In-process observer for opt-in timing diagnostics only. Never forwarded to
   * the model provider; called once with the length of the first non-empty
   * text delta.
   */
  onFirstDelta?: (chars: number) => void
}

/** Injected adapter (production wraps DSH `llm.stream`; tests use fakes). */
export interface LlmTextPort {
  complete(request: LlmTextRequest, signal?: AbortSignal): Promise<string>
}

export interface JsonCompletionOptions {
  /** Extra attempts after a malformed response (default 1). */
  retries?: number
  /** Optional cancellation/timeout forwarded to the provider stream. */
  signal?: AbortSignal
  /** In-process diagnostics observer for the complete raw response text. */
  onResponse?: (text: string) => void
}

/** Remove ```json fences and surrounding prose before brace matching. */
export function stripCodeFence(text: string): string {
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  return (fence?.[1] ?? text).trim()
}

/**
 * Extract the first balanced `{...}` object, ignoring braces inside strings.
 * Returns undefined when no object starts.
 */
export function findFirstJsonObject(text: string): string | undefined {
  const start = text.indexOf('{')
  if (start < 0) return undefined
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      continue
    }
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return text.slice(start, index + 1)
    }
  }
  return undefined
}

/** Parse a model response into a JSON value; throws ERR_MODEL_RESPONSE_INVALID. */
export function parseJsonObject(text: string): unknown {
  const body = findFirstJsonObject(stripCodeFence(text))
  if (body === undefined) {
    throw appError('ERR_MODEL_RESPONSE_INVALID', '模型返回中没有 JSON 对象')
  }
  try {
    return JSON.parse(body)
  } catch (error) {
    throw appError(
      'ERR_MODEL_RESPONSE_INVALID',
      `模型返回的 JSON 无法解析：${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

/**
 * Ask the model for JSON and parse it; retries once on malformed output.
 * A second failure propagates as ERR_MODEL_RESPONSE_INVALID.
 */
export async function completeJson(
  port: LlmTextPort,
  request: LlmTextRequest,
  options: JsonCompletionOptions = {},
): Promise<unknown> {
  const retries = options.retries ?? 1
  let lastError: unknown
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const text = await port.complete(request, options.signal)
    options.onResponse?.(text)
    try {
      return parseJsonObject(text)
    } catch (error) {
      lastError = error
    }
  }
  throw lastError instanceof Error
    ? lastError
    : appError('ERR_MODEL_RESPONSE_INVALID', '模型返回无法解析为 JSON')
}
