import * as React from 'react'
import type { ObsidianBaseStatus, WorkspacePageResult } from '../../shared/workspace.js'
import {
  formatCheckedAt,
  formatIssueLocation,
  formatVaultSource,
  libraryDisplayName,
} from './format.js'
import type { LibraryLayoutPlan } from './layout.js'
import { COLORS, MUTED_SMALL, SECTION_ROW, SMALL_TEXT } from './view-theme.js'

const h = React.createElement

export interface ChromeUi {
  infoOpen: boolean
  importOpen: boolean
  queryLoading: boolean
  queryError: string | null
  focusNotice: { message: string } | null
  notice: { kind: 'info' | 'success' | 'error'; text: string } | null
  baseStatus: ObsidianBaseStatus | null
  baseBusy: boolean
  baseError: string | null
  importBusy: boolean
  importNotice: string | null
  importError: string | null
}

export interface BaseAssetSectionProps {
  ui: Pick<ChromeUi, 'baseStatus' | 'baseBusy' | 'baseError'>
  onInstall: () => void
  onRefresh: () => void
}

/** Text describing the optional Obsidian Base state for the info dialog. */
export function baseAssetDescription(status: ObsidianBaseStatus | null, busy: boolean): string {
  let description: string
  if (status === null) {
    description = busy ? '正在检查论文库 Base…' : '尚未检查论文库 Base。'
  } else if (status.state === 'installed') {
    description =
      '已安装，内容与经验证模板一致。在 Obsidian 中打开它，可使用全部论文、继续阅读、待补信息、未归课题四个原生视图。'
  } else if (status.state === 'modified') {
    description = '已有同名 Base，但内容与经验证模板不同；这是现有文件，工作台没有覆盖。'
  } else if (status.state === 'blocked') {
    description = `未安装：${status.message}`
  } else {
    description =
      '可选：在 Obsidian 中启用自带的 Bases 后，可用它查看全部论文、继续阅读、待补信息和未归课题。工作台只新建下面这个文件，不修改 Obsidian 配置或已有文件。'
  }
  return description
}
export function BaseAssetSection(props: BaseAssetSectionProps): React.ReactElement {
  const status = props.ui.baseStatus
  const relativePath = status?.relativePath ?? 'Research/论文库.base'
  const description = baseAssetDescription(status, props.ui.baseBusy)
  return h(
    'div',
    {
      style: {
        borderTop: `1px solid ${COLORS.border}`,
        paddingTop: 8,
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        minWidth: 0,
      },
    },
    h(
      'div',
      { style: SECTION_ROW },
      h('strong', { style: { fontSize: 13 } }, 'Obsidian 原生论文库'),
      h('span', { style: MUTED_SMALL }, '可选 · 模板已在 1.14.4 验证'),
    ),
    h(
      'span',
      { className: 'lib-mono', style: { fontSize: 11, color: COLORS.muted } },
      relativePath,
    ),
    h('span', { style: SMALL_TEXT }, description),
    props.ui.baseError !== null
      ? h(
          'div',
          { role: 'alert', style: { fontSize: 12, color: COLORS.danger, lineHeight: 1.55 } },
          props.ui.baseError,
        )
      : null,
    status !== null && status.canInstall
      ? h(
          'div',
          { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
          h(
            'button',
            {
              type: 'button',
              className: 'lib-btn',
              disabled: props.ui.baseBusy,
              onClick: () => void props.onInstall(),
            },
            props.ui.baseBusy ? '正在安装…' : '安装论文库 Base',
          ),
          h('span', { style: MUTED_SMALL }, '已有同名文件时不会覆盖'),
        )
      : null,
    status === null && props.ui.baseError !== null && !props.ui.baseBusy
      ? h(
          'button',
          {
            type: 'button',
            className: 'lib-btn',
            style: { alignSelf: 'flex-start' },
            onClick: () => void props.onRefresh(),
          },
          '重新检查',
        )
      : null,
  )
}

export interface InfoPopoverProps {
  ui: Pick<ChromeUi, 'baseStatus' | 'baseBusy' | 'baseError'>
  result: WorkspacePageResult | null
  onClose: () => void
  onInstallBase: () => void
  onRefreshBase: () => void
}

export function InfoPopover(props: InfoPopoverProps): React.ReactNode {
  const result = props.result
  const vault = result?.vault
  const issues = result?.issues ?? []
  const row = (label: string, value: React.ReactNode): React.ReactElement =>
    h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 } },
      h('span', { style: MUTED_SMALL }, label),
      h(
        'span',
        { style: { fontSize: 12, overflowWrap: 'anywhere', wordBreak: 'break-word' } },
        value,
      ),
    )
  return h(
    React.Fragment,
    { key: 'info-layer' },
    h('div', {
      key: 'info-backdrop',
      'aria-hidden': true,
      style: { position: 'fixed', inset: 0, zIndex: 40 },
      onClick: () => props.onClose(),
    }),
    h(
      'div',
      {
        key: 'info-panel',
        id: 'lib-vault-info',
        role: 'dialog',
        'aria-label': '论文库信息',
        style: {
          position: 'absolute',
          left: 0,
          top: 'calc(100% + 6px)',
          zIndex: 41,
          width: 'min(440px, calc(100vw - 24px))',
          maxHeight: '70vh',
          overflowY: 'auto',
          background: COLORS.solid,
          border: `1px solid ${COLORS.border}`,
          borderRadius: 10,
          padding: '12px 14px',
          boxShadow: '0 10px 28px rgba(0,0,0,0.18)',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          minWidth: 0,
        },
      },
      h(
        'div',
        { style: SECTION_ROW },
        h('strong', { style: { fontSize: 13 } }, '论文库信息'),
        h(
          'button',
          { type: 'button', className: 'lib-btn', onClick: () => props.onClose() },
          '关闭',
        ),
      ),
      row('实际位置', vault?.root ?? '尚未读取论文库'),
      vault === undefined ? null : row('Research 目录', vault.researchRoot),
      row('来源', formatVaultSource(vault?.source)),
      row('最近检查时间', formatCheckedAt(vault?.checkedAt)),
      row(
        '总唯一论文数',
        result === null || result === undefined ? '尚未读取' : `${result.totalAll} 篇`,
      ),
      row('异常数', result === null || result === undefined ? '尚未读取' : `${issues.length} 项`),
      result === null || result === undefined
        ? null
        : issues.length === 0
          ? h('div', { style: SMALL_TEXT }, '未发现异常。')
          : h(
              'ul',
              {
                style: {
                  margin: 0,
                  padding: 0,
                  listStyle: 'none',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                },
              },
              issues.map((issue, index) =>
                h(
                  'li',
                  {
                    key: `${issue.code}-${index}`,
                    style: {
                      borderTop: `1px solid ${COLORS.border}`,
                      paddingTop: 6,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 2,
                      minWidth: 0,
                    },
                  },
                  h(
                    'span',
                    {
                      style: {
                        fontSize: 12,
                        color: issue.severity === 'blocking' ? COLORS.danger : COLORS.fg,
                        lineHeight: 1.5,
                        overflowWrap: 'anywhere',
                      },
                    },
                    `${issue.severity === 'blocking' ? '阻断' : '提醒'}：${issue.message}`,
                  ),
                  h(
                    'span',
                    { className: 'lib-mono', style: { color: COLORS.muted } },
                    formatIssueLocation(issue),
                  ),
                ),
              ),
            ),
      h(BaseAssetSection, {
        ui: props.ui,
        onInstall: props.onInstallBase,
        onRefresh: props.onRefreshBase,
      }),
    ),
  )
}

export interface TopbarProps {
  ui: Pick<
    ChromeUi,
    'infoOpen' | 'importOpen' | 'queryLoading' | 'baseStatus' | 'baseBusy' | 'baseError'
  >
  result: WorkspacePageResult | null
  draftQ: string
  layout: Pick<LibraryLayoutPlan, 'topbarGap' | 'wide'>
  hasConnection: boolean
  infoButtonRef: React.Ref<HTMLButtonElement>
  searchRef: React.Ref<HTMLInputElement>
  importButtonRef: React.Ref<HTMLButtonElement>
  onToggleInfo: () => void
  onInfoClose: () => void
  onInstallBase: () => void
  onRefreshBase: () => void
  onSubmitSearch: () => void
  onSearchDraftChange: (value: string) => void
  onSearchCompositionStart: () => void
  onSearchCompositionEnd: () => void
  onSearchKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void
  onRefresh: () => void
  onToggleImportPanel: () => void
  renderImportPanel: () => React.ReactNode
}

export function Topbar(props: TopbarProps): React.ReactElement {
  const libraryName = libraryDisplayName(props.result?.vault.root)
  return h(
    'header',
    {
      key: 'topbar',
      style: {
        display: 'flex',
        alignItems: 'center',
        gap: props.layout.topbarGap,
        flexWrap: 'wrap',
        minWidth: 0,
        position: 'relative',
      },
    },
    h(
      'div',
      { key: 'info', style: { position: 'relative', minWidth: 0, maxWidth: '100%' } },
      h(
        'button',
        {
          ref: props.infoButtonRef,
          type: 'button',
          className: 'lib-btn',
          'aria-haspopup': 'dialog',
          'aria-expanded': props.ui.infoOpen,
          'aria-controls': 'lib-vault-info',
          title: '查看论文库位置、来源、检查时间和异常',
          onClick: props.onToggleInfo,
          style: {
            fontWeight: 600,
            maxWidth: '100%',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          },
        },
        `${libraryName} `,
        h('span', { 'aria-hidden': true, style: { marginLeft: 3, color: COLORS.muted } }, '▾'),
      ),
      props.ui.infoOpen
        ? h(InfoPopover, {
            ui: props.ui,
            result: props.result,
            onClose: props.onInfoClose,
            onInstallBase: props.onInstallBase,
            onRefreshBase: props.onRefreshBase,
          })
        : null,
    ),
    h(
      'form',
      {
        key: 'search',
        role: 'search',
        onSubmit: (event: React.FormEvent<HTMLFormElement>) => {
          event.preventDefault()
          props.onSubmitSearch()
        },
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          flex: '1 1 230px',
          minWidth: 0,
          maxWidth: props.layout.wide ? 520 : '100%',
        },
      },
      h('input', {
        ref: props.searchRef,
        type: 'search',
        className: 'lib-input',
        value: props.draftQ,
        placeholder: '搜标题、作者、别名、标签或 DOI（Enter 提交）',
        'aria-label': '搜索论文',
        'aria-controls': 'lib-paper-list',
        onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
          props.onSearchDraftChange(event.target.value),
        onCompositionStart: () => {
          props.onSearchCompositionStart()
        },
        onCompositionEnd: () => {
          props.onSearchCompositionEnd()
        },
        onKeyDown: props.onSearchKeyDown,
        style: { flex: 1, minWidth: 0, padding: '5px 8px' },
      }),
      h('button', { type: 'submit', className: 'lib-btn', title: '提交搜索（Enter）' }, '搜索'),
    ),
    h(
      'button',
      {
        key: 'refresh',
        type: 'button',
        className: 'lib-btn',
        disabled: props.ui.queryLoading || !props.hasConnection,
        title: '重新读取当前知识库的磁盘内容',
        onClick: props.onRefresh,
      },
      props.ui.queryLoading && props.result !== null ? '刷新中…' : '刷新',
    ),
    h(
      'div',
      { key: 'import', style: { position: 'relative' } },
      h(
        'button',
        {
          ref: props.importButtonRef,
          type: 'button',
          className: 'lib-btn lib-btn-primary',
          'aria-haspopup': 'dialog',
          'aria-expanded': props.ui.importOpen,
          'aria-controls': 'lib-import-menu',
          title: '导入 PDF 文件、文件夹或按路径导入',
          onClick: props.onToggleImportPanel,
        },
        '导入 ',
        h('span', { 'aria-hidden': true, style: { marginLeft: 3 } }, '▾'),
      ),
      props.ui.importOpen ? props.renderImportPanel() : null,
    ),
  )
}

export interface BannersProps {
  ui: Pick<
    ChromeUi,
    | 'importBusy'
    | 'importNotice'
    | 'importError'
    | 'queryError'
    | 'queryLoading'
    | 'focusNotice'
    | 'notice'
  >
  importProgress?: string
  importResult: React.ReactNode
  hasResult: boolean
  onClearImportError: () => void
  onClearFocusNotice: () => void
  onClearNotice: () => void
  onRetryQuery: () => void
}

export function Banners(props: BannersProps): React.ReactElement | null {
  const items: React.ReactNode[] = []
  const progress = props.importProgress
  if (
    (progress !== undefined && progress.length > 0) ||
    props.ui.importBusy ||
    props.ui.importNotice !== null
  ) {
    const text =
      progress !== undefined && progress.length > 0
        ? progress
        : props.ui.importBusy
          ? '正在导入，请稍候…'
          : props.ui.importNotice
    if (text !== null && text !== undefined && text.length > 0) {
      items.push(
        h(
          'div',
          {
            key: 'import-status',
            role: 'status',
            'aria-live': 'polite',
            style: { fontSize: 12, color: COLORS.accent, lineHeight: 1.5 },
          },
          text,
        ),
      )
    }
  }
  const importResult = props.importResult
  if (importResult !== null) items.push(importResult)
  if (props.ui.importError !== null) {
    items.push(
      h(
        'div',
        {
          key: 'import-error',
          role: 'alert',
          style: {
            display: 'flex',
            gap: 8,
            alignItems: 'flex-start',
            flexWrap: 'wrap',
            fontSize: 12,
            color: COLORS.danger,
            lineHeight: 1.5,
          },
        },
        h(
          'span',
          { style: { minWidth: 0, overflowWrap: 'anywhere' } },
          `导入失败：${props.ui.importError}`,
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'lib-link',
            onClick: () => props.onClearImportError(),
          },
          '关闭提示',
        ),
      ),
    )
  }
  if (props.ui.queryError !== null && props.hasResult) {
    items.push(
      h(
        'div',
        {
          key: 'query-error',
          role: 'alert',
          style: {
            display: 'flex',
            gap: 8,
            alignItems: 'center',
            flexWrap: 'wrap',
            fontSize: 12,
            color: COLORS.danger,
            lineHeight: 1.5,
          },
        },
        h('span', null, `读取论文库失败：${props.ui.queryError}（仍显示上次成功读取的内容）`),
        h(
          'button',
          {
            type: 'button',
            className: 'lib-btn lib-btn-danger',
            disabled: props.ui.queryLoading,
            onClick: () => {
              props.onRetryQuery()
            },
          },
          '重试',
        ),
      ),
    )
  }
  if (props.ui.focusNotice !== null) {
    items.push(
      h(
        'div',
        {
          key: 'focus-notice',
          role: 'status',
          style: {
            display: 'flex',
            gap: 8,
            alignItems: 'center',
            flexWrap: 'wrap',
            fontSize: 12,
            color: COLORS.fg,
            background: COLORS.surface,
            borderRadius: 6,
            padding: '4px 8px',
            lineHeight: 1.5,
          },
        },
        h('span', null, props.ui.focusNotice.message),
        h(
          'button',
          {
            type: 'button',
            className: 'lib-link',
            onClick: () => props.onClearFocusNotice(),
          },
          '知道了',
        ),
      ),
    )
  }
  if (props.ui.notice !== null) {
    const kind = props.ui.notice.kind
    items.push(
      h(
        'div',
        {
          key: 'notice',
          role: kind === 'error' ? 'alert' : 'status',
          style: {
            display: 'flex',
            gap: 8,
            alignItems: 'center',
            flexWrap: 'wrap',
            fontSize: 12,
            lineHeight: 1.5,
            color:
              kind === 'error' ? COLORS.danger : kind === 'success' ? COLORS.success : COLORS.muted,
            background: COLORS.surface,
            borderRadius: 6,
            padding: '4px 8px',
          },
        },
        h('span', { style: { minWidth: 0, overflowWrap: 'anywhere' } }, props.ui.notice.text),
        h(
          'button',
          { type: 'button', className: 'lib-link', onClick: () => props.onClearNotice() },
          '关闭',
        ),
      ),
    )
  }
  if (items.length === 0) return null
  return h(
    'div',
    { key: 'banners', style: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 } },
    ...items,
  )
}
