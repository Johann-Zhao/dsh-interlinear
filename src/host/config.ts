import os from 'node:os'
import path from 'node:path'
import { DEFAULT_MODEL, DEFAULT_PROVIDER, DEFAULT_TRANSLATION_MODEL } from '../shared/version.js'

/** Row config passed through cordis.patch.yml (currently written by plugin_manager). */
export interface HostConfig {
  dataRoot?: string
  model?: string
  /** DSH provider route for `model`; defaults to `deepseek-official`. */
  modelProvider?: string
  /** Optional DSH reasoning effort for the main model route. */
  reasoningEffort?: string
  /** Dedicated quality-first translator, independent from the general default. */
  translationModel?: string
  /** DSH provider route for `translationModel`; defaults to `deepseek-official`. */
  translationProvider?: string
  /** Optional DSH reasoning effort for the translation route. */
  translationReasoningEffort?: string
  /** Optional explicit Obsidian vault path; otherwise auto-detected (FR-OBS-01). */
  vaultPath?: string
}

export interface ResolvedHostConfig {
  dataRoot: string
  model: string
  modelProvider?: string
  reasoningEffort?: string
  translationModel?: string
  translationProvider?: string
  translationReasoningEffort?: string
  vaultPath?: string
}

/** Default data root: <home>/Documents/ResearchDesk (configurable via row config). */
export function defaultDataRoot(): string {
  return path.join(os.homedir(), 'Documents', 'ResearchDesk')
}

export function resolveHostConfig(config: HostConfig | undefined): ResolvedHostConfig {
  const reasoningEffort = config?.reasoningEffort?.trim()
  const translationReasoningEffort = config?.translationReasoningEffort?.trim()
  return {
    dataRoot: config?.dataRoot?.trim() || defaultDataRoot(),
    model: config?.model?.trim() || DEFAULT_MODEL,
    modelProvider: config?.modelProvider?.trim() || DEFAULT_PROVIDER,
    ...(reasoningEffort === undefined || reasoningEffort === '' ? {} : { reasoningEffort }),
    translationModel: config?.translationModel?.trim() || DEFAULT_TRANSLATION_MODEL,
    translationProvider: config?.translationProvider?.trim() || DEFAULT_PROVIDER,
    ...(translationReasoningEffort === undefined || translationReasoningEffort === ''
      ? {}
      : { translationReasoningEffort }),
    ...(config?.vaultPath?.trim() === undefined || config.vaultPath.trim() === ''
      ? {}
      : { vaultPath: config.vaultPath.trim() }),
  }
}
