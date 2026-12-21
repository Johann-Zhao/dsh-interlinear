import { existsSync, readdirSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { noteFilePath, pdfFilePath, vaultPaths } from '../../src/host/vault/config'
import { parseNote, renderNote } from '../../src/host/vault/note'
import { ensureVaultPdf, publishImportedPaper } from '../../src/host/vault/publish'
import { isAppError } from '../../src/shared/errors'
import type { PaperRecord } from '../../src/shared/library'

const SOURCE_PDF = '%PDF-1.4 fake'
/** Old timestamp pinned on existing PDFs so any rewrite is observable even with identical bytes. */
const PINNED_MTIME = new Date('2020-01-02T03:04:05.000Z')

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

/** A different existing PDF is rejected as a version conflict with the structured guidance. */
function expectPdfConflict(fn: () => unknown): Record<string, unknown> {
  const error = expectAppError(fn, 'ERR_DUPLICATE')
  expect(error).toMatchObject({
    message: '同一论文 ID 的现有 PDF 内容不同；已保留原稿，未替换',
    hint: '导入为独立记录，或由用户明确处理版本；本次没有改写任何文件。',
  })
  return error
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
      schema: 3,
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
    // New notes own the schema 3 reference block; the legacy `## 高亮` heading
    // is not present at all (only `## 高亮引用` contains those characters).
    expect(parsed.body.split('\n')).toContain('## 高亮引用')
    expect(parsed.body.split('\n')).not.toContain('## 高亮')
    expect(parsed.body).toContain('## AI 摘录')
    expect(await readFile(pdfFilePath(vault, '2024-demo'), 'utf8')).toBe(SOURCE_PDF)
    // Only the final note + PDF exist: no temp files left behind.
    expect(readdirSync(paperDir()).sort()).toEqual(['2024-demo.md', '2024-demo.pdf'])
  })

  it('is idempotent and never overwrites an existing note or a byte-identical PDF', async () => {
    publishImportedPaper(vault, record(), sourcePdf)
    const noteFile = noteFilePath(vault, '2024-demo')
    const pdfFile = pdfFilePath(vault, '2024-demo')
    await writeFile(noteFile, `${await readFile(noteFile, 'utf8')}\n用户自己的补充\n`, 'utf8')
    // Pin the PDF mtime: a re-copy would change it even though bytes match.
    await utimes(pdfFile, PINNED_MTIME, PINNED_MTIME)
    const pdfMtime = statSync(pdfFile).mtimeMs
    const noteBefore = await readFile(noteFile)

    const again = publishImportedPaper(vault, record(), sourcePdf)
    expect(again.created).toBe(false)
    expect(again.pdfFile).toBe(pdfFile)
    expect(again.message).toBe('笔记已存在，跳过')
    expect(await readFile(noteFile)).toEqual(noteBefore)
    expect(await readFile(pdfFile, 'utf8')).toBe(SOURCE_PDF)
    expect(statSync(pdfFile).mtimeMs).toBe(pdfMtime)
    expect(readdirSync(paperDir()).sort()).toEqual(['2024-demo.md', '2024-demo.pdf'])
    expect(existsSync(path.join(vaultPaths(vault).cacheDir, 'backups'))).toBe(false)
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

  it('rejects a same-size but different-content existing PDF as a conflict without touching PDF or note', async () => {
    publishImportedPaper(vault, record(), sourcePdf)
    const noteFile = noteFilePath(vault, '2024-demo')
    const pdfFile = pdfFilePath(vault, '2024-demo')
    await writeFile(noteFile, `${await readFile(noteFile, 'utf8')}\n用户自己的补充\n`, 'utf8')
    // Exactly the same byte length as the source, but different bytes. The old
    // size-only check treated this as already current and skipped silently.
    const sameSizeDifferent = 'X'.repeat(Buffer.byteLength(SOURCE_PDF, 'utf8'))
    expect(Buffer.byteLength(sameSizeDifferent, 'utf8')).toBe(Buffer.byteLength(SOURCE_PDF, 'utf8'))
    expect(sameSizeDifferent).not.toBe(SOURCE_PDF)
    await writeFile(pdfFile, sameSizeDifferent, 'utf8')
    const pdfBefore = await readFile(pdfFile)
    const noteBefore = await readFile(noteFile)
    await utimes(pdfFile, PINNED_MTIME, PINNED_MTIME)
    const pdfMtime = statSync(pdfFile).mtimeMs

    expectPdfConflict(() => publishImportedPaper(vault, record(), sourcePdf))
    expect(await readFile(pdfFile)).toEqual(pdfBefore)
    expect(await readFile(noteFile)).toEqual(noteBefore)
    expect(await readFile(noteFile, 'utf8')).toContain('用户自己的补充')
    expect(statSync(pdfFile).mtimeMs).toBe(pdfMtime)
    // No temp target and no note backup: only the two original files remain.
    expect(readdirSync(paperDir()).sort()).toEqual(['2024-demo.md', '2024-demo.pdf'])
    expect(existsSync(path.join(vaultPaths(vault).cacheDir, 'backups'))).toBe(false)
  })

  it('rejects a different-size existing PDF as a conflict instead of replacing it or the note', async () => {
    publishImportedPaper(vault, record(), sourcePdf)
    const noteFile = noteFilePath(vault, '2024-demo')
    const pdfFile = pdfFilePath(vault, '2024-demo')
    await writeFile(noteFile, `${await readFile(noteFile, 'utf8')}\n用户自己的补充\n`, 'utf8')
    // An older/truncated PDF under the same id is a different version, not a
    // stale copy to overwrite automatically. Previously this got replaced.
    const olderPdf = '%PDF-1.0 older version'
    expect(Buffer.byteLength(olderPdf, 'utf8')).not.toBe(Buffer.byteLength(SOURCE_PDF, 'utf8'))
    await writeFile(pdfFile, olderPdf, 'utf8')
    const pdfBefore = await readFile(pdfFile)
    const noteBefore = await readFile(noteFile)
    await utimes(pdfFile, PINNED_MTIME, PINNED_MTIME)
    const pdfMtime = statSync(pdfFile).mtimeMs

    expectPdfConflict(() => publishImportedPaper(vault, record(), sourcePdf))
    expect(await readFile(pdfFile)).toEqual(pdfBefore)
    expect(await readFile(pdfFile, 'utf8')).toBe(olderPdf)
    expect(await readFile(noteFile)).toEqual(noteBefore)
    expect(await readFile(noteFile, 'utf8')).toContain('用户自己的补充')
    expect(statSync(pdfFile).mtimeMs).toBe(pdfMtime)
    // No replacement temp file was even staged, and no note backup was made.
    expect(readdirSync(paperDir()).sort()).toEqual(['2024-demo.md', '2024-demo.pdf'])
    expect(existsSync(path.join(vaultPaths(vault).cacheDir, 'backups'))).toBe(false)
  })

  it('does not write a missing note when a different PDF already occupies the id', async () => {
    const noteFile = noteFilePath(vault, '2024-demo')
    const pdfFile = pdfFilePath(vault, '2024-demo')
    await mkdir(path.dirname(pdfFile), { recursive: true })
    // Same size as the source but different bytes: a prior attempt or the user
    // put a different version there. The conflict must be detected before the
    // missing note is created.
    const existingPdf = 'Y'.repeat(Buffer.byteLength(SOURCE_PDF, 'utf8'))
    await writeFile(pdfFile, existingPdf, 'utf8')
    const pdfBefore = await readFile(pdfFile)

    expectPdfConflict(() => publishImportedPaper(vault, record(), sourcePdf))
    expect(existsSync(noteFile)).toBe(false)
    expect(await readFile(pdfFile)).toEqual(pdfBefore)
    expect(await readFile(pdfFile, 'utf8')).toBe(existingPdf)
    expect(readdirSync(paperDir())).toEqual(['2024-demo.pdf'])
    expect(existsSync(path.join(vaultPaths(vault).cacheDir, 'backups'))).toBe(false)
  })

  it('recovers on retry when the PDF already landed but the note never got written', async () => {
    const id = '2024-demo'
    const pdfFile = pdfFilePath(vault, id)
    const noteFile = noteFilePath(vault, id)
    // Simulate an earlier attempt that copied the PDF and then failed on the note.
    await mkdir(path.dirname(pdfFile), { recursive: true })
    await writeFile(pdfFile, SOURCE_PDF, 'utf8')
    await utimes(pdfFile, PINNED_MTIME, PINNED_MTIME)
    const pdfMtime = statSync(pdfFile).mtimeMs
    expect(existsSync(noteFile)).toBe(false)

    const retry = publishImportedPaper(vault, record(), sourcePdf)
    expect(retry.created).toBe(true)
    expect(existsSync(noteFile)).toBe(true)
    expect(await readFile(pdfFile, 'utf8')).toBe(SOURCE_PDF)
    // The already-landed PDF was confirmed identical and not rewritten: the
    // retry only filled the missing note.
    expect(statSync(pdfFile).mtimeMs).toBe(pdfMtime)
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

    // Idempotent and no-clobber: once the target exists it is kept even when
    // the candidate is a different PDF of the same byte length.
    const sameSizeDifferent = 'X'.repeat(Buffer.byteLength('%PDF-1.4 legacy', 'utf8'))
    expect(sameSizeDifferent).not.toBe('%PDF-1.4 legacy')
    await writeFile(legacy, sameSizeDifferent, 'utf8')
    const pdfFile = pdfFilePath(vault, id)
    await utimes(pdfFile, PINNED_MTIME, PINNED_MTIME)
    const pdfMtime = statSync(pdfFile).mtimeMs
    expect(ensureVaultPdf(vault, id, [legacy])).toBe(healed)
    expect(await readFile(pdfFile, 'utf8')).toBe('%PDF-1.4 legacy')
    expect(statSync(pdfFile).mtimeMs).toBe(pdfMtime)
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
