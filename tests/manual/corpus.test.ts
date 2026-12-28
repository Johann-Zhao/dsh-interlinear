import fs from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { classifyByKeywords } from '../../src/host/classify/taxonomy'
import { extractDoi } from '../../src/host/ingest/metadata'
import { parsePdf } from '../../src/host/ingest/parse'

const corpusDir = process.env.RD_CORPUS

/**
 * Manual corpus check (not run by default):
 *   $env:RD_CORPUS='C:\path\to\papers'; npx vitest run tests/manual/corpus.test.ts
 * Reports parse quality for each real PDF so regressions on new publishers show up.
 */
describe.runIf(corpusDir !== undefined)('real corpus parse check', () => {
  it('parses every PDF in the corpus and reports quality', async () => {
    const dir = corpusDir as string
    const files = fs
      .readdirSync(dir)
      .filter((name) => name.toLowerCase().endsWith('.pdf'))
      .map((name) => path.join(dir, name))
    expect(files.length).toBeGreaterThan(0)

    const rows: string[] = []
    let failures = 0
    for (const file of files) {
      const started = Date.now()
      try {
        const parsed = await parsePdf(new Uint8Array(fs.readFileSync(file)))
        const elapsed = Date.now() - started
        const pageOne = parsed.pages[0]?.text ?? ''
        const doi = extractDoi(pageOne) ?? ''
        const labels = classifyByKeywords(
          parsed.pages
            .map((page) => page.text)
            .join(' ')
            .slice(0, 6000),
        )
        const title = parsed.metadata.title ?? pageOne.split('\n').slice(0, 3).join(' / ')
        rows.push(
          [
            path.basename(file).slice(0, 48),
            `pages=${parsed.pageCount}`,
            `chars=${parsed.quality.averageCharsPerPage}/页`,
            `quality=${parsed.quality.level}`,
            `doi=${doi || '-'}`,
            `labels=${labels.labels.join(',')}`,
            `ms=${elapsed}`,
            `title=${title.slice(0, 50)}`,
          ].join(' | '),
        )
      } catch (error) {
        failures += 1
        rows.push(
          `${path.basename(file)} | PARSE FAILED: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }
    console.log(`\n=== corpus check (${files.length} files) ===`)
    for (const row of rows) console.log(row)
    console.log('=== end corpus check ===\n')
    expect(files.length - failures).toBeGreaterThanOrEqual(Math.ceil(files.length * 0.8))
  }, 300_000)
})

describe.runIf(corpusDir !== undefined)('corpus ingest smoke', () => {
  it('imports the corpus into a temp library without crashing', async () => {
    const { LibraryStore } = await import('../../src/host/store/library')
    const { ingestPdfFile } = await import('../../src/host/ingest/paper')
    const dir = corpusDir as string
    const root = await mkdtemp(path.join(os.tmpdir(), 'rd-corpus-'))
    try {
      const store = new LibraryStore({ root })
      const http = {
        fetchJson: async () => {
          throw new Error('offline corpus check')
        },
      }
      const files = fs
        .readdirSync(dir)
        .filter((name) => name.toLowerCase().endsWith('.pdf'))
        .map((name) => path.join(dir, name))
      for (const file of files) {
        const result = await ingestPdfFile({ store, http }, { pdfPath: file })
        const saved = result.record
        console.log(
          `ingest ${path.basename(file).slice(0, 40)} => ${result.status} id=${saved.id} | title=${saved.title.slice(0, 46)} | authors=${saved.authors.join(';').slice(0, 34) || '-'} | year=${saved.year ?? '-'} | labels=${saved.labels.join(',')} | quality=${saved.parseQuality ?? '?'}`,
        )
      }
      const records = await store.list()
      console.log(`library size = ${records.length}`)
      expect(records.length).toBeGreaterThan(0)
      expect(await store.list()).toHaveLength(files.length)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 600_000)
})
