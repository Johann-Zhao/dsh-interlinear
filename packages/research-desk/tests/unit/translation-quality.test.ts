import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { LlmTextPort, LlmTextRequest } from '../../src/host/llm/port'
import { translateInlineUnits } from '../../src/host/translate/inline'
import { translateSelection } from '../../src/host/translate/service'
import type { InlineSourceUnit, TranslationBrief } from '../../src/shared/translate'

const roots: string[] = []
const tempRoot = (): string => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'rd-quality-'))
  roots.push(root)
  return root
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const context = { id: 'quality-paper', title: 'Quality Paper' }
const unit = (
  id: string,
  text: string,
  kind: InlineSourceUnit['kind'] = 'body',
): InlineSourceUnit => ({ id, text, kind })

function idsIn(request: LlmTextRequest): string[] {
  return [...request.user.matchAll(/\[\[(b\d+)\]\]/g)].map((match) => match[1]!)
}

const brief: TranslationBrief = {
  domain: '机器人学习',
  focus: 'policy 指动作策略；harness 指工具执行框架。',
  terms: [
    { source: 'Fast-RUA', policy: 'keep' },
    { source: 'harness', policy: 'strict', target: '执行框架' },
    { source: 'policy', policy: 'preferred', target: '策略', note: '不是公共政策' },
    { source: 'not present', policy: 'strict', target: '不相关术语' },
  ],
}

describe('inline quality context and one-repair flow', () => {
  it('sends brief, only relevant terms and neighbours without making context an output unit', async () => {
    const root = tempRoot()
    const prompts: LlmTextRequest[] = []
    const llm: LlmTextPort = {
      async complete(request) {
        prompts.push(request)
        return JSON.stringify({ b1: 'Fast-RUA 的执行框架协调各项任务。' })
      },
    }
    await translateInlineUnits(
      root,
      context,
      2,
      [unit('p2-a', 'The Fast-RUA harness coordinates tasks.')],
      {
        llm,
        model: 'quality-model',
        brief,
        context: {
          section: '3 Method',
          before: ['The previous paragraph gives context only.'],
          after: ['The next paragraph describes experiments.'],
        },
      },
    )
    expect(prompts).toHaveLength(1)
    const prompt = prompts[0]!
    expect(prompt.model).toBe('quality-model')
    expect(prompt.system).toContain('准确优先于逐字对应')
    expect(prompt.user).toContain('领域：机器人学习')
    expect(prompt.user).toContain('Fast-RUA => 必须原样保留')
    expect(prompt.user).toContain('harness => 必须译为“执行框架”')
    expect(prompt.user).toContain('policy')
    expect(prompt.user).not.toContain('not present')
    expect(prompt.user).toContain('所属章节：3 Method')
    expect(prompt.user).toContain('The previous paragraph gives context only.')
    expect(prompt.user).toContain('The next paragraph describes experiments.')
    expect(idsIn(prompt)).toEqual(['b1'])
  })

  it('repairs missing values once with exact diagnostics and accepts only the corrected block', async () => {
    const root = tempRoot()
    const requests: LlmTextRequest[] = []
    const llm: LlmTextPort = {
      async complete(request) {
        requests.push(request)
        if (requests.length === 1) {
          return JSON.stringify({ b1: '错误率明显下降。', b2: 'Fast-RUA 的执行框架协调策略。' })
        }
        return JSON.stringify({ b1: '错误率从 12.5% 降至 4.0% [12]。' })
      },
    }
    const first = await translateInlineUnits(
      root,
      context,
      3,
      [
        unit('p3-a', 'The error drops from 12.5% to 4.0% [12].'),
        unit('p3-b', 'The Fast-RUA harness coordinates a policy.'),
      ],
      { llm, model: 'quality-model', brief },
    )
    expect(requests).toHaveLength(2)
    expect(idsIn(requests[1]!)).toEqual(['b1'])
    expect(requests[1]!.user).toContain('12.5%')
    expect(requests[1]!.user).toContain('[12]')
    expect(requests[1]!.user).toContain('上次译文的具体问题')
    expect(first.units.map((item) => item.id)).toEqual(['p3-a', 'p3-b'])
    expect(first.units[0]?.zh).toContain('12.5%')
    expect(first.missingIds).toEqual([])
    // Both accepted blocks are durable; repaired output is the one cached.
    const cacheDir = path.join(
      root,
      'Research',
      '.research-desk',
      'translations',
      'paper-quality-v1',
    )
    const file = path.join(
      cacheDir,
      `${(await import('node:crypto')).createHash('sha256').update(context.id).digest('hex').slice(0, 32)}-p3.json`,
    )
    const stored = JSON.parse(readFileSync(file, 'utf8')) as {
      entries: Record<string, { zh: string; qualityKey: string }>
    }
    expect(stored.entries['p3-a']?.zh).toContain('4.0%')
    expect(stored.entries['p3-b']?.zh).toContain('执行框架')
    expect(stored.entries['p3-a']?.qualityKey).not.toBe(stored.entries['p3-b']?.qualityKey)
  })

  it('does not cache a persistent violation and retries from a fresh call later', async () => {
    const root = tempRoot()
    let calls = 0
    const bad: LlmTextPort = {
      async complete() {
        calls += 1
        return JSON.stringify({ b1: '错误率下降了。' })
      },
    }
    const units = [unit('p4-a', 'The error decreases from 12.5% to 4.0%.')]
    await expect(translateInlineUnits(root, context, 4, units, { llm: bad })).rejects.toMatchObject(
      {
        code: 'ERR_MODEL_RESPONSE_INVALID',
      },
    )
    expect(calls).toBe(2)
    const good: LlmTextPort = {
      async complete() {
        calls += 1
        return JSON.stringify({ b1: '错误率从 12.5% 降至 4.0%。' })
      },
    }
    const recovered = await translateInlineUnits(root, context, 4, units, { llm: good })
    expect(recovered.units[0]?.zh).toContain('12.5%')
    expect(calls).toBe(3)
  })

  it('keeps earlier accepted blocks when a later block still fails quality checks', async () => {
    const root = tempRoot()
    let calls = 0
    const llm: LlmTextPort = {
      async complete(request) {
        calls += 1
        const ids = idsIn(request)
        return JSON.stringify(
          Object.fromEntries(ids.map((id) => [id, id === 'b1' ? '方法有效。' : '数值不对。'])),
        )
      },
    }
    const result = await translateInlineUnits(
      root,
      context,
      5,
      [unit('a', 'The method works.'), unit('b', 'Accuracy reaches 95.4% in 2026.')],
      { llm },
    )
    expect(result.units.map((item) => item.id)).toEqual(['a'])
    expect(result.missingIds).toEqual(['b'])
    expect(calls).toBe(2) // first batch + one repair for b only
  })

  it('invalidates cache per model and only for blocks affected by a changed terminology rule', async () => {
    const root = tempRoot()
    const calls: string[] = []
    const llm: LlmTextPort = {
      async complete(request) {
        calls.push(`${request.model ?? ''}:${idsIn(request).join(',')}`)
        return JSON.stringify(
          Object.fromEntries(
            idsIn(request).map((id) => [
              id,
              id === 'b1' ? 'Fast-RUA 的执行框架协调策略。' : '该方法有效。',
            ]),
          ),
        )
      },
    }
    const units = [
      unit('p6-a', 'The Fast-RUA harness coordinates a policy.'),
      unit('p6-b', 'The method works.'),
    ]
    await translateInlineUnits(root, context, 6, units, { llm, model: 'fast', brief })
    await translateInlineUnits(root, context, 6, units, { llm, model: 'fast', brief })
    expect(calls).toHaveLength(1)
    const changed: TranslationBrief = {
      ...brief,
      terms: brief.terms.map((term) =>
        term.source === 'harness' ? { ...term, target: '工具框架' } : term,
      ),
    }
    const llmChanged: LlmTextPort = {
      async complete(request) {
        calls.push(`${request.model ?? ''}:${idsIn(request).join(',')}`)
        return JSON.stringify(
          Object.fromEntries(
            idsIn(request).map((id) => [
              id,
              id === 'b1' ? 'Fast-RUA 的工具框架协调策略。' : '该方法有效。',
            ]),
          ),
        )
      },
    }
    const updated = await translateInlineUnits(root, context, 6, units, {
      llm: llmChanged,
      model: 'fast',
      brief: changed,
    })
    expect(calls).toEqual(['fast:b1,b2', 'fast:b1'])
    expect(updated.cached).toBe(false)
    expect(updated.units.find((item) => item.id === 'p6-a')?.zh).toContain('工具框架')
    expect(updated.units.find((item) => item.id === 'p6-b')?.zh).toBe('该方法有效。')
    await translateInlineUnits(root, context, 6, units, {
      llm: llmChanged,
      model: 'strong',
      brief: changed,
    })
    expect(calls).toEqual(['fast:b1,b2', 'fast:b1', 'strong:b1,b2'])
  })

  it('never reuses or overwrites the old layout cache namespace', async () => {
    const root = tempRoot()
    const oldDir = path.join(root, 'Research', '.research-desk', 'translations', 'paper-layout-v1')
    mkdirSync(oldDir, { recursive: true })
    const oldFile = path.join(oldDir, 'anything.json')
    writeFileSync(oldFile, '{"old":"keep-me"}', 'utf8')
    let calls = 0
    const llm: LlmTextPort = {
      async complete() {
        calls += 1
        return JSON.stringify({ b1: '新质量译文。' })
      },
    }
    const result = await translateInlineUnits(root, context, 1, [unit('old', 'Source text.')], {
      llm,
    })
    expect(result.cached).toBe(false)
    expect(calls).toBe(1)
    expect(readFileSync(oldFile, 'utf8')).toBe('{"old":"keep-me"}')
    expect(
      existsSync(path.join(root, 'Research', '.research-desk', 'translations', 'paper-quality-v1')),
    ).toBe(true)
  })
})

describe('selection translation uses the scoped ledger and same checks', () => {
  it('does not inject the PHM glossary into unrelated papers and records soft preferences', async () => {
    const requests: LlmTextRequest[] = []
    const llm: LlmTextPort = {
      async complete(request) {
        requests.push(request)
        return '机器人用行为网络选择动作。'
      },
    }
    const result = await translateSelection(
      { llm, model: 'quality-model', brief },
      { text: 'The robot uses a policy network to choose actions.' },
    )
    expect(requests).toHaveLength(1)
    expect(requests[0]?.model).toBe('quality-model')
    expect(requests[0]?.user).not.toContain('包络谱')
    expect(result.termsUsed).toEqual(['policy'])
    expect(result.qualityIssues).toEqual([])
    expect(result.warnings?.some((warning) => warning.includes('语境术语'))).toBe(true)
  })

  it('repairs a missing hard number once and reports unresolved issues without caching', async () => {
    const calls: LlmTextRequest[] = []
    const bad: LlmTextPort = {
      async complete(request) {
        calls.push(request)
        return '错误率下降。'
      },
    }
    const result = await translateSelection(
      { llm: bad, model: 'quality-model' },
      { text: 'The error drops from 12.5% to 4.0%.' },
    )
    expect(calls).toHaveLength(2)
    expect(calls[1]?.user).toContain('12.5%')
    expect(result.cached).toBe(false)
    expect(result.qualityIssues?.length).toBeGreaterThanOrEqual(2)
  })
})
