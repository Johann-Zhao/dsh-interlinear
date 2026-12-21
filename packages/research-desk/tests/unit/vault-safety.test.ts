import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  assertSafePaperId,
  isSafePaperId,
  noteFilePath,
  pdfFilePath,
  vaultPaths,
} from '../../src/host/vault/config'
import { scanVault, summarizeNoteFile } from '../../src/host/vault/index-store'
import { collectLibraryItems } from '../../src/host/vault/library'
import { parseNote, renderNote } from '../../src/host/vault/note'
import { readStoredSummary, writeStoredSummary } from '../../src/host/vault/summary'
import { isAppError } from '../../src/shared/errors'

let root: string
let vault: string

function thrownBy(fn: () => unknown): unknown {
  try {
    fn()
  } catch (error) {
    return error
  }
  throw new Error('expected function to throw')
}

function expectValidationError(fn: () => unknown): void {
  const error = thrownBy(fn)
  expect(isAppError(error)).toBe(true)
  expect(error).toMatchObject({ code: 'ERR_VALIDATION' })
}

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'rd-vault-safety-'))
  vault = path.join(root, 'vault')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('assertSafePaperId', () => {
  it('accepts project-shaped ids and the documented character set', () => {
    const valid = [
      '2024-zhu-cloud-edge',
      'nd-abc123',
      'nd-2024-x-2',
      'paper',
      'A1',
      'abc_def.v1-2',
      '0',
      'a'.repeat(160),
    ]
    for (const id of valid) {
      expect(isSafePaperId(id)).toBe(true)
      expect(assertSafePaperId(id)).toBe(id)
    }
  })

  it.each([
    ['empty', ''],
    ['dot', '.'],
    ['dot-dot', '..'],
    ['dot-dot prefix', '..hidden'],
    ['relative traversal', '../evil'],
    ['nested traversal', 'a/../b'],
    ['forward slash', 'a/b'],
    ['backslash', 'a\\b'],
    ['drive letter', 'C:evil'],
    ['absolute windows path', 'c:\\papers\\evil'],
    ['double dot inside', 'a..b'],
    ['leading hyphen', '-leading'],
    ['leading underscore', '_leading'],
    ['leading space', ' leading'],
    ['trailing space', 'trailing '],
    ['inner space', 'a b'],
    ['non-ascii', '中文-ID'],
    ['accented', 'é'],
    ['newline', 'a\nb'],
    ['tab', 'a\tb'],
    ['colon', 'a:b'],
    ['windows wildcard', 'a*b'],
    ['quote', 'a"b'],
    ['too long', 'a'.repeat(161)],
  ])('rejects %s with a structured ERR_VALIDATION', (_name, id) => {
    expect(isSafePaperId(id)).toBe(false)
    expectValidationError(() => assertSafePaperId(id))
  })

  it('guards noteFilePath/pdfFilePath and builds paths only inside Papers/<id>/', () => {
    const paths = vaultPaths(vault)
    for (const id of ['../evil', 'a/b', 'a\\b', 'C:evil', 'a..b', '..', '']) {
      expectValidationError(() => noteFilePath(vault, id))
      expectValidationError(() => pdfFilePath(vault, id))
    }
    expect(noteFilePath(vault, '2024-zhu-cloud-edge')).toBe(
      path.join(paths.papersDir, '2024-zhu-cloud-edge', '2024-zhu-cloud-edge.md'),
    )
    expect(pdfFilePath(vault, 'nd-abc-2')).toBe(
      path.join(paths.papersDir, 'nd-abc-2', 'nd-abc-2.pdf'),
    )
    const built = pdfFilePath(vault, '2024-zhu-cloud-edge')
    expect(path.relative(paths.papersDir, built).startsWith('..')).toBe(false)
    expect(path.isAbsolute(path.relative(paths.papersDir, built))).toBe(false)
  })
})

describe('damaged notes are skipped by read-only vault scans', () => {
  const GOOD_ID = '2024-good'
  const BROKEN_ID = '2024-broken'
  const NO_FM_ID = '2024-no-frontmatter'
  let brokenFile: string

  beforeEach(() => {
    const paths = vaultPaths(vault)
    // A healthy note for comparison.
    mkdirSync(path.join(paths.papersDir, GOOD_ID), { recursive: true })
    writeFileSync(
      noteFilePath(vault, GOOD_ID),
      renderNote({ id: GOOD_ID, title: 'Good Paper', authors: ['Ada'], year: 2024 }),
      'utf8',
    )
    // Broken YAML that still looks like it has id/title lines.
    brokenFile = path.join(paths.papersDir, BROKEN_ID, `${BROKEN_ID}.md`)
    mkdirSync(path.dirname(brokenFile), { recursive: true })
    writeFileSync(
      brokenFile,
      '---\nid: [broken\ntitle: 不应出现的标题\nauthors: [Ada\n---\n\n# 损坏的笔记\n\n请保留我。\n',
      'utf8',
    )
    // A note with no frontmatter at all.
    const noFmFile = path.join(paths.papersDir, NO_FM_ID, `${NO_FM_ID}.md`)
    mkdirSync(path.dirname(noFmFile), { recursive: true })
    writeFileSync(noFmFile, '# 没有 frontmatter\n\n只是普通 Markdown。\n', 'utf8')
  })

  it('classifies the broken note as invalid rather than silently valid', () => {
    const parsed = parseNote(readFileSync(brokenFile, 'utf8'))
    expect(parsed.invalidFrontmatter).toBe(true)
    expect(parsed.missingFrontmatter).toBe(false)
    expect(parsed.frontmatter).toEqual({})
    expect(summarizeNoteFile(brokenFile)).toBeUndefined()
  })

  it('collectLibraryItems and scanVault skip broken and frontmatter-less notes without throwing', () => {
    expect(collectLibraryItems(vault).map((item) => item.id)).toEqual([GOOD_ID])
    expect(scanVault(vault).map((item) => item.id)).toEqual([GOOD_ID])
  })

  it('read-only summary probing tolerates broken YAML; writing it throws ERR_NOTE_CORRUPT and preserves bytes', () => {
    const before = readFileSync(brokenFile)
    expect(readStoredSummary(vault, BROKEN_ID)).toMatchObject({
      markdown: '',
      state: 'none',
      hasContent: false,
    })

    const error = thrownBy(() => writeStoredSummary(vault, BROKEN_ID, '不应写入的摘要', 'ai'))
    expect(isAppError(error)).toBe(true)
    expect(error).toMatchObject({ code: 'ERR_NOTE_CORRUPT' })
    expect(readFileSync(brokenFile).equals(before)).toBe(true)
    expect(readStoredSummary(vault, BROKEN_ID)).toMatchObject({
      markdown: '',
      state: 'none',
      hasContent: false,
    })
  })
})
