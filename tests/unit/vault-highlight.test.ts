import { existsSync, readdirSync, writeFileSync } from 'node:fs'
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
import { renderNote, updateNoteFile, updateNoteRawFile } from '../../src/host/vault/note'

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
const FRESH_ID = /^hl-[0-9a-f]{12,}$/

describe('highlight markdown', () => {
  it('round-trips entries through the ## 高亮 section', () => {
    const content = renderNote(seed)
    const added = addHighlightToContent(content, { quote: 'fault diagnosis', page: 3 })
    expect(added.entry.id).toMatch(FRESH_ID)
    expect(added.entry.id).not.toBe('hl-01')
    const parsed = parseHighlights(added.content)
    expect(parsed).toHaveLength(1)
    expect(parsed[0]).toMatchObject({ id: added.entry.id, quote: 'fault diagnosis', page: 3 })
    expect(highlightSection(added.content)).toContain(`^${added.entry.id}`)

    const withNote = addHighlightToContent(added.content, {
      quote: 'transfer learning',
      page: 4,
      note: '和我的课题相关',
    })
    expect(withNote.entry.id).toMatch(FRESH_ID)
    expect(withNote.entry.id).not.toBe(added.entry.id)
    const parsed2 = parseHighlights(withNote.content)
    expect(parsed2).toHaveLength(2)
    expect(parsed2[0]).toMatchObject({ id: added.entry.id })
    expect(parsed2[1]).toMatchObject({ id: withNote.entry.id, note: '和我的课题相关' })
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

  it('keeps different Chinese sentences from one source block as distinct highlights', () => {
    const original = renderNote(seed)
    const quote = 'The same English paragraph anchors two different translated passages.'
    const first = addHighlightToContent(original, {
      quote,
      page: 2,
      zhQuote: '第一句译文同样重要。',
      zhBlockId: 'p2-b7',
      zhStart: 0,
      zhEnd: 10,
    })
    expect(first.created).toBe(true)
    const second = addHighlightToContent(first.content, {
      quote,
      page: 2,
      zhQuote: '第二句译文给出另一个结论。',
      zhBlockId: 'p2-b7',
      zhStart: 12,
      zhEnd: 25,
    })
    expect(second.created).toBe(true)
    expect(second.entry.id).not.toBe(first.entry.id)
    const parsed = parseHighlights(second.content)
    expect(parsed).toHaveLength(2)
    expect(parsed[0]).toMatchObject({
      zhQuote: '第一句译文同样重要。',
      zhBlockId: 'p2-b7',
      zhStart: 0,
      zhEnd: 10,
    })
    expect(parsed[1]).toMatchObject({
      zhQuote: '第二句译文给出另一个结论。',
      zhBlockId: 'p2-b7',
      zhStart: 12,
      zhEnd: 25,
    })
    // Re-adding the exact selection is idempotent.
    const again = addHighlightToContent(second.content, {
      quote,
      page: 2,
      zhQuote: '第一句译文同样重要。',
      zhBlockId: 'p2-b7',
      zhStart: 0,
      zhEnd: 10,
    })
    expect(again.created).toBe(false)
    expect(again.entry.id).toBe(first.entry.id)
    expect(again.content).toBe(second.content)
    // A shorter phrase inside the first highlight (different span) is a new
    // highlight, never a reason to delete or reuse the whole first one.
    const inner = addHighlightToContent(second.content, {
      quote,
      page: 2,
      zhQuote: '译文',
      zhBlockId: 'p2-b7',
      zhStart: 3,
      zhEnd: 5,
    })
    expect(inner.created).toBe(true)
    expect(parseHighlights(inner.content)).toHaveLength(3)
  })

  it('rejects malformed Chinese offsets without changing bytes', () => {
    const original = renderNote(seed)
    const input = {
      quote: 'The same English paragraph.',
      page: 2,
      zhQuote: '译文',
      zhBlockId: 'p2-b1',
    }
    expect(() => addHighlightToContent(original, { ...input, zhStart: 5 })).toThrow(/偏移/)
    expect(() => addHighlightToContent(original, { ...input, zhEnd: 5 })).toThrow(/偏移/)
    expect(() => addHighlightToContent(original, { ...input, zhStart: 8, zhEnd: 3 })).toThrow(
      /偏移/,
    )
    expect(() => addHighlightToContent(original, { ...input, zhStart: -1, zhEnd: 3 })).toThrow(
      /偏移/,
    )
    expect(parseHighlights(original)).toHaveLength(0)
    expect(highlightSection(original)).toBe(highlightSection(renderNote(seed)))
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
    const original = renderNote(seed)
    const added = addHighlightToContent(original, { quote: 'a', page: 1 })
    const content = added.content
    const missing = removeHighlightFromContent(renderNote(seed), 'hl-01')
    expect(missing.removed).toBe(false)
    const removed = removeHighlightFromContent(content, added.entry.id)
    expect(removed.removed).toBe(true)
    expect(parseHighlights(removed.content)).toHaveLength(0)
    // Removing the only new entry restores the untouched original bytes.
    expect(removed.content).toBe(original)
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
    const firstId = list[0]?.id ?? ''
    expect(firstId).toMatch(FRESH_ID)

    const file = path.join(dir, `${seed.id}.md`)
    expect(await readFile(file, 'utf8')).toContain(`> first highlight（p.2） ^${firstId}`)

    // user writes in Obsidian, then we add another highlight: user text survives
    await writeFile(file, `${await readFile(file, 'utf8')}\n我自己的补充\n`, 'utf8')
    const both = addHighlight(vault, seed.id, { quote: 'second', page: 5 })
    expect(both).toHaveLength(2)
    const secondId = both[1]?.id ?? ''
    expect(secondId).toMatch(FRESH_ID)
    expect(secondId).not.toBe(firstId)
    const after = await readFile(file, 'utf8')
    expect(after).toContain('我自己的补充')
    expect(after).toContain(`^${secondId}`)

    const remaining = removeHighlight(vault, seed.id, firstId)
    expect(remaining.map((entry) => entry.id)).toEqual([secondId])
    expect(await readFile(file, 'utf8')).not.toContain(`^${firstId}`)
    expect(await readFile(file, 'utf8')).toContain('我自己的补充')
  })

  it('preserves manual entries and old numeric ids without deriving new ids from them', async () => {
    const dir = path.join(vaultPaths(vault).papersDir, seed.id)
    await mkdir(dir, { recursive: true })
    const file = path.join(dir, `${seed.id}.md`)
    await writeFile(file, renderNote(seed), 'utf8')

    // A highlight already written by the user (or another process) before we start.
    updateNoteFile(file, {
      highlights: renderHighlights([{ id: 'hl-01', quote: 'user manual entry', page: 1 }]),
    })
    const afterAdd = addHighlight(vault, seed.id, { quote: 'plugin entry', page: 2 })
    expect(afterAdd.map((entry) => entry.quote)).toEqual(['user manual entry', 'plugin entry'])
    expect(afterAdd[0]?.id).toBe('hl-01')
    const pluginId = afterAdd[1]?.id ?? ''
    expect(pluginId).toMatch(FRESH_ID)
    expect(pluginId).not.toBe('hl-02')

    const afterRemove = removeHighlight(vault, seed.id, 'hl-01')
    expect(afterRemove.map((entry) => entry.quote)).toEqual(['plugin entry'])
    const content = await readFile(file, 'utf8')
    expect(content).toContain(`^${pluginId}`)
    expect(content).not.toContain('user manual entry')
  })

  it('merges onto the freshest content when another writer saves during the update', async () => {
    const dir = path.join(vaultPaths(vault).papersDir, seed.id)
    await mkdir(dir, { recursive: true })
    const file = path.join(dir, `${seed.id}.md`)
    await writeFile(file, renderNote(seed), 'utf8')
    let calls = 0
    const final = updateNoteRawFile(file, (current) => {
      calls += 1
      // Compute our insertion from the snapshot this attempt read.
      const merged = addHighlightToContent(current, { quote: 'my highlight', page: 2 })
      if (calls === 1) {
        // Another writer adds a highlight while we are still working on the old snapshot.
        const other = addHighlightToContent(current, { quote: 'other writer', page: 1 })
        writeFileSync(file, other.content, 'utf8')
      }
      // The first result is stale and must not overwrite the other writer.
      return merged.content
    })
    expect(calls).toBe(2)
    const entries = parseHighlights(final)
    expect(entries.map((entry) => entry.quote)).toEqual(['other writer', 'my highlight'])
    const [otherId, myId] = entries.map((entry) => entry.id)
    expect(otherId).toMatch(FRESH_ID)
    expect(myId).toMatch(FRESH_ID)
    expect(myId).not.toBe(otherId)
    expect(await readFile(file, 'utf8')).toBe(final)

    // Removing one entry keeps the concurrently added one intact.
    const remaining = removeHighlight(vault, seed.id, myId ?? '')
    expect(remaining.map((entry) => entry.quote)).toEqual(['other writer'])
    expect(parseHighlights(await readFile(file, 'utf8')).map((entry) => entry.id)).toEqual([
      otherId,
    ])
  })

  it('does not write or create backups for idempotent add / no-op remove', async () => {
    const id = '2024-idempotent'
    const dir = path.join(vaultPaths(vault).papersDir, id)
    await mkdir(dir, { recursive: true })
    const file = path.join(dir, `${id}.md`)
    await writeFile(file, renderNote({ ...seed, id }), 'utf8')
    const backupDir = path.join(vaultPaths(vault).cacheDir, 'backups', 'notes', id)
    expect(existsSync(backupDir)).toBe(false)

    // Removing a missing highlight is a no-op: no write, no backup.
    expect(removeHighlight(vault, id, 'hl-99')).toEqual([])
    expect(existsSync(backupDir)).toBe(false)

    const first = addHighlight(vault, id, { quote: 'once', page: 3 })
    expect(first).toHaveLength(1)
    const afterFirst = await readFile(file)
    expect(readdirSync(backupDir)).toHaveLength(1)

    // Identical selection again: same list, no second backup, bytes untouched.
    const again = addHighlight(vault, id, { quote: 'once', page: 3 })
    expect(again).toEqual(first)
    expect(readdirSync(backupDir)).toHaveLength(1)
    expect((await readFile(file)).equals(afterFirst)).toBe(true)
    expect(await readFile(path.join(backupDir, readdirSync(backupDir)[0] ?? ''), 'utf8')).toBe(
      renderNote({ ...seed, id }),
    )

    // Removing a non-existent id after a real highlight exists is still a no-op.
    expect(removeHighlight(vault, id, 'hl-99')).toEqual(first)
    expect(readdirSync(backupDir)).toHaveLength(1)
    expect((await readFile(file)).equals(afterFirst)).toBe(true)
  })

  it('backs up the previous note before removing a highlight and returns the latest entries', async () => {
    const id = '2024-remove'
    const dir = path.join(vaultPaths(vault).papersDir, id)
    await mkdir(dir, { recursive: true })
    const file = path.join(dir, `${id}.md`)
    await writeFile(file, renderNote({ ...seed, id }), 'utf8')
    const first = addHighlight(vault, id, { quote: 'keep me', page: 1 })
    const both = addHighlight(vault, id, { quote: 'remove me', page: 2 })
    const firstId = first[0]?.id ?? ''
    expect(both).toHaveLength(2)
    expect(both[0]?.id).toBe(firstId)
    expect(firstId).toMatch(FRESH_ID)
    const beforeRemove = await readFile(file)
    const backupDir = path.join(vaultPaths(vault).cacheDir, 'backups', 'notes', id)
    const backupsBefore = readdirSync(backupDir).length

    const remaining = removeHighlight(vault, id, firstId)
    expect(remaining.map((entry) => entry.quote)).toEqual(['remove me'])
    const backupsAfter = readdirSync(backupDir)
    expect(backupsAfter).toHaveLength(backupsBefore + 1)
    const latest = [...backupsAfter].sort(
      (a, b) => Number.parseInt(b, 10) - Number.parseInt(a, 10),
    )[0]
    expect((await readFile(path.join(backupDir, latest ?? ''))).equals(beforeRemove)).toBe(true)
    expect(await readFile(file, 'utf8')).not.toContain(`^${firstId}`)
  })
})
