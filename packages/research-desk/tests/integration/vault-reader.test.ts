import fs from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { noteFilePath, pdfFilePath, vaultPaths } from '../../src/host/vault/config'
import { renderNote } from '../../src/host/vault/note'
import { createVaultReader } from '../../src/host/vault/reader'

const fixtures = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures')
const keshav = path.join(fixtures, 'keshav-2007-how-to-read-a-paper.pdf')
const hasKeshav = fs.existsSync(keshav)

let root: string
let vault: string

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'rd-vreader-'))
  vault = path.join(root, 'vault')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe.skipIf(!hasKeshav)('vault reader', () => {
  async function prepare(id: string): Promise<void> {
    const dir = path.join(vaultPaths(vault).papersDir, id)
    await mkdir(dir, { recursive: true })
    fs.copyFileSync(keshav, pdfFilePath(vault, id))
    await writeFile(
      noteFilePath(vault, id),
      renderNote({
        id,
        title: 'How to Read a Paper',
        authors: ['S. Keshav'],
        year: 2007,
        tags: ['教程'],
        pdfPath: `Research/Papers/${id}/${id}.pdf`,
      }),
      'utf8',
    )
  }

  it('opens a vault paper, serves pages and PDF chunks, and caches the parse', async () => {
    await prepare('2007-keshav-how-read')
    const reader = createVaultReader(vault)
    expect(reader.has('2007-keshav-how-read')).toBe(true)
    expect(reader.has('nope')).toBe(false)

    const opened = await reader.open('2007-keshav-how-read')
    expect(opened.record.title).toBe('How to Read a Paper')
    expect(opened.pageCount).toBe(3)
    expect(opened.page.text.length).toBeGreaterThan(100)
    expect(opened.pdfSize).toBeGreaterThan(1000)

    const second = await reader.page('2007-keshav-how-read', 2)
    expect(second.page.page).toBe(2)
    expect(second.pageCount).toBe(3)

    const chunk = await reader.pdfChunk('2007-keshav-how-read', 0, 4096)
    expect(chunk.size).toBe(opened.pdfSize)
    expect(chunk.bytesRead).toBe(4096)
    expect(Buffer.from(chunk.base64, 'base64').length).toBe(4096)

    // parse cache is written under the vault's .research-desk directory
    const cacheFile = path.join(vaultPaths(vault).cacheDir, 'parse', '2007-keshav-how-read.json')
    const cache = JSON.parse(await readFile(cacheFile, 'utf8')) as { mtimeMs: number }
    expect(cache.mtimeMs).toBeGreaterThan(0)
  })

  it('reports missing PDFs clearly', async () => {
    const dir = path.join(vaultPaths(vault).papersDir, 'x')
    await mkdir(dir, { recursive: true })
    await writeFile(
      noteFilePath(vault, 'x'),
      renderNote({ id: 'x', title: 'X', authors: [] }),
      'utf8',
    )
    const reader = createVaultReader(vault)
    await expect(reader.open('x')).rejects.toThrow(/PDF/)
  })
})
