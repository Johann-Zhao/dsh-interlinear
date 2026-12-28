import * as React from 'react'
import type { WorkspacePageResult, WorkspacePaper } from '../../shared/workspace.js'
import { classifyListView, type ListViewState } from './detail.js'
import { ORDER_LABELS, SORT_OPTIONS } from './format.js'
import type { LibraryLayoutPlan } from './layout.js'
import { formatMatchCount, libraryListEmptyCopy, planLibraryFooter } from './layout.js'
import { PaperRows } from './list-rows.js'
import {
  clearAllCriteria,
  effectiveQuery,
  hasActiveCriteria,
  type LibraryQueryState,
  setLibrarySort,
  toggleLibraryOrder,
} from './query.js'
import { isMultiSelected, type LibrarySelection } from './selection.js'
import { COLORS } from './view-theme.js'

const h = React.createElement

export interface ListHeaderProps {
  state: ListViewState
  result: WorkspacePageResult | null
  query: LibraryQueryState
  layout: Pick<LibraryLayoutPlan, 'wide'>
  drawerOpen: boolean
  hasConnection: boolean
  filterButtonRef: React.Ref<HTMLButtonElement>
  filterChips: React.ReactNode
  onToggleDrawer: () => void
  onSortChange: (sort: LibraryQueryState['sort']) => void
  onToggleOrder: () => void
}

/** List heading/count/sort controls and injected active-filter chips. */
export function ListHeader(props: ListHeaderProps): React.ReactElement {
  const listState = props.state
  const result = props.result
  const query = props.query
  return h(
    'div',
    {
      key: 'list-header',
      style: { display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 },
    },
    h(
      'div',
      { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', minWidth: 0 } },
      !props.layout.wide
        ? h(
            'button',
            {
              ref: props.filterButtonRef,
              type: 'button',
              className: 'lib-btn',
              'aria-haspopup': 'dialog',
              'aria-expanded': props.drawerOpen,
              'aria-controls': 'lib-filter-drawer',
              onClick: props.onToggleDrawer,
              title: '打开工作清单、课题与标签筛选',
            },
            `筛选${hasActiveCriteria(effectiveQuery(query)) ? `（${[query.statuses.length, query.flags.length, query.tags.length, query.projects.length, query.q.trim().length > 0 ? 1 : 0].reduce((a, b) => a + b, 0)}）` : ''}`,
          )
        : null,
      h('h2', { style: { margin: 0, fontSize: 14, lineHeight: 1.4 } }, '论文'),
      h(
        'span',
        {
          role: 'status',
          'aria-live': 'polite',
          style: { fontSize: 12, color: COLORS.muted, lineHeight: 1.5 },
        },
        result === null
          ? listState === 'no-connection'
            ? '尚未连接服务'
            : listState === 'error'
              ? '读取失败'
              : '正在读取…'
          : formatMatchCount(result.totalMatched),
      ),
      h('span', { style: { flex: '1 1 auto' } }),
      h(
        'label',
        {
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            fontSize: 12,
            color: COLORS.muted,
          },
        },
        '排序',
        h(
          'select',
          {
            className: 'lib-input',
            'aria-label': '排序方式',
            value: query.sort,
            disabled: !props.hasConnection,
            onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
              props.onSortChange(event.target.value as LibraryQueryState['sort']),
            style: { padding: '3px 6px' },
          },
          ...SORT_OPTIONS.map((option) =>
            h('option', { key: option.value, value: option.value }, option.label),
          ),
        ),
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'lib-btn',
          'aria-label': `切换排序方向（当前${ORDER_LABELS[query.order]}）`,
          title: '切换升序 / 降序（会重置到第一页）',
          disabled: !props.hasConnection,
          onClick: props.onToggleOrder,
        },
        query.order === 'desc' ? '降序 ↓' : '升序 ↑',
      ),
    ),
    props.filterChips,
  )
}

export interface ListEmptyUi {
  queryLoading: boolean
  queryError: string | null
  importBusy: boolean
}

export interface ListEmptyProps {
  state: ListViewState
  ui: ListEmptyUi
  compact: boolean
  hasConnection: boolean
  onRetryLoad: () => void
  onOpenImport: () => void
  onPickFiles: () => void
  onClearCriteria: () => void
}

/** Empty/loading/error/no-connection states with explicit parent actions. */
export function ListEmpty(props: ListEmptyProps): React.ReactNode {
  const box = (
    copy: { title: string; hint: string },
    actions?: React.ReactNode,
  ): React.ReactElement =>
    h(
      'div',
      {
        style: {
          padding: props.compact ? '22px 12px' : '28px 18px',
          textAlign: 'center',
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          alignItems: 'center',
          minWidth: 0,
        },
      },
      h('strong', { style: { fontSize: 14, color: COLORS.fg } }, copy.title),
      copy.hint.length > 0
        ? h(
            'div',
            {
              style: {
                fontSize: 12,
                color: COLORS.muted,
                lineHeight: 1.55,
                maxWidth: 420,
                overflowWrap: 'anywhere',
              },
            },
            copy.hint,
          )
        : null,
      actions === undefined
        ? null
        : h(
            'div',
            {
              style: {
                display: 'flex',
                gap: 8,
                flexWrap: 'wrap',
                justifyContent: 'center',
                marginTop: 2,
              },
            },
            actions,
          ),
    )
  const retry = (text = '重试'): React.ReactElement =>
    h(
      'button',
      {
        type: 'button',
        className: 'lib-btn',
        disabled: props.ui.queryLoading || !props.hasConnection,
        onClick: props.onRetryLoad,
      },
      text,
    )
  switch (props.state) {
    case 'no-connection':
      return box(libraryListEmptyCopy('no-connection'))
    case 'loading': {
      const copy = libraryListEmptyCopy('loading')
      return h(
        'div',
        {
          role: 'status',
          'aria-live': 'polite',
          style: {
            padding: props.compact ? '22px 12px' : '28px 18px',
            textAlign: 'center',
            fontSize: 12,
            color: COLORS.muted,
          },
        },
        copy.title,
      )
    }
    case 'error':
      return box(libraryListEmptyCopy('error', props.ui.queryError), retry())
    case 'empty-library':
      return box(
        libraryListEmptyCopy('empty-library'),
        h(
          React.Fragment,
          null,
          h(
            'button',
            {
              type: 'button',
              className: 'lib-btn lib-btn-primary',
              disabled: props.ui.importBusy,
              onClick: props.onOpenImport,
            },
            '导入论文',
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'lib-btn',
              disabled: props.ui.importBusy,
              onClick: props.onPickFiles,
            },
            '选择 PDF 文件…',
          ),
        ),
      )
    case 'filter-empty':
      return box(
        libraryListEmptyCopy('filter-empty'),
        h(
          'button',
          {
            type: 'button',
            className: 'lib-btn lib-btn-primary',
            onClick: props.onClearCriteria,
          },
          '清除条件',
        ),
      )
    case 'no-results':
      return box(libraryListEmptyCopy('no-results'), retry('重试'))
    case 'ready':
      return null
  }
}

export interface ListFooterProps {
  result: WorkspacePageResult | null
  loaded: number
  hasCursor: boolean
  loadingMore: boolean
  queryLoading: boolean
  onLoadMore: () => void
}

/** Pagination footer for a loaded matching result. */
export function ListFooter(props: ListFooterProps): React.ReactNode {
  const result = props.result
  if (result === null) return null
  const footer = planLibraryFooter(props.loaded, result.totalMatched, props.hasCursor)
  if (!footer.show) return null
  return h(
    'div',
    {
      style: {
        padding: '6px 10px',
        borderTop: `1px solid ${COLORS.border}`,
        display: 'flex',
        gap: 10,
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        fontSize: 12,
        color: COLORS.muted,
        minWidth: 0,
      },
    },
    h(
      'button',
      {
        type: 'button',
        className: 'lib-btn',
        disabled: props.loadingMore || props.queryLoading,
        onClick: props.onLoadMore,
      },
      props.loadingMore ? '正在加载更多…' : '加载更多',
    ),
    h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, footer.text),
  )
}

export interface ListPaneUi {
  queryLoading: boolean
  queryError: string | null
  importBusy: boolean
  loadingMore: boolean
  narrowDetailOpen: boolean
  drawerOpen: boolean
  rowMenu: { paperId: string } | null
  batchReport: readonly unknown[] | null
}

export interface ListPaneSession {
  result: WorkspacePageResult | null
  items: readonly WorkspacePaper[]
  query: LibraryQueryState
  selection: LibrarySelection
}

export interface ListPaneProps {
  session: ListPaneSession
  ui: ListPaneUi
  layout: Pick<LibraryLayoutPlan, 'compact' | 'narrow' | 'wide'>
  hasConnection: boolean
  scrollRef: React.Ref<HTMLDivElement>
  filterButtonRef: React.Ref<HTMLButtonElement>
  filterChips: React.ReactNode
  onToggleDrawer: () => void
  onSortChange: (sort: LibraryQueryState['sort']) => void
  onToggleOrder: () => void
  onListScroll: (event: React.UIEvent<HTMLDivElement>) => void
  onLoadMore: () => void
  onRetryLoad: () => void
  onOpenImport: () => void
  onPickFiles: () => void
  onClearCriteria: () => void
  onRowClick: (id: string, event: React.MouseEvent<HTMLButtonElement>) => void
  onRowOpen: (id: string) => void
  onRowKeyDown: (id: string, event: React.KeyboardEvent<HTMLButtonElement>) => void
  onRowContextMenu: (paperId: string, event: React.MouseEvent) => void
  onRowMenuButton: (id: string, event: React.MouseEvent<HTMLButtonElement>) => void
  renderInlineBatch: () => React.ReactNode
  renderBatchReport: () => React.ReactNode
}

/** Paper list shell: header, empty/listbox rows, inline slots and footer. */
export function ListPane(props: ListPaneProps): React.ReactElement {
  const result = props.session.result
  const items = props.session.items
  const query = props.session.query
  const filtersActive = hasActiveCriteria(effectiveQuery(query))
  const listState = classifyListView({
    hasConnection: props.hasConnection,
    result,
    loading: props.ui.queryLoading,
    error: props.ui.queryError,
    hasFilters: filtersActive,
  })
  const multi = isMultiSelected(props.session.selection)
  const showInlineBatch = props.layout.narrow && !props.ui.narrowDetailOpen && multi
  return h(
    'div',
    {
      key: 'list-pane',
      style: {
        display: 'flex',
        flexDirection: 'column',
        gap: props.layout.compact ? 6 : 8,
        minWidth: 0,
        maxWidth: '100%',
      },
    },
    h(ListHeader, {
      state: listState,
      result,
      query,
      layout: props.layout,
      drawerOpen: props.ui.drawerOpen,
      hasConnection: props.hasConnection,
      filterButtonRef: props.filterButtonRef,
      filterChips: props.filterChips,
      onToggleDrawer: props.onToggleDrawer,
      onSortChange: props.onSortChange,
      onToggleOrder: props.onToggleOrder,
    }),
    showInlineBatch ? props.renderInlineBatch() : null,
    props.ui.batchReport !== null && !multi ? props.renderBatchReport() : null,
    h(
      'div',
      {
        style: {
          border: `1px solid ${COLORS.border}`,
          borderRadius: 10,
          overflow: 'hidden',
          minWidth: 0,
          display: 'flex',
          flexDirection: 'column',
          background: 'transparent',
        },
      },
      h(
        'div',
        {
          ref: props.scrollRef,
          id: 'lib-paper-list',
          className: 'lib-scroll',
          role: 'listbox',
          'aria-label': '论文列表',
          'aria-multiselectable': true,
          onScroll: props.onListScroll,
          style: {
            overflowY: 'auto',
            maxHeight: 'calc(100vh - 220px)',
            minHeight: 200,
            position: 'relative',
            minWidth: 0,
          },
        },
        listState === 'ready'
          ? h(PaperRows, {
              items,
              selection: props.session.selection,
              openMenuPaperId: props.ui.rowMenu?.paperId,
              onRowClick: props.onRowClick,
              onOpen: props.onRowOpen,
              onRowKeyDown: props.onRowKeyDown,
              onRowContextMenu: props.onRowContextMenu,
              onRowMenuButton: props.onRowMenuButton,
            })
          : h(ListEmpty, {
              state: listState,
              ui: props.ui,
              compact: props.layout.compact,
              hasConnection: props.hasConnection,
              onRetryLoad: props.onRetryLoad,
              onOpenImport: props.onOpenImport,
              onPickFiles: props.onPickFiles,
              onClearCriteria: props.onClearCriteria,
            }),
      ),
      h(ListFooter, {
        result,
        loaded: items.length,
        hasCursor: query.cursor !== undefined,
        loadingMore: props.ui.loadingMore,
        queryLoading: props.ui.queryLoading,
        onLoadMore: props.onLoadMore,
      }),
    ),
  )
}
