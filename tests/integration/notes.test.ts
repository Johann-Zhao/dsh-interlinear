import fs from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { VerifiedClaim } from '../../src/host/evidence/binder'
import { saveReadingNotes } from '../../src/host/notes/service'
import { LibraryStore } from '../../src/host/store/library'
import type { PaperMeta } from '../../src/shared/library'

const meta: PaperMeta = {
  title: 'Rolling element bearing diagnostics — A tutorial',
  authors: ['Randall, S.'],
  year: 2011,
  source: 'crossref',
}

const claim = (overrides: Partial<VerifiedClaim>): VerifiedClaim => ({
  id: 'c1',
  text: '背景条目',
  quote: 'bearing diagnostics',
  page: 1,
  verified: true,
  ...overrides,
})

let root: string
let store: LibraryStore

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'research-desk-notes-'))
  store = new LibraryStore({ root, now: () => new Date('2026-10-20T00:00:00.000Z') })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('saveReadingNotes', () => {
  it('writes the 5C body, claims.json, gate fields and advances the state', async () => {
    const paper = await store.create({ meta })
    const result = await saveReadingNotes(
      { store },
      {
        id: paper.id,
        fiveC: {
          category: '方法',
          context: [claim({ id: 'ctx-1' })],
          contributions: [claim({ id: 'ctb-1', quote: 'envelope spectrum', page: 2 })],
          stats: {
            total: 2,
            verified: 2,
            dropped: 0,
            exact: 2,
            normalized: 0,
            substring: 0,
            pageMismatch: 0,
          },
          promptVersion: 'fivec-v1',
        },
        human: {
          correctness: '假设成立，方法值得读',
          clarity: '结构清晰',
          decision: 'read',
        },
        nextStep: '回答 3.2 节：作者为何选包络谱？',
        advanceTo: 'pass1_done',
      },
    )

    expect(result.record.readingState).toBe('pass1_done')
    expect(result.record.humanFields).toEqual(['correctness', 'clarity', 'decision'])
    expect(result.record.nextStep).toContain('包络谱')
    expect(result.body).toContain('## 速览卡（第一遍）')
    expect(result.body).toContain('### Contributions')
    expect(result.body).toContain('> bearing diagnostics')
    expect(result.body).toContain('假设成立，方法值得读')

    expect(result.claimsPath).toBe(`Papers/${paper.id}/claims.json`)
    const claimsRaw = JSON.parse(
      await readFile(store.absolute(result.claimsPath ?? ''), 'utf8'),
    ) as { schema: number; claims: unknown[]; promptVersion: string }
    expect(claimsRaw.schema).toBe(1)
    expect(claimsRaw.claims).toHaveLength(2)
    expect(claimsRaw.promptVersion).toBe('fivec-v1')

    const markdown = await store.getMarkdown(paper.id)
    expect(markdown?.body).toContain('## 下一步')
    expect(markdown?.record.readingState).toBe('pass1_done')
    expect(fs.existsSync(store.absolute(`Papers/${paper.id}/paper.md`))).toBe(true)
  })

  it('refuses to advance when human gate fields are missing', async () => {
    const paper = await store.create({ meta })
    await expect(
      saveReadingNotes(
        { store },
        {
          id: paper.id,
          human: { correctness: '还行' },
          advanceTo: 'pass1_done',
        },
      ),
    ).rejects.toMatchObject({
      code: 'ERR_VALIDATION',
      message: expect.stringContaining('clarity'),
    })
  })

  it('never counts empty human strings as filled fields', async () => {
    const paper = await store.create({ meta })
    const result = await saveReadingNotes(
      { store },
      { id: paper.id, human: { correctness: '   ', clarity: 'ok', decision: 'maybe' } },
    )
    expect(result.record.humanFields).toEqual(['clarity', 'decision'])
    expect(result.body).toContain('（待填）')
  })

  it('reports a missing paper clearly', async () => {
    await expect(saveReadingNotes({ store }, { id: 'missing' })).rejects.toMatchObject({
      code: 'ERR_NOT_FOUND',
    })
  })
})
