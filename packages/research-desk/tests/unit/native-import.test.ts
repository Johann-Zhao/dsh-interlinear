import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createNativeImporter } from '../../src/host/vault/native-import'
import { createWorkspace } from '../../src/host/vault/workspace'

let root = ''
let vault = ''
let service: ReturnType<typeof createWorkspace>

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'rd-native-'))
  vault = path.join(root, 'vault')
  service = createWorkspace({ vaultRoot: () => vault, source: () => 'setting' })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function importerFor(file: string, meta: { title: string; doi?: string }) {
  const bytes = readFileSync(file)
  return createNativeImporter({
    vaultRoot: vault,
    http: {
      fetchJson: async () => {
        throw new Error('offline')
      },
    },
    now: () => new Date('2026-12-19T00:00:00.000Z'),
    analyze: async () =>
      ({
        bytes,
        sha1: createHash('sha1').update(bytes).digest('hex'),
        sha256: createHash('sha256').update(bytes).digest('hex'),
        parsed: {
          pageCount: 4,
          quality: { level: 'high', reasons: [] },
          pages: [{ page: 1, text: 'text', chars: 4 }],
          metadata: {},
        },
        meta: {
          title: meta.title,
          authors: ['Ada Lovelace'],
          year: 2025,
          ...(meta.doi === undefined ? {} : { doi: meta.doi }),
          source: 'pdf',
        },
        classification: { labels: ['auto-should-not-write'] },
      }) as never,
  })
}

describe('vault-native import', () => {
  it('creates only vault files, keeps classification as a non-persisted suggestion, and is idempotent by bytes', async () => {
    const source = path.join(root, 'input.pdf')
    writeFileSync(source, '%PDF-1.4 first version bytes')
    const first = await importerFor(source, {
      title: 'Fast Robot Control',
      doi: '10.1000/ABC',
    }).importFile(source)
    expect(first.status).toBe('created')
    expect(service.query({}).totalAll).toBe(1)
    const paper = service.query({}).items[0]
    expect(paper?.tags).toEqual([])
    expect(readFileSync(paper?.notePath ?? '', 'utf8')).toContain('Fast Robot Control')
    expect(readFileSync(paper?.pdfPath ?? '').toString()).toBe('%PDF-1.4 first version bytes')
    expect(service.query({}).issues.some((issue) => issue.code === 'pdf-missing')).toBe(false)
    const again = await importerFor(source, {
      title: 'Changed metadata ignored on duplicate',
      doi: '10.1000/abc',
    }).importFile(source)
    expect(again.status).toBe('duplicate')
    expect(service.query({}).totalAll).toBe(1)
  })

  it('rejects same DOI with different bytes and leaves the original files untouched', async () => {
    const firstPath = path.join(root, 'v1.pdf')
    const secondPath = path.join(root, 'v2.pdf')
    writeFileSync(firstPath, '%PDF-1.4 same-length-A')
    writeFileSync(secondPath, '%PDF-1.4 same-length-B')
    await importerFor(firstPath, { title: 'A Paper', doi: '10.1000/same' }).importFile(firstPath)
    const original = service.query({}).items[0]
    const noteBefore = readFileSync(original?.notePath ?? '', 'utf8')
    const pdfBefore = readFileSync(original?.pdfPath ?? '')
    await expect(
      importerFor(secondPath, { title: 'A Paper', doi: '10.1000/same' }).importFile(secondPath),
    ).rejects.toMatchObject({ code: 'ERR_DUPLICATE' })
    expect(readFileSync(original?.notePath ?? '', 'utf8')).toBe(noteBefore)
    expect(readFileSync(original?.pdfPath ?? '')).toEqual(pdfBefore)
    expect(service.query({}).totalAll).toBe(1)
  })

  it('allocates distinct ids from the current vault without a legacy library', async () => {
    const a = path.join(root, 'a.pdf')
    const b = path.join(root, 'b.pdf')
    writeFileSync(a, '%PDF-1.4 alpha')
    writeFileSync(b, '%PDF-1.4 beta')
    const one = await importerFor(a, { title: 'Diagnosis Paper', doi: '10.1000/one' }).importFile(a)
    const two = await importerFor(b, { title: 'Diagnosis Paper', doi: '10.1000/two' }).importFile(b)
    expect(one.record.id).not.toBe(two.record.id)
    expect(service.query({}).totalAll).toBe(2)
  })
})
