/**
 * Vault-native import: the selected vault decides duplicates and identity.
 * The legacy LibraryStore is not consulted or written by this path.
 */
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { appError } from '../../shared/errors.js'
import type { PaperMeta, PaperRecord } from '../../shared/library.js'
import type { LibraryImportResult } from '../../shared/rpc.js'
import type { HttpClient } from '../ingest/metadata.js'
import { type AnalyzedPdf, analyzePdfFile, type IngestDeps } from '../ingest/paper.js'
import { paperId, uniqueId } from '../store/paths.js'
import { publishImportedPaper } from './publish.js'
import { invalidateWorkspaceSnapshot, scanWorkspace } from './workspace.js'

export interface NativeImportDeps {
  vaultRoot: string
  http: HttpClient
  mailto?: string
  parsed?: IngestDeps['parsed']
  classify?: IngestDeps['classify']
  now?: () => Date
  /** Test seam; no production caller injects bytes. */
  analyze?: (input: { pdfPath: string }) => Promise<AnalyzedPdf>
  /**
   * Test seam for the content fingerprint reader. Production streams SHA-256
   * from disk; tests may wrap it to count which files were re-read.
   */
  hashFile?: (file: string) => Promise<string>
  /**
   * Test seam for the workspace index read. Production calls scanWorkspace;
   * a batch reuses the index and only rebuilds it when the vault changed.
   */
  scan?: (vaultRoot: string) => ReturnType<typeof scanWorkspace>
  /** Test seam fired after a new paper is published and before cache stamping. */
  afterPublish?: (input: { vaultRoot: string; id: string; noteFile: string }) => void
}

function contentHash(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(file)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

function normalizedDoi(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const cleaned = value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//, '')
  return cleaned.length === 0 ? undefined : cleaned
}

/** Cheap identity of one PDF's current on-disk bytes, used to validate cached hashes. */
function pdfFileSignature(file: string): string {
  const stat = statSync(file, { bigint: true })
  return `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.ino}`
}

function directorySignature(directory: string): string {
  try {
    const stat = statSync(directory, { bigint: true })
    return `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.ino}`
  } catch {
    return 'missing'
  }
}

function directoryEntries(directory: string): Set<string> {
  try {
    return new Set(readdirSync(directory))
  } catch {
    return new Set()
  }
}

function sameEntries(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false
  for (const entry of left) {
    if (!right.has(entry)) return false
  }
  return true
}

function topLevelEntry(papersDir: string, notePath: string): string | undefined {
  const relative = path.relative(papersDir, notePath)
  if (relative.length === 0 || relative.startsWith('..') || path.isAbsolute(relative)) {
    return undefined
  }
  return relative.split(path.sep).find((part) => part.length > 0)
}

interface CachedWorkspacePaper {
  id: string
  title: string
  authors: string[]
  year?: number
  doi?: string
  pageCount?: number
  notePath: string
  pdfPath?: string
  pdfAvailable: boolean
  noteSignature: string
  directorySignature: string
}

function syntheticRecord(
  id: string,
  meta: PaperMeta,
  input: { sha1: string; classify: AnalyzedPdf['classification']; pdfPath: string; now: string },
): PaperRecord {
  return {
    schema: 1,
    id,
    title: meta.title,
    authors: meta.authors,
    ...(meta.venue === undefined ? {} : { venue: meta.venue }),
    ...(meta.year === undefined ? {} : { year: meta.year }),
    ...(meta.doi === undefined ? {} : { doi: meta.doi }),
    ...(meta.abstract === undefined ? {} : { abstract: meta.abstract }),
    pdfPath: input.pdfPath,
    pdfSha1: input.sha1,
    // Keyword classification is a suggestion, not a formal tag or project.
    labels: [],
    archiveState: 'unread',
    readingState: 'unread',
    tier: 'skim',
    passes: [],
    humanFields: [],
    createdAt: input.now,
    updatedAt: input.now,
  }
}

/** Serialize one import at a time within a workspace. Callers may add an outer queue too. */
export function createNativeImporter(deps: NativeImportDeps) {
  const root = deps.vaultRoot
  const papersDir = path.join(root, 'Research', 'Papers')
  const readHash = deps.hashFile ?? contentHash
  const scanIndex = deps.scan ?? scanWorkspace
  let workspaceCache:
    | {
        papers: Map<string, CachedWorkspacePaper>
        papersDirSignature: string
        papersDirEntries: Set<string>
      }
    | undefined

  const buildWorkspaceCache = (): NonNullable<typeof workspaceCache> => {
    // Capture the directory identity and entries before scanning. If anything
    // changes concurrently, the next import sees either a different signature
    // or an unknown entry and rebuilds instead of trusting a stale scan.
    const beforeSignature = directorySignature(papersDir)
    const beforeEntries = directoryEntries(papersDir)
    const scanned = scanIndex(root)
    const papers = new Map<string, CachedWorkspacePaper>()
    for (const entry of scanned.papers) {
      const paper = entry.paper
      let noteSignature: string
      try {
        noteSignature = pdfFileSignature(paper.notePath)
      } catch {
        continue
      }
      papers.set(paper.id, {
        id: paper.id,
        title: paper.title,
        authors: [...paper.authors],
        ...(paper.year === undefined ? {} : { year: paper.year }),
        ...(paper.doi === undefined ? {} : { doi: paper.doi }),
        ...(paper.pageCount === undefined ? {} : { pageCount: paper.pageCount }),
        notePath: paper.notePath,
        ...(paper.pdfPath === undefined ? {} : { pdfPath: paper.pdfPath }),
        pdfAvailable: paper.pdfAvailable,
        noteSignature,
        directorySignature: directorySignature(path.dirname(paper.notePath)),
      })
    }
    const expectedEntries = new Set(beforeEntries)
    for (const paper of papers.values()) {
      const entry = topLevelEntry(papersDir, paper.notePath)
      if (entry !== undefined) expectedEntries.add(entry)
    }
    workspaceCache = {
      papers,
      papersDirSignature: beforeSignature,
      papersDirEntries: expectedEntries,
    }
    return workspaceCache
  }

  /**
   * L04: one parsed workspace index per importer. Subsequent imports only do
   * lightweight metadata checks (directory + existing note signatures); an
   * external add/delete/rename/rewrite triggers one rebuild, never a scan per
   * untouched input. New papers created here are upserted incrementally.
   */
  const currentWorkspacePapers = (): Map<string, CachedWorkspacePaper> => {
    if (workspaceCache === undefined) return buildWorkspaceCache().papers
    if (directorySignature(papersDir) !== workspaceCache.papersDirSignature) {
      return buildWorkspaceCache().papers
    }
    if (!sameEntries(directoryEntries(papersDir), workspaceCache.papersDirEntries)) {
      return buildWorkspaceCache().papers
    }
    for (const paper of workspaceCache.papers.values()) {
      let noteSignature: string
      try {
        noteSignature = pdfFileSignature(paper.notePath)
      } catch {
        return buildWorkspaceCache().papers
      }
      if (
        noteSignature !== paper.noteSignature ||
        directorySignature(path.dirname(paper.notePath)) !== paper.directorySignature
      ) {
        return buildWorkspaceCache().papers
      }
    }
    return workspaceCache.papers
  }

  // L04: hashes already verified in this importer/batch. Each entry is tied
  // to the exact file identity (size/mtime/ctime/inode) and re-read if the PDF
  // changes outside Research Desk; a missing/unreadable file simply misses.
  const verifiedHashes = new Map<string, { signature: string; sha256: string }>()
  const verifiedHash = async (file: string): Promise<string> => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const before = pdfFileSignature(file)
      const cached = verifiedHashes.get(file)
      if (cached !== undefined && cached.signature === before) return cached.sha256
      const sha256 = await readHash(file)
      const after = pdfFileSignature(file)
      if (after === before) {
        verifiedHashes.set(file, { signature: after, sha256 })
        return sha256
      }
    }
    // The file kept changing while being hashed; return a fresh hash but do
    // not cache a result that cannot be tied to a stable file identity.
    return readHash(file)
  }
  const analyze =
    deps.analyze ??
    ((input: { pdfPath: string }) =>
      analyzePdfFile(
        {
          http: deps.http,
          ...(deps.mailto === undefined ? {} : { mailto: deps.mailto }),
          ...(deps.parsed === undefined ? {} : { parsed: deps.parsed }),
          ...(deps.classify === undefined ? {} : { classify: deps.classify }),
        },
        input,
      ))
  return {
    vaultRoot: root,
    importFile: async (pdfPath: string): Promise<LibraryImportResult> => {
      const analyzed = await analyze({ pdfPath })
      const existing = [...currentWorkspacePapers().values()]
      for (const paper of existing) {
        if (!paper.pdfAvailable || paper.pdfPath === undefined) continue
        let hash: string
        try {
          hash = await verifiedHash(paper.pdfPath)
        } catch {
          continue
        }
        if (hash === analyzed.sha256) {
          const now = (deps.now ?? (() => new Date()))().toISOString()
          return {
            status: 'duplicate',
            record: syntheticRecord(
              paper.id,
              {
                title: paper.title,
                authors: paper.authors,
                ...(paper.year === undefined ? {} : { year: paper.year }),
                ...(paper.doi === undefined ? {} : { doi: paper.doi }),
                source: 'pdf',
              },
              {
                sha1: analyzed.sha1,
                classify: analyzed.classification,
                pdfPath: paper.pdfPath,
                now,
              },
            ),
            duplicateOf: paper.id,
          }
        }
      }
      const incomingDoi = normalizedDoi(analyzed.meta.doi)
      if (incomingDoi !== undefined) {
        const sameDoi = existing.filter((paper) => normalizedDoi(paper.doi) === incomingDoi)
        if (sameDoi.length > 0) {
          const original = sameDoi[0]
          throw appError(
            'ERR_DUPLICATE',
            `同 DOI 的论文已存在，但这份 PDF 的内容不同：${original?.title ?? original?.id ?? ''}（原稿 ${original?.pageCount ?? '页数未知'} 页，本次 ${analyzed.parsed.pageCount} 页）。已保留原稿，没有替换文件。`,
            '本次没有改写旧笔记或 PDF。可以将不同版本作为独立时代记录另行导入；当前不会自动换版。',
          )
        }
      }
      const rawBase = paperId(analyzed.meta)
      const base =
        rawBase.length > 0 && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(rawBase) ? rawBase : 'paper'
      const id = uniqueId(base, new Set(existing.map((paper) => paper.id)))
      const nowDate = (deps.now ?? (() => new Date()))()
      const now = nowDate.toISOString()
      const seedName = `${id}.md`
      const targetNote = `${root}/Research/Papers/${id}/${seedName}`
      if (existsSync(targetNote)) {
        throw appError(
          'ERR_DUPLICATE',
          '目标 ID 已有笔记但当前索引无法确认其身份，已停止写入以防覆盖',
          '请先刷新或运行检查。',
        )
      }
      const record = syntheticRecord(id, analyzed.meta, {
        sha1: analyzed.sha1,
        classify: analyzed.classification,
        pdfPath,
        now,
      })
      const published = publishImportedPaper(root, record, pdfPath)
      invalidateWorkspaceSnapshot(root)
      deps.afterPublish?.({ vaultRoot: root, id, noteFile: published.noteFile })
      if (workspaceCache !== undefined && published.created) {
        const expectedEntries = new Set(workspaceCache.papersDirEntries)
        const ownEntry = topLevelEntry(papersDir, published.noteFile)
        if (ownEntry !== undefined) expectedEntries.add(ownEntry)
        // Read the signature BEFORE enumerating. A foreign entry present now
        // fails the expected-set check; an entry added after enumeration
        // leaves this older signature in place so the next import rebuilds.
        const signatureBeforeEntries = directorySignature(papersDir)
        const actualEntries = directoryEntries(papersDir)
        let noteSignature: string | undefined
        if (sameEntries(actualEntries, expectedEntries)) {
          try {
            noteSignature = pdfFileSignature(published.noteFile)
          } catch {
            noteSignature = undefined
          }
        }
        if (noteSignature !== undefined) {
          workspaceCache.papers.set(id, {
            id,
            title: record.title,
            authors: [...record.authors],
            ...(record.year === undefined ? {} : { year: record.year }),
            ...(record.doi === undefined ? {} : { doi: record.doi }),
            pageCount: analyzed.parsed.pageCount,
            notePath: published.noteFile,
            ...(published.pdfFile === undefined ? {} : { pdfPath: published.pdfFile }),
            pdfAvailable: published.pdfFile !== undefined && existsSync(published.pdfFile),
            noteSignature,
            directorySignature: directorySignature(path.dirname(published.noteFile)),
          })
          workspaceCache.papersDirSignature = signatureBeforeEntries
          workspaceCache.papersDirEntries = expectedEntries
        } else {
          // A concurrent add/remove was observed (or the new note vanished):
          // drop the cache so the next import scans once and reconstructs the
          // true member set instead of freezing this inconsistent snapshot.
          workspaceCache = undefined
        }
      }
      if (published.pdfFile !== undefined) {
        try {
          verifiedHashes.set(published.pdfFile, {
            signature: pdfFileSignature(published.pdfFile),
            sha256: analyzed.sha256,
          })
        } catch {
          // The next import will hash the published PDF again if it cannot be stat'ed.
        }
      }
      if (!published.created) {
        // A race made the target appear as an already-existing note; do not
        // trust the pre-publish cache for the next import.
        workspaceCache = undefined
        throw appError(
          'ERR_VAULT_PUBLISH',
          '目标位置已有同名论文，没有覆盖现有内容。',
          '请刷新后查看已有论文；若文件损坏请先运行检查。',
        )
      }
      return {
        status: 'created',
        record,
        pageCount: analyzed.parsed.pageCount,
        quality: analyzed.parsed.quality.level,
      }
    },
  }
}
