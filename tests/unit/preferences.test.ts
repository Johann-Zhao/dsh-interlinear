import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createPreferencesGateway, parsePreferencesPatch } from '../../src/host/preferences'
import { createRpcHandler } from '../../src/host/rpc'
import { DEFAULT_USER_PREFERENCES, normalizePreferences } from '../../src/shared/preferences'

const tempDirs: string[] = []
const signal = new AbortController().signal

function tempRoot(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'rd-preferences-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('user preferences defaults and validation', () => {
  it('keeps the pre-settings behaviour as defaults', () => {
    expect(DEFAULT_USER_PREFERENCES).toEqual({
      defaultChatMode: 'explain',
      autoResume: true,
      autoBilingual: false,
    })
    expect(normalizePreferences(undefined)).toEqual(DEFAULT_USER_PREFERENCES)
    expect(normalizePreferences({ autoBilingual: 'yes', autoResume: null })).toEqual(
      DEFAULT_USER_PREFERENCES,
    )
  })

  it('accepts valid partial updates only', () => {
    expect(parsePreferencesPatch({ autoBilingual: true })).toEqual({ autoBilingual: true })
    expect(parsePreferencesPatch({ defaultChatMode: 'auto', autoResume: false })).toEqual({
      defaultChatMode: 'auto',
      autoResume: false,
    })
    expect(() => parsePreferencesPatch({})).toThrowError(/没有需要保存/)
    expect(() => parsePreferencesPatch({ defaultChatMode: 'smart' })).toThrowError(/默认回答方式/)
    expect(() => parsePreferencesPatch({ autoResume: 'false' })).toThrowError(/布尔值/)
    expect(() => parsePreferencesPatch({ extra: true })).toThrowError(/未知的偏好设置/)
    expect(() => parsePreferencesPatch(null)).toThrowError(/参数不合法/)
  })
})

describe('preferences gateway', () => {
  it('persists updates in settings.json without dropping vaultPath', async () => {
    const dataRoot = tempRoot()
    writeFileSync(
      path.join(dataRoot, 'settings.json'),
      JSON.stringify({ vaultPath: 'D:/my-vault' }),
      'utf8',
    )
    const gateway = createPreferencesGateway(dataRoot)
    expect(await gateway.get()).toEqual(DEFAULT_USER_PREFERENCES)

    const updated = await gateway.update({ autoBilingual: true, autoResume: false })
    expect(updated).toEqual({
      defaultChatMode: 'explain',
      autoResume: false,
      autoBilingual: true,
    })
    const stored = JSON.parse(readFileSync(path.join(dataRoot, 'settings.json'), 'utf8'))
    expect(stored).toEqual({
      vaultPath: 'D:/my-vault',
      autoResume: false,
      autoBilingual: true,
    })
    expect(await gateway.get()).toEqual(updated)

    await gateway.update({ defaultChatMode: 'evidence' })
    expect(await gateway.get()).toEqual({
      defaultChatMode: 'evidence',
      autoResume: false,
      autoBilingual: true,
    })
  })

  it('serves preferences through the Host RPC surface', async () => {
    const gateway = createPreferencesGateway(tempRoot())
    const rpc = createRpcHandler({
      version: '0.3.0',
      dataRoot: 'C:/Users/test/Documents/ResearchDesk',
      model: 'deepseek-flash',
      now: () => new Date('2026-12-28T00:00:00.000Z'),
      preferences: gateway,
    })
    const initial = await rpc('prefs.get', {}, signal)
    expect(initial).toEqual({ ok: true, value: DEFAULT_USER_PREFERENCES })
    const saved = await rpc('prefs.set', { defaultChatMode: 'evidence' }, signal)
    expect(saved).toEqual({
      ok: true,
      value: { ...DEFAULT_USER_PREFERENCES, defaultChatMode: 'evidence' },
    })
    const invalid = await rpc('prefs.set', { autoResume: 1 }, signal)
    expect(invalid.ok).toBe(false)
    if (!invalid.ok) expect(invalid.error.code).toBe('ERR_VALIDATION')
  })

  it('refuses to overwrite a corrupt settings file', async () => {
    const dataRoot = tempRoot()
    const file = path.join(dataRoot, 'settings.json')
    writeFileSync(file, '{"vaultPath": "D:/keep-me"', 'utf8')
    const gateway = createPreferencesGateway(dataRoot)
    await expect(gateway.update({ autoResume: false })).rejects.toMatchObject({
      code: 'ERR_WRITE_CONFLICT',
    })
    expect(readFileSync(file, 'utf8')).toBe('{"vaultPath": "D:/keep-me"')
  })
})
