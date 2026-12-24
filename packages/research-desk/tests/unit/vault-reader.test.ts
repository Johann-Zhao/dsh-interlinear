import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { noteFilePath, pdfFilePath } from '../../src/host/vault/config'
import { renderNote } from '../../src/host/vault/note'
import { createVaultReader, type VaultReader } from '../../src/host/vault/reader'
import { isAppError } from '../../src/shared/errors'

let root: string
let vault: string
let reader: VaultReader

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'rd-vault-reader-'))
  vault = path.join(root, 'vault')
  reader = createVaultReader(vault)
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

async function writeNote(id: string, content: string): Promise<string> {
  const file = noteFilePath(vault, id)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, content, 'utf8')
  return file
}

async function writeConventionPdf(id: string, content: string): Promise<string> {
  const file = pdfFilePath(vault, id)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, content, 'utf8')
  return file
}

async function chunkText(id: string): Promise<string> {
  const chunk = await reader.pdfChunk(id, 0, 1024 * 1024)
  return Buffer.from(chunk.base64, 'base64').toString('utf8')
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  let rejected = false
  let reason: unknown
  try {
    await promise
  } catch (error) {
    rejected = true
    reason = error
  }
  if (!rejected) throw new Error('expected promise to reject')
  return reason
}

async function expectRejectCode(promise: Promise<unknown>, code: string): Promise<void> {
  const error = await rejectionOf(promise)
  expect(isAppError(error)).toBe(true)
  expect(error).toMatchObject({ code })
}

describe('vault reader id and path safety', () => {
  it('returns false/undefined from has/info for unsafe ids and rejects open/page/pdfChunk with ERR_VALIDATION', async () => {
    // A real note+pdf placed one level outside Research could be reached by an
    // unvalidated `../../outside` id; make sure the reader never sees it.
    mkdirSync(path.join(vault, 'outside'), { recursive: true })
    writeFileSync(
      path.join(vault, 'outside', 'outside.md'),
      renderNote({ id: '../../outside', title: 'SECRET-OUTSIDE', authors: ['Mallory'] }),
      'utf8',
    )
    writeFileSync(path.join(vault, 'outside', 'outside.pdf'), 'OUTSIDE-SECRET-PDF', 'utf8')

    const badIds = [
      '../evil',
      '../../outside',
      'a/b',
      'a\\b',
      'C:evil',
      '..',
      '.hidden',
      'a..b',
      'bad id',
      '',
      'x'.repeat(161),
    ]
    for (const bad of badIds) {
      expect(reader.has(bad)).toBe(false)
      expect(reader.info(bad)).toBeUndefined()
      await expectRejectCode(reader.open(bad), 'ERR_VALIDATION')
      await expectRejectCode(reader.page(bad, 1), 'ERR_VALIDATION')
      await expectRejectCode(reader.pdfChunk(bad, 0, 16), 'ERR_VALIDATION')
    }
    // `has`/`info` did not accidentally expose the outside note either.
    expect(reader.has('../../outside')).toBe(false)
    expect(reader.info('../../outside')).toBeUndefined()
  })

  it('still serves safe ids normally', async () => {
    const id = '2024-normal'
    await writeNote(
      id,
      renderNote({
        id,
        title: 'Normal Paper',
        authors: ['Ada'],
        year: 2024,
        tags: ['PHM'],
        pdfPath: `Research/Papers/${id}/${id}.pdf`,
      }),
    )
    await writeConventionPdf(id, 'NORMAL-PDF')
    expect(reader.has(id)).toBe(true)
    expect(reader.info(id)).toEqual({
      id,
      title: 'Normal Paper',
      authors: ['Ada'],
      year: 2024,
      tags: ['PHM'],
    })
    expect(await chunkText(id)).toBe('NORMAL-PDF')
  })

  it('fails closed for a relative pdf_path that escapes Research instead of falling back', async () => {
    const id = '2024-rel-escape'
    const outside = path.join(root, 'outside.pdf')
    await writeFile(outside, 'OUTSIDE-SECRET-PDF', 'utf8')
    // `../outside.pdf` resolves (against the vault root) to <root>/outside.pdf.
    await writeNote(
      id,
      renderNote({ id, title: 'Escape', authors: ['A'], pdfPath: '../outside.pdf' }),
    )
    await writeConventionPdf(id, 'INSIDE-CONVENTION')
    // The explicit binding is invalid: never read outside, never silently
    // open the convention file instead.
    await expectRejectCode(reader.open(id), 'ERR_VALIDATION')
    await expectRejectCode(reader.pdfChunk(id, 0, 16), 'ERR_VALIDATION')

    // Removing the convention file does not turn the invalid binding valid.
    await rm(pdfFilePath(vault, id))
    await expectRejectCode(reader.open(id), 'ERR_VALIDATION')
    await expectRejectCode(reader.pdfChunk(id, 0, 16), 'ERR_VALIDATION')
  })

  it('fails closed for an absolute pdf_path outside Research even when the file exists', async () => {
    const id = '2024-abs-escape'
    const outside = path.join(root, 'outside-abs.pdf')
    await writeFile(outside, 'OUTSIDE-ABS-PDF', 'utf8')
    await writeNote(id, renderNote({ id, title: 'Abs Escape', authors: ['A'], pdfPath: outside }))
    await writeConventionPdf(id, 'INSIDE-ABS-CONVENTION')
    await expectRejectCode(reader.open(id), 'ERR_VALIDATION')
    await expectRejectCode(reader.pdfChunk(id, 0, 16), 'ERR_VALIDATION')
  })

  it('fails closed for a sibling directory whose name only shares the Research prefix', async () => {
    const id = '2024-prefix-escape'
    const sibling = path.join(vault, 'ResearchEvil')
    await mkdir(sibling, { recursive: true })
    await writeFile(path.join(sibling, 'evil.pdf'), 'PREFIX-EVIL-PDF', 'utf8')
    await writeNote(
      id,
      renderNote({ id, title: 'Prefix Escape', authors: ['A'], pdfPath: 'ResearchEvil/evil.pdf' }),
    )
    await writeConventionPdf(id, 'INSIDE-PREFIX-CONVENTION')
    await expectRejectCode(reader.open(id), 'ERR_VALIDATION')
  })

  it('accepts a legitimate absolute pdf_path inside Research', async () => {
    const id = '2024-abs-inside'
    const custom = path.join(vault, 'Research', 'Shared', 'custom.pdf')
    await mkdir(path.dirname(custom), { recursive: true })
    await writeFile(custom, 'CUSTOM-ABS-INSIDE', 'utf8')
    await writeNote(id, renderNote({ id, title: 'Abs Inside', authors: ['A'], pdfPath: custom }))
    await writeConventionPdf(id, 'CONVENTION-SHOULD-NOT-WIN')
    expect(await chunkText(id)).toBe('CUSTOM-ABS-INSIDE')
  })

  it('accepts a legitimate relative pdf_path inside Research', async () => {
    const id = '2024-rel-inside'
    const custom = path.join(vault, 'Research', 'Shared', 'relative.pdf')
    await mkdir(path.dirname(custom), { recursive: true })
    await writeFile(custom, 'CUSTOM-REL-INSIDE', 'utf8')
    await writeNote(
      id,
      renderNote({
        id,
        title: 'Rel Inside',
        authors: ['A'],
        pdfPath: 'Research/Shared/relative.pdf',
      }),
    )
    await writeConventionPdf(id, 'CONVENTION-SHOULD-NOT-WIN')
    expect(await chunkText(id)).toBe('CUSTOM-REL-INSIDE')
  })

  it('rejects a symlink inside Research that points outside (when the OS permits symlinks)', async () => {
    const id = '2024-symlink-escape'
    const outside = path.join(root, 'symlink-outside.pdf')
    await writeFile(outside, 'SYMLINK-OUTSIDE-SECRET', 'utf8')
    const link = path.join(vault, 'Research', 'Shared', 'link.pdf')
    await mkdir(path.dirname(link), { recursive: true })
    try {
      symlinkSync(outside, link, 'file')
    } catch {
      // Creating file symlinks needs extra privileges on some Windows setups.
      return
    }
    await writeNote(id, renderNote({ id, title: 'Symlink Escape', authors: ['A'], pdfPath: link }))
    await writeConventionPdf(id, 'INSIDE-SYMLINK-CONVENTION')
    await expectRejectCode(reader.open(id), 'ERR_VALIDATION')
    await expectRejectCode(reader.pdfChunk(id, 0, 16), 'ERR_VALIDATION')
  })

  it('tolerates broken YAML in read-only paths and still falls back to the conventional PDF', async () => {
    const id = '2024-corrupt-note'
    const corrupt = '---\nid: [broken\ntitle: 坏笔记\n---\n\n# 坏笔记\n\n请保留我。\n'
    await writeNote(id, corrupt)
    await writeConventionPdf(id, 'CORRUPT-NOTE-PDF')
    expect(reader.has(id)).toBe(true)
    expect(reader.info(id)).toEqual({ id, title: id, authors: [], tags: [] })
    expect(await chunkText(id)).toBe('CORRUPT-NOTE-PDF')
    // Read-only probes never rewrite the damaged note.
    expect(await readFile(noteFilePath(vault, id), 'utf8')).toBe(corrupt)
  })
})

const keshavFixture = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../fixtures/keshav-2007-how-to-read-a-paper.pdf',
)

describe.skipIf(!existsSync(keshavFixture))('vault reader page geometry', () => {
  it('returns every parsed page size with paper.open so the reader needs no second PDF metadata pass', async () => {
    const id = '2007-keshav-how-to-read'
    await writeNote(id, renderNote({ id, title: 'How to Read a Paper', authors: ['S. Keshav'] }))
    copyFileSync(keshavFixture, pdfFilePath(vault, id))

    const opened = await reader.open(id)
    expect(opened.pageCount).toBeGreaterThan(1)
    expect(opened.pageSizes).toHaveLength(opened.pageCount)
    expect(opened.pageSizes?.[0]).toEqual({
      page: 1,
      width: opened.page.width,
      height: opened.page.height,
    })
    expect(opened.pageSizes?.every((size) => size.width > 0 && size.height > 0)).toBe(true)
  })
})
