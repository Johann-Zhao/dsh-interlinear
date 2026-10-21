import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { noteFilePath, vaultPaths } from '../../src/host/vault/config'
import { renderNote } from '../../src/host/vault/note'
import {
  buildSummaryPrompt,
  generateSummary,
  parseSummaryFields,
  readStoredSummary,
  renderSummaryMarkdown,
  sanitizeCitations,
  writeStoredSummary,
} from '../../src/host/vault/summary'

let root: string
let vault: string

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'rd-summary-'))
  vault = path.join(root, 'vault')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const pageOf = (page: number, text: string) => ({ page, text }) as never

const context = {
  id: 'x',
  title: 'Demo Paper',
  authors: ['Ada'],
  pageCount: 3,
  chars: 100,
  pages: [pageOf(1, 'abstract text'), pageOf(2, 'method text'), pageOf(3, 'experiments')],
  keywords: ['demo'],
  preparedAt: '2026-01-01T00:00:00.000Z',
  pdfMtimeMs: 1,
}

describe('summary prompt and rendering', () => {
  it('includes title, pages and the JSON field contract', () => {
    const prompt = buildSummaryPrompt(context)
    expect(prompt.user).toContain('Demo Paper')
    expect(prompt.user).toContain('[第 2 页]')
    expect(prompt.user).toContain('"limitation"')
    expect(prompt.system).toContain('[p.N]')
  })

  it('validates the model JSON and renders bullet fields', () => {
    const fields = parseSummaryFields({
      tldr: '一句话 [p.1]',
      problem: '问题 [p.2]',
      method: '方法 [p.2]',
      experiment: '实验 [p.3]',
      contribution: '贡献 [p.3]',
      limitation: '局限 [p.99]',
    })
    const markdown = renderSummaryMarkdown(fields, 3, '2026-10-21')
    expect(markdown).toContain('AI 摘要（2026-10-21）')
    expect(markdown).toContain('**一句话**：一句话 [p.1]')
    // invalid page citation is stripped (page 99 does not exist)
    expect(markdown).toContain('**局限**：局限')
    expect(markdown).not.toContain('[p.99]')
    expect(() => parseSummaryFields({ tldr: 'x' })).toThrow()
  })

  it('sanitizes out-of-range citations only', () => {
    expect(sanitizeCitations('a [p.1] b [p.9]', 3)).toBe('a [p.1] b ')
  })

  it('generates via the llm port', async () => {
    const result = await generateSummary(context, {
      complete: async () =>
        JSON.stringify({
          tldr: '结论 [p.1]',
          problem: '问题 [p.1]',
          method: '方法 [p.2]',
          experiment: '实验 [p.3]',
          contribution: '贡献 [p.3]',
          limitation: '未说明',
        }),
    })
    expect(result.fields.method).toBe('方法 [p.2]')
    expect(result.markdown).toContain('**方法**：方法 [p.2]')
  })
})

describe('summary note persistence', () => {
  async function seed(id: string): Promise<void> {
    const dir = path.join(vaultPaths(vault).papersDir, id)
    await mkdir(dir, { recursive: true })
    await writeFile(
      noteFilePath(vault, id),
      renderNote({ id, title: 'Demo', authors: ['Ada'] }),
      'utf8',
    )
  }

  it('writes the summary section and flips frontmatter state', async () => {
    await seed('x')
    const stored = writeStoredSummary(vault, 'x', '**一句话**：结论 [p.1]', 'ai')
    expect(stored.state).toBe('ai')
    expect(readStoredSummary(vault, 'x').markdown).toContain('结论 [p.1]')
    expect(readStoredSummary(vault, 'x').state).toBe('ai')

    const edited = writeStoredSummary(vault, 'x', '我自己改的摘要', 'edited')
    expect(edited.state).toBe('edited')
    expect(readStoredSummary(vault, 'x').markdown).toBe('我自己改的摘要')
  })
})
