/** A reasoning effort offered by one DSH model. */
export interface ModelReasoningEffort {
  id: string
  name: string
  description?: string
}

/** Reasoning metadata for one DSH model. */
export interface ModelReasoningInfo {
  efforts: ModelReasoningEffort[]
  defaultEffort?: string
}

/** One model in the DSH provider catalog. */
export interface ModelCatalogEntry {
  id: string
  name: string
  description?: string
  reasoning?: ModelReasoningInfo
}

/** One provider group shown in the model selector. */
export interface ModelCatalogGroup {
  id: string
  name: string
  models: ModelCatalogEntry[]
}

/** One provider whose catalog could not be listed right now. */
export interface ModelCatalogFailure {
  id: string
  name: string
  message: string
}

/** Routable providers and models exposed by the DSH LLM registry. */
export interface ModelCatalogSnapshot {
  groups: ModelCatalogGroup[]
  failures: ModelCatalogFailure[]
}

/** One archive vault discovered on this machine. */
export interface VaultCandidate {
  path: string
  open: boolean
}

/** Effective Host configuration and editable fields shown on the settings page. */
export interface RuntimeConfigSnapshot {
  version: string
  /** Effective main model route. */
  provider: string
  model: string
  reasoningEffort?: string
  /** Explicit overrides present on the plugin row, when any. */
  configuredProvider?: string
  configuredModel?: string
  configuredReasoningEffort?: string
  /** Effective translation route (independent from the main model). */
  translationProvider: string
  translationModel: string
  translationReasoningEffort?: string
  configuredTranslationProvider?: string
  configuredTranslationModel?: string
  configuredTranslationReasoningEffort?: string
  /** Explicit archive vault configured on the plugin row, when present. */
  configuredVaultPath?: string
  /** Saved vault choice in `<dataRoot>/settings.json`, when present. */
  savedVaultPath?: string
  /** Obsidian vaults discovered from Obsidian's own registry. */
  vaultCandidates: VaultCandidate[]
  /** Default archive folder used when no vault is configured or detected. */
  defaultVaultRoot: string
  dataRoot: string
  /** Currently active vault root (after auto-detection or a saved choice). */
  vaultRoot: string
  vaultSource: string
  /** Whether DSH can persist plugin-row config edits on this machine. */
  canEdit: boolean
}
