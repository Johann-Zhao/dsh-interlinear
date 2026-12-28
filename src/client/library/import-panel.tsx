import * as React from 'react'
import type { ImportBatchOutcome } from '../import-feedback.js'
import { summarizeImportBatch } from '../import-feedback.js'
import { COLORS, MUTED_SMALL, SECTION_ROW } from './view-theme.js'

const h = React.createElement

/** View model for the import result card (kept pure for unit coverage). */
export function importResultSummary(batch: ImportBatchOutcome | null) {
  const summary = batch === null ? undefined : summarizeImportBatch(batch)
  return { summary, failedCount: summary?.counts.failed ?? 0 }
}

export interface ImportPanelProps {
  importBusy: boolean
  importFilePath: string
  importFolderPath: string
  onClose: () => void
  onPickFiles: () => void
  onFilePathChange: (value: string) => void
  onSubmitFilePath: () => void
  onFolderPathChange: (value: string) => void
  onSubmitFolderPath: () => void
}

/** Import popover: pick PDFs, import by file path or by folder path. */
export function ImportPanel(props: ImportPanelProps): React.ReactElement {
  const inputRow = (
    label: string,
    id: string,
    value: string,
    placeholder: string,
    onChange: (value: string) => void,
    onSubmit: () => void,
    buttonLabel: string,
  ): React.ReactElement =>
    h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 } },
      h('label', { htmlFor: id, style: { fontSize: 12, fontWeight: 600 } }, label),
      h(
        'div',
        { style: { display: 'flex', gap: 6, minWidth: 0, flexWrap: 'wrap' } },
        h('input', {
          id,
          type: 'text',
          className: 'lib-input',
          value,
          placeholder,
          disabled: props.importBusy,
          onChange: (event: React.ChangeEvent<HTMLInputElement>) => onChange(event.target.value),
          onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault()
              onSubmit()
            }
          },
          style: { flex: '1 1 180px', minWidth: 0 },
        }),
        h(
          'button',
          { type: 'button', className: 'lib-btn', disabled: props.importBusy, onClick: onSubmit },
          buttonLabel,
        ),
      ),
    )
  return h(
    React.Fragment,
    { key: 'import-layer' },
    h('div', {
      key: 'import-backdrop',
      'aria-hidden': true,
      style: { position: 'fixed', inset: 0, zIndex: 40 },
      onClick: () => props.onClose(),
    }),
    h(
      'div',
      {
        key: 'import-panel',
        id: 'lib-import-menu',
        role: 'dialog',
        'aria-label': '导入论文',
        style: {
          position: 'absolute',
          right: 0,
          top: 'calc(100% + 6px)',
          zIndex: 41,
          width: 'min(380px, calc(100vw - 24px))',
          background: COLORS.solid,
          border: `1px solid ${COLORS.border}`,
          borderRadius: 10,
          padding: '12px 14px',
          boxShadow: '0 10px 28px rgba(0,0,0,0.18)',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          textAlign: 'left',
        },
      },
      h(
        'div',
        { style: SECTION_ROW },
        h('strong', { style: { fontSize: 13 } }, '导入论文'),
        h(
          'button',
          {
            type: 'button',
            className: 'lib-btn',
            onClick: () => props.onClose(),
          },
          '关闭',
        ),
      ),
      h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
        h(
          'button',
          {
            type: 'button',
            className: 'lib-btn lib-btn-primary',
            disabled: props.importBusy,
            onClick: props.onPickFiles,
          },
          '选择 PDF 文件…',
        ),
        h('span', { style: MUTED_SMALL }, '可多选 PDF；也可以把 PDF 拖到工作区任意位置。'),
      ),
      inputRow(
        '按 PDF 路径导入',
        'lib-import-file-path',
        props.importFilePath,
        '例如 C:\\Users\\…\\论文.pdf',
        (value) => props.onFilePathChange(value),
        () => props.onSubmitFilePath(),
        '按路径导入',
      ),
      inputRow(
        '按文件夹导入',
        'lib-import-folder-path',
        props.importFolderPath,
        '文件夹路径（导入其中的 PDF）',
        (value) => props.onFolderPathChange(value),
        () => props.onSubmitFolderPath(),
        '导入文件夹',
      ),
      h(
        'span',
        { style: MUTED_SMALL },
        '导入只读取你选择的 PDF 或目录；写入目标由工作台服务决定。',
      ),
    ),
  )
}

export interface ImportResultProps {
  batch: ImportBatchOutcome | null
  refreshError: string | null
  importBusy: boolean
  queryLoading: boolean
  onRetryFailed: () => void
  onRetryRefresh: () => void
}

/** Import summary, retry-failed action and independent list-refresh recovery. */
export function ImportResult(props: ImportResultProps): React.ReactElement | null {
  const batch = props.batch
  const refreshError = props.refreshError
  if (batch === null && refreshError === null) return null
  const { summary, failedCount } = importResultSummary(batch)
  return h(
    'div',
    {
      key: 'import-result',
      'data-rd-import-result': '1',
      style: {
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        padding: '8px 10px',
        border: `1px solid ${COLORS.border}`,
        borderRadius: 8,
        background: COLORS.surface,
        fontSize: 12,
        lineHeight: 1.55,
        minWidth: 0,
      },
    },
    h(
      'div',
      {
        style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap', minWidth: 0 },
      },
      h(
        'strong',
        { style: { fontSize: 12, color: COLORS.fg } },
        batch === null ? '论文库刷新' : '导入结果',
      ),
      summary === undefined
        ? null
        : h(
            'span',
            {
              'data-rd-import-summary': '1',
              role: 'status',
              'aria-live': 'polite',
              style: { color: COLORS.fg, overflowWrap: 'anywhere' },
            },
            summary.headline,
          ),
    ),
    summary !== undefined && summary.problems.length > 0
      ? h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 } },
          ...summary.problems.map((problem, index) =>
            h(
              'div',
              {
                key: `${problem.name}-${index}`,
                'data-rd-import-problem': problem.state,
                style: {
                  color: problem.state === 'failed' ? COLORS.danger : COLORS.muted,
                  overflowWrap: 'anywhere',
                },
              },
              `${problem.state === 'failed' ? '失败' : '未处理'}：${problem.name}：${problem.reason}`,
            ),
          ),
        )
      : null,
    refreshError !== null
      ? h(
          'div',
          {
            'data-rd-import-refresh-error': '1',
            role: 'alert',
            style: { color: COLORS.danger, overflowWrap: 'anywhere' },
          },
          `论文列表刷新失败：${refreshError}`,
        )
      : null,
    failedCount > 0 || refreshError !== null
      ? h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          failedCount > 0
            ? h(
                'button',
                {
                  type: 'button',
                  'data-rd-import-retry': '1',
                  className: 'lib-btn lib-btn-primary',
                  disabled: props.importBusy || props.queryLoading,
                  onClick: () => props.onRetryFailed(),
                },
                `仅重试失败项 ${failedCount} 个`,
              )
            : null,
          refreshError !== null
            ? h(
                'button',
                {
                  type: 'button',
                  'data-rd-import-refresh': '1',
                  className: failedCount > 0 ? 'lib-btn' : 'lib-btn lib-btn-primary',
                  disabled: props.importBusy || props.queryLoading,
                  onClick: () => props.onRetryRefresh(),
                },
                props.queryLoading ? '正在刷新…' : '重新刷新',
              )
            : null,
        )
      : null,
  )
}
