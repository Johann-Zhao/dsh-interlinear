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

  it('round-trips the Chinese selection used for bilingual sync', () => {
    const content = addHighlightToContent(renderNote(seed), {
      quote: 'It improves over time.',
      page: 2,
      zhQuote: '它随时间改进。',
      zhBlockId: 'p2-b4',
    }).content
    const [entry] = parseHighlights(content)
    expect(entry?.zhQuote).toBe('它随时间改进。')
    expect(entry?.zhBlockId).toBe('p2-b4')
    expect(highlightSection(content)).toContain('<!-- zh:')
  })

  it('is idempotent for the same quote+page and skips empty quotes', () => {
    const content = renderNote(seed)
    const once = addHighlightToContent(content, { quote: 'same sentence', page: 1 })
    const twice = addHighlightToContent(once.content, { quote: 'same sentence', page: 1 })
    expect(twice.created).toBe(false)
    expect(parseHighlights(twice.content)).toHaveLength(1)
    expect(() => addHighlightToContent(content, { quote: '   ', page: 1 })).toThrow()
  })

  it('persists text-layer offsets and keeps repeated phrases distinct', () => {
    const content = renderNote(seed)
    // Same words twice on page 3 (e.g. left/right column) -> two highlights.
    const left = addHighlightToContent(content, {
      quote: 'two-dimensional',
      page: 3,
      start: 120,
      end: 135,
    })
    expect(left.entry).toMatchObject({ start: 120, end: 135 })
    expect(highlightSection(left.content)).toContain('<!-- span: 120-135 -->')

    const right = addHighlightToContent(left.content, {
      quote: 'two-dimensional',
      page: 3,
      start: 900,
      end: 915,
    })
    expect(right.created).toBe(true)
    expect(parseHighlights(right.content)).toHaveLength(2)
    expect(highlightSection(right.content)).toContain('<!-- span: 900-915 -->')

    // Adding the exact same span again is idempotent.
    const again = addHighlightToContent(right.content, {
      quote: 'two-dimensional',
      page: 3,
      start: 900,
      end: 915,
    })
    expect(again.created).toBe(false)
    expect(parseHighlights(again.content)).toHaveLength(2)
  })

  it('round-trips an entry with both offsets and a note', () => {
    const content = addHighlightToContent(renderNote(seed), {
      quote: 'fault diagnosis',
      page: 2,
      start: 40,
      end: 55,
      note: '关键定义',
    }).content
    const [entry] = parseHighlights(content)
    expect(entry).toMatchObject({ quote: 'fault diagnosis', page: 2, start: 40, end: 55 })
    expect(entry?.note).toBe('关键定义')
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
