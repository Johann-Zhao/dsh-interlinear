/**
 * Production LlmTextPort: wraps the DSH `llm.stream` service.
 * Streams text deltas, ignores reasoning deltas, and maps terminal errors to
 * safe AppErrors. Provider messages are classified only; they are never copied
 * into AppError messages, hints or UI details because they may contain keys or
 * account identifiers.
 */
import { type AppError, appError, isAppError } from '../../shared/errors.js'
import type { LlmTextPort, LlmTextRequest } from './port.js'

export interface DshLlmService {
  stream(options: Record<string, unknown>): AsyncIterable<Record<string, unknown>>
  listProviders?(): Array<{ id: string; name?: string }>
  listModels?(
    provider: string,
  ): Promise<Array<{ provider?: string; id: string; name: string; description?: string }>>
  resolveModelInfo?(
    provider: string,
    model: string,
  ): Promise<{
    reasoning?: {
      efforts?: Array<{ id?: string; name?: string; description?: string }>
      defaultEffort?: string
    }
  }>
}

export interface DshLlmAdapterOptions {
  llm: DshLlmService
  /** DSH provider route, e.g. `deepseek-official` (DeepSeek official API). */
  provider: string
  /** Default model id, e.g. `deepseek-flash`. */
  model: string
  /** Optional default DSH reasoning effort for this route. */
  reasoningEffort?: string
  /** Default DSH session affinity id for providers that route by session. */
  sessionId?: string
}

export const MODEL_AUTH_ERROR_MESSAGE = '模型鉴权失败：请检查 Interlinear 设置中的模型与凭据'
export const MODEL_CONFIG_ERROR_MESSAGE = '模型配置有误：请检查模型、provider 或接口配置'
export const MODEL_RETRYABLE_ERROR_MESSAGE = '模型调用暂时失败，请稍后重试'
export const MODEL_CANCELLED_ERROR_MESSAGE = '模型调用已取消或中断，请稍后重试'

type ModelFailureClass = 'auth' | 'config' | 'retryable'

const CONFIG_TOKEN_PATTERN =
  /(?:^|_)(?:CONFIG|CONFIGURATION|MISCONFIGURED|NOT_CONFIGURED)(?:_|$)|(?:^|_)(?:MISSING|NO|ABSENT|UNSET)_(?:[A-Z0-9]+_)*(?:CREDENTIALS?|API_?KEY|KEY)(?:_|$)|(?:^|_)(?:CREDENTIALS?|API_?KEY|KEY)_(?:MISSING|ABSENT|UNSET|NOT_CONFIGURED|NOT_PROVIDED)(?:_|$)|(?:^|_)(?:UNKNOWN|UNSUPPORTED|INVALID|MISSING)_(?:MODEL|PROVIDER|ROUTE)(?:_|$)|(?:^|_)(?:MODEL|PROVIDER|ROUTE)_(?:NOT_FOUND|MISSING|UNSUPPORTED|UNKNOWN|NOT_CONFIGURED)(?:_|$)/

const AUTH_TOKEN_PATTERN =
  /(?:AUTH|AUTHENTICATION|AUTHORIZATION|UNAUTHORIZED|UNAUTHENTICATED|FORBIDDEN|PERMISSION_DENIED|ACCESS_DENIED|CREDENTIAL|API_?KEY|INVALID_KEY|TOKEN_EXPIRED|INVALID_TOKEN|ACCOUNT_DISABLED|ACCOUNT_SUSPENDED)/

const CONFIG_MESSAGE_PATTERN =
  /(?:(?:missing|no|absent|without)\s+(?:[a-z0-9_-]+\s+){0,3}(?:api[\s_-]*key|x-api-key|credentials?|model|provider|configuration|config)\b|api[\s_-]*key\s+(?:is\s+)?(?:missing|not\s+(?:set|configured|provided|found))|credentials?\s+(?:is\s+|are\s+)?(?:missing|not\s+(?:configured|set|provided|found))|(?:provider|model|route|configuration|config)\s+(?:is\s+)?(?:not\s+configured|missing|unknown|unsupported|not\s+found)|(?:provider|model|route)\b[^.。\n]{0,48}\b(?:does\s+not\s+exist|not\s+found|not\s+configured)|not\s+configured|misconfigured|unsupported\s+(?:model|provider)|unknown\s+(?:model|provider)|(?:invalid|unknown)\s+(?:model|provider|route|configuration)|未配置|缺少.{0,12}(?:密钥|API|模型|配置)|配置(?:错误|缺失|无效))/i

const AUTH_MESSAGE_PATTERN =
  /(?:(?:invalid|incorrect|wrong|bad|expired|revoked|rejected|blacklisted)\s+(?:[a-z0-9_-]+\s+){0,3}(?:api[\s_-]*key|x-api-key|credentials?|access\s*token|bearer\s*token|auth(?:entication)?\s*token|token|key)\b|api[\s_-]*key\s+(?:is\s+)?(?:invalid|incorrect|expired|revoked|rejected)|(?:invalid|missing|bad)\s+(?:api[\s_-]*key|credentials?)|(?:authentication|authorization)\s+(?:fail(?:ed|s)?|error|required|denied|invalid)|unauthori[sz]ed|unauthenticated|forbidden|access\s+denied|permission\s+denied|invalid\s+(?:api|auth|bearer)?\s*token|token\s+(?:expired|invalid|revoked)|account\s+(?:is\s+)?(?:disabled|suspended)|(?:http(?:\s+status)?|status(?:\s+code)?)\s*[:=]?\s*(?:401|403)\b|认证失败|鉴权失败|未授权|无权限|密钥(?:无效|错误|过期)|API\s*Key.{0,8}(?:无效|错误))/i

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined
}

function nonEmptyText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function numericStatus(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && /^\d{3}$/.test(value.trim())) return Number(value.trim())
  return undefined
}

function normalizeToken(value: string): string {
  return value
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
}

/** Collect only local classification evidence; never returns provider text. */
function classifyFailure(root: unknown): ModelFailureClass {
  const tokens: string[] = []
  const messages: string[] = []
  const statuses: number[] = []
  const seen = new WeakSet<object>()
  const visit = (value: unknown, depth: number): void => {
    if (depth > 5 || value === undefined || value === null) return
    if (typeof value === 'string') {
      messages.push(value)
      return
    }
    if (typeof value !== 'object') return
    if (seen.has(value)) return
    seen.add(value)
    const record = value as Record<string, unknown>
    for (const key of ['code', 'errorCode', 'name', 'type', 'kind', 'category']) {
      const token = nonEmptyText(record[key])
      if (token !== undefined) tokens.push(normalizeToken(token))
    }
    for (const key of ['status', 'statusCode', 'httpStatus']) {
      const status = numericStatus(record[key])
      if (status !== undefined) statuses.push(status)
    }
    const message = nonEmptyText(record.message)
    if (message !== undefined) messages.push(message)
    for (const key of ['cause', 'failure', 'error', 'details', 'data', 'body']) {
      if (record[key] !== undefined && record[key] !== null) visit(record[key], depth + 1)
    }
    const response = asRecord(record.response)
    if (response !== undefined) {
      const status = numericStatus(response.status)
      if (status !== undefined) statuses.push(status)
      visit(response.statusText, depth + 1)
      for (const key of ['error', 'data', 'body']) {
        if (response[key] !== undefined && response[key] !== null) {
          visit(response[key], depth + 1)
        }
      }
    }
  }
  visit(root, 0)
  const tokenText = tokens.join('_')
  const messageText = messages.join('\n')
  const configEvidence =
    CONFIG_TOKEN_PATTERN.test(tokenText) ||
    CONFIG_MESSAGE_PATTERN.test(messageText) ||
    (statuses.includes(404) && /(?:model|provider|route|configuration|config)/i.test(messageText))
  if (configEvidence) return 'config'
  const authEvidence =
    AUTH_TOKEN_PATTERN.test(tokenText) ||
    AUTH_MESSAGE_PATTERN.test(messageText) ||
    statuses.some((status) => status === 401 || status === 403 || status === 407)
  if (authEvidence) return 'auth'
  return 'retryable'
}

function failureAppError(failure: ModelFailureClass): AppError {
  if (failure === 'auth') return appError('ERR_MODEL_AUTH', MODEL_AUTH_ERROR_MESSAGE)
  if (failure === 'config') return appError('ERR_MODEL_CONFIG', MODEL_CONFIG_ERROR_MESSAGE)
  return appError('ERR_MODEL_TIMEOUT', MODEL_RETRYABLE_ERROR_MESSAGE)
}

/** Normalize any thrown provider failure into a safe AppError (never raw text). */
export function modelErrorFromUnknown(error: unknown): AppError {
  if (isAppError(error)) return error
  return failureAppError(classifyFailure(error))
}

/**
 * Map a terminal DSH finish reason. Explicit auth/config failures become
 * non-retryable safe codes; aborted/timeout/unknown failures stay retryable.
 * The provider's arbitrary failure text is never copied into the result.
 */
export function modelErrorFromFinish(kind: string, failure: unknown): AppError {
  if (kind === 'aborted') {
    return appError('ERR_MODEL_TIMEOUT', MODEL_CANCELLED_ERROR_MESSAGE)
  }
  return failureAppError(classifyFailure(failure))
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
  try {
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
        const reason = asRecord(chunk.reason)
        const kind = nonEmptyText(reason?.kind)
        if (kind === 'error' || kind === 'aborted') {
          throw modelErrorFromFinish(kind, reason)
        }
      }
    }
  } catch (error) {
    throw modelErrorFromUnknown(error)
  }
  return text
}

export function createDshLlmPort(options: DshLlmAdapterOptions): LlmTextPort {
  return {
    async complete(request: LlmTextRequest, signal?: AbortSignal): Promise<string> {
      try {
        const reasoningEffort = request.reasoningEffort ?? options.reasoningEffort
        const sessionId = request.sessionId ?? options.sessionId
        const stream = options.llm.stream({
          provider: request.provider ?? options.provider,
          model: request.model ?? options.model,
          ...(reasoningEffort === undefined || reasoningEffort === '' ? {} : { reasoningEffort }),
          ...(sessionId === undefined || sessionId === '' ? {} : { sessionId }),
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
      } catch (error) {
        throw modelErrorFromUnknown(error)
      }
    },
  }
}
