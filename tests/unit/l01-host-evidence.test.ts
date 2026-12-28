import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createGateway } from '../../src/host/index'
import { noteFilePath } from '../../src/host/vault/config'
import * as indexStore from '../../src/host/vault/index-store'
import * as noteModule from '../../src/host/vault/note'
import { renderNote } from '../../src/host/vault/note'
import { invalidateWorkspaceSnapshot } from '../../src/host/vault/workspace'
import { RPC_METHODS } from '../../src/shared/rpc'

const roots: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) {
    const vault = path.join(root, 'vault')
    invalidateWorkspaceSnapshot(vault)
    rmSync(root, { recursive: true, force: true })
  }
})

describe('L01 host internal backing retirement evidence', () => {
  it('hides retired backing methods, keeps the public RPC methods, and serves empty vault via workspace only', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'rd-l01-evidence-'))
    roots.push(root)
    const vaultPath = path.join(root, 'vault')
    // Explicit config is honored only for an existing directory; without this
    // resolveVault can auto-detect (and read) the real user's Obsidian vault.
    mkdirSync(vaultPath, { recursive: true })
    const gateway = createGateway(
      { get: () => undefined, inject: () => undefined },
      { dataRoot: path.join(root, 'data'), vaultPath, model: 'offline-test' },
    )

    expect('libraryPage' in gateway).toBe(false)
    expect('get' in gateway.vault).toBe(false)
    // Public compatibility surfaces still deliberately present this round.
    expect(typeof gateway.list).toBe('function')
    expect(typeof gateway.get).toBe('function')
    expect(typeof gateway.vault.set).toBe('function')
    expect(typeof gateway.vault.scan).toBe('function')
    expect(typeof gateway.vault.migrate).toBe('function')
    expect(typeof gateway.updateMeta).toBe('function')
    expect(await gateway.list()).toEqual([])
    expect(await gateway.get('nothing')).toBeUndefined()
    await expect(gateway.updateMeta('nothing', { title: 'no' })).rejects.toMatchObject({
      code: 'ERR_LEGACY_RPC_DISABLED',
    })

    // 51 retired-backing baseline methods + model/key/configuration setup.
    expect(RPC_METHODS).toHaveLength(59)
    for (const added of [
      'model.status',
      'model.setApiKey',
      'model.clearApiKey',
      'prefs.get',
      'prefs.set',
      'config.get',
      'config.update',
      'models.catalog',
    ] as const) {
      expect(RPC_METHODS).toContain(added)
    }
    expect(RPC_METHODS).not.toContain('vault.get')
    expect(RPC_METHODS).not.toContain('library.page')
    for (const stillPublic of [
      'library.list',
      'library.get',
      'library.update',
      'vault.set',
      'vault.scan',
      'vault.migrate',
      'library.query',
    ] as const) {
      expect(RPC_METHODS).toContain(stillPublic)
    }

    let legacyScanCalls = 0
    const publicScan = gateway.vault.scan
    gateway.vault.scan = async () => {
      legacyScanCalls += 1
      return await publicScan()
    }
    const scanVaultSpy = vi.spyOn(indexStore, 'scanVault')
    const parseSpy = vi.spyOn(noteModule, 'parseNote')

    const cold = gateway.workspace.query({})
    expect(cold).toMatchObject({
      items: [],
      totalMatched: 0,
      totalAll: 0,
      facets: {
        status: { 待读: 0, 在读: 0, 已读: 0 },
        flags: { 'with-summary': 0, 'with-highlights': 0, 'needs-info': 0 },
      },
    })
    expect(legacyScanCalls).toBe(0)
    expect(scanVaultSpy).not.toHaveBeenCalled()
    // Empty cold scan parses no legacy note summaries.
    expect(parseSpy).not.toHaveBeenCalled()

    // One valid note warms the workspace snapshot; a hot query returns it
    // without the old vault.scan/scanVault/index-store legacy path.
    const noteFile = noteFilePath(vaultPath, 'p1')
    mkdirSync(path.dirname(noteFile), { recursive: true })
    writeFileSync(
      noteFile,
      renderNote({ id: 'p1', title: 'L01 Hot Paper', authors: ['Ada'] }),
      'utf8',
    )
    invalidateWorkspaceSnapshot(vaultPath)
    const warmed = gateway.workspace.query({ fresh: true })
    expect(warmed.totalAll).toBe(1)
    expect(warmed.items.map((item) => item.id)).toEqual(['p1'])
    expect(legacyScanCalls).toBe(0)
    expect(scanVaultSpy).not.toHaveBeenCalled()

    parseSpy.mockClear()
    const hot = gateway.workspace.query({})
    expect(hot.items.map((item) => item.id)).toEqual(['p1'])
    expect(hot.totalAll).toBe(1)
    expect(parseSpy).not.toHaveBeenCalled()
    expect(scanVaultSpy).not.toHaveBeenCalled()
    expect(legacyScanCalls).toBe(0)

    // vault.scan remains an explicitly public legacy endpoint, not used by query.
    expect((await gateway.vault.scan()).map((paper) => [paper.id, paper.title])).toEqual([
      ['p1', 'L01 Hot Paper'],
    ])
    expect(legacyScanCalls).toBe(1)
  })
})
