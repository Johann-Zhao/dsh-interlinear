import * as React from 'react'
import type { WorkspaceFlag, WorkspacePageResult } from '../../shared/workspace.js'
import { projectLabel } from './format.js'
import {
  clearAllCriteria,
  clearWorklistFilters,
  commitSearch,
  effectiveQuery,
  hasActiveCriteria,
  isWorklistAllActive,
  type LibraryQueryState,
  projectFacetCount,
  toggleFlagFilter,
  toggleProjectFilter,
  toggleStatusFilter,
  toggleTagFilter,
  worklistCounts,
} from './query.js'
import { COLORS, MUTED_SMALL } from './view-theme.js'

const h = React.createElement

export const TAG_PREVIEW_COUNT = 8
export const FLAG_LABELS: Record<WorkspaceFlag, string> = {
  'with-highlights': '有高亮',
  'with-summary': '有摘要',
  'needs-info': '待补信息',
}

export interface FilterSidebarProps {
  inDrawer: boolean
  result: WorkspacePageResult | null
  query: LibraryQueryState
  tagsExpanded: boolean
  onCommitQuery: (next: LibraryQueryState) => void
  onCloseDrawer: () => void
  onToggleTags: () => void
}

/** Sidebar/drawer filter worklist, projects and tags. Query mutations stay parent-owned. */
export function FilterSidebar(props: FilterSidebarProps): React.ReactElement {
  const result = props.result
  const query = props.query
  const counts = worklistCounts(result ?? undefined)
  const countText = (value: number): string | undefined =>
    result === null ? undefined : String(value)
  const sectionLabel = (text: string): React.ReactElement =>
    h(
      'div',
      { style: { fontSize: 11, fontWeight: 600, color: COLORS.muted, padding: '0 8px 2px' } },
      text,
    )
  const workItems: Array<{
    key: string
    label: string
    title: string
    count: string | undefined
    active: boolean
    onClick: () => void
  }> = [
    {
      key: 'all',
      label: '全部论文',
      title: '全部论文：只清工作清单的状态与特征筛选，保留搜索、课题和标签',
      count: countText(counts.all),
      active: isWorklistAllActive(query),
      onClick: () => props.onCommitQuery(clearWorklistFilters(query)),
    },
    {
      key: 'reading',
      label: '在读 · 继续阅读',
      title: '筛选状态为「在读」的论文（可与其他状态多选）',
      count: countText(counts.reading),
      active: query.statuses.includes('在读'),
      onClick: () => props.onCommitQuery(toggleStatusFilter(query, '在读')),
    },
    {
      key: 'pending',
      label: '待读',
      title: '筛选状态为「待读」的论文',
      count: countText(counts.pending),
      active: query.statuses.includes('待读'),
      onClick: () => props.onCommitQuery(toggleStatusFilter(query, '待读')),
    },
    {
      key: 'read',
      label: '已读',
      title: '筛选状态为「已读」的论文',
      count: countText(counts.read),
      active: query.statuses.includes('已读'),
      onClick: () => props.onCommitQuery(toggleStatusFilter(query, '已读')),
    },
    {
      key: 'with-highlights',
      label: '有高亮',
      title: '筛选有高亮内容的论文',
      count: countText(counts.withHighlights),
      active: query.flags.includes('with-highlights'),
      onClick: () => props.onCommitQuery(toggleFlagFilter(query, 'with-highlights')),
    },
    {
      key: 'with-summary',
      label: '有摘要',
      title: '筛选已有摘要正文的论文',
      count: countText(counts.withSummary),
      active: query.flags.includes('with-summary'),
      onClick: () => props.onCommitQuery(toggleFlagFilter(query, 'with-summary')),
    },
    {
      key: 'needs-info',
      label: '待补信息',
      title: '筛选作者或年份待补的论文',
      count: countText(counts.needsInfo),
      active: query.flags.includes('needs-info'),
      onClick: () => props.onCommitQuery(toggleFlagFilter(query, 'needs-info')),
    },
  ]

  const projects = result?.projects ?? []
  const facetTags = result?.facets.tags ?? []
  const extraSelectedTags = query.tags
    .filter((tag) => !facetTags.some((entry) => entry.tag === tag))
    .map((tag) => ({ tag, count: 0 }))
  const allTags = [...facetTags, ...extraSelectedTags]
  const topTags = facetTags.slice(0, TAG_PREVIEW_COUNT)
  const topTagNames = new Set(topTags.map((entry) => entry.tag))
  const selectedExtras = allTags.filter(
    (entry) => query.tags.includes(entry.tag) && !topTagNames.has(entry.tag),
  )
  const visibleTags = props.tagsExpanded ? allTags : [...topTags, ...selectedExtras]

  return h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12, minWidth: 0 } },
    props.inDrawer
      ? h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            },
          },
          h('strong', { style: { fontSize: 13 } }, '筛选与工作清单'),
          h(
            'button',
            {
              id: 'lib-drawer-close',
              type: 'button',
              className: 'lib-btn',
              onClick: () => props.onCloseDrawer(),
            },
            '关闭',
          ),
        )
      : null,
    h(
      'div',
      {
        role: 'group',
        'aria-label': '工作清单',
        style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 },
      },
      sectionLabel('工作清单'),
      ...workItems.map((item) =>
        h(
          'button',
          {
            key: item.key,
            type: 'button',
            className: 'lib-side-item',
            'aria-pressed': item.active,
            title: item.title,
            onClick: item.onClick,
          },
          h(
            'span',
            {
              style: {
                minWidth: 0,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              },
            },
            item.label,
          ),
          item.count === undefined
            ? null
            : h(
                'span',
                {
                  style: {
                    flexShrink: 0,
                    color: COLORS.muted,
                    fontVariantNumeric: 'tabular-nums',
                    fontWeight: 400,
                  },
                },
                item.count,
              ),
        ),
      ),
    ),
    h(
      'div',
      {
        role: 'group',
        'aria-label': '课题',
        style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 },
      },
      sectionLabel('课题'),
      result === null
        ? null
        : projects.length === 0
          ? h(
              'div',
              { style: { ...MUTED_SMALL, padding: '2px 8px', lineHeight: 1.55 } },
              '还没有课题。可在论文详情中新建并关联。',
            )
          : projects.map((project) => {
              const count = projectFacetCount(result.facets, project.key)
              const active = query.projects.includes(project.key)
              return h(
                'button',
                {
                  key: project.key,
                  type: 'button',
                  className: 'lib-side-item',
                  'aria-pressed': active,
                  title: `${project.key} · ${count} 篇`,
                  onClick: () => props.onCommitQuery(toggleProjectFilter(query, project.key)),
                },
                h(
                  'span',
                  {
                    style: {
                      minWidth: 0,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    },
                  },
                  projectLabel(project),
                ),
                h(
                  'span',
                  {
                    style: {
                      flexShrink: 0,
                      color: COLORS.muted,
                      fontVariantNumeric: 'tabular-nums',
                      fontWeight: 400,
                    },
                  },
                  String(count),
                ),
              )
            }),
    ),
    h(
      'div',
      {
        role: 'group',
        'aria-label': '标签',
        style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 },
      },
      sectionLabel('标签'),
      result === null
        ? null
        : allTags.length === 0
          ? h('div', { style: { ...MUTED_SMALL, padding: '2px 8px' } }, '还没有标签。')
          : [
              ...visibleTags.map((entry) => {
                const active = query.tags.includes(entry.tag)
                return h(
                  'button',
                  {
                    key: `tag-${entry.tag}`,
                    type: 'button',
                    className: 'lib-side-item',
                    'aria-pressed': active,
                    title: `#${entry.tag} · ${entry.count} 篇`,
                    onClick: () => props.onCommitQuery(toggleTagFilter(query, entry.tag)),
                  },
                  h(
                    'span',
                    {
                      style: {
                        minWidth: 0,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      },
                    },
                    `#${entry.tag}`,
                  ),
                  h(
                    'span',
                    {
                      style: {
                        flexShrink: 0,
                        color: COLORS.muted,
                        fontVariantNumeric: 'tabular-nums',
                        fontWeight: 400,
                      },
                    },
                    String(entry.count),
                  ),
                )
              }),
              allTags.length > TAG_PREVIEW_COUNT
                ? h(
                    'button',
                    {
                      key: 'tags-toggle',
                      type: 'button',
                      className: 'lib-link',
                      'aria-expanded': props.tagsExpanded,
                      onClick: () => props.onToggleTags(),
                      style: { alignSelf: 'flex-start', margin: '3px 8px 0' },
                    },
                    props.tagsExpanded ? '收起标签' : `展开全部标签（${allTags.length}）`,
                  )
                : null,
            ],
    ),
    result !== null && hasActiveCriteria(effectiveQuery(query))
      ? h(
          'button',
          {
            type: 'button',
            className: 'lib-link',
            onClick: () => props.onCommitQuery(clearAllCriteria(query)),
            style: { alignSelf: 'flex-start', padding: '2px 8px' },
          },
          '清除全部条件',
        )
      : null,
  )
}

export interface FilterDrawerProps {
  onCloseDrawer: () => void
  sidebar: React.ReactNode
}

/** Narrow-screen drawer shell that hosts a FilterSidebar element. */
export function FilterDrawer(props: FilterDrawerProps): React.ReactElement {
  return h(
    React.Fragment,
    { key: 'drawer' },
    h('div', {
      key: 'drawer-backdrop',
      'aria-hidden': true,
      onClick: () => props.onCloseDrawer(),
      style: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.28)', zIndex: 70 },
    }),
    h(
      'div',
      {
        key: 'drawer-panel',
        id: 'lib-filter-drawer',
        role: 'dialog',
        'aria-label': '筛选与工作清单',
        className: 'lib-scroll',
        style: {
          position: 'fixed',
          top: 0,
          left: 0,
          bottom: 0,
          zIndex: 71,
          width: 'min(300px, 86vw)',
          background: COLORS.solid,
          padding: '12px 10px',
          overflowY: 'auto',
          boxShadow: '0 12px 32px rgba(0,0,0,0.28)',
        },
      },
      props.sidebar,
    ),
  )
}

export interface ActiveFilterChipsProps {
  query: LibraryQueryState
  result: WorkspacePageResult | null
  onCommitQuery: (next: LibraryQueryState) => void
}

/** Removable active-criteria chips above the list. */
export function ActiveFilterChips(props: ActiveFilterChipsProps): React.ReactElement | null {
  const query = props.query
  const result = props.result
  const chips: React.ReactNode[] = []
  const chip = (key: string, label: string, onRemove: () => void): React.ReactElement =>
    h(
      'button',
      {
        key,
        type: 'button',
        className: 'lib-chip',
        'aria-label': `移除筛选：${label}`,
        title: '点击移除该条件',
        onClick: onRemove,
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          maxWidth: '100%',
          padding: '2px 9px',
          fontSize: 12,
        },
      },
      h('span', { style: { minWidth: 0, overflowWrap: 'anywhere' } }, label),
      h('span', { 'aria-hidden': true, style: { opacity: 0.75 } }, '×'),
    )
  const q = query.q.trim()
  if (q.length > 0)
    chips.push(chip('q', `搜索：${q}`, () => props.onCommitQuery(commitSearch(query, ''))))
  for (const status of query.statuses) {
    chips.push(
      chip(`status-${status}`, status, () =>
        props.onCommitQuery(toggleStatusFilter(query, status)),
      ),
    )
  }
  for (const flag of query.flags) {
    chips.push(
      chip(`flag-${flag}`, FLAG_LABELS[flag], () =>
        props.onCommitQuery(toggleFlagFilter(query, flag)),
      ),
    )
  }
  for (const key of query.projects) {
    const project = result?.projects.find((entry) => entry.key === key)
    chips.push(
      chip(`project-${key}`, `课题：${project === undefined ? key : projectLabel(project)}`, () =>
        props.onCommitQuery(toggleProjectFilter(query, key)),
      ),
    )
  }
  for (const tag of query.tags) {
    chips.push(
      chip(`tag-${tag}`, `#${tag}`, () => props.onCommitQuery(toggleTagFilter(query, tag))),
    )
  }
  if (chips.length === 0) return null
  return h(
    'div',
    {
      style: { display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', minWidth: 0 },
      'aria-label': '已选筛选条件',
      role: 'group',
    },
    ...chips,
    h(
      'button',
      {
        type: 'button',
        className: 'lib-link',
        onClick: () => props.onCommitQuery(clearAllCriteria(query)),
      },
      '清除条件',
    ),
  )
}
