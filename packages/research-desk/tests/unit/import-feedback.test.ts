import { describe, expect, it } from 'vitest'
import { summarizeImportBatch } from '../../src/client/import-feedback'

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
})
