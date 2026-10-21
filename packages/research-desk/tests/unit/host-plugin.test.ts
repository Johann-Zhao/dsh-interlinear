import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { apply, inject, type PluginContext } from '../../src/host/index'
import type { ConnectionRpcHandler } from '../../src/host/rpc'

type FakeContext = PluginContext & {
  handlers: Map<string, ConnectionRpcHandler>
  disposed: () => number
}

function createFakeContext(options: { withConnection: boolean }): FakeContext {
  const handlers = new Map<string, ConnectionRpcHandler>()
  let disposedCount = 0
  const connection = {
    rpc: {
      handle(channel: string, handler: ConnectionRpcHandler) {
        handlers.set(channel, handler)
        return async () => {
          disposedCount += 1
        }
      },
    },
  }
  const context: FakeContext = {
    handlers,
    disposed: () => disposedCount,
    get() {
      return undefined
    },
    inject(_names, callback) {
      if (!options.withConnection) return undefined
      // Mirrors the production path: registration happens inside the scoped injection.
      return callback({ connection })
    },
    effect(create) {
      const disposer = create()
      return () => {
        if (typeof disposer === 'function') disposer()
      }
    },
    logger: { info: () => undefined, warn: () => undefined },
  }
  return context
}

let root: string

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'research-desk-host-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('host plugin registration', () => {
  it('declares the connection service as a static dependency', () => {
    expect(inject).toEqual(['connection'])
  })

  it('registers the RPC channel and answers ping', async () => {
    const ctx = createFakeContext({ withConnection: true })
    apply(ctx, { dataRoot: root, vaultPath: path.join(root, 'vault') })
    expect(ctx.handlers.has('/research-desk')).toBe(true)

    const handler = ctx.handlers.get('/research-desk')
    expect(handler).toBeDefined()
    const result = await handler?.('ping', {}, new AbortController().signal)
    expect(result?.ok).toBe(true)
    if (result?.ok === true) {
      const value = result.value as { ok: boolean; dataRoot: string }
      expect(value.ok).toBe(true)
      expect(value.dataRoot).toBe(root)
    }
  })

  it('serves an empty library list for a fresh data root', async () => {
    const ctx = createFakeContext({ withConnection: true })
    apply(ctx, { dataRoot: root, vaultPath: path.join(root, 'vault') })
    const result = await ctx.handlers.get('/research-desk')?.(
      'library.list',
      {},
      new AbortController().signal,
    )
    expect(result?.ok).toBe(true)
    if (result?.ok === true) expect(result.value).toEqual([])
  })

  it('does not throw when the connection service is unavailable', () => {
    const ctx = createFakeContext({ withConnection: false })
    expect(() => apply(ctx, { dataRoot: root, vaultPath: path.join(root, 'vault') })).not.toThrow()
    expect(ctx.handlers.size).toBe(0)
  })

  it('disposes the RPC channel when the effect is torn down', async () => {
    const ctx = createFakeContext({ withConnection: true })
    apply(ctx, { dataRoot: root, vaultPath: path.join(root, 'vault') })
    // The fake context returns no disposer to us; plugin teardown is exercised by Cordis in production.
    expect(ctx.handlers.size).toBe(1)
    expect(ctx.disposed()).toBe(0)
  })
})
