import { existsSync, readdirSync } from 'node:fs'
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
  root = await mkdtemp(path.join(os.tmpdir(), 'rd-hl-safety-'))
  vault = path.join(root, 'vault')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const seed = { id: '2024-safe', title: 'Safety paper', authors: ['Ada'], year: 2024, tags: ['PHM'] }
const FRESH_ID = /^hl-[0-9a-f]{12,}$/
const RANDOM_ID = 'hl-a73de921b617'

/** Pure markdown note; `body` is the exact text between the heading EOL and the next heading. */
function noteText(body: string, eol = '\n'): string {
  const text = `# Paper\n\n## 高亮\n${body}## AI 摘录\n`
  return eol === '\n' ? text : text.replace(/\n/g, eol)
}

function linesBody(lines: string[]): string {
  return `${lines.join('\n')}\n`
}

function zhToken(quote: string, blockId?: string): string {
  return encodeURIComponent(
    JSON.stringify({ quote, ...(blockId === undefined ? {} : { blockId }) }),
  )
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

function assertOnlyCrlf(content: string): void {
  // After removing every valid CRLF pair no bare LF or CR may remain.
  expect(content.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/)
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

function latestBackupBytes(backupDir: string): Promise<Buffer> {
  const latest = [...readdirSync(backupDir)].sort(
    (a, b) => Number.parseInt(b, 10) - Number.parseInt(a, 10),
  )[0]
  return readFile(path.join(backupDir, latest ?? ''))
}

describe('highlight safety — ids and translations', () => {
  it('preserves legacy ids, never derives a new id from max+1 and never reuses a deleted id', () => {
    const legacy = noteText(
      `\n${renderHighlights([
        { id: 'hl-01', quote: 'old one', page: 1 },
        { id: 'hl-02', quote: 'old two', page: 2 },
      ])}\n`,
    )
    const first = addHighlightToContent(legacy, { quote: 'new one', page: 3 })
    expect(first.created).toBe(true)
    expect(first.entry.id).toMatch(FRESH_ID)
    expect(first.entry.id).not.toMatch(/^hl-\d+$/)
    expect(first.entry.id).not.toBe('hl-03')
    expect(parseHighlights(first.content).map((entry) => entry.id)).toEqual([
      'hl-01',
      'hl-02',
      first.entry.id,
    ])
    // Old entries keep their exact original bytes/ids; no renumbering.
    expect(first.content.startsWith(legacy.slice(0, legacy.indexOf('## AI 摘录')))).toBe(true)
    expect(highlightSection(first.content)).toContain('> old one（p.1） ^hl-01')

    const withoutLastLegacy = removeHighlightFromContent(first.content, 'hl-02')
    expect(withoutLastLegacy.removed).toBe(true)
    const again = addHighlightToContent(withoutLastLegacy.content, {
      quote: 'after delete',
      page: 4,
    })
    expect(again.created).toBe(true)
    expect(again.entry.id).toMatch(FRESH_ID)
    expect(again.entry.id).not.toBe('hl-02')
    expect(again.entry.id).not.toBe(first.entry.id)
    expect(parseHighlights(again.content).map((entry) => entry.id)).toEqual([
      'hl-01',
      first.entry.id,
      again.entry.id,
    ])
    expect(highlightSection(again.content)).not.toContain('^hl-02')
  })

  it('keeps a hand-written random block id and returns the original bytes after add+remove', () => {
    const manual = noteText(`\n> hand-written（p.1） ^${RANDOM_ID}\n<!-- span: 1-2 -->\n\n`)
    expect(parseHighlights(manual).map((entry) => entry.id)).toEqual([RANDOM_ID])
    const added = addHighlightToContent(manual, { quote: 'fresh', page: 2 })
    expect(added.entry.id).toMatch(FRESH_ID)
    expect(added.entry.id).not.toBe(RANDOM_ID)
    expect(parseHighlights(added.content).map((entry) => entry.id)).toEqual([
      RANDOM_ID,
      added.entry.id,
    ])
    expect(added.content).toContain(`> hand-written（p.1） ^${RANDOM_ID}`)
    const removed = removeHighlightFromContent(added.content, added.entry.id)
    expect(removed.removed).toBe(true)
    expect(removed.content).toBe(manual)
  })

  it('decodes and round-trips zhQuote longer than 500 characters without truncation', () => {
    const longZh = `${'它随时间改进。'.repeat(180)}尾标不丢`
    expect(longZh.length).toBeGreaterThan(500)
    const original = renderNote(seed)
    const added = addHighlightToContent(original, {
      quote: 'It improves over time.',
      page: 2,
      zhQuote: longZh,
      zhBlockId: 'p2-b4',
      note: '长译文也要完整',
    })
    expect(added.entry.zhQuote).toBe(longZh)
    const [parsedNew] = parseHighlights(added.content)
    expect(parsedNew?.zhQuote).toBe(longZh)
    expect(parsedNew?.zhBlockId).toBe('p2-b4')
    expect(parsedNew?.note).toBe('长译文也要完整')
    expect(highlightSection(added.content)).toContain(`<!-- zh: ${zhToken(longZh, 'p2-b4')} -->`)
    expect(removeHighlightFromContent(added.content, added.entry.id).content).toBe(original)

    // A pre-existing hand-written long comment is decoded fully and left verbatim.
    const legacy = noteText(
      `\n${renderHighlights([
        { id: 'hl-01', quote: 'legacy sentence', page: 1, zhQuote: longZh, zhBlockId: 'p1-b9' },
      ])}\n`,
    )
    const [legacyEntry] = parseHighlights(legacy)
    expect(legacyEntry?.zhQuote).toBe(longZh)
    expect(legacyEntry?.zhQuote?.length).toBe(longZh.length)
    const addedAgain = addHighlightToContent(legacy, { quote: 'another', page: 3 })
    expect(addedAgain.content.startsWith(legacy.slice(0, legacy.indexOf('## AI 摘录')))).toBe(true)
    expect(parseHighlights(addedAgain.content)[0]?.zhQuote).toBe(longZh)
    expect(
      renderHighlights([{ id: 'hl-01', quote: 'legacy', page: 1, zhQuote: longZh }]),
    ).toContain(zhToken(longZh))
  })
})

describe('highlight safety — byte-preserving content edits', () => {
  it('appends only inside the section, keeping wikilinks, comments, fences and blank lines byte-for-byte', () => {
    const before = [
      '',
      '[[自由双链-保留]]',
      '<!-- 用户自己的注释: do not touch -->',
      '',
      '',
      '> 旧格式句子（p.2） ^hl-01',
      '<!-- span: 10-20 -->',
      `<!-- zh: ${zhToken('旧译文', 'p2-b1')} -->`,
      '💡 我的想法：旧想法',
      '',
      '```md',
      '## 高亮',
      '# 伪标题',
      '> 代码里的引用（p.9） ^hl-inside-fence',
      '```',
      '',
      `> 手写随机条目（p.5） ^${RANDOM_ID}`,
      '',
      '尾巴自由文本 <keep>',
      '',
    ]
    const original = noteText(linesBody(before))
    const boundaryAt = original.indexOf('## AI 摘录\n')
    const originalPrefix = original.slice(0, boundaryAt)
    const originalSuffix = original.slice(boundaryAt)
    expect(parseHighlights(original).map((entry) => entry.id)).toEqual(['hl-01', RANDOM_ID])

    const added = addHighlightToContent(original, {
      quote: 'fresh  \n selection',
      page: 7,
      start: 100,
      end: 120,
      zhQuote: '新译文',
      zhBlockId: 'p7-b1',
      note: '新的想法',
    })
    expect(added.created).toBe(true)
    expect(added.entry.quote).toBe('fresh selection')
    // Every pre-existing byte of the section is a prefix; no rerender of the old entries.
    expect(added.content.startsWith(originalPrefix)).toBe(true)
    expect(added.content.endsWith(originalSuffix)).toBe(true)
    expect(added.content.split(originalPrefix).length - 1).toBe(1)

    const inserted = added.content.slice(
      originalPrefix.length,
      added.content.length - originalSuffix.length,
    )
    expect(inserted).toContain(`> fresh selection（p.7） ^${added.entry.id}`)
    expect(inserted).toContain('<!-- span: 100-120 -->')
    expect(inserted).toContain(`<!-- zh: ${zhToken('新译文', 'p7-b1')} -->`)
    expect(inserted).toContain('💡 我的想法：新的想法')
    // New entry is after all existing section content and before the next H2.
    expect(added.content.indexOf('尾巴自由文本 <keep>')).toBeLessThan(
      added.content.indexOf(`^${added.entry.id}`),
    )
    expect(added.content.indexOf(`^${added.entry.id}`)).toBeLessThan(
      added.content.indexOf('## AI 摘录\n'),
    )
    // Fenced quote-looking lines and fenced fake headings are not entries/blocks.
    expect(parseHighlights(added.content).map((entry) => entry.id)).toEqual([
      'hl-01',
      RANDOM_ID,
      added.entry.id,
    ])
    expect(highlightSection(added.content)).toContain('> 代码里的引用（p.9） ^hl-inside-fence')

    const removed = removeHighlightFromContent(added.content, added.entry.id)
    expect(removed).toEqual({ content: original, removed: true })
  })

  it('deletes a middle entry by cutting only its own lines and trailing separator blank line', () => {
    const lines = [
      '',
      '[[自由双链]]',
      '<!-- 用户注释 -->',
      '',
      '> first（p.1） ^hl-01',
      '<!-- span: 1-2 -->',
      `<!-- zh: ${zhToken('第一条译文', 'p1-b1')} -->`,
      '💡 我的想法：first thought',
      '',
      '> second（p.2） ^hl-a73de921b617',
      '<!-- span: 5-9 -->',
      '💡 我的想法：second thought',
      '',
      '> third（p.3） ^hl-03',
      `<!-- zh: ${zhToken('第三条译文')} -->`,
      '',
      '```md',
      '## 高亮',
      '# 假 H1',
      '> 代码引用（p.8） ^hl-fenced-sample',
      '```',
      '',
      '[[另一条自由双链]]',
      '',
    ]
    const original = noteText(linesBody(lines))
    expect(parseHighlights(original).map((entry) => entry.id)).toEqual([
      'hl-01',
      RANDOM_ID,
      'hl-03',
    ])

    const targetBlock =
      '> second（p.2） ^hl-a73de921b617\n<!-- span: 5-9 -->\n💡 我的想法：second thought\n\n'
    const removed = removeHighlightFromContent(original, RANDOM_ID)
    expect(removed.removed).toBe(true)
    expect(removed.content).toBe(original.replace(targetBlock, ''))
    expect(removed.content).not.toBe(original)
    expect(parseHighlights(removed.content).map((entry) => entry.id)).toEqual(['hl-01', 'hl-03'])
    // Everything outside the target range is literally identical.
    const remaining = original.replace(targetBlock, '')
    expect(removed.content).toContain('<!-- 用户注释 -->')
    expect(removed.content).toContain('[[自由双链]]')
    expect(removed.content).toContain('[[另一条自由双链]]')
    expect(removed.content).toContain('> 代码引用（p.8） ^hl-fenced-sample')
    expect(removed.content).toContain('💡 我的想法：first thought')
    expect(removed.content).toContain(zhToken('第三条译文'))
    expect(parseHighlights(removed.content)[1]?.zhQuote).toBe('第三条译文')
    expect(removed.content.length).toBe(remaining.length)

    // Deleting the last real entry keeps the fenced sample and free links untouched.
    const thirdBlock = `> third（p.3） ^hl-03\n<!-- zh: ${zhToken('第三条译文')} -->\n\n`
    const removedThird = removeHighlightFromContent(original, 'hl-03')
    expect(removedThird).toEqual({ content: original.replace(thirdBlock, ''), removed: true })
    expect(removedThird.content).toContain('> 代码引用（p.8） ^hl-fenced-sample')
    expect(removedThird.content).toContain('[[另一条自由双链]]')
    // Sample text inside a fence is not a real entry and can never be deleted.
    const fencedOnly = removeHighlightFromContent(original, 'hl-fenced-sample')
    expect(fencedOnly).toEqual({ content: original, removed: false })
  })

  it('preserves CRLF on add, middle delete and add+remove round trips', () => {
    const lines = [
      '',
      '<!-- keep CRLF comment -->',
      '',
      '> 第一（p.1） ^hl-01',
      '<!-- span: 1-2 -->',
      '',
      '> 第二（p.2） ^hl-a73de921b617',
      '<!-- span: 3-4 -->',
      '💡 我的想法：二',
      '',
      '> 第三（p.3） ^hl-03',
      '',
    ]
    const originalLF = noteText(linesBody(lines))
    const original = originalLF.replace(/\n/g, '\r\n')
    assertOnlyCrlf(original)
    const boundaryAt = original.indexOf('## AI 摘录\r\n')
    const originalPrefix = original.slice(0, boundaryAt)
    const originalSuffix = original.slice(boundaryAt)

    const added = addHighlightToContent(original, {
      quote: '新增 \n 含空白',
      page: 4,
      start: 5,
      end: 9,
      zhQuote: '中文译文',
      zhBlockId: 'p4-b1',
      note: '新想法',
    })
    expect(added.created).toBe(true)
    expect(added.entry.id).toMatch(FRESH_ID)
    assertOnlyCrlf(added.content)
    expect(added.content.startsWith(originalPrefix)).toBe(true)
    expect(added.content.endsWith(originalSuffix)).toBe(true)
    expect(added.content).toContain(
      `> 新增 含空白（p.4） ^${added.entry.id}\r\n<!-- span: 5-9 -->\r\n<!-- zh: ${zhToken('中文译文', 'p4-b1')} -->\r\n💡 我的想法：新想法\r\n\r\n## AI 摘录\r\n`,
    )
    expect(parseHighlights(added.content).map((entry) => entry.id)).toEqual([
      'hl-01',
      RANDOM_ID,
      'hl-03',
      added.entry.id,
    ])
    const parsedNew = parseHighlights(added.content)[3]
    expect(parsedNew).toMatchObject({
      quote: '新增 含空白',
      page: 4,
      start: 5,
      end: 9,
      zhQuote: '中文译文',
      zhBlockId: 'p4-b1',
      note: '新想法',
    })

    const middleBlock =
      '> 第二（p.2） ^hl-a73de921b617\r\n<!-- span: 3-4 -->\r\n💡 我的想法：二\r\n\r\n'
    const removedMiddle = removeHighlightFromContent(added.content, RANDOM_ID)
    expect(removedMiddle.removed).toBe(true)
    expect(removedMiddle.content).toBe(added.content.replace(middleBlock, ''))
    assertOnlyCrlf(removedMiddle.content)
    expect(parseHighlights(removedMiddle.content).map((entry) => entry.id)).toEqual([
      'hl-01',
      'hl-03',
      added.entry.id,
    ])

    // Delete a newly appended last entry: only its range + separator disappears.
    const removedLast = removeHighlightFromContent(added.content, added.entry.id)
    expect(removedLast.removed).toBe(true)
    expect(removedLast.content).toBe(original)
    assertOnlyCrlf(removedLast.content)
    // A later add at the same place never receives the deleted id.
    const addedAgain = addHighlightToContent(removedLast.content, { quote: 'another', page: 5 })
    expect(addedAgain.entry.id).toMatch(FRESH_ID)
    expect(addedAgain.entry.id).not.toBe(added.entry.id)
    assertOnlyCrlf(addedAgain.content)
  })

  it('preserves CRLF and a missing final newline when the highlight section is last', () => {
    const original = '# Paper\r\n\r\n## 高亮\r\n\r\n> 唯一（p.1） ^hl-01'
    expect(original.endsWith('\n')).toBe(false)
    expect(parseHighlights(original)).toHaveLength(1)
    const added = addHighlightToContent(original, { quote: '新条目', page: 2 })
    expect(added.created).toBe(true)
    expect(added.entry.id).toMatch(FRESH_ID)
    // Every old byte is retained; the new tail is CRLF-only and keeps "no final newline".
    expect(added.content.startsWith(original)).toBe(true)
    expect(added.content).toBe(`${original}\r\n\r\n> 新条目（p.2） ^${added.entry.id}`)
    expect(added.content.endsWith('\n')).toBe(false)
    assertOnlyCrlf(added.content)
    expect(parseHighlights(added.content).map((entry) => entry.id)).toEqual([
      'hl-01',
      added.entry.id,
    ])

    // Deleting the old last entry at EOF keeps the heading and the user's line endings.
    const removedOld = removeHighlightFromContent(original, 'hl-01')
    expect(removedOld).toEqual({ content: '# Paper\r\n\r\n## 高亮\r\n', removed: true })
    assertOnlyCrlf(removedOld.content)
  })
})

describe('highlight safety — ambiguity and boundaries', () => {
  it('refuses duplicate real highlight headings for both add and remove', () => {
    const duplicated = noteText(`\n> a（p.1） ^hl-01\n\n## 高亮\n\n> b（p.2） ^${RANDOM_ID}\n\n`)
    // Tolerant reads stay available for display.
    expect(parseHighlights(duplicated).map((entry) => entry.id)).toEqual(['hl-01'])
    expect(highlightSection(duplicated)).toContain('^hl-01')
    const addError = thrownBy(() => addHighlightToContent(duplicated, { quote: 'new', page: 3 }))
    expect(addError.code).toBe('ERR_NOTE_CORRUPT')
    expect(addError.message).toContain('2')
    const removeError = thrownBy(() => removeHighlightFromContent(duplicated, 'hl-01'))
    expect(removeError.code).toBe('ERR_NOTE_CORRUPT')
    // Even an already-present selection is not silently accepted on an ambiguous note.
    const idempotentError = thrownBy(() =>
      addHighlightToContent(duplicated, { quote: 'a', page: 1 }),
    )
    expect(idempotentError.code).toBe('ERR_NOTE_CORRUPT')
  })

  it('treats headings inside closed code fences as ordinary text; appends a real section if only the fake exists', () => {
    const fakeOnly = `# Paper\n\n\`\`\`md\n## 高亮\n\n> fake（p.1） ^${RANDOM_ID}\n\`\`\`\n`
    expect(highlightSection(fakeOnly)).toBe('')
    expect(parseHighlights(fakeOnly)).toEqual([])
    expect(removeHighlightFromContent(fakeOnly, RANDOM_ID)).toEqual({
      content: fakeOnly,
      removed: false,
    })
    const appended = addHighlightToContent(fakeOnly, { quote: 'real new', page: 2 })
    expect(appended.created).toBe(true)
    expect(appended.entry.id).toMatch(FRESH_ID)
    expect(appended.content.startsWith(fakeOnly)).toBe(true)
    // Existing closing fence is followed by a blank separator line, then a real new section.
    expect(appended.content).toBe(
      `${fakeOnly}\n## 高亮\n\n> real new（p.2） ^${appended.entry.id}\n`,
    )
    expect(parseHighlights(appended.content).map((entry) => entry.id)).toEqual([appended.entry.id])

    // A real section elsewhere is edited while the fenced fake stays byte-identical.
    const fakeAndReal = `# Paper\n\n\`\`\`md\n## 高亮\n\n> fake（p.1） ^${RANDOM_ID}\n\`\`\`\n\n## 高亮\n\n> real（p.2） ^hl-01\n\n## AI 摘录\n`
    const added = addHighlightToContent(fakeAndReal, { quote: 'added', page: 3 })
    expect(added.created).toBe(true)
    expect(added.content.startsWith(fakeAndReal.slice(0, fakeAndReal.indexOf('## AI 摘录')))).toBe(
      true,
    )
    expect(added.content).toContain(`> fake（p.1） ^${RANDOM_ID}\n\`\`\`\n`)
    const removed = removeHighlightFromContent(added.content, added.entry.id)
    expect(removed.content).toBe(fakeAndReal)
    expect(parseHighlights(fakeAndReal).map((entry) => entry.id)).toEqual(['hl-01'])
  })

  it('refuses when an unclosed fence makes the real section boundary ambiguous', () => {
    const unclosed = noteText(`\n> locked（p.1） ^hl-01\n\n\`\`\`md\n## 伪标题\n> still code\n`)
    const addError = thrownBy(() => addHighlightToContent(unclosed, { quote: 'new', page: 2 }))
    expect(addError.code).toBe('ERR_NOTE_CORRUPT')
    const removeError = thrownBy(() => removeHighlightFromContent(unclosed, 'hl-01'))
    expect(removeError.code).toBe('ERR_NOTE_CORRUPT')
    // Missing section + unclosed fence: appending would land inside the code block.
    const noSection = '# Paper\n\n```\nnot closed\n'
    expect(thrownBy(() => addHighlightToContent(noSection, { quote: 'x', page: 1 })).code).toBe(
      'ERR_NOTE_CORRUPT',
    )
    expect(removeHighlightFromContent(noSection, 'hl-01')).toEqual({
      content: noSection,
      removed: false,
    })
  })

  it('refuses to delete a duplicated id, keeps every duplicate, and lets add pick a fresh id', () => {
    const duplicated = noteText(
      `\n> first copy（p.1） ^hl-duplicate\n\n> second copy（p.2） ^hl-duplicate\n\n`,
    )
    expect(parseHighlights(duplicated).map((entry) => entry.quote)).toEqual([
      'first copy',
      'second copy',
    ])
    const error = thrownBy(() => removeHighlightFromContent(duplicated, 'hl-duplicate'))
    expect(error.code).toBe('ERR_NOTE_CORRUPT')
    expect(error.message).toContain('hl-duplicate')

    const added = addHighlightToContent(duplicated, { quote: 'fresh', page: 3 })
    expect(added.created).toBe(true)
    expect(added.entry.id).toMatch(FRESH_ID)
    expect(added.entry.id).not.toBe('hl-duplicate')
    expect(added.content.startsWith(duplicated.slice(0, duplicated.indexOf('## AI 摘录')))).toBe(
      true,
    )
    expect(parseHighlights(added.content).map((entry) => entry.quote)).toEqual([
      'first copy',
      'second copy',
      'fresh',
    ])
    // Duplicate ids are still ambiguous after adding; removal remains refused.
    expect(thrownBy(() => removeHighlightFromContent(added.content, 'hl-duplicate')).code).toBe(
      'ERR_NOTE_CORRUPT',
    )
  })

  it('refuses to delete a target followed by unknown structure it cannot attribute', () => {
    const unknownAfterSpan = noteText(
      `\n> bad（p.1） ^hl-bad\n<!-- span: 10-20 -->\n<!-- free note glued to the entry -->\n\n> good（p.2） ^hl-02\n\n`,
    )
    expect(parseHighlights(unknownAfterSpan).map((entry) => entry.id)).toEqual(['hl-bad', 'hl-02'])
    const error = thrownBy(() => removeHighlightFromContent(unknownAfterSpan, 'hl-bad'))
    expect(error.code).toBe('ERR_NOTE_CORRUPT')
    // Another entry with a clean boundary can still be removed without touching the ambiguous one.
    const removedGood = removeHighlightFromContent(unknownAfterSpan, 'hl-02')
    expect(removedGood.removed).toBe(true)
    expect(parseHighlights(removedGood.content).map((entry) => entry.id)).toEqual(['hl-bad'])
    expect(removedGood.content).toContain('<!-- free note glued to the entry -->')

    const malformedSpan = noteText(
      `\n> bad（p.1） ^hl-bad\n<!-- span: nope -->\n\n> good（p.2） ^hl-02\n\n`,
    )
    expect(thrownBy(() => removeHighlightFromContent(malformedSpan, 'hl-bad')).code).toBe(
      'ERR_NOTE_CORRUPT',
    )
    // A normal unknown block separated by a blank line is user content, not part of the entry.
    const separated = noteText(`\n> fine（p.1） ^hl-fine\n\n<!-- standalone user block -->\n\n`)
    const removed = removeHighlightFromContent(separated, 'hl-fine')
    expect(removed.removed).toBe(true)
    expect(removed.content).toContain('<!-- standalone user block -->')
    expect(parseHighlights(removed.content)).toEqual([])
  })

  it('appends a new section at EOF while preserving existing bytes and final-newline style', () => {
    const noSection = '# Paper\n\n## 摘要\n\n用户自己的内容\n'
    expect(parseHighlights(noSection)).toEqual([])
    expect(removeHighlightFromContent(noSection, 'hl-01')).toEqual({
      content: noSection,
      removed: false,
    })
    const added = addHighlightToContent(noSection, { quote: 'first', page: 2 })
    expect(added.created).toBe(true)
    expect(added.entry.id).toMatch(FRESH_ID)
    expect(added.content.startsWith(noSection)).toBe(true)
    expect(added.content).toBe(
      `# Paper\n\n## 摘要\n\n用户自己的内容\n\n## 高亮\n\n> first（p.2） ^${added.entry.id}\n`,
    )
    expect(parseHighlights(added.content)).toHaveLength(1)

    const crlfNoFinalNewline = '# Paper\r\n\r\n用户文本'
    const appendedCrlf = addHighlightToContent(crlfNoFinalNewline, { quote: 'crlf', page: 1 })
    expect(appendedCrlf.content).toBe(
      `${crlfNoFinalNewline}\r\n\r\n## 高亮\r\n\r\n> crlf（p.1） ^${appendedCrlf.entry.id}`,
    )
    assertOnlyCrlf(appendedCrlf.content)
    expect(appendedCrlf.content.endsWith('\n')).toBe(false)
    expect(parseHighlights(appendedCrlf.content)).toHaveLength(1)
  })
})

describe('highlight safety — real vault file operations', () => {
  it('keeps CRLF, free links, comments and fenced headings intact through add, backup and middle delete', async () => {
    const id = '2024-crlf'
    const manualBodyLines = [
      '',
      '[[自由双链-真实文件]]',
      '<!-- 用户注释-真实文件 -->',
      '',
      '> 手写旧条目（p.1） ^hl-01',
      '<!-- span: 1-2 -->',
      '💡 我的想法：手写想法',
      '',
      `> 手写随机条目（p.2） ^${RANDOM_ID}`,
      '<!-- span: 3-4 -->',
      '💡 我的想法：待删除',
      '',
      '```md',
      '## 高亮',
      '# 假一级标题',
      '## 假二级标题',
      '> 代码中的引用（p.9） ^hl-in-code',
      '```',
      '',
      '[[文末自由双链]]',
      '',
    ]
    const template = renderNote({ ...seed, id })
    const marker = '## 高亮\n\n## AI 摘录\n'
    expect(template).toContain(marker)
    const originalLF = template.replace(
      marker,
      `## 高亮\n${linesBody(manualBodyLines)}## AI 摘录\n`,
    )
    const original = originalLF.replace(/\n/g, '\r\n')
    assertOnlyCrlf(original)
    const { file, backupDir } = await putVaultNote(id, original)
    expect(existsSync(backupDir)).toBe(false)
    expect(listHighlights(vault, id).map((entry) => entry.id)).toEqual(['hl-01', RANDOM_ID])

    const addedList = addHighlight(vault, id, {
      quote: '插件新增',
      page: 3,
      start: 10,
      end: 20,
      zhQuote: '新增译文'.repeat(160),
      zhBlockId: 'p3-b1',
      note: '插件想法',
    })
    expect(addedList.map((entry) => entry.id)).toEqual(['hl-01', RANDOM_ID, addedList[2]?.id])
    const newId = addedList[2]?.id ?? ''
    expect(newId).toMatch(FRESH_ID)
    expect(addedList[2]?.zhQuote).toBe('新增译文'.repeat(160))

    const afterAdd = await readFile(file, 'utf8')
    assertOnlyCrlf(afterAdd)
    const boundaryAt = original.indexOf('## AI 摘录\r\n')
    const originalPrefix = original.slice(0, boundaryAt)
    const originalSuffix = original.slice(boundaryAt)
    // All original bytes before and after the single insertion point are identical.
    expect(afterAdd.startsWith(originalPrefix)).toBe(true)
    expect(afterAdd.endsWith(originalSuffix)).toBe(true)
    expect(afterAdd).toContain(`> 手写旧条目（p.1） ^hl-01\r\n`)
    expect(afterAdd).toContain(`> 手写随机条目（p.2） ^${RANDOM_ID}\r\n`)
    expect(afterAdd).toContain('[[自由双链-真实文件]]\r\n')
    expect(afterAdd).toContain('<!-- 用户注释-真实文件 -->\r\n')
    expect(afterAdd).toContain('# 假一级标题\r\n## 假二级标题\r\n')
    expect(afterAdd).toContain(`> 插件新增（p.3） ^${newId}\r\n<!-- span: 10-20 -->\r\n`)
    expect(afterAdd).toContain('[[文末自由双链]]\r\n\r\n')
    expect(listHighlights(vault, id)).toHaveLength(3)
    expect(readdirSync(backupDir)).toHaveLength(1)
    expect(await latestBackupBytes(backupDir)).toEqual(Buffer.from(original, 'utf8'))
    expect(parseHighlights(afterAdd).some((entry) => entry.id === 'hl-in-code')).toBe(false)

    // Deleting the middle random entry removes only its own block + separator.
    const backupsBeforeDelete = readdirSync(backupDir).length
    const remaining = removeHighlight(vault, id, RANDOM_ID)
    expect(remaining.map((entry) => entry.id)).toEqual(['hl-01', newId])
    const afterDelete = await readFile(file, 'utf8')
    const middleBlock = `> 手写随机条目（p.2） ^${RANDOM_ID}\r\n<!-- span: 3-4 -->\r\n💡 我的想法：待删除\r\n\r\n`
    expect(afterDelete).toBe(afterAdd.replace(middleBlock, ''))
    assertOnlyCrlf(afterDelete)
    expect(afterDelete).toContain(`> 手写旧条目（p.1） ^hl-01\r\n`)
    expect(afterDelete).toContain('[[自由双链-真实文件]]\r\n')
    expect(afterDelete).toContain('# 假一级标题\r\n## 假二级标题\r\n')
    expect(afterDelete).toContain('> 代码中的引用（p.9） ^hl-in-code\r\n')
    expect(afterDelete).toContain('[[文末自由双链]]\r\n\r\n')
    expect(afterDelete).not.toContain(`^${RANDOM_ID}\r\n`)
    expect(readdirSync(backupDir)).toHaveLength(backupsBeforeDelete + 1)
    expect(await latestBackupBytes(backupDir)).toEqual(Buffer.from(afterAdd, 'utf8'))

    // Delete the last plugin entry, then add again: fresh id, no reuse, old bytes intact.
    const withoutNew = removeHighlight(vault, id, newId)
    expect(withoutNew.map((entry) => entry.id)).toEqual(['hl-01'])
    const again = addHighlight(vault, id, { quote: '再来一条', page: 5 })
    const againId = again[1]?.id ?? ''
    expect(againId).toMatch(FRESH_ID)
    expect(againId).not.toBe(newId)
    expect(again.map((entry) => entry.id)).toEqual(['hl-01', againId])
    const final = await readFile(file, 'utf8')
    assertOnlyCrlf(final)
    expect(final).toContain(`> 手写旧条目（p.1） ^hl-01\r\n`)
    expect(final).toContain('[[自由双链-真实文件]]\r\n')
    expect(final).toContain('<!-- 用户注释-真实文件 -->\r\n')
    expect(final).toContain('> 代码中的引用（p.9） ^hl-in-code\r\n')
    expect(final).not.toContain(`^${newId}`)
  })

  it('refuses corrupt or ambiguous notes without writing a byte or creating a backup', async () => {
    const makeTemplate = (id: string): string => renderNote({ ...seed, id })
    const marker = '## 高亮\n\n## AI 摘录\n'
    const cases: Array<{
      id: string
      content: string
      add?: boolean
      remove?: string
    }> = [
      {
        id: '2024-dup-heading',
        content: makeTemplate('2024-dup-heading').replace(
          marker,
          `## 高亮\n\n> a（p.1） ^hl-01\n\n## 高亮\n\n> b（p.2） ^${RANDOM_ID}\n\n## AI 摘录\n`,
        ),
        add: true,
        remove: 'hl-01',
      },
      {
        id: '2024-dup-id',
        content: makeTemplate('2024-dup-id').replace(
          marker,
          `## 高亮\n\n> first（p.1） ^hl-same\n\n> second（p.2） ^hl-same\n\n## AI 摘录\n`,
        ),
        remove: 'hl-same',
      },
      {
        id: '2024-unknown-structure',
        content: makeTemplate('2024-unknown-structure').replace(
          marker,
          `## 高亮\n\n> bad（p.1） ^hl-bad\n<!-- span: 1-2 -->\n<!-- stranded -->\n\n> good（p.2） ^hl-good\n\n## AI 摘录\n`,
        ),
        remove: 'hl-bad',
      },
      {
        id: '2024-unclosed-fence',
        content: makeTemplate('2024-unclosed-fence').replace(
          marker,
          `## 高亮\n\n> locked（p.1） ^hl-locked\n\n\`\`\`md\n## 未闭合\n> code sample\n`,
        ),
        add: true,
        remove: 'hl-locked',
      },
    ]
    for (const entry of cases) {
      const { file, backupDir } = await putVaultNote(entry.id, entry.content)
      const before = await readFile(file)
      expect(existsSync(backupDir)).toBe(false)
      if (entry.add === true) {
        const error = thrownBy(() => addHighlight(vault, entry.id, { quote: 'new', page: 4 }))
        expect(error.code).toBe('ERR_NOTE_CORRUPT')
        expect((await readFile(file)).equals(before)).toBe(true)
        expect(existsSync(backupDir)).toBe(false)
      }
      if (entry.remove !== undefined) {
        const error = thrownBy(() => removeHighlight(vault, entry.id, entry.remove ?? ''))
        expect(error.code).toBe('ERR_NOTE_CORRUPT')
        expect((await readFile(file)).equals(before)).toBe(true)
        expect(existsSync(backupDir)).toBe(false)
      }
    }
  })

  it('treats repeated adds and missing removes as true no-ops on a hand-written CRLF note', async () => {
    const id = '2024-noop-crlf'
    const marker = '## 高亮\n\n## AI 摘录\n'
    const original = renderNote({ ...seed, id })
      .replace(
        marker,
        `## 高亮\n\n<!-- 手写注释 -->\n\n> 已有（p.1） ^${RANDOM_ID}\n💡 我的想法：保留\n\n## AI 摘录\n`,
      )
      .replace(/\n/g, '\r\n')
    const { file, backupDir } = await putVaultNote(id, original)
    const before = await readFile(file)
    expect(removeHighlight(vault, id, 'hl-missing')).toEqual(parseHighlights(original))
    expect(existsSync(backupDir)).toBe(false)
    expect((await readFile(file)).equals(before)).toBe(true)

    const first = addHighlight(vault, id, { quote: 'once', page: 3, note: '一次' })
    expect(first).toHaveLength(2)
    const afterFirst = await readFile(file)
    expect(afterFirst.equals(before)).toBe(false)
    expect(readdirSync(backupDir)).toHaveLength(1)
    const again = addHighlight(vault, id, { quote: 'once', page: 3, note: '一次' })
    expect(again).toEqual(first)
    expect((await readFile(file)).equals(afterFirst)).toBe(true)
    expect(readdirSync(backupDir)).toHaveLength(1)
    const missingAgain = removeHighlight(vault, id, 'hl-missing')
    expect(missingAgain.map((entry) => entry.quote)).toEqual(['已有', 'once'])
    expect((await readFile(file)).equals(afterFirst)).toBe(true)
    expect(readdirSync(backupDir)).toHaveLength(1)
  })
})
