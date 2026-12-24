import { mkdtempSync, rmSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { LlmTextPort } from '../../src/host/llm/port'
import {
  buildBriefExcerpt,
  preparePaperBrief,
  sanitizeTranslationBrief,
} from '../../src/host/translate/brief'
import { noteFilePath, pdfFilePath, vaultPaths } from '../../src/host/vault/config'
import { renderNote } from '../../src/host/vault/note'
import { createVaultReader } from '../../src/host/vault/reader'
import { buildFixturePaper, READING_FIXTURE_TITLE } from '../helpers/generated-paper'

const roots: string[] = []
const tempRoot = (): string => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'rd-brief-'))
  roots.push(root)
  return root
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const source =
  'Fast-RUA learns a robot policy from simulated rollouts. Fault diagnosis uses remaining useful life. ACADEMIC papers need accurate terminology.'

describe('brief validation and excerpting', () => {
  it('grounds terms in source, drops invented entries and separates hard/soft policy', () => {
    const parsed = sanitizeTranslationBrief(
      {
        domain: '机器人学习',
        focus: 'policy 指动作策略，不是公共政策。',
        terms: [
          { source: 'Fast-RUA', policy: 'keep', note: '系统名' },
          { source: 'robot policy', target: '机器人策略', policy: 'strict' },
          { source: 'paper', target: '论文', policy: 'preferred', note: '泛指这里的论文' },
          { source: 'not in paper', target: '编造', policy: 'strict' },
          { source: 'policy', policy: 'strict' },
          { source: 'rollouts', target: 'rollouts', policy: 'strict' },
          { source: 'fault diagnosis', target: '故障诊断', policy: 'bogus' },
        ],
      },
      source,
    )
    expect(parsed?.domain).toBe('机器人学习')
    expect(parsed?.terms.map((term) => [term.source, term.policy])).toEqual([
      ['Fast-RUA', 'keep'],
      ['robot policy', 'strict'],
      ['paper', 'preferred'],
    ])
  })

  it('rejects malformed or entirely ungrounded briefs', () => {
    expect(sanitizeTranslationBrief(null, source)).toBeUndefined()
    expect(sanitizeTranslationBrief({ domain: '', focus: 'x', terms: [] }, source)).toBeUndefined()
    expect(
      sanitizeTranslationBrief(
        {
          domain: '领域',
          focus: '语境',
          terms: [{ source: 'hallucination', target: '幻觉', policy: 'strict' }],
        },
        source,
      ),
    ).toBeUndefined()
  })

  it('bounds a long excerpt while retaining opening and ending material', () => {
    const pages = Array.from({ length: 8 }, (_, index) => ({
      page: index + 1,
      text: `MARKER-${index + 1} ${'word '.repeat(900)}`,
    }))
    const excerpt = buildBriefExcerpt(pages, 2_000)
    expect(excerpt.length).toBeLessThanOrEqual(2_000)
    expect(excerpt).toContain('MARKER-1')
    expect(excerpt).toContain('末尾')
  })
})

describe('per-paper brief cache', () => {
  it('one call populates the grounded ledger; same source/model is cached and another model invalidates', async () => {
    const root = tempRoot()
    const vault = path.join(root, 'vault')
    const id = 'generated-brief-test'
    const paperDir = path.join(vaultPaths(vault).papersDir, id)
    await mkdir(paperDir, { recursive: true })
    await writeFile(
      noteFilePath(vault, id),
      renderNote({
        id,
        title: READING_FIXTURE_TITLE,
        authors: ['Ada Lovelace', 'Alan Turing'],
        pdfPath: `Research/Papers/${id}/${id}.pdf`,
      }),
      'utf8',
    )
    await writeFile(pdfFilePath(vault, id), buildFixturePaper())
    let calls = 0
    let seenModel: unknown
    let seenSystem = ''
    const llm: LlmTextPort = {
      async complete(request) {
        calls += 1
        seenModel = request.model
        seenSystem = request.system
        expect(request.user).toContain('原文摘录')
        return JSON.stringify({
          domain: '科研论文阅读方法',
          focus: '本文的 paper 指学术论文；介绍三遍阅读法。',
          terms: [
            { source: 'paper', target: '论文', policy: 'strict' },
            {
              source: 'literature survey',
              target: '文献调研',
              policy: 'preferred',
              note: '背景调研语境',
            },
            { source: 'invented phrase', target: '胡编', policy: 'strict' },
          ],
        })
      },
    }
    const first = await preparePaperBrief(
      vault,
      { id, title: READING_FIXTURE_TITLE },
      { llm, model: 'pro-a' },
    )
    expect(first?.domain).toBe('科研论文阅读方法')
    expect(first?.terms.map((term) => term.source)).toEqual(['paper', 'literature survey'])
    expect(calls).toBe(1)
    expect(seenModel).toBe('pro-a')
    expect(seenSystem).toContain('policy=preferred')
    const again = await preparePaperBrief(
      vault,
      { id, title: READING_FIXTURE_TITLE },
      { llm, model: 'pro-a' },
    )
    expect(again).toEqual(first)
    expect(calls).toBe(1)
    const changedModel = await preparePaperBrief(
      vault,
      { id, title: READING_FIXTURE_TITLE },
      { llm, model: 'pro-b' },
    )
    expect(changedModel?.domain).toBe('科研论文阅读方法')
    expect(calls).toBe(2)
  })

  it('returns undefined on malformed output and cools down instead of hitting the model for every batch', async () => {
    const root = tempRoot()
    const vault = path.join(root, 'vault')
    const id = 'generated-bad-brief'
    await mkdir(path.join(vaultPaths(vault).papersDir, id), { recursive: true })
    await writeFile(
      noteFilePath(vault, id),
      renderNote({
        id,
        title: READING_FIXTURE_TITLE,
        authors: ['Ada Lovelace', 'Alan Turing'],
        pdfPath: `Research/Papers/${id}/${id}.pdf`,
      }),
      'utf8',
    )
    await writeFile(pdfFilePath(vault, id), buildFixturePaper())
    let calls = 0
    const llm: LlmTextPort = {
      async complete() {
        calls += 1
        return JSON.stringify({ b1: '这不是简报' })
      },
    }
    expect(
      await preparePaperBrief(vault, { id, title: READING_FIXTURE_TITLE }, { llm, model: 'pro' }),
    ).toBeUndefined()
    expect(
      await preparePaperBrief(vault, { id, title: READING_FIXTURE_TITLE }, { llm, model: 'pro' }),
    ).toBeUndefined()
    expect(calls).toBe(1)
  })

  it('checks the failure cooldown before rereading a paper when identity is already known', async () => {
    const root = tempRoot()
    const vault = path.join(root, 'vault')
    const id = 'generated-cooldown-brief'
    await mkdir(path.join(vaultPaths(vault).papersDir, id), { recursive: true })
    await writeFile(
      noteFilePath(vault, id),
      renderNote({
        id,
        title: READING_FIXTURE_TITLE,
        authors: ['Ada Lovelace', 'Alan Turing'],
        pdfPath: `Research/Papers/${id}/${id}.pdf`,
      }),
      'utf8',
    )
    await writeFile(pdfFilePath(vault, id), buildFixturePaper())
    const base = createVaultReader(vault)
    const document = await base.identify?.(id)
    if (document === undefined) throw new Error('the seeded paper has no document identity')
    let reads = 0
    const reader = {
      ...base,
      readText: async (paperId: string) => {
        reads += 1
        if (base.readText === undefined) throw new Error('missing reader.readText')
        return base.readText(paperId)
      },
    }
    let calls = 0
    const llm: LlmTextPort = {
      async complete() {
        calls += 1
        return JSON.stringify({ b1: '这不是简报' })
      },
    }
    const deps = {
      llm,
      model: 'pro',
      reader,
      expectedContentKey: document.contentKey,
    }
    expect(
      await preparePaperBrief(vault, { id, title: READING_FIXTURE_TITLE }, deps),
    ).toBeUndefined()
    expect(reads).toBe(1)
    expect(calls).toBe(1)
    expect(
      await preparePaperBrief(vault, { id, title: READING_FIXTURE_TITLE }, deps),
    ).toBeUndefined()
    expect(reads).toBe(1)
    expect(calls).toBe(1)
  })
})
