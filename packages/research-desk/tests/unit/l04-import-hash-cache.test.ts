import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { HttpClient } from '../../src/host/ingest/metadata'
import type { AnalyzedPdf } from '../../src/host/ingest/paper'
import { createNativeImporter } from '../../src/host/vault/native-import'
import { createWorkspace, scanWorkspace } from '../../src/host/vault/workspace'
import type { WorkspacePaper } from '../../src/shared/workspace'

const roots: string[] = []

function note(id: string, title: string): string {
  return [
    '---',
    `id: ${id}`,
    `title: "${title}"`,
    'authors:',
    '  - Alice',
    'year: 2025',
    'tags: []',
    'status: 待读',
    'summary: none',
    `pdf_path: Research/Papers/${id}/${id}.pdf`,
    '---',
    '',
    `# ${title}`,
    '',
  ].join('\n')
}

function seedVault(count: number): { root: string; vault: string; papers: Map<string, string> } {
  const root = mkdtempSync(path.join(os.tmpdir(), 'rd-l04-'))
  roots.push(root)
  const vault = path.join(root, 'vault')
  const papers = new Map<string, string>()
  for (let index = 0; index < count; index += 1) {
    const id = `p${String(index).padStart(3, '0')}`
    const dir = path.join(vault, 'Research', 'Papers', id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, `${id}.md`), note(id, `Paper ${id}`), 'utf8')
    const bytes = `%PDF-1.4 fixture ${id}`
    writeFileSync(path.join(dir, `${id}.pdf`), bytes, 'utf8')
    papers.set(id, bytes)
  }
  return { root, vault, papers }
}

function analyzeFor(pdfPath: string, title: string, doi?: string): AnalyzedPdf {
  const bytes = readFileSync(pdfPath)
  return {
    bytes,
    sha1: createHash('sha1').update(bytes).digest('hex'),
    sha256: createHash('sha256').update(bytes).digest('hex'),
    parsed: {
      pageCount: 1,
      quality: { level: 'high', reasons: [] },
      pages: [{ page: 1, text: 'fixture', chars: 7 }],
      metadata: {},
    },
    meta: {
      title,
      authors: ['Ada Lovelace'],
      year: 2026,
      ...(doi === undefined ? {} : { doi }),
      source: 'pdf',
    },
    classification: { labels: [] },
  } as unknown as AnalyzedPdf
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('L04 native import content-fingerprint reuse', () => {
  it('imports a mixed 10-file batch into a 500-paper vault with one hash pass and no overwrite', async () => {
    const { root, vault } = seedVault(500)
    const inputs = path.join(root, 'inputs')
    mkdirSync(inputs, { recursive: true })
    const existingBytes = readFileSync(path.join(vault, 'Research', 'Papers', 'p250', 'p250.pdf'))
    const make = (name: string, content: Buffer): string => {
      const file = path.join(inputs, name)
      writeFileSync(file, content)
      return file
    }
    const job = (file: string, title: string, doi?: string) => ({ file, title, doi })

    const d0 = make('d0.pdf', existingBytes)
    const n1 = make('n1.pdf', Buffer.from('%PDF-1.4 brand new paper one'))
    const n1Copy = make('n1-copy.pdf', Buffer.from('%PDF-1.4 brand new paper one'))
    const n1Conflict = make('n1-conflict.pdf', Buffer.from('%PDF-1.4 same DOI but different bytes'))
    const sameTitleA = make('same-title-a.pdf', Buffer.from('%PDF-1.4 same title A'))
    const sameTitleB = make('same-title-b.pdf', Buffer.from('%PDF-1.4 same title B'))
    const extras = [1, 2, 3, 4].map((index) =>
      make(`extra-${index}.pdf`, Buffer.from(`%PDF-1.4 extra body ${index}`)),
    )
    const jobs = [
      job(d0, 'Existing duplicate'),
      job(n1, 'Brand New One', '10.1000/one'),
      job(n1Copy, 'Copy with different metadata'),
      job(n1Conflict, 'Conflict title', '10.1000/one'),
      job(sameTitleA, 'Same Title', '10.1000/same-a'),
      job(sameTitleB, 'Same Title', '10.1000/same-b'),
      ...extras.map((file, index) => job(file, `Extra ${index + 1}`, `10.1000/extra-${index}`)),
    ] as const
    expect(jobs).toHaveLength(10)

    const hashCalls: string[] = []
    let scanCalls = 0
    const hashFile = async (file: string): Promise<string> => {
      hashCalls.push(file)
      return createHash('sha256').update(readFileSync(file)).digest('hex')
    }
    const importer = createNativeImporter({
      vaultRoot: vault,
      http: {
        fetchJson: async () => {
          throw new Error('offline')
        },
      } as HttpClient,
      now: () => new Date('2026-12-24T00:00:00.000Z'),
      hashFile,
      scan: (vaultRoot) => {
        scanCalls += 1
        return scanWorkspace(vaultRoot)
      },
      analyze: async ({ pdfPath }) => {
        const entry = jobs.find((candidate) => candidate.file === pdfPath)
        if (entry === undefined) {
          return analyzeFor(pdfPath, `Metadata for ${path.basename(pdfPath, '.pdf')}`)
        }
        return analyzeFor(entry.file, entry.title, entry.doi)
      },
    })

    const statuses: string[] = []
    for (const entry of jobs) {
      try {
        const result = await importer.importFile(entry.file)
        statuses.push(result.status)
      } catch (error) {
        const code = (error as { code?: string }).code
        statuses.push(code === 'ERR_DUPLICATE' ? 'conflict' : `error:${String(code)}`)
      }
    }
    expect(statuses).toEqual([
      'duplicate',
      'created',
      'duplicate',
      'conflict',
      'created',
      'created',
      'created',
      'created',
      'created',
      'created',
    ])
    // First import warms the hashes up to the matching existing paper; later
    // imports finish the single pass and then reuse verified entries. The
    // vault PDFs are never rehashed for each of the 10 inputs.
    expect(hashCalls.length).toBe(500)
    expect(new Set(hashCalls).size).toBe(500)
    expect(scanCalls).toBe(1)

    const service = createWorkspace({ vaultRoot: () => vault, source: () => 'setting' })
    const after = service.query({ limit: 500 })
    expect(after.totalAll).toBe(507)
    const allItems: WorkspacePaper[] = []
    let cursor: string | undefined
    for (;;) {
      const page = service.query({
        limit: 200,
        ...(cursor === undefined ? {} : { cursor }),
      })
      allItems.push(...page.items)
      if (page.nextCursor === null) break
      cursor = page.nextCursor
    }
    expect(allItems).toHaveLength(507)
    const titles = allItems.map((paper) => paper.title)
    expect(titles.filter((title) => title === 'Same Title')).toHaveLength(2)
    expect(titles).toContain('Brand New One')
    expect(titles.filter((title) => title === 'Paper p250')).toHaveLength(1)
    const p250 = allItems.find((paper) => paper.id === 'p250')
    expect(readFileSync(p250?.pdfPath ?? '', 'utf8')).toBe(existingBytes.toString('utf8'))
    const sameTitleIds = allItems
      .filter((paper) => paper.title === 'Same Title')
      .map((paper) => paper.id)
    expect(new Set(sameTitleIds).size).toBe(2)

    // External replacement: the cached hash must not be trusted once the PDF
    // identity changes. Importing the replacement bytes is a duplicate of the
    // paper at that path, and the replaced-on-disk content was rehashed once.
    const replacedBytes = Buffer.from('%PDF-1.4 replaced external bytes')
    const replacedPath = path.join(vault, 'Research', 'Papers', 'p300', 'p300.pdf')
    writeFileSync(replacedPath, replacedBytes)
    const replacement = path.join(inputs, 'replacement.pdf')
    writeFileSync(replacement, replacedBytes)
    const callsBefore = hashCalls.length
    const replaced = await importer.importFile(replacement)
    expect(replaced.status).toBe('duplicate')
    expect(replaced.duplicateOf).toBe('p300')
    expect(hashCalls.length).toBe(callsBefore + 1)
    expect(hashCalls[hashCalls.length - 1]).toBe(replacedPath)
    expect(scanCalls).toBeLessThanOrEqual(2)

    // The old bytes are no longer in the vault: importing them creates a new
    // paper instead of wrongly matching the stale cached hash of p300.
    const oldVersion = path.join(inputs, 'old-p300.pdf')
    writeFileSync(oldVersion, Buffer.from('%PDF-1.4 fixture p300'))
    const oldResult = await importer.importFile(oldVersion)
    expect(oldResult.status).toBe('created')
    expect(oldResult.record.id).not.toBe('p300')
    expect(service.query({ limit: 500 }).totalAll).toBe(508)
    expect(scanCalls).toBeLessThanOrEqual(2)
  }, 90_000)

  it('uses one parsed index for adjacent imports and rebuilds it once on external rewrite/add/delete', async () => {
    const { root, vault } = seedVault(3)
    const inputs = path.join(root, 'inputs')
    mkdirSync(inputs, { recursive: true })
    const make = (name: string, content: Buffer): string => {
      const file = path.join(inputs, name)
      writeFileSync(file, content)
      return file
    }
    const first = make('first.pdf', Buffer.from('%PDF-1.4 first incremental'))
    const second = make('second.pdf', Buffer.from('%PDF-1.4 second incremental'))
    const rewriteDoi = make('rewrite-doi.pdf', Buffer.from('%PDF-1.4 rewrite DOI probe'))
    const externalAdditionCopy = make(
      'external-addition-copy.pdf',
      Buffer.from('%PDF-1.4 external addition bytes'),
    )
    const oldP002Copy = make(
      'old-p002-copy.pdf',
      readFileSync(path.join(vault, 'Research', 'Papers', 'p002', 'p002.pdf')),
    )
    const metadata = new Map<string, { title: string; doi?: string }>([
      [first, { title: 'First Incremental' }],
      [second, { title: 'Second Incremental' }],
      [rewriteDoi, { title: 'Rewrite DOI Conflict', doi: '10.2000/rewritten' }],
      [externalAdditionCopy, { title: 'Copy metadata ignored' }],
      [oldP002Copy, { title: 'Recreated P002' }],
    ])
    const hashCalls: string[] = []
    let scanCalls = 0
    const importer = createNativeImporter({
      vaultRoot: vault,
      http: {
        fetchJson: async () => {
          throw new Error('offline')
        },
      } as HttpClient,
      now: () => new Date('2026-12-24T00:00:00.000Z'),
      hashFile: async (file) => {
        hashCalls.push(file)
        return createHash('sha256').update(readFileSync(file)).digest('hex')
      },
      scan: (vaultRoot) => {
        scanCalls += 1
        return scanWorkspace(vaultRoot)
      },
      analyze: async ({ pdfPath }) => {
        const entry = metadata.get(pdfPath)
        return analyzeFor(pdfPath, entry?.title ?? 'Unknown', entry?.doi)
      },
    })

    const firstResult = await importer.importFile(first)
    const secondResult = await importer.importFile(second)
    expect(firstResult.status).toBe('created')
    expect(secondResult.status).toBe('created')
    expect(firstResult.record.id).not.toBe(secondResult.record.id)
    expect(scanCalls).toBe(1)
    expect(
      createWorkspace({ vaultRoot: () => vault, source: () => 'setting' }).query({
        limit: 50,
        fresh: true,
      }).totalAll,
    ).toBe(5)

    // External note rewrite: next import rebuilds once and sees the new DOI.
    const p000 = path.join(vault, 'Research', 'Papers', 'p000', 'p000.md')
    writeFileSync(
      p000,
      readFileSync(p000, 'utf8').replace('pdf_path:', 'doi: 10.2000/rewritten\npdf_path:'),
      'utf8',
    )
    await expect(importer.importFile(rewriteDoi)).rejects.toMatchObject({
      code: 'ERR_DUPLICATE',
    })
    expect(scanCalls).toBe(2)
    expect(readFileSync(path.join(vault, 'Research', 'Papers', 'p000', 'p000.pdf'), 'utf8')).toBe(
      '%PDF-1.4 fixture p000',
    )

    // External new paper directory: the next import discovers it and treats
    // identical bytes as a duplicate without importing another copy.
    const p999Dir = path.join(vault, 'Research', 'Papers', 'p999')
    mkdirSync(p999Dir, { recursive: true })
    writeFileSync(path.join(p999Dir, 'p999.md'), note('p999', 'External Addition'), 'utf8')
    writeFileSync(path.join(p999Dir, 'p999.pdf'), Buffer.from('%PDF-1.4 external addition bytes'))
    const duplicate = await importer.importFile(externalAdditionCopy)
    expect(duplicate.status).toBe('duplicate')
    expect(duplicate.duplicateOf).toBe('p999')
    expect(scanCalls).toBe(3)
    expect(
      createWorkspace({ vaultRoot: () => vault, source: () => 'setting' }).query({
        limit: 50,
        fresh: true,
      }).totalAll,
    ).toBe(6)

    // External deletion: stale cached identity must not turn the old bytes
    // into a duplicate or block a new publication.
    rmSync(path.join(vault, 'Research', 'Papers', 'p002'), { recursive: true, force: true })
    const recreated = await importer.importFile(oldP002Copy)
    expect(recreated.status).toBe('created')
    expect(recreated.record.id).not.toBe('p002')
    expect(scanCalls).toBe(4)
    expect(
      createWorkspace({ vaultRoot: () => vault, source: () => 'setting' }).query({
        limit: 50,
        fresh: true,
      }).totalAll,
    ).toBe(6)
  }, 30_000)

  it('does not stamp a directory signature across a concurrent external addition after publish', async () => {
    const { root, vault } = seedVault(2)
    const inputs = path.join(root, 'inputs')
    mkdirSync(inputs, { recursive: true })
    const make = (name: string, content: Buffer): string => {
      const file = path.join(inputs, name)
      writeFileSync(file, content)
      return file
    }
    const externalBytes = Buffer.from('%PDF-1.4 concurrently added external paper')
    const own = make('own.pdf', Buffer.from('%PDF-1.4 own import in race window'))
    const externalCopy = make('external-copy.pdf', externalBytes)
    const afterWindow = make('after-window.pdf', Buffer.from('%PDF-1.4 after race window'))
    const afterWindowCopy = make('after-window-copy.pdf', readFileSync(afterWindow))
    const metadata = new Map<string, { title: string }>([
      [own, { title: 'Own Import In Window' }],
      [externalCopy, { title: 'External Copy' }],
      [afterWindow, { title: 'After Window Incremental' }],
      [afterWindowCopy, { title: 'After Window Copy' }],
    ])
    let scanCalls = 0
    let hookCalls = 0
    const importer = createNativeImporter({
      vaultRoot: vault,
      http: {
        fetchJson: async () => {
          throw new Error('offline')
        },
      } as HttpClient,
      now: () => new Date('2026-12-24T00:00:00.000Z'),
      scan: (vaultRoot) => {
        scanCalls += 1
        return scanWorkspace(vaultRoot)
      },
      analyze: async ({ pdfPath }) =>
        analyzeFor(pdfPath, metadata.get(pdfPath)?.title ?? 'Unknown'),
      afterPublish: ({ vaultRoot }) => {
        hookCalls += 1
        if (hookCalls !== 1) return
        // External editor adds another paper after our publish returned but
        // before the importer stamps its cache signature.
        const externalDir = path.join(vaultRoot, 'Research', 'Papers', 'p777')
        mkdirSync(externalDir, { recursive: true })
        writeFileSync(
          path.join(externalDir, 'p777.md'),
          note('p777', 'Concurrent External Addition'),
          'utf8',
        )
        writeFileSync(path.join(externalDir, 'p777.pdf'), externalBytes)
      },
    })

    const ownResult = await importer.importFile(own)
    expect(ownResult.status).toBe('created')
    expect(hookCalls).toBe(1)
    expect(scanCalls).toBe(1)

    // The cache must not have stamped the post-publication (foreign) signature.
    // The next import rebuilds once and sees p777 for duplicate detection.
    const duplicateExternal = await importer.importFile(externalCopy)
    expect(duplicateExternal.status).toBe('duplicate')
    expect(duplicateExternal.duplicateOf).toBe('p777')
    expect(scanCalls).toBe(2)

    // Normal imports after the rebuilt index stay incremental again.
    const incremental = await importer.importFile(afterWindow)
    expect(incremental.status).toBe('created')
    expect(incremental.record.id).not.toBe(ownResult.record.id)
    expect(incremental.record.id).not.toBe('p777')
    expect(scanCalls).toBe(2)
    const duplicateIncremental = await importer.importFile(afterWindowCopy)
    expect(duplicateIncremental.status).toBe('duplicate')
    expect(duplicateIncremental.duplicateOf).toBe(incremental.record.id)
    expect(scanCalls).toBe(2)
    expect(hookCalls).toBe(2)
    expect(
      createWorkspace({ vaultRoot: () => vault, source: () => 'setting' }).query({
        limit: 50,
        fresh: true,
      }).totalAll,
    ).toBe(5)
  }, 30_000)
})
