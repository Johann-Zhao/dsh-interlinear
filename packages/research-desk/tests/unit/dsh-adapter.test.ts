import { describe, expect, it } from 'vitest'
import { collectText, createDshLlmPort, type DshLlmService } from '../../src/host/llm/dsh-adapter'

function chunks(...items: Array<Record<string, unknown>>): AsyncIterable<Record<string, unknown>> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const item of items) yield item
    },
  }
}

describe('collectText', () => {
  it('accumulates text deltas and ignores reasoning', async () => {
    const text = await collectText(
      chunks(
        { type: 'reasoning-delta', text: 'thinking...' },
        { type: 'text-delta', text: '你好' },
        { type: 'text-delta', text: '，世界' },
        { type: 'finish', reason: { kind: 'stop' } },
      ),
    )
    expect(text).toBe('你好，世界')
  })

  it('throws a timeout error on an error finish', async () => {
    await expect(
      collectText(
        chunks({ type: 'finish', reason: { kind: 'error', failure: { message: 'rate limited' } } }),
      ),
    ).rejects.toMatchObject({
      code: 'ERR_MODEL_TIMEOUT',
      message: expect.stringContaining('rate limited'),
    })
  })

  it('treats aborted streams as failures', async () => {
    await expect(
      collectText(
        chunks({ type: 'finish', reason: { kind: 'aborted', failure: { message: 'user stop' } } }),
      ),
    ).rejects.toMatchObject({ code: 'ERR_MODEL_TIMEOUT' })
  })
})

describe('createDshLlmPort', () => {
  it('forwards provider, model, system and user text to the DSH llm service', async () => {
    const seen: Array<Record<string, unknown>> = []
    const llm: DshLlmService = {
      stream(options) {
        seen.push(options)
        return chunks(
          { type: 'text-delta', text: '{"ok":true}' },
          { type: 'finish', reason: { kind: 'stop' } },
        )
      },
    }
    const port = createDshLlmPort({ llm, provider: 'deepseek-official', model: 'deepseek-flash' })
    const text = await port.complete({ system: 'sys', user: 'ping', temperature: 0.2 })

    expect(text).toBe('{"ok":true}')
    expect(seen[0]).toMatchObject({
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      system: 'sys',
      temperature: 0.2,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'ping' }] }],
    })
  })

  it('lets a request override the model', async () => {
    const seen: Array<Record<string, unknown>> = []
    const llm: DshLlmService = {
      stream(options) {
        seen.push(options)
        return chunks(
          { type: 'text-delta', text: 'x' },
          { type: 'finish', reason: { kind: 'stop' } },
        )
      },
    }
    const port = createDshLlmPort({ llm, provider: 'p', model: 'default' })
    await port.complete({ system: 's', user: 'u', model: 'custom' })
    expect(seen[0]?.model).toBe('custom')
  })

  it('rejects an empty model response', async () => {
    const llm: DshLlmService = {
      stream() {
        return chunks({ type: 'finish', reason: { kind: 'stop' } })
      },
    }
    const port = createDshLlmPort({ llm, provider: 'p', model: 'm' })
    await expect(port.complete({ system: 's', user: 'u' })).rejects.toMatchObject({
      code: 'ERR_MODEL_RESPONSE_INVALID',
    })
  })
})
