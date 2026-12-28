/**
 * Container-width layout and compact copy for the library workspace.
 *
 * Pure helpers: the component measures its own root with ResizeObserver and
 * feeds the content width here, never the outer window width. The thresholds
 * leave enough room for the list at 1366-class workspaces while still
 * switching to one pane quickly in a narrow host panel.
 */

export const LIBRARY_LAYOUT_FALLBACK_WIDTH = 1280
export const LIBRARY_WIDE_MIN_WIDTH = 1000
export const LIBRARY_NARROW_MAX_WIDTH = 760

export type LibraryColumnMode = 'three' | 'two' | 'one'

export interface LibraryLayoutPlan {
  readonly mode: LibraryColumnMode
  readonly columns: 1 | 2 | 3
  /** Worklist + list + detail; false means the worklist lives in the drawer. */
  readonly wide: boolean
  /** One pane at a time (list or detail), with compact spacing. */
  readonly narrow: boolean
  readonly compact: boolean
  readonly gridTemplateColumns: string
  readonly gap: number
  readonly panePadding: number
  readonly topbarGap: number
}

function normalizeWidth(width: number | null | undefined): number {
  if (width === null || width === undefined) return LIBRARY_LAYOUT_FALLBACK_WIDTH
  if (!Number.isFinite(width) || width <= 0) return 0
  return Math.floor(width)
}

/**
 * Decide columns and spacing from the actual library container width.
 * `null`/`undefined` is the pre-measurement fallback (wide); a real zero or
 * invalid width collapses to the compact one-pane layout.
 */
export function planLibraryColumns(width: number | null | undefined): LibraryLayoutPlan {
  const measured = normalizeWidth(width)
  const narrow = measured < LIBRARY_NARROW_MAX_WIDTH
  const wide = !narrow && measured >= LIBRARY_WIDE_MIN_WIDTH
  const mode: LibraryColumnMode = narrow ? 'one' : wide ? 'three' : 'two'
  const compact = narrow
  return {
    mode,
    columns: narrow ? 1 : wide ? 3 : 2,
    wide,
    narrow,
    compact,
    gridTemplateColumns: wide
      ? '196px minmax(0, 1fr) 340px'
      : narrow
        ? 'minmax(0, 1fr)'
        : 'minmax(0, 1fr) 340px',
    gap: compact ? 8 : 12,
    panePadding: compact ? 10 : 12,
    topbarGap: compact ? 6 : 8,
  }
}

/** Header count: one meaning only — how many papers match the current query. */
export function formatMatchCount(totalMatched: number): string {
  const count =
    typeof totalMatched === 'number' && Number.isFinite(totalMatched)
      ? Math.max(0, Math.trunc(totalMatched))
      : 0
  return `匹配 ${count} 篇`
}

export interface LibraryFooterPlan {
  readonly show: boolean
  readonly text: string
}

/**
 * Footer is only useful while another page exists. Without pagination it
 * stays hidden so the match count is not repeated under the list.
 */
export function planLibraryFooter(
  loadedCount: number,
  totalMatched: number,
  hasNextPage: boolean,
): LibraryFooterPlan {
  const loaded =
    typeof loadedCount === 'number' && Number.isFinite(loadedCount)
      ? Math.max(0, Math.trunc(loadedCount))
      : 0
  const total =
    typeof totalMatched === 'number' && Number.isFinite(totalMatched)
      ? Math.max(loaded, Math.trunc(totalMatched))
      : loaded
  if (!hasNextPage || loaded >= total) return { show: false, text: '' }
  return { show: true, text: `已加载 ${loaded} / 共 ${total} 篇` }
}

export type LibraryListEmptyState =
  | 'no-connection'
  | 'loading'
  | 'error'
  | 'empty-library'
  | 'filter-empty'
  | 'no-results'

export interface LibraryListEmptyCopy {
  readonly title: string
  readonly hint: string
}

export function libraryListEmptyCopy(
  state: LibraryListEmptyState,
  error?: string | null,
): LibraryListEmptyCopy {
  switch (state) {
    case 'no-connection':
      return { title: '尚未连接工作台服务', hint: '连接恢复后会自动读取。' }
    case 'loading':
      return { title: '正在读取论文库…', hint: '' }
    case 'error':
      return {
        title: '读取论文库失败',
        hint:
          error !== undefined && error !== null && error.trim().length > 0 ? error : '请稍后重试。',
      }
    case 'empty-library':
      return { title: '论文库还是空的', hint: '导入 PDF 开始整理论文。' }
    case 'filter-empty':
      return { title: '没有匹配的论文', hint: '清除筛选或调整搜索条件。' }
    case 'no-results':
      return { title: '暂时没有可显示的论文', hint: '请重试读取。' }
  }
}

/** One-line next step for the empty detail pane. */
export function formatDetailEmptyHint(hasPapers: boolean): string {
  return hasPapers ? '从左侧选择论文查看详情' : '导入 PDF 后即可查看论文详情'
}
