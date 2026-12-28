import { mkdtemp, readdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LibraryStore } from '../../src/host/store/library'
import type { PaperMeta } from '../../src/shared/library'

const meta: PaperMeta = {
  title: 'Rolling element bearing diagnostics — A tutorial',
  authors: ['Randall, S.', 'Antoni, J.'],
  venue: 'Mechanical Systems and Signal Processing',
  year: 2011,
  doi: '10.1016/j.ymssp.2010.07.017',
  source: 'crossref',
}

let root: string
let store: LibraryStore

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'research-desk-store-'))
  store = new LibraryStore({ root, now: () => new Date('2026-10-20T00:00:00.000Z') })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('LibraryStore create/get/list', () => {
  it('creates a paper with a stable id and reads it back', async () => {
    const created = await store.create({
      meta,
      labels: ['fault-diagnosis'],
      primaryLabel: 'fault-diagnosis',
    })
    expect(created.id.startsWith('2011-randall-')).toBe(true)
    expect(created.readingState).toBe('unread')
    expect(created.tier).toBe('skim')

    const loaded = await store.get(created.id)
    expect(loaded?.title).toBe(meta.title)
    expect(loaded?.doi).toBe(meta.doi)
    expect(loaded?.humanFields).toEqual([])

    const summaries = await store.listSummaries()
    expect(summaries).toHaveLength(1)
    expect(summaries[0]?.id).toBe(created.id)
    expect(summaries[0]?.labels).toEqual(['fault-diagnosis'])
  })

  it('deduplicates ids for twice-imported papers', async () => {
    const first = await store.create({ meta })
    const second = await store.create({ meta })
    expect(second.id).toBe(`${first.id}-2`)
    expect(await store.list()).toHaveLength(2)
  })

  it('leaves no temporary files behind after atomic writes', async () => {
    const created = await store.create({ meta })
    const files = await readdir(store.absolute(`Papers/${created.id}`))
    expect(files).toEqual(['paper.md'])
  })
})

describe('LibraryStore update and state machine', () => {
  it('rejects skipping a pass', async () => {
    const created = await store.create({ meta })
    await expect(store.advance(created.id, 'pass2_done')).rejects.toMatchObject({
      code: 'ERR_VALIDATION',
    })
  })

  it('blocks a pass until the human fields are filled', async () => {
    const created = await store.create({ meta })
    await expect(store.advance(created.id, 'pass1_done')).rejects.toMatchObject({
      code: 'ERR_VALIDATION',
      message: expect.stringContaining('correctness'),
    })

    await store.update(created.id, {}, ['correctness', 'clarity', 'decision'])
    const advanced = await store.advance(created.id, 'pass1_done')
    expect(advanced.readingState).toBe('pass1_done')
  })

  it('rejects updates for unknown ids', async () => {
    await expect(store.update('missing', { title: 'x' })).rejects.toMatchObject({
      code: 'ERR_NOT_FOUND',
    })
  })
})

describe('LibraryStore dedupe lookups', () => {
  it('finds duplicates by DOI and by PDF hash', async () => {
    const created = await store.create({ meta, pdfSha1: 'abc123' })
    expect((await store.findDuplicate({ doi: meta.doi }))?.id).toBe(created.id)
    expect((await store.findDuplicate({ sha1: 'abc123' }))?.id).toBe(created.id)
    expect(await store.findDuplicate({ doi: '10.1000/nope' })).toBeUndefined()
  })
})
