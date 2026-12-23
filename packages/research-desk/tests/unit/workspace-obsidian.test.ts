import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRpcHandler } from '../../src/host/rpc'
import {
  parseAllHighlights,
  parseHighlights,
  parseReferenceHighlights,
} from '../../src/host/vault/highlight'
import {
  getBaseAssetStatus,
  renderProjectNote,
  VERIFIED_BASE_RELATIVE_PATH,
  VERIFIED_BASE_TEMPLATE,
} from '../../src/host/vault/obsidian-assets'
import { createWorkspace } from '../../src/host/vault/workspace'

const LEGACY_ID = 'hl-legacy01'
const LEGACY_SECTION = `## 高亮

> 旧版手动保存的原文（p.1） ^${LEGACY_ID}
<!-- span: 0-3 -->
💡 我的想法：旧想法必须原样保留

自由双链 [[旧版用户自己的链接]] 不能被新写入器改写。
`

let root = ''
let vault = ''
let note = ''

function seedLegacyNote(): void {
  mkdirSync(path.join(vault, 'Research', 'Papers', 'renamed-folder'), { recursive: true })
  note = path.join(vault, 'Research', 'Papers', 'renamed-folder', 'Obsidian 改名后的笔记.md')
  writeFileSync(
    note,
    `---
schema: 2
id: alpha
title: Alpha
authors: []
tags: []
status: 待读
---

# Alpha

## 摘要

手写摘要。

${LEGACY_SECTION}## AI 摘录

手写 AI 摘录。
`,
    'utf8',
  )
}

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'rd-workspace-obsidian-'))
  vault = path.join(root, 'vault')
  mkdirSync(vault, { recursive: true })
  seedLegacyNote()
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('workspace production highlight references', () => {
  it('reads both formats and appends new highlights only to the schema-3 block at the actual renamed path', () => {
    const service = createWorkspace({ vaultRoot: () => vault, source: () => 'setting' })
    const before = readFileSync(note, 'utf8')
    const originalLegacy = parseHighlights(before)
    expect(originalLegacy).toMatchObject([
      {
        id: LEGACY_ID,
        quote: '旧版手动保存的原文',
        page: 1,
        start: 0,
        end: 3,
        note: '旧想法必须原样保留',
      },
    ])
    expect(service.detail('alpha').highlights).toMatchObject([{ id: LEGACY_ID, storage: 'legacy' }])
    expect(service.detail('alpha').highlightCount).toBe(1)

    const entries = service.addHighlight('alpha', {
      quote: '新格式保存的原文',
      page: 3,
      start: 12,
      end: 21,
      zhQuote: '中文摘录也要往返',
      zhBlockId: 'p3-b7',
      zhStart: 4,
      zhEnd: 12,
      note: '这是新想法',
    })
    const created = entries.find((entry) => entry.storage === 'reference')
    expect(created).toMatchObject({
      quote: '新格式保存的原文',
      page: 3,
      start: 12,
      end: 21,
      zhQuote: '中文摘录也要往返',
      zhBlockId: 'p3-b7',
      zhStart: 4,
      zhEnd: 12,
      note: '这是新想法',
      storage: 'reference',
    })
    // Obsidian 1.14.4 only resolves block ids up to 16 characters; `hl-` + 13 hex is 16.
    expect(created?.id).toMatch(/^hl-[0-9a-f]{13}$/)
    expect(created?.id).not.toBe(LEGACY_ID)
    expect(entries.find((entry) => entry.storage === 'legacy')).toMatchObject({ id: LEGACY_ID })

    const after = readFileSync(note, 'utf8')
    // New additions only append the versioned section; every original byte is retained.
    expect(after.startsWith(before)).toBe(true)
    expect(after).toContain('## 高亮引用')
    expect(parseHighlights(after)).toEqual(originalLegacy)
    expect(parseReferenceHighlights(after).map((entry) => entry.id)).toEqual([created?.id])
    expect(parseAllHighlights(after).map((entry) => entry.storage)).toEqual(['legacy', 'reference'])
    expect(existsSync(path.join(vault, 'Research', 'Papers', 'alpha', 'alpha.md'))).toBe(false)

    const detail = service.detail('alpha')
    expect(detail.highlightCount).toBe(2)
    expect(detail.highlights.find((entry) => entry.id === created?.id)).toMatchObject(created ?? {})
  })

  it('removes new and legacy ids surgically without crossing sections or reusing an id', () => {
    const service = createWorkspace({ vaultRoot: () => vault, source: () => 'setting' })
    const first = service.addHighlight('alpha', { quote: '第一条新引用', page: 2 })
    const firstId = first.find((entry) => entry.storage === 'reference')?.id ?? ''
    const afterFirst = readFileSync(note, 'utf8')
    const referenceSection = afterFirst.slice(afterFirst.indexOf('## 高亮引用'))

    const afterLegacyRemove = service.removeHighlight('alpha', LEGACY_ID)
    expect(afterLegacyRemove.map((entry) => entry.id)).toEqual([firstId])
    expect(readFileSync(note, 'utf8')).toContain(referenceSection)
    expect(readFileSync(note, 'utf8')).not.toContain(LEGACY_ID)

    const afterNewRemove = service.removeHighlight('alpha', firstId)
    expect(afterNewRemove).toEqual([])
    expect(parseAllHighlights(readFileSync(note, 'utf8'))).toEqual([])

    const second = service.addHighlight('alpha', { quote: '删后新增绝不复用', page: 2 })
    const secondId = second.find((entry) => entry.storage === 'reference')?.id ?? ''
    expect(secondId).toMatch(/^hl-[0-9a-f]{13}$/)
    expect(secondId).not.toBe(firstId)
  })
})

describe('workspace Obsidian assets and project templates', () => {
  it('keeps new vault assets opt-in and never overwrites an existing Base', async () => {
    const service = createWorkspace({ vaultRoot: () => vault, source: () => 'setting' })
    const handler = createRpcHandler({
      version: 'test',
      dataRoot: root,
      model: 'fake',
      workspace: service,
    })
    const signal = new AbortController().signal
    const target = path.join(vault, VERIFIED_BASE_RELATIVE_PATH)

    const before = await handler('obsidian.base.status', {}, signal)
    expect(before).toMatchObject({
      ok: true,
      value: { state: 'missing', canInstall: true, relativePath: VERIFIED_BASE_RELATIVE_PATH },
    })
    expect(existsSync(target)).toBe(false)

    const installed = await handler('obsidian.base.install', {}, signal)
    expect(installed).toMatchObject({ ok: true, value: { state: 'installed', canInstall: false } })
    expect(readFileSync(target, 'utf8')).toBe(VERIFIED_BASE_TEMPLATE)

    const userVersion = `${VERIFIED_BASE_TEMPLATE}\n# 用户自己的改动\n`
    writeFileSync(target, userVersion, 'utf8')
    expect(getBaseAssetStatus(vault).state).toBe('modified')
    const afterModify = await handler('obsidian.base.status', {}, signal)
    expect(afterModify).toMatchObject({ ok: true, value: { state: 'modified', canInstall: false } })
    const retry = await handler('obsidian.base.install', {}, signal)
    expect(retry).toMatchObject({ ok: true, value: { state: 'modified', canInstall: false } })
    expect(readFileSync(target, 'utf8')).toBe(userVersion)
  })

  it('creates an explicitly chosen papers-template project and keeps the blank template unchanged', async () => {
    const service = createWorkspace({ vaultRoot: () => vault, source: () => 'setting' })
    const handler = createRpcHandler({
      version: 'test',
      dataRoot: root,
      model: 'fake',
      workspace: service,
    })
    const signal = new AbortController().signal

    const papers = await handler(
      'projects.create',
      { name: '设备健康管理工程', template: 'papers' },
      signal,
    )
    expect(papers.ok).toBe(true)
    const papersFile = path.join(vault, 'Research', 'Projects', '设备健康管理工程.md')
    expect(readFileSync(papersFile, 'utf8')).toBe(renderProjectNote('设备健康管理工程', 'papers'))
    expect(readFileSync(papersFile, 'utf8')).toContain('```base')
    expect(readFileSync(papersFile, 'utf8')).toContain('this.file.asLink()')

    const blank = await handler('projects.create', { name: '空白课题' }, signal)
    expect(blank.ok).toBe(true)
    expect(readFileSync(path.join(vault, 'Research', 'Projects', '空白课题.md'), 'utf8')).toBe(
      '# 空白课题\n\n',
    )

    const invalid = await handler(
      'projects.create',
      { name: '非法模板', template: 'overwrite' },
      signal,
    )
    expect(invalid.ok).toBe(false)
    expect(existsSync(path.join(vault, 'Research', 'Projects', '非法模板.md'))).toBe(false)
  })
})
