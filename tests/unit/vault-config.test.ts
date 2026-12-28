import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ensureVaultLayout,
  noteFilePath,
  readObsidianVaults,
  readSettings,
  resolveVault,
  vaultPaths,
  writeSettings,
} from '../../src/host/vault/config'

let root: string

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'rd-vault-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function makeVault(name: string): Promise<string> {
  const dir = path.join(root, name)
  await mkdir(path.join(dir, '.obsidian'), { recursive: true })
  return dir
}

async function writeObsidianConfig(vaults: Record<string, { path: string; open?: boolean }>) {
  const file = path.join(root, 'obsidian.json')
  await writeFile(file, JSON.stringify({ vaults }), 'utf8')
  return file
}

describe('vault resolution', () => {
  it('reads the Obsidian registry and prefers the open vault', async () => {
    const closed = await makeVault('closed-vault')
    const open = await makeVault('open-vault')
    const configPath = await writeObsidianConfig({
      a: { path: closed },
      b: { path: open, open: true },
    })

    const entries = readObsidianVaults(configPath)
    expect(entries).toHaveLength(2)
    expect(entries.filter((entry) => entry.open)).toHaveLength(1)

    const resolved = resolveVault({ obsidianConfigPath: configPath })
    expect(resolved.vaultRoot).toBe(path.resolve(open))
    expect(resolved.source).toBe('obsidian-open')
  })

  it('falls back to the first existing vault, then to the default path', async () => {
    const closed = await makeVault('only-vault')
    const configPath = await writeObsidianConfig({ a: { path: closed } })
    expect(resolveVault({ obsidianConfigPath: configPath }).source).toBe('obsidian-first')

    const missingConfig = path.join(root, 'missing.json')
    const resolved = resolveVault({
      obsidianConfigPath: missingConfig,
      fallback: path.join(root, 'fallback-vault'),
    })
    expect(resolved.source).toBe('fallback')
    expect(resolved.vaultRoot).toBe(path.resolve(root, 'fallback-vault'))
  })

  it('honours a saved setting before Obsidian detection', async () => {
    const saved = await makeVault('saved-vault')
    const dataRoot = path.join(root, 'data')
    writeSettings(dataRoot, { vaultPath: saved })
    expect(readSettings(dataRoot).vaultPath).toBe(saved)

    const configPath = await writeObsidianConfig({ a: { path: await makeVault('other') } })
    const resolved = resolveVault({ dataRoot, obsidianConfigPath: configPath })
    expect(resolved.vaultRoot).toBe(path.resolve(saved))
    expect(resolved.source).toBe('setting')
  })

  it('explicit plugin config wins over everything', async () => {
    const explicit = await makeVault('explicit')
    const configPath = await writeObsidianConfig({
      a: { path: await makeVault('open'), open: true },
    })
    const resolved = resolveVault({ vaultPath: explicit, obsidianConfigPath: configPath })
    expect(resolved.vaultRoot).toBe(path.resolve(explicit))
    expect(resolved.source).toBe('config')
  })
})

describe('vault layout', () => {
  it('creates the Research namespace and never targets the vault root', () => {
    const vault = path.join(root, 'v')
    const paths = ensureVaultLayout(vault)
    expect(paths.researchRoot).toBe(path.join(path.resolve(vault), 'Research'))
    expect(paths.papersDir).toBe(path.join(path.resolve(vault), 'Research', 'Papers'))
    expect(paths.cacheDir).toBe(path.join(path.resolve(vault), 'Research', '.research-desk'))
    expect(noteFilePath(vault, '2024-x')).toBe(
      path.join(path.resolve(vault), 'Research', 'Papers', '2024-x', '2024-x.md'),
    )
    expect(
      vaultPaths(vault).indexFile.endsWith('.research-desk/index.json'.replace('/', path.sep)),
    ).toBe(true)
  })
})
