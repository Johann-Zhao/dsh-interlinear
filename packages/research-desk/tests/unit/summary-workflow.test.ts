import { describe, expect, it } from 'vitest'
import { replaceSummaryContent, summarySignature } from '../../src/host/vault/summary-workflow'
import { storedSummaryFromContent } from '../../src/host/vault/workspace'

const note = [
  '---',
  '# user comment stays',
  'id: alpha',
  'title: "Keep: exact" # inline',
  'summary: none',
  'custom:',
  '  - one',
  '  - two',
  '---',
  '',
  '# A title the user wrote',
  '',
  '> A hand-written intro with [[a link]].',
  '',
  '## 摘要',
  '',
  '我手写的摘要，不能在生成时消失。',
  '第二行。',
  '',
  '## 高亮',
  '',
  '> 原文（p.2） ^hl-random123456',
  '',
  '## 延伸思考',
  '',
  'free text with trailing spaces   ',
].join('\n')

describe('summary workflow raw contract', () => {
  it('saves only the summary section and provenance, preserving YAML comments and user sections', () => {
    const next = replaceSummaryContent(note, '**一句话**：新内容 [p.1]', 'ai')
    expect(next).toContain('# user comment stays')
    expect(next).toContain('title: "Keep: exact" # inline')
    expect(next).toContain('custom:\n  - one\n  - two')
    expect(next).toContain('# A title the user wrote')
    expect(next).toContain('> A hand-written intro with [[a link]].')
    expect(next).toContain('> 原文（p.2） ^hl-random123456')
    expect(next).toContain('free text with trailing spaces   ')
    expect(next).toContain('summary: ai')
    expect(next).toContain('**一句话**：新内容 [p.1]')
    expect(next).not.toContain('我手写的摘要')
    expect(next.endsWith('free text with trailing spaces   ')).toBe(true)
  })

  it('signature reacts to the target section or provenance but not unrelated edits', () => {
    const base = summarySignature(note)
    expect(summarySignature(note.replace('title: "Keep: exact"', 'title: "Other"'))).toBe(base)
    expect(summarySignature(note.replace('我手写的摘要', '外部改的摘要'))).not.toBe(base)
    expect(summarySignature(note.replace('summary: none', 'summary: edited'))).not.toBe(base)
  })

  it('keeps CRLF and creates a missing summary section without rebuilding the note', () => {
    const crlf = `${note.replace(/\n/g, '\r\n')}\r\n`
    const next = replaceSummaryContent(crlf, '第一行\n第二行', 'edited')
    expect(next).not.toMatch(/[^\r]\n/)
    expect(next).toContain('summary: edited')
    expect(next).toContain('第一行\r\n第二行')
    expect(next.endsWith('   \r\n')).toBe(true)
    const noSummary = '---\r\nid: a\r\ntitle: A\r\n---\r\n\r\n# A\r\n\r\nHand text'
    const added = replaceSummaryContent(noSummary, '正文', 'ai')
    expect(added).toContain('# A\r\n\r\nHand text\r\n\r\n## 摘要\r\n\r\n正文')
  })

  it('detects content independently from the source marker', () => {
    expect(storedSummaryFromContent(note).hasContent).toBe(true)
    expect(storedSummaryFromContent(note.replace('summary: none', 'summary: ai')).hasContent).toBe(
      true,
    )
    expect(
      storedSummaryFromContent(note.replace('我手写的摘要，不能在生成时消失。\n第二行。', ''))
        .hasContent,
    ).toBe(false)
  })

  it('leaves unrelated bytes equal by slicing around the section', () => {
    const next = replaceSummaryContent(note, '新', 'ai')
    const prefix = note.slice(0, note.indexOf('我手写'))
    expect(next.startsWith(prefix.slice(0, prefix.lastIndexOf('summary: none')))).toBe(true)
    expect(next.slice(next.indexOf('## 高亮'))).toBe(note.slice(note.indexOf('## 高亮')))
  })
})
