#!/usr/bin/env node
/**
 * E05 可重复的干净检出验证：把已提交的 HEAD 克隆到不含 node_modules、无忽略文件、
 * 无本机样本的临时目录，再执行 npm ci / check / build / test:browser。
 *
 * 用法：
 *   node scripts/verify-clean-export.mjs [--ref <git-ref>] [--dir <空目录>] [--keep] [--skip-browser]
 *
 * 退出码 0 表示所有选择的步骤均成功；任一步失败立即停止、保留现场并返回非零。
 * 默认在系统临时目录下创建工作目录；使用 --keep 可保留现场供人工检查。
 * 只读当前仓库的已提交内容，不读写用户 vault、profile、笔记或缓存，不调用真实模型。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

function parseArgs(argv) {
  const options = { ref: 'HEAD', dir: null, keep: false, skipBrowser: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--keep') options.keep = true
    else if (arg === '--skip-browser') options.skipBrowser = true
    else if (arg === '--ref' || arg === '--dir') {
      const value = argv[index + 1]
      if (value === undefined || value.startsWith('--')) throw new Error(`${arg} 需要一个值`)
      if (arg === '--ref') options.ref = value
      else options.dir = path.resolve(value)
      index += 1
    } else throw new Error(`未知参数：${arg}`)
  }
  return options
}

function run(command, args, cwd) {
  // npm 在 Windows 上是 .cmd，Node 24 需要经 cmd.exe 启动；参数均为本脚本的固定常量。
  const useCmd = process.platform === 'win32' && command === 'npm'
  const executable = useCmd ? (process.env.ComSpec ?? 'cmd.exe') : command
  const spawnArgs = useCmd ? ['/d', '/s', '/c', `npm ${args.join(' ')}`] : args
  const result = spawnSync(executable, spawnArgs, { cwd, stdio: 'inherit', windowsHide: false })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} 退出码 ${result.status}`)
}

function walkFiles(root) {
  const files = []
  const pending = [root]
  while (pending.length > 0) {
    const current = pending.pop()
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) pending.push(full)
      else if (entry.isFile()) files.push(full)
    }
  }
  return files
}

function inspectCheckout(checkout, ref) {
  const files = walkFiles(checkout)
  const textExtensions = new Set([
    '.ts',
    '.tsx',
    '.js',
    '.mjs',
    '.cjs',
    '.json',
    '.md',
    '.yml',
    '.yaml',
    '.css',
    '.html',
    '.txt',
    '.sh',
    '.ps1',
  ])
  const binaryExtensions = new Set([
    '.pdf',
    '.png',
    '.jpg',
    '.jpeg',
    '.gif',
    '.ico',
    '.woff',
    '.woff2',
  ])
  let crlf = 0
  let pdf = 0
  for (const file of files) {
    const extension = path.extname(file).toLowerCase()
    if (extension === '.pdf') {
      pdf += 1
      continue
    }
    if (binaryExtensions.has(extension) || !textExtensions.has(extension)) continue
    if (statSync(file).size > 4 * 1024 * 1024) continue
    if (readFileSync(file).includes(Buffer.from('\r\n'))) crlf += 1
  }
  console.log(`[clean] 已克隆 ${ref}：${files.length} 个文件，${pdf} 个 PDF，${crlf} 个 CRLF 文本`)
  if (crlf > 0)
    throw new Error(`干净检出仍有 ${crlf} 个 CRLF 文本文件（检查 .gitattributes / core.autocrlf）`)
  if (pdf > 0) throw new Error('干净检出中出现 PDF 文件（不得携带本机样本）')
  if (existsSync(path.join(checkout, 'src/client/generated/sample-pdf.js'))) {
    throw new Error('干净检出中出现历史 sample-pdf.js')
  }
  return files.length
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  if (options.dir !== null) {
    if (existsSync(options.dir)) throw new Error(`--dir 必须是不存在的路径：${options.dir}`)
  }
  const parent = options.dir === null ? tmpdir() : path.dirname(options.dir)
  const checkout =
    options.dir === null ? mkdtempSync(path.join(parent, 'research-desk-clean-')) : options.dir
  // git clone 允许目标为空目录（mkdtempSync 刚创建）或尚未存在（--dir）。
  run('git', ['clone', '--quiet', '--no-hardlinks', '--local', repoRoot, checkout], repoRoot)
  let ok = false
  try {
    if (options.ref !== 'HEAD') run('git', ['checkout', '--quiet', options.ref], checkout)
    const resolved = spawnSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: checkout,
      encoding: 'utf8',
    })
    const commit = resolved.status === 0 ? resolved.stdout.trim() : options.ref
    const fileCount = inspectCheckout(checkout, commit)
    run('npm', ['ci', '--prefer-offline'], checkout)
    run('npm', ['run', 'check'], checkout)
    run('npm', ['run', 'build'], checkout)
    if (!options.skipBrowser) run('npm', ['run', 'test:browser'], checkout)
    ok = true
    console.log(
      `\n[clean] 通过：${commit}，${fileCount} 个文件，npm ci / check / build${options.skipBrowser ? '' : ' / test:browser'} 全部成功。`,
    )
  } finally {
    if (ok && !options.keep) {
      rmSync(checkout, { recursive: true, force: true, maxRetries: 3 })
      console.log('[clean] 已清理临时检出；--keep 可保留现场。')
    } else {
      console.log(`[clean] 保留现场：${checkout}`)
    }
  }
}

try {
  main()
} catch (error) {
  console.error(`[clean] 失败：${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
