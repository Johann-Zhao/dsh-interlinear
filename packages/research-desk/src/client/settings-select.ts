/**
 * Pure selection logic behind the settings page's storage and model pickers.
 * Kept free of React and DSH runtime imports so the RPC patch rules can be
 * unit-tested directly.
 */
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import type {
  ModelCatalogEntry,
  ModelCatalogSnapshot,
  RuntimeConfigSnapshot,
} from '../shared/runtime-config.js'

export interface ModelDraft {
  provider: string
  model: string
  effort: string
}

export interface VaultOption {
  key: string
  label: string
  path?: string
}

export function normalizeVaultKey(value: string): string {
  return `path:${value.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()}`
}

export function buildVaultOptions(config: RuntimeConfigSnapshot): VaultOption[] {
  const options: VaultOption[] = [{ key: 'auto', label: '自动探测（推荐）' }]
  const seen = new Set<string>()
  const addPath = (value: string, label: string): void => {
    const trimmed = value.trim()
    if (trimmed.length === 0) return
    const key = normalizeVaultKey(trimmed)
    if (seen.has(key)) return
    seen.add(key)
    options.push({ key, label, path: trimmed })
  }
  for (const candidate of config.vaultCandidates) {
    addPath(candidate.path, candidate.open ? `${candidate.path}（当前打开）` : candidate.path)
  }
  if (config.defaultVaultRoot.length > 0) {
    addPath(config.defaultVaultRoot, `默认归档目录（${config.defaultVaultRoot}）`)
  }
  if (config.vaultRoot.length > 0) {
    addPath(config.vaultRoot, `当前归档库（${config.vaultRoot}）`)
  }
  options.push({ key: 'custom', label: '自定义路径…' })
  return options
}

export function vaultDraftFromConfig(config: RuntimeConfigSnapshot): {
  selection: string
  custom: string
} {
  const configured = config.configuredVaultPath?.trim() ?? ''
  if (configured.length === 0) return { selection: 'auto', custom: '' }
  const key = normalizeVaultKey(configured)
  if (buildVaultOptions(config).some((option) => option.key === key)) {
    return { selection: key, custom: '' }
  }
  return { selection: 'custom', custom: configured }
}

export function mainDraftFromConfig(config: RuntimeConfigSnapshot): ModelDraft {
  return {
    provider: config.configuredProvider ?? config.provider,
    model: config.configuredModel ?? config.model,
    effort: config.configuredReasoningEffort ?? '',
  }
}

export function translationDraftFromConfig(config: RuntimeConfigSnapshot): ModelDraft {
  return {
    provider: config.configuredTranslationProvider ?? config.translationProvider,
    model: config.configuredTranslationModel ?? config.translationModel,
    effort: config.configuredTranslationReasoningEffort ?? '',
  }
}

export function isAbsoluteVaultPath(value: string): boolean {
  return /^(?:[A-Za-z]:[\\/]|[\\/]{2}|\/)/.test(value)
}

export function addModelPatch(
  patch: Record<string, unknown>,
  draft: ModelDraft,
  initial: ModelDraft,
  providerKey: string,
  modelKey: string,
  effortKey: string,
): void {
  if (draft.provider !== initial.provider) patch[providerKey] = draft.provider
  if (draft.model !== initial.model) patch[modelKey] = draft.model
  if (draft.effort !== initial.effort)
    patch[effortKey] = draft.effort.length === 0 ? null : draft.effort
}

export function buildVaultPatch(
  selection: string,
  custom: string,
  config: RuntimeConfigSnapshot,
): Record<string, unknown> {
  const initial = vaultDraftFromConfig(config)
  const customChanged = selection === 'custom' && custom.trim() !== initial.custom
  if (selection === initial.selection && !customChanged) return {}
  if (selection === 'auto') return { vaultPath: null }
  if (selection === 'custom') return { vaultPath: custom.trim() }
  const option = buildVaultOptions(config).find((item) => item.key === selection)
  return option?.path === undefined ? {} : { vaultPath: option.path }
}

export function routeKey(provider: string, model: string): string {
  return JSON.stringify([provider, model])
}

export interface ModelMenuModel {
  items: MenuEntry[]
  selectedId: string
  display: string
  routes: Map<string, { provider: string; model: string }>
  entry?: ModelCatalogEntry
}

export function buildModelMenu(
  catalog: ModelCatalogSnapshot | undefined,
  provider: string,
  model: string,
): ModelMenuModel {
  const items: MenuEntry[] = []
  const routes = new Map<string, { provider: string; model: string }>()
  let entry: ModelCatalogEntry | undefined
  let display = `${model} · ${provider}`
  for (const group of catalog?.groups ?? []) {
    items.push({ type: 'label', id: `provider:${group.id}`, text: group.name })
    for (const candidate of group.models) {
      const id = routeKey(group.id, candidate.id)
      routes.set(id, { provider: group.id, model: candidate.id })
      items.push({ id, label: `${candidate.name} · ${group.name}` })
      if (group.id === provider && candidate.id === model) {
        entry = candidate
        display = `${candidate.name} · ${group.name}`
      }
    }
  }
  const selectedId = routeKey(provider, model)
  if (entry === undefined) {
    if (items.length > 0) {
      items.push({ type: 'separator', id: 'provider:current-separator' })
    }
    items.push({ type: 'label', id: 'provider:current', text: '当前配置' })
    items.push({ id: selectedId, label: `${model} · ${provider}` })
    routes.set(selectedId, { provider, model })
  }
  return {
    items,
    selectedId,
    display,
    routes,
    ...(entry === undefined ? {} : { entry }),
  }
}

export function buildEffortMenu(
  entry: ModelCatalogEntry | undefined,
  effort: string,
): { items: MenuEntry[]; display: string; canSelect: boolean } {
  const efforts = entry?.reasoning?.efforts ?? []
  const items: MenuEntry[] = [
    { type: 'label', id: 'reasoning-levels', text: '推理强度' },
    { id: '', label: '默认' },
  ]
  let display = '默认'
  for (const option of efforts) {
    items.push({ id: option.id, label: option.name })
    if (option.id === effort) display = option.name
  }
  if (effort.length > 0 && !efforts.some((option) => option.id === effort)) {
    items.push({ id: effort, label: `${effort}（当前配置）` })
    display = effort
  }
  return { items, display, canSelect: efforts.length > 0 || effort.length > 0 }
}
