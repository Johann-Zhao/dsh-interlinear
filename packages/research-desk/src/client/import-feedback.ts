export type ImportFileState = 'imported' | 'duplicate' | 'failed' | 'notProcessed'

export interface ImportFileOutcome {
  readonly name: string
  readonly state: ImportFileState
  readonly message?: string
}

export interface ImportBatchOutcome {
  readonly total: number
  readonly files: readonly ImportFileOutcome[]
}

export interface ImportBatchSummary {
  readonly ok: boolean
  readonly counts: Record<ImportFileState, number>
  readonly message: string
}

/** Every selected PDF receives exactly one outcome, and counts add up to the input count. */
export function summarizeImportBatch(batch: ImportBatchOutcome): ImportBatchSummary {
  const counts: Record<ImportFileState, number> = {
    imported: 0,
    duplicate: 0,
    failed: 0,
    notProcessed: 0,
  }
  for (const file of batch.files) counts[file.state] += 1
  const problem = batch.files.filter(
    (file) => file.state === 'failed' || file.state === 'notProcessed',
  )
  const parts = [
    counts.imported > 0 ? `导入 ${counts.imported} 篇` : '',
    counts.duplicate > 0 ? `重复 ${counts.duplicate} 篇` : '',
    counts.failed > 0 ? `失败 ${counts.failed} 篇` : '',
    counts.notProcessed > 0 ? `未处理 ${counts.notProcessed} 篇` : '',
  ].filter((part) => part.length > 0)
  const detail = problem
    .slice(0, 5)
    .map(
      (file) =>
        `${file.name}：${file.message ?? (file.state === 'failed' ? '导入失败' : '未处理')}`,
    )
    .join('；')
  return {
    ok: problem.length === 0,
    counts,
    message: `${parts.join('，') || '没有选择 PDF'}${detail.length > 0 ? `（${detail}${problem.length > 5 ? '…' : ''}）` : ''}`,
  }
}
