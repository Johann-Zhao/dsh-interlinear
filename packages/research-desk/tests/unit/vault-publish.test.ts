import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { noteFilePath, pdfFilePath, vaultPaths } from '../../src/host/vault/config'
import { parseNote } from '../../src/host/vault/note'
import { ensureVaultPdf, publishImportedPaper } from '../../src/host/vault/publish'
import type { PaperRecord } from '../../src/shared/library'

let root: string
let vault: string
let sourcePdf: string

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'rd-publish-'))
  vault = path.join(root, 'vault')
  sourcePdf = path.join(root, 'paper.pdf')
  await writeFile(sourcePdf, '%PDF-1.4 fake', 'utf8')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function record(overrides: Partial<PaperRecord> = {}): PaperRecord {
  return {
    schema: 1,
    id: '2024-demo',
    title: 'Demo Paper',
    authors: ['Ada Lovelace'],
    year: 2024,
    venue: 'Journal of Demos',
    doi: '10.1000/demo',
    labels: ['fault-diagnosis'],
    parseQuality: 'high',
    archiveState: 'unread',
    readingState: 'unread',
    tier: 'close',
    passes: [],
    humanFields: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('publishImportedPaper', () => {
  it('writes the note contract and copies the PDF into the vault', async () => {
    const result = publishImportedPaper(vault, record(), sourcePdf)
    expect(result.created).toBe(true)
    expect(existsSync(noteFilePath(vault, '2024-demo'))).toBe(true)
    expect(existsSync(pdfFilePath(vault, '2024-demo'))).toBe(true)

    const parsed = parseNote(await readFile(noteFilePath(vault, '2024-demo'), 'utf8'))
    expect(parsed.frontmatter).toMatchObject({
      schema: 2,
      id: '2024-demo',
      title: 'Demo Paper',
      year: 2024,
      venue: 'Journal of Demos',
      doi: '10.1000/demo',
      parse_quality: 'high',
      status: '待读',
      summary: 'none',
      pdf_path: 'Research/Papers/2024-demo/2024-demo.pdf',
    })
    expect(parsed.body).toContain('## 摘要')
    expect(parsed.body).toContain('## 高亮')
    expect(parsed.body).toContain('## AI 摘录')
  })

  it('is idempotent and never overwrites an existing note', async () => {
    publishImportedPaper(vault, record(), sourcePdf)
    const noteFile = noteFilePath(vault, '2024-demo')
    await writeFile(noteFile, `${await readFile(noteFile, 'utf8')}\n用户自己的补充\n`, 'utf8')

    const again = publishImportedPaper(vault, record(), sourcePdf)
    expect(again.created).toBe(false)
    expect(await readFile(noteFile, 'utf8')).toContain('用户自己的补充')
  })

  it('still writes the note when the PDF source is missing', async () => {
    const result = publishImportedPaper(
      vault,
      record({ pdfPath: undefined }),
      path.join(root, 'nope.pdf'),
    )
    expect(result.created).toBe(true)
    expect(existsSync(noteFilePath(vault, '2024-demo'))).toBe(true)
    expect(existsSync(pdfFilePath(vault, '2024-demo'))).toBe(false)
  })

  it('copies from the ingest source even when pdfPath is store-relative (regression)', async () => {
    // Ingest records `Papers/<id>/paper.pdf` relative to the legacy store; that
    // relative string is not a filesystem path from the plugin's cwd.
    const result = publishImportedPaper(
      vault,
      record({ pdfPath: 'Papers/2024-demo/paper.pdf' }),
      sourcePdf,
    )
    expect(result.created).toBe(true)
    expect(existsSync(pdfFilePath(vault, '2024-demo'))).toBe(true)
  })

  it('ensureVaultPdf heals a vault note whose PDF was never copied', async () => {
    const legacy = path.join(root, 'legacy-paper.pdf')
    await writeFile(legacy, '%PDF-1.4 legacy', 'utf8')
    // Note exists but PDF is missing.
    const published = publishImportedPaper(
      vault,
      record({ pdfPath: undefined }),
      path.join(root, 'nope.pdf'),
    )
    expect(published.created).toBe(true)
    expect(existsSync(pdfFilePath(vault, '2024-demo'))).toBe(false)

    const healed = ensureVaultPdf(vault, '2024-demo', [undefined, legacy])
    expect(healed).toBe(pdfFilePath(vault, '2024-demo'))
    expect(existsSync(healed as string)).toBe(true)
    // Idempotent: a second call keeps the existing file.
    expect(ensureVaultPdf(vault, '2024-demo', [legacy])).toBe(healed)
  })

  it('creates the vault layout on a fresh directory', async () => {
    const fresh = path.join(root, 'fresh-vault')
    await mkdir(fresh, { recursive: true })
    publishImportedPaper(fresh, record(), sourcePdf)
    expect(existsSync(vaultPaths(fresh).papersDir)).toBe(true)
  })
})
