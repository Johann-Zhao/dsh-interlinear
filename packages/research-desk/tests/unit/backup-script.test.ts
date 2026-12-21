import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../../../..')
const backupScript = path.join(repoRoot, 'scripts', 'backup-vault.mjs')
const restoreScript = path.join(repoRoot, 'scripts', 'restore-vault-backup.mjs')

const tempRoots: string[] = []

afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true })
})

interface RunResult {
  status: number | null
  stdout: string
  stderr: string
  error?: Error
  signal?: NodeJS.Signals | null
}

/** 运行脚本时总是把数据根指向临时目录，不接触任何真实个人库。 */
function run(
  script: string,
  args: string[],
  options: { dataRoot?: string; cwd?: string } = {},
): RunResult {
  const env = { ...process.env }
  delete env.RESEARCH_DESK_DATA_ROOT
  if (options.dataRoot !== undefined) env.RESEARCH_DESK_DATA_ROOT = options.dataRoot
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: options.cwd ?? repoRoot,
    env,
    encoding: 'utf8',
    windowsHide: true,
  })
  return {
    status: result.status,
    stdout: String(result.stdout ?? ''),
    stderr: String(result.stderr ?? ''),
    error: result.error,
    signal: result.signal,
  }
}

function describeFailure(result: RunResult): string {
  return `status=${String(result.status)} error=${String(result.error)} signal=${String(result.signal)}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`
}

function expectSuccess(result: RunResult): void {
  expect(result.error, describeFailure(result)).toBeUndefined()
  expect(result.status, describeFailure(result)).toBe(0)
}

function expectFailure(result: RunResult): void {
  expect(result.error, describeFailure(result)).toBeUndefined()
  expect(result.status, describeFailure(result)).not.toBe(0)
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function walkFiles(dir: string): Map<string, Buffer> {
  const files = new Map<string, Buffer>()
  const walk = (current: string): void => {
    const entries = readdirSync(current, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    )
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile())
        files.set(path.relative(dir, full).split(path.sep).join('/'), readFileSync(full))
    }
  }
  walk(dir)
  return files
}

function createDirLink(target: string, linkPath: string): void {
  if (process.platform === 'win32') symlinkSync(target, linkPath, 'junction')
  else symlinkSync(target, linkPath, 'dir')
}

interface Fixture {
  root: string
  vaultRoot: string
  researchSource: string
  dataRoot: string
  backupsRoot: string
  legacySource: string | null
}

/**
 * 全部为临时目录合成数据：带空格/中文的路径、二进制与空文件、Research 下的自动备份，
 * 以及只在 vault 顶层（Research 之外）的文件。legacy 默认放在 dataRoot/Papers，供环境变量探测。
 */
function makeFixture(options: { legacy?: boolean; externalLegacy?: boolean } = {}): Fixture {
  const withLegacy = options.legacy ?? true
  const root = mkdtempSync(path.join(os.tmpdir(), 'research-desk-backup-test-'))
  tempRoots.push(root)
  const vaultRoot = path.join(root, '我的 Obsidian Vault')
  const researchSource = path.join(vaultRoot, 'Research')
  const dataRoot = path.join(root, 'desk data')
  const backupsRoot = path.join(dataRoot, 'backups')

  mkdirSync(path.join(researchSource, 'Papers'), { recursive: true })
  mkdirSync(path.join(researchSource, '.research-desk', 'backups', 'research-old'), {
    recursive: true,
  })
  mkdirSync(path.join(researchSource, '空目录'), { recursive: true })
  writeFileSync(
    path.join(researchSource, 'Papers', 'note.md'),
    '# 中文笔记\n\n- 第一行\n- café ✅\n',
    'utf8',
  )
  writeFileSync(
    path.join(researchSource, 'Papers', 'paper.pdf'),
    Buffer.from([0, 1, 2, 3, 254, 255, 0, 10, 13, 0, 80, 68, 70]),
  )
  writeFileSync(
    path.join(researchSource, '.research-desk', 'backups', 'research-old', 'note.md'),
    '旧自动备份内容\n',
    'utf8',
  )
  writeFileSync(path.join(researchSource, 'empty-file'), new Uint8Array(0))
  mkdirSync(path.join(researchSource, '讲义 with space'), { recursive: true })
  writeFileSync(
    path.join(researchSource, '讲义 with space', '第一章.md'),
    '公式 $E=mc^2$\r\n第二行\r\n',
    'utf8',
  )

  mkdirSync(path.join(vaultRoot, '.obsidian'), { recursive: true })
  writeFileSync(
    path.join(vaultRoot, '.obsidian', 'workspace.json'),
    '{"outsideResearch":true}',
    'utf8',
  )
  writeFileSync(
    path.join(vaultRoot, 'outside-research.md'),
    '不应进入备份的 vault 顶层文件',
    'utf8',
  )

  let legacySource: string | null = null
  if (withLegacy) {
    legacySource = options.externalLegacy
      ? path.join(root, 'old library', 'Papers')
      : path.join(dataRoot, 'Papers')
    mkdirSync(path.join(legacySource, 'nested'), { recursive: true })
    writeFileSync(
      path.join(legacySource, 'nested', 'legacy-paper.pdf'),
      Buffer.from([37, 80, 68, 70, 45, 0, 1, 2, 250, 255]),
    )
    writeFileSync(path.join(legacySource, 'legacy-note.md'), '# 旧库笔记\n', 'utf8')
    writeFileSync(path.join(legacySource, 'empty.pdf'), new Uint8Array(0))
  }

  return { root, vaultRoot, researchSource, dataRoot, backupsRoot, legacySource }
}

function listBackups(fixture: Fixture): string[] {
  if (!existsSync(fixture.backupsRoot)) return []
  return readdirSync(fixture.backupsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('research-'))
    .map((entry) => path.join(fixture.backupsRoot, entry.name))
    .sort()
}

function readManifest(backupDir: string): {
  format: string
  formatVersion: number
  createdAt: string
  vaultRoot: string
  legacy: { status: string; sourceRoot: string | null; relativePath: string | null }
  entries: Array<{
    sourceRoot: string
    relativePath: string
    kind: string
    size: number
    sha256: string
  }>
} {
  return JSON.parse(readFileSync(path.join(backupDir, 'manifest.json'), 'utf8'))
}

function makeBackup(fixture: Fixture): { backupDir: string; result: RunResult } {
  const before = listBackups(fixture)
  const result = run(backupScript, [fixture.vaultRoot], { dataRoot: fixture.dataRoot })
  expectSuccess(result)
  const created = listBackups(fixture).filter((dir) => !before.includes(dir))
  expect(created).toHaveLength(1)
  return { backupDir: created[0] as string, result }
}

describe('backup-vault.mjs', () => {
  it('rejects missing, relative or malformed vault arguments without guessing from settings or dataRoot', () => {
    const fixture = makeFixture()
    writeFileSync(
      path.join(fixture.dataRoot, 'settings.json'),
      JSON.stringify({ vaultPath: fixture.vaultRoot }),
      'utf8',
    )

    for (const args of [
      [],
      ['relative-vault'],
      [fixture.vaultRoot, '--legacy'],
      ['--unknown-option'],
    ]) {
      const result = run(backupScript, args, { dataRoot: fixture.dataRoot, cwd: fixture.root })
      expectFailure(result)
      expect(result.stderr).toContain('[backup] 错误')
    }
    expect(existsSync(fixture.backupsRoot)).toBe(false)

    const restoreWithoutArgs = run(restoreScript, [], { cwd: fixture.root })
    expectFailure(restoreWithoutArgs)
    expect(restoreWithoutArgs.stderr).toContain('[restore] 错误')
  })

  it('creates complete, unique snapshots with manifest, vault Research files, legacy Papers and matching hashes', () => {
    const fixture = makeFixture()

    const first = run(backupScript, [fixture.vaultRoot], { dataRoot: fixture.dataRoot })
    expectSuccess(first)
    const firstDir = listBackups(fixture).find((dir) => first.stdout.includes(dir))
    expect(firstDir, first.stdout).toBeDefined()

    const second = run(backupScript, [fixture.vaultRoot], { dataRoot: fixture.dataRoot })
    expectSuccess(second)
    const dirs = listBackups(fixture)
    expect(dirs).toHaveLength(2)
    expect(new Set(dirs).size).toBe(2)
    const secondDir = dirs.find((dir) => second.stdout.includes(dir))
    expect(secondDir, second.stdout).toBeDefined()
    expect(secondDir).not.toBe(firstDir)

    expect(first.stdout).toContain('legacy: copied')
    expect(first.stdout).toContain('校验通过')
    expect(second.stdout).toContain('legacy: copied')

    for (const dir of dirs) {
      expect(path.basename(dir)).toMatch(
        /^research-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}-\d{3}(-\d+)?$/,
      )
      const manifest = readManifest(dir)
      expect(manifest.format).toBe('research-desk-vault-backup')
      expect(manifest.createdAt).toBe(new Date(manifest.createdAt).toISOString())
      expect(manifest.vaultRoot).toBe(path.resolve(fixture.vaultRoot))
      expect(manifest.legacy).toEqual({
        status: 'copied',
        sourceRoot: path.resolve(fixture.legacySource as string),
        relativePath: 'legacy-Papers',
      })

      const byPath = new Map(manifest.entries.map((entry) => [entry.relativePath, entry]))
      expect([...byPath.keys()].sort()).toEqual(
        [
          'Research/.research-desk/backups/research-old/note.md',
          'Research/Papers/note.md',
          'Research/Papers/paper.pdf',
          'Research/empty-file',
          'Research/讲义 with space/第一章.md',
          'legacy-Papers/empty.pdf',
          'legacy-Papers/legacy-note.md',
          'legacy-Papers/nested/legacy-paper.pdf',
          'metadata.json',
        ].sort(),
      )

      for (const entry of manifest.entries) {
        expect(Object.keys(entry).sort()).toEqual([
          'kind',
          'relativePath',
          'sha256',
          'size',
          'sourceRoot',
        ])
        expect(['vault-research', 'legacy-papers', 'metadata']).toContain(entry.kind)
        expect(entry.sha256).toMatch(/^[0-9a-f]{64}$/)
        const copiedPath = path.join(dir, ...entry.relativePath.split('/'))
        const copied = readFileSync(copiedPath)
        expect(copied.length).toBe(entry.size)
        expect(sha256(copied)).toBe(entry.sha256)

        if (entry.kind === 'vault-research') {
          expect(entry.sourceRoot).toBe(path.resolve(fixture.vaultRoot))
          expect(
            copied.equals(
              readFileSync(path.join(fixture.vaultRoot, ...entry.relativePath.split('/'))),
            ),
          ).toBe(true)
        } else if (entry.kind === 'legacy-papers') {
          expect(entry.sourceRoot).toBe(path.resolve(fixture.legacySource as string))
          const sourceRelative = entry.relativePath.slice('legacy-Papers/'.length)
          expect(
            copied.equals(
              readFileSync(path.join(fixture.legacySource as string, ...sourceRelative.split('/'))),
            ),
          ).toBe(true)
        } else {
          expect(entry.relativePath).toBe('metadata.json')
          expect(entry.sourceRoot).toBe(dir)
        }
      }
      expect(
        [...byPath.keys()].some(
          (key) => key.includes('.obsidian') || key.includes('outside-research'),
        ),
      ).toBe(false)

      // Research 全量包含其 .research-desk 下的自动备份；成品字节与源目录一致。
      expect(walkFiles(path.join(dir, 'Research'))).toEqual(walkFiles(fixture.researchSource))
      expect(walkFiles(path.join(dir, 'legacy-Papers'))).toEqual(
        walkFiles(fixture.legacySource as string),
      )
      expect(existsSync(path.join(dir, 'Research', '空目录'))).toBe(true)
      expect(
        readFileSync(path.join(dir, 'metadata.json')).equals(
          readFileSync(path.join(dir, 'metadata.json')),
        ),
      ).toBe(true)
    }
  })

  it('skips a missing legacy Papers directory without failing and records skipped', () => {
    const fixture = makeFixture({ legacy: false })
    const { backupDir, result } = makeBackup(fixture)

    expect(result.stdout).toContain('legacy: skipped')
    const manifest = readManifest(backupDir)
    expect(manifest.legacy).toEqual({ status: 'skipped', sourceRoot: null, relativePath: null })
    expect(manifest.entries.some((entry) => entry.kind === 'legacy-papers')).toBe(false)
    expect(manifest.entries.some((entry) => entry.kind === 'vault-research')).toBe(true)
    expect(existsSync(path.join(backupDir, 'legacy-Papers'))).toBe(false)

    // 显式 --manifest 方式恢复；没有旧库时不应凭空创建 legacy 目录。
    const target = path.join(fixture.root, 'restored without legacy')
    const restored = run(
      restoreScript,
      ['--manifest', path.join(backupDir, 'manifest.json'), target],
      { cwd: fixture.root },
    )
    expectSuccess(restored)
    expect(restored.stdout).toContain(`数据目标: ${path.join(target, 'Research')}`)
    expect(restored.stdout).toContain('legacy 目标: 未创建')
    expect(restored.stdout).toContain('skipped')
    expect(existsSync(path.join(target, 'legacy-Papers'))).toBe(false)
    expect(walkFiles(path.join(target, 'Research'))).toEqual(walkFiles(fixture.researchSource))
  })

  it('honours an explicit --legacy directory outside dataRoot', () => {
    const fixture = makeFixture({ externalLegacy: true })
    const result = run(
      backupScript,
      ['--legacy', fixture.legacySource as string, fixture.vaultRoot],
      {
        dataRoot: fixture.dataRoot,
        cwd: fixture.root,
      },
    )
    expectSuccess(result)
    expect(result.stdout).toContain('legacy: copied')
    const backupDir = listBackups(fixture)[0] as string
    const manifest = readManifest(backupDir)
    expect(manifest.legacy.sourceRoot).toBe(path.resolve(fixture.legacySource as string))
    expect(manifest.entries.filter((entry) => entry.kind === 'legacy-papers')).toHaveLength(3)
    expect(walkFiles(path.join(backupDir, 'legacy-Papers'))).toEqual(
      walkFiles(fixture.legacySource as string),
    )
  })

  it('keeps completed copies, writes no manifest and exits non-zero when a source symlink is encountered mid-snapshot', () => {
    const fixture = makeFixture()
    const outside = path.join(fixture.root, 'outside-vault')
    mkdirSync(outside, { recursive: true })
    writeFileSync(path.join(outside, 'secret.txt'), 'outside content', 'utf8')
    createDirLink(outside, path.join(fixture.researchSource, 'zzzz-linked-dir'))

    const result = run(backupScript, [fixture.vaultRoot], { dataRoot: fixture.dataRoot })
    expectFailure(result)
    expect(result.stderr).toMatch(/符号链接/)
    expect(result.stderr).toContain('保留供排查')

    const dirs = listBackups(fixture)
    expect(dirs).toHaveLength(1)
    const backupDir = dirs[0] as string
    expect(existsSync(path.join(backupDir, 'manifest.json'))).toBe(false)
    // 排序在链接之前的普通文件已经复制完成并保留。
    expect(
      readFileSync(path.join(backupDir, 'Research', 'Papers', 'note.md')).equals(
        readFileSync(path.join(fixture.researchSource, 'Papers', 'note.md')),
      ),
    ).toBe(true)
    expect(existsSync(path.join(backupDir, 'Research', 'zzzz-linked-dir'))).toBe(false)
    expect(existsSync(path.join(backupDir, 'legacy-Papers'))).toBe(false)

    // 不完整目录不会被 restore 当作有效备份。
    const target = path.join(fixture.root, 'restore-from-incomplete')
    const restored = run(restoreScript, [backupDir, target], { cwd: fixture.root })
    expectFailure(restored)
    expect(existsSync(target)).toBe(false)
  })
})

describe('restore-vault-backup.mjs', () => {
  it('restores a backup byte-for-byte to a brand-new target and reports data/legacy targets', () => {
    const fixture = makeFixture()
    const { backupDir } = makeBackup(fixture)
    const originalResearch = walkFiles(fixture.researchSource)
    const originalLegacy = walkFiles(fixture.legacySource as string)

    const target = path.join(fixture.root, '恢复的目标 with space')
    const result = run(restoreScript, [backupDir, target], { cwd: fixture.root })
    expectSuccess(result)
    expect(result.stdout).toContain(`数据目标: ${path.join(target, 'Research')}`)
    expect(result.stdout).toContain(`legacy 目标: ${path.join(target, 'legacy-Papers')}`)
    expect(result.stdout).toContain('逐文件复核')
    expect(walkFiles(path.join(target, 'Research'))).toEqual(originalResearch)
    expect(walkFiles(path.join(target, 'legacy-Papers'))).toEqual(originalLegacy)
    expect(
      readFileSync(path.join(target, 'metadata.json')).equals(
        readFileSync(path.join(backupDir, 'metadata.json')),
      ),
    ).toBe(true)
    expect(walkFiles(fixture.researchSource)).toEqual(originalResearch)
    expect(walkFiles(fixture.legacySource as string)).toEqual(originalLegacy)

    // 直接传入 manifest 文件的形式同样可用，并可恢复到已有的空目录。
    const target2 = path.join(fixture.root, '已有空目标')
    mkdirSync(target2)
    const viaManifestFile = run(restoreScript, [path.join(backupDir, 'manifest.json'), target2], {
      cwd: fixture.root,
    })
    expectSuccess(viaManifestFile)
    expect(walkFiles(path.join(target2, 'Research'))).toEqual(originalResearch)
    expect(walkFiles(path.join(target2, 'legacy-Papers'))).toEqual(originalLegacy)
  })

  it('refuses a non-empty target and repeated restore to the same target without overwriting anything', () => {
    const fixture = makeFixture()
    const { backupDir } = makeBackup(fixture)

    const nonEmpty = path.join(fixture.root, '已有资料')
    mkdirSync(path.join(nonEmpty, 'Research'), { recursive: true })
    writeFileSync(path.join(nonEmpty, 'keep.txt'), 'keep me', 'utf8')
    writeFileSync(path.join(nonEmpty, 'Research', 'existing.md'), 'original content', 'utf8')
    const before = walkFiles(nonEmpty)
    const refused = run(restoreScript, [backupDir, nonEmpty], { cwd: fixture.root })
    expectFailure(refused)
    expect(refused.stderr).toContain('非空')
    expect(walkFiles(nonEmpty)).toEqual(before)
    expect(existsSync(path.join(nonEmpty, 'legacy-Papers'))).toBe(false)
    expect(existsSync(path.join(nonEmpty, 'metadata.json'))).toBe(false)

    // 同一目标恢复成功后再恢复一次：非零且第一次恢复结果完全不变。
    const target = path.join(fixture.root, '全新恢复区')
    expectSuccess(run(restoreScript, [backupDir, target], { cwd: fixture.root }))
    const afterFirst = walkFiles(target)
    const again = run(restoreScript, [backupDir, target], { cwd: fixture.root })
    expectFailure(again)
    expect(again.stderr).toContain('非空')
    expect(walkFiles(target)).toEqual(afterFirst)

    // 已存在但为普通文件的目标也拒绝。
    const fileTarget = path.join(fixture.root, 'not-a-directory.txt')
    writeFileSync(fileTarget, 'do not overwrite me', 'utf8')
    const refusedFile = run(restoreScript, [backupDir, fileTarget], { cwd: fixture.root })
    expectFailure(refusedFile)
    expect(readFileSync(fileTarget, 'utf8')).toBe('do not overwrite me')
  })

  it('rejects a tampered backup payload and tampered backup metadata before creating the target', () => {
    const fixture = makeFixture()
    const { backupDir } = makeBackup(fixture)

    // 同大小改一个字节：必须由 SHA-256 发现，而不是只看文件大小。
    const payload = path.join(backupDir, 'Research', 'Papers', 'paper.pdf')
    const original = readFileSync(payload)
    const tampered = Buffer.from(original)
    tampered.writeUInt8((tampered[0] ?? 0) ^ 0xff, 0)
    writeFileSync(payload, tampered)
    expect(tampered.length).toBe(original.length)

    const target = path.join(fixture.root, 'tampered-payload-target')
    const result = run(restoreScript, [backupDir, target], { cwd: fixture.root })
    expectFailure(result)
    expect(result.stderr).toContain('备份文件校验失败')
    expect(result.stderr).toContain('Research/Papers/paper.pdf')
    expect(existsSync(target)).toBe(false)

    // 还原文件内容，改为篡改 metadata.json（同为清单内的文件）。
    writeFileSync(payload, original)
    const metadataPath = path.join(backupDir, 'metadata.json')
    const metadata = readFileSync(metadataPath)
    const metadataTampered = Buffer.from(metadata)
    const metadataIndex = metadataTampered.length - 2
    metadataTampered.writeUInt8((metadataTampered[metadataIndex] ?? 0) ^ 0x01, metadataIndex)
    writeFileSync(metadataPath, metadataTampered)
    const metadataTarget = path.join(fixture.root, 'tampered-metadata-target')
    const metadataResult = run(restoreScript, [backupDir, metadataTarget], { cwd: fixture.root })
    expectFailure(metadataResult)
    expect(metadataResult.stderr).toContain('metadata.json')
    expect(existsSync(metadataTarget)).toBe(false)
  })

  it('rejects tampered manifest hash/size/legacy fields or unparsable JSON before creating the target', () => {
    const fixture = makeFixture()
    const { backupDir } = makeBackup(fixture)
    const manifestPath = path.join(backupDir, 'manifest.json')
    const original = readManifest(backupDir)

    const cases: Array<{
      name: string
      mutate: (manifest: typeof original) => void
      pattern: RegExp
    }> = [
      {
        name: 'sha256',
        mutate: (manifest) => {
          const entry = manifest.entries.find((candidate) => candidate.kind === 'vault-research')
          if (entry === undefined) throw new Error('missing vault entry')
          entry.sha256 = entry.sha256.startsWith('0')
            ? `1${entry.sha256.slice(1)}`
            : `0${entry.sha256.slice(1)}`
        },
        pattern: /校验失败/,
      },
      {
        name: 'size',
        mutate: (manifest) => {
          const entry = manifest.entries.find((candidate) => candidate.kind === 'legacy-papers')
          if (entry === undefined) throw new Error('missing legacy entry')
          entry.size += 1
        },
        pattern: /校验失败/,
      },
      {
        name: 'legacy metadata',
        mutate: (manifest) => {
          manifest.legacy = { status: 'skipped', sourceRoot: null, relativePath: null }
        },
        pattern: /legacy-papers|legacy\.status/,
      },
    ]

    for (const testCase of cases) {
      const manifest = structuredClone(original)
      testCase.mutate(manifest)
      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
      const target = path.join(
        fixture.root,
        `manifest-tamper-${testCase.name.replace(/\s+/g, '-')}`,
      )
      const result = run(restoreScript, [backupDir, target], { cwd: fixture.root })
      expectFailure(result)
      expect(result.stderr, describeFailure(result)).toMatch(testCase.pattern)
      expect(existsSync(target), `target must stay absent for ${testCase.name}`).toBe(false)
    }

    writeFileSync(manifestPath, '{ this is not json', 'utf8')
    const invalidJsonTarget = path.join(fixture.root, 'manifest-invalid-json')
    const invalidJson = run(restoreScript, [backupDir, invalidJsonTarget], { cwd: fixture.root })
    expectFailure(invalidJson)
    expect(invalidJson.stderr).toContain('不是有效的 JSON')
    expect(existsSync(invalidJsonTarget)).toBe(false)

    // 原始清单可正常恢复，说明上面的拒绝不是临时环境问题。
    writeFileSync(manifestPath, `${JSON.stringify(original, null, 2)}\n`, 'utf8')
    const goodTarget = path.join(fixture.root, 'manifest-restored-ok')
    expectSuccess(run(restoreScript, [backupDir, goodTarget], { cwd: fixture.root }))
  })

  it('rejects path-traversal and non-canonical relativePath entries in the manifest', () => {
    const fixture = makeFixture()
    const { backupDir } = makeBackup(fixture)
    const manifestPath = path.join(backupDir, 'manifest.json')
    const original = readManifest(backupDir)

    const malicious: Array<{ kind: string; bad: string }> = [
      { kind: 'vault-research', bad: 'Research/../../escape.txt' },
      { kind: 'vault-research', bad: '../../escape.txt' },
      { kind: 'vault-research', bad: 'Research/../legacy-Papers/evil.pdf' },
      { kind: 'vault-research', bad: 'Research/a/../../../escape.txt' },
      { kind: 'vault-research', bad: '/Research/absolute.txt' },
      { kind: 'vault-research', bad: 'C:/Research/absolute.txt' },
      { kind: 'vault-research', bad: 'Research/..\\..\\escape.txt' },
      { kind: 'vault-research', bad: 'Research/./dots.md' },
      { kind: 'vault-research', bad: 'Research//double.md' },
      { kind: 'vault-research', bad: 'Research/C:/ads.txt' },
      { kind: 'vault-research', bad: 'manifest.json' },
      { kind: 'legacy-papers', bad: 'legacy-Papers/../../escape.txt' },
      { kind: 'metadata', bad: '../metadata.json' },
    ]

    for (const [index, testCase] of malicious.entries()) {
      const manifest = structuredClone(original)
      const entry = manifest.entries.find((candidate) => candidate.kind === testCase.kind)
      if (entry === undefined) throw new Error(`missing ${testCase.kind} entry`)
      entry.relativePath = testCase.bad
      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
      const target = path.join(fixture.root, `traversal-target-${index}`)
      const result = run(restoreScript, [backupDir, target], { cwd: fixture.root })
      expectFailure(result)
      expect(result.stderr, `${testCase.bad}\n${describeFailure(result)}`).toContain('relativePath')
      expect(existsSync(target), `target must not be created for ${testCase.bad}`).toBe(false)
    }
    expect(existsSync(path.join(fixture.root, 'escape.txt'))).toBe(false)
    expect(existsSync(path.join(fixture.root, 'evil.pdf'))).toBe(false)
  })

  it('rejects symlinked paths inside a backup even when the linked bytes match the manifest hashes', () => {
    const fixture = makeFixture()
    const { backupDir } = makeBackup(fixture)
    const papersDir = path.join(backupDir, 'Research', 'Papers')
    const outside = path.join(fixture.root, 'outside-papers')
    cpSync(papersDir, outside, { recursive: true })
    rmSync(papersDir, { recursive: true, force: true })
    createDirLink(outside, papersDir)
    expect(lstatSync(papersDir).isSymbolicLink()).toBe(true)

    const target = path.join(fixture.root, 'symlink-target')
    const result = run(restoreScript, [backupDir, target], { cwd: fixture.root })
    expectFailure(result)
    expect(result.stderr).toMatch(/符号链接/)
    expect(existsSync(target)).toBe(false)
    expect(existsSync(path.join(outside, 'note.md'))).toBe(true)
  })
})
