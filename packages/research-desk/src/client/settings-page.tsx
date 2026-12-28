import {
  Button,
  Input,
  Menu,
  type MenuEntry,
  SegmentedControl,
  type SegmentedTab,
  SegmentedTabs,
  Switch,
  Tag,
} from '@deepseek-ai/dsh-client-ui-primitives'
import * as React from 'react'
import { DEFAULT_USER_PREFERENCES, type UserPreferences } from '../shared/preferences.js'
import {
  type ClientConnection,
  type ClientRpcResult,
  type ModelSetupStatus,
  RPC_CHANNEL,
} from '../shared/rpc.js'
import type { ModelCatalogSnapshot, RuntimeConfigSnapshot } from '../shared/runtime-config.js'
import type { ChatRequestMode } from '../shared/vault.js'

import {
  addModelPatch,
  buildEffortMenu,
  buildModelMenu,
  buildVaultOptions,
  buildVaultPatch,
  isAbsoluteVaultPath,
  type ModelDraft,
  mainDraftFromConfig,
  translationDraftFromConfig,
  vaultDraftFromConfig,
} from './settings-select.js'

const h = React.createElement

const colors = {
  fg: 'var(--dsw-alias-label-primary, #1f2328)',
  muted: 'var(--dsw-alias-label-secondary, #57606a)',
  border: 'var(--dsw-alias-border-default, rgba(31, 35, 40, 0.15))',
  surface: 'var(--dsw-alias-bg-surface, rgba(127, 127, 127, 0.06))',
}

const SETTINGS_CSS = `
.rd-settings-input { display: flex; width: 100%; box-sizing: border-box; }
.rd-settings-input input { width: 100%; }
.rd-settings-input.rd-custom-vault { margin-top: 8px; }
.rd-trigger { display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; box-sizing: border-box; height: 36px; padding: 0 12px 0 14px; border: 0; border-radius: 8px; background: var(--dsw-alias-bg-module-platform, rgba(127, 127, 127, 0.11)); color: var(--dsw-alias-label-primary, #1f2328); font: inherit; font-size: 13px; line-height: 20px; text-align: left; cursor: pointer; }
.rd-trigger > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.rd-trigger > svg { flex: none; opacity: 0.72; }
.rd-trigger:hover:enabled { background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.17)); }
.rd-trigger:disabled { opacity: 0.55; cursor: default; }
.rd-trigger:focus-visible { outline: 2px solid var(--dsw-alias-border-focus, #4a7dff); outline-offset: 1px; }
span.rd-select-fill { display: flex; width: 100%; min-width: 0; }
.rd-model-row { display: grid; grid-template-columns: minmax(0, 0.6fr) minmax(0, 2.2fr) minmax(0, 7.5rem); align-items: center; gap: 8px; font-size: 13px; line-height: 20px; }
.rd-storage-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 2.55fr); align-items: center; gap: 8px; font-size: 13px; line-height: 20px; }
.rd-row-label { min-width: 0; color: var(--dsw-alias-label-primary, #1f2328); overflow-wrap: anywhere; }
.rd-note { font-size: 12px; line-height: 1.65; color: var(--dsw-alias-label-secondary, #57606a); margin-top: 6px; overflow-wrap: anywhere; }
.rd-section-title { font-size: 14px; font-weight: 600; color: var(--dsw-alias-label-primary, #1f2328); }
.rd-section-desc { font-size: 12.5px; line-height: 1.65; color: var(--dsw-alias-label-secondary, #57606a); margin-top: 4px; }
.rd-settings-menu { max-width: min(520px, calc(100vw - 24px)); }
@media (max-width: 720px) {
  .rd-model-row { grid-template-columns: minmax(0, 1fr) minmax(0, min(38%, 8rem)); row-gap: 4px; }
  .rd-model-row > .rd-row-label { grid-column: 1 / -1; }
  .rd-storage-row { grid-template-columns: minmax(0, 1fr); row-gap: 4px; }
}
`

type SettingsTab = 'ai' | 'reading' | 'data'

const TAB_AI: SegmentedTab<SettingsTab> = {
  value: 'ai',
  label: 'AI 与密钥',
  id: 'rd-settings-tab-ai',
  panelId: 'rd-settings-panel-ai',
}
const TAB_READING: SegmentedTab<SettingsTab> = {
  value: 'reading',
  label: '阅读与翻译',
  id: 'rd-settings-tab-reading',
  panelId: 'rd-settings-panel-reading',
}
const TAB_DATA: SegmentedTab<SettingsTab> = {
  value: 'data',
  label: '数据与关于',
  id: 'rd-settings-tab-data',
  panelId: 'rd-settings-panel-data',
}
const TABS: readonly [
  SegmentedTab<SettingsTab>,
  SegmentedTab<SettingsTab>,
  SegmentedTab<SettingsTab>,
] = [TAB_AI, TAB_READING, TAB_DATA]

const CHAT_MODE_OPTIONS: readonly { value: ChatRequestMode; label: string }[] = [
  { value: 'explain', label: '讲解' },
  { value: 'evidence', label: '原文依据' },
  { value: 'auto', label: '自动' },
]

export interface SettingsPageProps {
  connection?: ClientConnection
}

async function call<T>(
  connection: ClientConnection | undefined,
  endpoint: string,
  payload: Record<string, unknown> = {},
): Promise<T> {
  if (connection === undefined || typeof connection.rpc?.call !== 'function') {
    throw new Error('当前页面还没有连接到 Interlinear，请稍后重试')
  }
  const response = (await connection.rpc.call(RPC_CHANNEL, endpoint, payload)) as ClientRpcResult<T>
  if (response.ok) return response.value
  const hint = typeof response.error.details?.hint === 'string' ? response.error.details.hint : ''
  throw new Error(hint.length > 0 ? `${response.error.message}：${hint}` : response.error.message)
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message.length > 0 ? error.message : '操作失败，请重试'
}

function sourceText(source: string | undefined): string {
  switch (source) {
    case 'file':
      return '已保存在 DSH 凭据库'
    case 'env':
      return '来自启动环境变量'
    case 'project-env':
      return '来自项目 .env'
    case 'user-env':
      return '来自 DSH 的 .env'
    default:
      return '已配置'
  }
}

function vaultSourceText(source: string): string {
  switch (source) {
    case 'config':
      return '插件配置指定'
    case 'setting':
      return '上次在界面中选择'
    case 'obsidian-open':
      return 'Obsidian 当前打开的库'
    case 'obsidian-first':
      return 'Obsidian 注册的第一个库'
    case 'fallback':
      return '默认归档目录'
    default:
      return source
  }
}

function Row(props: {
  title: string
  description: React.ReactNode
  control?: React.ReactNode
  first?: boolean
  children?: React.ReactNode
}): React.ReactElement {
  return h(
    'div',
    {
      style: {
        padding: '15px 0',
        borderTop: props.first === true ? 'none' : `1px solid ${colors.border}`,
      },
    },
    h(
      'div',
      {
        style: {
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: '10px 16px',
        },
      },
      h(
        'div',
        { style: { flex: '1 1 300px', minWidth: 220 } },
        h('div', { style: { fontSize: 14, fontWeight: 600, color: colors.fg } }, props.title),
        h(
          'div',
          { style: { fontSize: 12.5, lineHeight: 1.65, color: colors.muted, marginTop: 4 } },
          props.description,
        ),
      ),
      props.control === undefined ? null : h('div', { style: { flex: '0 0 auto' } }, props.control),
    ),
    props.children,
  )
}

function InfoLine(props: {
  label: string
  value: React.ReactNode
  hint?: string
}): React.ReactElement {
  return h(
    'div',
    { style: { display: 'flex', flexWrap: 'wrap', gap: '4px 16px', padding: '7px 0' } },
    h('div', { style: { flex: '0 0 96px', fontSize: 12.5, color: colors.muted } }, props.label),
    h(
      'div',
      {
        style: {
          flex: '1 1 260px',
          minWidth: 0,
          fontSize: 12.5,
          color: colors.fg,
          lineHeight: 1.6,
        },
      },
      h('div', { style: { wordBreak: 'break-all' } }, props.value),
      props.hint === undefined
        ? null
        : h('div', { style: { color: colors.muted, marginTop: 2 } }, props.hint),
    ),
  )
}

function ChevronIcon(): React.ReactElement {
  return h(
    'svg',
    {
      width: 16,
      height: 16,
      viewBox: '0 0 16 16',
      fill: 'none',
      'aria-hidden': true,
    },
    h('path', {
      d: 'M4 6l4 4 4-4',
      stroke: 'currentColor',
      strokeWidth: 1.5,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    }),
  )
}

/**
 * A button-plus-Menu select matching DSH's own preference pickers: the
 * trigger is a quiet full-width chip and the list is rendered by DSH's Menu.
 */
function SelectMenu(props: {
  label: string
  display: React.ReactNode
  value: string
  items: MenuEntry[]
  disabled?: boolean
  busy?: boolean
  listClassName?: string
  onSelect: (id: string) => void
}): React.ReactElement {
  const [open, setOpen] = React.useState(false)
  const disabled = props.disabled === true
  const value = props.value
  const select = props.onSelect
  React.useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])
  const close = React.useCallback(() => setOpen(false), [])
  const handleSelect = React.useCallback(
    (id: string) => {
      setOpen(false)
      if (id !== value) select(id)
    },
    [select, value],
  )
  return h(Menu, {
    open: open && !disabled,
    className: 'rd-select-fill',
    anchor: h(
      'button',
      {
        type: 'button',
        className: 'rd-trigger',
        'aria-label': props.label,
        'aria-haspopup': 'menu',
        'aria-expanded': open,
        'aria-busy': props.busy === true ? true : undefined,
        disabled,
        onClick: () => setOpen((current) => !current),
      },
      h('span', null, props.display),
      h(ChevronIcon),
    ),
    items: props.items,
    selectedId: value,
    align: 'end',
    portal: true,
    autoFocus: true,
    minWidthFromAnchor: true,
    ...(props.listClassName === undefined ? {} : { listClassName: props.listClassName }),
    onSelect: handleSelect,
    onClose: close,
  })
}

/**
 * Custom settings page for the bundle's Plugins detail tab.
 *
 * Registered through `plugins.bundle.config` by the client entry, keyed by the
 * package name compiled into the bundle. It owns its drafts and persistence:
 * preferences go to `<dataRoot>/settings.json`, the API key goes to DSH's
 * credential store, and advanced row config goes through DSH's ConfigEditor.
 */
export function SettingsPage(props: SettingsPageProps): React.ReactElement | null {
  const [tab, setTab] = React.useState<SettingsTab>('ai')
  const [phase, setPhase] = React.useState<'loading' | 'ready' | 'error'>('loading')
  const [loadError, setLoadError] = React.useState('')
  const [reloadToken, setReloadToken] = React.useState(0)
  const [apiStatus, setApiStatus] = React.useState<ModelSetupStatus | undefined>(undefined)
  const [prefs, setPrefs] = React.useState<UserPreferences>(DEFAULT_USER_PREFERENCES)
  const [config, setConfig] = React.useState<RuntimeConfigSnapshot | undefined>(undefined)
  const [status, setStatus] = React.useState<{ tone: 'ok' | 'error'; text: string } | undefined>(
    undefined,
  )

  const [prefBusy, setPrefBusy] = React.useState(false)
  const [keyEditing, setKeyEditing] = React.useState(false)
  const [keyInput, setKeyInput] = React.useState('')
  const [keyBusy, setKeyBusy] = React.useState(false)
  const [keyError, setKeyError] = React.useState('')
  const [keyNotice, setKeyNotice] = React.useState('')
  const [confirmClear, setConfirmClear] = React.useState(false)

  const [vaultSelection, setVaultSelection] = React.useState('auto')
  const [customVault, setCustomVault] = React.useState('')
  const [mainDraft, setMainDraft] = React.useState<ModelDraft>({
    provider: '',
    model: '',
    effort: '',
  })
  const [translationDraft, setTranslationDraft] = React.useState<ModelDraft>({
    provider: '',
    model: '',
    effort: '',
  })
  const [catalog, setCatalog] = React.useState<ModelCatalogSnapshot | undefined>(undefined)
  const [catalogBusy, setCatalogBusy] = React.useState(false)
  const [catalogError, setCatalogError] = React.useState('')
  const [catalogToken, setCatalogToken] = React.useState(0)
  const [configBusy, setConfigBusy] = React.useState(false)
  const [configError, setConfigError] = React.useState('')
  const [configNotice, setConfigNotice] = React.useState('')
  const refreshTimerRef = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const applyDrafts = React.useCallback((next: RuntimeConfigSnapshot): void => {
    const vault = vaultDraftFromConfig(next)
    setVaultSelection(vault.selection)
    setCustomVault(vault.custom)
    setMainDraft(mainDraftFromConfig(next))
    setTranslationDraft(translationDraftFromConfig(next))
  }, [])

  React.useEffect(() => {
    let cancelled = false
    setPhase('loading')
    setLoadError('')
    void Promise.all([
      call<ModelSetupStatus>(props.connection, 'model.status'),
      call<UserPreferences>(props.connection, 'prefs.get'),
      call<RuntimeConfigSnapshot>(props.connection, 'config.get'),
    ])
      .then(([nextApi, nextPrefs, nextConfig]) => {
        if (cancelled) return
        setApiStatus(nextApi)
        setPrefs(nextPrefs)
        setConfig(nextConfig)
        applyDrafts(nextConfig)
        setPhase('ready')
      })
      .catch((reason: unknown) => {
        if (cancelled) return
        setLoadError(errorText(reason))
        setPhase('error')
      })
    return () => {
      cancelled = true
    }
  }, [applyDrafts, props.connection, reloadToken])

  React.useEffect(() => {
    let cancelled = false
    setCatalogBusy(true)
    setCatalogError('')
    void call<ModelCatalogSnapshot>(props.connection, 'models.catalog')
      .then((next) => {
        if (!cancelled) setCatalog(next)
      })
      .catch((reason: unknown) => {
        if (!cancelled) setCatalogError(errorText(reason))
      })
      .finally(() => {
        if (!cancelled) setCatalogBusy(false)
      })
    return () => {
      cancelled = true
    }
  }, [catalogToken, props.connection, reloadToken])

  React.useEffect(
    () => () => {
      if (refreshTimerRef.current !== undefined) clearTimeout(refreshTimerRef.current)
    },
    [],
  )

  const savePrefs = React.useCallback(
    async (patch: Partial<UserPreferences>): Promise<void> => {
      if (prefBusy) return
      setPrefBusy(true)
      setStatus(undefined)
      try {
        const next = await call<UserPreferences>(props.connection, 'prefs.set', patch)
        setPrefs(next)
        setStatus({ tone: 'ok', text: '已保存，下次打开论文时生效。' })
      } catch (reason: unknown) {
        setStatus({ tone: 'error', text: errorText(reason) })
      } finally {
        setPrefBusy(false)
      }
    },
    [prefBusy, props.connection],
  )

  const saveKey = React.useCallback(async (): Promise<void> => {
    if (keyBusy) return
    if (keyInput.trim().length === 0) {
      setKeyError('请先粘贴 DeepSeek API 密钥')
      return
    }
    setKeyBusy(true)
    setKeyError('')
    setStatus(undefined)
    try {
      const next = await call<ModelSetupStatus>(props.connection, 'model.setApiKey', {
        apiKey: keyInput,
      })
      setApiStatus(next)
      setKeyInput('')
      setKeyEditing(false)
      setConfirmClear(false)
      setKeyNotice(next.configured ? '已保存，AI 功能已就绪。' : '已保存。')
      setCatalogToken((token) => token + 1)
    } catch (reason: unknown) {
      setKeyError(errorText(reason))
    } finally {
      setKeyBusy(false)
    }
  }, [keyBusy, keyInput, props.connection])

  const clearKey = React.useCallback(async (): Promise<void> => {
    if (keyBusy) return
    setKeyBusy(true)
    setKeyError('')
    setStatus(undefined)
    try {
      const next = await call<ModelSetupStatus>(props.connection, 'model.clearApiKey')
      setApiStatus(next)
      setKeyInput('')
      setKeyEditing(false)
      setConfirmClear(false)
      setKeyNotice(
        next.configured
          ? '已移除保存的密钥；仍在从环境变量读取。'
          : '已移除保存的密钥，AI 功能将暂停使用。',
      )
      setCatalogToken((token) => token + 1)
    } catch (reason: unknown) {
      setKeyError(errorText(reason))
    } finally {
      setKeyBusy(false)
    }
  }, [keyBusy, props.connection])

  const refreshConfig = React.useCallback((): void => {
    if (refreshTimerRef.current !== undefined) clearTimeout(refreshTimerRef.current)
    let attempts = 0
    const attempt = (): void => {
      refreshTimerRef.current = setTimeout(
        () => {
          void call<RuntimeConfigSnapshot>(props.connection, 'config.get')
            .then((next) => {
              // Refresh effective values only; never overwrite draft fields
              // the user may already be editing after a successful save.
              setConfig(next)
            })
            .catch(() => {
              attempts += 1
              if (attempts < 3) {
                attempt()
                return
              }
              setConfigNotice('已保存。若上方仍显示旧信息，请稍后重新打开本页。')
            })
        },
        attempts === 0 ? 2200 : 1200,
      )
    }
    attempt()
  }, [props.connection])

  const saveConfig = React.useCallback(async (): Promise<void> => {
    if (configBusy || config === undefined) return
    const patch: Record<string, unknown> = {}
    addModelPatch(
      patch,
      mainDraft,
      mainDraftFromConfig(config),
      'modelProvider',
      'model',
      'reasoningEffort',
    )
    addModelPatch(
      patch,
      translationDraft,
      translationDraftFromConfig(config),
      'translationProvider',
      'translationModel',
      'translationReasoningEffort',
    )
    const vaultPatch = buildVaultPatch(vaultSelection, customVault, config)
    if (Object.hasOwn(vaultPatch, 'vaultPath')) {
      const value = vaultPatch.vaultPath
      if (typeof value === 'string') {
        const trimmed = value.trim()
        if (trimmed.length === 0 || !isAbsoluteVaultPath(trimmed)) {
          setConfigError('请填写归档库的完整绝对路径，例如 D:\\我的文库')
          setConfigNotice('')
          return
        }
        vaultPatch.vaultPath = trimmed
      }
      Object.assign(patch, vaultPatch)
    }
    if (Object.keys(patch).length === 0) return
    setConfigBusy(true)
    setConfigError('')
    setConfigNotice('')
    setStatus(undefined)
    try {
      const next = await call<RuntimeConfigSnapshot>(props.connection, 'config.update', patch)
      setConfig(next)
      applyDrafts(next)
      setConfigNotice('已保存。插件会自动重新加载一次以应用新配置。')
      refreshConfig()
    } catch (reason: unknown) {
      setConfigError(errorText(reason))
    } finally {
      setConfigBusy(false)
    }
  }, [
    applyDrafts,
    config,
    configBusy,
    customVault,
    mainDraft,
    props.connection,
    refreshConfig,
    translationDraft,
    vaultSelection,
  ])

  if (phase === 'loading') {
    return h(
      'div',
      {
        'data-rd-settings': 'loading',
        style: { fontSize: 12.5, color: colors.muted, padding: '8px 0' },
      },
      '正在读取 Interlinear 设置…',
    )
  }

  if (phase === 'error' || apiStatus === undefined || config === undefined) {
    return h(
      'div',
      {
        'data-rd-settings': 'error',
        style: { fontSize: 12.5, color: colors.muted, padding: '8px 0' },
      },
      h('div', null, `读取设置失败：${loadError}`),
      h(
        Button,
        { variant: 'outline', size: 'sm', onClick: () => setReloadToken((token) => token + 1) },
        '重新读取',
      ),
    )
  }

  const configured = apiStatus.configured
  const canSavePrefs = !prefBusy
  const vaultInitial = vaultDraftFromConfig(config)
  const vaultDirty =
    vaultSelection !== vaultInitial.selection ||
    (vaultSelection === 'custom' && customVault.trim() !== vaultInitial.custom)
  const mainInitial = mainDraftFromConfig(config)
  const mainDirty =
    mainDraft.provider !== mainInitial.provider ||
    mainDraft.model !== mainInitial.model ||
    mainDraft.effort !== mainInitial.effort
  const translationInitial = translationDraftFromConfig(config)
  const translationDirty =
    translationDraft.provider !== translationInitial.provider ||
    translationDraft.model !== translationInitial.model ||
    translationDraft.effort !== translationInitial.effort
  const advancedDirty = vaultDirty || mainDirty || translationDirty

  const keyStatusTag = h(
    Tag,
    { tone: configured ? 'success' : 'warning' },
    configured ? '已就绪' : '未配置',
  )

  const keyForm =
    keyEditing && apiStatus.canSave
      ? h(
          'div',
          { style: { marginTop: 10 } },
          h(
            'div',
            { style: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' } },
            h(
              'div',
              { style: { flex: '1 1 260px', minWidth: 220 } },
              h(Input, {
                className: 'rd-settings-input',
                type: 'password',
                name: 'deepseek-api-key',
                value: keyInput,
                placeholder: '粘贴 DeepSeek API 密钥（sk-…）',
                disabled: keyBusy,
                autoComplete: 'off',
                spellCheck: false,
                'aria-label': 'DeepSeek API Key',
                onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
                  setKeyInput(event.target.value)
                  if (keyError.length > 0) setKeyError('')
                },
              }),
            ),
            h(
              Button,
              {
                variant: 'primary',
                size: 'sm',
                disabled: keyBusy,
                onClick: () => void saveKey(),
              },
              keyBusy ? '正在保存…' : configured ? '保存新密钥' : '保存密钥',
            ),
            h(
              Button,
              {
                variant: 'ghost',
                size: 'sm',
                disabled: keyBusy,
                onClick: () => {
                  setKeyEditing(false)
                  setKeyInput('')
                  setKeyError('')
                  setConfirmClear(false)
                },
              },
              '取消',
            ),
          ),
          h(
            'div',
            { style: { fontSize: 12, color: colors.muted, marginTop: 6, lineHeight: 1.6 } },
            '密钥只保存在这台电脑的 DSH 凭据库中，不会写入论文库、笔记或插件配置；保存后不会再次显示密钥内容。',
          ),
          keyError.length > 0
            ? h(
                'div',
                { role: 'alert', style: { marginTop: 8 } },
                h(Tag, { tone: 'danger' }, keyError),
              )
            : null,
          configured && apiStatus.source === 'file' && apiStatus.canSave
            ? h(
                'div',
                {
                  style: {
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 8,
                    alignItems: 'center',
                    marginTop: 10,
                  },
                },
                confirmClear
                  ? [
                      h(
                        'span',
                        { key: 'confirm', style: { fontSize: 12, color: colors.muted } },
                        '确定移除已保存的密钥？',
                      ),
                      h(
                        Button,
                        {
                          key: 'yes',
                          variant: 'outline',
                          size: 'sm',
                          disabled: keyBusy,
                          onClick: () => void clearKey(),
                        },
                        '确认移除',
                      ),
                      h(
                        Button,
                        {
                          key: 'no',
                          variant: 'ghost',
                          size: 'sm',
                          disabled: keyBusy,
                          onClick: () => setConfirmClear(false),
                        },
                        '取消',
                      ),
                    ]
                  : h(
                      Button,
                      {
                        variant: 'ghost',
                        size: 'sm',
                        onClick: () => setConfirmClear(true),
                      },
                      '移除已保存的密钥',
                    ),
              )
            : null,
        )
      : null

  const aiPanel = h(
    'div',
    {
      role: 'tabpanel',
      id: TABS[0].panelId,
      'aria-labelledby': TABS[0].id,
      hidden: tab !== 'ai',
      'data-rd-settings-panel': 'ai',
    },
    h(
      Row,
      {
        title: 'DeepSeek API Key',
        first: true,
        description: configured
          ? `${sourceText(apiStatus.source)}；使用 DeepSeek 官方模型时，翻译、问 AI 与摘要共用这把密钥。`
          : apiStatus.canSave
            ? '使用 DeepSeek 官方模型时填入即可；选择其他提供方时，请改选模型并在 DSH 设置中配置对应凭据。'
            : '当前 DSH 没有可用的凭据存储，请在 DSH 设置中配置 DeepSeek 官方 API 密钥。',
        control: h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
              justifyContent: 'flex-end',
            },
          },
          keyStatusTag,
          apiStatus.canSave
            ? h(
                Button,
                {
                  variant: 'outline',
                  size: 'sm',
                  disabled: keyBusy,
                  onClick: () => {
                    setKeyEditing(!keyEditing)
                    setKeyInput('')
                    setConfirmClear(false)
                    setKeyError('')
                    setKeyNotice('')
                  },
                },
                keyEditing ? '收起' : configured ? '更换密钥' : '填入密钥',
              )
            : null,
        ),
      },
      keyForm,
      keyNotice.length > 0
        ? h(
            'div',
            { role: 'status', style: { marginTop: 8 } },
            h(Tag, { tone: 'success' }, keyNotice),
          )
        : null,
      apiStatus.activeProvider !== undefined && apiStatus.activeProvider !== 'deepseek-official'
        ? h(
            'div',
            { className: 'rd-note', style: { marginTop: 0 } },
            `当前主模型使用提供方 ${apiStatus.activeProvider}；这把 DeepSeek 密钥只在主模型选用 DeepSeek 官方提供方时生效，其他提供方的凭据请在 DSH 设置 → 模型 中管理。`,
          )
        : null,
    ),
    h(Row, {
      title: '默认回答方式',
      description:
        '打开论文问 AI 时的默认方式；仍可在阅读页随时切换。讲解偏通俗理解，原文依据会逐条标出引文页码，自动会按问题措辞选择。',
      control: h(
        'div',
        { style: { width: 250 } },
        h(SegmentedControl<ChatRequestMode>, {
          id: 'rd-default-chat-mode',
          value: prefs.defaultChatMode,
          options: CHAT_MODE_OPTIONS,
          onChange: (next: ChatRequestMode) => void savePrefs({ defaultChatMode: next }),
          label: '默认回答方式',
          disabled: !canSavePrefs,
        }),
      ),
    }),
  )

  const readingPanel = h(
    'div',
    {
      role: 'tabpanel',
      id: TABS[1].panelId,
      'aria-labelledby': TABS[1].id,
      hidden: tab !== 'reading',
      'data-rd-settings-panel': 'reading',
    },
    h(Row, {
      title: '打开论文时自动续读上次页码',
      first: true,
      description:
        '开启时直接回到上次读到的位置；关闭后每次从第 1 页开始。阅读进度仍会照常保存，并可在页内手动翻页。',
      control: h(Switch, {
        checked: prefs.autoResume,
        onChange: (next: boolean) => void savePrefs({ autoResume: next }),
        label: '打开论文时自动续读上次页码',
        disabled: !canSavePrefs,
      }),
    }),
    h(Row, {
      title: '打开论文时自动进入中英对照',
      description:
        '开启后，打开论文即自动进入中英对照，并按需翻译当前页；未缓存页面会调用翻译接口，可能产生少量费用。默认关闭。',
      control: h(Switch, {
        checked: prefs.autoBilingual,
        onChange: (next: boolean) => void savePrefs({ autoBilingual: next }),
        label: '打开论文时自动进入中英对照',
        disabled: !canSavePrefs,
      }),
    }),
  )

  const clearConfigMessages = (): void => {
    setConfigError('')
    setConfigNotice('')
  }

  const vaultOptions = buildVaultOptions(config)
  const selectedVaultOption = vaultOptions.find((option) => option.key === vaultSelection)
  const vaultDisplay = selectedVaultOption?.label ?? '自动探测（推荐）'
  const mainMenu = buildModelMenu(catalog, mainDraft.provider, mainDraft.model)
  const mainEffort = buildEffortMenu(mainMenu.entry, mainDraft.effort)
  const translationMenu = buildModelMenu(catalog, translationDraft.provider, translationDraft.model)
  const translationEffort = buildEffortMenu(translationMenu.entry, translationDraft.effort)
  const selectorsDisabled = configBusy || (catalogBusy && catalog === undefined)
  const modelDisabled = !config.canEdit || selectorsDisabled
  const vaultItems: MenuEntry[] = vaultOptions.map((option) => ({
    id: option.key,
    label: option.label,
  }))
  const sectionHeader = (title: string, description: string): React.ReactElement =>
    h(
      'div',
      null,
      h('div', { className: 'rd-section-title' }, title),
      h('div', { className: 'rd-section-desc' }, description),
    )

  const storageSection = h(
    'section',
    { 'aria-label': '存储位置', 'data-rd-settings-section': 'storage' },
    sectionHeader(
      '存储位置',
      '论文、笔记和 PDF 保存在归档库的 Research/ 目录中；这里只选择指向哪个库，不会移动已导入的论文。',
    ),
    h(
      'div',
      { className: 'rd-storage-row', style: { marginTop: 12 } },
      h('div', { className: 'rd-row-label' }, '归档库'),
      h(
        'div',
        { style: { minWidth: 0 } },
        h(SelectMenu, {
          label: '归档库',
          display: vaultDisplay,
          value: vaultSelection,
          items: vaultItems,
          disabled: !config.canEdit || configBusy,
          busy: configBusy,
          listClassName: 'rd-settings-menu',
          onSelect: (id: string) => {
            setVaultSelection(id)
            clearConfigMessages()
          },
        }),
        vaultSelection === 'custom'
          ? h(
              'div',
              null,
              h(Input, {
                className: 'rd-settings-input rd-custom-vault',
                value: customVault,
                placeholder: '例如 D:\\我的文献库',
                disabled: !config.canEdit || configBusy,
                autoComplete: 'off',
                spellCheck: false,
                'aria-label': '自定义归档库路径',
                onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
                  setCustomVault(event.target.value)
                  clearConfigMessages()
                },
              }),
              h(
                'div',
                { className: 'rd-note' },
                '填写已存在文件夹的绝对路径；会在其中创建 Research/ 目录。',
              ),
            )
          : null,
      ),
    ),
    h(
      'div',
      { className: 'rd-note', style: { marginTop: 10 } },
      '当前生效：',
      h('span', { style: { color: colors.fg, wordBreak: 'break-all' } }, config.vaultRoot),
      `（${vaultSourceText(config.vaultSource)}）`,
    ),
    h(
      'div',
      { className: 'rd-note', style: { marginTop: 2 } },
      `论文与笔记位置：${config.vaultRoot.replace(/[\\/]+$/, '')}/Research/`,
    ),
    h(
      'div',
      { className: 'rd-note', style: { marginTop: 2 } },
      `缓存、备份与设置：${config.dataRoot}（数据目录不是论文库）`,
    ),
    h(
      'div',
      { className: 'rd-note', style: { marginTop: 2 } },
      `未指定时自动探测：已保存的选择 → Obsidian 当前打开的库 → 注册的第一个库 → 默认归档目录（${config.defaultVaultRoot}）。插件启动或选定归档库时会准备好 Research/ 目录；本机没有 Obsidian 库时默认使用该默认归档目录。`,
    ),
  )

  const modelsSection = h(
    'section',
    {
      'aria-label': '模型',
      'data-rd-settings-section': 'models',
      style: { borderTop: `1px solid ${colors.border}`, marginTop: 14, paddingTop: 14 },
    },
    sectionHeader(
      '模型',
      '按提供方分组，选项来自 DSH 的模型目录。主模型用于问 AI、查词与摘要；翻译模型用于划词翻译、中英对照与翻译简报，两者相互独立。',
    ),
    h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: 10, marginTop: 12 } },
      h(
        'div',
        { className: 'rd-model-row' },
        h('div', { className: 'rd-row-label' }, '主模型'),
        h(SelectMenu, {
          label: '主模型',
          display: mainMenu.display,
          value: mainMenu.selectedId,
          items: mainMenu.items,
          disabled: modelDisabled,
          busy: configBusy,
          listClassName: 'rd-settings-menu',
          onSelect: (id: string) => {
            const route = mainMenu.routes.get(id)
            if (route === undefined) return
            setMainDraft({ provider: route.provider, model: route.model, effort: '' })
            clearConfigMessages()
          },
        }),
        h(SelectMenu, {
          label: '主模型推理强度',
          display: mainEffort.display,
          value: mainDraft.effort,
          items: mainEffort.items,
          disabled: modelDisabled || !mainEffort.canSelect,
          busy: configBusy,
          onSelect: (id: string) => {
            setMainDraft((current) => ({ ...current, effort: id }))
            clearConfigMessages()
          },
        }),
      ),
      h(
        'div',
        { className: 'rd-model-row' },
        h('div', { className: 'rd-row-label' }, '翻译模型'),
        h(SelectMenu, {
          label: '翻译模型',
          display: translationMenu.display,
          value: translationMenu.selectedId,
          items: translationMenu.items,
          disabled: modelDisabled,
          busy: configBusy,
          listClassName: 'rd-settings-menu',
          onSelect: (id: string) => {
            const route = translationMenu.routes.get(id)
            if (route === undefined) return
            setTranslationDraft({ provider: route.provider, model: route.model, effort: '' })
            clearConfigMessages()
          },
        }),
        h(SelectMenu, {
          label: '翻译模型推理强度',
          display: translationEffort.display,
          value: translationDraft.effort,
          items: translationEffort.items,
          disabled: modelDisabled || !translationEffort.canSelect,
          busy: configBusy,
          onSelect: (id: string) => {
            setTranslationDraft((current) => ({ ...current, effort: id }))
            clearConfigMessages()
          },
        }),
      ),
    ),
    h(
      'div',
      { className: 'rd-note' },
      '切换模型会把该行的推理强度恢复为「默认」。DeepSeek 官方模型的密钥可在「AI 与密钥」中填写；其他提供方的凭据请在 DSH 设置 → 模型 中管理。所选提供方会收到用于回答或翻译的论文内容，并按其规则计费。',
    ),
    catalogBusy && catalog === undefined
      ? h('div', { className: 'rd-note', role: 'status' }, '正在读取 DSH 模型目录…')
      : null,
    catalogError.length > 0
      ? h(
          'div',
          {
            role: 'alert',
            className: 'rd-note',
            style: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
          },
          h(Tag, { tone: 'warning' }, `读取模型目录失败：${catalogError}`),
          h(
            Button,
            {
              variant: 'ghost',
              size: 'sm',
              disabled: configBusy,
              onClick: () => setCatalogToken((token) => token + 1),
            },
            '重新读取',
          ),
        )
      : null,
    catalog !== undefined && catalog.failures.length > 0
      ? h(
          'div',
          { className: 'rd-note' },
          `部分提供方暂时无法读取：${catalog.failures.map((failure) => failure.name).join('、')}`,
        )
      : null,
    catalog !== undefined &&
      !catalogBusy &&
      catalogError.length === 0 &&
      catalog.groups.length === 0
      ? h('div', { className: 'rd-note' }, 'DSH 模型目录当前没有可用模型，仍保留已保存的配置。')
      : null,
  )

  const saveBar = config.canEdit
    ? h(
        'div',
        { style: { borderTop: `1px solid ${colors.border}`, marginTop: 14, paddingTop: 12 } },
        h(
          'div',
          { style: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' } },
          h(
            Button,
            {
              variant: 'primary',
              size: 'sm',
              disabled: !advancedDirty || configBusy,
              onClick: () => void saveConfig(),
            },
            configBusy ? '正在保存…' : '保存并重载插件',
          ),
          h(
            Button,
            {
              variant: 'ghost',
              size: 'sm',
              disabled: !advancedDirty || configBusy,
              onClick: () => {
                applyDrafts(config)
                clearConfigMessages()
              },
            },
            '撤销修改',
          ),
        ),
        h(
          'div',
          { className: 'rd-note' },
          '保存后会把选择写入当前 DSH profile 的插件配置，并自动重新加载插件一次；正在阅读的页面会回到论文库。',
        ),
        configError.length > 0
          ? h(
              'div',
              { role: 'alert', style: { marginTop: 10 } },
              h(Tag, { tone: 'danger' }, configError),
            )
          : null,
        configNotice.length > 0
          ? h(
              'div',
              { role: 'status', style: { marginTop: 10 } },
              h(Tag, { tone: 'success' }, configNotice),
            )
          : null,
      )
    : h(
        'div',
        {
          className: 'rd-note',
          style: { borderTop: `1px solid ${colors.border}`, marginTop: 14, paddingTop: 12 },
        },
        '当前 DSH 无法从界面保存插件配置；可以在 DSH profile 的插件配置中手动修改归档库或模型。',
      )

  const aboutSection = h(
    'section',
    {
      'aria-label': '关于',
      style: { borderTop: `1px solid ${colors.border}`, marginTop: 14, paddingTop: 10 },
    },
    h(InfoLine, { label: '关于', value: `Interlinear ${config.version} · MIT License` }),
    h(InfoLine, {
      label: '说明',
      value:
        '本地优先的论文阅读与中英对照工具。论文和笔记保存在你的本机归档库；模型调用通过 DSH 的模型目录与凭据完成。',
    }),
  )

  const dataPanel = h(
    'div',
    {
      role: 'tabpanel',
      id: TABS[2].panelId,
      'aria-labelledby': TABS[2].id,
      hidden: tab !== 'data',
      'data-rd-settings-panel': 'data',
    },
    h(
      'div',
      { style: { padding: '14px 0 8px' } },
      storageSection,
      modelsSection,
      saveBar,
      aboutSection,
    ),
  )

  return h(
    'div',
    { 'data-rd-settings': 'ready', style: { marginBottom: 16 } },
    h('style', null, SETTINGS_CSS),
    h(SegmentedTabs<SettingsTab>, {
      items: TABS,
      value: tab,
      onChange: setTab,
      label: 'Interlinear 设置分区',
    }),
    h(
      'div',
      {
        style: {
          border: `1px solid ${colors.border}`,
          borderRadius: 12,
          padding: '2px 16px 4px',
          marginTop: 12,
          background: colors.surface,
        },
      },
      aiPanel,
      readingPanel,
      dataPanel,
    ),
    status === undefined
      ? null
      : h(
          'div',
          {
            role: status.tone === 'error' ? 'alert' : 'status',
            style: { marginTop: 10 },
          },
          h(Tag, { tone: status.tone === 'error' ? 'danger' : 'success' }, status.text),
        ),
  )
}
