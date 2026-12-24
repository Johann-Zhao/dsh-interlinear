import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { HttpClient } from '../../src/host/ingest/metadata'
import type { AnalyzedPdf } from '../../src/host/ingest/paper'
import { createNativeImporter } from '../../src/host/vault/native-import'
import { createWorkspace } from '../../src/host/vault/workspace'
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

    // The old bytes are no longer in the vault: importing them creates a new
    // paper instead of wrongly matching the stale cached hash of p300.
    const oldVersion = path.join(inputs, 'old-p300.pdf')
    writeFileSync(oldVersion, Buffer.from('%PDF-1.4 fixture p300'))
    const oldResult = await importer.importFile(oldVersion)
    expect(oldResult.status).toBe('created')
    expect(oldResult.record.id).not.toBe('p300')
    expect(service.query({ limit: 500 }).totalAll).toBe(508)
  }, 90_000)
})
