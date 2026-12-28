import { describe, expect, it } from 'vitest'
import {
  addModelPatch,
  buildEffortMenu,
  buildModelMenu,
  buildVaultOptions,
  buildVaultPatch,
  isAbsoluteVaultPath,
  mainDraftFromConfig,
  routeKey,
  translationDraftFromConfig,
  vaultDraftFromConfig,
} from '../../src/client/settings-select'
import type { ModelCatalogSnapshot, RuntimeConfigSnapshot } from '../../src/shared/runtime-config'

function snapshot(overrides: Partial<RuntimeConfigSnapshot> = {}): RuntimeConfigSnapshot {
  return {
    version: '0.5.0',
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    translationProvider: 'deepseek-official',
    translationModel: 'deepseek-flash',
    dataRoot: 'C:\\Users\\me\\Documents\\ResearchDesk',
    vaultCandidates: [
      { path: 'D:\\Library', open: true },
      { path: 'E:\\Archive', open: false },
    ],
    defaultVaultRoot: 'C:\\Users\\me\\Documents\\Obsidian Vault',
    vaultRoot: 'D:\\Library',
    vaultSource: 'obsidian-open',
    canEdit: true,
    ...overrides,
  }
}

const catalog: ModelCatalogSnapshot = {
  groups: [
    {
      id: 'deepseek-official',
      name: 'DeepSeek API',
      models: [
        {
          id: 'deepseek-flash',
          name: 'DeepSeek-Flash',
          reasoning: {
            efforts: [
              { id: 'off', name: 'Off' },
              { id: 'low', name: 'Low' },
              { id: 'high', name: 'High' },
            ],
            defaultEffort: 'off',
          },
        },
        { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro' },
      ],
    },
    {
      id: 'opencode-go',
      name: 'opencode-go',
      models: [
        {
          id: 'deepseek-v4.1-flash',
          name: 'DeepSeek V4.1 Flash',
          reasoning: {
            efforts: [
              { id: 'low', name: 'Low' },
              { id: 'xhigh', name: 'Xhigh' },
              { id: 'max', name: 'Max' },
            ],
            defaultEffort: 'low',
          },
        },
        { id: 'glm-5.3', name: 'GLM-5.3' },
      ],
    },
  ],
  failures: [],
}

describe('settings selectors: vault choices', () => {
  it('offers automatic detection, discovered vaults, the default folder, the current folder and custom', () => {
    const options = buildVaultOptions(snapshot())
    expect(options.map((option) => option.key)).toEqual([
      'auto',
      'path:d:/library',
      'path:e:/archive',
      'path:c:/users/me/documents/obsidian vault',
      'custom',
    ])
    expect(options[0]?.label).toBe('自动探测（推荐）')
    expect(options[1]).toEqual({
      key: 'path:d:/library',
      label: 'D:\\Library（当前打开）',
      path: 'D:\\Library',
    })
    expect(options[2]?.label).toBe('E:\\Archive')
    expect(options[3]?.label).toBe('默认归档目录（C:\\Users\\me\\Documents\\Obsidian Vault）')
    expect(options[4]?.label).toBe('自定义路径…')
    expect(options[4]?.path).toBeUndefined()
  })

  it('adds the effective folder when it is not a discovered or default vault and avoids duplicates', () => {
    const pinned = buildVaultOptions(snapshot({ vaultRoot: 'F:\\Pinned' }))
    expect(pinned.map((option) => option.key)).toContain('path:f:/pinned')
    expect(pinned.find((option) => option.key === 'path:f:/pinned')?.label).toBe(
      '当前归档库（F:\\Pinned）',
    )
    const duplicate = buildVaultOptions(
      snapshot({
        vaultRoot: 'D:\\Library\\',
        vaultCandidates: [{ path: 'd:/library', open: true }],
      }),
    )
    expect(duplicate.filter((option) => option.key === 'path:d:/library')).toHaveLength(1)
    const defaultOnly = buildVaultOptions(
      snapshot({
        vaultRoot: 'C:\\Users\\me\\Documents\\Obsidian Vault',
        vaultCandidates: [],
        vaultSource: 'fallback',
      }),
    )
    expect(defaultOnly.map((option) => option.key)).toEqual([
      'auto',
      'path:c:/users/me/documents/obsidian vault',
      'custom',
    ])
  })

  it('derives the draft from the configured row value, not from the effective fallback', () => {
    expect(vaultDraftFromConfig(snapshot())).toEqual({ selection: 'auto', custom: '' })
    expect(vaultDraftFromConfig(snapshot({ configuredVaultPath: 'd:/library/' }))).toEqual({
      selection: 'path:d:/library',
      custom: '',
    })
    expect(
      vaultDraftFromConfig(
        snapshot({
          configuredVaultPath: 'C:\\Users\\me\\Documents\\Obsidian Vault',
        }),
      ),
    ).toEqual({ selection: 'path:c:/users/me/documents/obsidian vault', custom: '' })
    expect(
      vaultDraftFromConfig(
        snapshot({ configuredVaultPath: 'F:\\Pinned', vaultRoot: 'F:\\Pinned' }),
      ),
    ).toEqual({ selection: 'path:f:/pinned', custom: '' })
    expect(vaultDraftFromConfig(snapshot({ configuredVaultPath: 'G:\\Missing' }))).toEqual({
      selection: 'custom',
      custom: 'G:\\Missing',
    })
  })

  it('builds patches only for actual changes and clears to automatic with null', () => {
    const base = snapshot()
    expect(buildVaultPatch('auto', '', base)).toEqual({})
    expect(buildVaultPatch('path:d:/library', '', base)).toEqual({ vaultPath: 'D:\\Library' })
    expect(buildVaultPatch('custom', '  H:\\Research  ', base)).toEqual({
      vaultPath: 'H:\\Research',
    })
    const configured = snapshot({ configuredVaultPath: 'D:\\Library' })
    expect(buildVaultPatch('path:d:/library', '', configured)).toEqual({})
    expect(buildVaultPatch('auto', '', configured)).toEqual({ vaultPath: null })
    const custom = snapshot({ configuredVaultPath: 'G:\\Missing' })
    expect(vaultDraftFromConfig(custom).selection).toBe('custom')
    expect(buildVaultPatch('custom', 'G:\\Missing', custom)).toEqual({})
    expect(buildVaultPatch('custom', 'H:\\Fresh', custom)).toEqual({ vaultPath: 'H:\\Fresh' })
    expect(buildVaultPatch('auto', '', custom)).toEqual({ vaultPath: null })
  })

  it('accepts only absolute folder paths in the custom input', () => {
    expect(isAbsoluteVaultPath('D:\\Library')).toBe(true)
    expect(isAbsoluteVaultPath('d:/library')).toBe(true)
    expect(isAbsoluteVaultPath('\\\\server\\share')).toBe(true)
    expect(isAbsoluteVaultPath('/home/me/library')).toBe(true)
    expect(isAbsoluteVaultPath('library')).toBe(false)
    expect(isAbsoluteVaultPath('D:library')).toBe(false)
    expect(isAbsoluteVaultPath('  ')).toBe(false)
  })
})

describe('settings selectors: model routes', () => {
  it('derives main and translation drafts from configured values with effective fallbacks', () => {
    expect(mainDraftFromConfig(snapshot())).toEqual({
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      effort: '',
    })
    expect(
      mainDraftFromConfig(
        snapshot({
          provider: 'opencode-go',
          model: 'deepseek-v4.1-flash',
          configuredModel: 'deepseek-v4.1-flash',
          configuredReasoningEffort: 'max',
        }),
      ),
    ).toEqual({ provider: 'opencode-go', model: 'deepseek-v4.1-flash', effort: 'max' })
    expect(
      translationDraftFromConfig(
        snapshot({
          translationProvider: 'opencode-go',
          translationModel: 'glm-5.3',
          configuredTranslationProvider: 'opencode-go',
          configuredTranslationModel: 'glm-5.3',
          configuredTranslationReasoningEffort: 'low',
        }),
      ),
    ).toEqual({ provider: 'opencode-go', model: 'glm-5.3', effort: 'low' })
  })

  it('builds provider-grouped model menus with labels, routes and the current selection', () => {
    const menu = buildModelMenu(catalog, 'deepseek-official', 'deepseek-flash')
    expect(menu.selectedId).toBe(routeKey('deepseek-official', 'deepseek-flash'))
    expect(menu.display).toBe('DeepSeek-Flash · DeepSeek API')
    expect(menu.entry?.id).toBe('deepseek-flash')
    expect(menu.items).toEqual([
      { type: 'label', id: 'provider:deepseek-official', text: 'DeepSeek API' },
      {
        id: routeKey('deepseek-official', 'deepseek-flash'),
        label: 'DeepSeek-Flash · DeepSeek API',
      },
      {
        id: routeKey('deepseek-official', 'deepseek-v4-pro'),
        label: 'DeepSeek-V4-Pro · DeepSeek API',
      },
      { type: 'label', id: 'provider:opencode-go', text: 'opencode-go' },
      {
        id: routeKey('opencode-go', 'deepseek-v4.1-flash'),
        label: 'DeepSeek V4.1 Flash · opencode-go',
      },
      { id: routeKey('opencode-go', 'glm-5.3'), label: 'GLM-5.3 · opencode-go' },
    ])
    expect(menu.routes.get(routeKey('opencode-go', 'glm-5.3'))).toEqual({
      provider: 'opencode-go',
      model: 'glm-5.3',
    })
  })

  it('keeps the saved route selectable when the catalog no longer lists it or is unavailable', () => {
    const stale = buildModelMenu(catalog, 'retired-provider', 'retired-model')
    expect(stale.display).toBe('retired-model · retired-provider')
    expect(stale.entry).toBeUndefined()
    expect(stale.items.slice(-3)).toEqual([
      { type: 'separator', id: 'provider:current-separator' },
      { type: 'label', id: 'provider:current', text: '当前配置' },
      {
        id: routeKey('retired-provider', 'retired-model'),
        label: 'retired-model · retired-provider',
      },
    ])
    expect(stale.routes.get(stale.selectedId)).toEqual({
      provider: 'retired-provider',
      model: 'retired-model',
    })

    const missing = buildModelMenu(undefined, 'deepseek-official', 'deepseek-flash')
    expect(missing.items).toEqual([
      { type: 'label', id: 'provider:current', text: '当前配置' },
      {
        id: routeKey('deepseek-official', 'deepseek-flash'),
        label: 'deepseek-flash · deepseek-official',
      },
    ])
  })

  it('lists reasoning efforts for the selected model with a default and a stale configured value', () => {
    const entry = catalog.groups[1]?.models[0]
    const fallback = buildEffortMenu(entry, '')
    expect(fallback.display).toBe('默认')
    expect(fallback.canSelect).toBe(true)
    expect(fallback.items).toEqual([
      { type: 'label', id: 'reasoning-levels', text: '推理强度' },
      { id: '', label: '默认' },
      { id: 'low', label: 'Low' },
      { id: 'xhigh', label: 'Xhigh' },
      { id: 'max', label: 'Max' },
    ])
    const selected = buildEffortMenu(entry, 'xhigh')
    expect(selected.display).toBe('Xhigh')
    const stale = buildEffortMenu(entry, 'ultra')
    expect(stale.display).toBe('ultra')
    expect(stale.canSelect).toBe(true)
    expect(stale.items.at(-1)).toEqual({ id: 'ultra', label: 'ultra（当前配置）' })
    const none = buildEffortMenu(catalog.groups[0]?.models[1], '')
    expect(none).toEqual({
      items: [
        { type: 'label', id: 'reasoning-levels', text: '推理强度' },
        { id: '', label: '默认' },
      ],
      display: '默认',
      canSelect: false,
    })
  })

  it('builds minimal patches for provider, model and reasoning changes', () => {
    const initial = { provider: 'deepseek-official', model: 'deepseek-flash', effort: '' }
    const patch: Record<string, unknown> = {}
    addModelPatch(
      patch,
      { ...initial, model: 'deepseek-v4-pro' },
      initial,
      'modelProvider',
      'model',
      'reasoningEffort',
    )
    expect(patch).toEqual({ model: 'deepseek-v4-pro' })

    const effortPatch: Record<string, unknown> = {}
    addModelPatch(
      effortPatch,
      { ...initial, effort: 'high' },
      initial,
      'modelProvider',
      'model',
      'reasoningEffort',
    )
    expect(effortPatch).toEqual({ reasoningEffort: 'high' })

    const cleared: Record<string, unknown> = {}
    addModelPatch(
      cleared,
      initial,
      { provider: 'opencode-go', model: 'deepseek-v4.1-flash', effort: 'max' },
      'translationProvider',
      'translationModel',
      'translationReasoningEffort',
    )
    expect(cleared).toEqual({
      translationProvider: 'deepseek-official',
      translationModel: 'deepseek-flash',
      translationReasoningEffort: null,
    })

    const unchanged: Record<string, unknown> = {}
    addModelPatch(unchanged, initial, initial, 'modelProvider', 'model', 'reasoningEffort')
    expect(unchanged).toEqual({})
  })
})
