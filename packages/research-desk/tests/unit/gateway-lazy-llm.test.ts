import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createGateway } from '../../src/host/index'
import type { DshLlmService } from '../../src/host/llm/dsh-adapter'
import { createRpcHandler } from '../../src/host/rpc'
import { noteFilePath, pdfFilePath, vaultPaths } from '../../src/host/vault/config'
import { renderNote } from '../../src/host/vault/note'
import { buildFixturePaper, READING_FIXTURE_TITLE } from '../helpers/generated-paper'

let root: string
const signal = new AbortController().signal

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'rd-lazy-llm-'))
  await mkdir(path.join(root, 'vault'), { recursive: true })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('legacy paper service resolves the model lazily', () => {
  it('translates a selection after the DSH llm service mounts later', async () => {
    let service: DshLlmService | undefined
    let seenModel: unknown
    const ctx = {
      get(name: string): unknown {
        if (name !== 'llm') return undefined
        return service
      },
      inject() {},
    }
    const dataRoot = path.join(root, 'data')
    const gateway = createGateway(ctx, {
      dataRoot,
      vaultPath: path.join(root, 'vault'),
      model: 'late-model',
    })
    const rpc = createRpcHandler({
      version: 'test',
      dataRoot,
      model: 'late-model',
      library: gateway,
      vault: gateway.vault,
    })

    // Before the model service exists: a clear error, not a crash.
    const before = await rpc('translate.selection', { text: 'The method works.' }, signal)
    expect(before.ok).toBe(false)
    if (!before.ok) expect(before.error.code).toBe('ERR_MODEL_TIMEOUT')

    service = {
      stream(options: Record<string, unknown>) {
        seenModel = options.model
        return (async function* () {
          yield { type: 'text-delta', text: '该方法有效。' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    }
    const after = await rpc('translate.selection', { text: 'The method works.' }, signal)
    expect(after.ok).toBe(true)
    if (after.ok) {
      expect((after.value as { translation: string }).translation).toBe('该方法有效。')
    }
    expect(seenModel).toBe('late-model')
  })

  it('translates a cold page through the same lazily-mounted llm without any prior chat or summary call', async () => {
    const vault = path.join(root, 'vault')
    const paperId = 'generated-lazy-page-test'
    const paperDir = path.join(vaultPaths(vault).papersDir, paperId)
    await mkdir(paperDir, { recursive: true })
    await writeFile(
      noteFilePath(vault, paperId),
      renderNote({
        id: paperId,
        title: READING_FIXTURE_TITLE,
        authors: ['Ada Lovelace', 'Alan Turing'],
        pdfPath: `Research/Papers/${paperId}/${paperId}.pdf`,
      }),
      'utf8',
    )
    await writeFile(pdfFilePath(vault, paperId), buildFixturePaper())
    let service: DshLlmService | undefined
    let seenModel: unknown
    let seenProvider: unknown
    let calls = 0
    const ctx = {
      get(name: string): unknown {
        if (name !== 'llm') return undefined
        return service
      },
      inject() {},
    }
    const dataRoot = path.join(root, 'data-lazy-page')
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
    const request = {
      id: paperId,
      page: 1,
      extractionVersion: 'inline-extract-v1',
      units: [
        { id: 'p1-c0', text: 'The method works on this page.', kind: 'body' },
        { id: 'p1-c30', text: 'A second paragraph is translated too.', kind: 'body' },
      ],
    }
    const before = await rpc('translate.inline', request, signal)
    expect(before.ok).toBe(false)
    if (!before.ok) expect(before.error.code).toBe('ERR_MODEL_UNAVAILABLE')

    service = {
      stream(options: Record<string, unknown>) {
        calls += 1
        seenModel = options.model
        seenProvider = options.provider
        const messages = options.messages as Array<{ content?: Array<{ text?: string }> }>
        const prompt = messages[0]?.content?.[0]?.text ?? ''
        const ids = [...prompt.matchAll(/\[\[(b\d+)\]\]/g)].map((match) => match[1])
        const result = Object.fromEntries(ids.map((id) => [id, `译文 ${id}`]))
        return (async function* () {
          yield { type: 'text-delta', text: JSON.stringify(result) }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    }
    // No chat/ask/summary preceded this call: the page path itself must resolve llm.
    const after = await rpc('translate.inline', request, signal)
    expect(after.ok).toBe(true)
    if (after.ok) {
      const page = after.value as { units: Array<{ zh: string }> }
      expect(page.units.length).toBe(2)
      expect(page.units.every((unit) => unit.zh.startsWith('译文 '))).toBe(true)
    } else {
      throw new Error(after.error.message)
    }
    expect(calls).toBeGreaterThan(0)
    expect(seenModel).toBe('translation-test-model')
    expect(seenProvider).toBe('deepseek-official')
  })

  it('aborts pending selection and lookup fallback streams when the caller signal cancels', async () => {
    type Seen = { kind: 'selection' | 'lookup'; signal: AbortSignal | undefined }
    const seen: Seen[] = []
    const hangingStream = (kind: Seen['kind']) => (options: Record<string, unknown>) => {
      const signal = options.signal instanceof AbortSignal ? options.signal : undefined
      seen.push({ kind, signal })
      return (async function* () {
        await new Promise<void>((_resolve, reject) => {
          if (signal?.aborted === true) {
            reject(new DOMException('aborted', 'AbortError'))
            return
          }
          signal?.addEventListener(
            'abort',
            () => reject(new DOMException('aborted', 'AbortError')),
            { once: true },
          )
        })
        yield { type: 'text-delta', text: '不应完成。' }
      })()
    }
    let service: DshLlmService | undefined
    const ctx = {
      get(name: string): unknown {
        if (name !== 'llm') return undefined
        return service
      },
      inject() {},
    }
    const gateway = createGateway(ctx, {
      dataRoot: path.join(root, 'data-cancel'),
      vaultPath: path.join(root, 'vault'),
      model: 'late-model',
    })
    service = { stream: hangingStream('selection') }
    const selectionAbort = new AbortController()
    const selection = gateway.translate(
      { text: 'A newly selected passage should be cancelled before any result.' },
      { signal: selectionAbort.signal },
    )
    expect(seen).toHaveLength(1)
    expect(seen[0]?.signal?.aborted).toBe(false)
    selectionAbort.abort()
    await expect(selection).rejects.toMatchObject({
      code: 'ERR_MODEL_TIMEOUT',
      message: '翻译请求已取消',
    })
    expect(seen[0]?.signal?.aborted).toBe(true)

    service = { stream: hangingStream('lookup') }
    const lookupAbort = new AbortController()
    const lookup = gateway.lookup({ term: 'zzzznotaterm' }, { signal: lookupAbort.signal })
    expect(seen).toHaveLength(2)
    expect(seen[1]?.signal?.aborted).toBe(false)
    lookupAbort.abort()
    await expect(lookup).resolves.toBeUndefined()
    expect(seen[1]?.signal?.aborted).toBe(true)
  })
})
