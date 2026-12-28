import { describe, expect, it } from 'vitest'
import {
  completeJson,
  findFirstJsonObject,
  type LlmTextPort,
  parseJsonObject,
  stripCodeFence,
} from '../../src/host/llm/port'

function fakePort(responses: string[]): LlmTextPort & { calls: number } {
  const port = {
    calls: 0,
    async complete() {
      const response = responses[Math.min(port.calls, responses.length - 1)] ?? ''
      port.calls += 1
      return response
    },
  }
  return port
}

describe('JSON extraction', () => {
  it('strips markdown fences', () => {
    expect(stripCodeFence('```json\n{"a":1}\n```')).toBe('{"a":1}')
  })

  it('finds the first balanced object and ignores braces inside strings', () => {
    const text = 'prefix {"a":"}{","b":{"c":1}} suffix'
    expect(findFirstJsonObject(text)).toBe('{"a":"}{","b":{"c":1}}')
  })

  it('returns undefined when there is no object', () => {
    expect(findFirstJsonObject('no json here')).toBeUndefined()
  })

  it('parses fenced JSON with surrounding prose', () => {
    expect(parseJsonObject('结果如下：\n```json\n{"ok":true}\n```\n希望有帮助')).toEqual({
      ok: true,
    })
  })

  it('rejects unparsable JSON with a clear error', () => {
    expect(() => parseJsonObject('```json\n{not valid}\n```')).toThrowError(/JSON/)
  })
})

describe('completeJson', () => {
  it('retries once on malformed output', async () => {
    const port = fakePort(['not json at all', '{"ok":true}'])
    await expect(completeJson(port, { system: 's', user: 'u' })).resolves.toEqual({ ok: true })
    expect(port.calls).toBe(2)
  })

  it('fails after exhausting retries', async () => {
    const port = fakePort(['still not json'])
    await expect(completeJson(port, { system: 's', user: 'u' })).rejects.toMatchObject({
      code: 'ERR_MODEL_RESPONSE_INVALID',
    })
    expect(port.calls).toBe(2)
  })

  it('honours a zero-retry request', async () => {
    const port = fakePort(['bad'])
    await expect(
      completeJson(port, { system: 's', user: 'u' }, { retries: 0 }),
    ).rejects.toMatchObject({ code: 'ERR_MODEL_RESPONSE_INVALID' })
    expect(port.calls).toBe(1)
  })
})
