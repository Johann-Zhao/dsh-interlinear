import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createGateway } from '../../src/host/index'

let root = ''

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'rd-legacy-exit-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('legacy library exit', () => {
  it('constructs no legacy store and exposes no hidden second write source', async () => {
    const dataRoot = path.join(root, 'data')
    const vaultPath = path.join(root, 'vault')
    mkdirSync(vaultPath, { recursive: true })
    const gateway = createGateway(
      { get: () => undefined, inject: () => undefined },
      { dataRoot, vaultPath, model: 'offline-test' },
    )
    expect(existsSync(path.join(dataRoot, 'Papers'))).toBe(false)
    expect(existsSync(path.join(dataRoot, 'Inbox'))).toBe(false)
    expect(await gateway.list()).toEqual([])
    expect(await gateway.get('anything')).toBeUndefined()
    await expect(
      gateway.updateMeta('anything', { title: 'should not write' }),
    ).rejects.toMatchObject({
      code: 'ERR_LEGACY_RPC_DISABLED',
    })
    expect(existsSync(path.join(dataRoot, 'Papers'))).toBe(false)
    expect((await gateway.workspace.query({})).totalAll).toBe(0)
    // Selection translation/lookup remain available without PaperService or its store.
    await expect(gateway.translate({ text: 'fault' })).rejects.toMatchObject({
      code: 'ERR_MODEL_TIMEOUT',
    })
    await expect(gateway.lookup({ term: 'fault' })).resolves.toBeDefined()
  })
})
