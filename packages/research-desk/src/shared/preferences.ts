import type { ChatRequestMode } from './vault.js'

/** Reader and AI preferences persisted in `<dataRoot>/settings.json`. */
export interface UserPreferences {
  defaultChatMode: ChatRequestMode
  autoResume: boolean
  autoBilingual: boolean
}

/**
 * Defaults intentionally match the pre-settings behaviour: explain answers,
 * resume the last page, and enter bilingual reading only when asked.
 */
export const DEFAULT_USER_PREFERENCES: Readonly<UserPreferences> = Object.freeze({
  defaultChatMode: 'explain',
  autoResume: true,
  autoBilingual: false,
})

export function isChatRequestMode(value: unknown): value is ChatRequestMode {
  return value === 'auto' || value === 'explain' || value === 'evidence'
}

export function normalizePreferences(value: unknown): UserPreferences {
  const record =
    typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
  return {
    defaultChatMode: isChatRequestMode(record.defaultChatMode)
      ? record.defaultChatMode
      : DEFAULT_USER_PREFERENCES.defaultChatMode,
    autoResume:
      typeof record.autoResume === 'boolean'
        ? record.autoResume
        : DEFAULT_USER_PREFERENCES.autoResume,
    autoBilingual:
      typeof record.autoBilingual === 'boolean'
        ? record.autoBilingual
        : DEFAULT_USER_PREFERENCES.autoBilingual,
  }
}
