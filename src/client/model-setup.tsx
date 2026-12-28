import * as React from 'react'
import {
  type ClientConnection,
  type ClientRpcResult,
  type ModelSetupStatus,
  RPC_CHANNEL,
} from '../shared/rpc.js'

const h = React.createElement

const colors = {
  fg: 'var(--dsw-alias-label-primary, #1f2328)',
  muted: 'var(--dsw-alias-label-secondary, #57606a)',
  border: 'var(--dsw-alias-border-default, rgba(31, 35, 40, 0.15))',
  surface: 'var(--dsw-alias-bg-surface, rgba(127, 127, 127, 0.06))',
  accent: 'var(--dsw-alias-brand-primary, #1f6feb)',
}

export interface ModelSetupProps {
  connection?: ClientConnection
}

type Phase = 'loading' | 'ready' | 'error'

async function callSetup<T>(
  connection: ClientConnection | undefined,
  endpoint: string,
  payload: Record<string, unknown>,
): Promise<T> {
  if (connection === undefined || typeof connection.rpc?.call !== 'function') {
    throw new Error('当前页面还没有连接到 Interlinear，请稍后重试')
  }
  const response = (await connection.rpc.call(RPC_CHANNEL, endpoint, payload)) as ClientRpcResult<T>
  if (response.ok) return response.value
  throw new Error(response.error.message)
}

function sourceLabel(source: string | undefined): string {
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

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message.length > 0 ? error.message : '操作失败，请重试'
}

const primaryButton: React.CSSProperties = {
  padding: '8px 16px',
  borderRadius: 8,
  border: `1px solid ${colors.accent}`,
  background: colors.accent,
  color: '#fff',
  cursor: 'pointer',
  fontSize: 13,
  fontWeight: 600,
  whiteSpace: 'nowrap',
}

const secondaryButton: React.CSSProperties = {
  padding: '8px 14px',
  borderRadius: 8,
  border: `1px solid ${colors.border}`,
  background: 'transparent',
  color: colors.fg,
  cursor: 'pointer',
  fontSize: 13,
  whiteSpace: 'nowrap',
}

const linkButton: React.CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: colors.accent,
  cursor: 'pointer',
  fontSize: 12.5,
  padding: 0,
  whiteSpace: 'nowrap',
}

const inputStyle: React.CSSProperties = {
  flex: '1 1 240px',
  minWidth: 220,
  padding: '8px 10px',
  borderRadius: 8,
  border: `1px solid ${colors.border}`,
  background: 'transparent',
  color: colors.fg,
  fontSize: 13,
  outlineOffset: 2,
}

/**
 * One-time DeepSeek API-key setup for the reading workbench.
 *
 * The card appears above the library until DSH's credential store reports a
 * `DEEPSEEK_API_KEY`. Saving writes the key through the Host into DSH's
 * credential store; the browser only receives presence/source metadata, never
 * the stored value back.
 */
export function ModelSetup(props: ModelSetupProps): React.ReactElement | null {
  const [phase, setPhase] = React.useState<Phase>('loading')
  const [status, setStatus] = React.useState<ModelSetupStatus | undefined>(undefined)
  const [reloadToken, setReloadToken] = React.useState(0)
  const [editing, setEditing] = React.useState(false)
  const [keyInput, setKeyInput] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState('')
  const [notice, setNotice] = React.useState('')
  const [confirmClear, setConfirmClear] = React.useState(false)

  React.useEffect(() => {
    let cancelled = false
    setPhase('loading')
    setError('')
    void callSetup<ModelSetupStatus>(props.connection, 'model.status', {})
      .then((next) => {
        if (cancelled) return
        setStatus(next)
        setPhase('ready')
      })
      .catch((reason: unknown) => {
        if (cancelled) return
        setError(errorMessage(reason))
        setPhase('error')
      })
    return () => {
      cancelled = true
    }
  }, [props.connection, reloadToken])

  const save = React.useCallback(async () => {
    if (busy) return
    if (keyInput.trim().length === 0) {
      setError('请先粘贴 DeepSeek API 密钥')
      return
    }
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const next = await callSetup<ModelSetupStatus>(props.connection, 'model.setApiKey', {
        apiKey: keyInput,
      })
      setStatus(next)
      setPhase('ready')
      setKeyInput('')
      setEditing(false)
      setConfirmClear(false)
      setNotice(next.configured ? '已保存，AI 功能已就绪。' : '已保存。')
    } catch (reason: unknown) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }, [busy, keyInput, props.connection])

  const clear = React.useCallback(async () => {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const next = await callSetup<ModelSetupStatus>(props.connection, 'model.clearApiKey', {})
      setStatus(next)
      setPhase('ready')
      setEditing(false)
      setConfirmClear(false)
      setNotice(
        next.configured
          ? '已移除保存的密钥；仍在从环境变量读取。'
          : '已移除保存的密钥，AI 功能将暂停使用。',
      )
    } catch (reason: unknown) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }, [busy, props.connection])

  if (phase === 'loading' && status === undefined) return null

  if (phase === 'error') {
    return h(
      'div',
      {
        'data-rd-model-setup': 'error',
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          marginBottom: 10,
          fontSize: 12.5,
          color: colors.muted,
        },
      },
      h('span', { style: { color: '#b45309' } }, `无法读取 AI 配置：${error}`),
      h(
        'button',
        {
          type: 'button',
          style: linkButton,
          onClick: () => setReloadToken((token) => token + 1),
        },
        '重新检查',
      ),
    )
  }

  if (status === undefined) return null

  // Interlinear's main model can use any DSH provider. The DeepSeek key form
  // only belongs to the deepseek-official route; other providers keep their
  // credentials in DSH's own model settings.
  if (status.activeProvider !== undefined && status.activeProvider !== 'deepseek-official') {
    return h(
      'div',
      {
        'data-rd-model-setup': 'ready',
        style: {
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '4px 8px',
          marginBottom: 10,
          fontSize: 12.5,
          color: colors.muted,
        },
      },
      h('span', {
        'aria-hidden': 'true',
        style: {
          width: 7,
          height: 7,
          borderRadius: '50%',
          background: '#94a3b8',
          display: 'inline-block',
        },
      }),
      h('span', { style: { color: colors.fg, fontWeight: 600 } }, '当前主模型'),
      h('span', null, `${status.activeProvider} · ${status.model}`),
      h('span', null, '凭据与可用性由 DSH 模型设置管理'),
    )
  }

  const configured = status.configured
  const showKeyForm = !configured || editing

  const keyForm = h(
    'form',
    {
      onSubmit: (event: React.FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        void save()
      },
      'data-rd-api-key-form': '1',
      style: {
        display: 'flex',
        flexWrap: 'wrap',
        gap: 8,
        flex: '1 1 360px',
        justifyContent: 'flex-end',
      },
    },
    h('input', {
      type: 'password',
      name: 'deepseek-api-key',
      'data-rd-api-key-input': '1',
      'aria-label': 'DeepSeek API Key',
      autoComplete: 'off',
      autoCorrect: 'off',
      autoCapitalize: 'off',
      spellCheck: false,
      disabled: busy,
      maxLength: 512,
      placeholder: '粘贴 DeepSeek API 密钥（sk-…）',
      value: keyInput,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
        setKeyInput(event.target.value)
        if (error.length > 0) setError('')
      },
      style: inputStyle,
    }),
    h(
      'button',
      {
        type: 'submit',
        disabled: busy,
        'data-rd-api-key-save': '1',
        style: { ...primaryButton, opacity: busy ? 0.6 : 1 },
      },
      busy ? '正在保存…' : configured ? '保存新密钥' : '保存密钥',
    ),
    configured
      ? h(
          'button',
          {
            type: 'button',
            disabled: busy,
            style: secondaryButton,
            onClick: () => {
              setEditing(false)
              setKeyInput('')
              setError('')
              setConfirmClear(false)
            },
          },
          '取消',
        )
      : null,
  )

  const confirmRow =
    configured && editing && status.source === 'file' && status.canSave
      ? h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              marginTop: 8,
              fontSize: 12,
              color: colors.muted,
            },
          },
          confirmClear
            ? [
                h('span', { key: 'confirm-text' }, '确定移除已保存的密钥？移除后 AI 功能会停用。'),
                h(
                  'button',
                  {
                    key: 'confirm-clear',
                    type: 'button',
                    disabled: busy,
                    style: { ...linkButton, color: '#b42318' },
                    onClick: () => void clear(),
                  },
                  '确认移除',
                ),
                h(
                  'button',
                  {
                    key: 'cancel-clear',
                    type: 'button',
                    style: linkButton,
                    onClick: () => setConfirmClear(false),
                  },
                  '取消',
                ),
              ]
            : h(
                'button',
                {
                  type: 'button',
                  style: { ...linkButton, color: '#b42318' },
                  onClick: () => setConfirmClear(true),
                },
                '移除已保存的密钥',
              ),
        )
      : null

  if (showKeyForm) {
    const canSave = status.canSave
    return h(
      'div',
      {
        'data-rd-model-setup': configured ? 'editing' : 'needed',
        style: {
          marginBottom: 16,
          padding: canSave ? '14px 16px' : '12px 16px',
          borderRadius: 12,
          border: `1px solid ${canSave ? 'rgba(31, 111, 235, 0.35)' : colors.border}`,
          background: colors.surface,
        },
      },
      canSave
        ? h(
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
              { style: { flex: '1 1 300px', minWidth: 260 } },
              h(
                'div',
                { style: { fontSize: 14, fontWeight: 600 } },
                configured
                  ? '更换 DeepSeek API 密钥'
                  : '最后一步：填入 DeepSeek API Key，开启 AI 阅读',
              ),
              h(
                'div',
                { style: { fontSize: 12.5, color: colors.muted, marginTop: 4, lineHeight: 1.6 } },
                configured
                  ? `当前密钥${sourceLabel(status.source)}。粘贴新密钥后保存即可替换；旧密钥会从凭据库移除。`
                  : '只需要这一把密钥。它保存在这台电脑的 DSH 凭据库中，不会写入论文库，也不会随插件上传。',
              ),
            ),
            keyForm,
          )
        : h(
            'div',
            null,
            h(
              'div',
              { style: { fontSize: 14, fontWeight: 600 } },
              '还差一步：配置 DeepSeek API Key',
            ),
            h(
              'div',
              { style: { fontSize: 12.5, color: colors.muted, marginTop: 4, lineHeight: 1.6 } },
              '当前 DSH 没有可用的凭据存储，无法在这里保存密钥。请在 DSH 设置 → 模型 中配置 DeepSeek 官方 API 密钥，然后点击“重新检查”。',
            ),
            h(
              'button',
              {
                type: 'button',
                style: { ...secondaryButton, marginTop: 8 },
                onClick: () => setReloadToken((token) => token + 1),
              },
              '重新检查',
            ),
          ),
      canSave && !configured
        ? h(
            'div',
            { style: { fontSize: 12, color: colors.muted, marginTop: 8, lineHeight: 1.6 } },
            '还没有密钥？到 platform.deepseek.com 创建一个；翻译、问 AI 和摘要共用这把密钥。',
          )
        : null,
      confirmRow,
      error.length > 0
        ? h(
            'div',
            { role: 'alert', style: { fontSize: 12.5, color: '#b42318', marginTop: 8 } },
            error,
          )
        : null,
      notice.length > 0 && configured
        ? h(
            'div',
            { role: 'status', style: { fontSize: 12.5, color: colors.muted, marginTop: 8 } },
            notice,
          )
        : null,
    )
  }

  return h(
    'div',
    {
      'data-rd-model-setup': 'ready',
      style: {
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '4px 8px',
        marginBottom: 10,
        fontSize: 12.5,
        color: colors.muted,
      },
    },
    h('span', {
      'aria-hidden': 'true',
      style: {
        width: 7,
        height: 7,
        borderRadius: '50%',
        background: '#22c55e',
        display: 'inline-block',
      },
    }),
    h('span', { style: { color: '#15803d', fontWeight: 600 } }, 'AI 已就绪'),
    h('span', null, `DeepSeek 官方 API · ${status.model}`),
    h('span', null, `密钥${sourceLabel(status.source)}`),
    notice.length > 0 ? h('span', { role: 'status', style: { color: '#15803d' } }, notice) : null,
    h('span', { style: { flex: 1 } }),
    status.canSave
      ? h(
          'button',
          {
            type: 'button',
            style: linkButton,
            onClick: () => {
              setEditing(true)
              setConfirmClear(false)
              setNotice('')
              setError('')
            },
          },
          '更换密钥',
        )
      : null,
  )
}
