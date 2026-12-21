/**
 * User-facing labels and small pure formatters for the library workspace.
 * Missing values have their own words; they are never rendered as `0` or `—`.
 */
import type { ReadingStatus, SummaryState } from '../../shared/vault.js'
import type {
  EditableProperty,
  WorkspaceIssue,
  WorkspacePaper,
  WorkspaceProject,
  WorkspaceProjectRef,
} from '../../shared/workspace.js'
import type { LibrarySort } from './query.js'

export const SORT_OPTIONS: ReadonlyArray<{ value: LibrarySort; label: string }> = [
  { value: 'added', label: '添加时间' },
  { value: 'lastRead', label: '最近阅读' },
  { value: 'year', label: '年份' },
  { value: 'highlights', label: '高亮数' },
  { value: 'title', label: '标题' },
]

export const ORDER_LABELS: Record<'asc' | 'desc', string> = {
  asc: '升序',
  desc: '降序',
}

export const STATUS_VALUES: readonly ReadingStatus[] = ['待读', '在读', '已读']

export const PROPERTY_LABELS: Record<EditableProperty, string> = {
  title: '题名',
  aliases: '别名',
  authors: '作者',
  year: '年份',
  venue: '刊物',
  doi: 'DOI',
  tags: '标签',
  projects: '课题',
  status: '状态',
}

const VAULT_SOURCE_LABELS: Record<string, string> = {
  config: '已从配置找到 Obsidian 库',
  setting: '已从设置找到 Obsidian 库',
  'obsidian-open': '已连接 Obsidian 库',
  'obsidian-first': '已发现 Obsidian 库',
  fallback: '本地归档库（未连接 Obsidian）',
}

/** Library name for the compact header: the last segment of the actual vault root. */
export function libraryDisplayName(root: string | undefined | null): string {
  if (typeof root !== 'string') return '论文库'
  const trimmed = root.replace(/[\\/]+$/g, '')
  const parts = trimmed.split(/[\\/]+/).filter((part) => part.length > 0)
  return parts.at(-1) ?? '论文库'
}

export function formatVaultSource(source: string | undefined | null): string {
  if (typeof source !== 'string' || source.length === 0) return '来源未知'
  return VAULT_SOURCE_LABELS[source] ?? `其他来源（${source}）`
}

/** Local wall-clock timestamp; invalid or missing values have a word, not `Invalid Date`. */
export function formatCheckedAt(value: string | undefined | null): string {
  if (typeof value !== 'string' || value.trim().length === 0) return '时间未知'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '时间未知'
  const pad = (part: number): string => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`
}

export function formatFirstAuthor(authors: readonly string[] | undefined | null): string {
  if (authors !== undefined && authors !== null) {
    for (const author of authors) {
      const trimmed = author.trim()
      if (trimmed.length > 0) return trimmed
    }
  }
  return '作者待补'
}

export function formatYear(year: number | undefined | null): string {
  if (typeof year !== 'number' || !Number.isFinite(year)) return '年份待补'
  const value = Math.trunc(year)
  if (value <= 0) return '年份待补'
  return String(value)
}

/** Page progress as the user last left it; total pages are optional. */
export function formatReadingProgress(
  lastPage: number | undefined | null,
  pageCount?: number | null,
): string | undefined {
  if (typeof lastPage !== 'number' || !Number.isFinite(lastPage) || lastPage < 1) return undefined
  const page = Math.trunc(lastPage)
  if (typeof pageCount === 'number' && Number.isFinite(pageCount) && pageCount >= 1) {
    return `上次第 ${page} / ${Math.trunc(pageCount)} 页`
  }
  return `上次第 ${page} 页`
}

/**
 * `summaryState` is provenance of the last write only. It must not turn a
 * summary that exists (for example one written by hand with `summary: none`)
 * into an empty state.
 */
export function formatSummaryProvenance(state: SummaryState, hasContent: boolean): string {
  if (!hasContent) {
    if (state === 'ai') return '最近来源：AI 草稿（暂无正文）'
    if (state === 'edited') return '最近来源：已编辑（暂无正文）'
    return '还没有摘要正文'
  }
  if (state === 'ai') return '最近来源：AI 草稿'
  if (state === 'edited') return '最近来源：你修改过'
  return '最近来源未记录（已有正文）'
}

export function rowIndicators(
  paper: Pick<WorkspacePaper, 'highlightCount' | 'hasSummary'>,
): string[] {
  const out: string[] = []
  if (paper.highlightCount > 0) out.push(`${paper.highlightCount} 条高亮`)
  if (paper.hasSummary) out.push('有摘要')
  return out
}

/** The single count shown at the top of the worklist: matched vs whole library. */
export function formatResultSummary(
  totalMatched: number,
  totalAll: number,
  hasFilters: boolean,
): string {
  if (hasFilters) return `当前匹配 ${totalMatched} 篇 / 全库 ${totalAll} 篇`
  return `全库共 ${totalAll} 篇`
}

export function formatIssueLocation(issue: WorkspaceIssue): string {
  if (typeof issue.noteRelativePath === 'string' && issue.noteRelativePath.length > 0) {
    return issue.noteRelativePath
  }
  if (typeof issue.id === 'string' && issue.id.length > 0) return `论文 ${issue.id}`
  if (typeof issue.field === 'string' && issue.field.length > 0) return `字段 ${issue.field}`
  return '未提供位置'
}

export function projectLabel(
  project: Pick<WorkspaceProjectRef, 'title' | 'key'> | Pick<WorkspaceProject, 'title' | 'key'>,
): string {
  return project.title.trim().length > 0 ? project.title : project.key
}

// --- Obsidian links ---------------------------------------------------------

/** Aliases cannot contain the wiki-link separators or line breaks. */
export function sanitizeWikiAlias(text: string): string {
  return text
    .replace(/\r?\n|\r/g, ' ')
    .replace(/\|/g, '｜')
    .replace(/\[/g, '［')
    .replace(/\]/g, '］')
    .replace(/\s+/g, ' ')
    .trim()
}

export function normalizeWikiPath(path: string): string {
  return path
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/{2,}/g, '/')
    .trim()
}

/** Paper note backlink for pasting into Obsidian: `[[Research/.../note|title]]`. */
export function formatPaperWikiLink(noteRelativePath: string, title: string): string {
  const path = normalizeWikiPath(noteRelativePath).replace(/\.md$/i, '')
  const alias = sanitizeWikiAlias(title)
  if (path.length === 0) return `[[${alias}]]`
  return alias.length > 0 ? `[[${path}|${alias}]]` : `[[${path}]]`
}

export function normalizePageNumber(page: number): number | undefined {
  if (typeof page !== 'number' || !Number.isFinite(page)) return undefined
  const value = Math.trunc(page)
  return value >= 1 ? value : undefined
}

/**
 * Obsidian PDF page link. Only callers with a real vault-relative PDF path get
 * a link; the page is encoded as a positive integer.
 */
export function formatPdfPageLink(
  pdfRelativePath: string | undefined | null,
  page: number,
  title?: string,
): string | undefined {
  if (typeof pdfRelativePath !== 'string') return undefined
  const path = normalizeWikiPath(pdfRelativePath)
  const pageNumber = normalizePageNumber(page)
  if (path.length === 0 || pageNumber === undefined) return undefined
  const rawAlias =
    title !== undefined && title.trim().length > 0
      ? `${title.trim()} · 第 ${pageNumber} 页`
      : `第 ${pageNumber} 页`
  const alias = sanitizeWikiAlias(rawAlias)
  return `[[${path}#page=${pageNumber}|${alias}]]`
}

/**
 * Block reference to a saved highlight in the schema-3 `## 高亮引用` section.
 * Verified in Obsidian 1.14.4: a 16-character `hl-…` id embedded and navigated
 * from an alias link, while a 17-character id was not resolved as a block.
 * Refuse longer hand-written ids instead of emitting a link that opens the
 * whole note.
 */
export function formatHighlightBlockRef(
  noteRelativePath: string,
  highlightId: string,
  page: number,
  title: string,
): string | undefined {
  const path = normalizeWikiPath(noteRelativePath).replace(/\.md$/i, '')
  const id = highlightId.trim()
  const pageNumber = normalizePageNumber(page)
  if (
    path.length === 0 ||
    pageNumber === undefined ||
    id.length === 0 ||
    id.length > 16 ||
    !/^[A-Za-z0-9_-]+$/.test(id)
  ) {
    return undefined
  }
  const alias = sanitizeWikiAlias(`${title.trim()} · 第 ${pageNumber} 页`)
  return alias.length > 0 ? `[[${path}#^${id}|${alias}]]` : `[[${path}#^${id}]]`
}
