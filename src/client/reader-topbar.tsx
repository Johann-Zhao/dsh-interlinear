import * as React from 'react'
import {
  type InlineReadingSide,
  inlineReadingSwitch,
  type ReaderToolbarColors,
} from './reader-toolbar-controls.js'

const h = React.createElement

export interface ReaderTopbarProps {
  inFocus: boolean
  focusReading: boolean
  colors: ReaderToolbarColors
  readerPaneWidth: number
  title: string
  pageCount: number
  currentPage: number
  topbarRef: React.RefObject<HTMLDivElement | null>
  zoomControls: React.ReactNode
  inlineMode: boolean
  narrowInline: boolean
  inlineReadingSide: InlineReadingSide
  onChooseInlineReadingSide: (side: InlineReadingSide) => void
  chatOpen: boolean
  readerMenuOpen: boolean
  menuRef: React.RefObject<HTMLDivElement | null>
  menuTriggerRef: React.RefObject<HTMLButtonElement | null>
  menuPlacement: { left: number; top: number } | undefined
  toolsOpen: boolean
  inlineToolbar: React.ReactNode
  onBack: () => void
  onToggleFocus: (next: boolean) => void
  onToggleInlineMode: () => void
  onToggleChat: () => void
  onToggleReaderMenu: () => void
  onToggleToolsMenu: () => void
  onPreviewNote: () => void
}

/** R02 reader chrome: sticky top bar plus the fixed notes menu and inline status slot. */
export function ReaderTopbar(props: ReaderTopbarProps): React.ReactElement {
  return h(
    'div',
    {
      'data-rd-reader-topbar': props.inFocus ? 'focus' : 'reader',
      ref: props.topbarRef,
      style: props.inFocus
        ? {
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            marginBottom: 8,
            flexWrap: 'wrap',
            // Keep title / exit / ask-AI reachable while scrolling a long page.
            position: 'sticky',
            top: 0,
            zIndex: 5,
            padding: '6px 0 8px',
            background: 'var(--dsw-alias-bg-base, #fff)',
          }
        : {
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            margin: '0 -20px 6px',
            padding: '8px 20px',
            position: 'sticky',
            top: 0,
            // R03: the bar stays clickable above overlay AI/thumbnail drawers
            // (65/66) and below selection UI (76) / self-test (80).
            zIndex: 68,
            background: 'var(--dsw-alias-bg-base, #fff)',
            borderBottom: `1px solid ${props.colors.border}`,
            flexWrap: 'wrap',
          },
    },
    props.inFocus
      ? null
      : h(
          'button',
          {
            type: 'button',
            'data-rd-reader-back': '1',
            onClick: () => props.onBack(),
            style: {
              padding: '3px 10px',
              borderRadius: 6,
              border: `1px solid ${props.colors.border}`,
              background: 'transparent',
              color: props.colors.muted,
              cursor: 'pointer',
              fontSize: 12,
              whiteSpace: 'nowrap',
              flexShrink: 0,
            },
          },
          '← 论文库',
        ),
    h(
      'h2',
      {
        style: {
          fontSize: props.inFocus ? 15 : 14,
          margin: 0,
          flex: '0 1 220px',
          minWidth: 0,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          // Narrow readers keep every primary control on one line and
          // rely on the library/notes for the full title.
          display:
            !props.inFocus && props.readerPaneWidth > 0 && props.readerPaneWidth < 1150
              ? 'none'
              : undefined,
        },
      },
      `阅读：${props.title}`,
    ),
    props.inFocus ? null : props.zoomControls,
    props.inFocus
      ? null
      : h(
          'button',
          {
            type: 'button',
            onClick: () => props.onToggleFocus(!props.focusReading),
            style: {
              padding: '3px 10px',
              borderRadius: 6,
              border: `1px solid ${props.colors.border}`,
              background: props.focusReading ? props.colors.accent : 'transparent',
              color: props.focusReading ? '#fff' : props.colors.muted,
              cursor: 'pointer',
              fontSize: 12,
              whiteSpace: 'nowrap',
              flexShrink: 0,
            },
          },
          props.focusReading ? '退出专注' : '专注阅读',
        ),
    props.inFocus
      ? h(
          'button',
          {
            type: 'button',
            onClick: () => props.onToggleFocus(false),
            style: {
              padding: '3px 10px',
              borderRadius: 6,
              border: `1px solid ${props.colors.border}`,
              background: 'transparent',
              color: props.colors.muted,
              cursor: 'pointer',
              fontSize: 12,
              flexShrink: 0,
              whiteSpace: 'nowrap',
            },
          },
          '退出专注阅读',
        )
      : null,
    h(
      'button',
      {
        type: 'button',
        onClick: props.onToggleInlineMode,
        title: props.inlineMode ? '退出左右对照，只保留原始 PDF' : '左侧原始 PDF，右侧原位中文译页',
        style: {
          padding: '3px 12px',
          borderRadius: 6,
          border: `1px solid ${props.colors.border}`,
          background: props.inlineMode ? props.colors.accent : 'transparent',
          color: props.inlineMode ? '#fff' : props.colors.fg,
          cursor: 'pointer',
          fontSize: 12,
          fontWeight: props.inlineMode ? 600 : 400,
          whiteSpace: 'nowrap',
          flexShrink: 0,
        },
      },
      props.inlineMode ? '退出对照' : '中英对照',
    ),
    props.inFocus
      ? null
      : inlineReadingSwitch({
          visible: props.inlineMode && props.narrowInline,
          placement: 'sticky',
          activeSide: props.inlineReadingSide,
          colors: props.colors,
          onChooseSide: props.onChooseInlineReadingSide,
        }),
    h(
      'button',
      {
        type: 'button',
        onClick: () => props.onToggleChat(),
        style: {
          padding: '3px 12px',
          borderRadius: 6,
          border: 'none',
          background: props.chatOpen ? props.colors.accent : props.colors.fg,
          color: '#fff',
          cursor: 'pointer',
          fontSize: 12,
          fontWeight: 600,
          whiteSpace: 'nowrap',
          flexShrink: 0,
        },
      },
      props.chatOpen ? '关闭 AI' : '问 AI',
    ),
    props.inFocus
      ? null
      : h(
          'div',
          { ref: props.menuRef, style: { position: 'relative', flexShrink: 0 } },
          h(
            'button',
            {
              type: 'button',
              ref: props.menuTriggerRef,
              onClick: props.onToggleReaderMenu,
              'aria-haspopup': 'menu',
              'aria-expanded': props.readerMenuOpen,
              title: '笔记与摘要、只读笔记预览',
              style: {
                padding: '3px 12px',
                borderRadius: 6,
                border: `1px solid ${props.colors.border}`,
                background: props.readerMenuOpen ? props.colors.surface : 'transparent',
                color: props.colors.fg,
                cursor: 'pointer',
                fontSize: 12,
                whiteSpace: 'nowrap',
              },
            },
            `笔记与摘要 ${props.readerMenuOpen ? '▴' : '▾'}`,
          ),
          props.readerMenuOpen
            ? h(
                'div',
                {
                  role: 'menu',
                  'aria-label': '笔记与摘要',
                  style: {
                    // R06: fixed + viewport-clamped (840×900 wrapped bar used
                    // to push the right-aligned menu 40 px off-screen).
                    position: 'fixed',
                    left: props.menuPlacement?.left ?? 8,
                    top: props.menuPlacement?.top ?? 8,
                    zIndex: 50,
                    minWidth: 188,
                    padding: 6,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    background: '#fff',
                    border: `1px solid ${props.colors.border}`,
                    borderRadius: 8,
                    boxShadow: '0 8px 24px rgba(0, 0, 0, 0.14)',
                  },
                },
                h(
                  'button',
                  {
                    type: 'button',
                    role: 'menuitem',
                    onClick: () => props.onToggleToolsMenu(),
                    style: {
                      padding: '7px 10px',
                      borderRadius: 6,
                      border: 'none',
                      background: props.toolsOpen ? props.colors.surface : 'transparent',
                      color: props.colors.fg,
                      cursor: 'pointer',
                      fontSize: 12,
                      textAlign: 'left',
                      whiteSpace: 'nowrap',
                    },
                  },
                  props.toolsOpen ? '收起笔记与摘要' : '展开笔记与摘要',
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    role: 'menuitem',
                    onClick: () => props.onPreviewNote(),
                    style: {
                      padding: '7px 10px',
                      borderRadius: 6,
                      border: 'none',
                      background: 'transparent',
                      color: props.colors.fg,
                      cursor: 'pointer',
                      fontSize: 12,
                      textAlign: 'left',
                      whiteSpace: 'nowrap',
                    },
                  },
                  '预览笔记（只读 Markdown）',
                ),
              )
            : null,
        ),
    props.inlineMode
      ? h(
          'div',
          {
            key: 'sticky-inline-toolbar',
            'data-rd-sticky-inline': props.inFocus ? 'focus' : '1',
            style: { flexBasis: '100%', minWidth: 0 },
          },
          props.inlineToolbar,
        )
      : null,
  )
}
