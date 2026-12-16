import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createGateway } from '../../src/host/index'
import type { DshLlmService } from '../../src/host/llm/dsh-adapter'
import { createRpcHandler } from '../../src/host/rpc'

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
})
