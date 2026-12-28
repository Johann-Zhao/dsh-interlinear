import { describe, expect, it } from 'vitest'
import {
  collectText,
  createDshLlmPort,
  type DshLlmService,
  MODEL_AUTH_ERROR_MESSAGE,
  MODEL_CANCELLED_ERROR_MESSAGE,
  MODEL_CONFIG_ERROR_MESSAGE,
  MODEL_RETRYABLE_ERROR_MESSAGE,
} from '../../src/host/llm/dsh-adapter'

function chunks(...items: Array<Record<string, unknown>>): AsyncIterable<Record<string, unknown>> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const item of items) yield item
    },
  }
}

async function rejectedValue(promise: Promise<unknown>): Promise<unknown> {
  let settled = false
  let caught: unknown
  try {
    await promise
    settled = true
  } catch (error) {
    caught = error
  }
  expect(settled).toBe(false)
  return caught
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

  it('maps an unknown error finish to a safe retryable timeout without leaking provider text', async () => {
    const error = await rejectedValue(
      collectText(
        chunks(
          { type: 'text-delta', text: '半截不应泄露' },
          {
            type: 'finish',
            reason: {
              kind: 'error',
              failure: { message: 'rate limited sk-live-secret alice@example.com' },
            },
          },
        ),
      ),
    )
    expect(error).toMatchObject({
      code: 'ERR_MODEL_TIMEOUT',
      message: MODEL_RETRYABLE_ERROR_MESSAGE,
    })
    const serialized = JSON.stringify(error)
    expect(serialized).not.toContain('rate limited')
    expect(serialized).not.toContain('sk-live-secret')
    expect(serialized).not.toContain('alice@example.com')
    expect(serialized).not.toContain('半截')
    const second = await rejectedValue(
      collectText(
        chunks({
          type: 'finish',
          reason: { kind: 'error', failure: { message: 'rate limited sk-live-secret' } },
        }),
      ),
    )
    expect(second).toMatchObject({
      code: 'ERR_MODEL_TIMEOUT',
      message: MODEL_RETRYABLE_ERROR_MESSAGE,
    })
  })

  it('treats aborted streams as retryable timeout failures with a safe message', async () => {
    await expect(
      collectText(
        chunks({
          type: 'finish',
          reason: {
            kind: 'aborted',
            failure: { message: 'user stop sk-live-secret alice@example.com' },
          },
        }),
      ),
    ).rejects.toMatchObject({
      code: 'ERR_MODEL_TIMEOUT',
      message: MODEL_CANCELLED_ERROR_MESSAGE,
    })
  })
})

describe('provider auth/config error classification', () => {
  const secrets = ['sk-live-secret', 'alice@example.com', 'DEEPSEEK_API_KEY', 'raw provider body']

  function assertSafe(error: unknown, code: string, message: string): void {
    expect(error).toMatchObject({ code, message })
    const serialized = JSON.stringify(error)
    for (const secret of secrets) expect(serialized).not.toContain(secret)
  }

  it.each([
    {
      label: 'DSH invalid credential object',
      make: () => ({
        code: 'INVALID_CREDENTIAL',
        message: 'INVALID_CREDENTIAL: bad key sk-live-secret for alice@example.com',
      }),
      code: 'ERR_MODEL_AUTH',
      message: MODEL_AUTH_ERROR_MESSAGE,
    },
    {
      label: 'missing credential Error',
      make: () =>
        Object.assign(new Error('MISSING_CREDENTIAL for alice@example.com'), {
          code: 'MISSING_CREDENTIAL',
        }),
      code: 'ERR_MODEL_CONFIG',
      message: MODEL_CONFIG_ERROR_MESSAGE,
    },
    {
      label: 'invalid API key Error',
      make: () =>
        Object.assign(new Error('INVALID_API_KEY raw provider body'), { code: 'INVALID_API_KEY' }),
      code: 'ERR_MODEL_AUTH',
      message: MODEL_AUTH_ERROR_MESSAGE,
    },
    {
      label: 'AUTH code',
      make: () => ({ code: 'AUTH', message: 'authentication failed raw provider body' }),
      code: 'ERR_MODEL_AUTH',
      message: MODEL_AUTH_ERROR_MESSAGE,
    },
    {
      label: 'FORBIDDEN code',
      make: () => ({ code: 'FORBIDDEN', message: 'account alice@example.com forbidden' }),
      code: 'ERR_MODEL_AUTH',
      message: MODEL_AUTH_ERROR_MESSAGE,
    },
    {
      label: 'UNAUTHORIZED code',
      make: () => ({ code: 'UNAUTHORIZED', message: 'UNAUTHORIZED sk-live-secret' }),
      code: 'ERR_MODEL_AUTH',
      message: MODEL_AUTH_ERROR_MESSAGE,
    },
    {
      label: 'ordinary Error with invalid API key message',
      make: () =>
        new Error(
          '401 Unauthorized: Incorrect API key provided: sk-live-secret for alice@example.com',
        ),
      code: 'ERR_MODEL_AUTH',
      message: MODEL_AUTH_ERROR_MESSAGE,
    },
    {
      label: 'ordinary Error with missing configuration message',
      make: () =>
        new Error(
          'Provider not configured: missing DEEPSEEK_API_KEY sk-live-secret for alice@example.com',
        ),
      code: 'ERR_MODEL_CONFIG',
      message: MODEL_CONFIG_ERROR_MESSAGE,
    },
    {
      label: 'HTTP 401 status',
      make: () => ({ status: 401, message: 'raw provider body alice@example.com' }),
      code: 'ERR_MODEL_AUTH',
      message: MODEL_AUTH_ERROR_MESSAGE,
    },
    {
      label: 'nested cause missing API key',
      make: () =>
        Object.assign(new Error('provider failed raw provider body'), {
          cause: { code: 'MISSING_API_KEY', message: 'DEEPSEEK_API_KEY sk-live-secret' },
        }),
      code: 'ERR_MODEL_CONFIG',
      message: MODEL_CONFIG_ERROR_MESSAGE,
    },
    {
      label: 'plain network timeout remains retryable',
      make: () =>
        Object.assign(new Error('socket timed out sk-live-secret alice@example.com'), {
          code: 'ETIMEDOUT',
        }),
      code: 'ERR_MODEL_TIMEOUT',
      message: MODEL_RETRYABLE_ERROR_MESSAGE,
    },
    {
      label: 'unknown rate limit remains retryable',
      make: () => new Error('rate limited raw provider body sk-live-secret'),
      code: 'ERR_MODEL_TIMEOUT',
      message: MODEL_RETRYABLE_ERROR_MESSAGE,
    },
  ])('classifies thrown $label without leaking raw provider details', async (sample) => {
    const llm: DshLlmService = {
      stream() {
        throw sample.make()
      },
    }
    const port = createDshLlmPort({ llm, provider: 'deepseek-official', model: 'deepseek-flash' })
    assertSafe(
      await rejectedValue(port.complete({ system: 's', user: 'u' })),
      sample.code,
      sample.message,
    )
    // Also cover a stream that throws asynchronously after it was created.
    const asyncLlm: DshLlmService = {
      stream() {
        return {
          async *[Symbol.asyncIterator]() {
            yield { type: 'text-delta', text: 'partial output' }
            await Promise.resolve()
            throw sample.make()
          },
        }
      },
    }
    const asyncPort = createDshLlmPort({
      llm: asyncLlm,
      provider: 'deepseek-official',
      model: 'deepseek-flash',
    })
    assertSafe(
      await rejectedValue(asyncPort.complete({ system: 's', user: 'u' })),
      sample.code,
      sample.message,
    )
  })

  it.each([
    {
      label: 'auth credential failure',
      failure: {
        code: 'INVALID_CREDENTIAL',
        message: 'INVALID_CREDENTIAL sk-live-secret alice@example.com',
      },
      code: 'ERR_MODEL_AUTH',
      message: MODEL_AUTH_ERROR_MESSAGE,
    },
    {
      label: 'missing credential config failure',
      failure: {
        code: 'MISSING_CREDENTIAL',
        message: 'missing credential DEEPSEEK_API_KEY for alice@example.com',
      },
      code: 'ERR_MODEL_CONFIG',
      message: MODEL_CONFIG_ERROR_MESSAGE,
    },
    {
      label: 'auth failure by status and message',
      failure: { status: 403, message: 'Forbidden raw provider body sk-live-secret' },
      code: 'ERR_MODEL_AUTH',
      message: MODEL_AUTH_ERROR_MESSAGE,
    },
    {
      label: 'missing API key plain message',
      failure: { message: 'Missing API key DEEPSEEK_API_KEY for alice@example.com' },
      code: 'ERR_MODEL_CONFIG',
      message: MODEL_CONFIG_ERROR_MESSAGE,
    },
    {
      label: 'plain failure text auth',
      failure: 'Invalid API key sk-live-secret',
      code: 'ERR_MODEL_AUTH',
      message: MODEL_AUTH_ERROR_MESSAGE,
    },
    {
      label: 'nested failure cause config',
      failure: {
        message: 'upstream failed raw provider body',
        cause: { code: 'MISSING_API_KEY', message: 'DEEPSEEK_API_KEY' },
      },
      code: 'ERR_MODEL_CONFIG',
      message: MODEL_CONFIG_ERROR_MESSAGE,
    },
    {
      label: 'unknown failure stays retryable',
      failure: { message: 'upstream unavailable raw provider body sk-live-secret' },
      code: 'ERR_MODEL_TIMEOUT',
      message: MODEL_RETRYABLE_ERROR_MESSAGE,
    },
  ])('classifies finish error with $label without leaking raw details', async (sample) => {
    const error = await rejectedValue(
      collectText(
        chunks(
          { type: 'text-delta', text: 'partial secret output' },
          { type: 'finish', reason: { kind: 'error', failure: sample.failure } },
        ),
      ),
    )
    assertSafe(error, sample.code, sample.message)
    expect(JSON.stringify(error)).not.toContain('partial secret output')
  })

  it('maps an async stream throw with an auth error object and keeps unknown network errors retryable', async () => {
    const authStream = {
      async *[Symbol.asyncIterator]() {
        yield { type: 'text-delta', text: 'partial' }
        throw { code: 'INVALID_CREDENTIAL', message: 'INVALID_CREDENTIAL sk-live-secret' }
      },
    }
    assertSafe(
      await rejectedValue(collectText(authStream)),
      'ERR_MODEL_AUTH',
      MODEL_AUTH_ERROR_MESSAGE,
    )
    const networkStream = {
      async *[Symbol.asyncIterator]() {
        yield { type: 'text-delta', text: 'partial output' }
        throw Object.assign(new Error('socket hang up sk-live-secret'), { code: 'ECONNRESET' })
      },
    }
    assertSafe(
      await rejectedValue(collectText(networkStream)),
      'ERR_MODEL_TIMEOUT',
      MODEL_RETRYABLE_ERROR_MESSAGE,
    )
  })

  it('does not re-wrap an existing safe AppError and forwards the caller signal to llm.stream', async () => {
    let seenSignal: AbortSignal | undefined
    const llm: DshLlmService = {
      stream(options) {
        seenSignal = options.signal as AbortSignal | undefined
        return chunks({ type: 'finish', reason: { kind: 'stop' } })
      },
    }
    const controller = new AbortController()
    const port = createDshLlmPort({ llm, provider: 'deepseek-official', model: 'deepseek-flash' })
    expect(
      await rejectedValue(port.complete({ system: 's', user: 'u' }, controller.signal)),
    ).toMatchObject({ code: 'ERR_MODEL_RESPONSE_INVALID', message: '模型返回为空' })
    expect(seenSignal).toBe(controller.signal)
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

  it('forwards provider routes and reasoning efforts, omitting an empty effort', async () => {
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
    const port = createDshLlmPort({ llm, provider: 'deepseek-official', model: 'deepseek-flash' })
    await port.complete({ system: 's', user: 'u', reasoningEffort: '' })
    expect(seen[0]).not.toHaveProperty('reasoningEffort')

    await port.complete({
      system: 's',
      user: 'u',
      provider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      reasoningEffort: 'xhigh',
    })
    expect(seen[1]).toMatchObject({
      provider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      reasoningEffort: 'xhigh',
    })

    const withDefault = createDshLlmPort({
      llm,
      provider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      reasoningEffort: 'max',
    })
    await withDefault.complete({ system: 's', user: 'u' })
    expect(seen[2]).toMatchObject({
      provider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      reasoningEffort: 'max',
    })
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

  it('forwards a session affinity id for providers that route by session', async () => {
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
    const port = createDshLlmPort({
      llm,
      provider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      reasoningEffort: 'max',
      sessionId: 'session-default',
    })
    await port.complete({ system: 's', user: 'u' })
    expect(seen[0]).toMatchObject({
      provider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      reasoningEffort: 'max',
      sessionId: 'session-default',
    })
    await port.complete({ system: 's', user: 'u', sessionId: 'session-request' })
    expect(seen[1]?.sessionId).toBe('session-request')

    const plain = createDshLlmPort({ llm, provider: 'deepseek-official', model: 'deepseek-flash' })
    await plain.complete({ system: 's', user: 'u' })
    expect(seen[2]).not.toHaveProperty('sessionId')
  })
})
