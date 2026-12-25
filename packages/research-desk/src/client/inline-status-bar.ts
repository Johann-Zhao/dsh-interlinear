import * as React from 'react'
import type { InlineToolbarModel } from './bilingual/toolbar-status.js'
import {
  type InlineReadingSide,
  inlineReadingSwitch,
  type ReaderToolbarColors,
} from './reader-toolbar-controls.js'

const h = React.createElement

const STATUS_TITLE =
  '左页为原始 PDF；右页按原阅读顺序重排为可读中文，图、表和公式保留原页图形。点击「重译本页」会重新请求本页全部译文。'

/**
 * R02: the bar is a single stable-height line. Text never wraps (it ellipsizes to
 * its title) and action buttons never shrink, so progress strings, stop/retry/redo
 * appearing or disappearing cannot change the height above the pages. In focus
 * reading it is rendered INSIDE the sticky focus top bar (its previous own
 * `position: sticky` lived inside an overflow-hidden pane and never stuck).
 */
export interface InlineStatusBarReadingSwitch {
  visible: boolean
  activeSide: InlineReadingSide
  onChooseSide: (side: InlineReadingSide) => void
}

export interface InlineStatusBarProps {
  /** Focus reading pins the bar above the pages; normal reading embeds it in sticky chrome. */
  inFocus: boolean
  colors: ReaderToolbarColors
  currentPage: number
  /** Snapshot from `inlineToolbarModel`; `detail` carries the concrete error tooltip. */
  model: InlineToolbarModel
  hasReferences: boolean
  includeReferences: boolean
  readingSwitch: InlineStatusBarReadingSwitch
  onStop: () => void
  onToggleReferences: () => void
  onRetry: () => void
  onRedo: () => void
}

/**
 * T03/R03: translation progress plus the controls that are real for the current
 * snapshot (stop, translate references, retry, redo and the focus-only reading
 * switch). Extracted from the workbench render helper with the same node order,
 * labels, data attributes, aria state, styles and handlers.
 */
export function inlineStatusBar(props: InlineStatusBarProps): React.ReactElement {
  const {
    inFocus,
    colors,
    currentPage,
    model,
    hasReferences,
    includeReferences,
    readingSwitch,
    onStop,
    onToggleReferences,
    onRetry,
    onRedo,
  } = props
  const statusColor =
    model.tone === 'error'
      ? '#b42318'
      : model.tone === 'busy'
        ? '#1f4f99'
        : model.tone === 'muted'
          ? colors.muted
          : '#1a7f37'
  const actionStyle = {
    padding: '3px 9px',
    borderRadius: 6,
    border: `1px solid ${colors.border}`,
    background: '#fff',
    color: '#24292f',
    cursor: 'pointer',
    fontSize: 12,
    whiteSpace: 'nowrap',
    flexShrink: 0,
  }
  return h(
    'div',
    {
      'data-rd-inline-toolbar': inFocus ? 'focus' : 'reader',
      style: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 10,
        flexWrap: 'nowrap',
        minHeight: 32,
        boxSizing: 'border-box',
        padding: '4px 8px',
        fontSize: 12,
        color: colors.muted,
        ...(inFocus
          ? {
              padding: '4px 12px 8px',
              background: 'var(--dsw-alias-bg-base, #fff)',
              borderBottom: `1px solid ${colors.border}`,
            }
          : {}),
      },
    },
    h(
      'span',
      {
        'data-rd-inline-status': currentPage,
        title: model.detail ?? STATUS_TITLE,
        'aria-live': 'polite',
        'aria-busy': model.busy ? true : undefined,
        style: {
          color: statusColor,
          fontWeight: 600,
          minWidth: 0,
          flex: '0 1 auto',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        },
      },
      model.label,
    ),
    inFocus
      ? inlineReadingSwitch({
          visible: readingSwitch.visible,
          placement: 'inline',
          activeSide: readingSwitch.activeSide,
          colors,
          onChooseSide: readingSwitch.onChooseSide,
        })
      : null,
    model.canStop
      ? h(
          'button',
          {
            type: 'button',
            'data-rd-inline-stop': currentPage,
            title: '停止继续发送本页批次；已经通过的译文会保留',
            onClick: onStop,
            style: actionStyle,
          },
          '停止',
        )
      : null,
    hasReferences
      ? h(
          'label',
          { style: { cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0 } },
          h('input', {
            type: 'checkbox',
            checked: includeReferences,
            onChange: onToggleReferences,
            style: { marginRight: 4 },
          }),
          '也翻译参考文献正文',
        )
      : null,
    model.canRetry
      ? h(
          'button',
          {
            type: 'button',
            'data-rd-inline-retry': currentPage,
            title: model.detail ?? '只补译尚未完成的段落；已通过检查的译文不会重发',
            onClick: onRetry,
            style: actionStyle,
          },
          model.retryLabel ?? '补译剩余未完成段落',
        )
      : null,
    model.canRedo
      ? h(
          'button',
          {
            type: 'button',
            'data-rd-inline-redo': currentPage,
            title: '只重新翻译本页；其他页与缩放不会受影响',
            onClick: onRedo,
            style: actionStyle,
          },
          '重译本页',
        )
      : null,
  )
}
