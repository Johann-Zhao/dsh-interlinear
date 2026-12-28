import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { noteFilePath, pdfFilePath, vaultPaths } from '../../src/host/vault/config'
import {
  inspectLegacyLibrary,
  mapLegacyStatus,
  migrateLegacyLibrary,
} from '../../src/host/vault/migrate'

let root: string
let dataRoot: string
let vaultRoot: string

const legacyPaper = (id: string, title: string, readingState: string, archiveState: string) =>
  [
    '---',
    'schema: 1',
    `id: ${id}`,
    `title: ${title}`,
    'authors:',
    '  - Ada Lovelace',
    'year: 2024',
    'venue: Test Journal',
    'doi: 10.1234/test',
    'labels:',
    '  - 故障诊断',
    '  - 迁移学习',
    'archiveState: ' + archiveState,
    'readingState: ' + readingState,
    'tier: skim',
    'passes: []',
    'createdAt: 2026-10-01T00:00:00.000Z',
    '---',
    '',
    `# ${title}`,
    '',
    '## 速览卡（第一遍）',
    '',
    '旧格式内容：这篇讲了跨域诊断。',
    '',
  ].join('\n')

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'rd-migrate-'))
  dataRoot = path.join(root, 'ResearchDesk')
  vaultRoot = path.join(root, 'vault')
  await mkdir(path.join(dataRoot, 'Papers', '2024-a'), { recursive: true })
  await mkdir(path.join(dataRoot, 'Papers', '2024-b'), { recursive: true })
  await mkdir(vaultRoot, { recursive: true })
  await writeFile(
    path.join(dataRoot, 'Papers', '2024-a', 'paper.md'),
    legacyPaper('2024-a', 'Alpha paper', 'unread', 'unread'),
    'utf8',
  )
  await writeFile(path.join(dataRoot, 'Papers', '2024-a', 'paper.pdf'), '%PDF-1.4 a', 'utf8')
  await writeFile(
    path.join(dataRoot, 'Papers', '2024-b', 'paper.md'),
    legacyPaper('2024-b', 'Beta paper', 'pass1_done', 'reading'),
    'utf8',
  )
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('mapLegacyStatus', () => {
  it('maps the legacy state machine onto 待读/在读/已读', () => {
    expect(mapLegacyStatus('unread', 'unread')).toBe('待读')
    expect(mapLegacyStatus('pass1_done', 'reading')).toBe('在读')
    expect(mapLegacyStatus('internalized', 'reading')).toBe('已读')
    expect(mapLegacyStatus('unread', 'read')).toBe('已读')
  })
})

describe('migrateLegacyLibrary', () => {
  it('creates contract notes, copies PDFs and preserves legacy notes', async () => {
    expect(inspectLegacyLibrary(dataRoot).papers).toBe(2)

    const result = migrateLegacyLibrary({ dataRoot, vaultRoot })
    expect(result.created).toBe(2)
    expect(result.failed).toBe(0)

    const noteA = noteFilePath(vaultRoot, '2024-a')
    expect(existsSync(noteA)).toBe(true)
    expect(existsSync(pdfFilePath(vaultRoot, '2024-a'))).toBe(true)

    const content = await readFile(noteA, 'utf8')
    expect(content).toContain('schema: 2')
    expect(content).toContain('status: 待读')
    expect(content).toContain('tags:')
    expect(content).toContain('故障诊断')
    expect(content).toContain('## 摘要')
    expect(content).toContain('## 高亮')
    expect(content).toContain('## 旧笔记（迁移）')
    expect(content).toContain('旧格式内容：这篇讲了跨域诊断。')
    // no duplicated legacy title heading
    expect(content.split('# Alpha paper')).toHaveLength(2)

    const noteB = await readFile(noteFilePath(vaultRoot, '2024-b'), 'utf8')
    expect(noteB).toContain('status: 在读')
  })

  it('is idempotent: a second run skips existing notes', async () => {
    migrateLegacyLibrary({ dataRoot, vaultRoot })
    const second = migrateLegacyLibrary({ dataRoot, vaultRoot })
    expect(second.created).toBe(0)
    expect(second.skipped).toBe(2)
  })

  it('returns an empty result when there is no legacy library', () => {
    const empty = migrateLegacyLibrary({ dataRoot: path.join(root, 'nope'), vaultRoot })
    expect(empty.items).toHaveLength(0)
    expect(empty.created).toBe(0)
    expect(inspectLegacyLibrary(path.join(root, 'nope')).papers).toBe(0)
    expect(existsSync(vaultPaths(vaultRoot).papersDir)).toBe(true)
  })
})
