import * as React from 'react'
import type { ReadingStatus } from '../../shared/vault.js'
import type { WorkspacePaper } from '../../shared/workspace.js'
import { formatFirstAuthor, formatReadingProgress, formatYear, rowIndicators } from './format.js'
import type { LibrarySelection } from './selection.js'
import { COLORS } from './view-theme.js'

const h = React.createElement

/** Reading-status badge colours shared by each library row. */
export function statusBadgeStyle(status: ReadingStatus): React.CSSProperties {
  if (status === '已读') {
    return { color: 'var(--dsw-alias-label-success, #1a7f37)', background: 'rgba(26,127,55,0.10)' }
  }
  if (status === '在读') return { color: COLORS.accent, background: 'rgba(31,111,235,0.10)' }
  return { color: COLORS.muted, background: COLORS.surface }
}

/** Stable row DOM id used by focus, menus and browser tests. */
export function rowDomId(id: string): string {
  return `lib-row-${id}`
}

export interface PaperRowsProps {
  items: readonly WorkspacePaper[]
  selection: LibrarySelection
  openMenuPaperId?: string
  onRowClick: (id: string, event: React.MouseEvent<HTMLButtonElement>) => void
  onOpen: (id: string) => void
  onRowKeyDown: (id: string, event: React.KeyboardEvent<HTMLButtonElement>) => void
  onRowContextMenu: (id: string, event: React.MouseEvent) => void
  onRowMenuButton: (id: string, event: React.MouseEvent<HTMLButtonElement>) => void
}

/** Pure list-row view; selection, keyboard and menu state stay in the workspace. */
export function PaperRows(props: PaperRowsProps): React.ReactElement {
  const { items } = props
  return h(
    'div',
    { style: { minWidth: 0 } },
    ...items.map((paper) => {
      const selection = props.selection
      const selected = selection.selectedIds.includes(paper.id)
      const focused = selection.focusedId === paper.id
      const progress = formatReadingProgress(paper.lastPage, paper.pageCount)
      const metaParts = [
        formatFirstAuthor(paper.authors),
        formatYear(paper.year),
        ...(progress === undefined ? [] : [progress]),
        ...rowIndicators(paper),
      ]
      const meta = metaParts.join(' · ')
      return h(
        'div',
        {
          key: paper.id,
          style: { position: 'relative', minWidth: 0 },
          onContextMenu: (event: React.MouseEvent) => props.onRowContextMenu(paper.id, event),
        },
        h(
          'button',
          {
            id: rowDomId(paper.id),
            type: 'button',
            role: 'option',
            className: 'lib-row',
            'aria-selected': selected,
            'aria-controls': 'lib-detail-pane',
            'data-focused': focused ? 'true' : 'false',
            title: '单击预览，双击或按 Enter 继续阅读',
            onClick: (event: React.MouseEvent<HTMLButtonElement>) =>
              props.onRowClick(paper.id, event),
            onDoubleClick: () => props.onOpen(paper.id),
            onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) =>
              props.onRowKeyDown(paper.id, event),
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'flex-start', gap: 8, minWidth: 0 } },
            h(
              'span',
              {
                title: paper.title,
                style: {
                  flex: '1 1 auto',
                  minWidth: 0,
                  fontWeight: focused ? 600 : 500,
                  fontSize: 13,
                  lineHeight: 1.4,
                  display: '-webkit-box',
                  WebkitLineClamp: 2,
                  WebkitBoxOrient: 'vertical',
                  overflow: 'hidden',
                  overflowWrap: 'anywhere',
                  wordBreak: 'break-word',
                },
              },
              paper.title,
            ),
            h(
              'span',
              {
                style: {
                  flexShrink: 0,
                  borderRadius: 999,
                  padding: '1px 7px',
                  fontSize: 11,
                  fontWeight: 600,
                  lineHeight: 1.5,
                  whiteSpace: 'nowrap',
                  ...statusBadgeStyle(paper.status),
                },
              },
              paper.status,
            ),
          ),
          h(
            'div',
            {
              title: meta,
              style: {
                marginTop: 3,
                fontSize: 12,
                color: COLORS.muted,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                minWidth: 0,
              },
            },
            meta,
          ),
        ),
        h(
          'button',
          {
            id: `lib-more-${paper.id}`,
            type: 'button',
            className: 'lib-btn',
            'aria-haspopup': 'menu',
            'aria-expanded': props.openMenuPaperId === paper.id,
            'aria-controls': props.openMenuPaperId === paper.id ? 'lib-row-menu' : undefined,
            'aria-label': `更多操作：${paper.title}`,
            title: '更多操作',
            onClick: (event: React.MouseEvent<HTMLButtonElement>) =>
              props.onRowMenuButton(paper.id, event),
            style: {
              position: 'absolute',
              right: 6,
              top: 8,
              padding: '0 5px',
              minWidth: 24,
              height: 24,
              lineHeight: '20px',
              color: COLORS.muted,
              borderColor: 'transparent',
            },
          },
          '⋯',
        ),
      )
    }),
  )
}
