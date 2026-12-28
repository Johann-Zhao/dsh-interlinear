import { existsSync, readdirSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const cryptoControls = vi.hoisted(() => ({ plannedHex: [] as string[] }))

// Deterministic collision test only: 7-byte `randomBytes` calls come from the
// highlight id allocator; every other size (backup/temp names) stays real.
vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>()
  return {
    ...actual,
    randomBytes: ((size: number) => {
      if (size === 7 && cryptoControls.plannedHex.length > 0) {
        return Buffer.from(cryptoControls.plannedHex.shift() ?? '', 'hex')
      }
      return actual.randomBytes(size)
    }) as typeof actual.randomBytes,
  }
})

import { vaultPaths } from '../../src/host/vault/config'
import {
  addHighlight,
  addHighlightToContent,
  addReferenceHighlight,
  addReferenceHighlightToContent,
  addReferenceHighlightToFile,
  HIGHLIGHT_ID_MAX_LENGTH,
  parseAllHighlights,
  parseHighlights,
  parseReferenceHighlights,
  referenceHighlightSection,
  removeHighlightFromContent,
  removeLegacyHighlightFromFile,
  removeReferenceHighlight,
  removeReferenceHighlightFromContent,
  removeReferenceHighlightFromFile,
  renderHighlights,
  SECTION_HIGHLIGHT_REFS,
  SECTION_HIGHLIGHTS,
} from '../../src/host/vault/highlight'
import {
  SECTION_HIGHLIGHT_REFS as NOTE_SECTION_HIGHLIGHT_REFS,
  SECTION_HIGHLIGHTS as NOTE_SECTION_HIGHLIGHTS,
  noteBackupDir,
  parseNote,
  renderNote,
  updateNoteFile,
} from '../../src/host/vault/note'

let root: string
let vault: string

beforeEach(async () => {
  cryptoControls.plannedHex.length = 0
  root = await mkdtemp(path.join(os.tmpdir(), 'rd-hl-refs-'))
  vault = path.join(root, 'vault')
})

afterEach(async () => {
  cryptoControls.plannedHex.length = 0
  await rm(root, { recursive: true, force: true })
})

const seed = {
  id: '2024-ref',
  title: 'Reference paper',
  authors: ['Ada'],
  year: 2024,
  tags: ['PHM'],
}
/**
 * New ids are `hl-` + 13 CSPRNG hex digits = 16 characters (the Obsidian 1.14.4
 * block-id limit); tests assert this shape, never a concrete random value.
 */
const FRESH_ID = /^hl-[0-9a-f]{13}$/
const LEGACY_ID = 'hl-a73de921b617'
const REF_ID = 'hl-b73de921b617'

function newNote(overrides: Partial<typeof seed> = {}): string {
  return renderNote({ ...seed, ...overrides }, { schema: 3 })
}

function stripEol(line: string): string {
  return line.replace(/\r?\n$/, '')
}

/**
 * Exact bytes from a section's H2 heading line through the blank line before
 * the real `nextHeading` (or EOF). Headings inside fenced code blocks are
 * ordinary content and never terminate the slice.
 */
function rawSection(content: string, heading: string, nextHeading?: string): string {
  const lines = content.split(/(?<=\n)/)
  let start = -1
  let end = lines.length
  let fence: { char: string; length: number } | undefined
  for (let index = 0; index < lines.length; index += 1) {
    const text = stripEol(lines[index] ?? '')
    if (fence !== undefined) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(text)
      const run = close?.[1] ?? ''
      if (close !== null && run.startsWith(fence.char) && run.length >= fence.length) {
        fence = undefined
      }
      continue
    }
    const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(text)
    if (open !== null) {
      const run = open[1] ?? ''
      const info = open[2] ?? ''
      if (!(run.startsWith('`') && info.includes('`'))) {
        fence = { char: run.startsWith('`') ? '`' : '~', length: run.length }
        continue
      }
    }
    if (start < 0) {
      if (text.trim() === heading) start = index
      continue
    }
    if (nextHeading !== undefined && text.trim() === nextHeading) {
      end = index
      break
    }
  }
  expect(start).toBeGreaterThanOrEqual(0)
  if (nextHeading !== undefined) expect(end).toBeLessThan(lines.length)
  return lines.slice(start, end).join('')
}

function assertOnlyCrlf(content: string): void {
  expect(content.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/)
}

interface Thrown {
  code?: string
  message?: string
}

function thrownBy(fn: () => unknown): Thrown {
  try {
    fn()
  } catch (error) {
    return error as Thrown
  }
  throw new Error('expected the operation to throw')
}

/**
 * A schema 3 note that also carries a legacy `## 高亮` block with two entries,
 * free text, links and comments. Both blocks coexist from the start.
 */
function mixedNote(id = '2024-mixed', eol: '\n' | '\r\n' = '\n'): string {
  const legacyBody = renderHighlights([
    { id: 'hl-old-01', quote: '旧条目一', page: 1 },
    { id: LEGACY_ID, quote: '旧条目二', page: 2, start: 5, end: 9, note: '旧想法' },
  ]).trimEnd()
  const refBody = renderHighlights([
    {
      id: 'hl-ref-01',
      quote: '新条目一',
      page: 3,
      start: 15,
      end: 30,
      zhQuote: '新译文',
      zhBlockId: 'p3-b1',
      note: '新想法',
    },
    { id: REF_ID, quote: '新条目二', page: 4 },
  ]).trimEnd()
  const text = [
    '---',
    'schema: 3',
    `id: ${id}`,
    'title: Mixed paper',
    'authors:',
    '  - Ada',
    'tags: []',
    'status: 待读',
    'added: 2026-01-01',
    'summary: none',
    '---',
    '',
    '# Mixed paper',
    '',
    '[[自由双链-保留]]',
    '',
    '<!-- 用户注释 -->',
    '',
    SECTION_HIGHLIGHTS,
    '',
    '旧区自由文本 <keep-legacy>',
    '',
    legacyBody,
    '',
    SECTION_HIGHLIGHT_REFS,
    '',
    '新区自由文本 <keep-ref>',
    '',
    refBody,
    '',
    '## AI 摘录',
    '',
    '旧对话',
    '',
    '## 延伸思考',
    '',
    '用户自己的内容',
    '',
  ].join('\n')
  return eol === '\r\n' ? text.replace(/\n/g, '\r\n') : text
}

/** CRLF note whose legacy block additionally contains fenced fake headings and quote samples. */
function mixedCrlfNoteWithFences(): string {
  const legacyLines = [
    '',
    '[[旧区自由双链-保留]]',
    '<!-- 旧区用户注释 -->',
    '',
    `> 旧句子（p.2） ^${LEGACY_ID}`,
    '<!-- span: 10-20 -->',
    '💡 我的想法：旧想法',
    '',
    '旧区尾巴自由文本 <keep>',
    '',
    '```md',
    SECTION_HIGHLIGHT_REFS,
    SECTION_HIGHLIGHTS,
    '> 围栏里的样例（p.9） ^hl-fenced-sample',
    '```',
    '',
  ]
  const refLines = [
    '',
    '[[新区自由双链-保留]]',
    '<!-- 新区用户注释 -->',
    '',
    `> 新区已有（p.4） ^${REF_ID}`,
    '💡 我的想法：新区旧想法',
    '',
    '新区尾巴自由文本 <keep-ref>',
    '',
  ]
  const lf = [
    '# Paper',
    '',
    '## 摘要',
    '',
    '摘要正文',
    '',
    SECTION_HIGHLIGHTS,
    ...legacyLines,
    SECTION_HIGHLIGHT_REFS,
    ...refLines,
    '## AI 摘录',
    '',
    '旧对话',
    '',
    '## 延伸思考',
    '',
    '用户内容',
    '',
  ].join('\n')
  return lf.replace(/\n/g, '\r\n')
}

async function putVaultNote(id: string, content: string) {
  const dir = path.join(vaultPaths(vault).papersDir, id)
  await mkdir(dir, { recursive: true })
  const file = path.join(dir, `${id}.md`)
  await writeFile(file, content, 'utf8')
  return {
    file,
    backupDir: path.join(vaultPaths(vault).cacheDir, 'backups', 'notes', id),
  }
}

describe('schema 3 note template', () => {
  it('keeps renderNote(seed) byte-compatible with the schema 2 legacy template', () => {
    const legacy = renderNote(seed)
    expect(legacy).toContain('schema: 2\n')
    expect(legacy.split('\n')).toContain(SECTION_HIGHLIGHTS)
    expect(legacy.split('\n')).not.toContain(SECTION_HIGHLIGHT_REFS)
    expect(parseNote(legacy).frontmatter.schema).toBe(2)
    expect(SECTION_HIGHLIGHT_REFS).toBe('## 高亮引用')
    expect(NOTE_SECTION_HIGHLIGHT_REFS).toBe(SECTION_HIGHLIGHT_REFS)
    expect(NOTE_SECTION_HIGHLIGHTS).toBe(SECTION_HIGHLIGHTS)
  })

  it('renders schema 3 with an empty ## 高亮引用 section and no ## 高亮 heading', () => {
    const v2 = renderNote(seed)
    const v3 = renderNote(seed, { schema: 3 })
    expect(parseNote(v3).frontmatter.schema).toBe(3)
    const lines = v3.split('\n')
    expect(lines).toContain(SECTION_HIGHLIGHT_REFS)
    expect(lines).not.toContain(SECTION_HIGHLIGHTS)
    // Only the schema number and the empty highlight heading differ from schema 2.
    expect(v3).toBe(
      v2
        .replace('schema: 2\n', 'schema: 3\n')
        .replace(`\n${SECTION_HIGHLIGHTS}\n`, `\n${SECTION_HIGHLIGHT_REFS}\n`),
    )
    expect(parseHighlights(v3)).toEqual([])
    expect(parseReferenceHighlights(v3)).toEqual([])
    expect(parseAllHighlights(v3)).toEqual([])
  })

  it('adds into the existing reference section of a schema 3 note and round-trips exactly', () => {
    const original = newNote()
    const added = addReferenceHighlightToContent(original, { quote: 'only ref', page: 1 })
    expect(added.created).toBe(true)
    expect(added.entry.id).toMatch(FRESH_ID)
    const idAt = added.content.indexOf(`^${added.entry.id}`)
    expect(idAt).toBeGreaterThan(added.content.indexOf(SECTION_HIGHLIGHT_REFS))
    expect(idAt).toBeLessThan(added.content.indexOf('## AI 摘录'))
    expect(added.content.split('\n')).not.toContain(SECTION_HIGHLIGHTS)
    expect(parseHighlights(added.content)).toEqual([])
    expect(parseReferenceHighlights(added.content).map((entry) => entry.id)).toEqual([
      added.entry.id,
    ])
    expect(removeReferenceHighlightFromContent(added.content, added.entry.id)).toEqual({
      content: original,
      removed: true,
    })
  })
})

describe('byte-preserving reference writes', () => {
  it('writes only inside ## 高亮引用 and keeps a CRLF legacy block with free text byte-identical', () => {
    const original = mixedCrlfNoteWithFences()
    assertOnlyCrlf(original)
    const legacyBefore = rawSection(original, SECTION_HIGHLIGHTS, SECTION_HIGHLIGHT_REFS)
    const refBefore = rawSection(original, SECTION_HIGHLIGHT_REFS, '## AI 摘录')
    const prefixBefore = original.slice(0, original.indexOf(SECTION_HIGHLIGHT_REFS))
    const suffixFromAi = original.slice(original.indexOf('## AI 摘录'))
    expect(parseHighlights(original).map((entry) => entry.id)).toEqual([LEGACY_ID])
    expect(parseReferenceHighlights(original).map((entry) => entry.id)).toEqual([REF_ID])

    const added = addReferenceHighlightToContent(original, {
      quote: '新区新增',
      page: 7,
      start: 100,
      end: 118,
      zhQuote: '新增译文',
      zhBlockId: 'p7-b1',
      note: '新区想法',
    })
    expect(added.created).toBe(true)
    expect(added.entry.id).toMatch(FRESH_ID)
    expect(added.entry).toMatchObject({
      id: added.entry.id,
      quote: '新区新增',
      page: 7,
      start: 100,
      end: 118,
      zhQuote: '新增译文',
      zhBlockId: 'p7-b1',
      note: '新区想法',
    })
    assertOnlyCrlf(added.content)

    // Every byte outside the reference section is untouched.
    expect(added.content.startsWith(prefixBefore)).toBe(true)
    expect(added.content.endsWith(suffixFromAi)).toBe(true)
    // The legacy block (free links, comments, old entries, CRLF, fenced fake headings) is intact.
    expect(rawSection(added.content, SECTION_HIGHLIGHTS, SECTION_HIGHLIGHT_REFS)).toBe(legacyBefore)
    // The new entry is appended after existing reference content and before the next H2.
    const refAfter = rawSection(added.content, SECTION_HIGHLIGHT_REFS, '## AI 摘录')
    expect(refAfter.startsWith(refBefore)).toBe(true)
    expect(refAfter).toContain(`> 新区新增（p.7） ^${added.entry.id}\r\n`)
    expect(refAfter).toContain('<!-- span: 100-118 -->\r\n')
    expect(refAfter).toContain('<!-- zh: ')
    expect(refAfter).toContain('💡 我的想法：新区想法\r\n')
    expect(refAfter.indexOf('新区尾巴自由文本 <keep-ref>')).toBeLessThan(
      refAfter.indexOf(`^${added.entry.id}`),
    )

    // Single-section readers keep the historical shape; the merged reader annotates storage.
    const legacyEntries = parseHighlights(added.content)
    const refEntries = parseReferenceHighlights(added.content)
    expect(legacyEntries.map((entry) => entry.id)).toEqual([LEGACY_ID])
    expect(refEntries.map((entry) => entry.id)).toEqual([REF_ID, added.entry.id])
    expect(legacyEntries[0]).not.toHaveProperty('storage')
    expect(refEntries[0]).not.toHaveProperty('storage')
    expect(added.entry).not.toHaveProperty('storage')
    expect(refEntries[1]).toMatchObject({
      quote: '新区新增',
      page: 7,
      start: 100,
      end: 118,
      zhQuote: '新增译文',
      zhBlockId: 'p7-b1',
      note: '新区想法',
    })
    expect(parseAllHighlights(added.content).map((entry) => [entry.id, entry.storage])).toEqual([
      [LEGACY_ID, 'legacy'],
      [REF_ID, 'reference'],
      [added.entry.id, 'reference'],
    ])
    expect(referenceHighlightSection(added.content)).toContain(`^${added.entry.id}`)
    // The fenced fake quote stayed ordinary legacy bytes; it was never parsed as an entry.
    expect(legacyBefore).toContain('^hl-fenced-sample')
    expect(parseHighlights(original).some((entry) => entry.id === 'hl-fenced-sample')).toBe(false)

    // Removing the added entry restores the original bytes exactly.
    const removed = removeReferenceHighlightFromContent(added.content, added.entry.id)
    expect(removed).toEqual({ content: original, removed: true })
  })

  it('appends a real section at EOF when missing, preserving CRLF and no-final-newline style', () => {
    const original = `# Paper\r\n\r\n${SECTION_HIGHLIGHTS}\r\n\r\n> 旧（p.1） ^hl-01\r\n\r\n旧尾巴`
    expect(original.endsWith('\n')).toBe(false)
    const added = addReferenceHighlightToContent(original, { quote: '新区追加', page: 2 })
    expect(added.created).toBe(true)
    expect(added.entry.id).toMatch(FRESH_ID)
    expect(added.content).toBe(
      `${original}\r\n\r\n${SECTION_HIGHLIGHT_REFS}\r\n\r\n> 新区追加（p.2） ^${added.entry.id}`,
    )
    expect(added.content.endsWith('\n')).toBe(false)
    assertOnlyCrlf(added.content)
    expect(rawSection(added.content, SECTION_HIGHLIGHTS, SECTION_HIGHLIGHT_REFS)).toBe(
      `${SECTION_HIGHLIGHTS}\r\n\r\n> 旧（p.1） ^hl-01\r\n\r\n旧尾巴\r\n\r\n`,
    )
    expect(parseHighlights(added.content).map((entry) => entry.id)).toEqual(['hl-01'])
    expect(parseReferenceHighlights(added.content).map((entry) => entry.id)).toEqual([
      added.entry.id,
    ])
    expect(parseAllHighlights(added.content).map((entry) => entry.storage)).toEqual([
      'legacy',
      'reference',
    ])
  })
})

describe('coexistence with the legacy workbench writers', () => {
  it('legacy addHighlightToContent writes only ## 高亮 while existing reference bytes stay identical', () => {
    const original = newNote()
    const withRef = addReferenceHighlightToContent(original, {
      quote: '新引用',
      page: 2,
      note: '新想法',
    })
    const refBytes = rawSection(withRef.content, SECTION_HIGHLIGHT_REFS, '## AI 摘录')

    // Old writer: no ## 高亮 yet -> appends one at EOF, reference block untouched.
    const withLegacy = addHighlightToContent(withRef.content, { quote: '旧工作台新增', page: 5 })
    expect(withLegacy.created).toBe(true)
    expect(withLegacy.entry.id).toMatch(FRESH_ID)
    expect(withLegacy.content.startsWith(withRef.content)).toBe(true)
    expect(rawSection(withLegacy.content, SECTION_HIGHLIGHT_REFS, '## AI 摘录')).toBe(refBytes)
    expect(parseHighlights(withLegacy.content).map((entry) => entry.quote)).toEqual([
      '旧工作台新增',
    ])
    expect(parseReferenceHighlights(withLegacy.content).map((entry) => entry.quote)).toEqual([
      '新引用',
    ])
    // Merged order is legacy first, then reference, regardless of document order.
    expect(
      parseAllHighlights(withLegacy.content).map((entry) => `${entry.storage}:${entry.quote}`),
    ).toEqual(['legacy:旧工作台新增', 'reference:新引用'])

    // New writer again: only the reference block changes; legacy bytes stay identical.
    const legacyBytes = rawSection(withLegacy.content, SECTION_HIGHLIGHTS)
    const withSecondRef = addReferenceHighlightToContent(withLegacy.content, {
      quote: '第二条引用',
      page: 6,
    })
    expect(withSecondRef.created).toBe(true)
    expect(withSecondRef.entry.id).toMatch(FRESH_ID)
    expect(withSecondRef.entry.id).not.toBe(withLegacy.entry.id)
    expect(rawSection(withSecondRef.content, SECTION_HIGHLIGHTS)).toBe(legacyBytes)
    expect(parseHighlights(withSecondRef.content).map((entry) => entry.quote)).toEqual([
      '旧工作台新增',
    ])
    expect(parseReferenceHighlights(withSecondRef.content).map((entry) => entry.quote)).toEqual([
      '新引用',
      '第二条引用',
    ])
  })

  it('old updateNoteFile({highlights}) and old addHighlight rewrite only ## 高亮 in a real schema 3 file', async () => {
    const id = '2024-coexist'
    const { file } = await putVaultNote(id, newNote({ id }))
    const firstRef = addReferenceHighlightToFile(file, {
      quote: '新引用一',
      page: 2,
      note: '新想法',
    })
    expect(firstRef.created).toBe(true)
    const refBytes = rawSection(firstRef.content, SECTION_HIGHLIGHT_REFS, '## AI 摘录')

    // Old workbench whole-section write (replaceSection for the legacy heading).
    const afterLegacyReplace = updateNoteFile(file, {
      highlights: renderHighlights([
        { id: 'hl-01', quote: '旧工作台条目', page: 1 },
        { id: LEGACY_ID, quote: '旧随机条目', page: 3 },
      ]),
    })
    expect(rawSection(afterLegacyReplace, SECTION_HIGHLIGHT_REFS, '## AI 摘录')).toBe(refBytes)
    expect(parseNote(afterLegacyReplace).frontmatter.schema).toBe(3)
    expect(
      parseAllHighlights(afterLegacyReplace).map((entry) => `${entry.storage}:${entry.quote}`),
    ).toEqual(['legacy:旧工作台条目', 'legacy:旧随机条目', 'reference:新引用一'])

    // Old host write path appends to the legacy block only.
    const legacyList = addHighlight(vault, id, { quote: '旧 addHighlight 条目', page: 4 })
    expect(legacyList.map((entry) => entry.quote)).toEqual([
      '旧工作台条目',
      '旧随机条目',
      '旧 addHighlight 条目',
    ])
    const afterOldAdd = await readFile(file, 'utf8')
    expect(afterOldAdd).toBe(parseAllHighlights(afterOldAdd) ? afterOldAdd : '')
    expect(rawSection(afterOldAdd, SECTION_HIGHLIGHT_REFS, '## AI 摘录')).toBe(refBytes)
    expect(
      parseAllHighlights(afterOldAdd)
        .filter((entry) => entry.storage === 'reference')
        .map((entry) => entry.quote),
    ).toEqual(['新引用一'])

    // Adding a reference highlight afterwards leaves the whole legacy block untouched.
    const legacyBytes = rawSection(afterOldAdd, SECTION_HIGHLIGHTS)
    const secondRef = addReferenceHighlightToFile(file, { quote: '新引用二', page: 5 })
    expect(secondRef.created).toBe(true)
    expect(secondRef.entry.id).toMatch(FRESH_ID)
    const finalBytes = await readFile(file, 'utf8')
    expect(finalBytes).toBe(secondRef.content)
    expect(rawSection(finalBytes, SECTION_HIGHLIGHTS)).toBe(legacyBytes)
    expect(
      parseAllHighlights(finalBytes).map((entry) => `${entry.storage}:${entry.quote}`),
    ).toEqual([
      'legacy:旧工作台条目',
      'legacy:旧随机条目',
      'legacy:旧 addHighlight 条目',
      'reference:新引用一',
      'reference:新引用二',
    ])
  })
})

describe('reference idempotency and deletion', () => {
  it('is idempotent for the same quote+page(+span) in the reference block', () => {
    const original = newNote()
    const first = addReferenceHighlightToContent(original, {
      quote: '  fault   diagnosis ',
      page: 3,
    })
    expect(first.created).toBe(true)
    expect(first.entry).toMatchObject({ quote: 'fault diagnosis', page: 3 })
    expect(first.entry.id).toMatch(FRESH_ID)
    const again = addReferenceHighlightToContent(first.content, {
      quote: 'fault diagnosis',
      page: 3,
    })
    expect(again.created).toBe(false)
    expect(again.content).toBe(first.content)
    expect(again.entry.id).toBe(first.entry.id)
    expect(parseReferenceHighlights(again.content)).toHaveLength(1)

    // Offsets disambiguate repeated phrases on one page; the exact span repeats idempotently.
    const left = addReferenceHighlightToContent(first.content, {
      quote: 'two-dimensional',
      page: 3,
      start: 100,
      end: 120,
    })
    expect(left.created).toBe(true)
    const sameSpan = addReferenceHighlightToContent(left.content, {
      quote: 'two-dimensional',
      page: 3,
      start: 100,
      end: 120,
      note: '改变想法仍是同一条',
    })
    expect(sameSpan.created).toBe(false)
    expect(sameSpan.content).toBe(left.content)
    expect(sameSpan.entry.id).toBe(left.entry.id)
    const right = addReferenceHighlightToContent(left.content, {
      quote: 'two-dimensional',
      page: 3,
      start: 900,
      end: 920,
    })
    expect(right.created).toBe(true)
    expect(right.entry.id).toMatch(FRESH_ID)
    expect(right.entry.id).not.toBe(left.entry.id)
    expect(parseReferenceHighlights(right.content)).toHaveLength(3)
  })

  it('treats a selection already present in the legacy block as already highlighted (no write)', () => {
    const withLegacy = addHighlightToContent(renderNote(seed), {
      quote: 'shared sentence',
      page: 2,
    })
    expect(withLegacy.created).toBe(true)
    const attempt = addReferenceHighlightToContent(withLegacy.content, {
      quote: 'shared sentence',
      page: 2,
    })
    expect(attempt.created).toBe(false)
    expect(attempt.content).toBe(withLegacy.content)
    expect(attempt.entry.id).toBe(withLegacy.entry.id)
    expect(attempt.entry).not.toHaveProperty('storage')
    expect(parseReferenceHighlights(attempt.content)).toEqual([])
    expect(attempt.content).not.toContain(SECTION_HIGHLIGHT_REFS)
    expect(parseAllHighlights(attempt.content)).toEqual([
      { ...withLegacy.entry, storage: 'legacy' },
    ])
  })

  it('removes only the targeted reference entry and never touches the legacy block', () => {
    const original = mixedNote()
    const legacyBefore = rawSection(original, SECTION_HIGHLIGHTS, SECTION_HIGHLIGHT_REFS)
    expect(parseHighlights(original).map((entry) => entry.id)).toEqual(['hl-old-01', LEGACY_ID])
    expect(parseReferenceHighlights(original).map((entry) => entry.id)).toEqual([
      'hl-ref-01',
      REF_ID,
    ])

    // Reference-only removal of a middle entry matches a literal cut of that entry.
    const middleBlock = `> 新条目一（p.3） ^hl-ref-01\n<!-- span: 15-30 -->\n<!-- zh: ${encodeURIComponent(
      JSON.stringify({ quote: '新译文', blockId: 'p3-b1' }),
    )} -->\n💡 我的想法：新想法\n\n`
    const removedMiddle = removeReferenceHighlightFromContent(original, 'hl-ref-01')
    expect(removedMiddle).toEqual({ content: original.replace(middleBlock, ''), removed: true })
    expect(rawSection(removedMiddle.content, SECTION_HIGHLIGHTS, SECTION_HIGHLIGHT_REFS)).toBe(
      legacyBefore,
    )
    expect(parseReferenceHighlights(removedMiddle.content).map((entry) => entry.id)).toEqual([
      REF_ID,
    ])
    expect(parseHighlights(removedMiddle.content)).toEqual(parseHighlights(original))

    // An id that exists only in the legacy block is a byte-identical no-op for reference removal.
    expect(removeReferenceHighlightFromContent(original, LEGACY_ID)).toEqual({
      content: original,
      removed: false,
    })
    expect(removeReferenceHighlightFromContent(original, 'hl-missing')).toEqual({
      content: original,
      removed: false,
    })

    // The legacy removal API is unchanged: it cuts only the legacy copy of a shared id.
    const both = [
      '# Paper',
      '',
      SECTION_HIGHLIGHTS,
      '',
      `> 旧共享（p.1） ^${LEGACY_ID}`,
      '',
      SECTION_HIGHLIGHT_REFS,
      '',
      `> 新共享（p.2） ^${LEGACY_ID}`,
      '',
      '## AI 摘录',
      '',
      '',
    ].join('\n')
    expect(parseAllHighlights(both).map((entry) => [entry.id, entry.storage])).toEqual([
      [LEGACY_ID, 'legacy'],
      [LEGACY_ID, 'reference'],
    ])
    const removedLegacy = removeHighlightFromContent(both, LEGACY_ID)
    expect(removedLegacy.removed).toBe(true)
    expect(parseHighlights(removedLegacy.content)).toEqual([])
    expect(parseReferenceHighlights(removedLegacy.content).map((entry) => entry.quote)).toEqual([
      '新共享',
    ])
    expect(removedLegacy.content).toContain(`> 新共享（p.2） ^${LEGACY_ID}`)
    expect(removedLegacy.content).not.toContain('旧共享')
    const removedRef = removeReferenceHighlightFromContent(both, LEGACY_ID)
    expect(removedRef.removed).toBe(true)
    expect(parseHighlights(removedRef.content).map((entry) => entry.quote)).toEqual(['旧共享'])
    expect(parseReferenceHighlights(removedRef.content)).toEqual([])
    expect(removedRef.content).toContain(`> 旧共享（p.1） ^${LEGACY_ID}`)
    expect(removedRef.content).not.toContain('新共享')
  })

  it('file-level add/remove are true no-ops when unchanged and back up only real writes', async () => {
    const id = '2024-file-ref'
    const { file, backupDir } = await putVaultNote(id, newNote({ id }))
    expect(existsSync(backupDir)).toBe(false)
    const original = await readFile(file)

    // Missing id: no write, no backup.
    const missing = removeReferenceHighlightFromFile(file, 'hl-missing')
    expect(missing).toEqual({ content: original.toString('utf8'), removed: false })
    expect((await readFile(file)).equals(original)).toBe(true)
    expect(existsSync(backupDir)).toBe(false)

    const first = addReferenceHighlightToFile(file, { quote: '一次', page: 3, note: '一次' })
    expect(first.created).toBe(true)
    expect(first.entry.id).toMatch(FRESH_ID)
    expect(first.content).toBe(await readFile(file, 'utf8'))
    expect(readdirSync(backupDir)).toHaveLength(1)
    const afterFirst = await readFile(file)

    // Same selection again (even with a different optional note): no write, no new backup.
    const again = addReferenceHighlightToFile(file, { quote: '一次', page: 3, note: '不同想法' })
    expect(again.created).toBe(false)
    expect(again.entry.id).toBe(first.entry.id)
    expect((await readFile(file)).equals(afterFirst)).toBe(true)
    expect(readdirSync(backupDir)).toHaveLength(1)

    // An id that only exists in the reference block is a no-op for legacy file surgery.
    const legacyNoop = removeLegacyHighlightFromFile(file, first.entry.id)
    expect(legacyNoop).toEqual(parseAllHighlights(afterFirst.toString('utf8')))
    expect(legacyNoop.map((entry) => entry.storage)).toEqual(['reference'])
    expect((await readFile(file)).equals(afterFirst)).toBe(true)
    expect(readdirSync(backupDir)).toHaveLength(1)

    // A real removal backs up the previous bytes and restores the template exactly.
    const removed = removeReferenceHighlightFromFile(file, first.entry.id)
    expect(removed).toEqual({ content: newNote({ id }), removed: true })
    expect(await readFile(file, 'utf8')).toBe(newNote({ id }))
    expect(readdirSync(backupDir)).toHaveLength(2)
  })
})

describe('reference safety — ambiguity and boundaries', () => {
  it('refuses duplicated real reference headings for add and remove, while tolerant reads use the first', () => {
    const duplicated = [
      '# Paper',
      '',
      SECTION_HIGHLIGHT_REFS,
      '',
      '> first（p.1） ^hl-ref-first',
      '',
      SECTION_HIGHLIGHT_REFS,
      '',
      `> second（p.2） ^${REF_ID}`,
      '',
      '## AI 摘录',
      '',
    ].join('\n')
    expect(parseReferenceHighlights(duplicated).map((entry) => entry.id)).toEqual(['hl-ref-first'])
    const addError = thrownBy(() =>
      addReferenceHighlightToContent(duplicated, { quote: 'new', page: 3 }),
    )
    expect(addError.code).toBe('ERR_NOTE_CORRUPT')
    expect(addError.message).toContain('2')
    const idempotentError = thrownBy(() =>
      addReferenceHighlightToContent(duplicated, { quote: 'first', page: 1 }),
    )
    expect(idempotentError.code).toBe('ERR_NOTE_CORRUPT')
    const removeError = thrownBy(() =>
      removeReferenceHighlightFromContent(duplicated, 'hl-ref-first'),
    )
    expect(removeError.code).toBe('ERR_NOTE_CORRUPT')
  })

  it('refuses reference writes when the legacy heading itself is duplicated', () => {
    const duplicatedLegacy = renderNote(seed).replace(
      `\n${SECTION_HIGHLIGHTS}\n\n## AI 摘录\n`,
      `\n${SECTION_HIGHLIGHTS}\n\n> a（p.1） ^hl-01\n\n${SECTION_HIGHLIGHTS}\n\n> b（p.2） ^${REF_ID}\n\n## AI 摘录\n`,
    )
    expect(
      thrownBy(() => addReferenceHighlightToContent(duplicatedLegacy, { quote: 'new', page: 2 }))
        .code,
    ).toBe('ERR_NOTE_CORRUPT')
    expect(
      thrownBy(() => removeReferenceHighlightFromContent(duplicatedLegacy, 'hl-01')).code,
    ).toBe('ERR_NOTE_CORRUPT')
    // The legacy writer keeps its historical refusal as well.
    expect(
      thrownBy(() => addHighlightToContent(duplicatedLegacy, { quote: 'new', page: 2 })).code,
    ).toBe('ERR_NOTE_CORRUPT')
  })

  it('ignores fenced fake reference headings and appends a real section at EOF only', () => {
    const fakeOnly = `# Paper\n\n\`\`\`md\n${SECTION_HIGHLIGHT_REFS}\n\n> fake（p.1） ^${REF_ID}\n\`\`\`\n`
    expect(referenceHighlightSection(fakeOnly)).toBe('')
    expect(parseReferenceHighlights(fakeOnly)).toEqual([])
    expect(removeReferenceHighlightFromContent(fakeOnly, REF_ID)).toEqual({
      content: fakeOnly,
      removed: false,
    })
    const added = addReferenceHighlightToContent(fakeOnly, { quote: 'real new', page: 2 })
    expect(added.created).toBe(true)
    expect(added.entry.id).toMatch(FRESH_ID)
    expect(added.content).toBe(
      `${fakeOnly}\n${SECTION_HIGHLIGHT_REFS}\n\n> real new（p.2） ^${added.entry.id}\n`,
    )
    expect(added.content.startsWith(fakeOnly)).toBe(true)
    expect(parseReferenceHighlights(added.content).map((entry) => entry.id)).toEqual([
      added.entry.id,
    ])
    expect(parseHighlights(added.content)).toEqual([])
    const removed = removeReferenceHighlightFromContent(added.content, added.entry.id)
    expect(removed).toEqual({
      content: `${fakeOnly}\n${SECTION_HIGHLIGHT_REFS}\n`,
      removed: true,
    })
  })

  it('refuses when an unclosed fence makes the reference section boundary ambiguous', () => {
    const unclosed = `# Paper\n\n${SECTION_HIGHLIGHT_REFS}\n\n> locked（p.1） ^hl-ref-locked\n\n\`\`\`md\n## 伪标题\n> still code\n`
    expect(
      thrownBy(() => addReferenceHighlightToContent(unclosed, { quote: 'new', page: 2 })).code,
    ).toBe('ERR_NOTE_CORRUPT')
    expect(
      thrownBy(() => removeReferenceHighlightFromContent(unclosed, 'hl-ref-locked')).code,
    ).toBe('ERR_NOTE_CORRUPT')
    // Even an already-present selection is not silently accepted on an ambiguous note.
    expect(
      thrownBy(() => addReferenceHighlightToContent(unclosed, { quote: 'locked', page: 1 })).code,
    ).toBe('ERR_NOTE_CORRUPT')
    // Missing section + unclosed fence: appending would land inside the code block.
    const noSection = '# Paper\n\n```\nnot closed\n'
    expect(parseReferenceHighlights(noSection)).toEqual([])
    expect(
      thrownBy(() => addReferenceHighlightToContent(noSection, { quote: 'x', page: 1 })).code,
    ).toBe('ERR_NOTE_CORRUPT')
    expect(removeReferenceHighlightFromContent(noSection, 'hl-01')).toEqual({
      content: noSection,
      removed: false,
    })
  })

  it('refuses duplicated reference ids and unknown content glued to the target entry', () => {
    const duplicated = `# Paper\n\n${SECTION_HIGHLIGHT_REFS}\n\n> first（p.1） ^hl-dup\n\n> second（p.2） ^hl-dup\n\n## AI 摘录\n`
    expect(parseReferenceHighlights(duplicated)).toHaveLength(2)
    const error = thrownBy(() => removeReferenceHighlightFromContent(duplicated, 'hl-dup'))
    expect(error.code).toBe('ERR_NOTE_CORRUPT')
    expect(error.message).toContain('hl-dup')
    // Adding a fresh entry still works and never reuses the duplicated id.
    const added = addReferenceHighlightToContent(duplicated, { quote: 'fresh', page: 3 })
    expect(added.created).toBe(true)
    expect(added.entry.id).toMatch(FRESH_ID)
    expect(added.entry.id).not.toBe('hl-dup')
    expect(thrownBy(() => removeReferenceHighlightFromContent(added.content, 'hl-dup')).code).toBe(
      'ERR_NOTE_CORRUPT',
    )

    const glued = `# Paper\n\n${SECTION_HIGHLIGHT_REFS}\n\n> bad（p.1） ^hl-bad\n<!-- span: 1-2 -->\n<!-- stranded -->\n\n> good（p.2） ^hl-good\n\n## AI 摘录\n`
    expect(parseReferenceHighlights(glued).map((entry) => entry.id)).toEqual(['hl-bad', 'hl-good'])
    expect(thrownBy(() => removeReferenceHighlightFromContent(glued, 'hl-bad')).code).toBe(
      'ERR_NOTE_CORRUPT',
    )
    const removedGood = removeReferenceHighlightFromContent(glued, 'hl-good')
    expect(removedGood.removed).toBe(true)
    expect(parseReferenceHighlights(removedGood.content).map((entry) => entry.id)).toEqual([
      'hl-bad',
    ])
    expect(removedGood.content).toContain('<!-- stranded -->')
  })

  it('refuses corrupt reference structures at file level without writing a byte or creating a backup', async () => {
    const marker = `${SECTION_HIGHLIGHT_REFS}\n\n## AI 摘录\n`
    const cases: Array<{ id: string; replacement: string; add: boolean; remove: string }> = [
      {
        id: '2024-ref-dup-heading',
        replacement: `${SECTION_HIGHLIGHT_REFS}\n\n> a（p.1） ^hl-01\n\n${SECTION_HIGHLIGHT_REFS}\n\n> b（p.2） ^${REF_ID}\n\n## AI 摘录\n`,
        add: true,
        remove: 'hl-01',
      },
      {
        id: '2024-ref-unclosed',
        replacement: `${SECTION_HIGHLIGHT_REFS}\n\n> locked（p.1） ^hl-locked\n\n\`\`\`md\n## 未闭合\n> code sample\n`,
        add: true,
        remove: 'hl-locked',
      },
      {
        id: '2024-ref-glued',
        replacement: `${SECTION_HIGHLIGHT_REFS}\n\n> bad（p.1） ^hl-bad\n<!-- span: 1-2 -->\n<!-- stranded -->\n\n> good（p.2） ^hl-good\n\n## AI 摘录\n`,
        add: false,
        remove: 'hl-bad',
      },
    ]
    for (const entry of cases) {
      const content = newNote({ id: entry.id }).replace(marker, entry.replacement)
      expect(content).not.toBe(newNote({ id: entry.id }))
      const { file, backupDir } = await putVaultNote(entry.id, content)
      const before = await readFile(file)
      expect(existsSync(backupDir)).toBe(false)
      if (entry.add) {
        const error = thrownBy(() => addReferenceHighlightToFile(file, { quote: 'new', page: 4 }))
        expect(error.code).toBe('ERR_NOTE_CORRUPT')
        expect((await readFile(file)).equals(before)).toBe(true)
        expect(existsSync(backupDir)).toBe(false)
      }
      const removeError = thrownBy(() => removeReferenceHighlightFromFile(file, entry.remove))
      expect(removeError.code).toBe('ERR_NOTE_CORRUPT')
      expect((await readFile(file)).equals(before)).toBe(true)
      expect(existsSync(backupDir)).toBe(false)
    }
  })
})

describe('renamed/custom paths and merged file helpers', () => {
  it('adds and removes reference entries through an explicit renamed path', async () => {
    const customDir = path.join(root, 'elsewhere', 'renamed-folder')
    await mkdir(customDir, { recursive: true })
    const customFile = path.join(customDir, 'Obsidian 改名后的笔记.md')
    const original = newNote({ id: 'custom-paper' })
    await writeFile(customFile, original, 'utf8')
    const backupDir = noteBackupDir(customFile)

    const added = addReferenceHighlightToFile(customFile, {
      quote: '改名后新增',
      page: 6,
      start: 20,
      end: 35,
      zhQuote: '改名译文',
      zhBlockId: 'p6-b2',
      note: '改名想法',
    })
    expect(added.created).toBe(true)
    expect(added.entry.id).toMatch(FRESH_ID)
    expect(added.entry).toMatchObject({
      quote: '改名后新增',
      page: 6,
      start: 20,
      end: 35,
      zhQuote: '改名译文',
      zhBlockId: 'p6-b2',
      note: '改名想法',
    })
    expect(await readFile(customFile, 'utf8')).toBe(added.content)
    expect(parseAllHighlights(await readFile(customFile, 'utf8'))).toEqual([
      { ...added.entry, storage: 'reference' },
    ])
    expect(readdirSync(backupDir)).toHaveLength(1)
    const afterFirst = await readFile(customFile)

    const again = addReferenceHighlightToFile(customFile, {
      quote: '改名后新增',
      page: 6,
      start: 20,
      end: 35,
    })
    expect(again.created).toBe(false)
    expect(again.entry.id).toBe(added.entry.id)
    expect((await readFile(customFile)).equals(afterFirst)).toBe(true)
    expect(readdirSync(backupDir)).toHaveLength(1)

    const removed = removeReferenceHighlightFromFile(customFile, added.entry.id)
    expect(removed).toEqual({ content: original, removed: true })
    expect(await readFile(customFile, 'utf8')).toBe(original)
    // Nothing was written to the conventional vault layout.
    expect(existsSync(path.join(vaultPaths(vault).papersDir, 'custom-paper'))).toBe(false)
  })

  it('removeLegacyHighlightFromFile(renamedFile, id) cuts only the legacy entry and returns merged entries', async () => {
    const customDir = path.join(root, 'moved', 'place')
    await mkdir(customDir, { recursive: true })
    const customFile = path.join(customDir, 'moved-note.md')
    const original = mixedNote('moved-paper')
    await writeFile(customFile, original, 'utf8')
    const backupDir = noteBackupDir(customFile)
    expect(existsSync(backupDir)).toBe(false)
    const legacyBefore = rawSection(original, SECTION_HIGHLIGHTS, SECTION_HIGHLIGHT_REFS)
    const refBefore = rawSection(original, SECTION_HIGHLIGHT_REFS, '## AI 摘录')

    // Missing ids and ids that only exist in the reference block are true no-ops.
    const mergedBefore = parseAllHighlights(original)
    expect(mergedBefore.map((entry) => `${entry.storage}:${entry.id}`)).toEqual([
      'legacy:hl-old-01',
      `legacy:${LEGACY_ID}`,
      'reference:hl-ref-01',
      `reference:${REF_ID}`,
    ])
    expect(removeLegacyHighlightFromFile(customFile, 'hl-missing')).toEqual(mergedBefore)
    expect(removeLegacyHighlightFromFile(customFile, REF_ID)).toEqual(mergedBefore)
    expect(await readFile(customFile, 'utf8')).toBe(original)
    expect(existsSync(backupDir)).toBe(false)

    // Delete the first legacy entry on the actual renamed path.
    const firstLegacyBlock = renderHighlights([
      { id: 'hl-old-01', quote: '旧条目一', page: 1 },
    ]).trimEnd()
    expect(legacyBefore).toContain(`${firstLegacyBlock}\n\n`)
    const expectedLegacyAfter = legacyBefore.replace(`${firstLegacyBlock}\n\n`, '')
    const afterRemove = removeLegacyHighlightFromFile(customFile, 'hl-old-01')
    expect(afterRemove.map((entry) => `${entry.storage}:${entry.id}`)).toEqual([
      `legacy:${LEGACY_ID}`,
      'reference:hl-ref-01',
      `reference:${REF_ID}`,
    ])
    expect(afterRemove.every((entry) => entry.storage !== undefined)).toBe(true)
    const disk = await readFile(customFile, 'utf8')
    expect(disk).toBe(parseAllHighlights(disk).length > 0 ? disk : '')
    expect(rawSection(disk, SECTION_HIGHLIGHTS, SECTION_HIGHLIGHT_REFS)).toBe(expectedLegacyAfter)
    expect(rawSection(disk, SECTION_HIGHLIGHT_REFS, '## AI 摘录')).toBe(refBefore)
    expect(disk.startsWith('---\nschema: 3\n')).toBe(true)
    expect(disk).toContain('[[自由双链-保留]]')
    expect(disk).toContain('<!-- 用户注释 -->')
    expect(disk).toContain('新区自由文本 <keep-ref>')
    expect(disk).not.toContain('hl-old-01')
    expect(readdirSync(backupDir)).toHaveLength(1)
    const latestBackup = [...readdirSync(backupDir)].sort(
      (a, b) => Number.parseInt(b, 10) - Number.parseInt(a, 10),
    )[0]
    expect(await readFile(path.join(backupDir, latestBackup ?? ''), 'utf8')).toBe(original)

    // Reference-only file removal leaves the (already edited) legacy bytes untouched.
    const legacyAfter = rawSection(disk, SECTION_HIGHLIGHTS, SECTION_HIGHLIGHT_REFS)
    const removedRef = removeReferenceHighlightFromFile(customFile, 'hl-ref-01')
    expect(removedRef.removed).toBe(true)
    expect(rawSection(removedRef.content, SECTION_HIGHLIGHTS, SECTION_HIGHLIGHT_REFS)).toBe(
      legacyAfter,
    )
    expect(removedRef.content).not.toContain('hl-ref-01')
    expect(parseHighlights(removedRef.content).map((entry) => entry.id)).toEqual([LEGACY_ID])
    expect(parseReferenceHighlights(removedRef.content).map((entry) => entry.id)).toEqual([REF_ID])
    expect(readdirSync(backupDir)).toHaveLength(2)
  })

  it('vault-level addReferenceHighlight/removeReferenceHighlight return the merged annotated view', async () => {
    const id = '2024-vault-ref'
    await putVaultNote(id, mixedNote(id))
    const added = addReferenceHighlight(vault, id, { quote: '新加', page: 5 })
    expect(added.map((entry) => `${entry.storage}:${entry.quote}`)).toEqual([
      'legacy:旧条目一',
      'legacy:旧条目二',
      'reference:新条目一',
      'reference:新条目二',
      'reference:新加',
    ])
    const newId = added.at(-1)?.id ?? ''
    expect(newId).toMatch(FRESH_ID)
    expect(newId).not.toMatch(/^hl-\d+$/)
    const removed = removeReferenceHighlight(vault, id, newId)
    expect(removed.map((entry) => `${entry.storage}:${entry.quote}`)).toEqual([
      'legacy:旧条目一',
      'legacy:旧条目二',
      'reference:新条目一',
      'reference:新条目二',
    ])
    // A missing reference id is a no-op returning the same merged view.
    expect(removeReferenceHighlight(vault, id, 'hl-missing')).toEqual(removed)
  })
})

describe('highlight id allocation across both blocks', () => {
  it('allocates inline block ids of exactly 16 characters (hl- + 13 CSPRNG hex)', () => {
    expect(HIGHLIGHT_ID_MAX_LENGTH).toBe(16)
    const added = addReferenceHighlightToContent(newNote(), { quote: 'bounded id', page: 1 })
    expect(added.created).toBe(true)
    expect(added.entry.id).toMatch(FRESH_ID)
    expect(added.entry.id).toHaveLength(16)
    expect(added.entry.id).toHaveLength(HIGHLIGHT_ID_MAX_LENGTH)
    expect(added.content).toContain(`^${added.entry.id}`)
    // The legacy writer shares the allocator and therefore the same bounded shape.
    const legacy = addHighlightToContent(renderNote(seed), { quote: 'bounded legacy', page: 1 })
    expect(legacy.entry.id).toMatch(FRESH_ID)
    expect(legacy.entry.id).toHaveLength(16)
  })

  it('keeps overlong hand-written ids read-only as-is and never renumbers them', () => {
    const overlongLegacy = `hl-${'0123456789abcdef'.repeat(2)}`
    const overlongRef = `hl-${'fedcba9876543210'.repeat(2)}`
    expect(overlongLegacy.length).toBeGreaterThan(HIGHLIGHT_ID_MAX_LENGTH)
    expect(overlongRef.length).toBeGreaterThan(HIGHLIGHT_ID_MAX_LENGTH)
    const note = `# Paper\n\n${SECTION_HIGHLIGHTS}\n\n> legacy long（p.1） ^${overlongLegacy}\n\n${SECTION_HIGHLIGHT_REFS}\n\n> ref long（p.2） ^${overlongRef}\n\n## AI 摘录\n`
    expect(parseHighlights(note).map((entry) => entry.id)).toEqual([overlongLegacy])
    expect(parseReferenceHighlights(note).map((entry) => entry.id)).toEqual([overlongRef])
    expect(parseAllHighlights(note).map((entry) => entry.id)).toEqual([overlongLegacy, overlongRef])

    const added = addReferenceHighlightToContent(note, { quote: 'fresh', page: 3 })
    expect(added.created).toBe(true)
    expect(added.entry.id).toMatch(FRESH_ID)
    expect(added.entry.id).toHaveLength(16)
    expect(added.content).toContain(`> legacy long（p.1） ^${overlongLegacy}`)
    expect(added.content).toContain(`> ref long（p.2） ^${overlongRef}`)
    expect(parseAllHighlights(added.content).map((entry) => entry.id)).toEqual([
      overlongLegacy,
      overlongRef,
      added.entry.id,
    ])

    // Removing another reference entry never rewrites the overlong hand-written ones.
    const removed = removeReferenceHighlightFromContent(added.content, 'hl-ref01')
    expect(removed.removed).toBe(false)
    const removedFresh = removeReferenceHighlightFromContent(added.content, added.entry.id)
    expect(removedFresh.removed).toBe(true)
    expect(removedFresh.content).toContain(`^${overlongLegacy}`)
    expect(removedFresh.content).toContain(`^${overlongRef}`)
    expect(parseAllHighlights(removedFresh.content).map((entry) => entry.id)).toEqual([
      overlongLegacy,
      overlongRef,
    ])
  })

  it('skips candidate ids already present in either block when adding a reference highlight', () => {
    const legacyId = `hl-${'a'.repeat(13)}`
    const refId = `hl-${'b'.repeat(13)}`
    const note = `# Paper\n\n${SECTION_HIGHLIGHTS}\n\n> legacy（p.1） ^${legacyId}\n\n${SECTION_HIGHLIGHT_REFS}\n\n> reference（p.2） ^${refId}\n\n## AI 摘录\n`
    // First candidate collides with the legacy block, second with the reference block.
    // Each planned 7-byte buffer gives 14 hex digits; the allocator keeps the first 13.
    cryptoControls.plannedHex.push('a'.repeat(14), 'b'.repeat(14), 'c'.repeat(14))
    const added = addReferenceHighlightToContent(note, { quote: 'fresh reference', page: 3 })
    expect(added.created).toBe(true)
    expect(added.entry.id).toBe(`hl-${'c'.repeat(13)}`)
    expect(added.entry.id).toHaveLength(16)
    expect(added.entry.id).not.toBe(legacyId)
    expect(added.entry.id).not.toBe(refId)
    expect(cryptoControls.plannedHex).toEqual([])
    expect(parseAllHighlights(added.content).map((entry) => entry.id)).toEqual([
      legacyId,
      refId,
      added.entry.id,
    ])
  })

  it('skips candidate ids already present in the reference block when adding a legacy highlight', () => {
    const legacyId = `hl-${'d'.repeat(13)}`
    const refId = `hl-${'e'.repeat(13)}`
    const note = `# Paper\n\n${SECTION_HIGHLIGHTS}\n\n> legacy（p.1） ^${legacyId}\n\n${SECTION_HIGHLIGHT_REFS}\n\n> reference（p.2） ^${refId}\n\n## AI 摘录\n`
    // First candidate collides with the legacy entry, second with the reference entry.
    cryptoControls.plannedHex.push('d'.repeat(14), 'e'.repeat(14), 'f'.repeat(14))
    const added = addHighlightToContent(note, { quote: 'fresh legacy', page: 3 })
    expect(added.created).toBe(true)
    expect(added.entry.id).toBe(`hl-${'f'.repeat(13)}`)
    expect(added.entry.id).toHaveLength(16)
    expect(parseAllHighlights(added.content).map((entry) => entry.id)).toEqual([
      legacyId,
      added.entry.id,
      refId,
    ])
    expect(cryptoControls.plannedHex).toEqual([])
  })
})
