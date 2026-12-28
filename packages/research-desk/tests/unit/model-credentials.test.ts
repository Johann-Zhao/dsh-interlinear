import { describe, expect, it } from 'vitest'
import {
  type CredentialsServiceLike,
  createModelCredentialManager,
  DEEPSEEK_API_KEY_REF,
  normalizeDeepSeekApiKey,
} from '../../src/host/model-credentials'
import { createRpcHandler } from '../../src/host/rpc'

const fixedNow = new Date('2026-12-28T00:00:00.000Z')
const signal = new AbortController().signal

function fakeCredentials(stored?: string) {
  let value = stored
  const setCalls: string[] = []
  const unsetCalls: string[] = []
  const credentials: CredentialsServiceLike = {
    describe: async () =>
      value === undefined
        ? { configured: false, writable: true }
        : { configured: true, source: 'file', writable: true, masked: 'test-mask-only' },
    set: async (_ref, next) => {
      value = next
      setCalls.push(next)
    },
    unset: async () => {
      value = undefined
      unsetCalls.push(DEEPSEEK_API_KEY_REF)
    },
  }
  return {
    credentials,
    setCalls,
    unsetCalls,
    peek: () => value,
  }
}

function rpcFor(manager: ReturnType<typeof createModelCredentialManager>) {
  return createRpcHandler({
    version: '0.1.0',
    dataRoot: 'C:/Users/test/Documents/ResearchDesk',
    model: 'deepseek-flash',
    now: () => fixedNow,
    modelCredentials: manager,
  })
}

describe('normalizeDeepSeekApiKey', () => {
  it('accepts the common paste shapes without keeping whitespace', () => {
    expect(normalizeDeepSeekApiKey('  unit-test-key-0001  ')).toBe('unit-test-key-0001')
    expect(normalizeDeepSeekApiKey('Bearer unit-test-key-0001')).toBe('unit-test-key-0001')
    expect(normalizeDeepSeekApiKey('"unit-test-key-0001"')).toBe('unit-test-key-0001')
    expect(normalizeDeepSeekApiKey("'unit-test-key-0001'")).toBe('unit-test-key-0001')
  })

  it('rejects empty, non-string and header-unsafe values', () => {
    for (const bad of [
      '',
      '   ',
      null,
      undefined,
      42,
      'unit test key',
      'unit\ntest key',
      'unit\x00test key',
    ]) {
      expect(() => normalizeDeepSeekApiKey(bad)).toThrowError(/密钥|key|粘贴/i)
    }
  })
})

describe('model credential manager', () => {
  it('reports an environment key when no credential store is mounted, without exposing it', async () => {
    const manager = createModelCredentialManager({
      getCredentials: () => undefined,
      model: 'deepseek-flash',
      env: { [DEEPSEEK_API_KEY_REF]: 'unit-test-env' },
    })
    const status = await manager.status()
    expect(status).toEqual({
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      configured: true,
      writable: false,
      canSave: false,
      source: 'env',
    })
    expect(JSON.stringify(status)).not.toContain('unit-test-env')
  })

  it('reports not configured when neither store nor environment has a key', async () => {
    const manager = createModelCredentialManager({
      getCredentials: () => undefined,
      model: 'deepseek-flash',
      env: {},
    })
    expect(await manager.status()).toEqual({
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      configured: false,
      writable: false,
      canSave: false,
    })
  })

  it('saves to DSH credentials and returns only presence metadata afterwards', async () => {
    const fake = fakeCredentials()
    const manager = createModelCredentialManager({
      getCredentials: () => fake.credentials,
      model: 'deepseek-flash',
    })
    expect((await manager.status()).configured).toBe(false)

    const saved = await manager.setApiKey('  Bearer unit-test-key-0001  ')
    expect(fake.setCalls).toEqual(['unit-test-key-0001'])
    expect(fake.peek()).toBe('unit-test-key-0001')
    expect(saved).toEqual({
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      configured: true,
      writable: true,
      canSave: true,
      source: 'file',
    })
    expect(JSON.stringify(saved)).not.toContain('unit-test-key-0001')
    expect(JSON.stringify(saved)).not.toContain('test-mask-only')
  })

  it('removes the saved key and tolerates a missing credential store on clear', async () => {
    const fake = fakeCredentials()
    let credentials: CredentialsServiceLike | undefined = fake.credentials
    const manager = createModelCredentialManager({
      getCredentials: () => credentials,
      model: 'deepseek-flash',
      env: {},
    })
    await manager.setApiKey('unit-test-key-0001')
    const cleared = await manager.clearApiKey()
    expect(fake.unsetCalls).toEqual([DEEPSEEK_API_KEY_REF])
    expect(cleared.configured).toBe(false)

    credentials = undefined
    expect(await manager.clearApiKey()).toMatchObject({ configured: false })
  })

  it('reports the active main provider alongside the DeepSeek key status', async () => {
    const fake = fakeCredentials()
    const manager = createModelCredentialManager({
      getCredentials: () => fake.credentials,
      model: 'deepseek-v4.1-flash',
      activeProvider: 'opencode-go',
    })
    expect(await manager.status()).toEqual({
      provider: 'deepseek-official',
      model: 'deepseek-v4.1-flash',
      activeProvider: 'opencode-go',
      configured: false,
      writable: true,
      canSave: true,
    })
  })
})

describe('model setup RPC', () => {
  it('reports status, saves a key and clears it without echoing the key', async () => {
    const fake = fakeCredentials()
    const manager = createModelCredentialManager({
      getCredentials: () => fake.credentials,
      model: 'deepseek-flash',
    })
    const rpc = rpcFor(manager)

    const before = await rpc('model.status', {}, signal)
    expect(before.ok).toBe(true)
    if (before.ok) expect(before.value).toMatchObject({ configured: false })

    const bad = await rpc('model.setApiKey', { apiKey: 'sk-abc 123' }, signal)
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error.code).toBe('ERR_VALIDATION')
    expect(fake.setCalls).toEqual([])

    const missing = await rpc('model.setApiKey', {}, signal)
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error.code).toBe('ERR_VALIDATION')

    const saved = await rpc('model.setApiKey', { apiKey: 'unit-test-key-0001' }, signal)
    expect(saved.ok).toBe(true)
    if (saved.ok) {
      expect(saved.value).toMatchObject({ configured: true, source: 'file', canSave: true })
      expect(JSON.stringify(saved)).not.toContain('unit-test-key-0001')
    }

    const after = await rpc('model.status', {}, signal)
    expect(after.ok).toBe(true)
    if (after.ok) expect(after.value).toMatchObject({ configured: true, source: 'file' })

    const cleared = await rpc('model.clearApiKey', {}, signal)
    expect(cleared.ok).toBe(true)
    if (cleared.ok) expect(cleared.value).toMatchObject({ configured: false })
    expect(fake.peek()).toBeUndefined()
  })

  it('fails with a clear configuration error when no credential store is available', async () => {
    const manager = createModelCredentialManager({
      getCredentials: () => undefined,
      model: 'deepseek-flash',
      env: {},
    })
    const rpc = rpcFor(manager)
    const saved = await rpc('model.setApiKey', { apiKey: 'unit-test-key-0001' }, signal)
    expect(saved.ok).toBe(false)
    if (!saved.ok) {
      expect(saved.error.code).toBe('ERR_MODEL_CONFIG')
      expect(saved.error.message).toContain('凭据存储')
    }
    const status = await rpc('model.status', {}, signal)
    expect(status.ok).toBe(true)
    if (status.ok) {
      expect(status.value).toMatchObject({ configured: false, canSave: false })
    }
  })
})
