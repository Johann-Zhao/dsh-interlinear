import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ensureVaultLayout, vaultPaths } from '../../src/host/vault/config'
import { buildVaultInfo, scanVault, summarizeNoteFile } from '../../src/host/vault/index-store'
import { renderNote } from '../../src/host/vault/note'

let root: string
let vault: string

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'rd-scan-'))
  vault = path.join(root, 'my vault')
  await mkdir(vault, { recursive: true })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function writePaperNote(id: string, title: string): Promise<string> {
  const paths = ensureVaultLayout(vault)
  const dir = path.join(paths.papersDir, id)
  await mkdir(dir, { recursive: true })
  const file = path.join(dir, `${id}.md`)
  await writeFile(
    file,
    renderNote({
      id,
      title,
      authors: ['Ada Lovelace'],
      year: 2024,
      tags: ['故障诊断'],
      pdfPath: `Research/Papers/${id}/${id}.pdf`,
    }),
    'utf8',
  )
  return file
}

describe('scanVault', () => {
  it('returns notes sorted by title and ignores non-paper files', async () => {
    await writePaperNote('2024-b', 'Beta paper')
    await writePaperNote('2024-a', 'Alpha paper')
    // a user note outside Papers/ must be ignored
    await writeFile(path.join(vault, 'Research', 'random.md'), 'no frontmatter here', 'utf8')
    // a broken note inside Papers/ must be skipped, not crash
    const paths = vaultPaths(vault)
    await mkdir(path.join(paths.papersDir, 'broken'), { recursive: true })
    await writeFile(path.join(paths.papersDir, 'broken', 'broken.md'), 'not frontmatter', 'utf8')

    const summaries = scanVault(vault)
    expect(summaries.map((item) => item.title)).toEqual(['Alpha paper', 'Beta paper'])
    expect(summaries[0]?.tags).toEqual(['故障诊断'])
    expect(summaries[0]?.status).toBe('待读')
    expect(summaries[0]?.summary).toBe('none')
  })

  it('summarizes a single note file and derives the vault info', async () => {
    const file = await writePaperNote('2024-a', 'Alpha paper')
    const summary = summarizeNoteFile(file)
    expect(summary?.id).toBe('2024-a')
    const info = buildVaultInfo({
      vaultRoot: vault,
      source: 'setting',
      candidates: [{ path: vault, open: true }],
    })
    expect(info.researchRoot).toBe(path.join(path.resolve(vault), 'Research'))
    expect(info.papers).toHaveLength(1)
    expect(info.source).toBe('setting')
  })
})
