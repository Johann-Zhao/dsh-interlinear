/**
 * Obsidian-backed library workspace.
 *
 * The files under Research are authoritative. Scanning this module is
 * read-only (it never creates a directory), identifies papers by their
 * frontmatter id and remembers actual paths so Obsidian renames keep working.
 */
import { createHash, randomUUID } from 'node:crypto'
import type { Dirent } from 'node:fs'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { appError, isAppError } from '../../shared/errors.js'
import {
  effectiveReadingStatus,
  type HighlightEntry,
  type ReadingStatus,
  type SummaryState,
} from '../../shared/vault.js'
import type {
  EditableProperty,
  ProjectCreateResult,
  PropertyConflict,
  PropertyDelta,
  PropertyPatch,
  PropertyUpdateRequest,
  PropertyUpdateResult,
  WorkspaceBatchItemResult,
  WorkspaceBatchSkipReason,
  WorkspaceBatchUpdateRequest,
  WorkspaceBatchUpdateResult,
  WorkspaceDetail,
  WorkspaceFacets,
  WorkspaceFlag,
  WorkspaceIssue,
  WorkspacePaper,
  WorkspaceProject,
  WorkspaceProjectRef,
  WorkspaceQuery,
  WorkspaceSelectionScope,
  WorkspaceStoredSummary,
} from '../../shared/workspace.js'
import { isSafePaperId, vaultPaths } from './config.js'
import { readVerifiedParsePageCount, resolvePaperPdf } from './document-identity.js'
import { type AiExcerptInput, appendAiExcerpt } from './excerpt.js'
import {
  type AddHighlightInput,
  addReferenceHighlightToFile,
  parseAllHighlights,
  removeLegacyHighlightFromFile,
  removeReferenceHighlightFromFile,
} from './highlight.js'
import { NoteWriteConflictError, parseNote, updateNoteRawFile, writeNoteAtomic } from './note.js'
import {
  getBaseAssetStatus,
  installBaseAsset,
  type ProjectNoteTemplate,
  renderProjectNote,
} from './obsidian-assets.js'
import { patchFrontmatterContent } from './properties.js'

const STATUSES: ReadingStatus[] = ['待读', '在读', '已读']
const FLAGS: WorkspaceFlag[] = ['with-summary', 'with-highlights', 'needs-info']
const SORTS = new Set(['added', 'title', 'year', 'status', 'highlights', 'lastRead'])
const EDITABLE = new Set<EditableProperty>([
  'title',
  'aliases',
  'authors',
  'year',
  'venue',
  'doi',
  'tags',
  'projects',
  'status',
])

interface LoadedPaper {
  paper: WorkspacePaper
  content: string
  frontmatter: Record<string, unknown>
  projectKeys: string[]
}

interface ScanResult {
  papers: LoadedPaper[]
  projects: WorkspaceProject[]
  managedProjects: Map<string, WorkspaceProject>
  issues: WorkspaceIssue[]
}

interface Snapshot {
  papers: LoadedPaper[]
  projects: WorkspaceProject[]
  managedProjects: Map<string, WorkspaceProject>
  issues: WorkspaceIssue[]
  created: number
}

function toPosix(value: string): string {
  return value.split(path.sep).join('/')
}

function relativeTo(root: string, file: string): string {
  return toPosix(path.relative(root, file))
}

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child)
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

function trimString(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() : undefined
}

function stringArray(value: unknown): { values: string[]; valid: boolean; present: boolean } {
  if (value === undefined || value === null) return { values: [], valid: true, present: false }
  if (typeof value === 'string') {
    return { values: value.trim() === '' ? [] : [value.trim()], valid: false, present: true }
  }
  if (!Array.isArray(value)) return { values: [], valid: false, present: true }
  const valid = value.every((item) => typeof item === 'string')
  return {
    values: value
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter((item) => item.length > 0),
    valid,
    present: true,
  }
}

/** Read a top-level Markdown section outside fenced code. Returns every duplicate occurrence. */
export function findMarkdownSections(
  body: string,
  heading: string,
): Array<{ start: number; end: number; content: string }> {
  const lines = body.split(/\r?\n/)
  const offsets: number[] = []
  let cursor = 0
  for (const line of lines) {
    offsets.push(cursor)
    cursor += line.length + 1
  }
  const starts: number[] = []
  let fence: string | undefined
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line)
    if (fenceMatch !== null) {
      const marker = fenceMatch[1]?.[0] ?? '`'
      if (fence === undefined) fence = marker
      else if (fence === marker) fence = undefined
      continue
    }
    if (fence === undefined && line.trim() === heading) starts.push(index)
  }
  return starts.map((start) => {
    let end = lines.length
    let inFence: string | undefined
    for (let index = start + 1; index < lines.length; index += 1) {
      const line = lines[index] ?? ''
      const markerMatch = /^\s*(`{3,}|~{3,})/.exec(line)
      if (markerMatch !== null) {
        const marker = markerMatch[1]?.[0] ?? '`'
        if (inFence === undefined) inFence = marker
        else if (inFence === marker) inFence = undefined
        continue
      }
      if (inFence === undefined && /^#{1,2}\s+/.test(line)) {
        end = index
        break
      }
    }
    const slice = lines.slice(start + 1, end).join('\n')
    return { start: offsets[start] ?? 0, end: offsets[end] ?? body.length, content: slice }
  })
}

export function storedSummaryFromContent(content: string): WorkspaceStoredSummary {
  const parsed = parseNote(content)
  const sections = findMarkdownSections(parsed.body, '## 摘要')
  const markdown = (sections[0]?.content ?? '').trim()
  const state: SummaryState =
    parsed.frontmatter['summary'] === 'ai' || parsed.frontmatter['summary'] === 'edited'
      ? parsed.frontmatter['summary']
      : 'none'
  // The source marker is provenance, never evidence that text exists.
  const isPlaceholder =
    markdown.length === 0 ||
    markdown
      .split(/\r?\n/)
      .map((line) => line.replace(/^\s*>\s?/, '').trim())
      .filter((line) => line.length > 0)
      .every((line) => line.includes('读完点「生成摘要」') || line === '读完点生成摘要')
  return { state, hasContent: !isPlaceholder, markdown }
}

function mineFromContent(content: string): { hasMyNotesSection: boolean; mine?: string } {
  const body = parseNote(content).body
  const sections = findMarkdownSections(body, '## 我的笔记')
  if (sections.length === 0) return { hasMyNotesSection: false }
  const mine = sections[0]?.content.trim()
  return { hasMyNotesSection: true, ...(mine === undefined || mine.length === 0 ? {} : { mine }) }
}

function readPageCount(
  vaultRoot: string,
  id: string,
  pdfPath: string | undefined,
): number | undefined {
  if (pdfPath === undefined) return undefined
  return readVerifiedParsePageCount(vaultRoot, id, pdfPath)
}

function listFiles(
  root: string,
  options: { skipHidden: boolean },
): Array<{ file: string; relative: string }> {
  if (!existsSync(root)) return []
  let rootReal: string
  try {
    rootReal = realpathSync(root)
  } catch {
    return []
  }
  const files: Array<{ file: string; relative: string }> = []
  const visit = (dir: string): void => {
    if (dir !== root) {
      try {
        if (!isInside(rootReal, realpathSync(dir))) return
      } catch {
        return
      }
    }
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      if (options.skipHidden && entry.name.startsWith('.')) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) visit(full)
      else if (entry.isFile())
        files.push({ file: full, relative: toPosix(path.relative(root, full)) })
    }
  }
  visit(root)
  return files.sort((a, b) => a.relative.localeCompare(b.relative))
}

function parseWikiTarget(raw: string): string | undefined {
  const match = /^\[\[([^\]]+)\]\]$/.exec(raw.trim())
  if (match === null) return undefined
  const target = (match[1] ?? '').split('|')[0]?.split('#')[0]?.trim()
  if (target === undefined || target.length === 0) return undefined
  return target.replace(/\\/g, '/').replace(/\.md$/i, '').replace(/^\/+/, '')
}

function projectKeyFromFile(vaultRoot: string, file: string): string {
  return `Research/Projects/${relativeTo(path.join(vaultRoot, 'Research', 'Projects'), file).replace(/\.md$/i, '')}`
}

function scanProjects(vaultRoot: string): {
  projects: WorkspaceProject[]
  managed: Map<string, WorkspaceProject>
  issues: WorkspaceIssue[]
} {
  const projectsDir = path.join(vaultRoot, 'Research', 'Projects')
  const projects: WorkspaceProject[] = []
  const managed = new Map<string, WorkspaceProject>()
  const issues: WorkspaceIssue[] = []
  for (const found of listFiles(projectsDir, { skipHidden: true })) {
    if (!found.file.toLowerCase().endsWith('.md')) continue
    const key = projectKeyFromFile(vaultRoot, found.file)
    const title = path.basename(found.file).replace(/\.md$/i, '')
    if (managed.has(key)) {
      issues.push({
        code: 'project-duplicate',
        message: `课题笔记路径重复：${key}`,
        severity: 'warning',
        noteRelativePath: relativeTo(vaultRoot, found.file),
      })
      continue
    }
    const project: WorkspaceProject = { key, title, managed: true, file: found.file }
    managed.set(key, project)
    projects.push(project)
  }
  return { projects, managed, issues }
}

function externalProjectRef(key: string): WorkspaceProjectRef {
  return {
    key,
    title: key.split('/').at(-1) ?? key,
    managed: /^Research\/Projects\//.test(key),
  }
}

function loadPaper(input: {
  vaultRoot: string
  id: string
  file: string
  content: string
  parsed: ReturnType<typeof parseNote>
  projects: Map<string, WorkspaceProject>
  globalIssues: WorkspaceIssue[]
}): LoadedPaper | undefined {
  const { vaultRoot, id, file, content, parsed, projects, globalIssues } = input
  const fm = parsed.frontmatter
  const noteRelativePath = relativeTo(vaultRoot, file)
  const issues: WorkspaceIssue[] = []
  const incompatible = new Set<string>()
  const issue = (
    code: WorkspaceIssue['code'],
    field: string,
    message: string,
    severity: WorkspaceIssue['severity'] = 'warning',
  ): void => {
    issues.push({ code, field, message, severity, id, noteRelativePath })
  }
  const rawTitle = trimString(fm['title'])
  if (rawTitle === undefined || rawTitle.length === 0) {
    globalIssues.push({
      code: 'note-unreadable',
      message: '笔记缺少可用的 title 属性，未作为论文显示',
      severity: 'blocking',
      noteRelativePath,
      field: 'title',
      ...(typeof fm['id'] === 'string' ? { id: fm['id'] } : {}),
    })
    return undefined
  }
  const authors = stringArray(fm['authors'])
  if (!authors.valid) {
    incompatible.add('authors')
    issue('field-type', 'authors', 'authors 应为文本列表，当前值已原样保留，暂不能编辑')
  }
  const aliases = stringArray(fm['aliases'])
  if (!aliases.valid) {
    incompatible.add('aliases')
    issue('field-type', 'aliases', 'aliases 应为文本列表，当前值已原样保留，暂不能编辑')
  }
  const tags = stringArray(fm['tags'])
  if (!tags.valid) {
    incompatible.add('tags')
    issue('field-type', 'tags', 'tags 应为文本列表，当前值已原样保留，暂不能编辑')
  }
  const rawYear = fm['year']
  let year: number | undefined
  if (rawYear !== undefined && rawYear !== null) {
    if (typeof rawYear === 'number' && Number.isFinite(rawYear)) year = Math.trunc(rawYear)
    else {
      incompatible.add('year')
      issue('field-type', 'year', 'year 应为数字，当前值已原样保留，暂不能编辑')
    }
  }
  const rawVenue = fm['venue']
  let venue: string | undefined
  if (rawVenue !== undefined && rawVenue !== null) {
    if (typeof rawVenue === 'string') venue = rawVenue
    else {
      incompatible.add('venue')
      issue('field-type', 'venue', 'venue 应为文本，当前值已原样保留，暂不能编辑')
    }
  }
  const rawDoi = fm['doi']
  let doi: string | undefined
  if (rawDoi !== undefined && rawDoi !== null) {
    if (typeof rawDoi === 'string') doi = rawDoi
    else {
      incompatible.add('doi')
      issue('field-type', 'doi', 'doi 应为文本，当前值已原样保留，暂不能编辑')
    }
  }
  const rawAdded = fm['added']
  const added = typeof rawAdded === 'string' ? rawAdded : undefined
  if (rawAdded !== undefined && rawAdded !== null && added === undefined) {
    issue('field-type', 'added', 'added 不是文本，排序中将视为缺失')
  }
  const rawLastPage = fm['last_page']
  const lastPage =
    typeof rawLastPage === 'number' && Number.isFinite(rawLastPage) && rawLastPage > 0
      ? Math.trunc(rawLastPage)
      : undefined
  if (rawLastPage !== undefined && rawLastPage !== null && lastPage === undefined) {
    issue('field-type', 'last_page', 'last_page 不是有效页码，将视为未记录')
  }
  const rawLastRead = fm['rd_last_read']
  const lastRead = typeof rawLastRead === 'string' ? rawLastRead : undefined
  if (rawLastRead !== undefined && rawLastRead !== null && lastRead === undefined) {
    issue('field-type', 'rd_last_read', 'rd_last_read 不是时间文本，最近阅读排序将视为缺失')
  }
  const rawStatus = fm['status']
  const status: ReadingStatus = effectiveReadingStatus(rawStatus, lastPage)
  if (
    rawStatus !== undefined &&
    rawStatus !== null &&
    !STATUSES.includes(rawStatus as ReadingStatus)
  ) {
    issue('field-type', 'status', 'status 不是 待读／在读／已读，当前按阅读页码推导显示')
  }

  const projectRefs: WorkspaceProjectRef[] = []
  const projectKeys: string[] = []
  const rawProjects = fm['rd_projects']
  const rawProjectList =
    typeof rawProjects === 'string'
      ? [rawProjects]
      : Array.isArray(rawProjects)
        ? rawProjects
        : rawProjects === undefined || rawProjects === null
          ? []
          : []
  if (
    rawProjects !== undefined &&
    rawProjects !== null &&
    !Array.isArray(rawProjects) &&
    typeof rawProjects !== 'string'
  ) {
    incompatible.add('projects')
    issue('field-type', 'projects', 'rd_projects 应为链接列表，当前值无法解析')
  }
  for (const rawProject of rawProjectList) {
    if (typeof rawProject !== 'string') {
      incompatible.add('projects')
      issue('field-type', 'projects', 'rd_projects 包含非文本条目，已忽略该项')
      continue
    }
    const target = parseWikiTarget(rawProject)
    if (target === undefined) {
      incompatible.add('projects')
      issue('field-type', 'projects', 'rd_projects 包含非双链条目，仅正式双链才算课题归属')
      continue
    }
    if (projectKeys.includes(target)) continue
    const managed = projects.get(target)
    const ref = managed ?? externalProjectRef(target)
    projectRefs.push(
      managed === undefined
        ? { key: ref.key, title: ref.title, managed: ref.managed }
        : { key: managed.key, title: managed.title, managed: true },
    )
    projectKeys.push(target)
    if (managed === undefined) {
      issues.push({
        code: 'project-unresolved',
        message: `课题链接指向的笔记未在当前库的 Research/Projects 中找到：${target}`,
        severity: 'warning',
        field: 'projects',
        id,
        noteRelativePath,
      })
    }
  }

  const summary = storedSummaryFromContent(content)
  const highlights = parseAllHighlights(content)

  // Resolve the actual PDF through the same D04 resolver the reader uses. A
  // declared but unusable path is an anomaly; it is never silently replaced by
  // a different file at the convention path.
  let pdfPath: string | undefined
  let pdfAvailable = false
  const resolution = resolvePaperPdf(vaultRoot, id, file, fm)
  if (resolution.status === 'ok') {
    pdfPath = resolution.pdfPath
    pdfAvailable = true
  } else if (resolution.status === 'invalid') {
    issue('pdf-path-invalid', 'pdf_path', 'pdf_path 不是有效路径，需重新关联 PDF')
  } else if (resolution.status === 'outside') {
    issue(
      'pdf-outside-research',
      'pdf_path',
      'pdf_path 指向 Research 之外或符号链接越界，未读取',
      'blocking',
    )
  } else if (resolution.status === 'declared-missing') {
    issue('pdf-missing', 'pdf_path', `已声明的 PDF 不存在：${resolution.declared}`)
  } else {
    issues.push({
      code: 'pdf-missing',
      message: '没有找到 PDF，笔记仍可查看；可重新关联原文',
      severity: 'warning',
      field: 'pdf_path',
      id,
      noteRelativePath,
    })
  }

  const pageCount = readPageCount(vaultRoot, id, pdfPath)
  const workspacePaper: WorkspacePaper = {
    id,
    title: rawTitle,
    authors: authors.values,
    ...(year === undefined ? {} : { year }),
    ...(venue === undefined ? {} : { venue }),
    ...(doi === undefined ? {} : { doi }),
    aliases: aliases.values,
    tags: tags.values,
    projects: projectRefs,
    status,
    ...(added === undefined ? {} : { added }),
    ...(lastPage === undefined ? {} : { lastPage }),
    ...(pageCount === undefined ? {} : { pageCount }),
    ...(lastRead === undefined ? {} : { lastRead }),
    summaryState: summary.state,
    hasSummary: summary.hasContent,
    highlightCount: highlights.length,
    notePath: file,
    noteRelativePath,
    ...(pdfPath === undefined ? {} : { pdfPath, pdfRelativePath: relativeTo(vaultRoot, pdfPath) }),
    pdfAvailable,
    incompatibleFields: [...incompatible],
    issues,
  }
  return { paper: workspacePaper, content, frontmatter: fm, projectKeys }
}

/** Build one read-only, coherent view of the current vault. */
export function scanWorkspace(vaultRoot: string): ScanResult {
  const projectState = scanProjects(vaultRoot)
  const issues: WorkspaceIssue[] = [...projectState.issues]
  const papers: LoadedPaper[] = []
  const papersDir = path.join(vaultRoot, 'Research', 'Papers')
  const byId = new Map<
    string,
    Array<{ file: string; content: string; parsed: ReturnType<typeof parseNote> }>
  >()
  const unreadable: WorkspaceIssue[] = []
  for (const found of listFiles(papersDir, { skipHidden: true })) {
    if (!found.file.toLowerCase().endsWith('.md')) continue
    const relative = relativeTo(vaultRoot, found.file)
    let content: string
    try {
      content = readFileSync(found.file, 'utf8')
    } catch (error) {
      unreadable.push({
        code: 'note-unreadable',
        message: `笔记无法读取：${error instanceof Error ? error.message : String(error)}`,
        severity: 'blocking',
        noteRelativePath: relative,
      })
      continue
    }
    const parsed = parseNote(content)
    if (parsed.missingFrontmatter || parsed.invalidFrontmatter === true) {
      issues.push({
        code: 'frontmatter-invalid',
        message: '笔记的 YAML frontmatter 缺失或损坏；不会自动写入，请先修复或从备份恢复',
        severity: 'blocking',
        noteRelativePath: relative,
      })
      continue
    }
    const rawId = parsed.frontmatter['id']
    if (typeof rawId !== 'string' || rawId.length === 0) {
      issues.push({
        code: 'id-missing',
        message: '笔记缺少 id 属性，未作为论文显示',
        severity: 'blocking',
        noteRelativePath: relative,
      })
      continue
    }
    if (!isSafePaperId(rawId)) {
      issues.push({
        code: 'id-invalid',
        message: `论文 id 不合法：${rawId}`,
        severity: 'blocking',
        noteRelativePath: relative,
      })
      continue
    }
    const bucket = byId.get(rawId) ?? []
    bucket.push({ file: found.file, content, parsed })
    byId.set(rawId, bucket)
  }
  for (const [id, bucket] of byId) {
    if (bucket.length > 1) {
      for (const item of bucket) {
        issues.push({
          code: 'id-duplicate',
          message: `论文 id ${id} 对应 ${bucket.length} 份笔记；已停止该 ID 的自动写入，请保留一份`,
          severity: 'blocking',
          noteRelativePath: relativeTo(vaultRoot, item.file),
          id,
        })
      }
      continue
    }
    const item = bucket[0]
    if (item === undefined) continue
    const loaded = loadPaper({
      vaultRoot,
      id,
      file: item.file,
      content: item.content,
      parsed: item.parsed,
      projects: projectState.managed,
      globalIssues: issues,
    })
    if (loaded !== undefined) {
      papers.push(loaded)
      issues.push(...loaded.paper.issues)
    }
  }
  issues.push(...unreadable)
  papers.sort(
    (a, b) => a.paper.title.localeCompare(b.paper.title) || a.paper.id.localeCompare(b.paper.id),
  )
  return {
    papers,
    projects: projectState.projects,
    managedProjects: projectState.managed,
    issues,
  }
}

const WORKSPACE_INDEX_VERSION = 1

interface WorkspaceFingerprint {
  /** Exact per-file fingerprint parts, keyed by category + relative path. */
  entries: Map<string, string>
  digest: string
}

function collectWorkspaceFingerprint(root: string): WorkspaceFingerprint {
  const entries = new Map<string, string>()
  for (const directory of ['Papers', 'Projects']) {
    for (const found of listFiles(path.join(root, 'Research', directory), { skipHidden: true })) {
      const key = `${directory}:${found.relative}`
      try {
        entries.set(key, fingerprintFilePart(key, found.file))
      } catch {
        entries.set(key, `${key}:unreadable`)
      }
    }
  }
  // Library metadata (PDF availability / verified page count) depends on the
  // resolved PDFs too, not only on notes. Any PDF change invalidates the index.
  for (const found of listFiles(path.join(root, 'Research'), { skipHidden: true })) {
    if (!found.file.toLowerCase().endsWith('.pdf')) continue
    const key = `PDF:${found.relative}`
    try {
      entries.set(key, fingerprintFilePart(key, found.file))
    } catch {
      entries.set(key, `${key}:unreadable`)
    }
  }
  return {
    entries,
    digest: fingerprintDigest(entries),
  }
}

function fingerprintFilePart(key: string, file: string): string {
  const stat = statSync(file, { bigint: true })
  return `${key}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.ino}`
}

function fingerprintDigest(entries: ReadonlyMap<string, string>): string {
  return createHash('sha256')
    .update([...entries.values()].join('\n'))
    .digest('hex')
}

interface StoredWorkspaceIndex {
  version: typeof WORKSPACE_INDEX_VERSION
  root: string
  fingerprint: string
  papers: LoadedPaper[]
  projects: WorkspaceProject[]
  issues: WorkspaceIssue[]
}

function workspaceIndexFile(root: string): string {
  return path.join(vaultPaths(root).cacheDir, `workspace-index-v${WORKSPACE_INDEX_VERSION}.json`)
}

function fromStoredIndex(value: unknown, root: string, fingerprint: string): Snapshot | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const index = value as Partial<StoredWorkspaceIndex>
  if (
    index.version !== WORKSPACE_INDEX_VERSION ||
    index.root !== root ||
    index.fingerprint !== fingerprint ||
    !Array.isArray(index.papers) ||
    !Array.isArray(index.projects) ||
    !Array.isArray(index.issues)
  ) {
    return undefined
  }
  return {
    papers: index.papers,
    projects: index.projects,
    issues: index.issues,
    managedProjects: new Map(index.projects.map((project) => [project.key, project])),
    created: Date.now(),
  }
}

/**
 * Disposable index optimisation. The fingerprint is derived from every
 * managed file's stat before the cache is trusted; deleting or corrupting the
 * single JSON file simply triggers a full scan. Writes are best-effort and do
 * not create cache directories during a read-only session.
 */
interface WarmSnapshot {
  root: string
  snapshot: Snapshot
  fingerprint: string
  /** Per-file stat parts behind `fingerprint`; see syncWorkspaceSnapshotNote. */
  entries: Map<string, string>
  checkedAt: number
  /** Set after an incremental save; the next ordinary read revalidates once. */
  validationPending?: boolean
  /** Project catalog changed: other papers' project-unresolved diagnostics are stale. */
  projectGraphDirty?: boolean
}

let warmSnapshot: WarmSnapshot | undefined
const WORKSPACE_WARM_TTL_MS = 500

/** Keep project labels in the warm paper index current when a link patch sees
 * a freshly scanned Projects folder. Paper membership still revalidates via
 * fingerprint before any ordinary read trusts the snapshot. */
function adoptScannedProjects(
  root: string,
  projects: WorkspaceProject[],
  managed: Map<string, WorkspaceProject>,
): void {
  if (warmSnapshot === undefined || warmSnapshot.root !== root) return
  const projectShape = (items: readonly WorkspaceProject[]): string =>
    items
      .map((project) => `${project.key}\u0000${project.title}\u0000${String(project.managed)}`)
      .sort()
      .join('\u0001')
  const projectCatalogChanged =
    projectShape(warmSnapshot.snapshot.projects) !== projectShape(projects)
  const projectsDir = path.join(root, 'Research', 'Projects')
  const entries = new Map(warmSnapshot.entries)
  for (const key of [...entries.keys()]) {
    if (key.startsWith('Projects:')) entries.delete(key)
  }
  for (const project of projects) {
    const relative = toPosix(path.relative(projectsDir, project.file))
    const key = `Projects:${relative}`
    try {
      entries.set(key, fingerprintFilePart(key, project.file))
    } catch {
      entries.set(key, `${key}:unreadable`)
    }
  }
  warmSnapshot.snapshot = {
    ...warmSnapshot.snapshot,
    projects,
    managedProjects: managed,
  }
  warmSnapshot.entries = entries
  warmSnapshot.fingerprint = fingerprintDigest(entries)
  warmSnapshot.validationPending = true
  if (projectCatalogChanged) {
    // Projects changed outside the internal note write: every paper's
    // project-unresolved issue and project labels may differ. Force the next
    // ordinary read to rebuild derived state once; never persist this hybrid
    // snapshot as a trusted cold index.
    warmSnapshot.projectGraphDirty = true
    discardPendingWorkspaceIndex(root)
  }
}
const WORKSPACE_INDEX_DEBOUNCE_MS = 100
interface PendingWorkspaceIndex {
  snapshot: Snapshot
  fingerprint: string
  timer: ReturnType<typeof setTimeout>
}
/** Coalesce full-index rewrites across rapid saves, isolated by vault root. */
const pendingWorkspaceIndexes = new Map<string, PendingWorkspaceIndex>()

function flushPendingWorkspaceIndex(root: string): void {
  const pending = pendingWorkspaceIndexes.get(root)
  if (pending === undefined) return
  pendingWorkspaceIndexes.delete(root)
  clearTimeout(pending.timer)
  writeStoredWorkspaceIndex(root, pending.snapshot, pending.fingerprint)
}

function flushAllPendingWorkspaceIndexes(): void {
  for (const root of [...pendingWorkspaceIndexes.keys()]) flushPendingWorkspaceIndex(root)
}

function discardPendingWorkspaceIndex(root: string): void {
  const pending = pendingWorkspaceIndexes.get(root)
  if (pending === undefined) return
  pendingWorkspaceIndexes.delete(root)
  clearTimeout(pending.timer)
}

function scheduleStoredWorkspaceIndex(root: string, snapshot: Snapshot, fingerprint: string): void {
  const existing = pendingWorkspaceIndexes.get(root)
  if (existing !== undefined) {
    // Keep the first deadline (bounded coalescing latency) but always write
    // the newest in-memory snapshot at that deadline.
    existing.snapshot = snapshot
    existing.fingerprint = fingerprint
    return
  }
  const timer = setTimeout(() => {
    const pending = pendingWorkspaceIndexes.get(root)
    if (pending === undefined || pending.timer !== timer) return
    pendingWorkspaceIndexes.delete(root)
    writeStoredWorkspaceIndex(root, pending.snapshot, pending.fingerprint)
  }, WORKSPACE_INDEX_DEBOUNCE_MS)
  if (typeof timer === 'object' && 'unref' in timer) timer.unref()
  pendingWorkspaceIndexes.set(root, { snapshot, fingerprint, timer })
}

/** Internal writes must be visible immediately; external changes use fresh refresh or the short TTL. */
export function invalidateWorkspaceSnapshot(root?: string): void {
  if (root === undefined) flushAllPendingWorkspaceIndexes()
  else flushPendingWorkspaceIndex(root)
  if (warmSnapshot !== undefined && (root === undefined || warmSnapshot.root === root)) {
    warmSnapshot = undefined
  }
}

/**
 * Synchronous workspace teardown: cancel the pending debounced cache write
 * for this exact vault root and drop its warm snapshot. Notes are already
 * durable; the derived index is disposable and rebuilt on a later cold read.
 */
export function disposeWorkspaceSnapshot(root: string): void {
  discardPendingWorkspaceIndex(root)
  if (warmSnapshot !== undefined && warmSnapshot.root === root) warmSnapshot = undefined
}

/** Best-effort atomic refresh of the disposable persistent index. */
function writeStoredWorkspaceIndex(root: string, snapshot: Snapshot, fingerprint: string): void {
  const cacheDir = vaultPaths(root).cacheDir
  if (!existsSync(cacheDir)) return
  const file = workspaceIndexFile(root)
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`
  try {
    const stored: StoredWorkspaceIndex = {
      version: WORKSPACE_INDEX_VERSION,
      root,
      fingerprint,
      papers: snapshot.papers,
      projects: snapshot.projects,
      issues: snapshot.issues,
    }
    writeFileSync(tmp, JSON.stringify(stored), { encoding: 'utf8', flag: 'wx' })
    renameSync(tmp, file)
  } catch {
    try {
      rmSync(tmp, { force: true })
    } catch {
      // Cache cleanup is best effort; the authoritative notes were never touched.
    }
  }
}

function workspaceNoteKey(root: string, notePath: string): string {
  const papersDir = path.join(root, 'Research', 'Papers')
  return `Papers:${toPosix(path.relative(papersDir, notePath))}`
}

/** High-resolution identity used to prove the bytes read are still on disk. */
function noteFileIdentity(file: string): string {
  const stat = statSync(file, { bigint: true })
  return `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.ino}`
}

/**
 * E03: after a note-only internal write (progress, properties, highlights,
 * AI excerpt), patch the warm snapshot instead of throwing it away. The next
 * query would otherwise re-read and re-parse every note in the vault.
 *
 * Only one already-loaded paper may change. Anything that could alter paper
 * membership, project definitions or duplicate detection falls back to the
 * existing full-scan invalidation, as does a missing/foreign warm snapshot.
 *
 * E03 hot path: never stat the whole vault here. The patched fingerprint keeps
 * the warm entries for every untouched file (not freshly collected disk
 * facts) and only replaces the written note's identity. If an unrelated note
 * changed externally, the next fresh collect computes a different digest and
 * rebuilds: the old entry can never be paired with a fingerprint that claims
 * the external bytes were observed. The full index write is coalesced below.
 */
function syncWorkspaceSnapshotNote(root: string, notePath: string): void {
  const fallback = (): void => {
    discardPendingWorkspaceIndex(root)
    invalidateWorkspaceSnapshot(root)
  }
  try {
    const warm = warmSnapshot
    if (warm === undefined || warm.root !== root) {
      fallback()
      return
    }
    const existing = warm.snapshot
    const index = existing.papers.findIndex((paper) => paper.paper.notePath === notePath)
    const previous = index >= 0 ? existing.papers[index] : undefined
    if (previous === undefined) {
      fallback()
      return
    }
    const id = previous.paper.id
    const noteRelativePath = previous.paper.noteRelativePath
    if (
      existing.papers.some((paper, position) => position !== index && paper.paper.id === id) ||
      existing.issues.some(
        (issue) =>
          (issue.code === 'id-duplicate' && issue.id === id) ||
          (issue.code === 'id-missing' && issue.noteRelativePath === noteRelativePath),
      )
    ) {
      fallback()
      return
    }
    const targetKey = workspaceNoteKey(root, notePath)
    if (!warm.entries.has(targetKey)) {
      fallback()
      return
    }
    const beforeRead = noteFileIdentity(notePath)
    const content = readFileSync(notePath, 'utf8')
    const afterRead = noteFileIdentity(notePath)
    if (beforeRead !== afterRead) {
      fallback()
      return
    }
    const parsed = parseNote(content)
    // A renamed/moved or re-identified note changes the membership of the
    // scan; let the authoritative full scan handle that rare case.
    if (parsed.frontmatter['id'] !== id) {
      fallback()
      return
    }
    const globalIssues: WorkspaceIssue[] = []
    const updated = loadPaper({
      vaultRoot: root,
      id,
      file: previous.paper.notePath,
      content,
      parsed,
      projects: existing.managedProjects,
      globalIssues,
    })
    if (updated === undefined) {
      fallback()
      return
    }
    const belongsToPrevious = (issue: WorkspaceIssue): boolean =>
      issue.id === id || issue.noteRelativePath === noteRelativePath
    const firstIssueIndex = existing.issues.findIndex(belongsToPrevious)
    const issues = existing.issues.filter((issue) => !belongsToPrevious(issue))
    const replacedIssues = [...globalIssues, ...updated.paper.issues]
    if (firstIssueIndex >= 0) {
      issues.splice(Math.min(firstIssueIndex, issues.length), 0, ...replacedIssues)
    } else {
      issues.push(...replacedIssues)
    }
    const papers = existing.papers.slice()
    papers[index] = updated
    papers.sort(
      (left, right) =>
        left.paper.title.localeCompare(right.paper.title) ||
        left.paper.id.localeCompare(right.paper.id),
    )
    // The fingerprint entry must describe the exact bytes read above. Do not
    // collect/stat any other note or PDF here.
    if (noteFileIdentity(notePath) !== afterRead) {
      fallback()
      return
    }
    const entries = new Map(warm.entries)
    entries.set(targetKey, fingerprintFilePart(targetKey, notePath))
    if (noteFileIdentity(notePath) !== afterRead) {
      fallback()
      return
    }
    const fingerprint = fingerprintDigest(entries)
    const snapshot: Snapshot = { ...existing, papers, issues, created: Date.now() }
    warmSnapshot = {
      root,
      snapshot,
      fingerprint,
      entries,
      checkedAt: Date.now(),
      validationPending: true,
      projectGraphDirty: warm.projectGraphDirty === true,
    }
    if (warm.projectGraphDirty === true) {
      discardPendingWorkspaceIndex(root)
    } else {
      scheduleStoredWorkspaceIndex(root, snapshot, fingerprint)
    }
  } catch {
    fallback()
  }
}

function readWorkspaceSnapshot(root: string, force = false, allowPending = false): Snapshot {
  const now = Date.now()
  if (
    !force &&
    warmSnapshot !== undefined &&
    warmSnapshot.root === root &&
    now - warmSnapshot.checkedAt < WORKSPACE_WARM_TTL_MS &&
    (allowPending || warmSnapshot.validationPending !== true)
  ) {
    return warmSnapshot.snapshot
  }
  // A fresh read must observe the latest completed internal saves on disk;
  // flush a debounced full-index write before computing the new fingerprint.
  // A dirty project graph is never flushed as a trusted cold index.
  const dirtyProjectGraph =
    warmSnapshot !== undefined &&
    warmSnapshot.root === root &&
    warmSnapshot.projectGraphDirty === true
  if (dirtyProjectGraph) discardPendingWorkspaceIndex(root)
  else flushPendingWorkspaceIndex(root)
  const { entries, digest: fingerprint } = collectWorkspaceFingerprint(root)
  if (
    !dirtyProjectGraph &&
    warmSnapshot !== undefined &&
    warmSnapshot.root === root &&
    warmSnapshot.fingerprint === fingerprint
  ) {
    warmSnapshot.checkedAt = now
    warmSnapshot.validationPending = false
    return warmSnapshot.snapshot
  }
  try {
    if (dirtyProjectGraph) throw new Error('project-derived diagnostics need rebuild')
    const cached = fromStoredIndex(
      JSON.parse(readFileSync(workspaceIndexFile(root), 'utf8')),
      root,
      fingerprint,
    )
    if (cached !== undefined) {
      warmSnapshot = { root, snapshot: cached, fingerprint, entries, checkedAt: now }
      return cached
    }
  } catch {
    // Absent, unreadable or malformed derived cache → rebuild from notes.
  }
  const scanned = scanWorkspace(root)
  const snapshot: Snapshot = { ...scanned, created: Date.now() }
  warmSnapshot = { root, snapshot, fingerprint, entries, checkedAt: now }
  discardPendingWorkspaceIndex(root)
  writeStoredWorkspaceIndex(root, snapshot, fingerprint)
  return snapshot
}

function queryLower(query: WorkspaceQuery, key: string): string {
  const value = (query as unknown as Record<string, unknown>)[key]
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

function matchesQuery(
  paper: WorkspacePaper,
  query: WorkspaceQuery,
  omit?: 'status' | 'tags' | 'projects' | 'flags',
): boolean {
  if (omit !== 'status' && query.statuses !== undefined && query.statuses.length > 0) {
    if (!query.statuses.includes(paper.status)) return false
  }
  if (omit !== 'tags' && query.tags !== undefined && query.tags.length > 0) {
    if (!query.tags.some((tag) => paper.tags.includes(tag))) return false
  }
  if (omit !== 'projects' && query.projects !== undefined && query.projects.length > 0) {
    if (!query.projects.some((key) => paper.projects.some((project) => project.key === key)))
      return false
  }
  if (omit !== 'flags' && query.flags !== undefined) {
    for (const flag of query.flags) {
      if (!matchesFlag(paper, flag)) return false
    }
  }
  const q = query.q?.trim().toLowerCase() ?? ''
  if (q.length === 0) return true
  const projects = paper.projects.flatMap((project) => [project.key, project.title])
  const haystack = [
    paper.title,
    ...paper.aliases,
    ...paper.authors,
    paper.year === undefined ? '' : String(paper.year),
    ...paper.tags,
    paper.venue ?? '',
    paper.doi ?? '',
    ...projects,
  ]
  return haystack.some((value) => value.toLowerCase().includes(q))
}

interface ScopeMembership {
  q: string
  statuses: ReadingStatus[]
  tags: string[]
  projects: string[]
  flags: WorkspaceFlag[]
}

/** D02: canonical membership only (never sort, cursor, limit or focus). */
function normalizeScopeMembership(
  query: Pick<WorkspaceQuery, 'q' | 'statuses' | 'tags' | 'projects' | 'flags'>,
): ScopeMembership {
  const uniqueSorted = (values: readonly string[] | undefined): string[] =>
    [
      ...new Set((values ?? []).map((value) => value.trim()).filter((value) => value.length > 0)),
    ].sort()
  return {
    q: (query.q ?? '').trim().slice(0, 200),
    statuses: STATUSES.filter((status) => query.statuses?.includes(status)),
    tags: uniqueSorted(query.tags),
    projects: uniqueSorted(query.projects),
    flags: FLAGS.filter((flag) => query.flags?.includes(flag)),
  }
}

function scopeCriteriaHash(membership: ScopeMembership): string {
  return createHash('sha256').update(JSON.stringify(membership)).digest('hex').slice(0, 32)
}

function scopeMembershipQuery(membership: ScopeMembership): WorkspaceQuery {
  return {
    q: membership.q,
    statuses: membership.statuses,
    tags: membership.tags,
    projects: membership.projects,
    flags: membership.flags,
  }
}

interface SelectionScopeRecord {
  token: string
  root: string
  viewId?: string
  membership: ScopeMembership
  criteriaHash: string
  matchedIds: Set<string>
  issuedAt: number
}

const SCOPE_TTL_MS = 30 * 60_000
const MAX_SCOPE_TOKENS = 32
const MAX_BATCH_SELECTION = 500

function matchesFlag(paper: WorkspacePaper, flag: WorkspaceFlag): boolean {
  if (flag === 'with-summary') return paper.hasSummary
  if (flag === 'with-highlights') return paper.highlightCount > 0
  return paper.year === undefined || paper.authors.length === 0
}

function comparable(
  paper: WorkspacePaper,
  sort: NonNullable<WorkspaceQuery['sort']>,
): string | number | undefined {
  switch (sort) {
    case 'title':
      return paper.title
    case 'year':
      return paper.year
    case 'status':
      return STATUSES.indexOf(paper.status)
    case 'highlights':
      return paper.highlightCount
    case 'lastRead':
      return paper.lastRead
    case 'added':
    default:
      return paper.added
  }
}

export function sortWorkspacePapers(
  papers: readonly LoadedPaper[],
  sort: NonNullable<WorkspaceQuery['sort']>,
  order: 'asc' | 'desc',
): LoadedPaper[] {
  const direction = order === 'asc' ? 1 : -1
  return papers.slice().sort((left, right) => {
    const a = comparable(left.paper, sort)
    const b = comparable(right.paper, sort)
    if (a === undefined || a === null || a === '') {
      if (b !== undefined && b !== null && b !== '') return 1
    } else if (b === undefined || b === null || b === '') {
      return -1
    } else {
      const compared =
        typeof a === 'number' && typeof b === 'number'
          ? a - b
          : String(a).localeCompare(String(b), 'zh-CN')
      if (compared !== 0) return compared * direction
    }
    // Tie-breakers are deterministic in both directions so cursor pages cannot swap rows.
    return left.paper.id.localeCompare(right.paper.id)
  })
}

function buildFacets(papers: readonly LoadedPaper[], query: WorkspaceQuery): WorkspaceFacets {
  const status = Object.fromEntries(
    STATUSES.map((value) => [
      value,
      papers.filter(
        (paper) => paper.paper.status === value && matchesQuery(paper.paper, query, 'status'),
      ).length,
    ]),
  ) as Record<ReadingStatus, number>
  const flags = Object.fromEntries(
    FLAGS.map((flag) => [
      flag,
      papers.filter(
        (paper) =>
          matchesQuery(paper.paper, { ...query, flags: undefined }) &&
          matchesFlag(paper.paper, flag),
      ).length,
    ]),
  ) as Record<WorkspaceFlag, number>
  const tags = new Map<string, number>()
  const tagUniverse = new Set(papers.flatMap((paper) => paper.paper.tags))
  for (const tag of tagUniverse) {
    const count = papers.filter(
      (paper) => paper.paper.tags.includes(tag) && matchesQuery(paper.paper, query, 'tags'),
    ).length
    if (count > 0) tags.set(tag, count)
  }
  const projects = new Map<string, { project: WorkspaceProjectRef; count: number }>()
  for (const paper of papers) {
    for (const project of paper.paper.projects) {
      if (!projects.has(project.key)) projects.set(project.key, { project, count: 0 })
    }
  }
  for (const [key, entry] of projects) {
    entry.count = papers.filter(
      (paper) =>
        paper.paper.projects.some((project) => project.key === key) &&
        matchesQuery(paper.paper, query, 'projects'),
    ).length
  }
  return {
    status,
    flags,
    tags: [...tags.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)),
    projects: [...projects.values()]
      .filter((entry) => entry.count > 0)
      .sort((a, b) => b.count - a.count || a.project.title.localeCompare(b.project.title)),
  }
}

function detailFromLoaded(loaded: LoadedPaper, all: readonly LoadedPaper[]): WorkspaceDetail {
  const paper = loaded.paper
  const summary = storedSummaryFromContent(loaded.content)
  const highlights = parseAllHighlights(loaded.content)
  const relatedKeys = new Set(loaded.projectKeys)
  const related =
    relatedKeys.size === 0
      ? []
      : all
          .filter(
            (candidate) =>
              candidate.paper.id !== paper.id &&
              candidate.projectKeys.some((key) => relatedKeys.has(key)),
          )
          .map((candidate) => candidate.paper)
          .slice(0, 12)
  const fm = loaded.frontmatter
  const bases: Record<string, unknown> = {
    title: paper.title,
    aliases: paper.aliases,
    authors: paper.authors,
    year: paper.year ?? null,
    venue: paper.venue ?? null,
    doi: paper.doi ?? null,
    tags: paper.tags,
    projects: loaded.projectKeys,
    status: paper.status,
    ...(fm['summary'] === undefined ? {} : { summary: fm['summary'] }),
  }
  return {
    ...paper,
    summary,
    highlights,
    note: mineFromContent(loaded.content),
    related,
    bases,
  }
}

function normalizeList(values: readonly string[]): string[] {
  const result: string[] = []
  for (const value of values) {
    const cleaned = value.trim()
    if (cleaned.length > 0 && !result.includes(cleaned)) result.push(cleaned)
  }
  return result
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

function projectExists(
  projects: Map<string, WorkspaceProject> | WorkspaceProject[],
  key: string,
): boolean {
  return Array.isArray(projects)
    ? projects.some((project) => project.key === key)
    : projects.has(key)
}

export interface WorkspaceOptions {
  vaultRoot: () => string
  source: () => string
  now?: () => Date
}

/** Create the gateway-facing workspace API. Every operation binds the root at entry. */
export function createWorkspace(options: WorkspaceOptions) {
  const snapshots = new Map<string, Snapshot>()
  const now = options.now ?? (() => new Date())
  const writeConflict = (message: string, hint?: string) =>
    appError('ERR_WRITE_CONFLICT', message, hint)
  const selectionScopes = new Map<string, SelectionScopeRecord>()
  const snapshotScopes = new Map<string, string>()
  /** Query cursors are only valid for the vault root that created the snapshot. */
  const snapshotRoots = new Map<string, string>()
  const touchedRoots = new Set<string>()
  let disposed = false
  const activeRoot = (): string => {
    if (disposed) throw appError('ERR_NOT_FOUND', '工作区已释放，请重新打开工作台。')
    const root = options.vaultRoot()
    touchedRoots.add(root)
    return root
  }

  const deleteScope = (token: string): void => {
    selectionScopes.delete(token)
    for (const [sid, mapped] of snapshotScopes) {
      if (mapped === token) snapshotScopes.delete(sid)
    }
  }

  const pruneScopes = (): void => {
    const nowMs = now().getTime()
    for (const [token, scope] of selectionScopes) {
      if (nowMs - scope.issuedAt > SCOPE_TTL_MS) deleteScope(token)
    }
    while (selectionScopes.size > MAX_SCOPE_TOKENS) {
      const oldest = [...selectionScopes.values()].sort((a, b) => a.issuedAt - b.issuedAt)[0]
      if (oldest === undefined) break
      deleteScope(oldest.token)
    }
  }

  const issueScope = (
    root: string,
    viewId: string | undefined,
    membership: ScopeMembership,
    matchedIds: readonly string[],
  ): WorkspaceSelectionScope => {
    pruneScopes()
    while (selectionScopes.size >= MAX_SCOPE_TOKENS) {
      const oldest = [...selectionScopes.values()].sort((a, b) => a.issuedAt - b.issuedAt)[0]
      if (oldest === undefined) break
      deleteScope(oldest.token)
    }
    const criteriaHash = scopeCriteriaHash(membership)
    const token = randomUUID()
    selectionScopes.set(token, {
      token,
      root,
      ...(viewId === undefined ? {} : { viewId }),
      membership,
      criteriaHash,
      matchedIds: new Set(matchedIds),
      issuedAt: now().getTime(),
    })
    return { token, criteriaHash, totalMatched: matchedIds.length }
  }

  const list = (root: string, query: WorkspaceQuery) => {
    let snapshot: Snapshot
    const isFirstPage = query.cursor === undefined
    if (query.cursor !== undefined) {
      let payload: { sid?: unknown; offset?: unknown; key?: unknown }
      try {
        payload = JSON.parse(
          Buffer.from(query.cursor, 'base64url').toString('utf8'),
        ) as typeof payload
      } catch {
        throw appError('ERR_VALIDATION', '分页游标已失效，请回到第一页刷新')
      }
      const saved = typeof payload.sid === 'string' ? snapshots.get(payload.sid) : undefined
      const savedRoot = typeof payload.sid === 'string' ? snapshotRoots.get(payload.sid) : undefined
      const key = JSON.stringify({
        q: query.q?.trim() ?? '',
        statuses: query.statuses ?? [],
        tags: query.tags ?? [],
        projects: query.projects ?? [],
        flags: query.flags ?? [],
        sort: query.sort ?? 'added',
        order: query.order ?? 'desc',
      })
      if (saved === undefined || savedRoot !== root || payload.key !== key) {
        throw appError('ERR_VALIDATION', '论文库已变化或分页游标不匹配，请从第一页重新加载')
      }
      snapshot = saved
    } else {
      snapshot = readWorkspaceSnapshot(root, query.fresh === true)
      const sid = randomUUID()
      snapshots.set(sid, snapshot)
      snapshotRoots.set(sid, root)
      ;(snapshot as Snapshot & { sid?: string }).sid = sid
      while (snapshots.size > 8) {
        const oldest = [...snapshots.entries()].sort((a, b) => a[1].created - b[1].created)[0]
        if (oldest === undefined) break
        snapshots.delete(oldest[0])
        snapshotScopes.delete(oldest[0])
        snapshotRoots.delete(oldest[0])
      }
    }
    const sid = (snapshot as Snapshot & { sid?: string }).sid ?? ''
    const sort = query.sort !== undefined && SORTS.has(query.sort) ? query.sort : 'added'
    const order = query.order === 'asc' ? 'asc' : 'desc'
    const normalized: WorkspaceQuery = {
      ...(query.q === undefined ? {} : { q: query.q }),
      ...(query.statuses === undefined ? {} : { statuses: query.statuses }),
      ...(query.tags === undefined ? {} : { tags: query.tags }),
      ...(query.projects === undefined ? {} : { projects: query.projects }),
      ...(query.flags === undefined ? {} : { flags: query.flags }),
      sort,
      order,
    }
    const matched = sortWorkspacePapers(
      snapshot.papers.filter((paper) => matchesQuery(paper.paper, normalized)),
      sort,
      order,
    )
    const membership = normalizeScopeMembership(normalized)
    const criteriaHash = scopeCriteriaHash(membership)
    let selectionScope: WorkspaceSelectionScope
    if (isFirstPage) {
      pruneScopes()
      if (query.scopeViewId !== undefined) {
        for (const [token, scope] of selectionScopes) {
          if (
            scope.root === root &&
            scope.viewId === query.scopeViewId &&
            scope.criteriaHash !== criteriaHash
          ) {
            deleteScope(token)
          }
        }
      }
      selectionScope = issueScope(
        root,
        query.scopeViewId,
        membership,
        matched.map((paper) => paper.paper.id),
      )
      snapshotScopes.set(sid, selectionScope.token)
    } else {
      const mappedToken = snapshotScopes.get(sid)
      const existing = mappedToken === undefined ? undefined : selectionScopes.get(mappedToken)
      if (
        existing !== undefined &&
        existing.root === root &&
        now().getTime() - existing.issuedAt <= SCOPE_TTL_MS
      ) {
        selectionScope = {
          token: existing.token,
          criteriaHash: existing.criteriaHash,
          totalMatched: existing.matchedIds.size,
        }
      } else {
        selectionScope = issueScope(
          root,
          query.scopeViewId ?? existing?.viewId,
          membership,
          matched.map((paper) => paper.paper.id),
        )
        snapshotScopes.set(sid, selectionScope.token)
      }
    }
    const limit = Math.min(200, Math.max(1, Math.trunc(query.limit ?? 50)))
    let offset = 0
    if (query.cursor !== undefined) {
      try {
        const decoded = JSON.parse(Buffer.from(query.cursor, 'base64url').toString('utf8')) as {
          offset?: unknown
        }
        offset = typeof decoded.offset === 'number' ? Math.max(0, Math.trunc(decoded.offset)) : 0
      } catch {
        offset = 0
      }
    }
    const key = JSON.stringify({
      q: normalized.q?.trim() ?? '',
      statuses: normalized.statuses ?? [],
      tags: normalized.tags ?? [],
      projects: normalized.projects ?? [],
      flags: normalized.flags ?? [],
      sort,
      order,
    })
    const nextOffset = offset + limit
    const nextCursor =
      nextOffset < matched.length
        ? Buffer.from(JSON.stringify({ sid, offset: nextOffset, key }), 'utf8').toString(
            'base64url',
          )
        : null
    let focus:
      | { matched: boolean; neighborId?: string; reason?: 'filtered-out' | 'missing' }
      | undefined
    if (typeof query.focusId === 'string' && query.focusId.length > 0) {
      const matchedIds = new Set(matched.map((paper) => paper.paper.id))
      if (matchedIds.has(query.focusId)) focus = { matched: true }
      else {
        const allSorted = sortWorkspacePapers(snapshot.papers, sort, order)
        const index = allSorted.findIndex((paper) => paper.paper.id === query.focusId)
        if (index < 0) focus = { matched: false, reason: 'missing' }
        else {
          const neighbor =
            allSorted.slice(index + 1).find((paper) => matchedIds.has(paper.paper.id)) ??
            allSorted
              .slice(0, index)
              .reverse()
              .find((paper) => matchedIds.has(paper.paper.id))
          focus = {
            matched: false,
            reason: 'filtered-out',
            ...(neighbor === undefined ? {} : { neighborId: neighbor.paper.id }),
          }
        }
      }
    }
    return {
      items: matched.slice(offset, offset + limit).map((paper) => paper.paper),
      totalMatched: matched.length,
      totalAll: snapshot.papers.length,
      facets: buildFacets(snapshot.papers, normalized),
      nextCursor,
      snapshotId: sid,
      issues: snapshot.issues,
      projects: snapshot.projects,
      vault: {
        root,
        researchRoot: path.join(root, 'Research'),
        source: options.source(),
        checkedAt: now().toISOString(),
      },
      selectionScope,
      ...(focus === undefined ? {} : { focus }),
    }
  }

  const unique = (
    root: string,
    id: string,
    force = false,
    allowPending = false,
  ): { loaded: LoadedPaper; all: readonly LoadedPaper[] } => {
    if (!isSafePaperId(id)) throw appError('ERR_VALIDATION', '论文 id 不合法')
    const scanned = readWorkspaceSnapshot(root, force, allowPending)
    const loaded = scanned.papers.find((paper) => paper.paper.id === id)
    if (loaded === undefined) {
      const duplicate = scanned.issues.some(
        (issue) => issue.id === id && issue.code === 'id-duplicate',
      )
      if (duplicate) {
        throw appError(
          'ERR_VALIDATION',
          `论文 id ${id} 对应多份笔记，请先保留唯一一份`,
          '已停止自动写入以防修改错误文件。',
        )
      }
      throw appError(
        'ERR_NOT_FOUND',
        `当前知识库中没有找到论文：${id}`,
        '它可能已改名并丢失 id、被移出 Papers 或已被删除。',
      )
    }
    return { loaded, all: scanned.papers }
  }

  /**
   * E03 write baseline: read the target note's current bytes from disk, but do
   * not stat/parse the other notes on every save. If the warm snapshot is
   * absent or its target mapping is ambiguous (duplicate/missing/moved or
   * re-identified note), fall back to the authoritative fresh scan.
   */
  const uniqueForWrite = (
    root: string,
    id: string,
  ): { loaded: LoadedPaper; all: readonly LoadedPaper[] } => {
    if (!isSafePaperId(id)) throw appError('ERR_VALIDATION', '论文 id 不合法')
    const warm = warmSnapshot
    if (warm === undefined || warm.root !== root) return unique(root, id, true)
    const scanned = warm.snapshot
    const index = scanned.papers.findIndex((paper) => paper.paper.id === id)
    if (
      index < 0 ||
      scanned.issues.some((issue) => issue.id === id && issue.code === 'id-duplicate')
    ) {
      return unique(root, id, true)
    }
    const previous = scanned.papers[index]
    if (previous === undefined) return unique(root, id, true)
    const notePath = previous.paper.notePath
    let before: string
    let content: string
    let after: string
    try {
      before = noteFileIdentity(notePath)
      content = readFileSync(notePath, 'utf8')
      after = noteFileIdentity(notePath)
    } catch {
      return unique(root, id, true)
    }
    if (before !== after) return unique(root, id, true)
    let parsed: ReturnType<typeof parseNote>
    try {
      parsed = parseNote(content)
    } catch {
      return unique(root, id, true)
    }
    if (parsed.frontmatter['id'] !== id) return unique(root, id, true)
    const globalIssues: WorkspaceIssue[] = []
    const updated = loadPaper({
      vaultRoot: root,
      id,
      file: notePath,
      content,
      parsed,
      projects: scanned.managedProjects,
      globalIssues,
    })
    if (updated === undefined) return unique(root, id, true)
    if (noteFileIdentity(notePath) !== after) return unique(root, id, true)
    const all = scanned.papers.slice()
    all[index] = updated
    all.sort(
      (left, right) =>
        left.paper.title.localeCompare(right.paper.title) ||
        left.paper.id.localeCompare(right.paper.id),
    )
    return { loaded: updated, all }
  }

  const detail = (root: string, id: string): WorkspaceDetail => {
    const { loaded, all } = unique(root, id)
    return detailFromLoaded(loaded, all)
  }
  /** Result of an internal write we just patched: do not force a vault-wide
   * fingerprint revalidation merely to build the saved response. */
  const detailAfterInternalWrite = (root: string, id: string): WorkspaceDetail => {
    const scanned = readWorkspaceSnapshot(root, false, true)
    const loaded = scanned.papers.find((paper) => paper.paper.id === id)
    if (loaded === undefined) return detail(root, id)
    return detailFromLoaded(loaded, scanned.papers)
  }

  const updateProperties = (root: string, request: PropertyUpdateRequest): PropertyUpdateResult => {
    if (request.patch !== undefined && request.delta !== undefined) {
      throw appError('ERR_VALIDATION', '请分别提交属性编辑和快捷操作，不要混合两种修改方式')
    }
    if (request.patch === undefined && request.delta === undefined) {
      throw appError('ERR_VALIDATION', '没有要修改的属性')
    }
    for (let attempt = 0; attempt < 5; attempt += 1) {
      // Every write attempt compares against the latest bytes on disk, never a
      // short-lived list snapshot that predates an external Obsidian edit.
      const { loaded, all } = uniqueForWrite(root, request.id)
      if (request.patch !== undefined) {
        const keys = Object.keys(request.patch) as EditableProperty[]
        for (const key of keys) {
          if (!EDITABLE.has(key)) throw appError('ERR_VALIDATION', `属性 ${String(key)} 不可编辑`)
          if (loaded.paper.incompatibleFields.includes(key)) {
            throw appError('ERR_VALIDATION', `属性 ${key} 的现有类型不兼容，请先在 Obsidian 中修复`)
          }
        }
        if (
          keys.includes('status') &&
          request.patch.status === '待读' &&
          (loaded.paper.lastPage ?? 0) > 1
        ) {
          throw appError(
            'ERR_VALIDATION',
            '要退回待读，请明确选择同时重置上次页码',
            '直接改状态会在下次刷新时仍按阅读页码显示在读。',
          )
        }
        const current = detailFromLoaded(loaded, all).bases
        const conflicts: PropertyConflict[] = []
        const normalizedChanges = normalisePatch(request.patch, root)
        for (const key of Object.keys(normalizedChanges) as EditableProperty[]) {
          const draft = normalizedChanges[key]
          const actual = current[key]
          if (sameValue(draft, actual)) continue
          if (!request.base || !(key in request.base) || !sameValue(request.base[key], actual)) {
            conflicts.push({ field: key, current: actual, draft })
          }
        }
        if (conflicts.length > 0) {
          return { status: 'conflict', conflicts, detail: detailFromLoaded(loaded, all) }
        }
        if (Object.keys(normalizedChanges).length === 0) {
          return { status: 'unchanged', detail: detailFromLoaded(loaded, all) }
        }
        const next = patchFrontmatterContent(loaded.content, normalizedChanges)
        if (next === loaded.content)
          return { status: 'unchanged', detail: detailFromLoaded(loaded, all) }
        try {
          writeNoteAtomic(loaded.paper.notePath, next, { expectedContent: loaded.content })
          syncWorkspaceSnapshotNote(root, loaded.paper.notePath)
        } catch (error) {
          if (error instanceof NoteWriteConflictError) continue
          throw error
        }
        return { status: 'saved', detail: detailAfterInternalWrite(root, request.id) }
      }

      const changes: Record<string, unknown> = {}
      const rawFm = { ...loaded.frontmatter }
      const conflicts: PropertyConflict[] = []
      const currentStatus = loaded.paper.status
      const currentLastPage = loaded.paper.lastPage ?? null
      for (const delta of request.delta ?? []) {
        if (delta.op !== 'set-status') continue
        const hasExplicitLastPage = Object.hasOwn(delta, 'expectedLastPage')
        if (delta.expectedStatus === undefined || !hasExplicitLastPage) {
          throw appError(
            'ERR_VALIDATION',
            '状态修改缺少当前状态或页码基线，本次没有写入。',
            '请重新读取该论文当前状态后再提交。',
          )
        }
        const baselineStatus = delta.expectedStatus
        const baselineLastPage = delta.expectedLastPage ?? null
        const draftLastPage =
          delta.status === '待读' && delta.resetLastPage === true ? null : currentLastPage
        if (baselineStatus !== currentStatus || baselineLastPage !== currentLastPage) {
          conflicts.push({
            field: 'status',
            current: currentStatus,
            draft: delta.status,
            reason: 'baseline-mismatch',
            currentLastPage,
            draftLastPage,
          })
        }
      }
      if (conflicts.length > 0) {
        return { status: 'conflict', conflicts, detail: detailFromLoaded(loaded, all) }
      }
      for (const delta of request.delta ?? []) {
        applyDelta(delta, rawFm, loaded, root)
      }
      for (const key of ['tags', 'rd_projects', 'status', 'last_page'] as const) {
        if (!sameValue(rawFm[key], loaded.frontmatter[key])) changes[key] = rawFm[key]
      }
      if (Object.keys(changes).length === 0) {
        return { status: 'unchanged', detail: detailFromLoaded(loaded, all) }
      }
      const next = patchFrontmatterContent(loaded.content, changes)
      try {
        writeNoteAtomic(loaded.paper.notePath, next, { expectedContent: loaded.content })
        syncWorkspaceSnapshotNote(root, loaded.paper.notePath)
      } catch (error) {
        if (error instanceof NoteWriteConflictError) continue
        throw error
      }
      return { status: 'saved', detail: detailAfterInternalWrite(root, request.id) }
    }
    throw appError('ERR_INTERNAL', '笔记在保存期间持续被其他程序修改，本次未写入', '请稍后重试。')
  }

  /**
   * D02: execute explicit selected ids under a server-issued membership scope.
   * Preconditions fail before any write; per-item failures are reported and do
   * not stop later items. The token/abort checks yield between items so a new
   * membership query or connection cancellation can stop the remainder.
   */
  const updatePropertiesBatch = async (
    root: string,
    request: WorkspaceBatchUpdateRequest,
    batchOptions: { signal?: AbortSignal } = {},
  ): Promise<WorkspaceBatchUpdateResult> => {
    const selection = request.selection
    const nowMs = now().getTime()
    const scope = selectionScopes.get(selection.token)
    if (scope === undefined || nowMs - scope.issuedAt > SCOPE_TTL_MS) {
      if (scope !== undefined) deleteScope(scope.token)
      throw appError(
        'ERR_SELECTION_STALE',
        '筛选范围已失效，请刷新论文列表后重新选择。',
        '未写入任何论文；请刷新列表并重新明确选择。',
      )
    }
    if (scope.root !== root || scope.criteriaHash !== selection.criteriaHash) {
      deleteScope(scope.token)
      throw appError(
        'ERR_SELECTION_STALE',
        '筛选范围已变化，请刷新论文列表后重新选择。',
        '未写入任何论文；请刷新列表并重新明确选择。',
      )
    }
    if (request.delta !== undefined && request.itemDeltas !== undefined) {
      throw appError('ERR_VALIDATION', '批量请求不能同时提供共享 delta 与逐项 itemDeltas')
    }
    if (request.delta === undefined && request.itemDeltas === undefined) {
      throw appError('ERR_VALIDATION', '批量请求缺少 delta')
    }
    if (request.delta !== undefined && request.delta.length === 0) {
      throw appError('ERR_VALIDATION', 'delta 必须是非空数组')
    }
    if (
      !Array.isArray(selection.ids) ||
      selection.ids.length === 0 ||
      selection.ids.length > MAX_BATCH_SELECTION
    ) {
      throw appError('ERR_VALIDATION', `ids 必须包含 1..${MAX_BATCH_SELECTION} 个论文 id`)
    }
    if (new Set(selection.ids).size !== selection.ids.length) {
      throw appError('ERR_VALIDATION', 'ids 不允许重复')
    }
    for (const id of selection.ids) {
      if (typeof id !== 'string' || !isSafePaperId(id)) {
        throw appError('ERR_VALIDATION', 'ids 中存在不合法的论文 id')
      }
    }
    if (request.itemDeltas !== undefined) {
      if (
        !Array.isArray(request.itemDeltas) ||
        request.itemDeltas.length !== selection.ids.length
      ) {
        throw appError('ERR_VALIDATION', 'itemDeltas 必须与 selection.ids 等长')
      }
      for (let index = 0; index < request.itemDeltas.length; index += 1) {
        const item = request.itemDeltas[index]!
        if (
          item.id !== selection.ids[index] ||
          !Array.isArray(item.delta) ||
          item.delta.length === 0
        ) {
          throw appError('ERR_VALIDATION', 'itemDeltas 必须按 selection.ids 顺序逐项提供非空 delta')
        }
      }
    }
    for (const id of selection.ids) {
      if (!scope.matchedIds.has(id)) {
        throw appError(
          'ERR_SELECTION_INVALID',
          '选择集包含当前筛选范围之外的论文，未写入任何论文。',
          '请刷新论文列表后重新明确选择。',
        )
      }
    }

    const live = readWorkspaceSnapshot(root, true)
    const liveQuery = scopeMembershipQuery(scope.membership)
    const liveById = new Map(live.papers.map((paper) => [paper.paper.id, paper]))
    const liveMatchedIds = new Set(
      live.papers
        .filter((paper) => matchesQuery(paper.paper, liveQuery))
        .map((paper) => paper.paper.id),
    )
    const items: WorkspaceBatchItemResult[] = []
    let aborted: WorkspaceBatchUpdateResult['aborted']
    const skipRemaining = (
      from: number,
      reason: WorkspaceBatchSkipReason,
      message: string,
    ): void => {
      for (let index = from; index < selection.ids.length; index += 1) {
        const id = selection.ids[index]!
        const paper = liveById.get(id)
        items.push({
          id,
          ...(paper === undefined ? {} : { title: paper.paper.title }),
          status: 'skipped',
          reason,
          message,
        })
      }
    }

    for (let index = 0; index < selection.ids.length; index += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve))
      if (batchOptions.signal?.aborted) {
        aborted = 'cancelled'
        skipRemaining(index, 'cancelled', '批量已取消，未写入')
        break
      }
      const active = selectionScopes.get(scope.token)
      if (
        active === undefined ||
        active.root !== root ||
        active.criteriaHash !== scope.criteriaHash ||
        active.issuedAt !== scope.issuedAt ||
        now().getTime() - active.issuedAt > SCOPE_TTL_MS
      ) {
        if (active !== undefined) deleteScope(scope.token)
        aborted = 'scope-changed'
        skipRemaining(index, 'scope-invalidated', '筛选范围已变化，未执行剩余批量')
        break
      }
      const id = selection.ids[index]!
      const livePaper = liveById.get(id)
      if (!liveMatchedIds.has(id)) {
        items.push({
          id,
          ...(livePaper === undefined ? {} : { title: livePaper.paper.title }),
          status: 'skipped',
          reason: livePaper === undefined ? 'missing' : 'scope-changed',
          message: livePaper === undefined ? '论文已不存在，未写入' : '已不在当前筛选范围，未写入',
        })
        continue
      }
      const delta =
        request.itemDeltas === undefined ? request.delta! : request.itemDeltas[index]!.delta
      try {
        const result = updateProperties(root, { id, delta })
        items.push({
          id,
          title: result.detail?.title ?? livePaper?.paper.title,
          status: result.status,
          ...(result.status === 'conflict'
            ? { message: '该论文的状态或页码基线已变化，未写入' }
            : {}),
        })
      } catch (error) {
        items.push({
          id,
          ...(livePaper === undefined ? {} : { title: livePaper.paper.title }),
          status: 'failed',
          errorCode: isAppError(error) ? error.code : 'ERR_INTERNAL',
          message: error instanceof Error ? error.message : String(error),
        })
      }
    }
    return { items, ...(aborted === undefined ? {} : { aborted }) }
  }

  const normalisePatch = (patch: PropertyPatch, root: string): Record<string, unknown> => {
    const result: Record<string, unknown> = {}
    if (patch.title !== undefined) {
      const title = patch.title.trim()
      if (title.length === 0) throw appError('ERR_VALIDATION', '论文标题不能为空')
      result['title'] = title
    }
    if (patch.aliases !== undefined) result['aliases'] = normalizeList(patch.aliases)
    if (patch.authors !== undefined) result['authors'] = normalizeList(patch.authors)
    if (patch.year !== undefined) {
      if (
        patch.year !== null &&
        (!Number.isInteger(patch.year) || patch.year < 1000 || patch.year > 2200)
      ) {
        throw appError('ERR_VALIDATION', '发表年份应为四位整数，留空表示未知')
      }
      result['year'] = patch.year
    }
    if (patch.venue !== undefined)
      result['venue'] =
        patch.venue === null || patch.venue.trim() === '' ? null : patch.venue.trim()
    if (patch.doi !== undefined)
      result['doi'] = patch.doi === null || patch.doi.trim() === '' ? null : patch.doi.trim()
    if (patch.tags !== undefined) {
      result['tags'] = normalizeList(patch.tags.map((tag) => tag.replace(/^#+/, '')))
    }
    if (patch.projects !== undefined) {
      // Project existence is a Projects-folder concern; never parse every
      // paper note just to normalize a project link patch.
      const projects = scanProjects(root)
      adoptScannedProjects(root, projects.projects, projects.managed)
      const managed = projects.managed
      const keys = normalizeList(patch.projects)
      for (const key of keys) {
        if (!managed.has(key)) throw appError('ERR_VALIDATION', `找不到课题笔记：${key}`)
      }
      result['rd_projects'] = keys.map((key) => `[[${key}]]`)
    }
    if (patch.status !== undefined) {
      if (!STATUSES.includes(patch.status))
        throw appError('ERR_VALIDATION', '阅读状态只能是 待读／在读／已读')
      result['status'] = patch.status
    }
    return result
  }

  const applyDelta = (
    delta: PropertyDelta,
    fm: Record<string, unknown>,
    loaded: LoadedPaper,
    root: string,
  ): void => {
    if (delta.op === 'set-status') {
      if (!STATUSES.includes(delta.status)) throw appError('ERR_VALIDATION', '阅读状态不合法')
      if (
        delta.status === '待读' &&
        (loaded.paper.lastPage ?? 0) > 1 &&
        delta.resetLastPage !== true
      ) {
        throw appError('ERR_VALIDATION', '退回待读需要明确同时重置上次页码')
      }
      fm['status'] = delta.status
      if (delta.status === '待读' && delta.resetLastPage === true) fm['last_page'] = null
      return
    }
    if (delta.op === 'add-tag' || delta.op === 'remove-tag') {
      if (loaded.paper.incompatibleFields.includes('tags')) {
        throw appError('ERR_VALIDATION', 'tags 的现有类型不兼容，请先在 Obsidian 中修复')
      }
      const current = stringArray(fm['tags']).values
      const tag = delta.value.trim().replace(/^#+/, '')
      if (tag.length === 0) throw appError('ERR_VALIDATION', '标签不能为空')
      fm['tags'] =
        delta.op === 'add-tag'
          ? current.includes(tag)
            ? current
            : [...current, tag]
          : current.filter((item) => item !== tag)
      return
    }
    if (loaded.paper.incompatibleFields.includes('projects')) {
      throw appError('ERR_VALIDATION', 'rd_projects 的现有类型不兼容，请先在 Obsidian 中修复')
    }
    const raw = Array.isArray(fm['rd_projects'])
      ? fm['rd_projects'].filter((item): item is string => typeof item === 'string')
      : []
    if (delta.op === 'add-project') {
      const scannedProjects = scanProjects(root)
      adoptScannedProjects(root, scannedProjects.projects, scannedProjects.managed)
      const projects = scannedProjects.managed
      if (!projects.has(delta.project)) {
        throw appError('ERR_VALIDATION', `请先在当前知识库创建课题笔记：${delta.project}`)
      }
      if (!raw.some((item) => parseWikiTarget(item) === delta.project))
        raw.push(`[[${delta.project}]]`)
    } else if (delta.op === 'remove-project') {
      const filtered = raw.filter((item) => parseWikiTarget(item) !== delta.project)
      if (filtered.length === raw.length) return
      raw.length = 0
      raw.push(...filtered)
    }
    fm['rd_projects'] = raw
  }

  const createProject = (
    root: string,
    rawName: string,
    template: ProjectNoteTemplate = 'blank',
  ): ProjectCreateResult => {
    if (template !== 'blank' && template !== 'papers') {
      throw appError('ERR_VALIDATION', '课题模板只能是空白页或带论文动态清单的页面')
    }
    const title = rawName.trim()
    if (title.length === 0 || title.length > 80) {
      throw appError('ERR_VALIDATION', '课题名称需为 1–80 个字符')
    }
    const safe = [...title]
      .map((character) =>
        character.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(character) ? '-' : character,
      )
      .join('')
      .replace(/[. ]+$/g, '')
      .trim()
    if (safe.length === 0 || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(safe)) {
      throw appError('ERR_VALIDATION', '这个课题名称不能用作笔记文件名，请换一个名称')
    }
    const key = `Research/Projects/${safe}`
    const scanned = scanProjects(root)
    if (
      scanned.managed.has(key) ||
      [...scanned.managed.keys()].some((item) => item.toLowerCase() === key.toLowerCase())
    ) {
      throw appError('ERR_VALIDATION', `课题笔记已存在：${safe}`)
    }
    const dir = path.join(root, 'Research', 'Projects')
    const file = path.join(dir, `${safe}.md`)
    mkdirSync(dir, { recursive: true })
    try {
      writeFileSync(file, renderProjectNote(title, template), { encoding: 'utf8', flag: 'wx' })
      invalidateWorkspaceSnapshot(root)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'EEXIST') throw appError('ERR_VALIDATION', `课题笔记已存在：${safe}`)
      throw error
    }
    return { project: { key, title, managed: true, file }, created: true }
  }

  /**
   * Production highlight reads merge the legacy `## 高亮` section with the
   * versioned `## 高亮引用` section. The note's discovered path, not its id,
   * decides which file is read or edited, so Obsidian renames remain safe.
   */
  const highlights = (root: string, id: string): HighlightEntry[] => {
    const { loaded } = unique(root, id)
    return parseAllHighlights(loaded.content)
  }

  const addHighlight = (root: string, id: string, input: AddHighlightInput): HighlightEntry[] => {
    const { loaded } = unique(root, id)
    // New selections are only ever appended to the schema-3 reference block;
    // the legacy section is never re-rendered or used for new allocations.
    const result = addReferenceHighlightToFile(loaded.paper.notePath, input)
    if (result.created) syncWorkspaceSnapshotNote(root, loaded.paper.notePath)
    return parseAllHighlights(result.content)
  }

  const removeHighlight = (root: string, id: string, highlightId: string): HighlightEntry[] => {
    const { loaded } = unique(root, id)
    const legacy = parseAllHighlights(loaded.content).filter((entry) => entry.storage === 'legacy')
    const references = parseAllHighlights(loaded.content).filter(
      (entry) => entry.storage === 'reference',
    )
    const inLegacy = legacy.some((entry) => entry.id === highlightId)
    const inReferences = references.some((entry) => entry.id === highlightId)
    if (inLegacy && inReferences) {
      throw appError(
        'ERR_NOTE_CORRUPT',
        `高亮块 ID「${highlightId}」同时出现在旧版和新版区块中，无法确定要删除哪一条；已拒绝删除。`,
        '请先在 Obsidian 中修复重复的块 ID，再重试；本次没有修改笔记。',
      )
    }
    if (!inLegacy && !inReferences) return [...legacy, ...references]
    // Explicit removal of a legacy entry is still surgical and keeps every
    // other byte of `## 高亮`; additions never touch that section.
    if (inReferences) {
      const result = removeReferenceHighlightFromFile(loaded.paper.notePath, highlightId)
      if (result.removed) syncWorkspaceSnapshotNote(root, loaded.paper.notePath)
      return parseAllHighlights(result.content)
    }
    const entries = removeLegacyHighlightFromFile(loaded.paper.notePath, highlightId)
    syncWorkspaceSnapshotNote(root, loaded.paper.notePath)
    return entries
  }

  const recordReadingPosition = (
    root: string,
    id: string,
    page: number,
    baseline: {
      expectedStatus?: ReadingStatus
      expectedLastPage?: number | null
      hasExpectedLastPage?: boolean
    },
  ): number => {
    if (!Number.isInteger(page) || page < 1) throw appError('ERR_VALIDATION', '页码必须是正整数')
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const { loaded } = uniqueForWrite(root, id)
      const currentStatus = loaded.paper.status
      const currentLastPage = loaded.paper.lastPage ?? null
      const baselineStatus = baseline.expectedStatus
      const baselineLastPage =
        baseline.hasExpectedLastPage === true ? (baseline.expectedLastPage ?? null) : undefined
      if (baselineStatus === undefined || baselineLastPage === undefined) {
        throw writeConflict(
          '阅读进度未保存：缺少当前状态或页码的确认基线。',
          '请刷新阅读页确认当前状态后再继续。',
        )
      }
      if (baselineStatus !== currentStatus) {
        throw writeConflict(
          '阅读进度未保存：笔记状态已被其他程序修改，已保留外部修改。',
          '请刷新阅读页确认当前状态后再继续。',
        )
      }
      if (baselineLastPage !== currentLastPage) {
        throw writeConflict(
          '阅读进度未保存：上次页码已被其他程序修改，已保留外部修改。',
          '请刷新阅读页确认当前页码后再继续。',
        )
      }
      if (loaded.paper.lastPage === page) {
        return page
      }
      const status = loaded.paper.status
      const promote = page > 1 && status !== '已读' && status !== '在读'
      const next = patchFrontmatterContent(loaded.content, {
        last_page: page,
        ...(promote ? { status: '在读' } : {}),
      })
      try {
        writeNoteAtomic(loaded.paper.notePath, next, { expectedContent: loaded.content })
        syncWorkspaceSnapshotNote(root, loaded.paper.notePath)
        return page
      } catch (error) {
        if (error instanceof NoteWriteConflictError) continue
        throw error
      }
    }
    throw appError('ERR_INTERNAL', '页码保存期间笔记持续被修改，本次没有写入')
  }

  return {
    query: (query: WorkspaceQuery) => list(activeRoot(), query),
    detail: (id: string) => detail(activeRoot(), id),
    all: () => readWorkspaceSnapshot(activeRoot()).papers.map((paper) => paper.paper),
    recordReadingPosition: (
      id: string,
      page: number,
      baseline: {
        expectedStatus?: ReadingStatus
        expectedLastPage?: number | null
        hasExpectedLastPage?: boolean
      },
    ) => recordReadingPosition(activeRoot(), id, page, baseline),
    highlights: (id: string) => highlights(activeRoot(), id),
    addHighlight: (id: string, input: AddHighlightInput) => addHighlight(activeRoot(), id, input),
    removeHighlight: (id: string, highlightId: string) =>
      removeHighlight(activeRoot(), id, highlightId),
    saveAiExcerpt: (id: string, input: AiExcerptInput): { created: boolean; marker: string } => {
      const root = activeRoot()
      const { loaded } = unique(root, id)
      let created = false
      let marker = ''
      updateNoteRawFile(loaded.paper.notePath, (content) => {
        const result = appendAiExcerpt(content, input)
        created = result.created
        marker = result.marker
        return result.created ? result.content : null
      })
      if (created) syncWorkspaceSnapshotNote(root, loaded.paper.notePath)
      return { created, marker }
    },
    updateProperties: (request: PropertyUpdateRequest) => updateProperties(activeRoot(), request),
    updatePropertiesBatch: (
      request: WorkspaceBatchUpdateRequest,
      batchOptions?: { signal?: AbortSignal },
    ) => updatePropertiesBatch(activeRoot(), request, batchOptions),
    createProject: (name: string, template: ProjectNoteTemplate = 'blank') =>
      createProject(activeRoot(), name, template),
    obsidianBaseStatus: () => getBaseAssetStatus(activeRoot()),
    installObsidianBase: () => installBaseAsset(activeRoot()),
    /** Idempotent teardown: cancel cache timers and release all held handles. */
    dispose: (): void => {
      if (disposed) return
      disposed = true
      for (const root of touchedRoots) disposeWorkspaceSnapshot(root)
      touchedRoots.clear()
      snapshots.clear()
      selectionScopes.clear()
      snapshotScopes.clear()
      snapshotRoots.clear()
    },
  }
}

export type WorkspaceService = ReturnType<typeof createWorkspace>
