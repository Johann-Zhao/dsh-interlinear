import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createGateway } from '../../src/host/index'
import {
  type DshLlmService,
  MODEL_AUTH_ERROR_MESSAGE,
  MODEL_CONFIG_ERROR_MESSAGE,
} from '../../src/host/llm/dsh-adapter'
import type { LlmTextPort } from '../../src/host/llm/port'
import { lookupTerm } from '../../src/host/lookup/dictionary'
import { createRpcHandler } from '../../src/host/rpc'
import {
  repairInlineTranslation,
  translateInlineAttempt,
  translateInlineUnits,
} from '../../src/host/translate/inline'
import { noteFilePath, pdfFilePath, vaultPaths } from '../../src/host/vault/config'
import { renderNote } from '../../src/host/vault/note'
import { appError } from '../../src/shared/errors'
import { buildFixturePaper, READING_FIXTURE_TITLE } from '../helpers/generated-paper'

const roots: string[] = []
async function tempRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'rd-provider-errors-'))
  roots.push(root)
  return root
}
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

describe('provider auth/config codes through staged inline translation', () => {
  it('keeps ERR_MODEL_AUTH on a failed first pass and does not retry legacy translateInline', async () => {
    const root = await tempRoot()
    const context = { id: 'provider-auth-inline', title: 'Provider Auth Inline' }
    let calls = 0
    const llm: LlmTextPort = {
      async complete() {
        calls += 1
        throw appError('ERR_MODEL_AUTH', MODEL_AUTH_ERROR_MESSAGE)
      },
    }
    const units = [
      { id: 'good', text: 'The method works.', kind: 'body' as const },
      { id: 'bad', text: 'Accuracy reaches 95.4% in 2026.', kind: 'body' as const },
    ]
    const goodUnit = units[0]
    if (goodUnit === undefined) throw new Error('missing unit fixture')
    await expect(
      translateInlineAttempt(root, context, 1, units, { llm, timeoutMs: 1000 }),
    ).rejects.toMatchObject({ code: 'ERR_MODEL_AUTH', message: MODEL_AUTH_ERROR_MESSAGE })
    expect(calls).toBe(1)
    await expect(
      translateInlineUnits(root, context, 2, [goodUnit], { llm, timeoutMs: 1000 }),
    ).rejects.toMatchObject({ code: 'ERR_MODEL_AUTH', message: MODEL_AUTH_ERROR_MESSAGE })
    // Only one call for the legacy attempt: auth failure is not retried.
    expect(calls).toBe(2)
  })

  it('keeps ERR_MODEL_CONFIG and ERR_MODEL_AUTH in repair summaries without leaking raw text', async () => {
    const root = await tempRoot()
    const context = { id: 'provider-repair-inline', title: 'Provider Auth Repair' }
    let calls = 0
    const llm: LlmTextPort = {
      async complete() {
        calls += 1
        if (calls === 1) {
          return JSON.stringify({ b1: '该方法有效。', b2: '准确率明显提高。' })
        }
        throw appError('ERR_MODEL_AUTH', MODEL_AUTH_ERROR_MESSAGE)
      },
    }
    const units = [
      { id: 'good', text: 'The method works.', kind: 'body' as const },
      { id: 'bad', text: 'Accuracy reaches 95.4% in 2026.', kind: 'body' as const },
    ]
    const attempt = await translateInlineAttempt(root, context, 1, units, {
      llm,
      timeoutMs: 1000,
    })
    expect(attempt.repairToken).toBeDefined()
    const token = attempt.repairToken
    if (token === undefined) throw new Error('expected repair token')
    const repaired = await repairInlineTranslation(token, {
      vaultRoot: root,
      id: context.id,
      page: 1,
    })
    expect(repaired.error).toMatchObject({ code: 'ERR_MODEL_AUTH' })
    expect(repaired.error?.message).toContain('鉴权失败')
    expect(JSON.stringify(repaired)).not.toContain('sk-live-secret')
    expect(repaired.missingIds).toEqual(['bad'])
    expect(repaired.units).toEqual([])
    expect(calls).toBe(2)

    const configContext = { id: 'provider-repair-config', title: 'Provider Config Repair' }
    let configCalls = 0
    const configLlm: LlmTextPort = {
      async complete() {
        configCalls += 1
        if (configCalls === 1) {
          return JSON.stringify({ b1: '该方法有效。', b2: '准确率明显提高。' })
        }
        throw appError('ERR_MODEL_CONFIG', MODEL_CONFIG_ERROR_MESSAGE)
      },
    }
    const configAttempt = await translateInlineAttempt(root, configContext, 1, units, {
      llm: configLlm,
      timeoutMs: 1000,
    })
    const configToken = configAttempt.repairToken
    if (configToken === undefined) throw new Error('expected config repair token')
    const configRepaired = await repairInlineTranslation(configToken, {
      vaultRoot: root,
      id: configContext.id,
      page: 1,
    })
    expect(configRepaired.error).toMatchObject({ code: 'ERR_MODEL_CONFIG' })
    expect(configRepaired.error?.message).toContain('配置有误')
  })
})

describe('lookupTerm model auth/config propagation', () => {
  it('rethrows auth/config AppErrors while generic model failures still return undefined', async () => {
    await expect(
      lookupTerm('zzzznotaterm', {
        domain: [],
        model: async () => {
          throw appError('ERR_MODEL_AUTH', MODEL_AUTH_ERROR_MESSAGE)
        },
      }),
    ).rejects.toMatchObject({ code: 'ERR_MODEL_AUTH' })
    await expect(
      lookupTerm('zzzznotaterm', {
        domain: [],
        model: async () => {
          throw appError('ERR_MODEL_CONFIG', MODEL_CONFIG_ERROR_MESSAGE)
        },
      }),
    ).rejects.toMatchObject({ code: 'ERR_MODEL_CONFIG' })
    await expect(
      lookupTerm('zzzznotaterm', {
        domain: [],
        model: async () => {
          throw new Error('plain timeout')
        },
      }),
    ).resolves.toBeUndefined()
  })
})

describe('Host RPC returns safe provider codes to clients', () => {
  it('propagates a DSH auth error through selection, inline, lookup, chat.ask and chat.poll', async () => {
    const root = await tempRoot()
    const vault = path.join(root, 'vault')
    const paperId = 'generated-provider-error-rpc'
    await mkdir(vault, { recursive: true })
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
    const dataRoot = path.join(root, 'data')
    let mode: 'throw-auth' | 'finish-auth' = 'throw-auth'
    let streamCalls = 0
    const rawSecret = 'sk-live-secret alice@example.com'
    const service: DshLlmService = {
      stream() {
        streamCalls += 1
        if (mode === 'throw-auth') {
          throw {
            code: 'INVALID_API_KEY',
            message: `INVALID_API_KEY: bad key ${rawSecret} raw provider body`,
          }
        }
        return (async function* () {
          yield { type: 'text-delta', text: '不应保存的草稿' }
          yield {
            type: 'finish',
            reason: {
              kind: 'error',
              failure: { code: 'INVALID_CREDENTIAL', message: `INVALID_CREDENTIAL ${rawSecret}` },
            },
          }
        })()
      },
    }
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
    const signal = new AbortController().signal
    const assertSafeFailure = (outcome: Awaited<ReturnType<typeof rpc>>): void => {
      expect(outcome.ok).toBe(false)
      if (outcome.ok) return
      expect(outcome.error.code).toBe('ERR_MODEL_AUTH')
      expect(outcome.error.message).toBe(MODEL_AUTH_ERROR_MESSAGE)
      const serialized = JSON.stringify(outcome)
      expect(serialized).not.toContain('sk-live-secret')
      expect(serialized).not.toContain('alice@example.com')
      expect(serialized).not.toContain('raw provider body')
    }

    assertSafeFailure(await rpc('translate.selection', { text: 'The method works.' }, signal))
    assertSafeFailure(await rpc('lookup.term', { term: 'zzzznotaterm' }, signal))
    assertSafeFailure(
      await rpc(
        'chat.ask',
        { id: paperId, question: 'What is the method?', mode: 'explain' },
        signal,
      ),
    )

    streamCalls = 0
    const inline = await rpc(
      'translate.inline',
      {
        id: paperId,
        page: 1,
        extractionVersion: 'inline-extract-v1',
        units: [{ id: 'p1-c0', text: 'The method works on this page.', kind: 'body' }],
      },
      signal,
    )
    assertSafeFailure(inline)
    // One brief attempt followed by one translation attempt: the legacy path
    // must not retry an auth failure.
    expect(streamCalls).toBe(2)

    mode = 'finish-auth'
    const started = await rpc(
      'chat.start',
      { id: paperId, question: 'Explain.', mode: 'explain' },
      signal,
    )
    expect(started.ok).toBe(true)
    if (!started.ok) return
    const jobId = (started.value as { jobId: string }).jobId
    let status: { done: boolean; error?: string; errorCode?: string } | undefined
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const polled = await rpc('chat.poll', { jobId }, signal)
      expect(polled.ok).toBe(true)
      if (!polled.ok) break
      status = polled.value as { done: boolean; error?: string; errorCode?: string }
      if (status.done) break
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(status?.done).toBe(true)
    expect(status?.errorCode).toBe('ERR_MODEL_AUTH')
    expect(status?.error).toBe(MODEL_AUTH_ERROR_MESSAGE)
    expect(JSON.stringify(status)).not.toContain('sk-live-secret')
    expect(JSON.stringify(status)).not.toContain('alice@example.com')
  }, 10_000)
})
