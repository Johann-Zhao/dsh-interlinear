import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  getBaseAssetStatus,
  installBaseAsset,
  PROJECT_NOTE_TEMPLATES,
  renderProjectNote,
  VERIFIED_BASE_RELATIVE_PATH,
  VERIFIED_BASE_TEMPLATE,
  VERIFIED_OBSIDIAN_VERSION,
  VERIFIED_PROJECT_BASE_EMBED,
} from '../../src/host/vault/obsidian-assets'
import type { ObsidianBaseStatus } from '../../src/shared/workspace'

const here = path.dirname(fileURLToPath(import.meta.url))
const prototypePath = path.resolve(here, '../../../../docs/examples/论文库.base')
const designPath = path.resolve(here, '../../../../docs/22-以Obsidian整理论文的工作台改进方案.md')

let root = ''
let vault = ''
let links: string[] = []

function target(): string {
  return path.join(vault, 'Research', '论文库.base')
}

function listEntries(dir: string): string[] {
  const entries: string[] = []
  const visit = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      entries.push(path.relative(dir, full).split(path.sep).join('/'))
      if (entry.isDirectory()) visit(full)
    }
  }
  if (existsSync(dir)) visit(dir)
  return entries.sort()
}

function expectState(status: ObsidianBaseStatus, state: ObsidianBaseStatus['state']): void {
  expect(status.relativePath).toBe(VERIFIED_BASE_RELATIVE_PATH)
  expect(status.state).toBe(state)
  expect(status.canInstall).toBe(state === 'missing')
  expect(status.message.length).toBeGreaterThan(0)
}

function linkErrorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error
    ? (error as NodeJS.ErrnoException).code
    : undefined
}

function tryLink(targetPath: string, linkPath: string, type: 'file' | 'dir' | 'junction'): boolean {
  try {
    symlinkSync(targetPath, linkPath, type)
    links.push(linkPath)
    return true
  } catch (error) {
    if (
      ['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP', 'EINVAL', 'UNKNOWN'].includes(
        linkErrorCode(error) ?? '',
      )
    ) {
      return false
    }
    throw error
  }
}

/** Use a real symlink when allowed, otherwise a Windows directory junction. */
function createDirectoryLink(targetPath: string, linkPath: string): boolean {
  if (process.platform === 'win32') {
    return tryLink(targetPath, linkPath, 'dir') || tryLink(targetPath, linkPath, 'junction')
  }
  return tryLink(targetPath, linkPath, 'dir')
}

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'rd-obsidian-assets-'))
  vault = path.join(root, 'vault')
  mkdirSync(vault)
  links = []
})

afterEach(() => {
  for (const link of links.splice(0).reverse()) {
    try {
      unlinkSync(link)
    } catch {
      // Cleanup only: the assertions already ran against the link.
    }
  }
  rmSync(root, { recursive: true, force: true })
})

describe('verified Obsidian templates', () => {
  it('pins the verified version, relative path, and template identifiers', () => {
    expect(VERIFIED_OBSIDIAN_VERSION).toBe('1.14.4')
    expect(VERIFIED_BASE_RELATIVE_PATH).toBe('Research/论文库.base')
    expect(PROJECT_NOTE_TEMPLATES).toEqual(['papers', 'blank'])
  })

  it('matches the verified prototype bytes exactly, with LF line endings', () => {
    const prototype = readFileSync(prototypePath)
    const rendered = Buffer.from(VERIFIED_BASE_TEMPLATE, 'utf8')
    expect(rendered.equals(prototype)).toBe(true)
    expect(VERIFIED_BASE_TEMPLATE).not.toContain('\r')
    expect(VERIFIED_BASE_TEMPLATE.endsWith('\n')).toBe(true)
  })

  it('keeps the embedded project view identical to the verified design snippet', () => {
    const match = /```base\r?\n([\s\S]*?)```/.exec(readFileSync(designPath, 'utf8'))
    expect(match?.[1]?.replace(/\r\n/g, '\n')).toBe(VERIFIED_PROJECT_BASE_EMBED)
    for (const rule of [
      `'file.inFolder("Research/Papers")'`,
      `'file.ext == "md"'`,
      `'file.hasProperty("id")'`,
      `'file.hasProperty("rd_projects")'`,
      `'list(note.rd_projects).contains(this.file.asLink())'`,
    ]) {
      expect(VERIFIED_PROJECT_BASE_EMBED).toContain(rule)
    }
    expect(VERIFIED_PROJECT_BASE_EMBED).not.toContain('\r')
    expect(VERIFIED_PROJECT_BASE_EMBED).toMatch(/name: 本课题论文\n/)
  })

  it('keeps the blank project note byte-for-byte compatible', () => {
    expect(renderProjectNote('设备健康管理', 'blank')).toBe('# 设备健康管理\n\n')
    expect(renderProjectNote('A & B: 原始标题', 'blank')).toBe('# A & B: 原始标题\n\n')
  })

  it('renders the papers template with a short guide and exactly one verified base block', () => {
    const title = '设备健康管理'
    const note = renderProjectNote(title, 'papers')
    expect(note.startsWith(`# ${title}\n\n`)).toBe(true)
    expect(note).not.toContain('\r')

    const fences = note.match(/```base\n/g) ?? []
    expect(fences).toHaveLength(1)
    const block = /```base\n([\s\S]*?)```/g.exec(note)
    expect(block?.[1]).toBe(VERIFIED_PROJECT_BASE_EMBED)
    expect(note.endsWith('```\n')).toBe(true)

    const guide = note.slice(`# ${title}\n\n`.length, block?.index)
    expect(guide.length).toBeLessThanOrEqual(100)
    for (const phrase of ['只读', '自动汇集', '关联', 'Obsidian']) expect(guide).toContain(phrase)
  })
})

describe('Base asset status and installation', () => {
  it('reports missing without creating any directory or file', () => {
    const status = getBaseAssetStatus(vault)
    expectState(status, 'missing')
    expect(existsSync(path.join(vault, 'Research'))).toBe(false)
    expect(listEntries(vault)).toEqual([])
  })

  it('reports missing when Research exists but the target does not', () => {
    const papers = path.join(vault, 'Research', 'Papers', 'demo')
    mkdirSync(papers, { recursive: true })
    writeFileSync(path.join(papers, 'demo.md'), '# Existing paper\n', 'utf8')
    const before = listEntries(vault)

    const status = getBaseAssetStatus(vault)
    expectState(status, 'missing')
    expect(listEntries(vault)).toEqual(before)
  })

  it('installs once with exclusive creation and touches no unrelated files', () => {
    const settingsDir = path.join(vault, '.obsidian')
    mkdirSync(settingsDir)
    writeFileSync(path.join(settingsDir, 'app.json'), '{"sentinel":"keep"}\n', 'utf8')
    writeFileSync(path.join(vault, 'ordinary-note.md'), '# Untouched\n', 'utf8')
    const before = listEntries(vault)

    const installed = installBaseAsset(vault)
    expectState(installed, 'installed')
    expect(readFileSync(target()).equals(Buffer.from(VERIFIED_BASE_TEMPLATE, 'utf8'))).toBe(true)
    expect(readFileSync(path.join(settingsDir, 'app.json'), 'utf8')).toBe('{"sentinel":"keep"}\n')
    expect(readFileSync(path.join(vault, 'ordinary-note.md'), 'utf8')).toBe('# Untouched\n')
    // Only Research and its Base were added: no Papers, plugin or app config files.
    expect(listEntries(vault)).toEqual([...before, 'Research', 'Research/论文库.base'].sort())
    expect(existsSync(path.join(vault, 'Research', 'Papers'))).toBe(false)
    expect(existsSync(path.join(settingsDir, 'plugins'))).toBe(false)
  })

  it('returns installed on repeat calls without rewriting an already installed Base', () => {
    expectState(installBaseAsset(vault), 'installed')
    const old = new Date('2020-01-02T03:04:05.000Z')
    utimesSync(target(), old, old)
    const before = statSync(target(), { bigint: true })

    expectState(getBaseAssetStatus(vault), 'installed')
    expectState(installBaseAsset(vault), 'installed')
    const after = statSync(target(), { bigint: true })
    expect(after.mtimeNs).toBe(before.mtimeNs)
    expect(readFileSync(target()).equals(Buffer.from(VERIFIED_BASE_TEMPLATE, 'utf8'))).toBe(true)
  })

  it('preserves a modified user version and never overwrites it', () => {
    mkdirSync(path.join(vault, 'Research'))
    const userVersion = '# 用户自己的 Base\nfilters:\n  and: []\n'
    writeFileSync(target(), userVersion, 'utf8')

    expectState(getBaseAssetStatus(vault), 'modified')
    expectState(installBaseAsset(vault), 'modified')
    expect(readFileSync(target(), 'utf8')).toBe(userVersion)
    expect(listEntries(vault)).toEqual(['Research', 'Research/论文库.base'])
  })

  it('treats CRLF or any byte difference from the verified Base as modified', () => {
    mkdirSync(path.join(vault, 'Research'))
    const crlf = VERIFIED_BASE_TEMPLATE.replace(/\n/g, '\r\n')
    writeFileSync(target(), crlf, 'utf8')
    const before = statSync(target(), { bigint: true })

    expectState(getBaseAssetStatus(vault), 'modified')
    expectState(installBaseAsset(vault), 'modified')
    expect(readFileSync(target(), 'utf8')).toBe(crlf)
    expect(statSync(target(), { bigint: true }).mtimeNs).toBe(before.mtimeNs)
  })

  it('blocks when the target is occupied by a directory and leaves its contents alone', () => {
    mkdirSync(target(), { recursive: true })
    writeFileSync(path.join(target(), 'keep.md'), 'do not delete or replace\n', 'utf8')
    const before = listEntries(vault)

    expectState(getBaseAssetStatus(vault), 'blocked')
    expectState(installBaseAsset(vault), 'blocked')
    expect(lstatSync(target()).isDirectory()).toBe(true)
    expect(listEntries(vault)).toEqual(before)
    expect(readFileSync(path.join(target(), 'keep.md'), 'utf8')).toBe('do not delete or replace\n')
  })

  it('blocks when Research is occupied by a regular file and preserves that file', () => {
    const research = path.join(vault, 'Research')
    writeFileSync(research, 'user file named Research\n', 'utf8')

    expectState(getBaseAssetStatus(vault), 'blocked')
    expectState(installBaseAsset(vault), 'blocked')
    expect(readFileSync(research, 'utf8')).toBe('user file named Research\n')
    expect(existsSync(target())).toBe(false)
  })

  it('blocks an absent, non-directory, or linked vault root without creating anything', () => {
    const absent = path.join(root, 'absent-vault')
    expectState(getBaseAssetStatus(absent), 'blocked')
    expectState(installBaseAsset(absent), 'blocked')
    expect(existsSync(absent)).toBe(false)

    const fileRoot = path.join(root, 'vault-file')
    writeFileSync(fileRoot, 'not a vault\n', 'utf8')
    expectState(getBaseAssetStatus(fileRoot), 'blocked')
    expectState(installBaseAsset(fileRoot), 'blocked')
    expect(readFileSync(fileRoot, 'utf8')).toBe('not a vault\n')
  })

  it('blocks a linked Research parent without writing into its external target', (context) => {
    const external = path.join(root, 'external-research')
    mkdirSync(external)
    const victim = path.join(external, '论文库.base')
    writeFileSync(victim, 'external data must stay unchanged\n', 'utf8')
    const link = path.join(vault, 'Research')
    if (!createDirectoryLink(external, link)) {
      context.skip('Creating a directory symlink or junction is not permitted on this host')
    }
    expect(lstatSync(link).isSymbolicLink()).toBe(true)

    expectState(getBaseAssetStatus(vault), 'blocked')
    expectState(installBaseAsset(vault), 'blocked')
    expect(readFileSync(victim, 'utf8')).toBe('external data must stay unchanged\n')
    expect(listEntries(external)).toEqual(['论文库.base'])
  })

  it('blocks a linked target and never follows it to overwrite outside files', (context) => {
    mkdirSync(path.join(vault, 'Research'))
    const external = path.join(root, 'outside')
    mkdirSync(external)
    const victim = path.join(external, 'keep.md')
    writeFileSync(victim, 'outside file\n', 'utf8')
    const link = target()
    // On Windows try a file symlink first, falling back to a directory junction
    // at the target path when symlink creation needs a privilege we do not have.
    const created =
      process.platform === 'win32'
        ? tryLink(victim, link, 'file') || tryLink(external, link, 'junction')
        : tryLink(victim, link, 'file')
    if (!created) context.skip('Creating symbolic links or junctions is not permitted on this host')
    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    const before = listEntries(external)

    expectState(getBaseAssetStatus(vault), 'blocked')
    expectState(installBaseAsset(vault), 'blocked')
    expect(readFileSync(victim, 'utf8')).toBe('outside file\n')
    expect(listEntries(external)).toEqual(before)
    expect(existsSync(path.join(external, '论文库.base'))).toBe(false)
  })

  it('blocks a linked vault root without touching the real directory', (context) => {
    const realVault = path.join(root, 'real-vault')
    mkdirSync(realVault)
    const linkedVault = path.join(root, 'linked-vault')
    if (!createDirectoryLink(realVault, linkedVault)) {
      context.skip('Creating a directory symlink or junction is not permitted on this host')
    }
    expect(lstatSync(linkedVault).isSymbolicLink()).toBe(true)

    expectState(getBaseAssetStatus(linkedVault), 'blocked')
    expectState(installBaseAsset(linkedVault), 'blocked')
    expect(listEntries(realVault)).toEqual([])
  })
})
