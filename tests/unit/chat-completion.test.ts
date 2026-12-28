import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGateway } from '../../src/host/index'
import {
  MODEL_CANCELLED_ERROR_MESSAGE,
  MODEL_RETRYABLE_ERROR_MESSAGE,
} from '../../src/host/llm/dsh-adapter'
import { parseChatQuestion } from '../../src/host/rpc'
import { collectStreamAnswer } from '../../src/host/vault/chat'
import { noteFilePath, pdfFilePath, vaultPaths } from '../../src/host/vault/config'
import { buildPaperContext } from '../../src/host/vault/context'
import { renderNote } from '../../src/host/vault/note'
import { invalidateWorkspaceSnapshot } from '../../src/host/vault/workspace'
import { buildFixturePaper, READING_FIXTURE_TITLE } from '../helpers/generated-paper'

const PAPER_ID = '2024-generated-reading-fixture'
const QUESTION = '这篇论文讲什么？'
const SAVED_AT = '2026-12-25T00:00:00.000Z'
const FULL_ANSWER = '完整回答：这篇论文讲的是三遍阅读法。'

let root: string
let vault: string
const liveGateways: Array<ReturnType<typeof createGateway>> = []

async function* chunks(items: readonly Record<string, unknown>[]) {
  for (const item of items) yield item
}

function textDelta(text: string): Record<string, unknown> {
  return { type: 'text-delta', text }
}

function finish(reason?: unknown): Record<string, unknown> {
  return { type: 'finish', ...(reason === undefined ? {} : { reason }) }
}

interface GatewayOptions {
  /** Receives the signal passed to llm.stream so tests can observe cancellation. */
  signalRef?: { current?: AbortSignal }
}

function makeGateway(
  createStream: (options: Record<string, unknown>) => AsyncIterable<Record<string, unknown>>,
  options: GatewayOptions = {},
) {
  const gateway = createGateway(
    {
      get(name: string): unknown {
        if (name !== 'llm') return undefined
        return {
          stream(request: Record<string, unknown>) {
            if (options.signalRef !== undefined) {
              options.signalRef.current = request.signal as AbortSignal | undefined
            }
            return createStream(request)
          },
        }
      },
      inject() {},
    },
    { dataRoot: path.join(root, 'data'), vaultPath: vault, model: 'probe-model' },
  )
  liveGateways.push(gateway)
  return gateway
}

async function waitForDone(
  gateway: ReturnType<typeof createGateway>,
  jobId: string,
): Promise<Awaited<ReturnType<ReturnType<typeof createGateway>['pollChat']>>> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
    const status = await gateway.pollChat(jobId)
    if (status.done) return status
  }
  throw new Error('chat job did not finish')
}

async function waitForText(
  gateway: ReturnType<typeof createGateway>,
  jobId: string,
  needed: string,
): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
    const status = await gateway.pollChat(jobId)
    if (status.text.includes(needed)) return
  }
  throw new Error('chat job did not stream the expected text')
}

async function readNote(): Promise<string> {
  return await readFile(noteFilePath(vault, PAPER_ID), 'utf8')
}

function saveAnswer(
  gateway: ReturnType<typeof createGateway>,
  answer: string,
  overrides: Partial<{
    question: string
    mode: 'explain' | 'evidence'
  }> = {},
) {
  return gateway.saveAiExcerpt(PAPER_ID, {
    question: overrides.question ?? QUESTION,
    answer,
    mode: overrides.mode ?? 'explain',
    savedAt: SAVED_AT,
  })
}

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'rd-chat-completion-'))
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
  vi.restoreAllMocks()
  for (const gateway of liveGateways.splice(0)) gateway.dispose()
  // saveAiExcerpt synchronously updates the warm workspace snapshot and
  // schedules its disposable index flush on a 100 ms unref'd debounce timer.
  // Flush/cancel that work before deleting the temp vault; otherwise a slow
  // Windows recursive rm can still be traversing .research-desk when the timer
  // atomically creates workspace-index-v1.json, yielding ENOTEMPTY and leaving
  // the vault behind. This only drains cache work; saved-note assertions and
  // A02 completion semantics are unchanged.
  invalidateWorkspaceSnapshot(vault)
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
})

describe('A02 chat job: only an explicit stop with non-blank text is completed', () => {
  it('silent EOF after partial text fails the job, cannot be saved, and leaves the note unchanged', async () => {
    const gateway = makeGateway(() => chunks([textDelta('半截回答，流在 finish 之前就结束了。')]))
    const before = await readNote()
    const started = await gateway.startChat(PAPER_ID, { question: QUESTION, mode: 'explain' })
    const status = await waitForDone(gateway, started.jobId)

    expect(status.done).toBe(true)
    expect(status.answer).toBeUndefined()
    expect(status.error).toContain('finish')
    expect(status.error).toContain('终止')
    expect(status.text).toBe('半截回答，流在 finish 之前就结束了。')

    await expect(saveAnswer(gateway, status.text)).rejects.toMatchObject({
      code: 'ERR_VALIDATION',
    })
    expect(await readNote()).toBe(before)
  })

  it('rejects finish(kind length) after partial text as truncation and writes nothing', async () => {
    const gateway = makeGateway(() =>
      chunks([textDelta('被截断的半截回答，不能当作完整回答。'), finish({ kind: 'length' })]),
    )
    const before = await readNote()
    const started = await gateway.startChat(PAPER_ID, { question: QUESTION, mode: 'explain' })
    const status = await waitForDone(gateway, started.jobId)

    expect(status.done).toBe(true)
    expect(status.answer).toBeUndefined()
    expect(status.error).toContain('length')
    expect(status.error).toContain('截断')
    expect(status.text).toBe('被截断的半截回答，不能当作完整回答。')

    await expect(saveAnswer(gateway, status.text)).rejects.toMatchObject({
      code: 'ERR_VALIDATION',
    })
    expect(await readNote()).toBe(before)
  })

  it.each([
    { label: 'max-tokens', reason: { kind: 'max-tokens' }, expected: 'max-tokens' },
    { label: 'tool-calls', reason: { kind: 'tool-calls' }, expected: 'tool-calls' },
    { label: 'unknown kind', reason: { kind: 'weird-stop' }, expected: 'weird-stop' },
    {
      label: 'finish without kind',
      reason: {},
      expected: '缺少 kind',
    },
    {
      label: 'error finish',
      reason: { kind: 'error', failure: { message: 'provider exploded' } },
      expected: MODEL_RETRYABLE_ERROR_MESSAGE,
    },
    {
      label: 'aborted finish',
      reason: { kind: 'aborted', failure: { message: 'upstream aborted' } },
      expected: MODEL_CANCELLED_ERROR_MESSAGE,
    },
  ])('rejects $label after partial text and leaves the note unchanged', async (sample) => {
    const gateway = makeGateway(() =>
      chunks([textDelta('半截回答，不得保存。'), finish(sample.reason)]),
    )
    const before = await readNote()
    const started = await gateway.startChat(PAPER_ID, { question: QUESTION, mode: 'explain' })
    const status = await waitForDone(gateway, started.jobId)

    expect(status.done).toBe(true)
    expect(status.answer).toBeUndefined()
    expect(status.error).toContain(sample.expected)
    expect(status.text).toBe('半截回答，不得保存。')

    await expect(saveAnswer(gateway, status.text)).rejects.toMatchObject({
      code: 'ERR_VALIDATION',
    })
    expect(await readNote()).toBe(before)
  })

  it('rejects an empty stop stream (no text or only whitespace) and writes nothing', async () => {
    const empty = makeGateway(() => chunks([finish({ kind: 'stop' })]))
    const before = await readNote()
    const started = await empty.startChat(PAPER_ID, { question: QUESTION, mode: 'explain' })
    const status = await waitForDone(empty, started.jobId)

    expect(status.done).toBe(true)
    expect(status.answer).toBeUndefined()
    expect(status.error).toContain('为空')
    expect(status.text).toBe('')
    await expect(saveAnswer(empty, '   ')).rejects.toMatchObject({ code: 'ERR_VALIDATION' })
    expect(await readNote()).toBe(before)

    const whitespace = makeGateway(() => chunks([textDelta(' \n\t '), finish({ kind: 'stop' })]))
    const blankStarted = await whitespace.startChat(PAPER_ID, {
      question: QUESTION,
      mode: 'explain',
    })
    const blank = await waitForDone(whitespace, blankStarted.jobId)
    expect(blank.answer).toBeUndefined()
    expect(blank.error).toContain('为空')
    await expect(saveAnswer(whitespace, blank.text)).rejects.toMatchObject({
      code: 'ERR_VALIDATION',
    })
    expect(await readNote()).toBe(before)
  })

  it('rejects text after finish and an answer that becomes empty after explain finalization', async () => {
    const trailing = makeGateway(() =>
      chunks([textDelta('终止前文本'), finish({ kind: 'stop' }), textDelta('终止后追加')]),
    )
    const started = await trailing.startChat(PAPER_ID, { question: QUESTION, mode: 'explain' })
    const status = await waitForDone(trailing, started.jobId)
    expect(status.answer).toBeUndefined()
    expect(status.error).toContain('finish')
    await expect(saveAnswer(trailing, status.text)).rejects.toMatchObject({
      code: 'ERR_VALIDATION',
    })

    const stripped = makeGateway(() => chunks([textDelta('[p.1]'), finish({ kind: 'stop' })]))
    const strippedStarted = await stripped.startChat(PAPER_ID, {
      question: QUESTION,
      mode: 'explain',
    })
    const strippedStatus = await waitForDone(stripped, strippedStarted.jobId)
    expect(strippedStatus.answer).toBeUndefined()
    expect(strippedStatus.error).toContain('为空')
    await expect(saveAnswer(stripped, strippedStatus.text)).rejects.toMatchObject({
      code: 'ERR_VALIDATION',
    })
  })

  it('accepts a normal finish stop, saves once, and deduplicates an identical second save', async () => {
    const gateway = makeGateway(() => chunks([textDelta(FULL_ANSWER), finish({ kind: 'stop' })]))
    const before = await readNote()
    const started = await gateway.startChat(PAPER_ID, { question: QUESTION, mode: 'explain' })
    const status = await waitForDone(gateway, started.jobId)

    expect(status.done).toBe(true)
    expect(status.error).toBeUndefined()
    expect(status.text).toBe(FULL_ANSWER)
    expect(status.answer).toMatchObject({ answer: FULL_ANSWER, mode: 'explain' })

    const first = await saveAnswer(gateway, status.answer?.answer ?? '')
    expect(first.created).toBe(true)
    const after = await readNote()
    expect(after).not.toBe(before)
    expect(after).toContain('## AI 摘录')
    expect(after).toContain(FULL_ANSWER)

    const second = await saveAnswer(gateway, status.answer?.answer ?? '')
    expect(second.created).toBe(false)
    const again = await readNote()
    expect(again.match(/## AI 摘录/g)).toHaveLength(1)
    expect(again.match(/完整回答：这篇论文讲的是三遍阅读法。/g)).toHaveLength(1)
  })
})

describe('A02 job lifecycle: cancel and orphan cleanup still refuse saving', () => {
  function abortableStream(signal: AbortSignal | undefined, firstText: string) {
    return (async function* () {
      yield textDelta(firstText)
      await new Promise<void>((resolve) => {
        if (signal?.aborted === true) {
          resolve()
          return
        }
        signal?.addEventListener('abort', () => resolve(), { once: true })
      })
    })()
  }

  it('cancelChat keeps cancel semantics: no completed answer and no excerpt', async () => {
    const signalRef: { current?: AbortSignal } = {}
    const gateway = makeGateway(
      (options) =>
        abortableStream(options.signal as AbortSignal | undefined, '半截回答，将被取消。'),
      { signalRef },
    )
    const before = await readNote()
    const started = await gateway.startChat(PAPER_ID, { question: QUESTION, mode: 'explain' })
    await waitForText(gateway, started.jobId, '半截回答')

    const cancelled = await gateway.cancelChat(started.jobId)
    expect(cancelled).toEqual({ cancelled: true })
    const status = await gateway.pollChat(started.jobId)
    expect(status.done).toBe(true)
    expect(status.error).toBe('已取消生成')
    expect(status.answer).toBeUndefined()
    expect(signalRef.current?.aborted).toBe(true)

    await new Promise((resolve) => setTimeout(resolve, 10))
    await expect(saveAnswer(gateway, status.text)).rejects.toMatchObject({
      code: 'ERR_VALIDATION',
    })
    expect(await readNote()).toBe(before)
  })

  it('orphan cleanup aborts a stream that stops polling and the job can no longer be saved', async () => {
    const signalRef: { current?: AbortSignal } = {}
    const gateway = makeGateway(
      (options) =>
        abortableStream(options.signal as AbortSignal | undefined, '半截回答，孤儿任务。'),
      { signalRef },
    )
    const before = await readNote()
    const startedAt = Date.now()
    const started = await gateway.startChat(PAPER_ID, { question: QUESTION, mode: 'explain' })
    await waitForText(gateway, started.jobId, '半截回答')
    const draft = (await gateway.pollChat(started.jobId)).text

    const clock = vi.spyOn(Date, 'now').mockReturnValue(startedAt + 3 * 60_000)
    try {
      await expect(gateway.pollChat(started.jobId)).rejects.toMatchObject({
        code: 'ERR_NOT_FOUND',
      })
    } finally {
      clock.mockRestore()
    }
    expect(signalRef.current?.aborted).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 10))
    await expect(saveAnswer(gateway, draft)).rejects.toMatchObject({ code: 'ERR_VALIDATION' })
    expect(await readNote()).toBe(before)
  })
})

describe('A02 save binding: answer must match the completed job question and mode', () => {
  it('rejects a mismatched mode or question even when the answer text is identical', async () => {
    const shared = '两轮提问得到相同的回答文本。'
    const gateway = makeGateway(() => chunks([textDelta(shared), finish({ kind: 'stop' })]))
    const before = await readNote()

    const first = await gateway.startChat(PAPER_ID, { question: '第一个问题？', mode: 'explain' })
    const firstStatus = await waitForDone(gateway, first.jobId)
    const second = await gateway.startChat(PAPER_ID, { question: '第二个问题？', mode: 'evidence' })
    const secondStatus = await waitForDone(gateway, second.jobId)
    expect(firstStatus.answer?.answer).toBe(shared)
    expect(secondStatus.answer?.answer).toBe(shared)

    await expect(
      saveAnswer(gateway, shared, { question: '第一个问题？', mode: 'evidence' }),
    ).rejects.toMatchObject({ code: 'ERR_VALIDATION' })
    await expect(
      saveAnswer(gateway, shared, { question: '第三个问题？', mode: 'explain' }),
    ).rejects.toMatchObject({ code: 'ERR_VALIDATION' })
    expect(await readNote()).toBe(before)

    const saved = await saveAnswer(gateway, shared, {
      question: '第一个问题？',
      mode: 'explain',
    })
    expect(saved.created).toBe(true)
    expect(await readNote()).toContain('## AI 摘录')
  })

  it('binds a quoted job to its page and quote, and accepts only the real client display form', async () => {
    const quote = 'The three-pass approach helps beginners read papers efficiently.'
    const asked = '原文怎么解释？'
    const gateway = makeGateway(() => chunks([textDelta(FULL_ANSWER), finish({ kind: 'stop' })]))
    const before = await readNote()
    const started = await gateway.startChat(PAPER_ID, {
      question: asked,
      mode: 'evidence',
      quoteText: quote,
      quotePage: 1,
    })
    const status = await waitForDone(gateway, started.jobId)
    const displayed = `引用 p.1：${quote}\n\n${asked}`
    expect(status.answer?.mode).toBe('evidence')

    await expect(
      saveAnswer(gateway, FULL_ANSWER, {
        question: `引用 p.99：${quote}\n\n${asked}`,
        mode: 'evidence',
      }),
    ).rejects.toMatchObject({ code: 'ERR_VALIDATION' })
    await expect(
      saveAnswer(gateway, FULL_ANSWER, {
        question: `引用 p.1：完全不同的引文\n\n${asked}`,
        mode: 'evidence',
      }),
    ).rejects.toMatchObject({ code: 'ERR_VALIDATION' })
    await expect(
      saveAnswer(gateway, FULL_ANSWER, {
        question: `引用 p.99：完全不同的伪造引文\n\n${asked}`,
        mode: 'evidence',
      }),
    ).rejects.toMatchObject({ code: 'ERR_VALIDATION' })
    await expect(
      saveAnswer(gateway, FULL_ANSWER, {
        question: `引用 p.1：${quote}\n\n另一个问题？`,
        mode: 'evidence',
      }),
    ).rejects.toMatchObject({ code: 'ERR_VALIDATION' })
    await expect(
      saveAnswer(gateway, FULL_ANSWER, { question: `前缀\n\n${asked}`, mode: 'evidence' }),
    ).rejects.toMatchObject({ code: 'ERR_VALIDATION' })
    await expect(
      saveAnswer(gateway, FULL_ANSWER, { question: asked, mode: 'evidence' }),
    ).rejects.toMatchObject({ code: 'ERR_VALIDATION' })
    expect(await readNote()).toBe(before)

    const saved = await saveAnswer(gateway, FULL_ANSWER, {
      question: displayed,
      mode: 'evidence',
    })
    expect(saved.created).toBe(true)
    expect(await readNote()).toContain('## AI 摘录')
  })

  it('never accepts a quote display prefix for a task started without a quote', async () => {
    const asked = '没有附引用的问题？'
    const gateway = makeGateway(() => chunks([textDelta(FULL_ANSWER), finish({ kind: 'stop' })]))
    const started = await gateway.startChat(PAPER_ID, { question: asked, mode: 'explain' })
    await waitForDone(gateway, started.jobId)
    const before = await readNote()

    for (const fabricated of [
      `引用 p.1：模型没有引用这段\n\n${asked}`,
      `引用 p.99：\n\n${asked}`,
      `引用 p.1：${asked}\n\n${asked}`,
    ]) {
      await expect(
        saveAnswer(gateway, FULL_ANSWER, { question: fabricated, mode: 'explain' }),
      ).rejects.toMatchObject({ code: 'ERR_VALIDATION' })
    }
    expect(await readNote()).toBe(before)

    const saved = await saveAnswer(gateway, FULL_ANSWER, { question: asked, mode: 'explain' })
    expect(saved.created).toBe(true)
  })

  it('accepts the normalized display form of a multi-line CRLF quoted question', async () => {
    const quote = 'First quoted line.\r\nSecond quoted line.'
    const asked = '第一行怎么理解？\n第二行呢？'
    const gateway = makeGateway(() => chunks([textDelta(FULL_ANSWER), finish({ kind: 'stop' })]))
    const started = await gateway.startChat(PAPER_ID, {
      question: asked,
      mode: 'explain',
      quoteText: quote,
      quotePage: 2,
    })
    await waitForDone(gateway, started.jobId)

    const displayedCrlf = `引用 p.2：${quote}\r\n\r\n${asked.replace(/\n/g, '\r\n')}`
    const saved = await saveAnswer(gateway, FULL_ANSWER, {
      question: displayedCrlf,
      mode: 'explain',
    })
    expect(saved.created).toBe(true)
    expect(await readNote()).toContain('## AI 摘录')
  })

  it('keeps a 12,000-unit client quote slice exactly as received, including trailing whitespace', async () => {
    const clientQuote = `${'x'.repeat(11_999)} tail`.trim().slice(0, 12_000)
    expect(clientQuote).toHaveLength(12_000)
    expect(clientQuote.endsWith(' ')).toBe(true)
    const asked = '截断边界后的引用还能保存吗？'
    const gateway = makeGateway(() => chunks([textDelta(FULL_ANSWER), finish({ kind: 'stop' })]))
    const started = await gateway.startChat(PAPER_ID, {
      question: asked,
      mode: 'explain',
      quoteText: clientQuote,
      quotePage: 3,
    })
    await waitForDone(gateway, started.jobId)

    const saved = await saveAnswer(gateway, FULL_ANSWER, {
      question: `引用 p.3：${clientQuote}\n\n${asked}`,
      mode: 'explain',
    })
    expect(saved.created).toBe(true)
  })

  it('keeps RPC-clipped 12,000-unit quote text aligned with the saved client display', async () => {
    const rawQuote = `${'q'.repeat(12_000)}TAIL`
    const clippedQuote = rawQuote.slice(0, 12_000)
    const asked = '宿主收到超长引用时如何保存？'
    const gateway = makeGateway(() => chunks([textDelta(FULL_ANSWER), finish({ kind: 'stop' })]))
    const parsed = parseChatQuestion({
      question: asked,
      mode: 'explain',
      quoteText: rawQuote,
      quotePage: 4,
    })
    expect(parsed.quoteText).toBe(clippedQuote)
    const started = await gateway.startChat(PAPER_ID, parsed)
    await waitForDone(gateway, started.jobId)

    await expect(
      saveAnswer(gateway, FULL_ANSWER, {
        question: `引用 p.4：${rawQuote}\n\n${asked}`,
        mode: 'explain',
      }),
    ).rejects.toMatchObject({ code: 'ERR_VALIDATION' })
    const saved = await saveAnswer(gateway, FULL_ANSWER, {
      question: `引用 p.4：${clippedQuote}\n\n${asked}`,
      mode: 'explain',
    })
    expect(saved.created).toBe(true)
  })
})

describe('A02 shared stream consumer: collectStreamAnswer applies the same completion contract', () => {
  const context = buildPaperContext({
    id: 'contract-paper',
    title: 'Contract Paper',
    authors: ['Ada'],
    pages: [{ page: 1, text: 'The three-pass approach helps beginners read papers efficiently.' }],
    pageCount: 1,
    pdfMtimeMs: 0,
  })

  it.each([
    {
      label: 'silent EOF',
      items: [textDelta('半截')],
      code: 'ERR_MODEL_RESPONSE_INVALID',
      expected: 'finish',
    },
    {
      label: 'length',
      items: [textDelta('半截'), finish({ kind: 'length' })],
      code: 'ERR_MODEL_RESPONSE_INVALID',
      expected: 'length',
    },
    {
      label: 'max-tokens',
      items: [textDelta('半截'), finish({ kind: 'max-tokens' })],
      code: 'ERR_MODEL_RESPONSE_INVALID',
      expected: 'max-tokens',
    },
    {
      label: 'tool-calls',
      items: [textDelta('半截'), finish({ kind: 'tool-calls' })],
      code: 'ERR_MODEL_RESPONSE_INVALID',
      expected: 'tool-calls',
    },
    {
      label: 'unknown',
      items: [textDelta('半截'), finish({ kind: 'weird-stop' })],
      code: 'ERR_MODEL_RESPONSE_INVALID',
      expected: 'weird-stop',
    },
    {
      label: 'error',
      items: [textDelta('半截'), finish({ kind: 'error', failure: { message: 'rate limited' } })],
      code: 'ERR_MODEL_TIMEOUT',
      expected: MODEL_RETRYABLE_ERROR_MESSAGE,
    },
    {
      label: 'aborted',
      items: [textDelta('半截'), finish({ kind: 'aborted', failure: { message: 'user stop' } })],
      code: 'ERR_MODEL_TIMEOUT',
      expected: MODEL_CANCELLED_ERROR_MESSAGE,
    },
    {
      label: 'trailing text after finish',
      items: [textDelta('前半'), finish({ kind: 'stop' }), textDelta('后半')],
      code: 'ERR_MODEL_RESPONSE_INVALID',
      expected: 'finish',
    },
    {
      label: 'empty stop',
      items: [finish({ kind: 'stop' })],
      code: 'ERR_MODEL_RESPONSE_INVALID',
      expected: '为空',
    },
    {
      label: 'explain finalization strips the whole answer',
      items: [textDelta('[p.1]'), finish({ kind: 'stop' })],
      code: 'ERR_MODEL_RESPONSE_INVALID',
      expected: '为空',
    },
  ])('rejects $label', async (sample) => {
    await expect(
      collectStreamAnswer(chunks(sample.items), context, undefined, 'explain'),
    ).rejects.toMatchObject({
      code: sample.code,
      message: expect.stringContaining(sample.expected),
    })
  })

  it('returns the finalized answer for an explicit stop with text in both modes', async () => {
    const explain = await collectStreamAnswer(
      chunks([textDelta('完整讲解：三遍阅读法。'), finish({ kind: 'stop' })]),
      context,
      undefined,
      'explain',
    )
    expect(explain.answer).toBe('完整讲解：三遍阅读法。')
    expect(explain.mode).toBe('explain')

    const evidence = await collectStreamAnswer(
      chunks([textDelta('完整证据回答。'), finish({ kind: 'stop' })]),
      context,
    )
    expect(evidence.answer).toBe('完整证据回答。')
    expect(evidence.mode).toBe('evidence')
  })
})
