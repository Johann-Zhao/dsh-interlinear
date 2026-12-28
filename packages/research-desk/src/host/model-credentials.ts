/**
 * DeepSeek API-key setup backed by DSH's own credential store.
 *
 * The plugin never keeps the key in its configuration, vault, dataRoot or
 * logs. A pasted key is written to the `DEEPSEEK_API_KEY` reference through
 * `ctx.credentials`; DSH's `deepseek-official` model route then uses it on
 * the next request. Status reads only `describe()`, which returns presence
 * and source but never the secret value.
 */
import { appError } from '../shared/errors.js'
import type { ModelSetupStatus } from '../shared/rpc.js'

export const DEEPSEEK_API_KEY_REF = 'DEEPSEEK_API_KEY'
export const DEEPSEEK_PROVIDER = 'deepseek-official'

/** The subset of DSH's credential service (`ctx.credentials`) used here. */
export interface CredentialsServiceLike {
  describe(ref: string): Promise<{
    configured: boolean
    source?: string
    writable: boolean
    masked?: string
  }>
  set(ref: string, value: string): Promise<void>
  unset(ref: string): Promise<void>
}

export interface ModelCredentialManagerOptions {
  getCredentials: () => CredentialsServiceLike | undefined
  model: string
  provider?: string
  /** Active Interlinear main route, reported so the UI does not nag for the DeepSeek key on other providers. */
  activeProvider?: string
  /** Injectable ambient-environment lookup; tests substitute a plain object. */
  env?: Readonly<Record<string, string | undefined>>
}

export interface ModelCredentialManager {
  status(): Promise<ModelSetupStatus>
  setApiKey(raw: unknown): Promise<ModelSetupStatus>
  clearApiKey(): Promise<ModelSetupStatus>
}

/**
 * Validate and normalize a pasted DeepSeek API key without echoing it back.
 * Accepts the common paste shapes (`Bearer sk-…`, surrounding quotes and
 * whitespace) but rejects internal whitespace or non-printable characters,
 * because those cannot travel in an HTTP header.
 */
export function normalizeDeepSeekApiKey(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw appError('ERR_VALIDATION', '请粘贴 DeepSeek API 密钥')
  }
  let key = raw.trim()
  if (/^bearer\s+/i.test(key)) key = key.replace(/^bearer\s+/i, '').trim()
  if (
    key.length >= 2 &&
    ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'")))
  ) {
    key = key.slice(1, -1).trim()
  }
  if (key.length === 0) {
    throw appError('ERR_VALIDATION', '请粘贴 DeepSeek API 密钥')
  }
  if (key.length > 512 || !/^[\x21-\x7e]+$/.test(key)) {
    throw appError('ERR_VALIDATION', '密钥包含空格或不可见字符，请只粘贴密钥本身')
  }
  return key
}

export function createModelCredentialManager(
  options: ModelCredentialManagerOptions,
): ModelCredentialManager {
  const provider = options.provider ?? DEEPSEEK_PROVIDER

  const status = async (): Promise<ModelSetupStatus> => {
    const credentials = options.getCredentials()
    if (credentials !== undefined) {
      const info = await credentials.describe(DEEPSEEK_API_KEY_REF)
      return {
        provider,
        model: options.model,
        configured: info.configured,
        writable: info.writable,
        canSave: info.writable,
        ...(info.configured && info.source !== undefined ? { source: info.source } : {}),
        ...(options.activeProvider === undefined ? {} : { activeProvider: options.activeProvider }),
      }
    }
    const env = options.env ?? process.env
    const ambient = (env[DEEPSEEK_API_KEY_REF] ?? '').trim()
    return {
      provider,
      model: options.model,
      configured: ambient.length > 0,
      writable: false,
      canSave: false,
      ...(ambient.length > 0 ? { source: 'env' } : {}),
      ...(options.activeProvider === undefined ? {} : { activeProvider: options.activeProvider }),
    }
  }

  return {
    status,
    async setApiKey(raw: unknown): Promise<ModelSetupStatus> {
      const key = normalizeDeepSeekApiKey(raw)
      const credentials = options.getCredentials()
      if (credentials === undefined) {
        throw appError(
          'ERR_MODEL_CONFIG',
          '当前 DSH 未提供凭据存储，无法在这里保存密钥',
          '请在 DSH 设置中配置 DeepSeek 官方 API 密钥后重试。',
        )
      }
      await credentials.set(DEEPSEEK_API_KEY_REF, key)
      return status()
    },
    async clearApiKey(): Promise<ModelSetupStatus> {
      const credentials = options.getCredentials()
      if (credentials === undefined) return status()
      await credentials.unset(DEEPSEEK_API_KEY_REF)
      return status()
    },
  }
}
