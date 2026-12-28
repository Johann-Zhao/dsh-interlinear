import { appError } from '../shared/errors.js'
import {
  isChatRequestMode,
  normalizePreferences,
  type UserPreferences,
} from '../shared/preferences.js'
import { readSettings, writeSettings } from './vault/config.js'

export interface PreferencesGateway {
  get(): Promise<UserPreferences>
  update(patch: unknown): Promise<UserPreferences>
}

/** Validate a partial preferences update without accepting unknown keys. */
export function parsePreferencesPatch(patch: unknown): Partial<UserPreferences> {
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
    throw appError('ERR_VALIDATION', '偏好设置参数不合法')
  }
  const record = patch as Record<string, unknown>
  const next: Partial<UserPreferences> = {}
  for (const key of Object.keys(record)) {
    if (key === 'defaultChatMode') {
      if (!isChatRequestMode(record[key])) {
        throw appError('ERR_VALIDATION', '默认回答方式只能是「讲解」「原文依据」或「自动」')
      }
      next.defaultChatMode = record[key]
      continue
    }
    if (key === 'autoResume' || key === 'autoBilingual') {
      if (typeof record[key] !== 'boolean') {
        throw appError('ERR_VALIDATION', `偏好项 ${key} 必须是布尔值`)
      }
      next[key] = record[key]
      continue
    }
    throw appError('ERR_VALIDATION', `未知的偏好设置：${key}`)
  }
  if (Object.keys(next).length === 0) {
    throw appError('ERR_VALIDATION', '没有需要保存的偏好设置')
  }
  return next
}

export function createPreferencesGateway(dataRoot: string): PreferencesGateway {
  return {
    get: async () => normalizePreferences(readSettings(dataRoot)),
    update: async (patch) => {
      const parsed = parsePreferencesPatch(patch)
      writeSettings(dataRoot, parsed)
      return normalizePreferences(readSettings(dataRoot))
    },
  }
}
