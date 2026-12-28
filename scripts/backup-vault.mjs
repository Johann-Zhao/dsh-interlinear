#!/usr/bin/env node
/**
 * 手动制作可恢复的 Obsidian vault 快照（docs/22 §6.2；M6/T6.2）。
 *
 * 用法：
 *   node scripts/backup-vault.mjs "<当前 vault 根目录的绝对路径>" [--legacy "<旧 Papers 目录>"]
 *   node scripts/backup-vault.mjs --legacy "<旧 Papers 目录>" "<当前 vault 根目录的绝对路径>"
 *
 * 契约：
 * - vault 必须由调用者显式传入绝对路径。不读取 settings.json，不猜测个人库位置；缺参数直接报错退出。
 * - 备份集写入 <dataRoot>/backups/research-<UTC 时间戳>/，每次都用原子 mkdir 分配唯一目录，
 *   已存在的目录不会被复用或覆盖。dataRoot 取 RESEARCH_DESK_DATA_ROOT，未设置时为
 *   ~/Documents/ResearchDesk。
 * - 完整复制 <vault>/Research/ 到备份集的 Research/（包含 .research-desk 下的缓存和自动备份）。
 * - 旧库：显式 --legacy 必须存在；否则探测 <dataRoot>/Papers（即 RESEARCH_DESK_DATA_ROOT/Papers）。
 *   存在则复制到备份集的 legacy-Papers/；不存在不算错误，manifest 与输出注明 skipped。
 * - manifest.json 的 entries 每项为
 *   { sourceRoot, relativePath, kind: 'vault-research' | 'legacy-papers' | 'metadata', size, sha256 }。
 *   relativePath 始终相对备份集根目录（POSIX 分隔符，如 Research/Papers/a.md、legacy-Papers/x.pdf），
 *   是 restore 定位与恢复文件的唯一路径依据；sourceRoot 记录该类内容的来源目录。
 *   manifest.json 自身是校验清单，不能包含对自己的哈希；其余所有文件（含 metadata.json）都在 entries 中。
 * - 每个文件流式计算 SHA-256：先读源文件，再独占复制，再流式读取副本按大小与 SHA-256 核对。
 *   源中的符号链接、非普通文件或不安全文件名一律拒绝，不跟随、不复制。
 * - 任何失败都会以非零状态退出，并保留已创建/已复制的文件供排查；只有全部成功后才写 manifest.json。
 *   未生成 manifest.json 的不完整目录不是有效备份，restore 不会接受它。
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
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const FORMAT = 'research-desk-vault-backup'
const FORMAT_VERSION = 1
const RESEARCH_DIR = 'Research'
const LEGACY_DIR = 'legacy-Papers'
const METADATA_FILE = 'metadata.json'
const MANIFEST_FILE = 'manifest.json'

let destination

class BackupError extends Error {}

function usage() {
  return [
    '用法:',
    '  node scripts/backup-vault.mjs "<当前 vault 根目录的绝对路径>" [--legacy "<旧 Papers 目录>"]',
    '  RESEARCH_DESK_DATA_ROOT=<数据根> node scripts/backup-vault.mjs "<当前 vault 根目录的绝对路径>"',
    '',
    '说明:',
    '  vault 路径必须显式传入且为绝对路径；不会读取设置或猜测个人库。',
    '  --legacy 未指定时探测 <数据根>/Papers；不存在则注明 skipped 并继续。',
    '  备份目标为 <数据根>/backups/research-<UTC 时间戳>/，不覆盖任何已有备份。',
  ].join('\n')
}

function parseArgs(argv) {
  let vaultArg
  let legacyArg
  let help = false

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') {
      help = true
      continue
    }
    if (arg === '--legacy') {
      if (legacyArg !== undefined) throw new BackupError('--legacy 只能指定一次')
      const value = argv[index + 1]
      if (value === undefined || value === '') throw new BackupError('--legacy 缺少目录参数')
      legacyArg = value
      index += 1
      continue
    }
    if (arg.startsWith('--legacy=')) {
      if (legacyArg !== undefined) throw new BackupError('--legacy 只能指定一次')
      const value = arg.slice('--legacy='.length)
      if (value === '') throw new BackupError('--legacy 缺少目录参数')
      legacyArg = value
      continue
    }
    if (arg.startsWith('-')) throw new BackupError(`未知选项：${arg}`)
    if (vaultArg !== undefined) throw new BackupError('只能传入一个 vault 路径')
    vaultArg = arg
  }

  if (help) return { help: true }
  if (vaultArg === undefined || vaultArg === '') {
    throw new BackupError(
      '缺少当前 vault 的绝对路径。不会猜测或读取个人库，请显式传入，例如：npm run backup:vault -- "D:\\path\\to\\vault"',
    )
  }
  if (!path.isAbsolute(vaultArg)) {
    throw new BackupError(`vault 必须是绝对路径：${vaultArg}`)
  }
  return { help: false, vaultArg, legacyArg }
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

function isPathInsideOrEqual(parent, child) {
  const relative = path.relative(parent, child)
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  )
}

function statDirectoryOrThrow(target, missingMessage, notDirectoryMessage) {
  let stats
  try {
    stats = statSync(target)
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR'))
      throw new BackupError(missingMessage)
    throw error
  }
  if (!stats.isDirectory()) throw new BackupError(notDirectoryMessage)
  return stats
}

/**
 * 解析旧库来源。显式 --legacy 必须是一个存在的目录；自动探测只把不存在的候选视为 skipped。
 */
function resolveLegacy(dataRoot, legacyArg) {
  if (legacyArg !== undefined) {
    const root = path.resolve(legacyArg)
    statDirectoryOrThrow(
      root,
      `--legacy 指定的旧库目录不存在：${root}`,
      `--legacy 指定的旧库路径不是目录：${root}`,
    )
    return { status: 'copied', sourceRoot: root, relativePath: LEGACY_DIR }
  }

  const candidate = path.join(dataRoot, 'Papers')
  let stats
  try {
    stats = statSync(candidate)
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return { status: 'skipped', sourceRoot: null, relativePath: null }
    }
    if (error && error.code === 'ENOTDIR') {
      throw new BackupError(`无法探测旧库候选路径（数据根不是目录？）：${candidate}`)
    }
    throw error
  }
  if (!stats.isDirectory()) {
    throw new BackupError(
      `旧库候选路径存在但不是目录，拒绝继续：${candidate}（可用 --legacy 显式指定）`,
    )
  }
  return { status: 'copied', sourceRoot: candidate, relativePath: LEGACY_DIR }
}

/**
 * 逐文件流式哈希、独占复制、再读取副本核对大小与 SHA-256。
 * 任何异常直接抛出；已经复制并核验过的文件留在备份目录中，最终也不会写 manifest.json。
 */
async function snapshotTree({ sourceDir, sourceRoot, backupDir, backupPrefix, kind, entries }) {
  async function walk(dir, relSegments) {
    const names = readdirSync(dir).sort()
    for (const name of names) {
      const fullPath = path.join(dir, name)
      // 这些字符在 restore 的跨平台路径校验中一律拒绝，生成清单时同样不允许，避免产出无法恢复的快照。
      if (
        name.includes('\\') ||
        name.includes(':') ||
        name.includes('\0') ||
        // biome-ignore lint/suspicious/noControlCharactersInRegex: reject control characters in untrusted file names
        /[\u0000-\u001f\u007f]/.test(name)
      ) {
        throw new BackupError(`源文件名包含不受支持的字符，拒绝备份：${fullPath}`)
      }
      const linkOrFileStats = lstatSync(fullPath)
      if (linkOrFileStats.isSymbolicLink()) {
        throw new BackupError(`源中包含符号链接，拒绝跟随或备份：${fullPath}`)
      }
      const nextSegments = [...relSegments, name]
      if (nextSegments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
        throw new BackupError(`源文件名异常，拒绝备份：${fullPath}`)
      }
      const relativePath = `${backupPrefix}/${nextSegments.join('/')}`

      if (linkOrFileStats.isDirectory()) {
        mkdirSync(path.join(backupDir, backupPrefix, ...nextSegments), { recursive: true })
        await walk(fullPath, nextSegments)
        continue
      }
      if (!linkOrFileStats.isFile()) {
        throw new BackupError(`源中包含非普通文件，拒绝备份：${fullPath}`)
      }

      let sourceHash
      try {
        sourceHash = await hashFile(fullPath)
      } catch (error) {
        throw new BackupError(
          `读取源文件失败：${fullPath}（${error instanceof Error ? error.message : String(error)}）`,
        )
      }

      // 复制前再次确认源仍是普通文件（期间可能被替换为链接或移除）。
      const beforeCopyStats = lstatSync(fullPath)
      if (beforeCopyStats.isSymbolicLink() || !beforeCopyStats.isFile()) {
        throw new BackupError(`复制前源文件类型发生变化，拒绝继续：${fullPath}`)
      }

      const targetPath = path.join(backupDir, backupPrefix, ...nextSegments)
      mkdirSync(path.dirname(targetPath), { recursive: true })
      try {
        copyFileSync(fullPath, targetPath, fsConstants.COPYFILE_EXCL)
      } catch (error) {
        throw new BackupError(
          `复制失败：${fullPath} -> ${targetPath}（${error instanceof Error ? error.message : String(error)}）`,
        )
      }

      let copiedHash
      try {
        copiedHash = await hashFile(targetPath)
      } catch (error) {
        throw new BackupError(
          `复制后读取失败：${targetPath}（${error instanceof Error ? error.message : String(error)}）`,
        )
      }
      if (sourceHash.size !== copiedHash.size || sourceHash.sha256 !== copiedHash.sha256) {
        throw new BackupError(
          `复制后校验不一致：${relativePath}（源 ${sourceHash.size} 字节 / ${sourceHash.sha256}，副本 ${copiedHash.size} 字节 / ${copiedHash.sha256}）`,
        )
      }

      entries.push({
        sourceRoot,
        relativePath,
        kind,
        size: copiedHash.size,
        sha256: copiedHash.sha256,
      })
    }
  }

  await walk(sourceDir, [])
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

  const dataRoot = path.resolve(
    process.env.RESEARCH_DESK_DATA_ROOT || path.join(os.homedir(), 'Documents', 'ResearchDesk'),
  )
  const vaultRoot = path.resolve(args.vaultArg)
  const researchSource = path.join(vaultRoot, RESEARCH_DIR)

  statDirectoryOrThrow(
    researchSource,
    `vault 里没有 ${RESEARCH_DIR}/ 目录：${researchSource}`,
    `vault 里的 ${RESEARCH_DIR}/ 不是目录：${researchSource}`,
  )

  const legacy = resolveLegacy(dataRoot, args.legacyArg)
  const backupsRoot = path.join(dataRoot, 'backups')

  // 备份不能写进待备份源内部，否则会复制到正在增长的备份自身。
  if (isPathInsideOrEqual(researchSource, backupsRoot)) {
    throw new BackupError(`备份目录位于待备份的 Research/ 内，拒绝递归备份：${backupsRoot}`)
  }
  if (legacy.status === 'copied' && isPathInsideOrEqual(legacy.sourceRoot, backupsRoot)) {
    throw new BackupError(`备份目录位于待备份的旧库目录内，拒绝递归备份：${backupsRoot}`)
  }

  const now = new Date()
  const createdAt = now.toISOString()
  const stamp = createdAt.slice(0, 23).replace('T', '-').replace(/:/g, '-').replace('.', '-')
  mkdirSync(backupsRoot, { recursive: true })

  // 用不带 recursive 的 mkdir 原子占位；毫秒时间戳撞名时只递增后缀，绝不复用已有目录。
  for (let attempt = 1; attempt <= 1000; attempt += 1) {
    const candidate = path.join(
      backupsRoot,
      `research-${stamp}${attempt === 1 ? '' : `-${attempt}`}`,
    )
    try {
      mkdirSync(candidate)
      destination = candidate
      break
    } catch (error) {
      if (error && error.code === 'EEXIST') continue
      throw error
    }
  }
  if (destination === undefined) throw new BackupError(`无法在 ${backupsRoot} 下分配唯一的备份目录`)

  console.log(`[backup] vault: ${vaultRoot}`)
  console.log(`[backup] 已创建唯一快照目录: ${destination}`)

  const entries = []
  mkdirSync(path.join(destination, RESEARCH_DIR), { recursive: true })
  await snapshotTree({
    sourceDir: researchSource,
    sourceRoot: vaultRoot,
    backupDir: destination,
    backupPrefix: RESEARCH_DIR,
    kind: 'vault-research',
    entries,
  })

  if (legacy.status === 'copied') {
    mkdirSync(path.join(destination, LEGACY_DIR), { recursive: true })
    await snapshotTree({
      sourceDir: legacy.sourceRoot,
      sourceRoot: legacy.sourceRoot,
      backupDir: destination,
      backupPrefix: LEGACY_DIR,
      kind: 'legacy-papers',
      entries,
    })
  }

  const payloadCounts = countByKind(entries)
  const metadata = {
    format: FORMAT,
    formatVersion: FORMAT_VERSION,
    createdAt,
    vaultRoot,
    legacy,
    layout: {
      vaultResearch: RESEARCH_DIR,
      legacyPapers: LEGACY_DIR,
      metadata: METADATA_FILE,
    },
    counts: {
      'vault-research': payloadCounts['vault-research'],
      'legacy-papers': payloadCounts['legacy-papers'],
      metadata: 1,
    },
  }
  const metadataBytes = Buffer.from(`${JSON.stringify(metadata, null, 2)}\n`, 'utf8')
  const metadataPath = path.join(destination, METADATA_FILE)
  writeFileSync(metadataPath, metadataBytes, { flag: 'wx' })
  const metadataHash = await hashFile(metadataPath)
  const expectedMetadataHash = createHash('sha256').update(metadataBytes).digest('hex')
  if (metadataHash.size !== metadataBytes.length || metadataHash.sha256 !== expectedMetadataHash) {
    throw new BackupError('metadata.json 写入后校验失败')
  }
  entries.push({
    sourceRoot: destination,
    relativePath: METADATA_FILE,
    kind: 'metadata',
    size: metadataHash.size,
    sha256: metadataHash.sha256,
  })

  const manifest = {
    format: FORMAT,
    formatVersion: FORMAT_VERSION,
    createdAt,
    vaultRoot,
    legacy,
    entries,
  }
  const manifestPath = path.join(destination, MANIFEST_FILE)
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, {
    encoding: 'utf8',
    flag: 'wx',
  })
  manifestWritten = true

  const counts = countByKind(entries)
  const totalBytes = entries.reduce((sum, entry) => sum + entry.size, 0)
  if (legacy.status === 'copied') {
    console.log(
      `[backup] legacy: copied（来源 ${legacy.sourceRoot}，${counts['legacy-papers']} 个文件 -> ${LEGACY_DIR}/）`,
    )
  } else {
    console.log(`[backup] legacy: skipped（未发现旧库 Papers，未创建 ${LEGACY_DIR}/）`)
  }
  console.log(
    `[backup] 已备份 ${counts['vault-research']} 个 Research 文件、${counts['legacy-papers']} 个 legacy 文件、${counts.metadata} 个 metadata 文件，共 ${entries.length} 个文件 / ${totalBytes} 字节（${(totalBytes / 1024 / 1024).toFixed(2)} MB）`,
  )
  console.log(`[backup] manifest: ${manifestPath}`)
  console.log(`[backup] 目标: ${destination}`)
  console.log('[backup] 校验通过：每个文件复制后的 SHA-256 与大小均一致')
}

let manifestWritten = false

try {
  await run()
} catch (error) {
  console.error(`[backup] 错误: ${error instanceof Error ? error.message : String(error)}`)
  if (destination !== undefined) {
    if (manifestWritten) {
      console.error(`[backup] 备份目录: ${destination}`)
    } else {
      console.error(
        `[backup] 未完成；已创建/已复制的内容保留供排查，且未生成 manifest.json（不能作为有效备份）: ${destination}`,
      )
    }
  }
  process.exitCode = 1
}
