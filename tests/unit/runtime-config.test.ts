import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createRpcHandler } from '../../src/host/rpc'
import {
  applyRuntimeConfigPatch,
  type ConfigEditorLike,
  createRuntimeConfigGateway,
  type ModelCatalogLlmLike,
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

  it('validates provider routes and reasoning efforts independently', () => {
    expect(
      parseRuntimeConfigPatch({
        modelProvider: ' deepseek-official ',
        reasoningEffort: 'high',
        translationProvider: 'openai',
        translationReasoningEffort: 'low',
      }),
    ).toEqual({
      modelProvider: 'deepseek-official',
      reasoningEffort: 'high',
      translationProvider: 'openai',
      translationReasoningEffort: 'low',
    })
    expect(parseRuntimeConfigPatch({ reasoningEffort: '' })).toEqual({ reasoningEffort: null })
    expect(parseRuntimeConfigPatch({ translationReasoningEffort: null })).toEqual({
      translationReasoningEffort: null,
    })
    expect(() => parseRuntimeConfigPatch({ modelProvider: 'bad provider' })).toThrowError(
      /主模型提供方/,
    )
    expect(() => parseRuntimeConfigPatch({ reasoningEffort: 'high/turbo' })).toThrowError(
      /主模型推理强度/,
    )
    expect(() => parseRuntimeConfigPatch({ translationProvider: 1 })).toThrowError(/翻译模型提供方/)
    expect(() => parseRuntimeConfigPatch({ translationReasoningEffort: 'a b' })).toThrowError(
      /翻译模型推理强度/,
    )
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
      modelProvider: 'openai',
      model: 'deepseek-v4-pro',
      reasoningEffort: 'high',
      translationModel: 'deepseek-flash',
      dataRoot: 'D:/data',
    }
    expect(
      applyRuntimeConfigPatch(current, {
        model: null,
        reasoningEffort: null,
        vaultPath: 'D:/next',
        modelProvider: 'deepseek-official',
      }),
    ).toEqual({
      vaultPath: 'D:/next',
      modelProvider: 'deepseek-official',
      translationModel: 'deepseek-flash',
      dataRoot: 'D:/data',
    })
    expect(current.model).toBe('deepseek-v4-pro')
  })
})

describe('runtime configuration gateway and RPC', () => {
  function manager(
    options: {
      withEditor?: boolean
      failEdit?: boolean
      noCatalog?: boolean
      failProvider?: boolean
    } = {},
  ) {
    const edits: Array<{ before: Record<string, unknown>; after: Record<string, unknown> }> = []
    let state: Record<string, unknown> = { model: 'deepseek-flash', dataRoot: 'D:/data' }
    const editor: ConfigEditorLike = {
      edit: async (entry, change) => {
        expect(entry).toBe(entryToken)
        if (options.failEdit === true) throw new Error('configuration rejected')
        const before = state
        const after = change(before, {})
        edits.push({ before, after })
        state = after
      },
    }
    const entryToken = { id: 'research-desk' }
    const catalog: ModelCatalogLlmLike = {
      listProviders: () => [
        { id: 'deepseek-official', name: 'DeepSeek' },
        ...(options.failProvider === true ? [{ id: 'broken' }] : []),
      ],
      listModels: async (provider) => {
        if (provider === 'broken') throw new Error('provider unavailable')
        return [
          { id: 'deepseek-flash', name: 'DeepSeek Flash' },
          { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' },
        ]
      },
      resolveModelInfo: async (_provider, model) => ({
        reasoning: {
          efforts: [
            { id: 'low', name: 'Low' },
            { id: 'high', name: 'High' },
          ],
          defaultEffort: model === 'deepseek-flash' ? 'low' : 'high',
        },
      }),
    }
    const gateway = createRuntimeConfigGateway({
      version: '0.3.0',
      provider: 'deepseek-official',
      dataRoot: 'D:/data',
      model: 'deepseek-flash',
      translationProvider: 'deepseek-official',
      translationModel: 'deepseek-flash',
      configuredProvider: 'deepseek-official',
      configuredModel: 'deepseek-flash',
      configuredTranslationProvider: 'deepseek-official',
      configuredTranslationModel: 'deepseek-flash',
      configuredVaultPath: 'D:/vault',
      getVaultLocation: () => ({ root: 'D:/vault', source: 'config' }),
      getVaultOptions: () => ({
        candidates: [{ path: 'D:/vault', open: true }],
        fallbackRoot: 'D:/fallback',
        savedVaultPath: 'D:/saved',
      }),
      getLlmCatalog: () => (options.noCatalog === true ? undefined : catalog),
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
      configuredProvider: 'deepseek-official',
      configuredModel: 'deepseek-flash',
      translationProvider: 'deepseek-official',
      translationModel: 'deepseek-flash',
      configuredTranslationProvider: 'deepseek-official',
      configuredTranslationModel: 'deepseek-flash',
      configuredVaultPath: 'D:/vault',
      vaultCandidates: [{ path: 'D:/vault', open: true }],
      savedVaultPath: 'D:/saved',
      defaultVaultRoot: 'D:/fallback',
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
    expect(saved.configuredModel).toBe('deepseek-v4-pro')
    expect(saved.translationModel).toBe('deepseek-flash')
    expect(saved.configuredTranslationModel).toBeUndefined()
    await expect(gateway.update({ auto: true })).rejects.toMatchObject({ code: 'ERR_VALIDATION' })
    await expect(
      manager({ withEditor: false }).gateway.update({ model: 'deepseek-flash' }),
    ).rejects.toMatchObject({ code: 'ERR_MODEL_CONFIG' })
  })

  it('persists provider routes and reasoning efforts and clears them back to defaults', async () => {
    const { gateway, edits } = manager()
    const saved = await gateway.update({
      modelProvider: 'openai',
      model: 'deepseek-v4-pro',
      reasoningEffort: 'high',
      translationProvider: 'openai',
      translationModel: 'deepseek-flash',
      translationReasoningEffort: 'low',
    })
    expect(edits[0]?.after).toEqual({
      dataRoot: 'D:/data',
      modelProvider: 'openai',
      model: 'deepseek-v4-pro',
      reasoningEffort: 'high',
      translationProvider: 'openai',
      translationModel: 'deepseek-flash',
      translationReasoningEffort: 'low',
    })
    expect(saved).toMatchObject({
      provider: 'openai',
      configuredProvider: 'openai',
      reasoningEffort: 'high',
      configuredReasoningEffort: 'high',
      translationReasoningEffort: 'low',
      configuredTranslationReasoningEffort: 'low',
    })

    const cleared = await gateway.update({
      modelProvider: null,
      reasoningEffort: null,
      translationProvider: null,
      translationReasoningEffort: null,
    })
    expect(edits[1]?.after).toEqual({
      dataRoot: 'D:/data',
      model: 'deepseek-v4-pro',
      translationModel: 'deepseek-flash',
    })
    expect(cleared.provider).toBe('deepseek-official')
    expect(cleared.configuredProvider).toBeUndefined()
    expect(cleared.reasoningEffort).toBeUndefined()
    expect(cleared.configuredReasoningEffort).toBeUndefined()
    expect(cleared.translationProvider).toBe('deepseek-official')
    expect(cleared.configuredTranslationProvider).toBeUndefined()
    expect(cleared.translationReasoningEffort).toBeUndefined()
  })

  it('maps unexpected config editor failures to a safe configuration error', async () => {
    const { gateway } = manager({ failEdit: true })
    await expect(gateway.update({ model: 'deepseek-flash' })).rejects.toMatchObject({
      code: 'ERR_MODEL_CONFIG',
      message: '保存插件配置失败，未应用更改',
    })
  })

  it('builds a grouped model catalog with reasoning efforts and isolated failures', async () => {
    const { gateway } = manager()
    expect(await gateway.catalog()).toEqual({
      groups: [
        {
          id: 'deepseek-official',
          name: 'DeepSeek',
          models: [
            {
              id: 'deepseek-flash',
              name: 'DeepSeek Flash',
              reasoning: {
                efforts: [
                  { id: 'low', name: 'Low' },
                  { id: 'high', name: 'High' },
                ],
                defaultEffort: 'low',
              },
            },
            {
              id: 'deepseek-v4-pro',
              name: 'DeepSeek V4 Pro',
              reasoning: {
                efforts: [
                  { id: 'low', name: 'Low' },
                  { id: 'high', name: 'High' },
                ],
                defaultEffort: 'high',
              },
            },
          ],
        },
      ],
      failures: [],
    })
    const broken = await manager({ failProvider: true }).gateway.catalog()
    expect(broken.failures).toEqual([
      { id: 'broken', name: 'broken', message: '暂时无法读取此提供方的模型列表' },
    ])
    expect(await manager({ noCatalog: true }).gateway.catalog()).toEqual({
      groups: [],
      failures: [],
    })
  })

  it('serves config.get, config.update and models.catalog through RPC', async () => {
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
    const catalog = await rpc('models.catalog', {}, signal)
    expect(catalog.ok).toBe(true)
    if (catalog.ok)
      expect(catalog.value).toMatchObject({
        groups: [{ id: 'deepseek-official' }],
      })
    const invalid = await rpc('config.update', { nope: 1 }, signal)
    expect(invalid.ok).toBe(false)
    if (!invalid.ok) expect(invalid.error.code).toBe('ERR_VALIDATION')
  })
})
