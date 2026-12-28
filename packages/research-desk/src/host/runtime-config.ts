import { statSync } from 'node:fs'
import path from 'node:path'
import { appError, isAppError } from '../shared/errors.js'
import type { RuntimeConfigSnapshot } from '../shared/runtime-config.js'
import { DEFAULT_MODEL, DEFAULT_TRANSLATION_MODEL } from '../shared/version.js'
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

export interface RuntimeConfigGateway {
  get(): Promise<RuntimeConfigSnapshot>
  update(patch: unknown): Promise<RuntimeConfigSnapshot>
}

export interface RuntimeConfigOptions {
  version: string
  provider: string
  dataRoot: string
  model: string
  translationModel: string
  configuredModel?: string
  configuredTranslationModel?: string
  configuredVaultPath?: string
  getVaultLocation: () => { root: string; source: string }
  getEditor: () => ConfigEditorLike | undefined
  getEntry: () => unknown
}

export interface RuntimeConfigPatch {
  vaultPath?: string | null
  model?: string | null
  translationModel?: string | null
}

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/

function normalizeModelId(value: unknown, field: string): string | null {
  if (value === null) return null
  if (typeof value !== 'string') {
    throw appError('ERR_VALIDATION', `${field} 必须是字符串或留空恢复默认`)
  }
  const trimmed = value.trim()
  if (trimmed.length === 0) return null
  if (!MODEL_ID.test(trimmed)) {
    throw appError(
      'ERR_VALIDATION',
      `${field} 只能包含字母、数字和 . _ : / -，长度不超过 120 个字符`,
    )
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
    if (key === 'vaultPath') {
      next.vaultPath = normalizeVaultPath(record[key])
      continue
    }
    if (key === 'model' || key === 'translationModel') {
      next[key] = normalizeModelId(record[key], key === 'model' ? '主模型' : '翻译模型')
      continue
    }
    throw appError('ERR_VALIDATION', `未知的配置项：${key}`)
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
  for (const key of ['vaultPath', 'model', 'translationModel'] as const) {
    if (!Object.hasOwn(patch, key)) continue
    const value = patch[key]
    if (value === null) delete next[key]
    else next[key] = value
  }
  return next
}

export function createRuntimeConfigGateway(options: RuntimeConfigOptions): RuntimeConfigGateway {
  const get = async (): Promise<RuntimeConfigSnapshot> => {
    const location = options.getVaultLocation()
    return {
      version: options.version,
      provider: options.provider,
      model: options.model,
      translationModel: options.translationModel,
      ...(options.configuredModel === undefined
        ? {}
        : { configuredModel: options.configuredModel }),
      ...(options.configuredTranslationModel === undefined
        ? {}
        : { configuredTranslationModel: options.configuredTranslationModel }),
      ...(options.configuredVaultPath === undefined
        ? {}
        : { configuredVaultPath: options.configuredVaultPath }),
      dataRoot: options.dataRoot,
      vaultRoot: location.root,
      vaultSource: location.source,
      canEdit: options.getEditor() !== undefined && options.getEntry() !== undefined,
    }
  }

  return {
    get,
    async update(raw: unknown): Promise<RuntimeConfigSnapshot> {
      const patch = parseRuntimeConfigPatch(raw)
      const editor = options.getEditor()
      const entry = options.getEntry()
      if (editor === undefined || entry === undefined) {
        throw appError(
          'ERR_MODEL_CONFIG',
          '当前 DSH 无法保存插件配置',
          '请在 DSH profile 的插件配置中手动修改 vaultPath 或 model。',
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
      if (Object.hasOwn(patch, 'model')) merged.model = patch.model ?? DEFAULT_MODEL
      if (Object.hasOwn(patch, 'model')) {
        if (patch.model === null) delete merged.configuredModel
        else merged.configuredModel = patch.model
      }
      if (Object.hasOwn(patch, 'translationModel')) {
        merged.translationModel = patch.translationModel ?? DEFAULT_TRANSLATION_MODEL
        if (patch.translationModel === null) delete merged.configuredTranslationModel
        else merged.configuredTranslationModel = patch.translationModel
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
