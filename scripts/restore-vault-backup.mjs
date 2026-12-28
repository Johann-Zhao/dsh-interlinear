#!/usr/bin/env node
/**
 * 从 backup-vault.mjs 生成的快照恢复到调用者指定的新目录或空目录（docs/22 §6.2）。
 *
 * 用法：
 *   node scripts/restore-vault-backup.mjs <备份目录> <新的或空的目标目录>
 *   node scripts/restore-vault-backup.mjs <manifest.json 文件> <新的或空的目标目录>
 *   node scripts/restore-vault-backup.mjs --manifest <manifest.json> <新的或空的目标目录>
 *   node scripts/restore-vault-backup.mjs --manifest <manifest.json> --target <新的或空的目标目录>
 *
 * 安全契约：
 * - 必须显式给出 manifest（或包含 manifest.json 的备份目录）以及目标目录；没有任何默认路径。
 * - 只恢复到不存在的新目录或已经存在的空目录。目标非空、目标是符号链接/文件、或目标与备份目录/
 *   原 vault（含旧库来源）重叠时一律非零退出，绝不就地覆盖现有 vault。
 * - 恢复前先按 manifest 完整预检：schema、createdAt/vaultRoot、每个条目的 relativePath 与 kind 前缀、
 *   大小、SHA-256，以及路径上是否存在符号链接（逐段 lstat + realpath 必须仍在备份根内）。
 *   manifest 的 relativePath 只能位于 Research/、legacy-Papers/ 或恰为 metadata.json；
 *   绝对路径、盘符、反斜杠、空段、'.'、'..'、NUL/控制字符等路径穿越一律拒绝。
 * - 预检全部通过后才创建/写入目标；复制使用 COPYFILE_EXCL，完成后逐文件再次流式复核目标和大小。
 *   预检失败不会创建目标；写入阶段失败会非零退出并保留已完成文件供排查，不删除任何已有数据。
 * - 成功时输出“数据目标”（<目标>/Research）与“legacy 目标”（<目标>/legacy-Papers；备份标记 skipped 则注明未创建）。
 *
 * 仅使用 Node >= 22 内置模块，无第三方依赖，输出 UTF-8。
 */
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  createReadStream,
  constants as fsConstants,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs'
import path from 'node:path'

const FORMAT = 'research-desk-vault-backup'
const FORMAT_VERSION = 1
const RESEARCH_DIR = 'Research'
const LEGACY_DIR = 'legacy-Papers'
const METADATA_FILE = 'metadata.json'
const MANIFEST_FILE = 'manifest.json'
const KINDS = ['vault-research', 'legacy-papers', 'metadata']

let activeTarget
let touchedTarget = false

class RestoreError extends Error {}

function usage() {
  return [
    '用法:',
    '  node scripts/restore-vault-backup.mjs <备份目录> <新的或空的目标目录>',
    '  node scripts/restore-vault-backup.mjs <manifest.json 文件> <新的或空的目标目录>',
    '  node scripts/restore-vault-backup.mjs --manifest <manifest.json> --target <新的或空的目标目录>',
    '',
    '说明:',
    '  必须显式给出 manifest（或包含 manifest.json 的备份目录）以及新/空目标目录。',
    '  恢复前校验所有条目大小与 SHA-256、拒绝路径穿越和符号链接；目标非空时拒绝覆盖。',
    '  成功后将 Research 恢复到 <目标>/Research，旧库恢复到 <目标>/legacy-Papers，并在目标根写入 metadata.json。',
  ].join('\n')
}

function parseArgs(argv) {
  let manifestArg
  let targetFlag
  let help = false
  const positionals = []

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') {
      help = true
      continue
    }
    if (arg === '--manifest' || arg === '--target') {
      const value = argv[index + 1]
      if (value === undefined || value === '') throw new RestoreError(`${arg} 缺少路径参数`)
      if (arg === '--manifest') {
        if (manifestArg !== undefined) throw new RestoreError('--manifest 只能指定一次')
        manifestArg = value
      } else {
        if (targetFlag !== undefined) throw new RestoreError('--target 只能指定一次')
        targetFlag = value
      }
      index += 1
      continue
    }
    if (arg.startsWith('--manifest=') || arg.startsWith('--target=')) {
      const isManifest = arg.startsWith('--manifest=')
      const value = arg.slice(arg.indexOf('=') + 1)
      if (value === '')
        throw new RestoreError(`${isManifest ? '--manifest' : '--target'} 缺少路径参数`)
      if (isManifest) {
        if (manifestArg !== undefined) throw new RestoreError('--manifest 只能指定一次')
        manifestArg = value
      } else {
        if (targetFlag !== undefined) throw new RestoreError('--target 只能指定一次')
        targetFlag = value
      }
      continue
    }
    if (arg.startsWith('-')) throw new RestoreError(`未知选项：${arg}`)
    positionals.push(arg)
  }

  if (help) return { help: true }
  if (positionals.some((value) => value === '')) throw new RestoreError('路径参数不能为空')

  let sourceArg
  let targetArg
  if (manifestArg !== undefined) {
    if (targetFlag !== undefined) {
      if (positionals.length !== 0)
        throw new RestoreError('使用 --manifest 和 --target 时不能再附加位置参数')
      targetArg = targetFlag
    } else {
      if (positionals.length !== 1)
        throw new RestoreError('缺少目标目录：--manifest <manifest.json> <新的或空的目标目录>')
      targetArg = positionals[0]
    }
  } else if (targetFlag !== undefined) {
    if (positionals.length !== 1)
      throw new RestoreError(
        '缺少备份目录或 manifest：<备份目录|manifest.json> --target <新的或空的目标目录>',
      )
    sourceArg = positionals[0]
    targetArg = targetFlag
  } else {
    if (positionals.length !== 2) {
      throw new RestoreError(
        '参数不完整：需要 <备份目录> <新的或空的目标目录>，或 --manifest <manifest.json> <目标目录>',
      )
    }
    sourceArg = positionals[0]
    targetArg = positionals[1]
  }
  if (sourceArg !== undefined && sourceArg === '') throw new RestoreError('缺少备份目录或 manifest')
  if (targetArg === undefined || targetArg === '') throw new RestoreError('缺少目标目录')
  return { help: false, manifestArg, sourceArg, targetArg }
}

function isPathInsideOrEqual(parent, child) {
  const relative = path.relative(parent, child)
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  )
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function decodeUtf8(bytes, label) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '')
  } catch {
    throw new RestoreError(`${label} 不是有效的 UTF-8 文本`)
  }
}

async function hashFile(filePath) {
  const hash = createHash('sha256')
  let size = 0
  for await (const chunk of createReadStream(filePath)) {
    size += chunk.length
    hash.update(chunk)
  }
  return { size, sha256: hash.digest('hex') }
}

/**
 * relativePath 是备份集根目录下的 POSIX 风格相对路径，也是恢复时唯一的目标相对路径。
 * 只接受本格式明确占用的三类路径，任何歧义/规范化后变化/跨平台危险写法都拒绝。
 */
function validateRelativePath(kind, relativePath, where) {
  const reject = (reason) => {
    throw new RestoreError(
      `manifest 无效: ${where}.relativePath 非法（${reason}）：${JSON.stringify(relativePath)}`,
    )
  }
  if (typeof relativePath !== 'string' || relativePath.length === 0) reject('必须是非空字符串')
  if (relativePath.includes('\0')) reject('包含 NUL')
  if (relativePath.includes('\\')) reject('不能包含反斜杠，必须使用 / 分隔')
  // biome-ignore lint/suspicious/noControlCharactersInRegex: reject control characters in untrusted relative paths
  if (/[\u0000-\u001f\u007f]/.test(relativePath)) reject('包含控制字符')
  if (
    path.posix.isAbsolute(relativePath) ||
    path.win32.isAbsolute(relativePath) ||
    /^[A-Za-z]:/.test(relativePath)
  ) {
    reject('不能是绝对路径、UNC 路径或带盘符')
  }
  const segments = relativePath.split('/')
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    reject('包含空段、. 或 ..')
  }
  if (segments.some((segment) => segment.includes(':'))) reject('包含冒号')
  if (path.posix.normalize(relativePath) !== relativePath) reject('不是规范化的相对路径')

  if (kind === 'metadata') {
    if (relativePath !== METADATA_FILE) reject(`metadata 条目只能是 ${METADATA_FILE}`)
    return
  }
  const prefix = kind === 'vault-research' ? RESEARCH_DIR : LEGACY_DIR
  if (!relativePath.startsWith(`${prefix}/`)) reject(`${kind} 条目必须位于 ${prefix}/ 下`)
  if (
    segments.length < 2 ||
    segments[0] !== prefix ||
    segments.slice(1).every((segment) => segment.length === 0)
  ) {
    reject(`${kind} 条目缺少 ${prefix}/ 下的文件名`)
  }
}

function validateEntryRelativePath(kind, relativePath, where) {
  validateRelativePath(kind, relativePath, where)
}

function invalidManifest(message) {
  throw new RestoreError(`manifest 无效: ${message}`)
}

function validateManifest(manifest) {
  if (!isPlainObject(manifest)) invalidManifest('根必须是 JSON 对象')
  if (manifest.format !== FORMAT) invalidManifest(`format 必须是 "${FORMAT}"`)
  if (manifest.formatVersion !== FORMAT_VERSION)
    invalidManifest(`不支持的 formatVersion：${JSON.stringify(manifest.formatVersion)}`)
  if (
    typeof manifest.createdAt !== 'string' ||
    manifest.createdAt.length === 0 ||
    Number.isNaN(Date.parse(manifest.createdAt))
  ) {
    invalidManifest('createdAt 必须是有效的时间字符串')
  }
  if (typeof manifest.vaultRoot !== 'string' || manifest.vaultRoot.length === 0)
    invalidManifest('vaultRoot 必须是非空字符串')
  if (!Array.isArray(manifest.entries)) invalidManifest('entries 必须是数组')

  const legacy = manifest.legacy
  if (!isPlainObject(legacy)) invalidManifest('legacy 必须是对象')
  if (legacy.status !== 'copied' && legacy.status !== 'skipped')
    invalidManifest('legacy.status 只能是 copied 或 skipped')
  if (legacy.status === 'copied') {
    if (typeof legacy.sourceRoot !== 'string' || legacy.sourceRoot.length === 0) {
      invalidManifest('legacy.status 为 copied 时 legacy.sourceRoot 必须是非空字符串')
    }
    if (legacy.relativePath !== LEGACY_DIR)
      invalidManifest(`legacy.relativePath 必须是 "${LEGACY_DIR}"`)
  } else {
    if (legacy.sourceRoot !== null || legacy.relativePath !== null) {
      invalidManifest(
        'legacy.status 为 skipped 时 legacy.sourceRoot 与 legacy.relativePath 必须为 null',
      )
    }
  }

  const seenKeys = new Map()
  let metadataCount = 0
  let legacyEntryCount = 0
  for (let index = 0; index < manifest.entries.length; index += 1) {
    const entry = manifest.entries[index]
    const where = `entries[${index}]`
    if (!isPlainObject(entry)) invalidManifest(`${where} 必须是对象`)
    if (typeof entry.sourceRoot !== 'string' || entry.sourceRoot.length === 0) {
      invalidManifest(`${where}.sourceRoot 必须是非空字符串`)
    }
    if (!KINDS.includes(entry.kind))
      invalidManifest(`${where}.kind 非法：${JSON.stringify(entry.kind)}`)
    validateEntryRelativePath(entry.kind, entry.relativePath, where)
    if (typeof entry.size !== 'number' || !Number.isSafeInteger(entry.size) || entry.size < 0) {
      invalidManifest(`${where}.size 必须是非负安全整数`)
    }
    if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
      invalidManifest(`${where}.sha256 必须是 64 位小写十六进制字符串`)
    }
    const key = entry.relativePath.toLowerCase()
    if (seenKeys.has(key)) {
      invalidManifest(`${where}.relativePath 重复（大小写不敏感）：${entry.relativePath}`)
    }
    seenKeys.set(key, entry.relativePath)
    if (entry.kind === 'metadata') metadataCount += 1
    if (entry.kind === 'legacy-papers') legacyEntryCount += 1
  }
  if (metadataCount !== 1)
    invalidManifest(`必须且只能包含一个 kind 为 metadata、relativePath 为 ${METADATA_FILE} 的条目`)
  if (legacy.status === 'skipped' && legacyEntryCount > 0) {
    invalidManifest('legacy.status 为 skipped 但存在 legacy-papers 条目')
  }
  for (const [key, original] of seenKeys) {
    const parts = key.split('/')
    for (let length = 1; length < parts.length; length += 1) {
      const ancestor = parts.slice(0, length).join('/')
      if (seenKeys.has(ancestor)) {
        invalidManifest(
          `relativePath 冲突：${seenKeys.get(ancestor)} 同时作为文件和目录（${original}）`,
        )
      }
    }
  }
}

function readAndValidateManifest(manifestPath) {
  let stats
  try {
    stats = lstatSync(manifestPath)
  } catch (error) {
    throw new RestoreError(
      `找不到 manifest：${manifestPath}（${error instanceof Error ? error.message : String(error)}）`,
    )
  }
  if (stats.isSymbolicLink()) throw new RestoreError(`manifest 不能是符号链接：${manifestPath}`)
  if (!stats.isFile()) throw new RestoreError(`manifest 不是普通文件：${manifestPath}`)
  let raw
  try {
    raw = readFileSync(manifestPath)
  } catch (error) {
    throw new RestoreError(
      `无法读取 manifest：${manifestPath}（${error instanceof Error ? error.message : String(error)}）`,
    )
  }
  let parsed
  try {
    parsed = JSON.parse(decodeUtf8(raw, 'manifest.json'))
  } catch (error) {
    if (error instanceof RestoreError) throw error
    throw new RestoreError('manifest.json 不是有效的 JSON，拒绝恢复')
  }
  validateManifest(parsed)
  return parsed
}

function locateBackup(args) {
  if (args.manifestArg !== undefined) {
    const manifestPath = path.resolve(args.manifestArg)
    return { manifestPath, backupDir: path.dirname(manifestPath) }
  }

  const sourcePath = path.resolve(args.sourceArg)
  let stats
  try {
    stats = lstatSync(sourcePath)
  } catch (error) {
    throw new RestoreError(
      `备份目录或 manifest 不存在：${sourcePath}（${error instanceof Error ? error.message : String(error)}）`,
    )
  }
  if (stats.isSymbolicLink()) {
    // 允许调用者显式传入指向备份目录的链接；指向文件的链接仍按 manifest 规则在读取时拒绝。
    let targetStats
    try {
      targetStats = statSync(sourcePath)
    } catch {
      throw new RestoreError(`备份目录或 manifest 链接无效：${sourcePath}`)
    }
    if (targetStats.isFile()) throw new RestoreError(`manifest 不能是符号链接：${sourcePath}`)
    if (!targetStats.isDirectory())
      throw new RestoreError(`既不是备份目录也不是 manifest 文件：${sourcePath}`)
    return { manifestPath: path.join(sourcePath, MANIFEST_FILE), backupDir: sourcePath }
  }
  if (stats.isDirectory()) {
    return { manifestPath: path.join(sourcePath, MANIFEST_FILE), backupDir: sourcePath }
  }
  if (stats.isFile()) {
    return { manifestPath: sourcePath, backupDir: path.dirname(sourcePath) }
  }
  throw new RestoreError(`既不是备份目录也不是 manifest 文件：${sourcePath}`)
}

/**
 * 逐段 lstat：任何一段（含最终文件）是符号链接都拒绝；最后一段必须是普通文件。
 * 再用 realpath 确认解析后的真实路径仍然位于备份根的真实路径内（防 Windows junction 等重解析点逃逸）。
 */
function inspectBackupEntryPath(backupDir, backupRealRoot, entry, index) {
  const segments = entry.relativePath.split('/')
  let current = backupDir
  for (let part = 0; part < segments.length; part += 1) {
    current = path.join(current, segments[part])
    let stats
    try {
      stats = lstatSync(current)
    } catch (error) {
      throw new RestoreError(
        `备份条目缺失或不可访问：entries[${index}] ${entry.relativePath}（${error instanceof Error ? error.message : String(error)}）`,
      )
    }
    if (stats.isSymbolicLink()) {
      throw new RestoreError(
        `拒绝符号链接条目或符号链接路径：entries[${index}] ${entry.relativePath}`,
      )
    }
    if (part < segments.length - 1) {
      if (!stats.isDirectory())
        throw new RestoreError(`备份条目路径的中间段不是目录：${entry.relativePath}`)
    } else if (!stats.isFile()) {
      throw new RestoreError(`备份条目不是普通文件：${entry.relativePath}`)
    }
  }
  let realPath
  try {
    realPath = realpathSync.native(current)
  } catch (error) {
    throw new RestoreError(
      `无法解析备份条目真实路径：${entry.relativePath}（${error instanceof Error ? error.message : String(error)}）`,
    )
  }
  if (!isPathInsideOrEqual(backupRealRoot, realPath) || realPath === backupRealRoot) {
    throw new RestoreError(`备份条目真实路径越出备份根目录，拒绝恢复：${entry.relativePath}`)
  }
  return current
}

function verifyMetadataAgreesWithManifest(metadataPlan, manifest) {
  let document
  try {
    document = JSON.parse(decodeUtf8(readFileSync(metadataPlan.backupPath), METADATA_FILE))
  } catch (error) {
    if (error instanceof RestoreError) throw error
    throw new RestoreError('metadata.json 不是有效的 JSON，拒绝恢复')
  }
  if (
    !isPlainObject(document) ||
    document.format !== FORMAT ||
    document.formatVersion !== FORMAT_VERSION
  ) {
    throw new RestoreError('metadata.json 的格式标识与版本不受支持')
  }
  if (document.createdAt !== manifest.createdAt || document.vaultRoot !== manifest.vaultRoot) {
    throw new RestoreError(
      'manifest 与 metadata.json 不一致（createdAt/vaultRoot），manifest 可能被改写',
    )
  }
  const left = document.legacy
  const right = manifest.legacy
  if (
    !isPlainObject(left) ||
    left.status !== right.status ||
    left.sourceRoot !== right.sourceRoot ||
    left.relativePath !== right.relativePath
  ) {
    throw new RestoreError('manifest 与 metadata.json 不一致（legacy），manifest 可能被改写')
  }
  const layout = document.layout
  if (
    !isPlainObject(layout) ||
    layout.vaultResearch !== RESEARCH_DIR ||
    layout.legacyPapers !== LEGACY_DIR ||
    layout.metadata !== METADATA_FILE
  ) {
    throw new RestoreError('metadata.json 的布局信息不受支持')
  }
}

function countByKind(entries) {
  const counts = { 'vault-research': 0, 'legacy-papers': 0, metadata: 0 }
  for (const entry of entries) counts[entry.kind] += 1
  return counts
}

async function run() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    console.log(usage())
    return
  }

  const { manifestPath, backupDir } = locateBackup(args)
  let backupStats
  try {
    backupStats = statSync(backupDir)
  } catch (error) {
    throw new RestoreError(
      `无法访问备份目录：${backupDir}（${error instanceof Error ? error.message : String(error)}）`,
    )
  }
  if (!backupStats.isDirectory()) throw new RestoreError(`备份根路径不是目录：${backupDir}`)
  let backupRealRoot
  try {
    backupRealRoot = realpathSync.native(backupDir)
  } catch (error) {
    throw new RestoreError(
      `无法解析备份根目录：${backupDir}（${error instanceof Error ? error.message : String(error)}）`,
    )
  }

  const manifest = readAndValidateManifest(manifestPath)
  const targetAbs = path.resolve(args.targetArg)
  activeTarget = targetAbs

  // 1. 目标只允许不存在或是空目录。此阶段只读，不创建、不写入。
  let targetStat
  try {
    targetStat = lstatSync(targetAbs)
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      targetStat = undefined
    } else {
      throw new RestoreError(
        `无法检查目标目录：${targetAbs}（${error instanceof Error ? error.message : String(error)}）`,
      )
    }
  }
  let targetExists = false
  if (targetStat !== undefined) {
    if (targetStat.isSymbolicLink())
      throw new RestoreError(`目标目录不能是符号链接，拒绝恢复：${targetAbs}`)
    if (!targetStat.isDirectory())
      throw new RestoreError(`目标路径已存在但不是目录，拒绝覆盖：${targetAbs}`)
    let existing
    try {
      existing = readdirSync(targetAbs)
    } catch (error) {
      throw new RestoreError(
        `无法读取目标目录：${targetAbs}（${error instanceof Error ? error.message : String(error)}）`,
      )
    }
    if (existing.length > 0) {
      throw new RestoreError(`目标目录非空，拒绝覆盖：${targetAbs}（请指定全新的目录或空目录）`)
    }
    targetExists = true
  }

  // 2. 目标不得与备份目录重叠，也不得位于 manifest 记录的原 vault/旧库来源内。
  if (isPathInsideOrEqual(backupDir, targetAbs) || isPathInsideOrEqual(targetAbs, backupDir)) {
    throw new RestoreError(
      `目标目录不能与备份目录重叠：${targetAbs}（备份只读，请另选新的或空目录）`,
    )
  }
  const protectedRoots = [
    manifest.vaultRoot,
    manifest.legacy.status === 'copied' ? manifest.legacy.sourceRoot : null,
  ]
  for (const root of protectedRoots) {
    if (typeof root !== 'string' || root.length === 0) continue
    if (!path.isAbsolute(root)) continue
    const rootAbs = path.resolve(root)
    if (isPathInsideOrEqual(rootAbs, targetAbs)) {
      throw new RestoreError(
        `拒绝恢复到原数据目录（含子目录）：${targetAbs} 位于 ${rootAbs} 内；请指定全新的空目录，绝不就地覆盖现有 vault`,
      )
    }
  }

  // 3. 完整预检：路径、符号链接、真实路径边界、大小、SHA-256。全部在写目标之前完成。
  const plans = []
  for (let index = 0; index < manifest.entries.length; index += 1) {
    const entry = manifest.entries[index]
    const backupPath = inspectBackupEntryPath(backupDir, backupRealRoot, entry, index)
    let actual
    try {
      actual = await hashFile(backupPath)
    } catch (error) {
      throw new RestoreError(
        `读取备份文件失败：${entry.relativePath}（${error instanceof Error ? error.message : String(error)}）`,
      )
    }
    if (actual.size !== entry.size || actual.sha256 !== entry.sha256) {
      throw new RestoreError(
        `备份文件校验失败（大小或 SHA-256 不一致）：${entry.relativePath}（manifest: ${entry.size} 字节 / ${entry.sha256}；实际: ${actual.size} 字节 / ${actual.sha256}）`,
      )
    }
    plans.push({ ...entry, backupPath })
  }
  const metadataPlan = plans.find((plan) => plan.kind === 'metadata')
  verifyMetadataAgreesWithManifest(metadataPlan, manifest)

  // 4. 预检全部通过后才创建/占位目标，并再次确认仍为空目录（缩小检查与写入之间的竞态窗口）。
  if (targetExists) {
    let again
    try {
      again = lstatSync(targetAbs)
    } catch (error) {
      throw new RestoreError(
        `目标目录在恢复前不可访问：${targetAbs}（${error instanceof Error ? error.message : String(error)}）`,
      )
    }
    if (again.isSymbolicLink() || !again.isDirectory())
      throw new RestoreError(`目标路径已不再是普通目录，拒绝恢复：${targetAbs}`)
    if (readdirSync(targetAbs).length !== 0)
      throw new RestoreError(`目标目录在恢复开始前不再为空，拒绝覆盖：${targetAbs}`)
  } else {
    try {
      mkdirSync(targetAbs, { recursive: true })
    } catch (error) {
      throw new RestoreError(
        `无法创建目标目录：${targetAbs}（${error instanceof Error ? error.message : String(error)}）`,
      )
    }
    const created = lstatSync(targetAbs)
    if (created.isSymbolicLink() || !created.isDirectory())
      throw new RestoreError(`无法创建普通目标目录：${targetAbs}`)
    if (readdirSync(targetAbs).length !== 0)
      throw new RestoreError(`目标目录在恢复开始前不再为空，拒绝覆盖：${targetAbs}`)
  }

  touchedTarget = true
  try {
    mkdirSync(path.join(targetAbs, RESEARCH_DIR), { recursive: true })
    if (manifest.legacy.status === 'copied')
      mkdirSync(path.join(targetAbs, LEGACY_DIR), { recursive: true })
  } catch (error) {
    throw new RestoreError(
      `创建目标子目录失败：${error instanceof Error ? error.message : String(error)}`,
    )
  }

  // 5. 逐文件独占复制，不覆盖任何已存在路径。
  for (const plan of plans) {
    const destinationPath = path.join(targetAbs, ...plan.relativePath.split('/'))
    try {
      mkdirSync(path.dirname(destinationPath), { recursive: true })
      copyFileSync(plan.backupPath, destinationPath, fsConstants.COPYFILE_EXCL)
    } catch (error) {
      if (error && error.code === 'EEXIST') {
        throw new RestoreError(`目标路径冲突，拒绝覆盖：${plan.relativePath}`)
      }
      throw new RestoreError(
        `恢复文件失败：${plan.relativePath}（${error instanceof Error ? error.message : String(error)}）`,
      )
    }
  }

  // 6. 恢复后逐文件流式复核目标文件的大小与 SHA-256（且必须是普通文件，不是链接）。
  for (const plan of plans) {
    const destinationPath = path.join(targetAbs, ...plan.relativePath.split('/'))
    let stats
    try {
      stats = lstatSync(destinationPath)
    } catch {
      throw new RestoreError(`恢复后复核失败，找不到目标文件：${plan.relativePath}`)
    }
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new RestoreError(`恢复后复核失败，目标不是普通文件：${plan.relativePath}`)
    }
    let actual
    try {
      actual = await hashFile(destinationPath)
    } catch (error) {
      throw new RestoreError(
        `恢复后复核读取失败：${plan.relativePath}（${error instanceof Error ? error.message : String(error)}）`,
      )
    }
    if (actual.size !== plan.size || actual.sha256 !== plan.sha256) {
      throw new RestoreError(`恢复后复核失败（大小或 SHA-256 不一致）：${plan.relativePath}`)
    }
  }

  const counts = countByKind(plans)
  const totalBytes = plans.reduce((sum, plan) => sum + plan.size, 0)
  const dataTarget = path.join(targetAbs, RESEARCH_DIR)
  const legacyTarget = path.join(targetAbs, LEGACY_DIR)
  console.log(`[restore] manifest: ${manifestPath}`)
  console.log(
    `[restore] 已校验备份: ${plans.length} 个文件（vault-research ${counts['vault-research']}，legacy-papers ${counts['legacy-papers']}，metadata ${counts.metadata}，共 ${totalBytes} 字节）`,
  )
  console.log(`[restore] 已恢复并逐文件复核: ${plans.length} 个文件（大小与 SHA-256 均一致）`)
  console.log(`[restore] 数据目标: ${dataTarget}`)
  if (manifest.legacy.status === 'copied') {
    console.log(`[restore] legacy 目标: ${legacyTarget}`)
  } else {
    console.log(`[restore] legacy 目标: 未创建（备份 legacy 状态为 skipped，无旧库数据）`)
  }
  console.log(`[restore] 目标: ${targetAbs}`)
}

try {
  await run()
} catch (error) {
  console.error(`[restore] 错误: ${error instanceof Error ? error.message : String(error)}`)
  if (touchedTarget && activeTarget !== undefined) {
    console.error(
      `[restore] 未完成；已写入目标的内容保留供排查，未删除任何已有数据: ${activeTarget}`,
    )
  }
  process.exitCode = 1
}
