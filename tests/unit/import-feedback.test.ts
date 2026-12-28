import { describe, expect, it } from 'vitest'
import {
  type ImportBatchOutcome,
  mergeImportRetry,
  summarizeImportBatch,
} from '../../src/client/import-feedback'

describe('import batch feedback', () => {
  it('counts every selected file exactly once and never reports failure as success', () => {
    const summary = summarizeImportBatch({
      total: 4,
      files: [
        { name: 'ok.pdf', state: 'imported' },
        { name: 'same.pdf', state: 'duplicate' },
        { name: 'bad.pdf', state: 'failed', message: '网络断开' },
        { name: 'later.pdf', state: 'notProcessed' },
      ],
    })
    expect(summary.ok).toBe(false)
    expect(summary.counts).toEqual({ imported: 1, duplicate: 1, failed: 1, notProcessed: 1 })
    expect(summary.message).toContain('导入 1 篇')
    expect(summary.message).toContain('失败 1 篇')
    expect(summary.message).toContain('bad.pdf：网络断开')
  })

  it('reports mixed success only when no file failed or was skipped', () => {
    const summary = summarizeImportBatch({
      total: 2,
      files: [
        { name: 'ok.pdf', state: 'imported' },
        { name: 'same.pdf', state: 'duplicate' },
      ],
    })
    expect(summary.ok).toBe(true)
    expect(summary.message).toBe('导入 1 篇，重复 1 篇')
  })

  it('marks a declared total that disagrees with per-file outcomes as inconsistent and not ok', () => {
    const summary = summarizeImportBatch({
      total: 3,
      files: [
        { name: 'ok.pdf', state: 'imported' },
        { name: 'same.pdf', state: 'duplicate' },
      ],
    })
    expect(summary.consistent).toBe(false)
    expect(summary.ok).toBe(false)
    expect(summary.counts).toEqual({ imported: 1, duplicate: 1, failed: 0, notProcessed: 0 })
    expect(summary.headline).toBe('导入 1 篇，重复 1 篇')
    expect(summary.message).toContain('汇总不一致')

    const nonInteger = summarizeImportBatch({
      total: 1.5,
      files: [{ name: 'ok.pdf', state: 'imported' }],
    })
    expect(nonInteger.consistent).toBe(false)
    expect(nonInteger.ok).toBe(false)
  })

  it('counts non-PDF files as notProcessed and keeps every problem name and reason untruncated', () => {
    const files = [
      { name: 'ok.pdf', state: 'imported' as const },
      { name: 'notes.txt', state: 'notProcessed' as const, message: '仅支持 PDF 文件，未上传' },
      ...Array.from({ length: 6 }, (_, index) => ({
        name: `bad-${index + 1}.pdf`,
        state: 'failed' as const,
        message: `原因 ${index + 1}`,
      })),
    ]
    const summary = summarizeImportBatch({ total: 8, files })
    expect(summary.consistent).toBe(true)
    expect(summary.ok).toBe(false)
    expect(summary.counts).toEqual({ imported: 1, duplicate: 0, failed: 6, notProcessed: 1 })
    expect(Object.values(summary.counts).reduce((sum, count) => sum + count, 0)).toBe(8)
    expect(summary.headline).toBe('导入 1 篇，失败 6 篇，未处理 1 篇')
    expect(summary.problems).toHaveLength(7)
    expect(summary.problems.map((problem) => problem.name)).toEqual([
      'notes.txt',
      'bad-1.pdf',
      'bad-2.pdf',
      'bad-3.pdf',
      'bad-4.pdf',
      'bad-5.pdf',
      'bad-6.pdf',
    ])
    expect(summary.problems[0]).toEqual({
      name: 'notes.txt',
      state: 'notProcessed',
      reason: '仅支持 PDF 文件，未上传',
    })
    expect(summary.problems[6]?.reason).toBe('原因 6')
    expect(summary.message).toContain('bad-4.pdf：原因 4')
    expect(summary.message).toContain('…')
    expect(summary.problems[5]?.name).toBe('bad-5.pdf')
  })

  it('merges only retried failed slots, keeps totals conserved, and lets successes/duplicates clear failures', () => {
    const previous: ImportBatchOutcome = {
      total: 4,
      files: [
        { name: 'ok.pdf', state: 'imported' },
        { name: 'same.pdf', state: 'duplicate' },
        { name: 'bad.pdf', state: 'failed', message: '网络断开' },
        { name: 'notes.txt', state: 'notProcessed', message: '仅支持 PDF 文件，未上传' },
      ],
    }
    const stillFailing = mergeImportRetry(previous, [2], {
      total: 1,
      files: [{ name: 'bad.pdf', state: 'failed', message: '仍失败' }],
    })
    expect(stillFailing.consistent).toBe(true)
    expect(stillFailing.retryableIndices).toEqual([2])
    expect(stillFailing.batch.total).toBe(4)
    expect(stillFailing.batch.files[2]).toEqual({
      name: 'bad.pdf',
      state: 'failed',
      message: '仍失败',
    })
    expect(stillFailing.batch.files[0]).toEqual({ name: 'ok.pdf', state: 'imported' })
    const stillSummary = summarizeImportBatch(stillFailing.batch)
    expect(stillSummary.ok).toBe(false)
    expect(stillSummary.counts).toEqual({ imported: 1, duplicate: 1, failed: 1, notProcessed: 1 })
    expect(Object.values(stillSummary.counts).reduce((sum, count) => sum + count, 0)).toBe(4)

    const success = mergeImportRetry(previous, [2], {
      total: 1,
      files: [{ name: 'bad.pdf', state: 'imported' }],
    })
    expect(success.consistent).toBe(true)
    expect(success.retryableIndices).toEqual([])
    expect(success.batch.total).toBe(4)
    expect(success.batch.files[2]).toEqual({ name: 'bad.pdf', state: 'imported' })
    const successSummary = summarizeImportBatch(success.batch)
    expect(successSummary.counts).toEqual({
      imported: 2,
      duplicate: 1,
      failed: 0,
      notProcessed: 1,
    })

    const duplicateOnRetry = mergeImportRetry(previous, [2], {
      total: 1,
      files: [{ name: 'bad.pdf', state: 'duplicate' }],
    })
    expect(duplicateOnRetry.consistent).toBe(true)
    expect(duplicateOnRetry.batch.files[2]).toEqual({ name: 'bad.pdf', state: 'duplicate' })
    expect(duplicateOnRetry.retryableIndices).toEqual([])
    expect(summarizeImportBatch(duplicateOnRetry.batch).counts).toEqual({
      imported: 1,
      duplicate: 2,
      failed: 0,
      notProcessed: 1,
    })
  })

  it('rejects inconsistent retry outcomes without changing the batch', () => {
    const previous: ImportBatchOutcome = {
      total: 2,
      files: [
        { name: 'ok.pdf', state: 'imported' },
        { name: 'bad.pdf', state: 'failed', message: '原失败' },
      ],
    }
    const wrongCount = mergeImportRetry(previous, [1], { total: 2, files: [] })
    expect(wrongCount.consistent).toBe(false)
    expect(wrongCount.batch.files[1]?.state).toBe('failed')
    expect(wrongCount.batch.total).toBe(2)

    const notFailedTarget = mergeImportRetry(previous, [0], {
      total: 1,
      files: [{ name: 'ok.pdf', state: 'imported' }],
    })
    expect(notFailedTarget.consistent).toBe(false)
    expect(notFailedTarget.retryableIndices).toEqual([1])
  })
})
