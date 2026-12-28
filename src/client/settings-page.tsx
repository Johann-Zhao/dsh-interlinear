import {
  Button,
  Input,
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
import type { RuntimeConfigSnapshot } from '../shared/runtime-config.js'
import type { ChatRequestMode } from '../shared/vault.js'
import { DEFAULT_MODEL, DEFAULT_TRANSLATION_MODEL } from '../shared/version.js'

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

function Field(props: {
  label: string
  hint: string
  value: string
  placeholder: string
  disabled?: boolean
  onChange: (value: string) => void
}): React.ReactElement {
  return h(
    'label',
    { style: { display: 'block', marginTop: 12 } },
    h(
      'div',
      { style: { fontSize: 12.5, fontWeight: 600, color: colors.fg, marginBottom: 6 } },
      props.label,
    ),
    h(Input, {
      className: 'rd-settings-input',
      value: props.value,
      placeholder: props.placeholder,
      disabled: props.disabled,
      'aria-label': props.label,
      autoComplete: 'off',
      spellCheck: false,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => props.onChange(event.target.value),
    }),
    h(
      'div',
      { style: { fontSize: 12, color: colors.muted, marginTop: 5, lineHeight: 1.6 } },
      props.hint,
    ),
  )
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

  const [vaultDraft, setVaultDraft] = React.useState('')
  const [modelDraft, setModelDraft] = React.useState('')
  const [translationDraft, setTranslationDraft] = React.useState('')
  const [configBusy, setConfigBusy] = React.useState(false)
  const [configError, setConfigError] = React.useState('')
  const [configNotice, setConfigNotice] = React.useState('')
  const refreshTimerRef = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const applyDrafts = React.useCallback((next: RuntimeConfigSnapshot): void => {
    setVaultDraft(next.configuredVaultPath ?? '')
    setModelDraft(next.configuredModel ?? '')
    setTranslationDraft(next.configuredTranslationModel ?? '')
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
    const vault = vaultDraft.trim()
    const model = modelDraft.trim()
    const translation = translationDraft.trim()
    if (vault !== (config.configuredVaultPath ?? '')) {
      patch.vaultPath = vault.length === 0 ? null : vault
    }
    if (model !== (config.configuredModel ?? '')) {
      patch.model = model.length === 0 ? null : model
    }
    if (translation !== (config.configuredTranslationModel ?? '')) {
      patch.translationModel = translation.length === 0 ? null : translation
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
    modelDraft,
    props.connection,
    refreshConfig,
    translationDraft,
    vaultDraft,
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
  const vaultDirty = vaultDraft.trim() !== (config.configuredVaultPath ?? '')
  const modelDirty = modelDraft.trim() !== (config.configuredModel ?? '')
  const translationDirty = translationDraft.trim() !== (config.configuredTranslationModel ?? '')
  const advancedDirty = vaultDirty || modelDirty || translationDirty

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
          ? `${sourceText(apiStatus.source)}；翻译、问 AI 和摘要共用这把密钥。`
          : apiStatus.canSave
            ? '填入后即可使用翻译、问 AI 和摘要。只需要这一把密钥。'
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
      { style: { padding: '13px 0 7px' } },
      h(InfoLine, {
        label: '当前归档库',
        value: config.vaultRoot,
        hint: `来源：${vaultSourceText(config.vaultSource)}；插件只写入该库的 Research/ 目录。`,
      }),
      h(InfoLine, { label: '数据目录', value: config.dataRoot }),
      h(InfoLine, { label: '主模型', value: config.model }),
      h(InfoLine, {
        label: '翻译模型',
        value: config.translationModel,
        hint: '以上设置由本机 DSH 的 deepseek-official 提供方调用。',
      }),
    ),
    h(
      'details',
      {
        style: {
          borderTop: `1px solid ${colors.border}`,
          padding: '13px 0',
        },
      },
      h(
        'summary',
        { style: { cursor: 'pointer', fontSize: 13.5, fontWeight: 600, color: colors.fg } },
        '高级设置：归档库与模型',
      ),
      h(
        'div',
        { style: { fontSize: 12.5, color: colors.muted, lineHeight: 1.65, marginTop: 8 } },
        '普通使用不需要修改。保存后 DSH 会把设置写入当前 profile 的插件配置，并让 Interlinear 自动重新加载一次；正在阅读的页面会回到论文库。',
      ),
      config.canEdit
        ? h(
            'div',
            null,
            h(Field, {
              label: '归档库路径',
              value: vaultDraft,
              placeholder: config.vaultRoot || '留空自动探测当前 Obsidian 库',
              disabled: configBusy,
              onChange: (value: string) => {
                setVaultDraft(value)
                setConfigError('')
                setConfigNotice('')
              },
              hint: '留空 = 自动探测（依次使用上次保存的选择、当前 Obsidian 库、默认归档目录）；也可以填一个已存在且可写的文件夹绝对路径（会在其中创建 Research/）。当前生效路径见上方。',
            }),
            h(Field, {
              label: '主模型',
              value: modelDraft,
              placeholder: `留空使用默认：${DEFAULT_MODEL}`,
              disabled: configBusy,
              onChange: (value: string) => {
                setModelDraft(value)
                setConfigError('')
                setConfigNotice('')
              },
              hint: `用于问 AI、摘要与翻译简报（翻译默认使用下方的翻译模型）。留空恢复默认 ${DEFAULT_MODEL}；仅填写 DSH 中可用的模型 ID。`,
            }),
            h(Field, {
              label: '翻译模型',
              value: translationDraft,
              placeholder: `留空使用默认：${DEFAULT_TRANSLATION_MODEL}`,
              disabled: configBusy,
              onChange: (value: string) => {
                setTranslationDraft(value)
                setConfigError('')
                setConfigNotice('')
              },
              hint: `可选。与主模型相互独立；留空恢复默认 ${DEFAULT_TRANSLATION_MODEL}。`,
            }),
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  gap: 8,
                  marginTop: 14,
                },
              },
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
                    setConfigError('')
                    setConfigNotice('')
                  },
                },
                '撤销修改',
              ),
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
            { style: { fontSize: 12.5, color: colors.muted, marginTop: 8, lineHeight: 1.65 } },
            '当前 DSH 无法从界面保存插件配置；可以在 DSH profile 的插件配置中手动修改 vaultPath 或 model。',
          ),
    ),
    h(
      'div',
      { style: { borderTop: `1px solid ${colors.border}`, padding: '13px 0 7px' } },
      h(InfoLine, { label: '关于', value: `Interlinear ${config.version} · MIT License` }),
      h(InfoLine, {
        label: '说明',
        value:
          '本地优先的论文阅读与中英对照工具。论文和笔记保存在你的本机文件夹；翻译、问 AI 与摘要通过 DSH 调用 DeepSeek 官方 API。',
      }),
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
