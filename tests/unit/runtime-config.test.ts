import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createRpcHandler } from '../../src/host/rpc'
import {
  applyRuntimeConfigPatch,
  type ConfigEditorLike,
  createRuntimeConfigGateway,
  parseRuntimeConfigPatch,
} from '../../src/host/runtime-config'
import type { RuntimeConfigSnapshot } from '../../src/shared/runtime-config'

const tempDirs: string[] = []
const signal = new AbortController().signal

function tempRoot(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'rd-runtime-config-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('runtime configuration patch validation', () => {
  it('normalizes model ids and supports resetting them to defaults', () => {
    expect(parseRuntimeConfigPatch({ model: ' deepseek-flash ' })).toEqual({
      model: 'deepseek-flash',
    })
    expect(parseRuntimeConfigPatch({ model: 'deepseek-v4-pro', translationModel: '' })).toEqual({
      model: 'deepseek-v4-pro',
      translationModel: null,
    })
    expect(parseRuntimeConfigPatch({ model: null })).toEqual({ model: null })
    expect(() => parseRuntimeConfigPatch({ model: 'bad model' })).toThrowError(/主模型/)
    expect(() => parseRuntimeConfigPatch({ translationModel: 'a\nb' })).toThrowError(/翻译模型/)
  })

  it('accepts only existing absolute vault directories', () => {
    const dir = tempRoot()
    expect(parseRuntimeConfigPatch({ vaultPath: dir })).toEqual({ vaultPath: path.resolve(dir) })
    expect(parseRuntimeConfigPatch({ vaultPath: '' })).toEqual({ vaultPath: null })
    expect(() => parseRuntimeConfigPatch({ vaultPath: 'relative/vault' })).toThrowError(/绝对路径/)
    expect(() => parseRuntimeConfigPatch({ vaultPath: path.join(dir, 'missing') })).toThrowError(
      /不存在/,
    )
  })

  it('rejects unknown keys and empty patches', () => {
    expect(() => parseRuntimeConfigPatch({ dataRoot: '/tmp/x' })).toThrowError(/未知的配置项/)
    expect(() => parseRuntimeConfigPatch({})).toThrowError(/没有需要保存/)
    expect(() => parseRuntimeConfigPatch(null)).toThrowError(/参数不合法/)
  })

  it('deletes cleared keys and preserves unrelated keys when applied', () => {
    const current = {
      vaultPath: 'D:/vault',
      model: 'deepseek-v4-pro',
      translationModel: 'deepseek-flash',
      dataRoot: 'D:/data',
    }
    expect(applyRuntimeConfigPatch(current, { model: null, vaultPath: 'D:/next' })).toEqual({
      vaultPath: 'D:/next',
      translationModel: 'deepseek-flash',
      dataRoot: 'D:/data',
    })
    expect(current.model).toBe('deepseek-v4-pro')
  })
})

describe('runtime configuration gateway and RPC', () => {
  function manager(options: { withEditor?: boolean; failEdit?: boolean } = {}) {
    const edits: Array<{ before: Record<string, unknown>; after: Record<string, unknown> }> = []
    const editor: ConfigEditorLike = {
      edit: async (entry, change) => {
        expect(entry).toBe(entryToken)
        if (options.failEdit === true) throw new Error('configuration rejected')
        const before = { model: 'deepseek-flash', dataRoot: 'D:/data' }
        edits.push({ before, after: change(before, {}) })
      },
    }
    const entryToken = { id: 'research-desk' }
    const gateway = createRuntimeConfigGateway({
      version: '0.3.0',
      provider: 'deepseek-official',
      dataRoot: 'D:/data',
      model: 'deepseek-flash',
      translationModel: 'deepseek-flash',
      configuredModel: 'deepseek-flash',
      configuredTranslationModel: 'deepseek-flash',
      configuredVaultPath: 'D:/vault',
      getVaultLocation: () => ({ root: 'D:/vault', source: 'config' }),
      getEditor: () => (options.withEditor === false ? undefined : editor),
      getEntry: () => (options.withEditor === false ? undefined : entryToken),
    })
    return { gateway, edits }
  }

  it('reports effective configuration and editability', async () => {
    const { gateway } = manager()
    expect(await gateway.get()).toEqual({
      version: '0.3.0',
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      translationModel: 'deepseek-flash',
      configuredModel: 'deepseek-flash',
      configuredTranslationModel: 'deepseek-flash',
      configuredVaultPath: 'D:/vault',
      dataRoot: 'D:/data',
      vaultRoot: 'D:/vault',
      vaultSource: 'config',
      canEdit: true,
    } satisfies RuntimeConfigSnapshot)
    expect((await manager({ withEditor: false }).gateway.get()).canEdit).toBe(false)
  })

  it('writes through the DSH config editor and refuses without one', async () => {
    const { gateway, edits } = manager()
    const saved = await gateway.update({ model: 'deepseek-v4-pro', translationModel: '' })
    expect(edits).toEqual([
      {
        before: { model: 'deepseek-flash', dataRoot: 'D:/data' },
        after: { model: 'deepseek-v4-pro', dataRoot: 'D:/data' },
      },
    ])
    expect(saved.model).toBe('deepseek-v4-pro')
    expect(saved.translationModel).toBe('deepseek-flash')
    await expect(gateway.update({ auto: true })).rejects.toMatchObject({ code: 'ERR_VALIDATION' })
    await expect(
      manager({ withEditor: false }).gateway.update({ model: 'deepseek-flash' }),
    ).rejects.toMatchObject({ code: 'ERR_MODEL_CONFIG' })
  })

  it('maps unexpected config editor failures to a safe configuration error', async () => {
    const { gateway } = manager({ failEdit: true })
    await expect(gateway.update({ model: 'deepseek-flash' })).rejects.toMatchObject({
      code: 'ERR_MODEL_CONFIG',
      message: '保存插件配置失败，未应用更改',
    })
  })

  it('serves config.get and config.update through RPC', async () => {
    const { gateway } = manager()
    const rpc = createRpcHandler({
      version: '0.3.0',
      dataRoot: 'D:/data',
      model: 'deepseek-flash',
      now: () => new Date('2026-12-28T00:00:00.000Z'),
      runtimeConfig: gateway,
    })
    const got = await rpc('config.get', {}, signal)
    expect(got.ok).toBe(true)
    if (got.ok) expect(got.value).toMatchObject({ canEdit: true, dataRoot: 'D:/data' })
    const saved = await rpc('config.update', { model: 'deepseek-v4-pro' }, signal)
    expect(saved.ok).toBe(true)
    if (saved.ok) expect(saved.value).toMatchObject({ model: 'deepseek-v4-pro' })
    const invalid = await rpc('config.update', { nope: 1 }, signal)
    expect(invalid.ok).toBe(false)
    if (!invalid.ok) expect(invalid.error.code).toBe('ERR_VALIDATION')
  })
})
