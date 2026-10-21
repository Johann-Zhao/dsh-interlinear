import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { vaultPaths } from '../../src/host/vault/config'
import {
  addHighlight,
  addHighlightToContent,
  highlightSection,
  listHighlights,
  parseHighlights,
  removeHighlight,
  removeHighlightFromContent,
  renderHighlights,
} from '../../src/host/vault/highlight'
import { renderNote } from '../../src/host/vault/note'

let root: string
let vault: string

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'rd-hl-'))
  vault = path.join(root, 'vault')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const seed = { id: '2024-x', title: 'X paper', authors: ['Ada'], year: 2024, tags: ['PHM'] }

describe('highlight markdown', () => {
  it('round-trips entries through the ## 高亮 section', () => {
    const content = renderNote(seed)
    const added = addHighlightToContent(content, { quote: 'fault diagnosis', page: 3 })
    expect(added.entry.id).toBe('hl-01')
    const parsed = parseHighlights(added.content)
    expect(parsed).toHaveLength(1)
    expect(parsed[0]).toMatchObject({ id: 'hl-01', quote: 'fault diagnosis', page: 3 })
    expect(highlightSection(added.content)).toContain('^hl-01')

    const withNote = addHighlightToContent(added.content, {
      quote: 'transfer learning',
      page: 4,
      note: '和我的课题相关',
    })
    const parsed2 = parseHighlights(withNote.content)
    expect(parsed2).toHaveLength(2)
    expect(parsed2[1]).toMatchObject({ id: 'hl-02', note: '和我的课题相关' })
  })

  it('is idempotent for the same quote+page and skips empty quotes', () => {
    const content = renderNote(seed)
    const once = addHighlightToContent(content, { quote: 'same sentence', page: 1 })
    const twice = addHighlightToContent(once.content, { quote: 'same sentence', page: 1 })
    expect(twice.created).toBe(false)
    expect(parseHighlights(twice.content)).toHaveLength(1)
    expect(() => addHighlightToContent(content, { quote: '   ', page: 1 })).toThrow()
  })

  it('removes an entry by block id', () => {
    const content = addHighlightToContent(renderNote(seed), { quote: 'a', page: 1 }).content
    const missing = removeHighlightFromContent(renderNote(seed), 'hl-01')
    expect(missing.removed).toBe(false)
    const removed = removeHighlightFromContent(content, 'hl-01')
    expect(removed.removed).toBe(true)
    expect(parseHighlights(removed.content)).toHaveLength(0)
  })

  it('renders nothing for an empty list and keeps user sections intact', () => {
    expect(renderHighlights([])).toBe('')
    const content = `${renderNote(seed)}\n## 我的想法区\n\n别删我\n`
    const added = addHighlightToContent(content, { quote: 'q', page: 2 })
    expect(added.content).toContain('别删我')
  })
})

describe('highlight file operations', () => {
  it('appends to the vault note and persists across reads', async () => {
    const dir = path.join(vaultPaths(vault).papersDir, seed.id)
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, `${seed.id}.md`), renderNote(seed), 'utf8')

    const list = addHighlight(vault, seed.id, { quote: 'first highlight', page: 2 })
    expect(list).toHaveLength(1)
    expect(listHighlights(vault, seed.id)).toHaveLength(1)

    const file = path.join(dir, `${seed.id}.md`)
    expect(await readFile(file, 'utf8')).toContain('> first highlight（p.2） ^hl-01')

    // user writes in Obsidian, then we add another highlight: user text survives
    await writeFile(file, `${await readFile(file, 'utf8')}\n我自己的补充\n`, 'utf8')
    addHighlight(vault, seed.id, { quote: 'second', page: 5 })
    const after = await readFile(file, 'utf8')
    expect(after).toContain('我自己的补充')
    expect(after).toContain('^hl-02')

    const remaining = removeHighlight(vault, seed.id, 'hl-01')
    expect(remaining.map((entry) => entry.id)).toEqual(['hl-02'])
    expect(await readFile(file, 'utf8')).not.toContain('^hl-01')
  })
})
