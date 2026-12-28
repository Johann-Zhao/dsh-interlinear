import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { vaultPaths } from '../../src/host/vault/config'
import {
  applyNotePatch,
  NOTE_BACKUP_RETENTION,
  NOTE_UPDATE_MAX_ATTEMPTS,
  parseNote,
  renderNote,
  replaceSection,
  SECTION_HIGHLIGHTS,
  SECTION_SUMMARY,
  updateNoteFile,
  writeNoteAtomic,
} from '../../src/host/vault/note'
import { isAppError } from '../../src/shared/errors'

const seed = {
  id: '2024-zhu-cloud-edge',
  title: 'Cloud-Edge Test-Time Adaptation',
  authors: ['Mengliang Zhu'],
  year: 2024,
  venue: 'Advanced Engineering Informatics',
  doi: '10.1016/j.aei.2024.102514',
  tags: ['故障诊断', '迁移学习'],
  parseQuality: 'high' as const,
  pdfPath: 'Research/Papers/2024-zhu-cloud-edge/2024-zhu-cloud-edge.pdf',
}

let root: string

const CORRUPT_YAML = '---\nid: [broken\ntitle: 坏笔记\n---\n\n# 坏笔记\n\n请保留我。\n'
const MISSING_FRONTMATTER = '# 没有 frontmatter 的笔记\n\n用户正文必须保留。\n'
const UNCLOSED_FRONTMATTER = '---\nid: 2024-zhu-cloud-edge\ntitle: 没闭合\n\n正文\n'
const LIST_FRONTMATTER = '---\n- a\n- b\n---\n\n# 列表不是 frontmatter\n'
const EMPTY_FRONTMATTER = '---\n---\n\n# 空 frontmatter\n'
const SCALAR_FRONTMATTER = '---\njust-a-scalar\n---\n\n# 标量不是映射\n'

function thrownBy(fn: () => unknown): unknown {
  try {
    fn()
  } catch (error) {
    return error
  }
  throw new Error('expected function to throw')
}

function appCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined
  return String((error as { code: unknown }).code)
}

function expectAppError(fn: () => unknown, code: string): Record<string, unknown> {
  const error = thrownBy(fn)
  expect(isAppError(error)).toBe(true)
  expect(error).toMatchObject({ code })
  return error as unknown as Record<string, unknown>
}

function notePathFor(id: string): string {
  return path.join(vaultPaths(root).papersDir, id, `${id}.md`)
}

function backupDirFor(id: string): string {
  return path.join(vaultPaths(root).cacheDir, 'backups', 'notes', id)
}

async function seedNote(id: string, content: string): Promise<string> {
  const file = notePathFor(id)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, content, 'utf8')
  return file
}

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'rd-note-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('renderNote', () => {
  it('renders contract frontmatter and the three owned sections', () => {
    const note = renderNote(seed)
    expect(note).toContain('schema: 2')
    expect(note).toContain('id: 2024-zhu-cloud-edge')
    expect(note).toContain('status: 待读')
    expect(note).toContain('summary: none')
    expect(note).toContain('# Cloud-Edge Test-Time Adaptation')
    expect(note).toContain(SECTION_SUMMARY)
    expect(note).toContain(SECTION_HIGHLIGHTS)
    expect(note).toContain('## AI 摘录')
    // frontmatter must be valid for round-tripping
    const parsed = parseNote(note)
    expect(parsed.missingFrontmatter).toBe(false)
    expect(parsed.invalidFrontmatter).toBe(false)
    expect(parsed.frontmatter['title']).toBe(seed.title)
    expect(parsed.frontmatter['tags']).toEqual(['故障诊断', '迁移学习'])
  })
})

describe('parseNote frontmatter health', () => {
  it('distinguishes missing frontmatter from damaged YAML without crashing', () => {
    const missing = parseNote(MISSING_FRONTMATTER)
    expect(missing.missingFrontmatter).toBe(true)
    expect(missing.invalidFrontmatter).toBe(false)
    expect(missing.frontmatter).toEqual({})
    expect(missing.body).toBe(MISSING_FRONTMATTER)

    const corrupt = parseNote(CORRUPT_YAML)
    expect(corrupt.missingFrontmatter).toBe(false)
    expect(corrupt.invalidFrontmatter).toBe(true)
    expect(corrupt.frontmatter).toEqual({})
    // The body is still readable for tolerant read-only consumers.
    expect(corrupt.body).toContain('# 坏笔记')
    expect(corrupt.body).toContain('请保留我。')

    const unclosed = parseNote(UNCLOSED_FRONTMATTER)
    expect(unclosed.missingFrontmatter).toBe(true)
    expect(unclosed.invalidFrontmatter).toBe(true)
    expect(unclosed.body).toBe(UNCLOSED_FRONTMATTER)
  })

  it.each([
    ['list', LIST_FRONTMATTER, '列表不是 frontmatter'],
    ['empty', EMPTY_FRONTMATTER, '空 frontmatter'],
    ['scalar', SCALAR_FRONTMATTER, '标量不是映射'],
    ['null', '---\nnull\n---\n\n正文\n', '正文'],
  ])('flags a non-mapping %s YAML block as invalid frontmatter', (_name, content, bodyText) => {
    const parsed = parseNote(content)
    expect(parsed.missingFrontmatter).toBe(false)
    expect(parsed.invalidFrontmatter).toBe(true)
    expect(parsed.frontmatter).toEqual({})
    expect(parsed.body).toContain(bodyText)
  })
})

describe('applyNotePatch', () => {
  it('replaces only the owned sections and keeps user content', () => {
    let note = renderNote(seed)
    note = `${note}\n## 我的总结\n\n这段是我自己写的，工具不能删。\n`
    const patched = applyNotePatch(note, {
      summary: '> 一句话结论：跨域故障诊断用云边协同。',
      highlights: '> 原文（p.3） ^hl-01\n',
      frontmatter: { status: '在读' },
    })
    expect(patched).toContain('一句话结论')
    expect(patched).toContain('^hl-01')
    expect(patched).toContain('这段是我自己写的，工具不能删。')
    expect(patched).toContain('status: 在读')
    // other sections untouched
    expect(patched).toContain('## AI 摘录')
  })

  it('is idempotent for identical patches', () => {
    const note = renderNote(seed)
    const patch = { summary: '摘要内容', highlights: '> 高亮（p.1） ^hl-01' }
    const once = applyNotePatch(note, patch)
    const twice = applyNotePatch(once, patch)
    expect(twice).toBe(once)
  })

  it('appends a missing section instead of overwriting the file', () => {
    const content = '---\ntitle: x\n---\n\n# x\n\n## 摘要\n\n空\n'
    const patched = applyNotePatch(content, { aiExcerpt: 'Q: 这篇讲了什么？\nA: 跨域诊断。' })
    expect(patched).toContain('## AI 摘录')
    expect(patched).toContain('跨域诊断')
    expect(patched).toContain('## 摘要')
  })

  it('keeps every existing frontmatter field and only merges explicit patch keys', () => {
    const original = renderNote(seed).replace(
      'schema: 2\n',
      'schema: 2\ncustom_user_field: keep-me\nreview_note: 用户自己的 YAML\n',
    )
    const patched = applyNotePatch(original, {
      frontmatter: { status: '在读', last_page: 7 },
    })
    const fm = parseNote(patched).frontmatter
    expect(fm).toMatchObject({
      custom_user_field: 'keep-me',
      review_note: '用户自己的 YAML',
      id: seed.id,
      title: seed.title,
      authors: seed.authors,
      year: 2024,
      doi: seed.doi,
      status: '在读',
      last_page: 7,
    })
  })

  it.each([
    ['broken YAML', CORRUPT_YAML],
    ['missing frontmatter', MISSING_FRONTMATTER],
    ['unclosed frontmatter', UNCLOSED_FRONTMATTER],
    ['list YAML', LIST_FRONTMATTER],
    ['empty YAML', EMPTY_FRONTMATTER],
    ['scalar YAML', SCALAR_FRONTMATTER],
  ])('refuses to rewrite a note with %s and throws ERR_NOTE_CORRUPT', (_name, content) => {
    const error = expectAppError(
      () => applyNotePatch(content, { frontmatter: { last_page: 4 } }),
      'ERR_NOTE_CORRUPT',
    )
    expect(String(error['hint'])).toContain('备份')
  })
})

describe('replaceSection', () => {
  it('does not swallow the next section when replacing', () => {
    const body = '## 摘要\n\n旧内容\n\n## 高亮\n\n> 旧高亮\n\n## AI 摘录\n\n旧对话\n'
    const next = replaceSection(body, '## 摘要', '新摘要')
    expect(next).toContain('新摘要')
    expect(next).not.toContain('旧内容')
    expect(next).toContain('## 高亮\n\n> 旧高亮')
    expect(next).toContain('## AI 摘录\n\n旧对话')
  })
})

describe('updateNoteFile', () => {
  it('writes atomically, preserves user edits and is idempotent on disk', async () => {
    const file = path.join(root, 'Papers', 'p', 'p.md')
    await writeFile(file, renderNote(seed), 'utf8').catch(async () => {
      const { mkdir } = await import('node:fs/promises')
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, renderNote(seed), 'utf8')
    })

    // user adds a paragraph in Obsidian
    const withUser = `${await readFile(file, 'utf8')}\n我的备注：这段很重要。\n`
    await writeFile(file, withUser, 'utf8')

    const first = updateNoteFile(file, { summary: '新摘要', frontmatter: { last_page: 4 } })
    expect(first).toContain('我的备注：这段很重要。')
    expect(first).toContain('last_page: 4')
    expect(first).toContain('新摘要')

    const second = updateNoteFile(file, { summary: '新摘要', frontmatter: { last_page: 4 } })
    expect(second).toBe(first)
    expect(await readFile(file, 'utf8')).toBe(first)
  })

  it('refuses to write damaged YAML: structured error, bytes untouched, no backup or temp file', async () => {
    const id = seed.id
    const file = await seedNote(id, CORRUPT_YAML)
    const before = await readFile(file)

    const error = expectAppError(
      () => updateNoteFile(file, { frontmatter: { last_page: 7 } }),
      'ERR_NOTE_CORRUPT',
    )
    expect(String(error['hint'])).toContain('备份')
    expect(isAppError(error)).toBe(true)

    // The reader path used when flipping pages (last_page) must not damage it either.
    expect((await readFile(file)).equals(before)).toBe(true)
    expect(existsSync(backupDirFor(id))).toBe(false)
    expect(readdirSync(path.dirname(file))).toEqual([`${id}.md`])
  })

  it('refuses page-flip style patches on missing or unclosed frontmatter without rewriting', async () => {
    for (const [id, content] of [
      ['missing-fm', MISSING_FRONTMATTER],
      ['unclosed-fm', UNCLOSED_FRONTMATTER],
      ['list-fm', LIST_FRONTMATTER],
    ] as const) {
      const file = await seedNote(id, content)
      const before = await readFile(file)
      expectAppError(
        () => updateNoteFile(file, { frontmatter: { last_page: 2 } }),
        'ERR_NOTE_CORRUPT',
      )
      expect((await readFile(file)).equals(before)).toBe(true)
      expect(existsSync(backupDirFor(id))).toBe(false)
    }
  })

  it('backs up the exact previous bytes before overwriting and is idempotent on repeat', async () => {
    const id = seed.id
    const original = renderNote(seed)
    const file = await seedNote(id, original)
    const backupDir = backupDirFor(id)
    expect(existsSync(backupDir)).toBe(false)

    const updated = updateNoteFile(file, { summary: '新摘要', frontmatter: { last_page: 4 } })
    const backups = readdirSync(backupDir)
    expect(backups).toHaveLength(1)
    expect(backups[0]).toMatch(/^\d+-[0-9a-f]+\.md$/)
    expect(
      (await readFile(path.join(backupDir, backups[0] ?? ''))).equals(Buffer.from(original)),
    ).toBe(true)
    expect(await readFile(file, 'utf8')).toBe(updated)
    // The new note atomically replaced the old one: no temp files left next to it.
    expect(readdirSync(path.dirname(file))).toEqual([`${id}.md`])

    const second = updateNoteFile(file, { summary: '新摘要', frontmatter: { last_page: 4 } })
    expect(second).toBe(updated)
    expect(readdirSync(backupDir)).toHaveLength(1)
    expect(await readFile(file, 'utf8')).toBe(updated)
  })

  it('retains only the most recent backups for a note', async () => {
    const id = seed.id
    const file = await seedNote(id, renderNote(seed))
    const backupDir = backupDirFor(id)
    for (let index = 0; index < NOTE_BACKUP_RETENTION + 2; index += 1) {
      updateNoteFile(file, { summary: `补丁标记-${index}` })
    }
    const backups = readdirSync(backupDir).sort()
    expect(backups).toHaveLength(NOTE_BACKUP_RETENTION)
    const contents = await Promise.all(
      backups.map((name) => readFile(path.join(backupDir, name), 'utf8')),
    )
    // Backup 0 (original) and backup 1 (after patch 0) were pruned.
    expect(contents[0]).toContain('补丁标记-1')
    expect(contents[0]).not.toContain('补丁标记-0')
    expect(contents[contents.length - 1]).toContain(`补丁标记-${NOTE_BACKUP_RETENTION}`)
    expect(await readFile(file, 'utf8')).toContain(`补丁标记-${NOTE_BACKUP_RETENTION + 1}`)
  })

  it('does not overwrite the note when the backup cannot be written', async () => {
    const id = seed.id
    const file = await seedNote(id, renderNote(seed))
    const before = await readFile(file)
    // Occupy `.research-desk` with a regular file so creating the backup dir fails.
    const cacheDir = vaultPaths(root).cacheDir
    await mkdir(path.dirname(cacheDir), { recursive: true })
    await writeFile(cacheDir, 'not a directory', 'utf8')

    const error = thrownBy(() => updateNoteFile(file, { summary: '不应写入' }))
    expect(error).toBeInstanceOf(Error)
    expect((await readFile(file)).equals(before)).toBe(true)
    expect(readdirSync(path.dirname(file))).toEqual([`${id}.md`])
  })

  it('writeNoteAtomic also backs up an existing file and skips backups for new files', async () => {
    const id = seed.id
    const original = renderNote(seed)
    const file = await seedNote(id, original)
    writeNoteAtomic(file, `${original}\n直接写入的新内容\n`)
    const backups = readdirSync(backupDirFor(id))
    expect(backups).toHaveLength(1)
    expect(
      (await readFile(path.join(backupDirFor(id), backups[0] ?? ''))).equals(Buffer.from(original)),
    ).toBe(true)
    expect(await readFile(file, 'utf8')).toContain('直接写入的新内容')

    const freshId = '2024-brand-new'
    const freshFile = notePathFor(freshId)
    writeNoteAtomic(freshFile, renderNote({ ...seed, id: freshId }))
    expect(existsSync(freshFile)).toBe(true)
    expect(existsSync(backupDirFor(freshId))).toBe(false)
  })

  it('function patch re-reads fresh content on retry after an external edit and never loses it', async () => {
    const id = seed.id
    const original = renderNote(seed)
    const file = await seedNote(id, original)
    let calls = 0
    const next = updateNoteFile(file, (current) => {
      calls += 1
      if (calls === 1) {
        // Simulate Obsidian saving while the plugin is preparing its update.
        writeFileSync(file, `${current}\n外部编辑内容\n`, 'utf8')
        return { summary: '插件新摘要' }
      }
      return { summary: '插件新摘要' }
    })
    expect(calls).toBe(2)
    expect(next).toContain('外部编辑内容')
    expect(next).toContain('插件新摘要')
    expect(await readFile(file, 'utf8')).toBe(next)
    const backups = readdirSync(backupDirFor(id))
    expect(backups).toHaveLength(1)
    const saved = await readFile(path.join(backupDirFor(id), backups[0] ?? ''), 'utf8')
    expect(saved).toBe(`${original}\n外部编辑内容\n`)
  })

  it('throws a structured error and never overwrites when the file keeps changing', async () => {
    const id = seed.id
    const file = await seedNote(id, renderNote(seed))
    let calls = 0
    const error = thrownBy(() =>
      updateNoteFile(file, (current) => {
        calls += 1
        writeFileSync(file, `${current}\n干扰-${calls}\n`, 'utf8')
        return { summary: '不应写入' }
      }),
    )
    expect(calls).toBe(NOTE_UPDATE_MAX_ATTEMPTS)
    expect(isAppError(error)).toBe(true)
    expect(appCode(error)).toBe('ERR_INTERNAL')
    const text = await readFile(file, 'utf8')
    expect(text).not.toContain('不应写入')
    expect(text).toContain(`干扰-${NOTE_UPDATE_MAX_ATTEMPTS}`)
    // We never reached a write, so no backup was created either.
    expect(existsSync(backupDirFor(id))).toBe(false)
    expect(readdirSync(path.dirname(file))).toEqual([`${id}.md`])
  })

  it('returns without writing or backing up when a function patch reports no change', async () => {
    const id = seed.id
    const file = await seedNote(id, renderNote(seed))
    const before = await readFile(file)
    let calls = 0
    const result = updateNoteFile(file, () => {
      calls += 1
      return null
    })
    expect(calls).toBe(1)
    expect(result).toBe(before.toString('utf8'))
    expect((await readFile(file)).equals(before)).toBe(true)
    expect(existsSync(backupDirFor(id))).toBe(false)
  })
})
