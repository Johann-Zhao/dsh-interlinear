import { existsSync, readdirSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { noteFilePath, pdfFilePath, vaultPaths } from '../../src/host/vault/config'
import { parseNote, renderNote } from '../../src/host/vault/note'
import { ensureVaultPdf, publishImportedPaper } from '../../src/host/vault/publish'
import { isAppError } from '../../src/shared/errors'
import type { PaperRecord } from '../../src/shared/library'

const SOURCE_PDF = '%PDF-1.4 fake'

let root: string
let vault: string
let sourcePdf: string

function thrownBy(fn: () => unknown): unknown {
  try {
    fn()
  } catch (error) {
    return error
  }
  throw new Error('expected function to throw')
}

function expectAppError(fn: () => unknown, code: string): Record<string, unknown> {
  const error = thrownBy(fn)
  expect(isAppError(error)).toBe(true)
  expect(error).toMatchObject({ code })
  return error as unknown as Record<string, unknown>
}

function paperDir(id = '2024-demo'): string {
  return path.join(vaultPaths(vault).papersDir, id)
}

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'rd-publish-'))
  vault = path.join(root, 'vault')
  sourcePdf = path.join(root, 'paper.pdf')
  await writeFile(sourcePdf, SOURCE_PDF, 'utf8')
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
    expect(result.noteFile).toBe(noteFilePath(vault, '2024-demo'))
    expect(result.pdfFile).toBe(pdfFilePath(vault, '2024-demo'))
    expect(existsSync(noteFilePath(vault, '2024-demo'))).toBe(true)
    expect(existsSync(pdfFilePath(vault, '2024-demo'))).toBe(true)

    const parsed = parseNote(await readFile(noteFilePath(vault, '2024-demo'), 'utf8'))
    expect(parsed.invalidFrontmatter).toBe(false)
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
    expect(await readFile(pdfFilePath(vault, '2024-demo'), 'utf8')).toBe(SOURCE_PDF)
    // Only the final note + PDF exist: no temp files left behind.
    expect(readdirSync(paperDir()).sort()).toEqual(['2024-demo.md', '2024-demo.pdf'])
  })

  it('is idempotent and never overwrites an existing note', async () => {
    publishImportedPaper(vault, record(), sourcePdf)
    const noteFile = noteFilePath(vault, '2024-demo')
    await writeFile(noteFile, `${await readFile(noteFile, 'utf8')}\n用户自己的补充\n`, 'utf8')

    const again = publishImportedPaper(vault, record(), sourcePdf)
    expect(again.created).toBe(false)
    expect(again.pdfFile).toBe(pdfFilePath(vault, '2024-demo'))
    expect(await readFile(noteFile, 'utf8')).toContain('用户自己的补充')
    expect(await readFile(pdfFilePath(vault, '2024-demo'), 'utf8')).toBe(SOURCE_PDF)
    expect(readdirSync(paperDir()).sort()).toEqual(['2024-demo.md', '2024-demo.pdf'])
  })

  it('throws ERR_FILE_MISSING when the PDF source is missing and leaves no half publish', () => {
    const noteFile = noteFilePath(vault, '2024-demo')
    const pdfFile = pdfFilePath(vault, '2024-demo')
    const error = expectAppError(
      () =>
        publishImportedPaper(vault, record({ pdfPath: undefined }), path.join(root, 'nope.pdf')),
      'ERR_FILE_MISSING',
    )
    expect(String(error['hint'])).toContain('未写入')
    expect(existsSync(noteFile)).toBe(false)
    expect(existsSync(pdfFile)).toBe(false)
    // Even the per-paper directory was not created as a half-publish artifact.
    expect(readdirSync(vaultPaths(vault).papersDir)).toEqual([])
  })

  it('rejects relative source paths even when a same-named file exists in cwd', async () => {
    // beforeEach created `<root>/paper.pdf`; from cwd=root it would resolve if we
    // ever (wrongly) used the process cwd for a relative path.
    const previousCwd = process.cwd()
    process.chdir(root)
    try {
      const error = expectAppError(
        () => publishImportedPaper(vault, record({ pdfPath: 'paper.pdf' }), 'paper.pdf'),
        'ERR_FILE_MISSING',
      )
      expect(String(error['message'])).toContain('绝对路径')
    } finally {
      process.chdir(previousCwd)
    }
    expect(existsSync(noteFilePath(vault, '2024-demo'))).toBe(false)
    expect(existsSync(pdfFilePath(vault, '2024-demo'))).toBe(false)
  })

  it('uses an absolute existing record.pdfPath as fallback when sourcePdfPath is unusable', async () => {
    const result = publishImportedPaper(
      vault,
      record({ pdfPath: sourcePdf }),
      path.join(root, 'moved-away.pdf'),
    )
    expect(result.created).toBe(true)
    expect(await readFile(pdfFilePath(vault, '2024-demo'), 'utf8')).toBe(SOURCE_PDF)
    expect(existsSync(noteFilePath(vault, '2024-demo'))).toBe(true)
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

  it('does not overwrite an existing note but heals its missing PDF and reports created:false', async () => {
    const first = publishImportedPaper(vault, record(), sourcePdf)
    expect(first.created).toBe(true)
    const noteFile = noteFilePath(vault, '2024-demo')
    const pdfFile = pdfFilePath(vault, '2024-demo')
    await writeFile(noteFile, `${await readFile(noteFile, 'utf8')}\n用户自己的补充\n`, 'utf8')
    await rm(pdfFile)
    expect(existsSync(pdfFile)).toBe(false)

    const again = publishImportedPaper(vault, record(), sourcePdf)
    expect(again.created).toBe(false)
    expect(again.message).toContain('已补齐 PDF')
    expect(await readFile(noteFile, 'utf8')).toContain('用户自己的补充')
    expect(existsSync(pdfFile)).toBe(true)
    expect(await readFile(pdfFile, 'utf8')).toBe(SOURCE_PDF)
    expect(readdirSync(paperDir()).sort()).toEqual(['2024-demo.md', '2024-demo.pdf'])
  })

  it('replaces an existing PDF with a different size atomically and skips a same-size one', async () => {
    publishImportedPaper(vault, record(), sourcePdf)
    const noteFile = noteFilePath(vault, '2024-demo')
    const pdfFile = pdfFilePath(vault, '2024-demo')
    const noteBefore = await readFile(noteFile, 'utf8')

    // Older/truncated PDF -> replaced with the real source.
    await writeFile(pdfFile, '%PDF', 'utf8')
    const replaced = publishImportedPaper(vault, record(), sourcePdf)
    expect(replaced.created).toBe(false)
    expect(replaced.message).toContain('已补齐 PDF')
    expect(await readFile(pdfFile, 'utf8')).toBe(SOURCE_PDF)
    expect(await readFile(noteFile, 'utf8')).toBe(noteBefore)
    expect(readdirSync(paperDir()).sort()).toEqual(['2024-demo.md', '2024-demo.pdf'])

    // Same byte length as the source: treated as already current and left alone.
    const sameSizeButDifferent = 'X'.repeat(Buffer.byteLength(SOURCE_PDF))
    await writeFile(pdfFile, sameSizeButDifferent, 'utf8')
    const skipped = publishImportedPaper(vault, record(), sourcePdf)
    expect(skipped.created).toBe(false)
    expect(skipped.message).toBe('笔记已存在，跳过')
    expect(await readFile(pdfFile, 'utf8')).toBe(sameSizeButDifferent)
    expect(await readFile(noteFile, 'utf8')).toBe(noteBefore)
  })

  it('recovers on retry when the PDF already landed but the note never got written', async () => {
    const id = '2024-demo'
    const pdfFile = pdfFilePath(vault, id)
    const noteFile = noteFilePath(vault, id)
    // Simulate an earlier attempt that copied the PDF and then failed on the note.
    await mkdir(path.dirname(pdfFile), { recursive: true })
    await writeFile(pdfFile, SOURCE_PDF, 'utf8')
    expect(existsSync(noteFile)).toBe(false)

    const retry = publishImportedPaper(vault, record(), sourcePdf)
    expect(retry.created).toBe(true)
    expect(existsSync(noteFile)).toBe(true)
    expect(await readFile(pdfFile, 'utf8')).toBe(SOURCE_PDF)
    expect(readdirSync(paperDir()).sort()).toEqual(['2024-demo.md', '2024-demo.pdf'])
  })

  it('fails cleanly when the note target is occupied by a directory, then recovers after it is removed', async () => {
    const id = '2024-demo'
    const noteFile = noteFilePath(vault, id)
    const pdfFile = pdfFilePath(vault, id)
    await mkdir(noteFile, { recursive: true })
    const error = expectAppError(
      () => publishImportedPaper(vault, record(), sourcePdf),
      'ERR_VAULT_PUBLISH',
    )
    expect(String(error['message'])).toContain('笔记目标路径')
    expect(statSync(noteFile).isDirectory()).toBe(true)
    expect(existsSync(pdfFile)).toBe(false)
    expect(readdirSync(paperDir())).toEqual(['2024-demo.md'])

    await rm(noteFile, { recursive: true, force: true })
    const retry = publishImportedPaper(vault, record(), sourcePdf)
    expect(retry.created).toBe(true)
    expect(statSync(noteFile).isFile()).toBe(true)
    expect(await readFile(pdfFile, 'utf8')).toBe(SOURCE_PDF)
    expect(readdirSync(paperDir()).sort()).toEqual(['2024-demo.md', '2024-demo.pdf'])
  })

  it('fails cleanly when the PDF target is a directory and leaves no note or temp file', async () => {
    const id = '2024-demo'
    const noteFile = noteFilePath(vault, id)
    const pdfFile = pdfFilePath(vault, id)
    await mkdir(pdfFile, { recursive: true })
    const error = expectAppError(
      () => publishImportedPaper(vault, record(), sourcePdf),
      'ERR_VAULT_PUBLISH',
    )
    expect(String(error['message'])).toContain('PDF 目标路径')
    expect(statSync(pdfFile).isDirectory()).toBe(true)
    expect(existsSync(noteFile)).toBe(false)
    // No temp file was left behind next to the blocking directory.
    expect(readdirSync(paperDir())).toEqual(['2024-demo.pdf'])

    await rm(pdfFile, { recursive: true, force: true })
    const retry = publishImportedPaper(vault, record(), sourcePdf)
    expect(retry.created).toBe(true)
    expect(await readFile(pdfFile, 'utf8')).toBe(SOURCE_PDF)
    expect(readdirSync(paperDir()).sort()).toEqual(['2024-demo.md', '2024-demo.pdf'])
  })

  it('creates the vault layout on a fresh directory', async () => {
    const fresh = path.join(root, 'fresh-vault')
    await mkdir(fresh, { recursive: true })
    publishImportedPaper(fresh, record(), sourcePdf)
    expect(existsSync(vaultPaths(fresh).papersDir)).toBe(true)
  })
})

describe('ensureVaultPdf', () => {
  it('heals a vault note whose PDF was never copied, atomically and idempotently', async () => {
    const id = '2024-demo'
    const legacy = path.join(root, 'legacy-paper.pdf')
    await writeFile(legacy, '%PDF-1.4 legacy', 'utf8')
    // Note exists but PDF is missing (e.g. legacy record never published).
    await mkdir(path.dirname(noteFilePath(vault, id)), { recursive: true })
    await writeFile(
      noteFilePath(vault, id),
      renderNote({ id, title: 'Demo', authors: ['Ada'] }),
      'utf8',
    )
    expect(existsSync(pdfFilePath(vault, id))).toBe(false)

    const healed = ensureVaultPdf(vault, id, [undefined, legacy])
    expect(healed).toBe(pdfFilePath(vault, id))
    expect(await readFile(healed as string, 'utf8')).toBe('%PDF-1.4 legacy')
    expect(readdirSync(paperDir(id)).sort()).toEqual(['2024-demo.md', '2024-demo.pdf'])

    // Idempotent: once the target exists it is kept even if the candidate changes.
    await writeFile(legacy, '%PDF-1.4 changed', 'utf8')
    expect(ensureVaultPdf(vault, id, [legacy])).toBe(healed)
    expect(await readFile(pdfFilePath(vault, id), 'utf8')).toBe('%PDF-1.4 legacy')
    expect(readdirSync(paperDir(id)).sort()).toEqual(['2024-demo.md', '2024-demo.pdf'])
  })

  it('returns undefined without creating anything when no candidate exists', async () => {
    const id = '2024-demo'
    const result = ensureVaultPdf(vault, id, [
      undefined,
      path.join(root, 'missing.pdf'),
      'relative.pdf',
    ])
    expect(result).toBeUndefined()
    expect(existsSync(pdfFilePath(vault, id))).toBe(false)
    expect(existsSync(paperDir(id))).toBe(false)
  })

  it('ignores relative candidates instead of resolving them against cwd', async () => {
    const id = '2024-demo'
    await writeFile(path.join(root, 'relative-only.pdf'), '%PDF-relative', 'utf8')
    const previousCwd = process.cwd()
    process.chdir(root)
    try {
      expect(ensureVaultPdf(vault, id, ['relative-only.pdf'])).toBeUndefined()
    } finally {
      process.chdir(previousCwd)
    }
    expect(existsSync(pdfFilePath(vault, id))).toBe(false)
  })

  it('rejects unsafe ids with ERR_VALIDATION and never writes outside the vault', async () => {
    const legacy = path.join(root, 'legacy-paper.pdf')
    await writeFile(legacy, '%PDF-1.4 legacy', 'utf8')
    expectAppError(() => ensureVaultPdf(vault, '../escape', [legacy]), 'ERR_VALIDATION')
    expectAppError(() => ensureVaultPdf(vault, 'a/b', [legacy]), 'ERR_VALIDATION')
    expect(existsSync(path.join(vault, 'Research', 'escape.pdf'))).toBe(false)
    expect(existsSync(path.join(vault, 'Research', 'Papers', 'escape.pdf'))).toBe(false)
    expect(existsSync(path.join(root, 'escape.pdf'))).toBe(false)
    expect(existsSync(path.join(vault, 'Research', 'Papers', 'a'))).toBe(false)
  })
})
