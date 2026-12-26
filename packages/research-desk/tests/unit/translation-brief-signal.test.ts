import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createGateway } from '../../src/host/index'
import type { DshLlmService } from '../../src/host/llm/dsh-adapter'
import type { LlmTextPort } from '../../src/host/llm/port'
import { createRpcHandler } from '../../src/host/rpc'
import { preparePaperBrief } from '../../src/host/translate/brief'
import { noteFilePath, pdfFilePath, vaultPaths } from '../../src/host/vault/config'
import { renderNote } from '../../src/host/vault/note'
import type { VaultReader } from '../../src/host/vault/reader'
import { buildFixturePaper, READING_FIXTURE_TITLE } from '../helpers/generated-paper'

const SOURCE =
  'Fast-RUA learns a robot policy from simulated rollouts. Robot policy experiments use the same held-out benchmark.'
const VALID_BRIEF = JSON.stringify({
  domain: '机器人学习',
  focus: 'robot policy 指机器人策略，不是公共政策。',
  terms: [
    { source: 'Fast-RUA', policy: 'keep', note: '系统名' },
    { source: 'robot policy', target: '机器人策略', policy: 'strict' },
  ],
})

const roots: string[] = []
function tempRoot(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'rd-brief-signal-'))
  roots.push(root)
  return root
}

afterEach(() => {
  vi.useRealTimers()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fakeReader(): VaultReader {
  return {
    readText: async () => ({ pages: [{ page: 1, text: SOURCE }] }),
  } as unknown as VaultReader
}

function briefFiles(vault: string): string[] {
  const dir = path.join(
    vault,
    'Research',
    '.research-desk',
    'translations',
    'paper-quality-v1',
    'briefs',
  )
  return existsSync(dir) ? readdirSync(dir) : []
}

async function microtasksUntil(predicate: () => boolean, limit = 200): Promise<void> {
  for (let index = 0; index < limit && !predicate(); index += 1) {
    await Promise.resolve()
  }
}

describe('T09 brief parent cancellation', () => {
  it('aborting a hanging model stream settles promptly, aborts the provider signal, clears the timer and writes no partial cache; a later retry still works and caches', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const root = tempRoot()
    const vault = path.join(root, 'vault')
    let calls = 0
    let seenSignal: AbortSignal | undefined
    const llm: LlmTextPort = {
      complete(_request, signal) {
        calls += 1
        seenSignal = signal
        if (calls === 1) return new Promise<string>(() => undefined)
        return Promise.resolve(VALID_BRIEF)
      },
    }
    const controller = new AbortController()
    const pending = preparePaperBrief(
      vault,
      { id: 'brief-abort-hang', title: 'Brief Abort Hang' },
      {
        llm,
        model: 'brief-model',
        reader: fakeReader(),
        timeoutMs: 60_000,
        signal: controller.signal,
      },
    )
    await microtasksUntil(() => calls === 1)
    expect(calls).toBe(1)
    expect(seenSignal?.aborted).toBe(false)
    expect(vi.getTimerCount()).toBe(1)

    controller.abort()
    await expect(pending).resolves.toBeUndefined()
    expect(seenSignal?.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    expect(briefFiles(vault)).toEqual([])

    // Cancellation must not arm the 5-minute failure cooldown: retry succeeds
    // and the completed brief is cached for subsequent calls.
    vi.useRealTimers()
    const retried = await preparePaperBrief(
      vault,
      { id: 'brief-abort-hang', title: 'Brief Abort Hang' },
      {
        llm,
        model: 'brief-model',
        reader: fakeReader(),
        timeoutMs: 60_000,
        signal: new AbortController().signal,
      },
    )
    expect(retried?.domain).toBe('机器人学习')
    expect(calls).toBe(2)
    expect(briefFiles(vault)).toHaveLength(1)
    const cached = await preparePaperBrief(
      vault,
      { id: 'brief-abort-hang', title: 'Brief Abort Hang' },
      {
        llm,
        model: 'brief-model',
        reader: fakeReader(),
        timeoutMs: 60_000,
      },
    )
    expect(cached?.domain).toBe('机器人学习')
    expect(calls).toBe(2)
  })

  it('completes and caches normally when the parent signal is never aborted', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const root = tempRoot()
    const vault = path.join(root, 'vault')
    let calls = 0
    let seenSignal: AbortSignal | undefined
    const controller = new AbortController()
    const llm: LlmTextPort = {
      async complete(_request, signal) {
        calls += 1
        seenSignal = signal
        return VALID_BRIEF
      },
    }
    const first = await preparePaperBrief(
      vault,
      { id: 'brief-normal', title: 'Brief Normal' },
      {
        llm,
        model: 'brief-model',
        reader: fakeReader(),
        timeoutMs: 60_000,
        signal: controller.signal,
      },
    )
    expect(first?.domain).toBe('机器人学习')
    expect(calls).toBe(1)
    expect(seenSignal?.aborted).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    expect(briefFiles(vault)).toHaveLength(1)
    const second = await preparePaperBrief(
      vault,
      { id: 'brief-normal', title: 'Brief Normal' },
      {
        llm,
        model: 'brief-model',
        reader: fakeReader(),
        timeoutMs: 60_000,
        signal: new AbortController().signal,
      },
    )
    expect(second?.domain).toBe('机器人学习')
    expect(calls).toBe(1)
  })

  it('self-timeout aborts a hanging provider stream and clears its timer, while genuine failure cooldown remains', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const root = tempRoot()
    const vault = path.join(root, 'vault')
    let calls = 0
    let seenSignal: AbortSignal | undefined
    const llm: LlmTextPort = {
      complete(_request, signal) {
        calls += 1
        seenSignal = signal
        return new Promise<string>(() => undefined)
      },
    }
    const pending = preparePaperBrief(
      vault,
      { id: 'brief-timeout', title: 'Brief Timeout' },
      {
        llm,
        model: 'brief-model',
        reader: fakeReader(),
        timeoutMs: 100,
      },
    )
    await microtasksUntil(() => calls === 1)
    expect(calls).toBe(1)
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(100)
    await expect(pending).resolves.toBeUndefined()
    expect(seenSignal?.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    expect(briefFiles(vault)).toEqual([])
    // A genuine failure still arms the cooldown: an immediate retry does not
    // start another model stream.
    const retry = await preparePaperBrief(
      vault,
      { id: 'brief-timeout', title: 'Brief Timeout' },
      {
        llm,
        model: 'brief-model',
        reader: fakeReader(),
        timeoutMs: 100,
      },
    )
    expect(retry).toBeUndefined()
    expect(calls).toBe(1)
  })

  it('shares one in-flight brief; aborting the last waiter cancels the stream while a live waiter still receives it', async () => {
    const root = tempRoot()
    const vault = path.join(root, 'vault')
    let calls = 0
    let seenSignal: AbortSignal | undefined
    let resolveModel: ((value: string) => void) | undefined
    const llm: LlmTextPort = {
      complete(_request, signal) {
        calls += 1
        seenSignal = signal
        return new Promise<string>((resolve) => {
          resolveModel = resolve
        })
      },
    }
    const firstAbort = new AbortController()
    const secondAbort = new AbortController()
    const first = preparePaperBrief(
      vault,
      { id: 'brief-shared', title: 'Brief Shared' },
      {
        llm,
        model: 'brief-model',
        reader: fakeReader(),
        timeoutMs: 60_000,
        signal: firstAbort.signal,
      },
    )
    const second = preparePaperBrief(
      vault,
      { id: 'brief-shared', title: 'Brief Shared' },
      {
        llm,
        model: 'brief-model',
        reader: fakeReader(),
        timeoutMs: 60_000,
        signal: secondAbort.signal,
      },
    )
    await microtasksUntil(() => calls === 1)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(calls).toBe(1)
    firstAbort.abort()
    await expect(first).resolves.toBeUndefined()
    expect(seenSignal?.aborted).toBe(false)
    resolveModel?.(VALID_BRIEF)
    await expect(second).resolves.toMatchObject({ domain: '机器人学习' })
    expect(seenSignal?.aborted).toBe(false)
    expect(calls).toBe(1)
    expect(briefFiles(vault)).toHaveLength(1)
  })

  it('aborts the shared provider stream when every waiter cancels and allows a later uncancelled retry', async () => {
    const root = tempRoot()
    const vault = path.join(root, 'vault')
    let calls = 0
    let seenSignal: AbortSignal | undefined
    const llm: LlmTextPort = {
      complete(_request, signal) {
        calls += 1
        seenSignal = signal
        if (calls === 1) {
          return new Promise<string>((_resolve, reject) => {
            signal?.addEventListener(
              'abort',
              () => reject(new DOMException('aborted', 'AbortError')),
              {
                once: true,
              },
            )
          })
        }
        return Promise.resolve(VALID_BRIEF)
      },
    }
    const firstAbort = new AbortController()
    const secondAbort = new AbortController()
    const first = preparePaperBrief(
      vault,
      { id: 'brief-last-waiter', title: 'Brief Last Waiter' },
      {
        llm,
        model: 'brief-model',
        reader: fakeReader(),
        timeoutMs: 60_000,
        signal: firstAbort.signal,
      },
    )
    const second = preparePaperBrief(
      vault,
      { id: 'brief-last-waiter', title: 'Brief Last Waiter' },
      {
        llm,
        model: 'brief-model',
        reader: fakeReader(),
        timeoutMs: 60_000,
        signal: secondAbort.signal,
      },
    )
    await microtasksUntil(() => calls === 1)
    await new Promise((resolve) => setTimeout(resolve, 0))
    firstAbort.abort()
    await expect(first).resolves.toBeUndefined()
    expect(seenSignal?.aborted).toBe(false)
    secondAbort.abort()
    await expect(second).resolves.toBeUndefined()
    expect(seenSignal?.aborted).toBe(true)
    const retried = await preparePaperBrief(
      vault,
      { id: 'brief-last-waiter', title: 'Brief Last Waiter' },
      {
        llm,
        model: 'brief-model',
        reader: fakeReader(),
        timeoutMs: 60_000,
        signal: new AbortController().signal,
      },
    )
    expect(retried?.domain).toBe('机器人学习')
    expect(calls).toBe(2)
    expect(briefFiles(vault)).toHaveLength(1)
  })
})

describe('T09 Host RPC signal propagation to the inline brief', () => {
  async function seedPaper(vault: string, id: string): Promise<void> {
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
  }

  it('passes the RPC abort signal into a hanging translate.inline brief stream and settles promptly', async () => {
    const root = tempRoot()
    const vault = path.join(root, 'vault')
    const paperId = 'generated-t09-brief-signal'
    await mkdir(vault, { recursive: true })
    await seedPaper(vault, paperId)
    const dataRoot = path.join(root, 'data')
    let service: DshLlmService | undefined
    const ctx = {
      get(name: string): unknown {
        return name === 'llm' ? service : undefined
      },
      inject() {},
    }
    const gateway = createGateway(ctx, {
      dataRoot,
      vaultPath: vault,
      model: 'deepseek-flash',
      translationModel: 'translation-test-model',
    })
    const rpc = createRpcHandler({
      version: 'test',
      dataRoot,
      model: 'deepseek-flash',
      library: gateway,
      vault: gateway.vault,
    })
    let seenSignal: AbortSignal | undefined
    let streamStarted: (() => void) | undefined
    const started = new Promise<void>((resolve) => {
      streamStarted = resolve
    })
    service = {
      stream(options) {
        seenSignal = options.signal instanceof AbortSignal ? options.signal : undefined
        streamStarted?.()
        return (async function* () {
          await new Promise<void>((_resolve, reject) => {
            if (seenSignal?.aborted === true) {
              reject(new DOMException('aborted', 'AbortError'))
              return
            }
            seenSignal?.addEventListener(
              'abort',
              () => reject(new DOMException('aborted', 'AbortError')),
              { once: true },
            )
          })
          yield { type: 'text-delta', text: '{}' }
        })()
      },
    }
    const controller = new AbortController()
    const pending = rpc(
      'translate.inline',
      {
        id: paperId,
        page: 1,
        extractionVersion: 'inline-extract-v1',
        units: [{ id: 'p1-c0', text: 'The method works on this page.', kind: 'body' }],
      },
      controller.signal,
    )
    await started
    expect(seenSignal?.aborted).toBe(false)
    controller.abort()
    const outcome = await pending
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.error.code).toBe('ERR_MODEL_TIMEOUT')
    expect(seenSignal?.aborted).toBe(true)
    expect(briefFiles(vault)).toEqual([])
  }, 5_000)

  it('passes the selection abort signal into its hanging brief stream and rejects with a safe timeout code', async () => {
    const root = tempRoot()
    const vault = path.join(root, 'vault')
    const paperId = 'generated-t09-brief-selection'
    await mkdir(vault, { recursive: true })
    await seedPaper(vault, paperId)
    const dataRoot = path.join(root, 'data')
    let streamStarted: (() => void) | undefined
    const started = new Promise<void>((resolve) => {
      streamStarted = resolve
    })
    let seenSignal: AbortSignal | undefined
    const ctx = {
      get(name: string): unknown {
        if (name !== 'llm') return undefined
        return {
          stream(options: Record<string, unknown>) {
            seenSignal = options.signal instanceof AbortSignal ? options.signal : undefined
            streamStarted?.()
            return (async function* () {
              await new Promise<void>((_resolve, reject) => {
                if (seenSignal?.aborted === true) {
                  reject(new DOMException('aborted', 'AbortError'))
                  return
                }
                seenSignal?.addEventListener(
                  'abort',
                  () => reject(new DOMException('aborted', 'AbortError')),
                  { once: true },
                )
              })
              yield { type: 'text-delta', text: '{}' }
            })()
          },
        }
      },
      inject() {},
    }
    const gateway = createGateway(ctx, {
      dataRoot,
      vaultPath: vault,
      model: 'deepseek-flash',
      translationModel: 'translation-test-model',
    })
    const controller = new AbortController()
    const pending = gateway.translate(
      { text: 'A selected passage whose brief hangs.', paperId },
      { signal: controller.signal },
    )
    await started
    expect(seenSignal?.aborted).toBe(false)
    controller.abort()
    await expect(pending).rejects.toMatchObject({
      code: 'ERR_MODEL_TIMEOUT',
      message: '翻译请求已取消',
    })
    expect(seenSignal?.aborted).toBe(true)
  }, 5_000)
})
