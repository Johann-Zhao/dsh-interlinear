import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createGateway } from '../../src/host/index'
import { createRpcHandler } from '../../src/host/rpc'
import { noteFilePath, pdfFilePath, vaultPaths } from '../../src/host/vault/config'
import { renderNote } from '../../src/host/vault/note'
import type { ChatJobStatus } from '../../src/shared/vault'
import { buildFixturePaper, READING_FIXTURE_TITLE } from '../helpers/generated-paper'

let root: string
let vault: string
const signal = new AbortController().signal
const PAPER_ID = '2024-generated-reading-fixture'

function promptText(options: Record<string, unknown>): string {
  const messages = options.messages as Array<{
    content?: Array<{ type?: string; text?: string }>
  }>
  return messages[0]?.content?.[0]?.text ?? ''
}

function quoteFromPrompt(prompt: string): string {
  const first = prompt.split('[第 1 页]')[1] ?? ''
  const body = first.split(/\[第 \d+ 页\]/)[0] ?? ''
  const line = body
    .split('\n')
    .map((value) => value.trim())
    .filter((value) => value.length >= 40 && !value.startsWith('['))
    .sort((a, b) => b.length - a.length)[0]
  if (line === undefined) throw new Error('fixture has no usable page-1 sentence')
  return line.slice(0, 120).trim()
}

async function waitForJob(
  rpc: ReturnType<typeof createRpcHandler>,
  jobId: string,
): Promise<ChatJobStatus> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
    const result = await rpc('chat.poll', { jobId }, signal)
    if (!result.ok) throw new Error(`poll failed: ${result.error.message}`)
    const status = result.value as ChatJobStatus
    if (status.done) return status
  }
  throw new Error('chat job did not finish')
}

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'rd-chat-pipeline-'))
  vault = path.join(root, 'vault')
  const dir = path.join(vaultPaths(vault).papersDir, PAPER_ID)
  await mkdir(dir, { recursive: true })
  await writeFile(
    noteFilePath(vault, PAPER_ID),
    renderNote({
      id: PAPER_ID,
      title: READING_FIXTURE_TITLE,
      authors: ['Ada Lovelace', 'Alan Turing'],
      pdfPath: `Research/Papers/${PAPER_ID}/${PAPER_ID}.pdf`,
    }),
    'utf8',
  )
  await writeFile(pdfFilePath(vault, PAPER_ID), buildFixturePaper())
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('production chat.start → gateway → prompt → verified answer', () => {
  it('delivers the selected passage, full history and configured model to the LLM', async () => {
    const requests: Array<Record<string, unknown>> = []
    const ctx = {
      get(name: string): unknown {
        if (name !== 'llm') return undefined
        return {
          stream(options: Record<string, unknown>) {
            requests.push(options)
            const quote = quoteFromPrompt(promptText(options))
            const text = `这段讲的是三遍阅读法。 [p.1]「${quote}」`
            return (async function* () {
              yield { type: 'text-delta', text }
              yield { type: 'finish', reason: { kind: 'stop' } }
            })()
          },
        }
      },
      inject() {},
    }
    const gateway = createGateway(ctx, {
      dataRoot: path.join(root, 'data'),
      vaultPath: vault,
      model: 'configured-test-model',
    })
    const rpc = createRpcHandler({
      version: 'test',
      dataRoot: path.join(root, 'data'),
      model: 'configured-test-model',
      library: gateway,
      vault: gateway.vault,
    })

    const selected = 'SELECTED_PASSAGE '.repeat(320).trim()
    expect(selected.length).toBeGreaterThan(5_000)
    const started = await rpc(
      'chat.start',
      {
        id: PAPER_ID,
        question: '请解释我选中的这段',
        mode: 'evidence',
        quoteText: selected,
        quotePage: 1,
        history: [
          { role: 'user', content: '第一轮：这篇论文讲什么？' },
          { role: 'assistant', content: '第一轮回答：讲三遍阅读法。' },
        ],
      },
      signal,
    )
    expect(started.ok).toBe(true)
    if (!started.ok) return
    const status = await waitForJob(rpc, (started.value as { jobId: string }).jobId)
    expect(status.error).toBeUndefined()
    expect(status.mode).toBe('evidence')
    expect(status.answer?.mode).toBe('evidence')
    expect(status.answer?.citations.some((item) => item.verified === true)).toBe(true)

    expect(requests).toHaveLength(1)
    expect(requests[0]?.model).toBe('configured-test-model')
    expect(requests[0]?.provider).toBe('deepseek-official')
    if (requests[0] === undefined) throw new Error('LLM was not called')
    const prompt = promptText(requests[0])
    expect(prompt).toContain(selected)
    expect(prompt).toContain('第一轮回答：讲三遍阅读法。')
    expect(prompt).toContain('请解释我选中的这段')
    // Small fixture: all pages are included and reported as attached.
    expect(status.answer?.context?.includedPages).toEqual([1, 2, 3])
    expect(status.answer?.context?.truncated).toBe(false)
  })

  it('forwards the configured provider, reasoning effort and a stable session affinity id', async () => {
    const requests: Array<Record<string, unknown>> = []
    const ctx = {
      get(name: string): unknown {
        if (name !== 'llm') return undefined
        return {
          stream(options: Record<string, unknown>) {
            requests.push(options)
            return (async function* () {
              yield { type: 'text-delta', text: '这是回答。 [p.1]' }
              yield { type: 'finish', reason: { kind: 'stop' } }
            })()
          },
        }
      },
      inject() {},
    }
    const gateway = createGateway(ctx, {
      dataRoot: path.join(root, 'data'),
      vaultPath: vault,
      modelProvider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      reasoningEffort: 'xhigh',
      translationModel: 'deepseek-flash',
    })
    const rpc = createRpcHandler({
      version: 'test',
      dataRoot: path.join(root, 'data'),
      model: 'deepseek-v4.1-flash',
      library: gateway,
      vault: gateway.vault,
    })
    for (const question of ['第一个问题？', '第二个问题？']) {
      const started = await rpc('chat.start', { id: PAPER_ID, question, mode: 'explain' }, signal)
      if (!started.ok) throw new Error(started.error.message)
      const status = await waitForJob(rpc, (started.value as { jobId: string }).jobId)
      expect(status.error).toBeUndefined()
    }
    expect(requests).toHaveLength(2)
    expect(requests[0]).toMatchObject({
      provider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      reasoningEffort: 'xhigh',
    })
    const firstSession = requests[0]?.sessionId
    expect(typeof firstSession).toBe('string')
    expect(firstSession).toMatch(/^session-[0-9a-f-]{36}$/)
    expect(requests[1]?.sessionId).toBe(firstSession)
  })

  it('remembers the previous answer in a second round through the same gateway', async () => {
    const prompts: string[] = []
    let reply = ''
    const ctx = {
      get(name: string): unknown {
        if (name !== 'llm') return undefined
        return {
          stream(options: Record<string, unknown>) {
            const prompt = promptText(options)
            prompts.push(prompt)
            const text = reply
            return (async function* () {
              yield { type: 'text-delta', text }
              yield { type: 'finish', reason: { kind: 'stop' } }
            })()
          },
        }
      },
      inject() {},
    }
    const gateway = createGateway(ctx, {
      dataRoot: path.join(root, 'data'),
      vaultPath: vault,
      model: 'round-model',
    })
    const rpc = createRpcHandler({
      version: 'test',
      dataRoot: path.join(root, 'data'),
      model: 'round-model',
      library: gateway,
      vault: gateway.vault,
    })
    reply = '第一轮答案：关键是三遍阅读法。 [p.1]'
    const first = await rpc(
      'chat.start',
      { id: PAPER_ID, question: '核心方法是什么？', mode: 'evidence' },
      signal,
    )
    if (!first.ok) throw new Error(first.error.message)
    const firstStatus = await waitForJob(rpc, (first.value as { jobId: string }).jobId)
    expect(firstStatus.answer?.answer).toContain('关键是三遍阅读法')

    reply = '第二轮答案：它强调先鸟瞰再深入。 [p.1]'
    const second = await rpc(
      'chat.start',
      {
        id: PAPER_ID,
        question: '那第一轮说的重点是什么？',
        mode: 'evidence',
        history: [
          { role: 'user', content: '核心方法是什么？' },
          { role: 'assistant', content: firstStatus.answer?.answer ?? '' },
        ],
      },
      signal,
    )
    if (!second.ok) throw new Error(second.error.message)
    const secondStatus = await waitForJob(rpc, (second.value as { jobId: string }).jobId)
    expect(secondStatus.error).toBeUndefined()
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('第一轮答案：关键是三遍阅读法')
  })

  it('teaches in its own words with no quotations or evidence cards in the default explain mode', async () => {
    const requests: Array<Record<string, unknown>> = []
    const ctx = {
      get(name: string): unknown {
        if (name !== 'llm') return undefined
        return {
          stream(options: Record<string, unknown>) {
            requests.push(options)
            return (async function* () {
              yield {
                type: 'text-delta',
                text: '对比学习是一种表示学习方法。它把同一事物的不同视图拉近，把无关样本推远，从而学出更有区分度的特征。[p.1]「contrastive learning」',
              }
              yield { type: 'finish', reason: { kind: 'stop' } }
            })()
          },
        }
      },
      inject() {},
    }
    const gateway = createGateway(ctx, {
      dataRoot: path.join(root, 'data'),
      vaultPath: vault,
      model: 'deepseek-flash',
    })
    const rpc = createRpcHandler({
      version: 'test',
      dataRoot: path.join(root, 'data'),
      model: 'deepseek-flash',
      library: gateway,
      vault: gateway.vault,
    })
    const selected = 'The three-pass approach helps beginners read papers efficiently.'
    const started = await rpc(
      'chat.start',
      {
        id: PAPER_ID,
        question: '什么是三遍阅读法？为什么有效？',
        quoteText: selected,
        quotePage: 1,
        history: [
          { role: 'user', content: '这篇论文讲什么？' },
          { role: 'assistant', content: '之前的回答 [p.1]「a previous quotation」' },
        ],
      },
      signal,
    )
    expect(started.ok).toBe(true)
    if (!started.ok) return
    const status = await waitForJob(rpc, (started.value as { jobId: string }).jobId)
    expect(status.error).toBeUndefined()
    expect(status.mode).toBe('explain')
    expect(status.answer?.mode).toBe('explain')
    expect(status.answer?.citations).toEqual([])
    expect(status.answer?.answer).toContain('对比学习是一种表示学习方法')
    expect(status.answer?.answer).not.toContain('[p.1]')
    expect(status.answer?.answer).not.toContain('contrastive learning')
    expect(status.answer?.context?.includedPages).toEqual([1, 2, 3])
    expect(requests).toHaveLength(1)
    expect(requests[0]?.model).toBe('deepseek-flash')
    expect(requests[0]?.provider).toBe('deepseek-official')
    expect(requests[0]?.system).toContain('不需要逐字引用')
    expect(requests[0]?.system).not.toContain('[p.N]「原文逐字短引文」')
    expect(promptText(requests[0] ?? {})).toContain(selected)
    expect(promptText(requests[0] ?? {})).toContain('之前的回答')
  })
})
