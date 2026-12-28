import * as React from 'react'
import type { WorkspaceBatchItemStatus, WorkspaceProject } from '../../shared/workspace.js'
import { projectLabel } from './format.js'
import { type BatchOperation, normalizeTag } from './properties.js'
import type { SelectedPaperView } from './selection.js'
import { COLORS, SMALL_TEXT } from './view-theme.js'

const h = React.createElement

/** One item in the per-paper batch result report. */
export interface BatchReportItem {
  id: string
  title: string
  outcome: 'saved' | 'unchanged' | 'conflict' | 'failed' | 'skipped'
  message: string
}

/** Human label for a batch item outcome (shared by the report and unit tests). */
export function batchReportOutcomeLabel(outcome: WorkspaceBatchItemStatus): string {
  switch (outcome) {
    case 'saved':
      return '成功'
    case 'unchanged':
      return '未改动'
    case 'conflict':
      return '冲突'
    case 'skipped':
      return '跳过'
    default:
      return '失败'
  }
}

/** Text colour for a batch item outcome. */
export function batchReportOutcomeColor(outcome: WorkspaceBatchItemStatus): string {
  if (outcome === 'failed') return COLORS.danger
  if (outcome === 'conflict') return COLORS.accent
  if (outcome === 'unchanged' || outcome === 'skipped') return COLORS.muted
  return COLORS.success
}

/** Keep the selected project valid when the available project list changes. */
export function effectiveBatchProjectKey(
  options: readonly Pick<WorkspaceProject, 'key'>[],
  preferred: string,
): string {
  return options.some((project) => project.key === preferred) ? preferred : (options[0]?.key ?? '')
}

export interface BatchReportProps {
  report: readonly BatchReportItem[] | null
  onClose: () => void
}

/** Per-paper outcome list; purely derived from a finished batch response. */
export function BatchReport(props: BatchReportProps): React.ReactElement | null {
  const report = props.report
  if (report === null) return null
  return h(
    'div',
    {
      role: 'status',
      'aria-live': 'polite',
      style: {
        border: `1px solid ${COLORS.border}`,
        borderRadius: 8,
        padding: '8px 10px',
        fontSize: 12,
        background: COLORS.surface,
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
          marginBottom: 6,
        },
      },
      h('strong', null, '批量操作结果'),
      h(
        'button',
        { type: 'button', className: 'lib-link', onClick: () => props.onClose() },
        '关闭结果',
      ),
    ),
    h(
      'ul',
      {
        style: {
          margin: 0,
          padding: 0,
          listStyle: 'none',
          display: 'flex',
          flexDirection: 'column',
          gap: 3,
        },
      },
      ...report.map((item) =>
        h(
          'li',
          {
            key: item.id,
            style: { display: 'flex', gap: 6, alignItems: 'flex-start', minWidth: 0 },
          },
          h(
            'span',
            {
              style: {
                flexShrink: 0,
                fontWeight: 600,
                color: batchReportOutcomeColor(item.outcome),
              },
            },
            batchReportOutcomeLabel(item.outcome),
          ),
          h(
            'span',
            { style: { minWidth: 0, overflowWrap: 'anywhere', lineHeight: 1.55 } },
            `${item.title}：${item.message}`,
          ),
        ),
      ),
    ),
  )
}

export interface BatchPanelProps {
  showBack: boolean
  narrow: boolean
  selectedCount: number
  selectedRows: readonly SelectedPaperView[]
  projectOptions: readonly WorkspaceProject[]
  batchProjectKey: string
  batchTag: string
  batchBusy: boolean
  batchError: string | null
  batchReport: readonly BatchReportItem[] | null
  /** Reads the live batch-tag value for Enter/click handlers without stale closures. */
  getLatestBatchTag: () => string
  onBack: () => void
  onClearSelection: () => void
  onProjectKeyChange: (value: string) => void
  onTagChange: (value: string) => void
  onRunBatch: (operation: BatchOperation) => void
  onCloseReport: () => void
}

/** D02 batch actions + explicit selected-paper disclosure + itemised report. */
export function BatchPanel(props: BatchPanelProps): React.ReactElement {
  const report =
    props.batchReport === null
      ? null
      : h(BatchReport, { report: props.batchReport, onClose: props.onCloseReport })
  const projectOptions = props.projectOptions
  const effectiveProjectKey = effectiveBatchProjectKey(projectOptions, props.batchProjectKey)
  return h(
    'section',
    {
      'aria-label': '批量操作',
      style: {
        border: `1px solid ${COLORS.border}`,
        borderRadius: 10,
        padding: 12,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        minWidth: 0,
        maxWidth: '100%',
        background: props.showBack ? 'transparent' : COLORS.surface,
      },
    },
    props.showBack && props.narrow
      ? h(
          'button',
          {
            type: 'button',
            className: 'lib-btn',
            onClick: () => props.onBack(),
            style: { alignSelf: 'flex-start' },
          },
          '← 返回列表',
        )
      : null,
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
      h('strong', { style: { fontSize: 14 } }, `已选 ${props.selectedCount} 篇`),
      h(
        'button',
        {
          type: 'button',
          className: 'lib-btn',
          disabled: props.batchBusy,
          onClick: props.onClearSelection,
        },
        '取消选择',
      ),
    ),
    h(
      'details',
      {
        'data-rd-batch-selection': '1',
        style: { fontSize: 12, color: COLORS.muted },
      },
      h(
        'summary',
        { style: { cursor: 'pointer', width: 'fit-content' } },
        `查看所选 ${props.selectedRows.length} 篇（含未加载页）`,
      ),
      h(
        'ul',
        {
          style: {
            margin: '6px 0 0',
            paddingLeft: 18,
            display: 'flex',
            flexDirection: 'column',
            gap: 3,
            overflowWrap: 'anywhere',
          },
        },
        ...props.selectedRows.map((row) =>
          h(
            'li',
            { key: row.id, 'data-rd-batch-item': row.id },
            h('span', null, row.title),
            row.loaded ? null : h('span', { style: { color: COLORS.muted } }, '（尚未加载）'),
            h('span', { style: { color: COLORS.muted, fontSize: 11 } }, `  ${row.id}`),
          ),
        ),
      ),
    ),
    h(
      'div',
      { style: { fontSize: 12, color: COLORS.muted, lineHeight: 1.6 } },
      '对每篇论文单独提交增量修改，并逐项报告结果；不会改动其他笔记。',
    ),
    h(
      'div',
      {
        role: 'group',
        'aria-label': '追加课题',
        style: { display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 },
      },
      h(
        'label',
        { htmlFor: 'lib-batch-project', style: { fontSize: 12, fontWeight: 600 } },
        '追加课题',
      ),
      projectOptions.length === 0
        ? h('div', { style: SMALL_TEXT }, '还没有课题。请先在单篇论文详情中新建课题。')
        : h(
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
              'select',
              {
                id: 'lib-batch-project',
                className: 'lib-input',
                'aria-label': '要追加的课题',
                value: effectiveProjectKey,
                disabled: props.batchBusy,
                onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
                  props.onProjectKeyChange(event.target.value),
                style: { flex: '1 1 150px', minWidth: 0, maxWidth: '100%' },
              },
              ...projectOptions.map((project) =>
                h('option', { key: project.key, value: project.key }, projectLabel(project)),
              ),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'lib-btn',
                disabled: props.batchBusy || effectiveProjectKey.length === 0,
                onClick: () =>
                  void props.onRunBatch({ kind: 'add-project', project: effectiveProjectKey }),
              },
              '追加到所选',
            ),
          ),
    ),
    h(
      'div',
      {
        role: 'group',
        'aria-label': '追加标签',
        style: { display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 },
      },
      h(
        'label',
        { htmlFor: 'lib-batch-tag', style: { fontSize: 12, fontWeight: 600 } },
        '追加标签',
      ),
      h(
        'div',
        {
          style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', minWidth: 0 },
        },
        h('input', {
          id: 'lib-batch-tag',
          type: 'text',
          className: 'lib-input',
          value: props.batchTag,
          placeholder: '输入标签，如 机器人智能体',
          disabled: props.batchBusy,
          onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
            props.onTagChange(event.target.value),
          onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault()
              void props.onRunBatch({ kind: 'add-tag', tag: props.getLatestBatchTag() })
            }
          },
          style: { flex: '1 1 150px', minWidth: 0 },
        }),
        h(
          'button',
          {
            type: 'button',
            className: 'lib-btn',
            disabled: props.batchBusy || normalizeTag(props.batchTag).length === 0,
            onClick: () =>
              void props.onRunBatch({
                kind: 'add-tag',
                tag: normalizeTag(props.getLatestBatchTag()),
              }),
          },
          '追加标签到所选',
        ),
      ),
    ),
    h(
      'div',
      {
        role: 'group',
        'aria-label': '标读',
        style: { display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 },
      },
      h('span', { style: { fontSize: 12, fontWeight: 600 } }, '标读'),
      h(
        'button',
        {
          type: 'button',
          className: 'lib-btn',
          disabled: props.batchBusy,
          onClick: () => void props.onRunBatch({ kind: 'mark-read' }),
          style: { alignSelf: 'flex-start' },
        },
        '将所选全部标为已读',
      ),
    ),
    props.batchBusy
      ? h('div', { role: 'status', style: SMALL_TEXT }, '正在逐篇提交，请稍候…')
      : null,
    props.batchError !== null
      ? h('div', { role: 'alert', style: { fontSize: 12, color: COLORS.danger } }, props.batchError)
      : null,
    report,
  )
}
