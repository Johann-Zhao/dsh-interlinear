/**
 * Pure vault assets for Obsidian's built-in Bases.
 *
 * The Base and project-note embed below were verified in Obsidian 1.14.4
 * against an isolated synthetic vault. Installation writes only those verified
 * bytes to Research/论文库.base and never replaces a user's existing version.
 * Reading asset status has no filesystem side effects.
 */
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type {
  ObsidianBaseState,
  ObsidianBaseStatus,
  ProjectNoteTemplate,
} from '../../shared/workspace.js'

export type {
  ObsidianBaseState,
  ObsidianBaseStatus,
  ProjectNoteTemplate,
} from '../../shared/workspace.js'

/** Obsidian version used to verify both templates against a synthetic vault. */
export const VERIFIED_OBSIDIAN_VERSION = '1.14.4'

/** Vault-relative target of the verified Base, always expressed with `/`. */
export const VERIFIED_BASE_RELATIVE_PATH = 'Research/论文库.base'

/** Templates accepted when creating a managed project note. */
export const PROJECT_NOTE_TEMPLATES = ['papers', 'blank'] as const

/** Verified complete contents of Research/论文库.base (UTF-8, LF, final newline). */
export const VERIFIED_BASE_TEMPLATE = `filters:
  and:
    - 'file.inFolder("Research/Papers")'
    - 'file.ext == "md"'
    - 'file.hasProperty("id")'
    - 'file.hasProperty("title")'
formulas:
  paper: 'file.asLink(note.title)'
  reading: 'if(note.status == "已读", "已读", if(note.status == "在读" || (note.last_page && note.last_page > 1), "在读", "待读"))'
properties:
  formula.paper:
    displayName: 论文
  formula.reading:
    displayName: 阅读状态
  note.authors:
    displayName: 作者
  note.year:
    displayName: 年份
  note.last_page:
    displayName: 上次页码
  note.tags:
    displayName: 标签
  note.rd_projects:
    displayName: 课题
  note.added:
    displayName: 入库日期
views:
  - type: table
    name: 全部论文
    order:
      - formula.paper
      - note.year
      - note.authors
      - formula.reading
      - note.last_page
      - note.tags
      - note.rd_projects
      - note.added
  - type: table
    name: 继续阅读
    filters:
      and:
        - 'formula.reading == "在读"'
    order:
      - formula.paper
      - note.last_page
      - note.rd_projects
      - note.tags
  - type: table
    name: 待补信息
    filters:
      or:
        - '!note.year'
        - '!note.authors'
        - 'note.authors.isEmpty()'
    order:
      - formula.paper
      - note.authors
      - note.year
      - note.venue
      - note.doi
  - type: table
    name: 未归课题
    filters:
      or:
        - '!note.rd_projects'
        - 'note.rd_projects.isEmpty()'
    order:
      - formula.paper
      - note.tags
      - note.rd_projects
      - formula.reading
`

/**
 * Verified YAML for a dynamic Base embedded in a managed project note.
 * It lists papers whose `rd_projects` links include the current project note.
 * Includes a final newline; wrap it in a ```base fence to render the view.
 */
export const VERIFIED_PROJECT_BASE_EMBED = `filters:
  and:
    - 'file.inFolder("Research/Papers")'
    - 'file.ext == "md"'
    - 'file.hasProperty("id")'
    - 'file.hasProperty("rd_projects")'
    - 'list(note.rd_projects).contains(this.file.asLink())'
formulas:
  paper: 'file.asLink(note.title)'
views:
  - type: table
    name: 本课题论文
    order:
      - formula.paper
      - note.year
      - note.tags
      - note.last_page
`

const PAPERS_NOTE_GUIDE =
  '下方清单在 Obsidian 中只读展示，会自动汇集与本课题关联的论文；请在 Obsidian 中维护课题正文。'

const BASE_TEMPLATE_BYTES = Buffer.from(VERIFIED_BASE_TEMPLATE, 'utf8')
const RESEARCH_DIRECTORY = 'Research'
const BASE_FILE_NAME = '论文库.base'

const STATUS_MESSAGES = {
  missing: '尚未安装论文库 Base，可安装已验证的模板。',
  installed: '论文库 Base 与已验证的模板一致。',
  modified: '已有论文库 Base 与模板不同，已保留现有版本，不会覆盖。',
} as const

function statusOf(state: ObsidianBaseState, message: string): ObsidianBaseStatus {
  return {
    relativePath: VERIFIED_BASE_RELATIVE_PATH,
    state,
    canInstall: state === 'missing',
    message,
  }
}

function blocked(message: string): ObsidianBaseStatus {
  return statusOf('blocked', message)
}

function errorCode(error: unknown): string | undefined {
  if (!(error instanceof Error) || !('code' in error)) return undefined
  const code = (error as NodeJS.ErrnoException).code
  return typeof code === 'string' ? code : undefined
}

/**
 * Render a new managed project note. `blank` is byte-for-byte the previous
 * `# title\n\n` output; `papers` adds a short guide and the verified embed.
 * The title is interpolated as-is, just like the existing project creation.
 */
export function renderProjectNote(title: string, template: ProjectNoteTemplate): string {
  const heading = `# ${title}\n\n`
  if (template === 'blank') return heading
  if (template === 'papers') {
    return `${heading}${PAPERS_NOTE_GUIDE}\n\n\`\`\`base\n${VERIFIED_PROJECT_BASE_EMBED}\`\`\`\n`
  }
  throw new TypeError(`未知的课题页模板：${String(template)}`)
}

type VaultRootInspection = { ok: true; root: string } | { ok: false; status: ObsidianBaseStatus }

function inspectVaultRoot(vaultRoot: string): VaultRootInspection {
  if (typeof vaultRoot !== 'string' || vaultRoot.trim().length === 0) {
    return {
      ok: false,
      status: blocked('未提供有效的 Obsidian 库路径，无法检查或安装论文库 Base。'),
    }
  }
  let resolved: string
  try {
    resolved = path.resolve(vaultRoot)
  } catch {
    return { ok: false, status: blocked('Obsidian 库路径无效，无法检查或安装论文库 Base。') }
  }
  let info: ReturnType<typeof lstatSync>
  try {
    info = lstatSync(resolved)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return { ok: false, status: blocked('未找到 Obsidian 库目录，无法检查或安装论文库 Base。') }
    }
    return {
      ok: false,
      status: blocked('无法访问 Obsidian 库目录，未检查或改动任何文件。'),
    }
  }
  if (info.isSymbolicLink()) {
    return {
      ok: false,
      status: blocked('库根目录是符号链接或目录联结，请直接选择实际库目录；未写入任何文件。'),
    }
  }
  if (!info.isDirectory()) {
    return { ok: false, status: blocked('库路径不是普通目录，无法检查或安装论文库 Base。') }
  }
  try {
    // The root itself is a real directory. Canonicalize only the boundary so
    // every child below is checked without following a link out of the vault.
    return { ok: true, root: realpathSync(resolved) }
  } catch {
    return { ok: false, status: blocked('无法解析 Obsidian 库目录，未改动任何文件。') }
  }
}

function isExpectedPath(actual: string, expected: string): boolean {
  return process.platform === 'win32'
    ? actual.toLowerCase() === expected.toLowerCase()
    : actual === expected
}

/** True when a child path resolves to itself rather than through a link. */
function isDirectPath(candidate: string): boolean {
  try {
    return isExpectedPath(realpathSync(candidate), candidate)
  } catch {
    return false
  }
}

function readBaseStatus(root: string): ObsidianBaseStatus {
  const research = path.join(root, RESEARCH_DIRECTORY)
  let researchInfo: ReturnType<typeof lstatSync>
  try {
    researchInfo = lstatSync(research)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return statusOf('missing', STATUS_MESSAGES.missing)
    return blocked('无法检查 Research 目录，未改动任何文件，也未安装论文库 Base。')
  }
  if (researchInfo.isSymbolicLink()) {
    return blocked('Research 是符号链接或目录联结，已停止检查，未在其内写入或覆盖任何内容。')
  }
  if (!researchInfo.isDirectory()) {
    return blocked('Research 路径被非目录占用，未改动它，也未安装论文库 Base。')
  }
  if (!isDirectPath(research)) {
    return blocked('Research 目录未指向库内预期位置，已停止检查，未写入或覆盖任何内容。')
  }

  const target = path.join(research, BASE_FILE_NAME)
  let targetInfo: ReturnType<typeof lstatSync>
  try {
    targetInfo = lstatSync(target)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return statusOf('missing', STATUS_MESSAGES.missing)
    return blocked('无法检查论文库 Base 的目标位置，未改动任何文件，也未安装模板。')
  }
  if (targetInfo.isSymbolicLink()) {
    return blocked('目标位置是符号链接或目录联结，已停止检查，未跟随或覆盖它。')
  }
  if (targetInfo.isDirectory()) {
    return blocked('目标位置已被目录占用，未改动该目录，也未安装论文库 Base。')
  }
  if (!targetInfo.isFile()) {
    return blocked('目标位置不是普通文件，未覆盖它，也未安装论文库 Base。')
  }
  if (!isDirectPath(target)) {
    return blocked('目标文件未指向库内预期位置，已停止检查，未读取或覆盖它。')
  }

  let current: Buffer
  try {
    current = readFileSync(target)
  } catch {
    return blocked('无法读取现有的论文库 Base，未覆盖该文件，也未安装模板。')
  }
  return current.equals(BASE_TEMPLATE_BYTES)
    ? statusOf('installed', STATUS_MESSAGES.installed)
    : statusOf('modified', STATUS_MESSAGES.modified)
}

/**
 * Inspect Research/论文库.base without creating directories or writing files.
 * A missing directory or target is installable; a non-matching regular file is
 * the user's version (`modified`); links, directories and read failures are
 * `blocked`. The vault root itself must be an existing ordinary directory.
 */
export function getBaseAssetStatus(vaultRoot: string): ObsidianBaseStatus {
  const inspection = inspectVaultRoot(vaultRoot)
  if (!inspection.ok) return inspection.status
  return readBaseStatus(inspection.root)
}

/**
 * Install the verified Base only when status is `missing`. Uses exclusive
 * creation (`wx`) on the final path, so an existing file or a racing creator
 * is never overwritten. Only the `Research` directory is created as needed.
 * Any non-`missing` pre-state is returned unchanged; an `EEXIST` race returns
 * the freshly observed status instead. Success is reported as `installed`.
 */
export function installBaseAsset(vaultRoot: string): ObsidianBaseStatus {
  const initial = getBaseAssetStatus(vaultRoot)
  if (initial.state !== 'missing') return initial

  // Re-inspect after the read-only check: installation needs the canonical root.
  const inspection = inspectVaultRoot(vaultRoot)
  if (!inspection.ok) return inspection.status
  const root = inspection.root
  const research = path.join(root, RESEARCH_DIRECTORY)

  try {
    mkdirSync(research)
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') {
      return blocked('无法创建 Research 目录，未改动任何已有文件，也未安装论文库 Base。')
    }
    // The directory may have appeared concurrently. Continue only if a fresh
    // read confirms the asset is still missing and Research is usable.
    const current = getBaseAssetStatus(vaultRoot)
    if (current.state !== 'missing') return current
  }

  const target = path.join(research, BASE_FILE_NAME)
  try {
    writeFileSync(target, BASE_TEMPLATE_BYTES, { flag: 'wx' })
  } catch (error) {
    const code = errorCode(error)
    if (code === 'EEXIST') return getBaseAssetStatus(vaultRoot)
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      const current = getBaseAssetStatus(vaultRoot)
      if (current.state === 'blocked') return current
      return blocked('Research 目录在安装期间不可用，未覆盖任何已有文件，也未完成安装。')
    }
    return blocked('无法写入论文库 Base，未覆盖任何已有文件；请检查目标文件是否完整或目录权限。')
  }

  return getBaseAssetStatus(vaultRoot)
}
