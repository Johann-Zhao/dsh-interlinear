import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { patchFrontmatterContent } from '../../src/host/vault/properties'
import { createWorkspace, storedSummaryFromContent } from '../../src/host/vault/workspace'

let root = ''
let vault = ''
let service: ReturnType<typeof createWorkspace>

function note(id: string, extra = '', body = ''): string {
  return [
    '---',
    `id: ${id}`,
    `title: "Paper ${id}"`,
    'authors:',
    '  - Alice',
    'year: 2025',
    'tags:',
    '  - deep-learning',
    '  - review',
    'status: 待读',
    'added: 2026-01-01',
    'summary: none',
    '---',
    '',
    `# Paper ${id}`,
    '',
    '## 摘要',
    '',
    extra,
    '',
    '## 高亮',
    '',
    body,
    '',
    '## 延伸思考',
    '',
    '自由手写。',
    '',
  ].join('\n')
}

function add(id: string, content: string, at = `${vault}/Research/Papers/${id}/${id}.md`): string {
  mkdirSync(path.dirname(at), { recursive: true })
  writeFileSync(at, content, 'utf8')
  return at
}

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'rd-workspace-'))
  vault = path.join(root, 'vault')
  mkdirSync(path.join(vault, 'Research', 'Papers'), { recursive: true })
  const source = 'setting'
  service = createWorkspace({
    vaultRoot: () => vault,
    source: () => source,
    now: () => new Date('2026-12-19T00:00:00.000Z'),
  })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('workspace scan and query', () => {
  it('finds a renamed note by id and uses its actual path for updates', () => {
    const file = add(
      'alpha',
      note('alpha'),
      path.join(vault, 'Research', 'Papers', 'renamed-dir', 'renamed-file.md'),
    )
    const page = service.query({})
    expect(page.items).toHaveLength(1)
    expect(page.items[0]?.notePath).toBe(file)
    expect(page.items[0]?.noteRelativePath).toBe('Research/Papers/renamed-dir/renamed-file.md')
    const updated = service.updateProperties({
      id: 'alpha',
      patch: { title: 'Changed title' },
      base: { title: 'Paper alpha' },
    })
    expect(updated.status).toBe('saved')
    expect(readFileSync(file, 'utf8')).toContain('title: Changed title')
  })

  it('combines dimensions, counts before paging, and keeps missing values out of the way', () => {
    for (let index = 0; index < 55; index += 1) {
      const id = `p${String(index).padStart(2, '0')}`
      const author = index === 54 ? 'authors: []\nyear: null' : 'authors:\n  - Alice\nyear: 2020'
      const content = note(id, index === 54 ? '手写摘要' : '').replace(
        'authors:\n  - Alice\nyear: 2025',
        author,
      )
      add(
        id,
        index === 54
          ? content.replace('tags:\n  - deep-learning\n  - review', 'tags:\n  - digital-twin')
          : content,
      )
    }
    const first = service.query({ tags: ['deep-learning'], flags: ['needs-info'], limit: 50 })
    expect(first.totalMatched).toBe(0)
    expect(first.totalAll).toBe(55)
    const needs = service.query({ flags: ['needs-info'] })
    expect(needs.items).toHaveLength(1)
    expect(needs.items[0]?.year).toBeUndefined()
    expect(needs.facets.status['待读']).toBe(1)
    const all = service.query({ limit: 50 })
    expect(all.items).toHaveLength(50)
    expect(all.totalMatched).toBe(55)
    expect(all.nextCursor).not.toBeNull()
    const second = service.query({ limit: 50, cursor: all.nextCursor ?? undefined })
    expect(second.items).toHaveLength(5)
    expect(new Set([...all.items, ...second.items].map((item) => item.id)).size).toBe(55)
    expect(all.facets.tags.find((entry) => entry.tag === 'digital-twin')?.count).toBe(1)
    expect(all.facets.flags['with-summary']).toBe(1)
    expect(all.facets.flags['with-highlights']).toBe(0)
    expect(all.facets.flags['needs-info']).toBe(1)
    // Selecting a tag must not erase status or project constraints; each facet excludes only itself.
    expect(all.facets.status['待读']).toBe(55)
  })

  it('derives hasSummary from body content rather than the provenance marker', () => {
    add('manual', note('manual', '这是手写摘要').replace('summary: none', "summary: 'none'"))
    add('empty-ai', note('empty-ai').replace('summary: none', 'summary: ai'))
    const page = service.query({})
    expect(page.items.find((item) => item.id === 'manual')?.hasSummary).toBe(true)
    expect(page.items.find((item) => item.id === 'empty-ai')?.hasSummary).toBe(false)
    expect(
      storedSummaryFromContent(
        note('placeholder', '> （读完点「生成摘要」，或自己写。AI 草稿会标注 summary: ai）'),
      ).hasContent,
    ).toBe(false)
  })

  it('reports duplicate ids and corrupt YAML instead of silently dropping them', () => {
    add('same', note('same'))
    add('same', note('same'), `${vault}/Research/Papers/other/same.md`)
    add('broken', '---\nid: [\n---\n# broken')
    const page = service.query({})
    expect(page.totalAll).toBe(0)
    expect(page.issues.map((issue) => issue.code)).toContain('id-duplicate')
    expect(page.issues.map((issue) => issue.code)).toContain('frontmatter-invalid')
    expect(() =>
      service.updateProperties({
        id: 'same',
        patch: { title: 'x' },
        base: { title: 'Paper same' },
      }),
    ).toThrow(/多份/)
  })

  it('keeps a declared broken pdf_path as an issue instead of reading another file', () => {
    add(
      'alpha',
      note('alpha').replace('\n---\n\n# Paper', '\npdf_path: Research/missing.pdf\n---\n\n# Paper'),
    )
    add('alpha', '%PDF-1.4', `${vault}/Research/Papers/alpha/alpha.pdf`)
    const paper = service.query({}).items[0]
    expect(paper?.pdfAvailable).toBe(false)
    expect(
      paper?.issues.some((issue) => issue.code === 'pdf-missing' && issue.field === 'pdf_path'),
    ).toBe(true)
  })

  it('rebuilds an identical persistent index after deletion or corruption and notices file changes', () => {
    const cacheDir = path.join(vault, 'Research', '.research-desk')
    mkdirSync(cacheDir, { recursive: true })
    const file = add('alpha', note('alpha', '第一版摘要'))
    const first = service.query({})
    const indexFile = path.join(cacheDir, 'workspace-index-v1.json')
    expect(existsSync(indexFile)).toBe(true)
    expect(first.totalAll).toBe(1)
    expect(service.query({}).items[0]?.hasSummary).toBe(true)

    rmSync(indexFile)
    expect(service.query({}).items[0]?.id).toBe(first.items[0]?.id)

    writeFileSync(indexFile, '{not json')
    expect(service.query({}).totalAll).toBe(1)
    const second = service.query({})
    expect(second.items[0]?.notePath).toBe(first.items[0]?.notePath)

    const changed = readFileSync(file, 'utf8').replace('第一版摘要', '')
    writeFileSync(file, changed)
    const stamp = new Date(Date.now() + 2000)
    utimesSync(file, stamp, stamp)
    expect(service.query({ fresh: true }).items[0]?.hasSummary).toBe(false)
  })
})

describe('lossless properties and projects', () => {
  it('preserves unrelated YAML comments and unknown bytes while editing one field', () => {
    const original = [
      '\uFEFF---',
      '# keep me',
      "title: 'Old' # inline",
      'id: alpha',
      'custom: |',
      '  untouched',
      '  bytes',
      'tags: [a, b]',
      '---',
      '',
      'Body with no final newline',
    ].join('\r\n')
    const next = patchFrontmatterContent(original, { title: 'New: value' })
    expect(next).toContain('# keep me')
    expect(next).toContain('custom: |')
    expect(next).toContain('  untouched')
    expect(next).toContain('tags: [a, b]')
    expect(next).toContain('tags: [a, b]')
    expect(next).toContain('Body with no final newline')
    expect(next).toContain('# inline')
    expect(next.startsWith('\uFEFF---')).toBe(true)
  })

  it('detects a same-field conflict, preserves draft, and merges a different field', () => {
    add('alpha', note('alpha'))
    const original = readFileSync(`${vault}/Research/Papers/alpha/alpha.md`, 'utf8')
    const edited = original.replace(
      'tags:\n  - deep-learning\n  - review',
      'tags:\n  - deep-learning\n  - review\n  - new',
    )
    writeFileSync(`${vault}/Research/Papers/alpha/alpha.md`, edited)
    const conflict = service.updateProperties({
      id: 'alpha',
      patch: { title: 'My draft' },
      base: { title: 'Paper alpha' },
    })
    expect(conflict.status).toBe('saved')
    const sameField = service.updateProperties({
      id: 'alpha',
      patch: { title: 'Another' },
      base: { title: 'Paper alpha' },
    })
    expect(sameField.status).toBe('conflict')
    expect(sameField.conflicts?.[0]).toMatchObject({
      field: 'title',
      current: 'My draft',
      draft: 'Another',
    })
    expect(readFileSync(`${vault}/Research/Papers/alpha/alpha.md`, 'utf8')).toContain('new')
  })

  it('adds and removes a project membership without touching the project note or other links', () => {
    add('alpha', note('alpha'))
    const created = service.createProject('机器人智能体')
    expect(created.created).toBe(true)
    const before = readFileSync(created.project.file, 'utf8')
    const added = service.updateProperties({
      id: 'alpha',
      delta: [{ op: 'add-project', project: created.project.key }],
    })
    expect(added.status).toBe('saved')
    expect(added.detail?.projects.map((project) => project.key)).toEqual([created.project.key])
    const second = service.createProject('人机协作')
    service.updateProperties({
      id: 'alpha',
      delta: [{ op: 'add-project', project: second.project.key }],
    })
    const removed = service.updateProperties({
      id: 'alpha',
      delta: [{ op: 'remove-project', project: created.project.key }],
    })
    expect(removed.detail?.projects.map((project) => project.key)).toEqual([second.project.key])
    const content = readFileSync(`${vault}/Research/Papers/alpha/alpha.md`, 'utf8')
    expect(content).toContain('# Paper alpha')
    expect(content).toContain('自由手写。')
    expect(readFileSync(created.project.file, 'utf8')).toBe(before)
    expect(service.query({ projects: [second.project.key] }).totalMatched).toBe(1)
  })

  it('does not truncate tags and requires an explicit page reset to return to pending', () => {
    add('alpha', note('alpha').replace('status: 待读', 'status: 在读\nlast_page: 3'))
    for (let index = 0; index < 8; index += 1) {
      service.updateProperties({ id: 'alpha', delta: [{ op: 'add-tag', value: `tag-${index}` }] })
    }
    expect(service.detail('alpha').tags.length).toBe(10)
    expect(() =>
      service.updateProperties({
        id: 'alpha',
        delta: [
          {
            op: 'set-status',
            status: '待读',
            expectedStatus: '在读',
            expectedLastPage: 3,
          },
        ],
      }),
    ).toThrow(/重置/)
    const reset = service.updateProperties({
      id: 'alpha',
      delta: [
        {
          op: 'set-status',
          status: '待读',
          resetLastPage: true,
          expectedStatus: '在读',
          expectedLastPage: 3,
        },
      ],
    })
    expect(reset.detail?.status).toBe('待读')
    expect(reset.detail?.lastPage).toBeUndefined()
  })
})
