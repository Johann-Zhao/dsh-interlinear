#!/usr/bin/env node
/**
 * One-command Obsidian vault backup (M6/T6.2).
 *
 * Copies `<vault>/Research` (notes + PDFs + cache) into a timestamped folder
 * under `${DATA_ROOT}/backups`. No dependencies, never deletes anything.
 *
 * Usage:
 *   node scripts/backup-vault.mjs [vaultRoot]
 * Default vault is read from `${DATA_ROOT}/settings.json`, falling back to the
 * well-known Obsidian vault on this machine.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const dataRoot =
  process.env.RESEARCH_DESK_DATA_ROOT ?? path.join(os.homedir(), 'Documents', 'ResearchDesk')

function configuredVault() {
  try {
    const raw = readFileSync(path.join(dataRoot, 'settings.json'), 'utf8')
    const parsed = JSON.parse(raw)
    return typeof parsed.vaultPath === 'string' ? parsed.vaultPath : undefined
  } catch {
    return undefined
  }
}

function fallbackVault() {
  const candidates = [
    path.join(os.homedir(), 'Documents', 'Obsidian Vault'),
    '<vault-path>',
  ]
  return candidates.find((candidate) => existsSync(path.join(candidate, 'Research')))
}

const vaultRoot = process.argv[2] ?? configuredVault() ?? fallbackVault()
if (vaultRoot === undefined || !existsSync(vaultRoot)) {
  console.error('[backup] 找不到 vault，请显式传入路径：node scripts/backup-vault.mjs <vaultRoot>')
  process.exit(1)
}

const source = path.join(vaultRoot, 'Research')
if (!existsSync(source)) {
  console.error(`[backup] vault 里没有 Research/ 目录：${source}`)
  process.exit(1)
}

const stamp = new Date()
  .toISOString()
  .replace(/[:]/g, '-')
  .replace(/\..+$/, '')
  .replace('T', '-')
const destination = path.join(dataRoot, 'backups', `research-${stamp}`)

if (existsSync(destination)) {
  console.error(`[backup] 目标已存在，跳过：${destination}`)
  process.exit(1)
}

mkdirSync(path.dirname(destination), { recursive: true })
cpSync(source, destination, { recursive: true, force: false, errorOnExist: false })

function countFiles(dir) {
  let count = 0
  for (const entry of readdirSafe(dir)) {
    const full = path.join(dir, entry)
    const stat = statSync(full)
    count += stat.isDirectory() ? countFiles(full) : 1
  }
  return count
}

function readdirSafe(dir) {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

const files = countFiles(destination)
const bytes = (() => {
  let total = 0
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else total += statSync(full).size
    }
  }
  walk(destination)
  return total
})()

console.log(`[backup] vault: ${vaultRoot}`)
console.log(`[backup] 已备份 ${files} 个文件（${(bytes / 1024 / 1024).toFixed(1)} MB）`)
console.log(`[backup] 目标: ${destination}`)
