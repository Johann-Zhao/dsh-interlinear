import os from 'node:os'
import path from 'node:path'
import { DEFAULT_MODEL, DEFAULT_TRANSLATION_MODEL } from '../shared/version.js'

/** Row config passed through cordis.patch.yml (currently written by plugin_manager). */
export interface HostConfig {
  dataRoot?: string
  model?: string
  /** Dedicated quality-first translator, independent from the general default. */
  translationModel?: string
  /** Optional explicit Obsidian vault path; otherwise auto-detected (FR-OBS-01). */
  vaultPath?: string
}

export interface ResolvedHostConfig {
  dataRoot: string
  model: string
  translationModel?: string
  vaultPath?: string
}

/** Default data root: <home>/Documents/ResearchDesk (configurable via row config). */
export function defaultDataRoot(): string {
  return path.join(os.homedir(), 'Documents', 'ResearchDesk')
}

export function resolveHostConfig(config: HostConfig | undefined): ResolvedHostConfig {
  return {
    dataRoot: config?.dataRoot?.trim() || defaultDataRoot(),
    model: config?.model?.trim() || DEFAULT_MODEL,
    translationModel: config?.translationModel?.trim() || DEFAULT_TRANSLATION_MODEL,
    ...(config?.vaultPath?.trim() === undefined || config.vaultPath.trim() === ''
      ? {}
      : { vaultPath: config.vaultPath.trim() }),
  }
}
