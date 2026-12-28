import * as React from 'react'
import type { WorkspaceDetail } from '../../shared/workspace.js'
import { latestHighlight, sortHighlightsByPage } from './detail.js'
import { formatPdfPageLink, formatSummaryProvenance, normalizePageNumber } from './format.js'
import { DETAIL_TABS, type DetailTab } from './store.js'
import { COLORS, MUTED_SMALL, NOTE_SECTION, SECTION_ROW, SECTION_TITLE } from './view-theme.js'

const h = React.createElement

/** Labels for the three detail tabs; kept stable for render and keyboard tests. */
export const DETAIL_TAB_LABELS: Record<DetailTab, string> = {
  notes: '笔记',
  highlights: '高亮',
  properties: '属性',
}

/** Arrow/Home/End target for the tablist; undefined means leave the key to the browser. */
export function nextDetailTabKey(current: DetailTab, key: string): DetailTab | undefined {
  const index = DETAIL_TABS.indexOf(current)
  if (index < 0) return undefined
  let nextIndex = index
  if (key === 'ArrowRight') nextIndex = (index + 1) % DETAIL_TABS.length
  else if (key === 'ArrowLeft') nextIndex = (index - 1 + DETAIL_TABS.length) % DETAIL_TABS.length
  else if (key === 'Home') nextIndex = 0
  else if (key === 'End') nextIndex = DETAIL_TABS.length - 1
  else return undefined
  return DETAIL_TABS[nextIndex]
}

export interface DetailTabBarProps {
  activeTab: DetailTab
  onSelectTab: (tab: DetailTab) => void
}

/** Accessible tablist. Selection state stays in the parent session. */
export function DetailTabBar(props: DetailTabBarProps): React.ReactElement {
  const handleTabKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    current: DetailTab,
  ): void => {
    const next = nextDetailTabKey(current, event.key)
    if (next === undefined) return
    event.preventDefault()
    props.onSelectTab(next)
    window.setTimeout(() => {
      const element = document.getElementById(`lib-tab-${next}`)
      element?.focus()
    }, 0)
  }
  return h(
    'div',
    {
      role: 'tablist',
      'aria-label': '论文详情内容',
      style: { display: 'flex', gap: 2, borderBottom: `1px solid ${COLORS.border}`, minWidth: 0 },
    },
    ...DETAIL_TABS.map((tab) =>
      h(
        'button',
        {
          key: tab,
          id: `lib-tab-${tab}`,
          type: 'button',
          role: 'tab',
          className: 'lib-tab',
          'aria-selected': props.activeTab === tab,
          'aria-controls': 'lib-detail-tabpanel',
          tabIndex: props.activeTab === tab ? 0 : -1,
          onClick: () => props.onSelectTab(tab),
          onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) =>
            handleTabKeyDown(event, tab),
        },
        DETAIL_TAB_LABELS[tab],
      ),
    ),
  )
}

export interface NotesTabSummary {
  mine?: string
  hasMine: boolean
  latest?: WorkspaceDetail['highlights'][number]
}

/** Pure availability decisions for the read-only notes tab. */
export function notesTabSummary(detail: WorkspaceDetail): NotesTabSummary {
  const mine = detail.note.mine?.trim()
  const latest = latestHighlight(detail.highlights)
  return {
    ...(mine === undefined ? {} : { mine }),
    hasMine: mine !== undefined && mine.length > 0,
    ...(latest === undefined ? {} : { latest }),
  }
}

export interface HighlightLinkState {
  pageNumber: number | undefined
  pdfLink: string | undefined
}

/** Pure page/link decisions shared by highlight markup and tests. */
export function highlightLinkState(
  detail: WorkspaceDetail,
  highlight: WorkspaceDetail['highlights'][number],
): HighlightLinkState {
  return {
    pageNumber: normalizePageNumber(highlight.page),
    pdfLink: formatPdfPageLink(detail.pdfRelativePath, highlight.page, detail.title),
  }
}

export interface NotesTabProps {
  detail: WorkspaceDetail
  onOpenObsidian: (file: string) => void
  onOpen: (id: string, target?: { page: number; highlightId?: string }) => void
  onShowHighlights: () => void
  onSelectRelated: (id: string) => void
}

/** Read-only notes/summary/recent-highlight/related views for one detail. */
export function NotesTab(props: NotesTabProps): React.ReactElement {
  const { detail } = props
  const { mine, hasMine, latest } = notesTabSummary(detail)
  return h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 } },
    h(
      'section',
      { 'aria-label': '我的笔记', style: NOTE_SECTION },
      h(
        'div',
        { style: SECTION_ROW },
        h('h4', { style: SECTION_TITLE }, '我的笔记'),
        h('span', { style: MUTED_SMALL }, '只读'),
      ),
      hasMine
        ? h(
            'div',
            {
              style: {
                whiteSpace: 'pre-wrap',
                overflowWrap: 'anywhere',
                lineHeight: 1.7,
                fontSize: 13,
                background: COLORS.surface,
                borderRadius: 8,
                padding: '8px 10px',
              },
            },
            mine,
          )
        : h(
            'div',
            { style: { fontSize: 12, color: COLORS.muted, lineHeight: 1.65 } },
            detail.note.hasMyNotesSection
              ? '还没有写下笔记。在 Obsidian 里补充「我的笔记」，回到工作台就能看到。'
              : '这篇笔记沿用旧模板，还没有「我的笔记」小节。在 Obsidian 中添加「## 我的笔记」后，写下的内容会显示在这里。',
          ),
      h(
        'div',
        null,
        h(
          'button',
          {
            type: 'button',
            className: hasMine ? 'lib-btn' : 'lib-btn lib-btn-primary',
            onClick: () => props.onOpenObsidian(detail.notePath),
          },
          hasMine ? '在 Obsidian 中编辑笔记' : '在 Obsidian 写笔记',
        ),
      ),
    ),
    h(
      'section',
      { 'aria-label': '摘要', style: NOTE_SECTION },
      h(
        'div',
        { style: SECTION_ROW },
        h('h4', { style: SECTION_TITLE }, '摘要'),
        h(
          'span',
          { style: MUTED_SMALL },
          formatSummaryProvenance(detail.summary.state, detail.summary.hasContent),
        ),
      ),
      detail.summary.hasContent
        ? h(
            'div',
            {
              style: {
                whiteSpace: 'pre-wrap',
                overflowWrap: 'anywhere',
                lineHeight: 1.7,
                fontSize: 13,
              },
            },
            detail.summary.markdown,
          )
        : h(
            'div',
            { style: { fontSize: 12, color: COLORS.muted, lineHeight: 1.65 } },
            '还没有摘要正文。工作台不会自动生成或补写摘要。',
          ),
    ),
    h(
      'section',
      { 'aria-label': '最近一条高亮', style: NOTE_SECTION },
      h('div', { style: SECTION_ROW }, h('h4', { style: SECTION_TITLE }, '最近一条高亮')),
      latest === undefined
        ? h(
            'div',
            { style: { fontSize: 12, color: COLORS.muted, lineHeight: 1.65 } },
            '还没有高亮。阅读时保存的高亮会集中显示在这里。',
          )
        : h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 } },
            h('div', { style: MUTED_SMALL }, `第 ${latest.page} 页`),
            h(
              'blockquote',
              {
                style: {
                  margin: 0,
                  padding: '2px 0 2px 10px',
                  borderLeft: `3px solid ${COLORS.border}`,
                  whiteSpace: 'pre-wrap',
                  overflowWrap: 'anywhere',
                  fontSize: 13,
                  lineHeight: 1.65,
                },
              },
              latest.quote,
            ),
            latest.note !== undefined && latest.note.trim().length > 0
              ? h(
                  'div',
                  {
                    style: {
                      fontSize: 12,
                      color: COLORS.muted,
                      lineHeight: 1.6,
                      whiteSpace: 'pre-wrap',
                      overflowWrap: 'anywhere',
                    },
                  },
                  `我的想法：${latest.note}`,
                )
              : null,
            h(
              'div',
              { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
              h(
                'button',
                { type: 'button', className: 'lib-btn', onClick: () => props.onShowHighlights() },
                `查看全部高亮（${detail.highlights.length}）`,
              ),
              detail.pdfAvailable && normalizePageNumber(latest.page) !== undefined
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'lib-btn',
                      onClick: () =>
                        props.onOpen(detail.id, {
                          page: latest.page,
                          ...(latest.id.length > 0 ? { highlightId: latest.id } : {}),
                        }),
                    },
                    '回原文',
                  )
                : null,
            ),
          ),
    ),
    h(
      'section',
      {
        'aria-label': '同课题论文',
        style: { ...NOTE_SECTION, borderBottom: 'none', paddingBottom: 0 },
      },
      h('div', { style: SECTION_ROW }, h('h4', { style: SECTION_TITLE }, '同课题论文')),
      detail.related.length === 0
        ? h(
            'div',
            { style: { fontSize: 12, color: COLORS.muted, lineHeight: 1.65 } },
            detail.projects.length === 0
              ? '关联课题后，这里会显示同课题的其他论文。'
              : '这个课题下暂时没有其他论文。',
          )
        : h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 } },
            ...detail.related.map((paper) =>
              h(
                'button',
                {
                  key: paper.id,
                  type: 'button',
                  className: 'lib-btn',
                  title: paper.title,
                  onClick: () => props.onSelectRelated(paper.id),
                  style: {
                    textAlign: 'left',
                    whiteSpace: 'normal',
                    overflowWrap: 'anywhere',
                    padding: '4px 8px',
                    background: 'transparent',
                    lineHeight: 1.5,
                  },
                },
                paper.title,
              ),
            ),
          ),
    ),
  )
}

export interface HighlightsTabProps {
  detail: WorkspaceDetail
  onOpen: (id: string, target?: { page: number; highlightId?: string }) => void
  onCopyPdfPageLink: (
    detail: WorkspaceDetail,
    highlight: WorkspaceDetail['highlights'][number],
  ) => Promise<void>
  onCopyHighlightBlockRef: (
    detail: WorkspaceDetail,
    highlight: WorkspaceDetail['highlights'][number],
  ) => Promise<void>
}

/** Highlight rows with page jumps and copy actions; all state stays in the parent. */
export function HighlightsTab(props: HighlightsTabProps): React.ReactElement {
  const { detail } = props
  const sorted = sortHighlightsByPage(detail.highlights)
  if (sorted.length === 0) {
    return h(
      'div',
      { style: { fontSize: 12, color: COLORS.muted, lineHeight: 1.7, padding: '6px 0' } },
      '还没有高亮。阅读时选中原文并保存的高亮，会按页码显示在这里。',
    )
  }
  return h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 } },
    sorted.some((highlight) => highlight.storage !== 'reference')
      ? h(
          'div',
          { style: MUTED_SMALL },
          '旧版「## 高亮」条目仍可按页预览并回原文；本版新保存的高亮写入独立的「## 高亮引用」区块，可复制块引用。',
        )
      : null,
    ...sorted.map((highlight, index) => {
      const { pageNumber, pdfLink } = highlightLinkState(detail, highlight)
      const canBack = detail.pdfAvailable && pageNumber !== undefined
      return h(
        'article',
        {
          key: highlight.id.length > 0 ? highlight.id : `hl-${index}`,
          'aria-label': `第 ${highlight.page} 页高亮`,
          style: {
            border: `1px solid ${COLORS.border}`,
            borderRadius: 8,
            padding: '8px 10px',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            minWidth: 0,
          },
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
            },
          },
          h(
            'span',
            { style: { fontSize: 11, fontWeight: 600, color: COLORS.accent } },
            `第 ${highlight.page} 页`,
          ),
          h('span', { style: MUTED_SMALL }, highlight.id),
        ),
        h(
          'blockquote',
          {
            style: {
              margin: 0,
              whiteSpace: 'pre-wrap',
              overflowWrap: 'anywhere',
              lineHeight: 1.7,
              fontSize: 13,
            },
          },
          highlight.quote,
        ),
        highlight.zhQuote !== undefined && highlight.zhQuote.trim().length > 0
          ? h(
              'div',
              { style: { minWidth: 0 } },
              h('div', { style: { ...MUTED_SMALL, marginBottom: 2 } }, '中文摘录'),
              h(
                'div',
                {
                  style: {
                    whiteSpace: 'pre-wrap',
                    overflowWrap: 'anywhere',
                    lineHeight: 1.7,
                    fontSize: 13,
                  },
                },
                highlight.zhQuote,
              ),
            )
          : null,
        highlight.note !== undefined && highlight.note.trim().length > 0
          ? h(
              'div',
              {
                style: {
                  background: COLORS.surface,
                  borderRadius: 6,
                  padding: '6px 8px',
                  minWidth: 0,
                },
              },
              h('div', { style: { ...MUTED_SMALL, marginBottom: 2 } }, '我的想法'),
              h(
                'div',
                {
                  style: {
                    whiteSpace: 'pre-wrap',
                    overflowWrap: 'anywhere',
                    lineHeight: 1.65,
                    fontSize: 12,
                  },
                },
                highlight.note,
              ),
            )
          : null,
        h(
          'div',
          {
            style: {
              display: 'flex',
              gap: 6,
              flexWrap: 'wrap',
              alignItems: 'center',
              minWidth: 0,
            },
          },
          h(
            'button',
            {
              type: 'button',
              className: 'lib-btn',
              disabled: !canBack,
              title: canBack
                ? '在阅读器中打开这一页并尝试定位到高亮'
                : !detail.pdfAvailable
                  ? 'PDF 不可用：请先重新关联 PDF；现在只能查看笔记。'
                  : '页码不可用，无法回到原文。',
              onClick: () => {
                if (canBack && pageNumber !== undefined)
                  props.onOpen(detail.id, {
                    page: pageNumber,
                    highlightId: highlight.id,
                  })
              },
            },
            '回原文',
          ),
          !canBack
            ? h(
                'span',
                { style: MUTED_SMALL },
                detail.pdfAvailable
                  ? '页码不可用，暂不能回到原文'
                  : 'PDF 不可用：仅可查看笔记，请先重新关联 PDF',
              )
            : null,
          pdfLink !== undefined
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'lib-btn',
                  title: pdfLink,
                  onClick: () => void props.onCopyPdfPageLink(detail, highlight),
                },
                '复制 PDF 页链接',
              )
            : null,
          highlight.storage === 'reference'
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'lib-btn',
                  title: '复制指向独立高亮区块的可嵌入块引用',
                  onClick: () => void props.onCopyHighlightBlockRef(detail, highlight),
                },
                '复制块引用',
              )
            : null,
        ),
      )
    }),
  )
}
