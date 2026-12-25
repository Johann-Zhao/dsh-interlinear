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

export interface ImportProblem {
  readonly name: string
  readonly state: 'failed' | 'notProcessed'
  readonly reason: string
}

export interface ImportBatchSummary {
  readonly ok: boolean
  /** `total` matches the number of per-file outcomes. */
  readonly consistent: boolean
  readonly counts: Record<ImportFileState, number>
  /** Counts only, for the import result panel. */
  readonly headline: string
  readonly message: string
  /** Every failed/notProcessed file with its original name and reason, untruncated. */
  readonly problems: readonly ImportProblem[]
}

function countParts(counts: Record<ImportFileState, number>): string {
  return [
    counts.imported > 0 ? `导入 ${counts.imported} 篇` : '',
    counts.duplicate > 0 ? `重复 ${counts.duplicate} 篇` : '',
    counts.failed > 0 ? `失败 ${counts.failed} 篇` : '',
    counts.notProcessed > 0 ? `未处理 ${counts.notProcessed} 篇` : '',
  ]
    .filter((part) => part.length > 0)
    .join('，')
}

/**
 * Every selected file receives exactly one outcome. `ok` requires both that
 * counts add up to the declared total and that no file failed or was skipped.
 */
export function summarizeImportBatch(batch: ImportBatchOutcome): ImportBatchSummary {
  const counts: Record<ImportFileState, number> = {
    imported: 0,
    duplicate: 0,
    failed: 0,
    notProcessed: 0,
  }
  for (const file of batch.files) counts[file.state] += 1
  const problems: ImportProblem[] = batch.files
    .filter((file) => file.state === 'failed' || file.state === 'notProcessed')
    .map((file) => ({
      name: file.name,
      state: file.state as 'failed' | 'notProcessed',
      reason: file.message ?? (file.state === 'failed' ? '导入失败' : '未处理'),
    }))
  const consistent = Number.isInteger(batch.total) && batch.total === batch.files.length
  const headline = countParts(counts) || '没有选择 PDF'
  const detail = problems
    .slice(0, 5)
    .map((problem) => `${problem.name}：${problem.reason}`)
    .join('；')
  const mismatch = consistent
    ? ''
    : `（汇总不一致：逐文件结果 ${batch.files.length} 项 / 声明总数 ${batch.total} 项）`
  return {
    ok: consistent && problems.length === 0,
    consistent,
    counts,
    headline,
    problems,
    message: `${headline}${detail.length > 0 ? `（${detail}${problems.length > 5 ? '…' : ''}）` : ''}${mismatch}`,
  }
}

export interface ImportRetryMergeResult {
  readonly batch: ImportBatchOutcome
  /** The retry outcome had exactly one valid result for each failed target. */
  readonly consistent: boolean
  /** Indices into `batch.files` that are still in `failed` and retryable. */
  readonly retryableIndices: readonly number[]
}

/**
 * Replace only the failed slots targeted by a retry with their new outcomes,
 * preserving every other selected file and the original selected total.
 * Successful/duplicate retries leave the failed set; still-failed entries stay
 * failed with their latest reason.
 */
export function mergeImportRetry(
  previous: ImportBatchOutcome,
  retryTargetIndices: readonly number[],
  retryOutcome: ImportBatchOutcome,
): ImportRetryMergeResult {
  const files = previous.files.map((file) => ({ ...file }))
  const uniqueTargets = new Set(retryTargetIndices)
  const consistent =
    previous.total === previous.files.length &&
    Number.isInteger(retryOutcome.total) &&
    retryOutcome.total === retryTargetIndices.length &&
    retryOutcome.files.length === retryTargetIndices.length &&
    uniqueTargets.size === retryTargetIndices.length &&
    retryTargetIndices.every(
      (index) => index >= 0 && index < files.length && files[index]?.state === 'failed',
    )
  if (consistent) {
    retryTargetIndices.forEach((targetIndex, retryIndex) => {
      const next = retryOutcome.files[retryIndex]
      if (next !== undefined) files[targetIndex] = { ...next }
    })
  }
  const batch: ImportBatchOutcome = { total: files.length, files }
  return {
    batch,
    consistent,
    retryableIndices: files.flatMap((file, index) => (file.state === 'failed' ? [index] : [])),
  }
}
