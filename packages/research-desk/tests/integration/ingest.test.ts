import fs from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { HttpClient } from '../../src/host/ingest/metadata'
import { ingestPdfFile, sha1Hex } from '../../src/host/ingest/paper'
import { LibraryStore } from '../../src/host/store/library'

const fixtures = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures')
const keshavPath = path.join(fixtures, 'keshav-2007-how-to-read-a-paper.pdf')
const hasKeshav = fs.existsSync(keshavPath)

const offline: HttpClient = {
  fetchJson: async () => {
    throw new Error('offline')
  },
}

let root: string
let store: LibraryStore

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'research-desk-ingest-'))
  store = new LibraryStore({ root })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('sha1Hex', () => {
  it('matches the known SHA-1 of "abc"', () => {
    expect(sha1Hex(new TextEncoder().encode('abc'))).toBe(
      'a9993e364706816aba3e25717850c26c9cd0d89d',
    )
  })
})

describe.skipIf(!hasKeshav)('ingestPdfFile', () => {
  it('imports a real paper with PDF metadata fallback, labels and a copied PDF', async () => {
    const result = await ingestPdfFile({ store, http: offline }, { pdfPath: keshavPath })
    expect(result.status).toBe('created')
    if (result.status !== 'created') return
    expect(result.record.title).toContain('How to Read a Paper')
    expect(result.record.pdfSha1).toHaveLength(40)
    expect(result.record.parseQuality).toBe('high')
    expect(result.quality.level).toBe('high')
    expect(result.pageCount).toBe(3)
    expect(result.record.labels.length).toBeGreaterThan(0)
    expect(result.record.readingState).toBe('unread')
    expect(result.record.tier).toBe('skim')
    expect(result.metadataSource).toBeDefined()

    const copied = store.absolute(result.record.pdfPath ?? '')
    expect(fs.existsSync(copied)).toBe(true)

    const reloaded = await store.get(result.record.id)
    expect(reloaded?.title).toBe(result.record.title)
    expect(reloaded?.labels).toEqual(result.record.labels)
  }, 60_000)

  it('is idempotent by content hash', async () => {
    const first = await ingestPdfFile({ store, http: offline }, { pdfPath: keshavPath })
    const second = await ingestPdfFile({ store, http: offline }, { pdfPath: keshavPath })
    expect(second.status).toBe('duplicate')
    if (second.status === 'duplicate' && first.status === 'created') {
      expect(second.duplicateOf).toBe(first.record.id)
    }
    expect(await store.list()).toHaveLength(1)
  }, 60_000)

  it('reports a missing file with a clear error code', async () => {
    await expect(
      ingestPdfFile(
        { store, http: offline },
        { pdfPath: path.join(fixtures, 'does-not-exist.pdf') },
      ),
    ).rejects.toMatchObject({ code: 'ERR_FILE_MISSING' })
  })
})
