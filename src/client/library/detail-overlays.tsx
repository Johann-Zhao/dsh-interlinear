import * as React from 'react'
import type { ReadingStatus } from '../../shared/vault.js'
import type {
  WorkspaceDetail,
  WorkspacePageResult,
  WorkspacePaper,
} from '../../shared/workspace.js'
import { DetailHeader } from './detail-header.js'
import { DetailTabBar } from './detail-tabs.js'
import { formatDetailEmptyHint, type LibraryLayoutPlan } from './layout.js'
import type { DetailTab } from './store.js'
import { COLORS, SMALL_TEXT } from './view-theme.js'

const h = React.createElement

/** Position/trigger snapshot owned by the main workspace for its row context menu. */
export interface RowMenuState {
  paperId: string
  x: number
  y: number
  trigger: 'button' | 'context'
}

/** Only fields the reset confirmation needs from a parent-owned pending request. */
export interface ResetDialogRequest {
  paperId: string
  mode: 'quick' | 'form'
}

export interface OverlayUi {
  rowMenu: RowMenuState | null
  pendingReset: ResetDialogRequest | null
  mutationBusy: boolean
  formBusy: boolean
}

export interface RowMenuProps {
  ui: Pick<OverlayUi, 'rowMenu' | 'mutationBusy'>
  items: readonly WorkspacePaper[]
  detail: WorkspaceDetail | null
  menuRef: React.Ref<HTMLDivElement>
  onClose: () => void
  onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => void
  onQuickStatus: (paper: WorkspacePaper, status: ReadingStatus) => void
  onCopyPaperLink: (paper: WorkspacePaper) => void
}

/** Fixed-position row action layer. Focus restoration/escape handling stay in the parent. */
export function RowMenu(props: RowMenuProps): React.ReactNode {
  const menu = props.ui.rowMenu
  if (menu === null) return null
  const paper =
    props.items.find((item) => item.id === menu.paperId) ??
    (props.detail?.id === menu.paperId ? props.detail : undefined)
  if (paper === undefined) return null
  const closeThen = (action: () => void): void => {
    props.onClose()
    action()
  }
  return h(
    React.Fragment,
    { key: 'row-menu-layer' },
    h('div', {
      key: 'row-menu-backdrop',
      'aria-hidden': true,
      style: { position: 'fixed', inset: 0, zIndex: 55, background: 'transparent' },
      onMouseDown: (event: React.MouseEvent) => {
        event.preventDefault()
        props.onClose()
      },
    }),
    h(
      'div',
      {
        key: 'row-menu',
        ref: props.menuRef,
        id: 'lib-row-menu',
        role: 'menu',
        'aria-label': `更多操作：${paper.title}`,
        onKeyDown: props.onKeyDown,
        style: {
          position: 'fixed',
          left: menu.x,
          top: menu.y,
          zIndex: 56,
          width: 210,
          maxWidth: 'calc(100vw - 16px)',
          background: COLORS.solid,
          border: `1px solid ${COLORS.border}`,
          borderRadius: 8,
          boxShadow: '0 10px 28px rgba(0,0,0,0.2)',
          padding: 4,
          display: 'flex',
          flexDirection: 'column',
          gap: 1,
        },
      },
      h(
        'button',
        {
          type: 'button',
          role: 'menuitem',
          tabIndex: -1,
          className: 'lib-menu-item',
          disabled: paper.status === '已读' || props.ui.mutationBusy,
          onClick: () => closeThen(() => props.onQuickStatus(paper, '已读')),
        },
        paper.status === '已读' ? '已是已读' : '标为已读',
      ),
      h(
        'button',
        {
          type: 'button',
          role: 'menuitem',
          tabIndex: -1,
          className: 'lib-menu-item',
          disabled: paper.status === '在读' || props.ui.mutationBusy,
          onClick: () => closeThen(() => props.onQuickStatus(paper, '在读')),
        },
        paper.status === '在读' ? '已是在读' : '标为在读',
      ),
      h('div', {
        role: 'separator',
        style: { height: 1, background: COLORS.border, margin: '3px 0' },
      }),
      h(
        'button',
        {
          type: 'button',
          role: 'menuitem',
          tabIndex: -1,
          className: 'lib-menu-item',
          onClick: () => closeThen(() => props.onCopyPaperLink(paper)),
        },
        '复制论文双链',
      ),
    ),
  )
}

export interface ResetDialogProps {
  ui: Pick<OverlayUi, 'pendingReset' | 'mutationBusy' | 'formBusy'>
  detail: WorkspaceDetail | null
  items: readonly WorkspacePaper[]
  cancelRef: React.Ref<HTMLButtonElement>
  onCancel: () => void
  onConfirm: () => void
}

/** Status/page reset confirmation dialog; protocol and draft writes stay parent-owned. */
export function ResetDialog(props: ResetDialogProps): React.ReactNode {
  const pending = props.ui.pendingReset
  if (pending === null) return null
  const detail = props.detail?.id === pending.paperId ? props.detail : undefined
  const paper = detail ?? props.items.find((item) => item.id === pending.paperId)
  const lastPage =
    detail?.lastPage ??
    (paper !== undefined && 'lastPage' in paper ? paper.lastPage : undefined) ??
    0
  const title = paper?.title ?? pending.paperId
  const isForm = pending.mode === 'form'
  const busy = isForm ? props.ui.formBusy : props.ui.mutationBusy
  return h(
    React.Fragment,
    { key: 'reset-layer' },
    h('div', {
      key: 'reset-backdrop',
      'aria-hidden': true,
      style: { position: 'fixed', inset: 0, zIndex: 80, background: 'rgba(0,0,0,0.32)' },
      onClick: props.onCancel,
    }),
    h(
      'div',
      {
        key: 'reset-dialog',
        role: 'alertdialog',
        'aria-modal': true,
        'aria-labelledby': 'lib-reset-title',
        'aria-describedby': 'lib-reset-desc',
        style: {
          position: 'fixed',
          zIndex: 81,
          top: '50%',
          left: '50%',
          transform: 'translate(-50%, -50%)',
          width: 'min(420px, calc(100vw - 32px))',
          background: COLORS.solid,
          border: `1px solid ${COLORS.border}`,
          borderRadius: 12,
          padding: 16,
          boxShadow: '0 16px 44px rgba(0,0,0,0.3)',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        },
      },
      h(
        'h3',
        { id: 'lib-reset-title', style: { margin: 0, fontSize: 15 } },
        '退回待读，并重置上次页码？',
      ),
      h(
        'p',
        {
          id: 'lib-reset-desc',
          style: { margin: 0, fontSize: 13, lineHeight: 1.65, overflowWrap: 'anywhere' },
        },
        `《${title}》上次读到第 ${lastPage} 页。退回「待读」时需要同时重置上次页码，否则下次刷新仍会按阅读页码显示为「在读」。`,
      ),
      h(
        'p',
        { style: { margin: 0, fontSize: 12, lineHeight: 1.6, color: COLORS.muted } },
        isForm
          ? '选择「重置页码并保存」会先写入状态和页码，再保存表单中的其他改动；选择「取消」不会写入任何修改，草稿会保留。'
          : '选择「重置页码并标为待读」会同时清空上次页码；选择「取消」不会写入任何修改。',
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            gap: 8,
            justifyContent: 'flex-end',
            flexWrap: 'wrap',
            marginTop: 2,
          },
        },
        h(
          'button',
          {
            ref: props.cancelRef,
            type: 'button',
            className: 'lib-btn',
            disabled: busy,
            onClick: props.onCancel,
          },
          '取消，不写入',
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'lib-btn lib-btn-primary',
            disabled: busy,
            onClick: props.onConfirm,
          },
          isForm ? '重置页码并保存' : '重置页码并标为待读',
        ),
      ),
    ),
  )
}

export interface DetailPaneUi {
  detailError: string | null
  detailLoading: boolean
  mutationBusy: boolean
  projectBusy: boolean
  projectPanelOpen: boolean
  projectNewName: string
  projectUsePapersTemplate: boolean
  projectPanelError: string | null
  narrowDetailOpen: boolean
}

export interface DetailPaneSession {
  selection: { focusedId?: string }
  detail: WorkspaceDetail | null
  tab: DetailTab
  result: WorkspacePageResult | null
}

export interface DetailPaneProps {
  session: DetailPaneSession
  ui: DetailPaneUi
  layout: Pick<LibraryLayoutPlan, 'compact' | 'narrow'>
  projectButtonRef: React.Ref<HTMLButtonElement>
  onBack: () => void
  onRetryDetail: (focusedId: string | undefined) => void
  onRetryRefresh: () => void
  onOpen: (id: string, target?: { page: number; highlightId?: string }) => void
  onOpenObsidian: (notePath: string) => void
  onRemoveProject: (key: string, title: string) => void
  onToggleProjectPanel: () => void
  onQuickStatus: (status: ReadingStatus) => void
  onProjectNameChange: (value: string) => void
  onCreateProject: () => void
  onUsePapersTemplateChange: (checked: boolean) => void
  onAddExisting: (key: string) => void
  onSelectTab: (tab: DetailTab) => void
  renderBody: (detail: WorkspaceDetail) => React.ReactNode
}

/** Right-hand detail states/header/tab shell. Request loading, draft refs and callbacks stay in main. */
export function DetailPane(props: DetailPaneProps): React.ReactElement {
  const session = props.session
  const ui = props.ui
  const layout = props.layout
  const focusedId = session.selection.focusedId
  const detail = session.detail
  if (focusedId === undefined) {
    return h(
      'div',
      {
        'data-rd-detail-empty': '1',
        style: {
          padding: layout.compact ? '10px 4px' : '12px 4px',
          fontSize: 12,
          color: COLORS.muted,
          lineHeight: 1.55,
          overflowWrap: 'anywhere',
        },
      },
      formatDetailEmptyHint(session.result !== null && session.result.totalAll > 0),
    )
  }
  if (detail === null || detail.id !== focusedId) {
    if (ui.detailError !== null && !ui.detailLoading) {
      return h(
        'div',
        {
          role: 'alert',
          style: {
            border: `1px solid ${COLORS.border}`,
            borderRadius: 10,
            padding: '18px 14px',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            minWidth: 0,
          },
        },
        h('strong', { style: { fontSize: 14 } }, '读取论文详情失败'),
        h(
          'div',
          { style: { ...SMALL_TEXT, color: COLORS.danger, overflowWrap: 'anywhere' } },
          ui.detailError,
        ),
        h(
          'div',
          null,
          h(
            'button',
            {
              type: 'button',
              className: 'lib-btn',
              onClick: () => {
                props.onRetryDetail(focusedId)
              },
            },
            '重试',
          ),
        ),
      )
    }
    return h(
      'div',
      {
        role: 'status',
        'aria-live': 'polite',
        'aria-busy': 'true',
        style: {
          border: `1px solid ${COLORS.border}`,
          borderRadius: 10,
          padding: '22px 16px',
          fontSize: 12,
          color: COLORS.muted,
        },
      },
      '正在读取论文笔记…',
    )
  }
  return h(
    'div',
    {
      style: {
        display: 'flex',
        flexDirection: 'column',
        gap: layout.compact ? 8 : 10,
        minWidth: 0,
      },
    },
    layout.narrow
      ? h(
          'button',
          {
            type: 'button',
            className: 'lib-btn',
            onClick: props.onBack,
            style: { alignSelf: 'flex-start' },
          },
          '← 返回列表',
        )
      : null,
    ui.detailError !== null
      ? h(
          'div',
          {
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
          h(
            'span',
            { style: { minWidth: 0, overflowWrap: 'anywhere' } },
            `刷新详情失败：${ui.detailError}（仍显示上次成功读取的内容）`,
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'lib-btn lib-btn-danger',
              onClick: () => {
                props.onRetryRefresh()
              },
            },
            '重试',
          ),
        )
      : null,
    h(DetailHeader, {
      detail,
      mutationBusy: ui.mutationBusy,
      detailLoading: ui.detailLoading,
      projectBusy: ui.projectBusy,
      projectPanelOpen: ui.projectPanelOpen,
      projectButtonRef: props.projectButtonRef,
      onOpen: props.onOpen,
      onOpenObsidian: props.onOpenObsidian,
      onRemoveProject: props.onRemoveProject,
      onToggleProjectPanel: props.onToggleProjectPanel,
      onQuickStatus: props.onQuickStatus,
      projectPanel: {
        projects: session.result?.projects ?? [],
        projectsLoaded: session.result !== null,
        projectBusy: ui.projectBusy,
        projectNewName: ui.projectNewName,
        usePapersTemplate: ui.projectUsePapersTemplate,
        panelError: ui.projectPanelError,
        onAddExisting: props.onAddExisting,
        onNewProjectNameChange: props.onProjectNameChange,
        onCreateProject: props.onCreateProject,
        onUsePapersTemplateChange: props.onUsePapersTemplateChange,
      },
    }),
    h(DetailTabBar, { activeTab: session.tab, onSelectTab: props.onSelectTab }),
    h(
      'div',
      {
        id: 'lib-detail-tabpanel',
        role: 'tabpanel',
        'aria-labelledby': `lib-tab-${session.tab}`,
        tabIndex: 0,
        style: { minWidth: 0, outlineOffset: 2 },
      },
      props.renderBody(detail),
    ),
  )
}
