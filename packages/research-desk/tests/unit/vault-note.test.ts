import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  applyNotePatch,
  parseNote,
  renderNote,
  replaceSection,
  SECTION_HIGHLIGHTS,
  SECTION_SUMMARY,
  updateNoteFile,
} from '../../src/host/vault/note'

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
    expect(parsed.frontmatter['title']).toBe(seed.title)
    expect(parsed.frontmatter['tags']).toEqual(['故障诊断', '迁移学习'])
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
})
