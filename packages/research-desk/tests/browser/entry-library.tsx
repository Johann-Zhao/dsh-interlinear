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

// L05b real-container replay: optional outer host shell with an actual sidebar
// sibling and host padding (no visual change to LibraryWorkspace). Default
// `/library.html` stays a direct child of #root for existing exact-width cases.
const hostParams = new URL(window.location.href).searchParams
const hostFixture = hostParams.get('host') === '1'
const hostSidebarWidth = Math.max(0, Number(hostParams.get('sidebar') ?? '320') || 0)
const hostPaddingX = Math.max(0, Number(hostParams.get('pad') ?? '28') || 0)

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

interface MockSelectionScopeRecord {
  token: string
  viewId: string
  criteriaHash: string
  membership: Record<string, unknown>
  matchedIds: Set<string>
  active: boolean
}

const mockScopes = new Map<string, MockSelectionScopeRecord>()
let mockScopeSeq = 0

function mockHash(value: string): string {
  let out = ''
  for (let seed = 1; seed <= 8; seed += 1) {
    let hash = (seed * 2654435761) >>> 0
    for (let index = 0; index < value.length; index += 1) {
      hash ^= value.charCodeAt(index)
      hash = Math.imul(hash, 16777619) >>> 0
    }
    out += (hash >>> 0).toString(16).padStart(8, '0')
  }
  return out.slice(0, 32)
}

function mockMembership(payload: Record<string, unknown>): Record<string, unknown> {
  return {
    q: typeof payload.q === 'string' ? payload.q.trim().toLowerCase() : '',
    statuses: Array.isArray(payload.statuses) ? payload.statuses.map(String) : [],
    tags: Array.isArray(payload.tags) ? payload.tags.map(String) : [],
    projects: Array.isArray(payload.projects) ? payload.projects.map(String) : [],
    flags: Array.isArray(payload.flags) ? payload.flags.map(String) : [],
  }
}

function issueMockScope(
  viewId: string,
  membership: Record<string, unknown>,
  criteriaHash: string,
  matched: PaperSeed[],
): MockSelectionScopeRecord {
  mockScopeSeq += 1
  const record: MockSelectionScopeRecord = {
    token: `mock-scope-${mockScopeSeq}-${viewId.slice(0, 18)}`,
    viewId,
    criteriaHash,
    membership,
    matchedIds: new Set(matched.map((paper) => paper.id)),
    active: true,
  }
  mockScopes.set(record.token, record)
  return record
}

function handleQuery(payload: Record<string, unknown>, sequence: number): WorkspacePageResult {
  const matched = matches(payload)
  const viewId = typeof payload.scopeViewId === 'string' ? payload.scopeViewId : 'legacy-view'
  const membership = mockMembership(payload)
  const criteriaHash = mockHash(JSON.stringify(membership))
  const isCursor = typeof payload.cursor === 'string'
  let scope: MockSelectionScopeRecord | undefined
  if (isCursor) {
    scope = [...mockScopes.values()]
      .reverse()
      .find(
        (record) =>
          record.active && record.viewId === viewId && record.criteriaHash === criteriaHash,
      )
  }
  if (scope === undefined) {
    if (!isCursor) {
      for (const record of mockScopes.values()) {
        if (record.active && record.viewId === viewId && record.criteriaHash !== criteriaHash) {
          record.active = false
        }
      }
    }
    scope = issueMockScope(viewId, membership, criteriaHash, matched)
  }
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
    vault: { ...vault },
    ...(state.omitSelectionScope
      ? {}
      : {
          selectionScope: {
            token: scope.token,
            criteriaHash: scope.criteriaHash,
            totalMatched: matched.length,
          },
        }),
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

interface MockItemWrite {
  id: string
  deltas: Array<Record<string, unknown>>
}

const state: {
  seq: number
  query: number
  detail: number
  update: number
  failQueries: number
  itemWrites: MockItemWrite[]
  batchDelayMs: number
  queryDelayMs: number
  failNextBatchItem: { id: string; code: string; message: string } | null
  conflictNextBatchItem: { id: string; code: string; message: string } | null
  lastScope: { token: string; criteriaHash: string; totalMatched: number } | null
  lastBatchResult: unknown
  omitSelectionScope: boolean
  nextBatchReject: { delayMs: number; message: string } | null
  nextQueryError: { code: string; message: string } | null
  updateDelayMs: number
  importDelayMs: number
  failNextBaseStatusMessage: string | null
  failNextUpdateMessage: string | null
  baseStatus: {
    relativePath: string
    state: 'missing' | 'installed' | 'modified' | 'blocked'
    canInstall: boolean
    message: string
  } | null
  logs: RpcLogEntry[]
  errors: string[]
} = {
  seq: 0,
  query: 0,
  detail: 0,
  update: 0,
  failQueries: 0,
  itemWrites: [],
  batchDelayMs: 0,
  queryDelayMs: 0,
  failNextBatchItem: null,
  conflictNextBatchItem: null,
  lastScope: null,
  lastBatchResult: null,
  omitSelectionScope: false,
  nextBatchReject: null,
  nextQueryError: null,
  updateDelayMs: 0,
  importDelayMs: 0,
  failNextBaseStatusMessage: null,
  failNextUpdateMessage: null,
  baseStatus: {
    relativePath: 'Research/论文库.base',
    state: 'missing',
    canInstall: true,
    message: '尚未安装',
  },
  logs: [],
  errors: [],
}

window.addEventListener('error', (event) => {
  state.errors.push(String(event.message))
})
window.addEventListener('unhandledrejection', (event) => {
  state.errors.push(String(event.reason))
})

function applyMockBatchDeltas(paper: PaperSeed, deltas: Array<Record<string, unknown>>): boolean {
  let changed = false
  for (const delta of deltas) {
    if (delta.op === 'set-status') {
      if (delta.status !== '待读' && delta.status !== '在读' && delta.status !== '已读') {
        throw new Error('状态不合法')
      }
      if (paper.status !== delta.status) {
        paper.status = delta.status
        changed = true
      }
      if (delta.resetLastPage === true && paper.lastPage !== 1) {
        paper.lastPage = 1
        changed = true
      }
      continue
    }
    if (delta.op === 'add-tag' || delta.op === 'remove-tag') {
      const tag = String(delta.value ?? '').trim()
      if (tag.length === 0) throw new Error('标签不能为空')
      if (delta.op === 'add-tag') {
        if (!paper.tags.includes(tag)) {
          paper.tags.push(tag)
          changed = true
        }
      } else if (paper.tags.includes(tag)) {
        paper.tags = paper.tags.filter((entry) => entry !== tag)
        changed = true
      }
      continue
    }
    if (delta.op === 'add-project' || delta.op === 'remove-project') {
      throw new Error('模拟 fixture 未实现课题批量写入')
    }
  }
  return changed
}

async function handleRpc(
  method: string,
  payload: Record<string, unknown>,
  seq: number,
  signal?: AbortSignal,
): Promise<unknown> {
  if (method === 'obsidian.base.status') {
    if (state.failNextBaseStatusMessage !== null) {
      const message = state.failNextBaseStatusMessage
      state.failNextBaseStatusMessage = null
      return { ok: false, error: { code: 'ERR_INTERNAL', message } }
    }
    return { ok: true, value: state.baseStatus }
  }
  if (method === 'obsidian.base.install') {
    const current = state.baseStatus
    if (current === null) {
      return { ok: false, error: { code: 'ERR_INTERNAL', message: '模拟 Base 状态缺失' } }
    }
    if (current.state === 'missing') {
      state.baseStatus = {
        relativePath: current.relativePath,
        state: 'installed',
        canInstall: false,
        message: '已安装',
      }
    }
    return { ok: true, value: state.baseStatus }
  }
  if (method === 'library.query') {
    state.query += 1
    if (state.queryDelayMs > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, state.queryDelayMs))
    }
    if (state.nextQueryError !== null) {
      const failure = state.nextQueryError
      state.nextQueryError = null
      return { ok: false, error: failure }
    }
    if (state.failQueries > 0) {
      state.failQueries -= 1
      return { ok: false, error: { code: 'ERR_INTERNAL', message: '模拟论文库读取失败' } }
    }
    const value = handleQuery(payload, seq)
    if (value.selectionScope !== undefined) state.lastScope = { ...value.selectionScope }
    return { ok: true, value }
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
    if (state.failNextUpdateMessage !== null) {
      const message = state.failNextUpdateMessage
      state.failNextUpdateMessage = null
      throw new Error(message)
    }
    if (state.updateDelayMs > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, state.updateDelayMs))
    }
    state.update += 1
    const result = handleUpdate(payload)
    if (result !== null && typeof result === 'object' && 'status' in result) {
      return { ok: true, value: result }
    }
    return result
  }
  if (method === 'paper.properties.batch') {
    if (state.nextBatchReject !== null) {
      const reject = state.nextBatchReject
      state.nextBatchReject = null
      await new Promise<void>((resolve) => setTimeout(resolve, reject.delayMs))
      throw new Error(reject.message)
    }
    const selection =
      payload.selection !== null &&
      typeof payload.selection === 'object' &&
      !Array.isArray(payload.selection)
        ? (payload.selection as Record<string, unknown>)
        : undefined
    const scope = mockScopes.get(String(selection?.token ?? ''))
    if (scope === undefined || !scope.active || selection?.criteriaHash !== scope.criteriaHash) {
      return {
        ok: false,
        error: {
          code: 'ERR_SELECTION_STALE',
          message: '筛选范围已变化，请刷新论文列表后重新选择。',
        },
      }
    }
    const ids = Array.isArray(selection?.ids) ? selection.ids.map(String) : []
    if (
      ids.length === 0 ||
      ids.some((id) => !scope.matchedIds.has(id)) ||
      new Set(ids).size !== ids.length
    ) {
      return {
        ok: false,
        error: {
          code: 'ERR_SELECTION_INVALID',
          message: '选择集包含当前筛选范围之外的论文，未写入任何论文。',
        },
      }
    }
    const sharedDelta = Array.isArray(payload.delta)
      ? (payload.delta as Array<Record<string, unknown>>)
      : undefined
    const itemDeltas = Array.isArray(payload.itemDeltas)
      ? (payload.itemDeltas as Array<{ id?: unknown; delta?: unknown }>)
      : undefined
    const results: Array<Record<string, unknown>> = []
    let aborted: 'scope-changed' | 'cancelled' | undefined
    for (let index = 0; index < ids.length; index += 1) {
      const id = ids[index]!
      await new Promise<void>((resolve) => setTimeout(resolve, state.batchDelayMs))
      if (signal?.aborted) {
        aborted = 'cancelled'
        for (const rest of ids.slice(index)) {
          results.push({
            id: rest,
            status: 'skipped',
            reason: 'cancelled',
            message: '批量已取消，未写入',
          })
        }
        break
      }
      if (!scope.active) {
        aborted = 'scope-changed'
        for (const rest of ids.slice(index)) {
          results.push({
            id: rest,
            status: 'skipped',
            reason: 'scope-invalidated',
            message: '筛选范围已变化，未执行剩余批量',
          })
        }
        break
      }
      const paper = byId.get(id)
      if (paper === undefined) {
        results.push({
          id,
          status: 'skipped',
          reason: 'missing',
          message: '论文已不存在，未写入',
        })
        continue
      }
      if (!matches(scope.membership).some((candidate) => candidate.id === id)) {
        results.push({
          id,
          title: paper.title,
          status: 'skipped',
          reason: 'scope-changed',
          message: '已不在当前筛选范围，未写入',
        })
        continue
      }
      const failure = state.failNextBatchItem
      if (failure !== null && failure.id === id) {
        state.failNextBatchItem = null
        results.push({
          id,
          title: paper.title,
          status: 'failed',
          errorCode: failure.code,
          message: failure.message,
        })
        continue
      }
      const conflict = state.conflictNextBatchItem
      if (conflict !== null && conflict.id === id) {
        state.conflictNextBatchItem = null
        results.push({
          id,
          title: paper.title,
          status: 'conflict',
          errorCode: conflict.code,
          message: conflict.message,
        })
        continue
      }
      const deltas =
        sharedDelta ??
        (Array.isArray(itemDeltas)
          ? (itemDeltas.find((entry) => entry.id === id)?.delta as
              | Array<Record<string, unknown>>
              | undefined)
          : undefined)
      if (!Array.isArray(deltas) || deltas.length === 0) {
        results.push({
          id,
          title: paper.title,
          status: 'failed',
          errorCode: 'ERR_VALIDATION',
          message: '缺少增量修改',
        })
        continue
      }
      try {
        const changed = applyMockBatchDeltas(paper, deltas)
        if (changed) {
          state.itemWrites.push({
            id,
            deltas: JSON.parse(JSON.stringify(deltas)) as Array<Record<string, unknown>>,
          })
        }
        results.push({ id, title: paper.title, status: changed ? 'saved' : 'unchanged' })
      } catch (error) {
        results.push({
          id,
          title: paper.title,
          status: 'failed',
          errorCode: 'ERR_VALIDATION',
          message: error instanceof Error ? error.message : String(error),
        })
      }
    }
    const value = { items: results, ...(aborted === undefined ? {} : { aborted }) }
    state.lastBatchResult = value
    return { ok: true, value }
  }
  if (method.startsWith('import.')) {
    const result = handleUploadRpc(method, payload, seq)
    if (result !== undefined) return result
  }
  return { ok: true, value: undefined }
}

const connection = {
  rpc: {
    call: async (
      _channel: string,
      method: string,
      payload?: Record<string, unknown>,
      signal?: AbortSignal,
    ) => {
      const seq = ++state.seq
      const entry: RpcLogEntry = {
        seq,
        method,
        payload: JSON.parse(JSON.stringify(payload ?? {})) as Record<string, unknown>,
        finished: false,
      }
      state.logs.push(entry)
      await Promise.resolve()
      try {
        const result = await handleRpc(method, payload ?? {}, seq, signal)
        entry.finished = true
        return result
      } catch (error) {
        entry.finished = true
        throw error
      }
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
  const workspace = React.createElement(LibraryWorkspace, {
    connection,
    importProgress,
    onOpen: () => {},
    onOpenObsidian: () => {},
    onImportFiles: async (files: FileList | File[]) => {
      const list = Array.from(files)
      if (state.importDelayMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, state.importDelayMs))
      }
      return await mockImportFiles(list, setImportProgress)
    },
    onImportPath: () => {},
    onImportFolder: () => {},
  })
  if (!hostFixture) return workspace
  return React.createElement(
    'div',
    {
      id: 'host-shell',
      style: {
        display: 'flex',
        width: '100%',
        height: '100vh',
        boxSizing: 'border-box',
        background: '#eef0f3',
        overflow: 'hidden',
      },
    },
    React.createElement(
      'aside',
      {
        id: 'host-sidebar',
        'aria-label': '模拟外层侧栏',
        style: {
          flex: '0 0 auto',
          width: `${hostSidebarWidth}px`,
          minWidth: 0,
          boxSizing: 'border-box',
          padding: '16px 12px',
          background: '#e5e7eb',
          borderRight: '1px solid #d0d5dd',
          fontSize: 12,
          color: '#475467',
        },
      },
      '外层侧栏',
    ),
    React.createElement(
      'div',
      {
        id: 'host-panel',
        style: {
          flex: '1 1 auto',
          minWidth: 0,
          height: '100vh',
          boxSizing: 'border-box',
          padding: `24px ${hostPaddingX}px 64px`,
          overflowY: 'auto',
          overflowX: 'hidden',
        },
      },
      workspace,
    ),
  )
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
  mutatePaper(
    id: string,
    patch: Partial<{
      title: string
      tags: string[]
      status: PaperSeed['status']
      lastPage: number
    }>,
  ): void
  paperState(id: string): {
    id: string
    title: string
    tags: string[]
    status: PaperSeed['status']
    lastPage: number
  } | null
  setBatchDelay(ms: number): void
  setQueryDelay(ms: number): void
  setOmitSelectionScope(value: boolean): void
  rejectNextBatch(delayMs: number, message: string): void
  failNextBatchItem(id: string, failure: { code: string; message: string }): void
  conflictNextBatchItem(id: string, conflict: { code: string; message: string }): void
  sendBatch(
    selection: { token: string; criteriaHash: string; ids: string[] },
    payload: { delta?: unknown[]; itemDeltas?: Array<{ id: string; delta: unknown[] }> },
  ): Promise<unknown>
  failNextQuery(count?: number): void
  failNextQueryError(code: string, message: string): void
  deletePaper(id: string): void
  setVaultRoot(root: string): void
  setUpdateDelay(ms: number): void
  setImportDelay(ms: number): void
  failNextBaseStatus(message: string): void
  setBaseStatus(
    status: {
      relativePath: string
      state: 'missing' | 'installed' | 'modified' | 'blocked'
      canInstall: boolean
      message: string
    } | null,
  ): void
  failNextUpdate(message: string): void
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
    batchCalls: RpcLogEntry[]
    itemWrites: MockItemWrite[]
    lastScope: { token: string; criteriaHash: string; totalMatched: number } | null
    lastBatchResult: unknown
    paperStates: Record<
      string,
      { id: string; title: string; tags: string[]; status: PaperSeed['status']; lastPage: number }
    >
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
  mutatePaper(id, patch) {
    const paper = byId.get(id)
    if (paper === undefined) return
    if (patch.title !== undefined) paper.title = patch.title
    if (patch.tags !== undefined) paper.tags = [...patch.tags]
    if (patch.status !== undefined) paper.status = patch.status
    if (patch.lastPage !== undefined) paper.lastPage = patch.lastPage
  },
  paperState(id) {
    const paper = byId.get(id)
    return paper === undefined
      ? null
      : {
          id: paper.id,
          title: paper.title,
          tags: [...paper.tags],
          status: paper.status,
          lastPage: paper.lastPage,
        }
  },
  setBatchDelay(ms) {
    if (Number.isFinite(ms) && ms >= 0) state.batchDelayMs = Math.trunc(ms)
  },
  setQueryDelay(ms) {
    if (Number.isFinite(ms) && ms >= 0) state.queryDelayMs = Math.trunc(ms)
  },
  setOmitSelectionScope(value) {
    state.omitSelectionScope = value === true
  },
  rejectNextBatch(delayMs, message) {
    if (Number.isFinite(delayMs) && delayMs >= 0) {
      state.nextBatchReject = { delayMs: Math.trunc(delayMs), message }
    }
  },
  failNextBatchItem(id, failure) {
    state.failNextBatchItem = { id, code: failure.code, message: failure.message }
  },
  conflictNextBatchItem(id, conflict) {
    state.conflictNextBatchItem = { id, code: conflict.code, message: conflict.message }
  },
  async sendBatch(selection, payload) {
    return await connection.rpc.call('/research-desk', 'paper.properties.batch', {
      selection,
      ...payload,
    })
  },
  failNextQuery(count = 1) {
    state.failQueries = Math.max(0, Math.trunc(count))
  },
  failNextQueryError(code, message) {
    state.nextQueryError = { code, message }
  },
  deletePaper(id) {
    const index = papers.findIndex((paper) => paper.id === id)
    if (index >= 0) papers.splice(index, 1)
    byId.delete(id)
  },
  setVaultRoot(root) {
    vault.root = root
  },
  setUpdateDelay(ms) {
    state.updateDelayMs = Number.isFinite(ms) && ms >= 0 ? Math.trunc(ms) : 0
  },
  setImportDelay(ms) {
    state.importDelayMs = Number.isFinite(ms) && ms >= 0 ? Math.trunc(ms) : 0
  },
  failNextBaseStatus(message) {
    state.failNextBaseStatusMessage = message
  },
  setBaseStatus(status) {
    state.baseStatus = status === null ? null : { ...status }
  },
  failNextUpdate(message) {
    state.failNextUpdateMessage = message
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
      batchCalls: state.logs
        .filter((entry) => entry.method === 'paper.properties.batch')
        .map((entry) => ({ ...entry })),
      itemWrites: JSON.parse(JSON.stringify(state.itemWrites)) as MockItemWrite[],
      lastScope: state.lastScope === null ? null : { ...state.lastScope },
      lastBatchResult:
        state.lastBatchResult === null
          ? null
          : (JSON.parse(JSON.stringify(state.lastBatchResult)) as unknown),
      paperStates: Object.fromEntries(
        [...byId.entries()].map(([id, paper]) => [
          id,
          {
            id: paper.id,
            title: paper.title,
            tags: [...paper.tags],
            status: paper.status,
            lastPage: paper.lastPage,
          },
        ]),
      ),
      logs: state.logs.map((entry) => ({ ...entry })),
    }
  },
}

;(window as unknown as { __RD_LIB_TEST__?: LibraryTestApi }).__RD_LIB_TEST__ = api

mount()
