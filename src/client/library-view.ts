/** Three-pane library view (M7, Zotero-inspired): smart collections + table + details. */
import * as React from 'react'
import type {
  LibraryCollection,
  LibraryCounts,
  LibraryItem,
  LibrarySort,
  SummaryState,
  VaultInfo,
  VaultSource,
} from '../shared/vault.js'

const h = React.createElement

const COLORS = {
  fg: 'var(--dsw-alias-label-primary, #1f2328)',
  muted: 'var(--dsw-alias-label-secondary, #57606a)',
  border: 'var(--dsw-alias-border-default, rgba(31, 35, 40, 0.15))',
  surface: 'var(--dsw-alias-bg-surface, rgba(127, 127, 127, 0.06))',
  accent: 'var(--dsw-alias-brand-primary, #1f6feb)',
}

const TABLE_COLUMNS = 'minmax(170px, 1fr) 78px 48px 52px'

/** Number of authors shown in the detail pane before the list is collapsed. */
export const AUTHOR_PREVIEW_COUNT = 3

const VAULT_SOURCE_LABELS: Record<VaultSource, string> = {
  config: '已从配置找到 Obsidian 库',
  setting: '已从设置找到 Obsidian 库',
  'obsidian-open': '已连接 Obsidian 库',
  'obsidian-first': '已发现 Obsidian 库',
  fallback: '本地归档库（未连接 Obsidian）',
}

export interface LibraryScopeCounts {
  total: number
  withSummary: number
  withHighlights: number
}

/**
 * Footer counts for the rows currently rendered in the table. They are
 * deliberately derived from `items` (the filtered result), never from the
 * global `counts` used by the smart-collection navigation.
 */
export function countVisibleLibraryItems(
  items: readonly Pick<LibraryItem, 'hasSummary' | 'highlightCount'>[],
): LibraryScopeCounts {
  let withSummary = 0
  let withHighlights = 0
  for (const item of items) {
    if (item.hasSummary) withSummary += 1
    if (item.highlightCount > 0) withHighlights += 1
  }
  return { total: items.length, withSummary, withHighlights }
}

/** User-facing summary state label; never exposes the raw `none/ai/edited` enum. */
export function formatSummaryState(summary: SummaryState | undefined, hasSummary = true): string {
  if (!hasSummary || summary === undefined || summary === 'none') return '还没有摘要'
  if (summary === 'ai') return 'AI 草稿'
  if (summary === 'edited') return '你已修改'
  return '还没有摘要'
}

/** User-facing vault source label; technical source values stay out of the UI. */
export function formatVaultSource(source: VaultSource): string {
  return VAULT_SOURCE_LABELS[source] ?? '本地归档库（未连接 Obsidian）'
}

/** Detail-pane author list: first three names by default, all authors when expanded. */
export function formatAuthorList(authors: readonly string[], expanded = false): string {
  const visible = expanded ? authors : authors.slice(0, AUTHOR_PREVIEW_COUNT)
  return visible.join(', ')
}

const buttonStyle = (muted = false): React.CSSProperties => ({
  padding: '4px 10px',
  borderRadius: 6,
  border: `1px solid ${COLORS.border}`,
  background: 'transparent',
  color: muted ? COLORS.muted : COLORS.fg,
  cursor: 'pointer',
  fontSize: 12,
})

const inputStyle: React.CSSProperties = {
  padding: '4px 8px',
  borderRadius: 6,
  border: `1px solid ${COLORS.border}`,
  background: 'transparent',
  color: COLORS.fg,
  fontSize: 12,
}

/** Solid dark primary action; a fixed color so it reads as black in either theme. */
const primaryActionStyle: React.CSSProperties = {
  padding: '5px 12px',
  borderRadius: 6,
  border: '1px solid #1f2328',
  background: '#1f2328',
  color: '#fff',
  cursor: 'pointer',
  fontSize: 12,
  fontWeight: 600,
}

const linkButtonStyle: React.CSSProperties = {
  padding: 0,
  border: 'none',
  background: 'transparent',
  color: COLORS.accent,
  cursor: 'pointer',
  fontSize: 12,
  fontFamily: 'inherit',
}

export interface LibraryViewProps {
  items: LibraryItem[]
  counts: LibraryCounts
  collection: LibraryCollection
  onCollection: (collection: LibraryCollection) => void
  search: string
  onSearchChange: (value: string) => void
  onSearchSubmit: () => void
  sort: LibrarySort
  onSort: (sort: LibrarySort) => void
  order: 'asc' | 'desc'
  onToggleOrder: () => void
  activeTag?: string
  onTag: (tag: string | undefined) => void
  selectedId?: string
  onSelect: (id: string) => void
  onOpen: (id: string) => void
  dragging: boolean
  onDragOver: () => void
  onDragLeave: () => void
  onDropFiles: (files: FileList) => void
  onPickFile: () => void
  fileInputRef: React.RefObject<HTMLInputElement | null>
  onFilesPicked: (files: FileList) => void
  importProgress: string
  libraryStatus: string
  onRefresh: () => void
  pdfPath: string
  onPdfPathChange: (value: string) => void
  onImportPath: () => void
  onImportFolder: () => void
  vault?: VaultInfo
  vaultStatus: string
  onOpenObsidian: (file: string) => void
}

export function LibraryView(props: LibraryViewProps): React.ReactElement {
  const {
    items,
    counts,
    collection,
    search,
    sort,
    order,
    activeTag,
    selectedId,
    dragging,
    importProgress,
    libraryStatus,
    pdfPath,
    vault,
    vaultStatus,
  } = props
  // Keyed by paper id so switching the selection always starts collapsed.
  const [expandedAuthorsFor, setExpandedAuthorsFor] = React.useState<string | undefined>(undefined)
  const selected =
    selectedId === undefined ? undefined : items.find((item) => item.id === selectedId)
  const authorsExpanded = selected !== undefined && expandedAuthorsFor === selected.id
  const scopeCounts = countVisibleLibraryItems(items)
  const toggleAuthors = (id: string): void => {
    setExpandedAuthorsFor((current) => (current === id ? undefined : id))
  }

  const collections: Array<{ key: LibraryCollection; label: string; count: number }> = [
    { key: 'all', label: '全部文献', count: counts.all },
    { key: 'pending', label: '待读', count: counts.pending },
    { key: 'reading', label: '在读', count: counts.reading },
    { key: 'read', label: '已读', count: counts.read },
    { key: 'with-summary', label: '有摘要', count: counts.withSummary },
    { key: 'with-highlights', label: '有高亮', count: counts.withHighlights },
  ]

  const tagCounts = new Map<string, number>()
  for (const item of items) {
    for (const tag of item.tags) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1)
  }
  const tags = [...tagCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([tag, count]) => ({ tag, count }))

  const statusColor = (status: LibraryItem['status']): string =>
    status === '已读' ? '#2da44e' : status === '在读' ? COLORS.accent : COLORS.muted

  return h(
    'section',
    {
      style: {
        border: `1px solid ${dragging ? COLORS.accent : COLORS.border}`,
        borderRadius: 10,
        padding: '16px 20px',
        marginBottom: 24,
        background: dragging ? 'rgba(31,111,235,0.04)' : 'transparent',
      },
      onDragOver: (event: React.DragEvent) => {
        event.preventDefault()
        props.onDragOver()
      },
      onDragLeave: props.onDragLeave,
      onDrop: (event: React.DragEvent) => {
        event.preventDefault()
        props.onDropFiles(event.dataTransfer.files)
      },
    },
    // Toolbar
    h(
      'div',
      {
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
          marginBottom: 10,
        },
      },
      h('h2', { style: { fontSize: 16, margin: 0 } }, '论文库'),
      h('span', { style: { fontSize: 12, color: COLORS.muted } }, `共 ${counts.all} 篇`),
      h('span', { style: { flex: 1 } }),
      h('input', {
        value: search,
        placeholder: '搜索标题 / 作者 / 标签 / 年份',
        onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
          props.onSearchChange(event.target.value),
        onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
          if (event.key === 'Enter') props.onSearchSubmit()
        },
        style: { ...inputStyle, width: 200 },
      }),
      h('button', { type: 'button', onClick: props.onSearchSubmit, style: buttonStyle() }, '搜索'),
      h(
        'select',
        {
          value: sort,
          onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
            props.onSort(event.target.value as LibrarySort),
          style: { ...inputStyle, padding: '4px 6px' },
        },
        h('option', { value: 'added' }, '按添加时间'),
        h('option', { value: 'title' }, '按标题'),
        h('option', { value: 'year' }, '按年份'),
        h('option', { value: 'status' }, '按状态'),
        h('option', { value: 'highlights' }, '按高亮数'),
      ),
      h(
        'button',
        { type: 'button', onClick: props.onToggleOrder, style: buttonStyle(true) },
        order === 'desc' ? '降序' : '升序',
      ),
      h(
        'button',
        {
          type: 'button',
          onClick: props.onPickFile,
          style: {
            padding: '4px 12px',
            borderRadius: 6,
            border: 'none',
            background: COLORS.accent,
            color: '#fff',
            cursor: 'pointer',
            fontSize: 12,
            fontWeight: 600,
          },
        },
        '导入 PDF',
      ),
      h('input', {
        ref: props.fileInputRef,
        type: 'file',
        accept: 'application/pdf',
        multiple: true,
        style: { display: 'none' },
        onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
          if (event.target.files !== null) props.onFilesPicked(event.target.files)
          event.target.value = ''
        },
      }),
      h(
        'details',
        { style: { fontSize: 12, color: COLORS.muted } },
        h(
          'summary',
          { style: { cursor: 'pointer', padding: '4px 2px', userSelect: 'none' } },
          '更多',
        ),
        h(
          'div',
          { style: { display: 'flex', gap: 6, marginTop: 4, justifyContent: 'flex-end' } },
          h(
            'button',
            { type: 'button', onClick: props.onRefresh, style: buttonStyle(true) },
            '刷新',
          ),
        ),
      ),
    ),
    // Secondary path / folder import: kept available, but de-emphasized behind a disclosure.
    h(
      'details',
      {
        style: { fontSize: 12, color: COLORS.muted, marginBottom: 10 },
      },
      h(
        'summary',
        {
          style: { cursor: 'pointer', padding: '2px 0', width: 'fit-content', userSelect: 'none' },
        },
        '按路径 / 文件夹导入',
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
            marginTop: 8,
          },
        },
        h('input', {
          value: pdfPath,
          placeholder: '粘贴 PDF 或文件夹路径',
          'aria-label': 'PDF 或文件夹路径',
          onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
            props.onPdfPathChange(event.target.value),
          style: { ...inputStyle, flex: '1 1 320px', maxWidth: 560 },
        }),
        h(
          'button',
          { type: 'button', onClick: props.onImportPath, style: buttonStyle() },
          '按路径导入',
        ),
        h(
          'button',
          { type: 'button', onClick: props.onImportFolder, style: buttonStyle() },
          '导入文件夹',
        ),
      ),
    ),
    // Three panes
    h(
      'div',
      {
        style: {
          display: 'grid',
          gridTemplateColumns: '170px minmax(320px, 1fr) 280px',
          gap: 14,
          alignItems: 'start',
        },
      },
      // Left: collections + tags + vault info
      h(
        'aside',
        {
          style: {
            border: `1px solid ${COLORS.border}`,
            borderRadius: 8,
            padding: '8px 10px',
            fontSize: 12,
            lineHeight: 1.9,
            overflow: 'hidden',
          },
        },
        h('div', { style: { fontWeight: 600, marginBottom: 4 } }, '智能集合'),
        ...collections.map((entry) =>
          h(
            'div',
            {
              key: entry.key,
              onClick: () => {
                props.onCollection(entry.key)
                props.onTag(undefined)
              },
              style: {
                cursor: 'pointer',
                padding: '2px 6px',
                borderRadius: 5,
                background:
                  collection === entry.key && activeTag === undefined
                    ? COLORS.surface
                    : 'transparent',
                display: 'flex',
                justifyContent: 'space-between',
              },
            },
            h('span', null, entry.label),
            h('span', { style: { color: COLORS.muted } }, String(entry.count)),
          ),
        ),
        h('div', { style: { fontWeight: 600, margin: '8px 0 4px' } }, '标签'),
        tags.length === 0 ? h('div', { style: { color: COLORS.muted } }, '暂无标签') : null,
        ...tags.map((entry) =>
          h(
            'div',
            {
              key: entry.tag,
              onClick: () => {
                props.onTag(entry.tag)
                props.onCollection('all')
              },
              style: {
                cursor: 'pointer',
                padding: '2px 6px',
                borderRadius: 5,
                background: activeTag === entry.tag ? COLORS.surface : 'transparent',
                display: 'flex',
                justifyContent: 'space-between',
              },
            },
            h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' } }, entry.tag),
            h('span', { style: { color: COLORS.muted } }, String(entry.count)),
          ),
        ),
        h(
          'div',
          { style: { marginTop: 10, color: COLORS.muted, lineHeight: 1.5 } },
          vault === undefined
            ? '正在探测 vault…'
            : `${formatVaultSource(vault.source)} · ${vault.papers.length} 篇`,
        ),
        vaultStatus.length > 0 ? h('div', { style: { color: COLORS.muted } }, vaultStatus) : null,
      ),
      // Middle: table
      h(
        'div',
        {
          style: {
            border: `1px solid ${COLORS.border}`,
            borderRadius: 8,
            overflow: 'hidden',
            fontSize: 12,
            minWidth: 0,
          },
        },
        h(
          'div',
          {
            style: {
              display: 'grid',
              gridTemplateColumns: TABLE_COLUMNS,
              gap: 6,
              padding: '6px 8px',
              background: 'rgba(127,127,127,0.08)',
              color: COLORS.muted,
              fontWeight: 600,
            },
          },
          h('span', null, '标题'),
          h('span', null, '作者'),
          h('span', null, '年份'),
          h('span', null, '状态'),
        ),
        items.length === 0
          ? h(
              'div',
              { style: { padding: '18px 10px', color: COLORS.muted } },
              '没有符合条件的论文；可拖入 PDF 或用上方按钮导入。',
            )
          : h(
              'ul',
              { style: { margin: 0, padding: 0, listStyle: 'none' } },
              ...items.map((item) =>
                h(
                  'li',
                  {
                    key: item.id,
                    onClick: () => props.onSelect(item.id),
                    onDoubleClick: () => props.onOpen(item.id),
                    title: '单击选中，双击打开阅读',
                    style: {
                      display: 'grid',
                      gridTemplateColumns: TABLE_COLUMNS,
                      gap: 6,
                      alignItems: 'center',
                      padding: '5px 8px',
                      borderTop: `1px solid ${COLORS.border}`,
                      cursor: 'pointer',
                      background: selectedId === item.id ? COLORS.surface : 'transparent',
                    },
                  },
                  h(
                    'span',
                    {
                      style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                    },
                    item.title,
                  ),
                  h(
                    'span',
                    {
                      style: {
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        color: COLORS.muted,
                      },
                    },
                    item.authors[0] ?? '—',
                  ),
                  h('span', { style: { color: COLORS.muted } }, String(item.year ?? '—')),
                  h('span', { style: { color: statusColor(item.status) } }, item.status),
                ),
              ),
            ),
        h(
          'div',
          {
            style: {
              padding: '6px 8px',
              borderTop: `1px solid ${COLORS.border}`,
              color: COLORS.muted,
              display: 'flex',
              gap: 10,
              flexWrap: 'wrap',
            },
          },
          h('span', null, `共 ${scopeCounts.total} 篇`),
          h('span', null, `有摘要 ${scopeCounts.withSummary}`),
          h('span', null, `有高亮 ${scopeCounts.withHighlights}`),
          activeTag === undefined ? null : h('span', null, `标签：${activeTag}`),
        ),
      ),
      // Right: details
      h(
        'aside',
        {
          style: {
            border: `1px solid ${COLORS.border}`,
            borderRadius: 8,
            padding: '10px 12px',
            fontSize: 12,
            lineHeight: 1.9,
            minHeight: 200,
            wordBreak: 'break-word',
          },
        },
        selected === undefined
          ? h(
              'div',
              { style: { color: COLORS.muted } },
              '选择一篇论文查看详情；双击可直接打开阅读。',
            )
          : h(
              'div',
              null,
              h(
                'div',
                { style: { fontWeight: 600, fontSize: 13, marginBottom: 4, lineHeight: 1.5 } },
                selected.title,
              ),
              // Primary actions sit directly under the title so a long author list
              // can never push them out of the first screen.
              h(
                'div',
                { style: { display: 'flex', gap: 8, margin: '4px 0 6px', flexWrap: 'wrap' } },
                h(
                  'button',
                  {
                    type: 'button',
                    onClick: () => props.onOpen(selected.id),
                    style: primaryActionStyle,
                  },
                  '打开阅读',
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    onClick: () => props.onOpenObsidian(selected.file),
                    style: buttonStyle(),
                  },
                  '在 Obsidian 打开',
                ),
              ),
              h(
                'div',
                null,
                h(
                  'span',
                  null,
                  `作者：${formatAuthorList(selected.authors, authorsExpanded) || '未知'}`,
                ),
                selected.authors.length > AUTHOR_PREVIEW_COUNT
                  ? h(
                      'button',
                      {
                        type: 'button',
                        onClick: () => toggleAuthors(selected.id),
                        'aria-expanded': authorsExpanded,
                        style: { ...linkButtonStyle, marginLeft: 6 },
                      },
                      authorsExpanded ? '收起作者' : `等 ${selected.authors.length} 位 · 展开全部`,
                    )
                  : null,
              ),
              h('div', null, `年份：${selected.year ?? 'n.d.'}`),
              h('div', null, `标签：${selected.tags.join(' / ') || '未分类'}`),
              h(
                'div',
                null,
                `状态：${selected.status} · ${formatSummaryState(selected.summary, selected.hasSummary)}`,
              ),
              h(
                'div',
                null,
                `高亮 ${selected.highlightCount} 条 · 进度 ${
                  selected.pageCount === undefined
                    ? '未知'
                    : `${selected.lastPage ?? 1}/${selected.pageCount}`
                }`,
              ),
              h(
                'details',
                {
                  style: {
                    marginTop: 8,
                    fontSize: 11,
                    lineHeight: 1.6,
                    color: COLORS.muted,
                  },
                },
                h('summary', { style: { cursor: 'pointer', width: 'fit-content' } }, '文件位置'),
                h('div', { style: { marginTop: 4, wordBreak: 'break-all' } }, selected.file),
              ),
            ),
      ),
    ),
    importProgress.length > 0
      ? h(
          'p',
          { style: { margin: '10px 0 0', fontSize: 12, color: COLORS.accent } },
          importProgress,
        )
      : null,
    libraryStatus.length > 0
      ? h('p', { style: { margin: '6px 0 0', fontSize: 12, color: COLORS.muted } }, libraryStatus)
      : null,
  )
}
