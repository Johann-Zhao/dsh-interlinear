import { describe, expect, it, vi } from 'vitest'
import {
  CONNECTION_UNAVAILABLE_MESSAGE,
  createRecoverableConnection,
} from '../../src/client/connection-recovery.js'
import { apply } from '../../src/client/index.js'
import type { ClientConnection } from '../../src/shared/rpc.js'

describe('L01 recoverable client connection adapter', () => {
  it('stays one stable object, fails clearly while unresolved, then forwards to the latest service', async () => {
    let current: ClientConnection | undefined
    let resolverThrows = false
    const first = {
      rpc: { call: vi.fn(async () => ({ ok: true as const, value: 'first' })) },
      isLoopback: true,
    }
    const second = { rpc: { call: vi.fn(async () => ({ ok: true as const, value: 'second' })) } }
    const resolve = vi.fn(() => {
      if (resolverThrows) throw new Error('private resolver error')
      return current
    })
    const connection = createRecoverableConnection(resolve)
    const call = connection.rpc.call
    await expect(call('/research-desk', 'ping', {})).rejects.toThrow(CONNECTION_UNAVAILABLE_MESSAGE)
    expect(connection.isLoopback).toBeUndefined()

    resolverThrows = true
    await expect(call('/research-desk', 'ping', {})).rejects.toThrow(CONNECTION_UNAVAILABLE_MESSAGE)
    resolverThrows = false

    current = first as unknown as ClientConnection
    await expect(call('/research-desk', 'library.query', { limit: 50 })).resolves.toEqual({
      ok: true,
      value: 'first',
    })
    expect(first.rpc.call).toHaveBeenCalledWith('/research-desk', 'library.query', { limit: 50 })
    expect(connection.isLoopback).toBe(true)

    // A newer DSH connection service is picked up without remounting the slot.
    current = second as unknown as ClientConnection
    await expect(call('/research-desk', 'ping', {})).resolves.toEqual({ ok: true, value: 'second' })
    expect(first.rpc.call).toHaveBeenCalledTimes(1)
    expect(second.rpc.call).toHaveBeenCalledWith('/research-desk', 'ping', {})
    expect(connection.isLoopback).toBeUndefined()

    current = undefined
    await expect(call('/research-desk', 'ping', {}, new AbortController().signal)).rejects.toThrow(
      CONNECTION_UNAVAILABLE_MESSAGE,
    )
    expect(resolve).toHaveBeenCalledTimes(8)
  })

  it('forwards signal and returns a rejected call for a malformed service', async () => {
    const signal = new AbortController().signal
    const raw = vi.fn(async () => ({ ok: true as const, value: 'ok' }))
    const connection = createRecoverableConnection(
      () => ({ rpc: { call: raw } }) as unknown as ClientConnection,
      'custom offline',
    )
    await expect(connection.rpc.call('chan', 'ep', { a: 1 }, signal)).resolves.toEqual({
      ok: true,
      value: 'ok',
    })
    expect(raw).toHaveBeenCalledWith('chan', 'ep', { a: 1 }, signal)
    const malformed = createRecoverableConnection(
      () => ({ rpc: {} }) as unknown as ClientConnection,
      'custom offline',
    )
    await expect(malformed.rpc.call('chan', 'ep')).rejects.toThrow('custom offline')
  })

  it('apply injects one stable adapter even when connection is unavailable at registration', async () => {
    let current: ClientConnection | undefined
    let mainInject: (() => Record<string, unknown>) | undefined
    const stop = vi.fn()
    const slots = {
      inject: (_owner: string, register: () => unknown) => {
        register()
        return stop
      },
      register: (
        options: { name: string; inject?: () => Record<string, unknown> },
        _component: unknown,
      ) => {
        if (options.name === 'main') mainInject = options.inject
        return vi.fn()
      },
    }
    const ctx = {
      get: (name: string) => {
        if (name === 'slots') return slots
        if (name === 'connection') return current
        return undefined
      },
    }
    apply(ctx as unknown as Parameters<typeof apply>[0])
    expect(mainInject).toBeDefined()
    const first = mainInject?.().connection as ClientConnection | undefined
    expect(first).toBeDefined()
    expect(typeof first?.rpc.call).toBe('function')
    await expect(first?.rpc.call('chan', 'ping', {})).rejects.toThrow('bridge.unavailable')

    const raw = { rpc: { call: vi.fn(async () => ({ ok: true as const, value: 7 })) } }
    current = raw as unknown as ClientConnection
    const second = mainInject?.().connection as ClientConnection | undefined
    expect(second).toBe(first)
    await expect(second?.rpc.call('chan', 'library.query', { limit: 50 })).resolves.toEqual({
      ok: true,
      value: 7,
    })
    expect(raw.rpc.call).toHaveBeenCalledWith('chan', 'library.query', { limit: 50 })
  })
})
