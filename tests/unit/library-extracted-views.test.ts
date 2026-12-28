import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  BatchReport,
  batchReportOutcomeColor,
  batchReportOutcomeLabel,
  effectiveBatchProjectKey,
} from '../../src/client/library/batch-panel.js'
import {
  ImportPanel,
  ImportResult,
  importResultSummary,
} from '../../src/client/library/import-panel.js'
import { COLORS } from '../../src/client/library/view-theme.js'

describe('extracted library views: batch report logic', () => {
  it('maps every item outcome to its original label and colour', () => {
    expect(
      (['saved', 'unchanged', 'conflict', 'failed', 'skipped'] as const).map(
        batchReportOutcomeLabel,
      ),
    ).toEqual(['成功', '未改动', '冲突', '失败', '跳过'])
    expect(batchReportOutcomeColor('saved')).toBe(COLORS.success)
    expect(batchReportOutcomeColor('unchanged')).toBe(COLORS.muted)
    expect(batchReportOutcomeColor('skipped')).toBe(COLORS.muted)
    expect(batchReportOutcomeColor('conflict')).toBe(COLORS.accent)
    expect(batchReportOutcomeColor('failed')).toBe(COLORS.danger)
  })

  it('keeps the preferred project only while it still exists, otherwise falls back to the first', () => {
    const options = [{ key: 'agents' }, { key: 'robotics' }]
    expect(effectiveBatchProjectKey(options, 'robotics')).toBe('robotics')
    expect(effectiveBatchProjectKey(options, 'removed')).toBe('agents')
    expect(effectiveBatchProjectKey([], 'agents')).toBe('')
  })

  it('renders per-item labels and the close action in the same report roles', () => {
    const html = renderToStaticMarkup(
      createElement(BatchReport, {
        report: [
          { id: 'a', title: 'Paper A', outcome: 'saved', message: '已保存' },
          { id: 'b', title: 'Paper B', outcome: 'conflict', message: '基线已变化' },
          { id: 'c', title: 'Paper C', outcome: 'skipped', message: '已移出筛选' },
        ],
        onClose: () => undefined,
      }),
    )
    expect(html).toContain('role="status"')
    expect(html).toContain('批量操作结果')
    expect(html).toContain('关闭结果')
    expect(html).toContain('成功')
    expect(html).toContain('冲突')
    expect(html).toContain('跳过')
    expect(html).toContain('Paper A：已保存')
    expect(html).toContain('Paper C：已移出筛选')
    expect(
      renderToStaticMarkup(createElement(BatchReport, { report: null, onClose: () => undefined })),
    ).toBe('')
  })
})

describe('extracted library views: import panel and result', () => {
  const failedBatch = {
    total: 2,
    files: [
      { name: 'ok.pdf', state: 'imported' as const },
      { name: 'bad.pdf', state: 'failed' as const, message: '网络断开' },
    ],
  }

  it('derives the failed retry count from the shared import summary', () => {
    expect(importResultSummary(null)).toEqual({ summary: undefined, failedCount: 0 })
    const result = importResultSummary(failedBatch)
    expect(result.failedCount).toBe(1)
    expect(result.summary?.headline).toContain('导入 1 篇')
    expect(result.summary?.problems).toEqual([
      { name: 'bad.pdf', state: 'failed', reason: '网络断开' },
    ])
  })

  it('shows failed retry and independent refresh retry without conflating them', () => {
    const html = renderToStaticMarkup(
      createElement(ImportResult, {
        batch: failedBatch,
        refreshError: '读取超时',
        importBusy: false,
        queryLoading: false,
        onRetryFailed: () => undefined,
        onRetryRefresh: () => undefined,
      }),
    )
    expect(html).toContain('data-rd-import-result="1"')
    expect(html).toContain('data-rd-import-retry="1"')
    expect(html).toContain('仅重试失败项 1 个')
    expect(html).toContain('data-rd-import-refresh-error="1"')
    expect(html).toContain('论文列表刷新失败：读取超时')
    expect(html).toContain('data-rd-import-refresh="1"')
    expect(html).toContain('重新刷新')

    const refreshOnly = renderToStaticMarkup(
      createElement(ImportResult, {
        batch: null,
        refreshError: '读取超时',
        importBusy: false,
        queryLoading: true,
        onRetryFailed: () => undefined,
        onRetryRefresh: () => undefined,
      }),
    )
    expect(refreshOnly).toContain('论文库刷新')
    expect(refreshOnly).not.toContain('data-rd-import-retry=')
    expect(refreshOnly).toContain('正在刷新…')
    expect(refreshOnly).toContain('disabled=""')
    expect(
      renderToStaticMarkup(
        createElement(ImportResult, {
          batch: null,
          refreshError: null,
          importBusy: false,
          queryLoading: false,
          onRetryFailed: () => undefined,
          onRetryRefresh: () => undefined,
        }),
      ),
    ).toBe('')
  })

  it('preserves import panel controls, enabled state and busy disable', () => {
    const html = renderToStaticMarkup(
      createElement(ImportPanel, {
        importBusy: false,
        importFilePath: 'C:\\papers\\a.pdf',
        importFolderPath: 'C:\\papers',
        onClose: () => undefined,
        onPickFiles: () => undefined,
        onFilePathChange: () => undefined,
        onSubmitFilePath: () => undefined,
        onFolderPathChange: () => undefined,
        onSubmitFolderPath: () => undefined,
      }),
    )
    expect(html).toContain('id="lib-import-menu"')
    expect(html).toContain('选择 PDF 文件…')
    expect(html).toContain('id="lib-import-file-path"')
    expect(html).toContain('value="C:\\papers\\a.pdf"')
    expect(html).toContain('按路径导入')
    expect(html).toContain('id="lib-import-folder-path"')
    expect(html).toContain('value="C:\\papers"')
    expect(html).toContain('导入文件夹')
    expect(html).not.toContain('disabled=""')
    const busy = renderToStaticMarkup(
      createElement(ImportPanel, {
        importBusy: true,
        importFilePath: '',
        importFolderPath: '',
        onClose: () => undefined,
        onPickFiles: () => undefined,
        onFilePathChange: () => undefined,
        onSubmitFilePath: () => undefined,
        onFolderPathChange: () => undefined,
        onSubmitFolderPath: () => undefined,
      }),
    )
    expect(busy).toContain('disabled=""')
  })
})
