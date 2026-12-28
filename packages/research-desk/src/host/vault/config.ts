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
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { appError } from '../../shared/errors.js'
import type { UserPreferences } from '../../shared/preferences.js'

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

export interface SettingsFile extends Partial<UserPreferences> {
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
  const file = settingsPath(dataRoot)
  let current: SettingsFile = {}
  if (existsSync(file)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error()
      current = parsed as SettingsFile
    } catch {
      throw appError(
        'ERR_WRITE_CONFLICT',
        '设置文件损坏，未写入以避免覆盖已有设置',
        '请先修复或备份 settings.json，再重新保存。',
      )
    }
  }
  const next = { ...current, ...patch }
  mkdirSync(dataRoot, { recursive: true })
  const temp = path.join(
    dataRoot,
    `.settings.json.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
  )
  try {
    writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
    renameSync(temp, file)
  } catch (error) {
    try {
      unlinkSync(temp)
    } catch {
      // Best-effort cleanup of the temporary file.
    }
    throw error
  }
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

/** Paper ids are single ASCII path segments generated by us: `2024-zhu-cloud-edge`, `nd-...`, `...-2`. */
const SAFE_PAPER_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,159}$/
export const MAX_PAPER_ID_LENGTH = 160

/**
 * True when `id` is a safe vault paper id: ASCII letter/digit first, then only
 * ASCII letters/digits/`_`/`-`/`.`, at most 160 chars, and never containing
 * `..`, path separators, drive letters, spaces or control characters.
 */
export function isSafePaperId(id: unknown): id is string {
  return typeof id === 'string' && SAFE_PAPER_ID.test(id) && !id.includes('..')
}

/**
 * Guard every path that embeds a paper id. Throws a structured
 * ERR_VALIDATION (never a raw path error) so RPC callers get a stable code.
 * Returns the validated id on success for convenient chaining.
 */
export function assertSafePaperId(id: string): string {
  if (!isSafePaperId(id)) {
    const shown = String(id).slice(0, 80)
    throw appError(
      'ERR_VALIDATION',
      `论文 ID 不合法：${shown}（只允许 ASCII 字母数字开头，后续仅字母数字、_、-、.，不得含 ..，长度不超过 ${MAX_PAPER_ID_LENGTH}）`,
      '请使用库中生成的论文 ID；非法 ID 已被拒绝，未访问任何文件。',
    )
  }
  return id
}

/** `<vault>/Research/Papers/<id>/<id>.md`; the id is validated before any path is built. */
export function noteFilePath(vaultRoot: string, id: string): string {
  const safeId = assertSafePaperId(id)
  return path.join(vaultPaths(vaultRoot).papersDir, safeId, `${safeId}.md`)
}

/** `<vault>/Research/Papers/<id>/<id>.pdf`; the id is validated before any path is built. */
export function pdfFilePath(vaultRoot: string, id: string): string {
  const safeId = assertSafePaperId(id)
  return path.join(vaultPaths(vaultRoot).papersDir, safeId, `${safeId}.pdf`)
}
