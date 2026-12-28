import { statSync } from 'node:fs'
import path from 'node:path'
import { appError, isAppError } from '../shared/errors.js'
import type {
  ModelCatalogEntry,
  ModelCatalogFailure,
  ModelCatalogGroup,
  ModelCatalogSnapshot,
  ModelReasoningInfo,
  RuntimeConfigSnapshot,
  VaultCandidate,
} from '../shared/runtime-config.js'
import { DEFAULT_MODEL, DEFAULT_PROVIDER, DEFAULT_TRANSLATION_MODEL } from '../shared/version.js'
import { ensureVaultLayout } from './vault/config.js'

export interface ConfigEditorLike {
  edit(
    entry: unknown,
    change: (
      current: Record<string, unknown>,
      inherited: Record<string, unknown>,
    ) => Record<string, unknown>,
  ): Promise<void>
}

/** The subset of DSH's `llm` service used to build the model picker catalog. */
export interface ModelCatalogLlmLike {
  listProviders?(): Array<{ id: string; name?: string }>
  listModels?(provider: string): Promise<Array<{ id: string; name?: string; description?: string }>>
  resolveModelInfo?(
    provider: string,
    model: string,
  ): Promise<{
    reasoning?: {
      efforts?: Array<{ id?: unknown; name?: unknown; description?: unknown }>
      defaultEffort?: unknown
    }
  }>
}

export interface RuntimeConfigGateway {
  get(): Promise<RuntimeConfigSnapshot>
  update(patch: unknown): Promise<RuntimeConfigSnapshot>
  catalog(): Promise<ModelCatalogSnapshot>
}

export interface RuntimeConfigOptions {
  version: string
  provider: string
  model: string
  reasoningEffort?: string
  translationProvider: string
  translationModel: string
  translationReasoningEffort?: string
  configuredProvider?: string
  configuredModel?: string
  configuredReasoningEffort?: string
  configuredTranslationProvider?: string
  configuredTranslationModel?: string
  configuredTranslationReasoningEffort?: string
  configuredVaultPath?: string
  dataRoot: string
  getVaultLocation: () => { root: string; source: string }
  getVaultOptions?: () => {
    candidates: VaultCandidate[]
    fallbackRoot: string
    savedVaultPath?: string
  }
  getLlmCatalog?: () => ModelCatalogLlmLike | undefined
  getEditor: () => ConfigEditorLike | undefined
  getEntry: () => unknown
}

export interface RuntimeConfigPatch {
  vaultPath?: string | null
  modelProvider?: string | null
  model?: string | null
  reasoningEffort?: string | null
  translationProvider?: string | null
  translationModel?: string | null
  translationReasoningEffort?: string | null
}

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/
const PROVIDER_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/
const EFFORT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const CONFIG_KEYS = [
  'vaultPath',
  'modelProvider',
  'model',
  'reasoningEffort',
  'translationProvider',
  'translationModel',
  'translationReasoningEffort',
] as const

function normalizeIdentifier(
  value: unknown,
  field: string,
  pattern: RegExp,
  hint: string,
): string | null {
  if (value === null) return null
  if (typeof value !== 'string') {
    throw appError('ERR_VALIDATION', `${field} 必须是字符串或留空恢复默认`)
  }
  const trimmed = value.trim()
  if (trimmed.length === 0) return null
  if (!pattern.test(trimmed)) {
    throw appError('ERR_VALIDATION', `${field} ${hint}`)
  }
  return trimmed
}

function normalizeVaultPath(value: unknown): string | null {
  if (value === null) return null
  if (typeof value !== 'string') {
    throw appError('ERR_VALIDATION', '归档库路径必须是字符串或留空自动探测')
  }
  const trimmed = value.trim()
  if (trimmed.length === 0) return null
  if (!path.isAbsolute(trimmed)) {
    throw appError('ERR_VALIDATION', '归档库路径必须是一个绝对路径')
  }
  let isDirectory = false
  try {
    isDirectory = statSync(trimmed).isDirectory()
  } catch {
    isDirectory = false
  }
  if (!isDirectory) {
    throw appError('ERR_VALIDATION', '归档库路径不存在或不是文件夹')
  }
  return path.resolve(trimmed)
}

export function parseRuntimeConfigPatch(raw: unknown): RuntimeConfigPatch {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw appError('ERR_VALIDATION', '配置参数不合法')
  }
  const record = raw as Record<string, unknown>
  const next: RuntimeConfigPatch = {}
  for (const key of Object.keys(record)) {
    switch (key) {
      case 'vaultPath':
        next.vaultPath = normalizeVaultPath(record[key])
        break
      case 'modelProvider':
        next.modelProvider = normalizeIdentifier(
          record[key],
          '主模型提供方',
          PROVIDER_ID,
          '只能包含字母、数字和 . _ : / -，长度不超过 120 个字符',
        )
        break
      case 'model':
        next.model = normalizeIdentifier(
          record[key],
          '主模型',
          MODEL_ID,
          '只能包含字母、数字和 . _ : / -，长度不超过 120 个字符',
        )
        break
      case 'reasoningEffort':
        next.reasoningEffort = normalizeIdentifier(
          record[key],
          '主模型推理强度',
          EFFORT_ID,
          '只能包含字母、数字和 . _ -，长度不超过 64 个字符',
        )
        break
      case 'translationProvider':
        next.translationProvider = normalizeIdentifier(
          record[key],
          '翻译模型提供方',
          PROVIDER_ID,
          '只能包含字母、数字和 . _ : / -，长度不超过 120 个字符',
        )
        break
      case 'translationModel':
        next.translationModel = normalizeIdentifier(
          record[key],
          '翻译模型',
          MODEL_ID,
          '只能包含字母、数字和 . _ : / -，长度不超过 120 个字符',
        )
        break
      case 'translationReasoningEffort':
        next.translationReasoningEffort = normalizeIdentifier(
          record[key],
          '翻译模型推理强度',
          EFFORT_ID,
          '只能包含字母、数字和 . _ -，长度不超过 64 个字符',
        )
        break
      default:
        throw appError('ERR_VALIDATION', `未知的配置项：${key}`)
    }
  }
  if (Object.keys(next).length === 0) {
    throw appError('ERR_VALIDATION', '没有需要保存的配置')
  }
  if (typeof next.vaultPath === 'string') {
    try {
      ensureVaultLayout(next.vaultPath)
    } catch {
      throw appError('ERR_VALIDATION', '归档库路径无法写入，请选择一个可写的文件夹')
    }
  }
  return next
}

export function applyRuntimeConfigPatch(
  current: Record<string, unknown>,
  patch: RuntimeConfigPatch,
): Record<string, unknown> {
  const next = { ...current }
  for (const key of CONFIG_KEYS) {
    if (!Object.hasOwn(patch, key)) continue
    const value = patch[key]
    if (value === null) delete next[key]
    else next[key] = value
  }
  return next
}

function readReasoning(
  raw:
    | {
        efforts?: Array<{ id?: unknown; name?: unknown; description?: unknown }>
        defaultEffort?: unknown
      }
    | undefined,
): ModelReasoningInfo | undefined {
  const efforts = raw?.efforts
  if (!Array.isArray(efforts)) return undefined
  const entries: ModelReasoningInfo['efforts'] = []
  const seen = new Set<string>()
  for (const effort of efforts) {
    if (
      typeof effort?.id !== 'string' ||
      effort.id.length === 0 ||
      typeof effort.name !== 'string' ||
      effort.name.length === 0 ||
      seen.has(effort.id)
    ) {
      continue
    }
    seen.add(effort.id)
    entries.push({
      id: effort.id,
      name: effort.name,
      ...(typeof effort.description === 'string' && effort.description.length > 0
        ? { description: effort.description }
        : {}),
    })
  }
  if (entries.length === 0) return undefined
  const defaultEffort =
    typeof raw?.defaultEffort === 'string' && seen.has(raw.defaultEffort)
      ? raw.defaultEffort
      : undefined
  return { efforts: entries, ...(defaultEffort === undefined ? {} : { defaultEffort }) }
}

async function buildModelCatalog(
  llm: ModelCatalogLlmLike | undefined,
): Promise<ModelCatalogSnapshot> {
  if (llm === undefined || llm.listProviders === undefined || llm.listModels === undefined) {
    return { groups: [], failures: [] }
  }
  let providers: Array<{ id: string; name?: string }>
  try {
    providers = llm.listProviders()
  } catch {
    return { groups: [], failures: [] }
  }
  const groups: ModelCatalogGroup[] = []
  const failures: ModelCatalogFailure[] = []
  for (const provider of providers) {
    if (typeof provider.id !== 'string' || provider.id.length === 0) continue
    const name =
      typeof provider.name === 'string' && provider.name.length > 0 ? provider.name : provider.id
    try {
      const models = await llm.listModels(provider.id)
      const entries: ModelCatalogEntry[] = []
      for (const model of models) {
        if (typeof model.id !== 'string' || model.id.length === 0) continue
        let reasoning: ModelReasoningInfo | undefined
        if (llm.resolveModelInfo !== undefined) {
          try {
            reasoning = readReasoning((await llm.resolveModelInfo(provider.id, model.id)).reasoning)
          } catch {
            reasoning = undefined
          }
        }
        entries.push({
          id: model.id,
          name: typeof model.name === 'string' && model.name.length > 0 ? model.name : model.id,
          ...(typeof model.description === 'string' && model.description.length > 0
            ? { description: model.description }
            : {}),
          ...(reasoning === undefined ? {} : { reasoning }),
        })
      }
      if (entries.length > 0) groups.push({ id: provider.id, name, models: entries })
    } catch {
      failures.push({
        id: provider.id,
        name,
        message: '暂时无法读取此提供方的模型列表',
      })
    }
  }
  return { groups, failures }
}

export function createRuntimeConfigGateway(options: RuntimeConfigOptions): RuntimeConfigGateway {
  const get = async (): Promise<RuntimeConfigSnapshot> => {
    const location = options.getVaultLocation()
    const vaultOptions = options.getVaultOptions?.() ?? {
      candidates: [],
      fallbackRoot: '',
    }
    return {
      version: options.version,
      provider: options.provider,
      model: options.model,
      ...(options.reasoningEffort === undefined
        ? {}
        : { reasoningEffort: options.reasoningEffort }),
      ...(options.configuredProvider === undefined
        ? {}
        : { configuredProvider: options.configuredProvider }),
      ...(options.configuredModel === undefined
        ? {}
        : { configuredModel: options.configuredModel }),
      ...(options.configuredReasoningEffort === undefined
        ? {}
        : { configuredReasoningEffort: options.configuredReasoningEffort }),
      translationProvider: options.translationProvider,
      translationModel: options.translationModel,
      ...(options.translationReasoningEffort === undefined
        ? {}
        : { translationReasoningEffort: options.translationReasoningEffort }),
      ...(options.configuredTranslationProvider === undefined
        ? {}
        : { configuredTranslationProvider: options.configuredTranslationProvider }),
      ...(options.configuredTranslationModel === undefined
        ? {}
        : { configuredTranslationModel: options.configuredTranslationModel }),
      ...(options.configuredTranslationReasoningEffort === undefined
        ? {}
        : {
            configuredTranslationReasoningEffort: options.configuredTranslationReasoningEffort,
          }),
      ...(options.configuredVaultPath === undefined
        ? {}
        : { configuredVaultPath: options.configuredVaultPath }),
      ...(vaultOptions.savedVaultPath === undefined
        ? {}
        : { savedVaultPath: vaultOptions.savedVaultPath }),
      vaultCandidates: vaultOptions.candidates,
      defaultVaultRoot: vaultOptions.fallbackRoot,
      dataRoot: options.dataRoot,
      vaultRoot: location.root,
      vaultSource: location.source,
      canEdit: options.getEditor() !== undefined && options.getEntry() !== undefined,
    }
  }

  return {
    get,
    catalog: async () => buildModelCatalog(options.getLlmCatalog?.()),
    async update(raw: unknown): Promise<RuntimeConfigSnapshot> {
      const patch = parseRuntimeConfigPatch(raw)
      const editor = options.getEditor()
      const entry = options.getEntry()
      if (editor === undefined || entry === undefined) {
        throw appError(
          'ERR_MODEL_CONFIG',
          '当前 DSH 无法保存插件配置',
          '请在 DSH profile 的插件配置中手动修改归档库路径或模型。',
        )
      }
      try {
        await editor.edit(entry, (current) => applyRuntimeConfigPatch(current, patch))
      } catch (error) {
        if (isAppError(error)) throw error
        throw appError(
          'ERR_MODEL_CONFIG',
          '保存插件配置失败，未应用更改',
          '请检查归档库路径或模型是否有效，或稍后重试。',
        )
      }
      const next = await get()
      const merged: RuntimeConfigSnapshot = { ...next }
      if (Object.hasOwn(patch, 'modelProvider')) {
        merged.provider = patch.modelProvider ?? DEFAULT_PROVIDER
        if (patch.modelProvider === null) delete merged.configuredProvider
        else if (patch.modelProvider !== undefined) merged.configuredProvider = patch.modelProvider
      }
      if (Object.hasOwn(patch, 'model')) {
        merged.model = patch.model ?? DEFAULT_MODEL
        if (patch.model === null) delete merged.configuredModel
        else if (patch.model !== undefined) merged.configuredModel = patch.model
      }
      if (Object.hasOwn(patch, 'reasoningEffort')) {
        if (patch.reasoningEffort === null) {
          delete merged.reasoningEffort
          delete merged.configuredReasoningEffort
        } else if (patch.reasoningEffort !== undefined) {
          merged.reasoningEffort = patch.reasoningEffort
          merged.configuredReasoningEffort = patch.reasoningEffort
        }
      }
      if (Object.hasOwn(patch, 'translationProvider')) {
        merged.translationProvider = patch.translationProvider ?? DEFAULT_PROVIDER
        if (patch.translationProvider === null) delete merged.configuredTranslationProvider
        else if (patch.translationProvider !== undefined) {
          merged.configuredTranslationProvider = patch.translationProvider
        }
      }
      if (Object.hasOwn(patch, 'translationModel')) {
        merged.translationModel = patch.translationModel ?? DEFAULT_TRANSLATION_MODEL
        if (patch.translationModel === null) delete merged.configuredTranslationModel
        else if (patch.translationModel !== undefined) {
          merged.configuredTranslationModel = patch.translationModel
        }
      }
      if (Object.hasOwn(patch, 'translationReasoningEffort')) {
        if (patch.translationReasoningEffort === null) {
          delete merged.translationReasoningEffort
          delete merged.configuredTranslationReasoningEffort
        } else if (patch.translationReasoningEffort !== undefined) {
          merged.translationReasoningEffort = patch.translationReasoningEffort
          merged.configuredTranslationReasoningEffort = patch.translationReasoningEffort
        }
      }
      if (Object.hasOwn(patch, 'vaultPath')) {
        if (patch.vaultPath === null) delete merged.configuredVaultPath
        else if (patch.vaultPath !== undefined) {
          merged.configuredVaultPath = patch.vaultPath
          merged.vaultRoot = patch.vaultPath
          merged.vaultSource = 'config'
        }
      }
      return merged
    },
  }
}
