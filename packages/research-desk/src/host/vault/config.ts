/**
 * Vault configuration (ADR-0007 / FR-OBS-01): locate the user's Obsidian vault.
 *
 * Resolution order:
 *   1. explicit `vaultPath` (plugin config)
 *   2. saved setting (`<dataRoot>/settings.json`)
 *   3. Obsidian's own registry: `%APPDATA%/obsidian/obsidian.json` (prefer the
 *      vault with `open: true`)
 *   4. fallback: `Documents/Obsidian Vault`
 *
 * The plugin only ever writes inside `<vault>/Research/`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export type VaultSource = 'config' | 'setting' | 'obsidian-open' | 'obsidian-first' | 'fallback'

export interface ObsidianVaultEntry {
  path: string
  open: boolean
}

export interface ResolvedVault {
  vaultRoot: string
  source: VaultSource
  /** All vaults found in Obsidian's registry (for the settings UI). */
  candidates: ObsidianVaultEntry[]
}

export function defaultObsidianConfigPath(): string {
  const appData = process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming')
  return path.join(appData, 'obsidian', 'obsidian.json')
}

export function fallbackVaultRoot(): string {
  return path.join(os.homedir(), 'Documents', 'Obsidian Vault')
}

/** Read Obsidian's vault registry. Never throws: a missing/broken file means "no vaults". */
export function readObsidianVaults(configPath = defaultObsidianConfigPath()): ObsidianVaultEntry[] {
  try {
    const raw = JSON.parse(readFileSync(configPath, 'utf8')) as {
      vaults?: Record<string, { path?: string; open?: boolean }>
    }
    const vaults = raw.vaults ?? {}
    const entries: ObsidianVaultEntry[] = []
    for (const value of Object.values(vaults)) {
      if (typeof value?.path !== 'string' || value.path.length === 0) continue
      entries.push({ path: path.resolve(value.path), open: value.open === true })
    }
    return entries
  } catch {
    return []
  }
}

export interface SettingsFile {
  vaultPath?: string
}

export function settingsPath(dataRoot: string): string {
  return path.join(dataRoot, 'settings.json')
}

export function readSettings(dataRoot: string): SettingsFile {
  try {
    return JSON.parse(readFileSync(settingsPath(dataRoot), 'utf8')) as SettingsFile
  } catch {
    return {}
  }
}

export function writeSettings(dataRoot: string, patch: SettingsFile): SettingsFile {
  const next = { ...readSettings(dataRoot), ...patch }
  mkdirSync(dataRoot, { recursive: true })
  writeFileSync(settingsPath(dataRoot), `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  return next
}

export interface ResolveVaultInput {
  dataRoot?: string
  vaultPath?: string
  obsidianConfigPath?: string
  fallback?: string
}

export function resolveVault(input: ResolveVaultInput = {}): ResolvedVault {
  const candidates = readObsidianVaults(input.obsidianConfigPath)

  if (input.vaultPath !== undefined && existsSync(input.vaultPath)) {
    return { vaultRoot: path.resolve(input.vaultPath), source: 'config', candidates }
  }

  if (input.dataRoot !== undefined) {
    const saved = readSettings(input.dataRoot).vaultPath
    if (typeof saved === 'string' && existsSync(saved)) {
      return { vaultRoot: path.resolve(saved), source: 'setting', candidates }
    }
  }

  const open = candidates.find((entry) => entry.open && existsSync(entry.path))
  if (open !== undefined) return { vaultRoot: open.path, source: 'obsidian-open', candidates }

  const first = candidates.find((entry) => existsSync(entry.path))
  if (first !== undefined) return { vaultRoot: first.path, source: 'obsidian-first', candidates }

  const fallback = path.resolve(input.fallback ?? fallbackVaultRoot())
  return { vaultRoot: fallback, source: 'fallback', candidates }
}

/** Everything the plugin writes lives under `<vault>/Research/`. */
export interface VaultPaths {
  vaultRoot: string
  researchRoot: string
  papersDir: string
  cacheDir: string
  indexFile: string
  contextDir: string
  translationsDir: string
}

export function vaultPaths(vaultRoot: string): VaultPaths {
  const researchRoot = path.join(vaultRoot, 'Research')
  const cacheDir = path.join(researchRoot, '.research-desk')
  return {
    vaultRoot,
    researchRoot,
    papersDir: path.join(researchRoot, 'Papers'),
    cacheDir,
    indexFile: path.join(cacheDir, 'index.json'),
    contextDir: path.join(cacheDir, 'context'),
    translationsDir: path.join(cacheDir, 'translations'),
  }
}

/** Create the Research namespace if missing. Returns the derived paths. */
export function ensureVaultLayout(vaultRoot: string): VaultPaths {
  const paths = vaultPaths(vaultRoot)
  mkdirSync(paths.papersDir, { recursive: true })
  mkdirSync(paths.contextDir, { recursive: true })
  mkdirSync(paths.translationsDir, { recursive: true })
  return paths
}

export function noteFilePath(vaultRoot: string, id: string): string {
  return path.join(vaultPaths(vaultRoot).papersDir, id, `${id}.md`)
}

export function pdfFilePath(vaultRoot: string, id: string): string {
  return path.join(vaultPaths(vaultRoot).papersDir, id, `${id}.pdf`)
}
