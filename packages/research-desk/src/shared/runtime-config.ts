/** Effective Host configuration and editable fields shown on the settings page. */
export interface RuntimeConfigSnapshot {
  version: string
  provider: string
  model: string
  translationModel: string
  /** Explicit model overrides present on the plugin row, when any. */
  configuredModel?: string
  configuredTranslationModel?: string
  /** Explicit archive vault configured on the plugin row, when present. */
  configuredVaultPath?: string
  dataRoot: string
  /** Currently active vault root (after auto-detection or a saved choice). */
  vaultRoot: string
  vaultSource: string
  /** Whether DSH can persist plugin-row config edits on this machine. */
  canEdit: boolean
}
