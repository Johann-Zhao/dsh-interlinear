import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGateway } from '../../src/host/index'
import { noteFilePath, pdfFilePath, vaultPaths } from '../../src/host/vault/config'
import { buildFixturePaper } from '../helpers/generated-paper'

let root: string
let vault: string
let dataRoot: string
let sourcePdf: string

function makeGateway() {
  return createGateway(
    {
      get: () => undefined,
      inject: () => undefined,
    },
    { dataRoot, vaultPath: vault, model: 'offline-test' },
  )
}

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'rd-import-recovery-'))
  vault = path.join(root, 'vault')
  dataRoot = path.join(root, 'data')
  sourcePdf = path.join(root, 'generated-paper.pdf')
  writeFileSync(sourcePdf, buildFixturePaper())
  await mkdir(vault, { recursive: true })
  // Ingest tries Crossref; force a deterministic offline fallback.
  vi.stubGlobal('fetch', async () => {
    throw new Error('offline test')
  })
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(root, { recursive: true, force: true })
})

describe('import → vault publish failure recovery', () => {
  it('reports failure (not created), then republishes on retry of the same PDF', async () => {
    const gateway = makeGateway()
    const papersDir = vaultPaths(vault).papersDir
    // Inject a publish failure: the vault Papers path is occupied by a file.
    rmSync(papersDir, { recursive: true, force: true })
    writeFileSync(papersDir, 'not a directory', 'utf8')

    await expect(gateway.importFile(sourcePdf)).rejects.toMatchObject({
      code: 'ERR_VAULT_PUBLISH',
    })

    // Repair the vault layout, then retry the exact same PDF. Ingest sees the
    // legacy duplicate; gateway must still re-publish it into the vault.
    rmSync(papersDir, { force: true })
    await mkdir(papersDir, { recursive: true })
    const recovered = await gateway.importFile(sourcePdf)
    expect(recovered.status).toBe('created')
    const id = recovered.record.id
    expect(existsSync(noteFilePath(vault, id))).toBe(true)
    expect(existsSync(pdfFilePath(vault, id))).toBe(true)

    // A third import is now a true duplicate: note stays untouched.
    const again = await gateway.importFile(sourcePdf)
    expect(again.status).toBe('duplicate')
    expect(existsSync(noteFilePath(vault, id))).toBe(true)
  })
})
