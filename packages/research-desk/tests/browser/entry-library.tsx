/**
 * Browser test entry for LibraryWorkspace: real React component with an
 * in-page mock RPC. It seeds 120 papers so pagination, scroll restoration and
 * unsaved property drafts can be exercised across unmount/remount (the
 * library is unmounted while the reader is open), and simulates upload RPCs
 * so the import result / failed-only retry flow can be driven by real buttons.
 */
import * as React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  type ImportBatchOutcome,
  type ImportFileOutcome,
  summarizeImportBatch,
} from '../../src/client/import-feedback'
import { LibraryWorkspace } from '../../src/client/library-workspace'
import type { ClientConnection } from '../../src/shared/rpc'
import type {
  PropertyPatch,
  WorkspaceDetail,
  WorkspaceFacets,
  WorkspacePageResult,
  WorkspacePaper,
} from '../../src/shared/workspace'

interface PaperSeed {
  id: string
  title: string
  authors: string[]
  tags: string[]
  status: '待读' | '在读' | '已读'
  summaryState: 'none'
  added: string
  lastPage: number
  pageCount: number
}

const papers: PaperSeed[] = Array.from({ length: 120 }, (_, index) => {
  const n = index + 1
  const id = `p${String(n).padStart(3, '0')}`
  return {
    id,
    title: `Fixture Paper ${String(n).padStart(3, '0')}`,
    authors: ['Ada Lovelace', 'Alan Turing'],
    tags: ['fixture'],
    status: '待读',
    summaryState: 'none',
    added: `2026-${String(n).padStart(3, '0')}`,
    lastPage: 1,
    pageCount: 2,
  }
})

const byId = new Map(papers.map((paper) => [paper.id, paper]))
let importedSeq = 0

function toPaper(paper: PaperSeed): WorkspacePaper {
  return {
    ...paper,
    authors: [...paper.authors],
    aliases: [],
    tags: [...paper.tags],
    projects: [],
    year: 2026,
    hasSummary: false,
    highlightCount: 0,
    notePath: `/isolated/fixture-vault/Research/Papers/${paper.id}/${paper.id}.md`,
    noteRelativePath: `Research/Papers/${paper.id}/${paper.id}.md`,
    pdfPath: `/isolated/fixture-vault/Research/Papers/${paper.id}/${paper.id}.pdf`,
    pdfRelativePath: `Research/Papers/${paper.id}/${paper.id}.pdf`,
    pdfAvailable: true,
    incompatibleFields: [],
    issues: [],
  }
}

function toDetail(paper: PaperSeed): WorkspaceDetail {
  const base = toPaper(paper)
  return {
    ...base,
    summary: { state: 'none', hasContent: false, markdown: '' },
    highlights: [],
    note: { hasMyNotesSection: false },
    related: [],
    bases: {
      title: paper.title,
      aliases: base.aliases,
      authors: base.authors,
      year: base.year ?? null,
      venue: base.venue ?? null,
      doi: base.doi ?? null,
      tags: base.tags,
      projects: base.projects.map((project) => project.key),
      status: base.status,
    },
  }
}

function currentFacets(): WorkspaceFacets {
  return {
    status: { 待读: papers.length, 在读: 0, 已读: 0 },
    flags: { 'with-summary': 0, 'with-highlights': 0, 'needs-info': 0 },
    tags: [{ tag: 'fixture', count: papers.length }],
    projects: [],
  }
}

const vault = {
  root: '/isolated/fixture-vault',
  researchRoot: '/isolated/fixture-vault/Research',
  source: 'config',
  checkedAt: '2026-01-01T00:00:00.000Z',
}

function matches(payload: Record<string, unknown>): PaperSeed[] {
  const q = typeof payload.q === 'string' ? payload.q.trim().toLowerCase() : ''
  const statuses = Array.isArray(payload.statuses) ? payload.statuses : []
  const tags = Array.isArray(payload.tags) ? payload.tags : []
  let list = papers.filter((paper) => {
    if (q.length > 0 && !paper.title.toLowerCase().includes(q)) return false
    if (statuses.length > 0 && !statuses.includes(paper.status)) return false
    if (tags.length > 0 && !tags.some((tag) => paper.tags.includes(String(tag)))) return false
    return true
  })
  list = [...list].sort((left, right) =>
    payload.order === 'asc'
      ? left.added.localeCompare(right.added)
      : right.added.localeCompare(left.added),
  )
  return list
}

function handleQuery(payload: Record<string, unknown>, sequence: number): WorkspacePageResult {
  const matched = matches(payload)
  const limit = Math.min(200, Math.max(1, Number(payload.limit ?? 50) || 50))
  let offset = 0
  if (typeof payload.cursor === 'string' && payload.cursor.startsWith('offset:')) {
    const parsed = Number(payload.cursor.slice('offset:'.length))
    if (Number.isFinite(parsed) && parsed >= 0) offset = Math.trunc(parsed)
  }
  const items = matched.slice(offset, offset + limit).map(toPaper)
  const nextOffset = offset + limit
  const nextCursor = nextOffset < matched.length ? `offset:${nextOffset}` : null
  const focusId = typeof payload.focusId === 'string' ? payload.focusId : undefined
  let focus: WorkspacePageResult['focus']
  if (focusId !== undefined) {
    if (matched.some((paper) => paper.id === focusId)) {
      focus = { matched: true }
    } else {
      const neighbor = matched[0]
      focus = {
        matched: false,
        reason: 'missing',
        ...(neighbor === undefined ? {} : { neighborId: neighbor.id }),
      }
    }
  }
  return {
    items,
    totalMatched: matched.length,
    totalAll: papers.length,
    facets: currentFacets(),
    nextCursor,
    snapshotId: `fixture-snapshot-${sequence}`,
    issues: [],
    projects: [],
    vault,
    ...(focus === undefined ? {} : { focus }),
  }
}

function handleUpdate(payload: Record<string, unknown>): unknown {
  const id = String(payload.id ?? '')
  const paper = byId.get(id)
  if (paper === undefined) return { ok: false, error: { message: `missing paper ${id}` } }
  if (Array.isArray(payload.delta)) {
    const deltas = payload.delta as Array<Record<string, unknown>>
    for (const delta of deltas) {
      if (delta.op !== 'set-status') continue
      const hasExpectedLastPage = Object.prototype.hasOwnProperty.call(delta, 'expectedLastPage')
      if (delta.expectedStatus === undefined || !hasExpectedLastPage) {
        return {
          ok: false,
          error: {
            code: 'ERR_VALIDATION',
            message: '状态修改缺少当前状态或页码基线，本次没有写入。',
          },
        }
      }
      if (
        delta.expectedStatus !== paper.status ||
        (delta.expectedLastPage ?? null) !== paper.lastPage
      ) {
        return {
          status: 'conflict',
          conflicts: [
            {
              field: 'status',
              current: paper.status,
              draft: delta.status,
              reason: 'baseline-mismatch',
              currentLastPage: paper.lastPage,
            },
          ],
          detail: toDetail(paper),
        }
      }
    }
    for (const delta of deltas) {
      if (delta.op === 'set-status') {
        paper.status = delta.status as PaperSeed['status']
        if (delta.resetLastPage === true) paper.lastPage = 1
        continue
      }
      if (delta.op === 'add-tag') {
        const tag = String(delta.value ?? '').trim()
        if (tag.length > 0 && !paper.tags.includes(tag)) paper.tags.push(tag)
        continue
      }
      if (delta.op === 'remove-tag') {
        const tag = String(delta.value ?? '').trim()
        paper.tags = paper.tags.filter((entry) => entry !== tag)
      }
    }
    return { status: 'saved', detail: toDetail(paper) }
  }
  if (payload.patch !== null && typeof payload.patch === 'object') {
    const patch = payload.patch as PropertyPatch
    if (typeof patch.title === 'string') paper.title = patch.title
    if (Array.isArray(patch.authors)) paper.authors = patch.authors.map(String)
    if (Array.isArray(patch.tags)) paper.tags = patch.tags.map(String)
  }
  return { status: 'saved', detail: toDetail(paper) }
}

interface MockUpload {
  uploadId: string
  name: string
  size: number
  received: number
}

const uploads = new Map<string, MockUpload>()
const uploadStarts: Array<{ uploadId: string; name: string; size: number }> = []
const uploadAborts: Array<{ uploadId: string; aborted: boolean }> = []
const uploadFinishAttempts = new Map<string, number>()
const uploadChunkAttempts = new Map<string, number>()
let uploadSeq = 0

function handleUploadRpc(method: string, payload: Record<string, unknown>, seq: number): unknown {
  if (method === 'import.uploadStart') {
    const name = String(payload.name ?? 'upload.pdf')
    const size = Number(payload.size ?? 0)
    const uploadId = `up-${++uploadSeq}`
    uploads.set(uploadId, { uploadId, name, size, received: 0 })
    uploadStarts.push({ uploadId, name, size })
    return { ok: true, value: { uploadId, chunkSize: 4 * 1024 * 1024 } }
  }
  if (method === 'import.uploadChunk') {
    const upload = uploads.get(String(payload.uploadId ?? ''))
    if (upload === undefined) {
      return { ok: false, error: { code: 'ERR_NOT_FOUND', message: '上传会话不存在或已结束' } }
    }
    const chunkAttempt = uploadChunkAttempts.get(upload.name) ?? 0
    uploadChunkAttempts.set(upload.name, chunkAttempt + 1)
    if (upload.name.includes('chunkfail') && chunkAttempt === 0) {
      // Keep the session so the test proves the client aborts it on failure.
      return { ok: false, error: { code: 'ERR_INTERNAL', message: '模拟分块上传失败' } }
    }
    const base64 = String(payload.base64 ?? '')
    upload.received += atob(base64).length
    return { ok: true, value: { received: upload.received, size: upload.size } }
  }
  if (method === 'import.uploadFinish') {
    const upload = uploads.get(String(payload.uploadId ?? ''))
    if (upload === undefined) {
      return { ok: false, error: { code: 'ERR_NOT_FOUND', message: '上传会话不存在或已结束' } }
    }
    const attempts = uploadFinishAttempts.get(upload.name) ?? 0
    uploadFinishAttempts.set(upload.name, attempts + 1)
    if (upload.name.includes('corrupt')) {
      return { ok: false, error: { code: 'ERR_VAULT_PUBLISH', message: '模拟损坏 PDF，未能入库' } }
    }
    if (upload.name.includes('flaky') && attempts === 0) {
      return { ok: false, error: { code: 'ERR_INTERNAL', message: '模拟首次上传失败，请重试' } }
    }
    uploads.delete(upload.uploadId)
    if (upload.name.includes('duplicate')) {
      return {
        ok: true,
        value: {
          status: 'duplicate',
          record: { id: 'p001', title: 'Fixture Paper 001' },
        },
      }
    }
    importedSeq += 1
    const id = `imp-${String(importedSeq).padStart(3, '0')}`
    const title = `Imported ${upload.name}`
    const created: PaperSeed = {
      id,
      title,
      authors: ['Ada Lovelace'],
      tags: ['fixture'],
      status: '待读',
      summaryState: 'none',
      added: `2026-${String(900 + importedSeq).padStart(3, '0')}`,
      lastPage: 1,
      pageCount: 2,
    }
    papers.push(created)
    byId.set(id, created)
    return {
      ok: true,
      value: {
        status: 'created',
        record: { id, title },
        pageCount: 2,
        quality: 'high',
      },
    }
  }
  if (method === 'import.uploadAbort') {
    const uploadId = String(payload.uploadId ?? '')
    const existed = uploads.delete(uploadId)
    uploadAborts.push({ uploadId, aborted: existed })
    return { ok: true, value: { aborted: existed } }
  }
  void seq
  return undefined
}

interface RpcLogEntry {
  seq: number
  method: string
  payload: Record<string, unknown>
  finished: boolean
}

const state: {
  seq: number
  query: number
  detail: number
  update: number
  failQueries: number
  logs: RpcLogEntry[]
  errors: string[]
} = { seq: 0, query: 0, detail: 0, update: 0, failQueries: 0, logs: [], errors: [] }

window.addEventListener('error', (event) => {
  state.errors.push(String(event.message))
})
window.addEventListener('unhandledrejection', (event) => {
  state.errors.push(String(event.reason))
})

function handleRpc(method: string, payload: Record<string, unknown>, seq: number): unknown {
  if (method === 'library.query') {
    state.query += 1
    if (state.failQueries > 0) {
      state.failQueries -= 1
      return { ok: false, error: { code: 'ERR_INTERNAL', message: '模拟论文库读取失败' } }
    }
    return { ok: true, value: handleQuery(payload, seq) }
  }
  if (method === 'library.detail') {
    state.detail += 1
    const paper = byId.get(String(payload.id ?? ''))
    if (paper === undefined) {
      return { ok: false, error: { message: `missing paper ${String(payload.id ?? '')}` } }
    }
    return { ok: true, value: toDetail(paper) }
  }
  if (method === 'paper.properties.update') {
    state.update += 1
    const result = handleUpdate(payload)
    if (result !== null && typeof result === 'object' && 'status' in result) {
      return { ok: true, value: result }
    }
    return result
  }
  if (method.startsWith('import.')) {
    const result = handleUploadRpc(method, payload, seq)
    if (result !== undefined) return result
  }
  return { ok: true, value: undefined }
}

const connection = {
  rpc: {
    call: async (_channel: string, method: string, payload?: Record<string, unknown>) => {
      const seq = ++state.seq
      const entry: RpcLogEntry = {
        seq,
        method,
        payload: JSON.parse(JSON.stringify(payload ?? {})) as Record<string, unknown>,
        finished: false,
      }
      state.logs.push(entry)
      await Promise.resolve()
      const result = handleRpc(method, payload ?? {}, seq)
      entry.finished = true
      return result
    },
  },
} as unknown as ClientConnection

async function callRpc<T>(method: string, payload: Record<string, unknown>): Promise<T> {
  const response = (await connection.rpc.call('/research-desk', method, payload)) as
    | { ok: true; value: T }
    | { ok: false; error?: { message?: string } }
  if (!response.ok) throw new Error(response.error?.message ?? '模拟服务不可用')
  return response.value
}

async function mockImportFiles(
  files: File[],
  setProgress: (text: string) => void,
): Promise<ImportBatchOutcome> {
  const outcomes: ImportFileOutcome[] = []
  for (const file of files) {
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      outcomes.push({ name: file.name, state: 'notProcessed', message: '仅支持 PDF 文件，未上传' })
      continue
    }
    let uploadId: string | undefined
    try {
      setProgress(`正在上传 ${file.name}…`)
      const started = await callRpc<{ uploadId: string; chunkSize: number }>('import.uploadStart', {
        name: file.name,
        size: file.size,
      })
      uploadId = started.uploadId
      for (let offset = 0; offset < file.size; offset += started.chunkSize) {
        const chunk = await file
          .slice(offset, Math.min(file.size, offset + started.chunkSize))
          .arrayBuffer()
        const bytes = new Uint8Array(chunk)
        let binary = ''
        for (let index = 0; index < bytes.length; index += 0x8000) {
          binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
        }
        await callRpc('import.uploadChunk', {
          uploadId,
          offset,
          base64: btoa(binary),
        })
      }
      const result = await callRpc<{ status: 'created' | 'duplicate'; record: { title: string } }>(
        'import.uploadFinish',
        { uploadId },
      )
      outcomes.push({
        name: file.name,
        state: result.status === 'duplicate' ? 'duplicate' : 'imported',
      })
    } catch (error) {
      if (uploadId !== undefined) {
        try {
          await callRpc('import.uploadAbort', { uploadId })
        } catch {
          // Best effort cleanup; original error stays below.
        }
      }
      outcomes.push({
        name: file.name,
        state: 'failed',
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
  const batch: ImportBatchOutcome = { total: files.length, files: outcomes }
  setProgress(summarizeImportBatch(batch).message)
  return batch
}

function FixtureApp(): React.ReactElement {
  const [importProgress, setImportProgress] = React.useState('')
  return React.createElement(LibraryWorkspace, {
    connection,
    importProgress,
    onOpen: () => {},
    onOpenObsidian: () => {},
    onImportFiles: (files: FileList | File[]) =>
      mockImportFiles(Array.from(files), setImportProgress),
    onImportPath: () => {},
    onImportFolder: () => {},
  })
}

let root: Root | null = null

function mount(): void {
  const element = document.getElementById('root')
  if (element === null) throw new Error('missing #root')
  if (root !== null) return
  root = createRoot(element)
  root.render(React.createElement(FixtureApp))
}

function unmount(): void {
  if (root === null) return
  root.unmount()
  root = null
}

interface LibraryTestApi {
  mount(): void
  unmount(): void
  rename(id: string, title: string): void
  setReadingState(id: string, status: PaperSeed['status'], lastPage: number): void
  failNextQuery(count?: number): void
  snapshot(): {
    queryCalls: RpcLogEntry[]
    detailCalls: number
    updateCalls: number
    errors: string[]
    bodyText: string
    rows: number
    papersCount: number
    scrollTop: number
    titleValue: string | null
    uploadStarts: Array<{ uploadId: string; name: string; size: number }>
    uploadAborts: Array<{ uploadId: string; aborted: boolean }>
    activeUploads: number
    logs: RpcLogEntry[]
  }
}

const api: LibraryTestApi = {
  mount,
  unmount,
  rename(id, title) {
    const paper = byId.get(id)
    if (paper !== undefined) paper.title = title
  },
  setReadingState(id, status, lastPage) {
    const paper = byId.get(id)
    if (paper !== undefined && Number.isFinite(lastPage)) {
      paper.status = status
      paper.lastPage = lastPage
    }
  },
  failNextQuery(count = 1) {
    state.failQueries = Math.max(0, Math.trunc(count))
  },
  snapshot: () => {
    const list = document.getElementById('lib-paper-list')
    const input = document.getElementById('lib-prop-title') as HTMLInputElement | null
    return {
      queryCalls: state.logs
        .filter((entry) => entry.method === 'library.query' && entry.finished)
        .map((entry) => ({ ...entry })),
      detailCalls: state.detail,
      updateCalls: state.update,
      errors: [...state.errors],
      bodyText: document.body.innerText,
      rows: document.querySelectorAll('[id^="lib-row-"]').length,
      papersCount: papers.length,
      scrollTop: list?.scrollTop ?? 0,
      titleValue: input?.value ?? null,
      uploadStarts: uploadStarts.map((entry) => ({ ...entry })),
      uploadAborts: uploadAborts.map((entry) => ({ ...entry })),
      activeUploads: uploads.size,
      logs: state.logs.map((entry) => ({ ...entry })),
    }
  },
}

;(window as unknown as { __RD_LIB_TEST__?: LibraryTestApi }).__RD_LIB_TEST__ = api

mount()
