import { describe, expect, it } from 'vitest'
import { resolveHostConfig } from '../../src/host/config'
import { createRpcHandler } from '../../src/host/rpc'

const fixedNow = new Date('2026-10-20T04:00:00.000Z')

function handler(overrides: Partial<Parameters<typeof createRpcHandler>[0]> = {}) {
  return createRpcHandler({
    version: '0.1.0',
    dataRoot: 'C:/Users/test/Documents/ResearchDesk',
    model: 'deepseek-flash',
    now: () => fixedNow,
    ...overrides,
  })
}

describe('host rpc', () => {
  it('answers ping with version, data root and host time', async () => {
    const result = await handler()('ping', {}, new AbortController().signal)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value).toEqual({
        ok: true,
        version: '0.1.0',
        dataRoot: 'C:/Users/test/Documents/ResearchDesk',
        time: fixedNow.toISOString(),
      })
    }
  })

  it('answers settings.get', async () => {
    const result = await handler()('settings.get', {}, new AbortController().signal)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value).toEqual({
        dataRoot: 'C:/Users/test/Documents/ResearchDesk',
        model: 'deepseek-flash',
      })
    }
  })

  it('returns an empty library until the store lands', async () => {
    const result = await handler()('library.list', {}, new AbortController().signal)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.value).toEqual([])
  })

  it('rejects unknown endpoints with ERR_NOT_FOUND', async () => {
    const result = await handler()('nope', {}, new AbortController().signal)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('ERR_NOT_FOUND')
  })

  it('turns thrown errors into ERR_INTERNAL failures', async () => {
    const result = await handler({
      listPapers: async () => {
        throw new Error('disk on fire')
      },
    })('library.list', {}, new AbortController().signal)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.code).toBe('ERR_INTERNAL')
      expect(result.error.message).toBe('disk on fire')
    }
  })
})

describe('host config', () => {
  it('uses the row config when provided', () => {
    const resolved = resolveHostConfig({ dataRoot: ' D:/papers ', model: 'deepseek-v4-pro' })
    expect(resolved.dataRoot).toBe('D:/papers')
    expect(resolved.model).toBe('deepseek-v4-pro')
  })

  it('falls back to defaults', () => {
    const resolved = resolveHostConfig(undefined)
    expect(resolved.dataRoot.endsWith('ResearchDesk')).toBe(true)
    expect(resolved.model).toBe('deepseek-flash')
  })
})
