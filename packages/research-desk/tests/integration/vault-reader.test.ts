import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { noteFilePath, pdfFilePath, vaultPaths } from '../../src/host/vault/config'
import { renderNote } from '../../src/host/vault/note'
import { createVaultReader } from '../../src/host/vault/reader'
import {
  buildFixturePaper,
  READING_FIXTURE_PAGES,
  READING_FIXTURE_TITLE,
} from '../helpers/generated-paper'

let root: string
let vault: string
let paperBytes: Buffer

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'rd-vreader-'))
  vault = path.join(root, 'vault')
  paperBytes = buildFixturePaper()
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('vault reader', () => {
  async function prepare(id: string): Promise<void> {
    const dir = path.join(vaultPaths(vault).papersDir, id)
    await mkdir(dir, { recursive: true })
    await writeFile(pdfFilePath(vault, id), paperBytes)
    await writeFile(
      noteFilePath(vault, id),
      renderNote({
        id,
        title: READING_FIXTURE_TITLE,
        authors: ['Ada Lovelace', 'Alan Turing'],
        year: 2024,
        tags: ['教程'],
        pdfPath: `Research/Papers/${id}/${id}.pdf`,
      }),
      'utf8',
    )
  }

  it('opens a vault paper, serves pages and PDF chunks, and caches the parse', async () => {
    const id = '2024-generated-fixture'
    await prepare(id)
    const reader = createVaultReader(vault)
    expect(reader.has(id)).toBe(true)
    expect(reader.has('nope')).toBe(false)

    const opened = await reader.open(id)
    expect(opened.record.title).toBe(READING_FIXTURE_TITLE)
    expect(opened.pageCount).toBe(READING_FIXTURE_PAGES)
    expect(opened.page.text.length).toBeGreaterThan(100)
    expect(opened.pdfSize).toBeGreaterThan(1000)

    const second = await reader.page(id, 2)
    expect(second.page.page).toBe(2)
    expect(second.pageCount).toBe(READING_FIXTURE_PAGES)

    const chunk = await reader.pdfChunk(id, 0, 4096)
    expect(chunk.size).toBe(opened.pdfSize)
    expect(chunk.bytesRead).toBe(4096)
    expect(Buffer.from(chunk.base64, 'base64').length).toBe(4096)

    // parse cache is written under the vault's .research-desk directory
    const cacheFile = path.join(vaultPaths(vault).cacheDir, 'parse', `${id}.json`)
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
