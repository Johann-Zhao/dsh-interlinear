import * as React from 'react'
import {
  type ClientConnection,
  type ClientRpcResult,
  type PingResult,
  RPC_CHANNEL,
} from '../shared/rpc.js'

const h = React.createElement

/** Display name / panel id; `main.key` must equal `sidebar.panellist.id`. */
const NS = 'research-desk'
const PANEL_ID = 'research-desk'

/** Services this Client half asks for before activation (verified against DSH shell). */
export const inject = ['slots', 'locale', 'connection'] as const

const zh = {
  'tab.label': '科研工作台',
  'page.title': '科研工作台',
  'page.subtitle': '把一篇论文真正读懂，而不是囤五十篇。',
  'bridge.ok': '插件桥接正常',
  'bridge.loading': '正在连接 Host…',
  'bridge.error': '插件桥接不可用',
  'bridge.unavailable': 'DSH 连接服务不可用',
  'field.dataRoot': '数据目录',
  'field.version': '插件版本',
  'field.time': 'Host 时间',
}

const en = {
  'tab.label': 'Research Desk',
  'page.title': 'Research Desk',
  'page.subtitle': 'Read one paper properly, not fifty badly.',
  'bridge.ok': 'Plugin bridge is working',
  'bridge.loading': 'Connecting to Host…',
  'bridge.error': 'Plugin bridge is unavailable',
  'bridge.unavailable': 'DSH connection service is unavailable',
  'field.dataRoot': 'Data directory',
  'field.version': 'Plugin version',
  'field.time': 'Host time',
}

interface SlotOptions {
  name: string
  id?: string
  key?: string
  order?: number
  label?: string | (() => string)
  locale?: string
  inject?: () => Record<string, unknown>
}

interface SlotsService {
  inject(ownerKey: string, register: () => unknown): () => void
  register(options: SlotOptions, component: React.ComponentType<Record<string, unknown>>): unknown
}

interface LocaleService {
  register(
    namespace: string,
    dictionaries: { zh: Record<string, string>; en: Record<string, string> },
  ): () => void
  bind(namespace: string): (key: string) => string
}

interface ClientPluginContext {
  get(name: string): unknown
  effect?: (create: () => void | (() => void), label?: string) => unknown
  slots?: SlotsService
  locale?: LocaleService
}

const colors = {
  fg: 'var(--dsw-alias-label-primary, #1f2328)',
  muted: 'var(--dsw-alias-label-secondary, #57606a)',
  border: 'var(--dsw-alias-border-default, rgba(31, 35, 40, 0.15))',
  surface: 'var(--dsw-alias-bg-surface, rgba(127, 127, 127, 0.06))',
  accent: 'var(--dsw-alias-brand-primary, #1f6feb)',
}

/** Sidebar entry icon. The shell owns the button, tooltip and active state. */
function DeskIcon(props: { size?: number; active?: boolean }): React.ReactElement {
  const size = props.size ?? 18
  return h(
    'svg',
    {
      width: size,
      height: size,
      viewBox: '0 0 24 24',
      fill: 'none',
      'aria-hidden': true,
      style: { display: 'block', color: 'currentColor', opacity: props.active ? 1 : 0.78 },
    },
    h('rect', {
      x: 3,
      y: 4,
      width: 18,
      height: 16,
      rx: 2.5,
      stroke: 'currentColor',
      strokeWidth: 1.6,
    }),
    h('path', {
      d: 'M7 8h6M7 12h10M7 16h8',
      stroke: 'currentColor',
      strokeWidth: 1.6,
      strokeLinecap: 'round',
    }),
    h('circle', { cx: 17.5, cy: 16.5, r: 3, stroke: 'currentColor', strokeWidth: 1.6 }),
  )
}

type BridgeState =
  | { status: 'loading' }
  | { status: 'ok'; ping: PingResult }
  | { status: 'error'; message: string }

function useBridge(
  connection: ClientConnection | undefined,
  t: (key: string) => string,
): BridgeState {
  const [state, setState] = React.useState<BridgeState>({ status: 'loading' })
  React.useEffect(() => {
    let cancelled = false
    if (connection === undefined || typeof connection.rpc?.call !== 'function') {
      setState({ status: 'error', message: t('bridge.unavailable') })
      return
    }
    void (async () => {
      try {
        const response = (await connection.rpc.call(
          RPC_CHANNEL,
          'ping',
          {},
        )) as ClientRpcResult<PingResult>
        if (cancelled) return
        if (response.ok) setState({ status: 'ok', ping: response.value })
        else setState({ status: 'error', message: response.error.message })
      } catch (error) {
        if (cancelled) return
        setState({
          status: 'error',
          message: error instanceof Error ? error.message : String(error),
        })
      }
    })()
    return () => {
      cancelled = true
    }
  }, [connection, t])
  return state
}

interface WorkbenchProps {
  connection?: ClientConnection
  t?: (key: string) => string
}

function Workbench(props: WorkbenchProps): React.ReactElement {
  const t = props.t ?? ((key: string) => key)
  const bridge = useBridge(props.connection, t)
  const statusText =
    bridge.status === 'ok'
      ? t('bridge.ok')
      : bridge.status === 'loading'
        ? t('bridge.loading')
        : t('bridge.error')
  return h(
    'div',
    { style: { padding: '32px 40px', maxWidth: 880, color: colors.fg, fontFamily: 'inherit' } },
    h('h1', { style: { fontSize: 24, margin: '0 0 8px' } }, t('page.title')),
    h('p', { style: { margin: '0 0 24px', color: colors.muted } }, t('page.subtitle')),
    h(
      'section',
      {
        style: {
          border: `1px solid ${colors.border}`,
          borderRadius: 10,
          padding: '16px 20px',
          background: colors.surface,
        },
      },
      h('h2', { style: { fontSize: 16, margin: '0 0 12px' } }, statusText),
      bridge.status === 'ok'
        ? h(
            'dl',
            {
              style: {
                display: 'grid',
                gridTemplateColumns: '120px 1fr',
                gap: '8px 16px',
                margin: 0,
              },
            },
            h('dt', { style: { color: colors.muted } }, t('field.dataRoot')),
            h('dd', { style: { margin: 0, wordBreak: 'break-all' } }, bridge.ping.dataRoot),
            h('dt', { style: { color: colors.muted } }, t('field.version')),
            h('dd', { style: { margin: 0 } }, bridge.ping.version),
            h('dt', { style: { color: colors.muted } }, t('field.time')),
            h('dd', { style: { margin: 0 } }, bridge.ping.time),
          )
        : h(
            'p',
            {
              style: {
                margin: 0,
                color: bridge.status === 'error' ? colors.accent : colors.muted,
              },
            },
            bridge.status === 'error' ? bridge.message : '…',
          ),
    ),
  )
}

/**
 * Client half entry point.
 * M1 scope: sidebar icon + main page + Host bridge round-trip. The reader,
 * library and translation panes arrive after the M1 PDF spike passes.
 */
export function apply(ctx: ClientPluginContext): void {
  const slots = ctx.slots ?? (ctx.get('slots') as SlotsService | undefined)
  if (slots === undefined) return

  const locale = ctx.locale ?? (ctx.get('locale') as LocaleService | undefined)
  if (locale !== undefined) {
    ctx.effect?.(() => locale.register(NS, { zh, en }), 'research-desk: locale')
  }
  const t = locale?.bind?.(NS) ?? ((key: string) => key)
  const connection = ctx.get('connection') as ClientConnection | undefined

  slots.inject('main', () =>
    slots.inject('sidebar.panellist', () => {
      const stopMain = slots.register(
        { name: 'main', key: PANEL_ID, locale: NS, inject: () => ({ t, connection }) },
        Workbench as React.ComponentType<Record<string, unknown>>,
      )
      let stopIcon: unknown
      try {
        stopIcon = slots.register(
          {
            name: 'sidebar.panellist',
            id: PANEL_ID,
            order: 100,
            label: () => t('tab.label'),
            locale: NS,
          },
          DeskIcon as React.ComponentType<Record<string, unknown>>,
        )
      } catch (error) {
        if (typeof stopMain === 'function') stopMain()
        throw error
      }
      return () => {
        if (typeof stopIcon === 'function') stopIcon()
        if (typeof stopMain === 'function') stopMain()
      }
    }),
  )
}
