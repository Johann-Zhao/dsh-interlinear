/**
 * Vault-native import: the selected vault decides duplicates and identity.
 * The legacy LibraryStore is not consulted or written by this path.
 */
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, statSync } from 'node:fs'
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
  const readHash = deps.hashFile ?? contentHash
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
      const existing = scanWorkspace(root).papers.map((entry) => entry.paper)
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
