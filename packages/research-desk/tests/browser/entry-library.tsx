/**
 * Browser test entry for LibraryWorkspace: real React component with an
 * in-page mock RPC. It seeds 120 papers so pagination, scroll restoration and
 * unsaved property drafts can be exercised across unmount/remount (the
 * library is unmounted while the reader is open).
 */
import * as React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { LibraryWorkspace } from '../../src/client/library-workspace'
import type { ClientConnection } from '../../src/shared/rpc'
import type {
  PropertyPatch,
  WorkspaceDetail,
  WorkspacePageResult,
  WorkspacePaper,
} from '../../src/shared/workspace'

interface PaperSeed {
  id: string
  title: string
  authors: string[]
  tags: string[]
  status: '待读'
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

const facets = {
  status: { 待读: 120, 在读: 0, 已读: 0 },
  flags: { 'with-summary': 0, 'with-highlights': 0, 'needs-info': 0 },
  tags: [{ tag: 'fixture', count: 120 }],
  projects: [],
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
    facets,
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
  if (payload.patch !== null && typeof payload.patch === 'object') {
    const patch = payload.patch as PropertyPatch
    if (typeof patch.title === 'string') paper.title = patch.title
    if (Array.isArray(patch.authors)) paper.authors = patch.authors.map(String)
    if (Array.isArray(patch.tags)) paper.tags = patch.tags.map(String)
  }
  return { status: 'saved', detail: toDetail(paper) }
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
  logs: RpcLogEntry[]
  errors: string[]
} = { seq: 0, query: 0, detail: 0, update: 0, logs: [], errors: [] }

window.addEventListener('error', (event) => {
  state.errors.push(String(event.message))
})
window.addEventListener('unhandledrejection', (event) => {
  state.errors.push(String(event.reason))
})

function handleRpc(method: string, payload: Record<string, unknown>, seq: number): unknown {
  if (method === 'library.query') {
    state.query += 1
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

let root: Root | null = null

function mount(): void {
  const element = document.getElementById('root')
  if (element === null) throw new Error('missing #root')
  if (root !== null) return
  root = createRoot(element)
  root.render(
    React.createElement(LibraryWorkspace, {
      connection,
      onOpen: () => {},
      onOpenObsidian: () => {},
      onImportFiles: () => {},
      onImportPath: () => {},
      onImportFolder: () => {},
    }),
  )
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
  snapshot(): {
    queryCalls: RpcLogEntry[]
    detailCalls: number
    updateCalls: number
    errors: string[]
    bodyText: string
    rows: number
    scrollTop: number
    titleValue: string | null
  }
}

const api: LibraryTestApi = {
  mount,
  unmount,
  rename(id, title) {
    const paper = byId.get(id)
    if (paper !== undefined) paper.title = title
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
      scrollTop: list?.scrollTop ?? 0,
      titleValue: input?.value ?? null,
    }
  },
}

;(window as unknown as { __RD_LIB_TEST__?: LibraryTestApi }).__RD_LIB_TEST__ = api

mount()
