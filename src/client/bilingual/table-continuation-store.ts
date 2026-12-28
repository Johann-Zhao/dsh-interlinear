import type { BilingualPageModel } from './model.js'
import { applyTableContinuationLinks } from './table-regions.js'

export interface TablePageAttachment {
  paperId: string
  bytes: Uint8Array
  page: number
  /** Pinned PDF content identity when available (Workbench index); fixtures may omit it. */
  documentKey?: string
  model: BilingualPageModel
}

export interface TablePageIdentity {
  paperId: string
  bytes: Uint8Array
  page: number
  documentKey?: string
}

export interface PrefetchTablePageAttachment {
  paperId: string
  bytes: Uint8Array
  page: number
  documentKey?: string
  load: () => Promise<BilingualPageModel>
  isCurrent: () => boolean
}

/** Parent/session prefetch keeps only the latest few previous-page models, never the whole book. */
export const MAX_PREFETCHED_TABLE_MODELS = 2

interface TableContinuationView {
  subscribe: (listener: () => void) => () => void
  getVersion: () => number
}

interface InFlightPrefetch {
  token: number
  generation: number
  promise: Promise<void>
}

interface TableContinuationStore extends TableContinuationView {
  /** Models owned by mounted MirrorPage instances in this per-paper session. */
  pages: Map<number, TablePageAttachment>
  /** Bounded LRU of parent-prefetched previous-page models for pages not mounted yet. */
  prefetched: Map<string, TablePageAttachment>
  inFlight: Map<string, InFlightPrefetch>
  listeners: Set<() => void>
  version: number
  generation: number
  nextToken: number
}

export interface TableContinuationStats {
  mountedPages: number[]
  prefetchedPages: number[]
  prefetchedCount: number
  inFlight: number
  generation: number
}

const tableAttachmentStores = new WeakMap<object, TableContinuationStore>()
const bytesIds = new WeakMap<Uint8Array, number>()
let nextBytesId = 0

function bytesIdentity(bytes: Uint8Array): number {
  let id = bytesIds.get(bytes)
  if (id === undefined) {
    nextBytesId += 1
    id = nextBytesId
    bytesIds.set(bytes, id)
  }
  return id
}

/** Identity key for prefetch dedupe/LRU: document identity, byte object identity and page. */
function prefetchKey(input: {
  paperId: string
  bytes: Uint8Array
  page: number
  documentKey?: string
}): string {
  return `${input.paperId}\u0000${input.documentKey ?? ''}\u0000${bytesIdentity(input.bytes)}\u0000${input.page}`
}

function sameDocumentIdentity(
  left: { paperId: string; bytes: Uint8Array; documentKey?: string },
  right: { paperId: string; bytes: Uint8Array; documentKey?: string },
): boolean {
  return (
    left.paperId === right.paperId &&
    left.bytes === right.bytes &&
    (left.documentKey ?? '') === (right.documentKey ?? '')
  )
}

function createTableContinuationStore(): TableContinuationStore {
  const store: TableContinuationStore = {
    pages: new Map(),
    prefetched: new Map(),
    inFlight: new Map(),
    listeners: new Set(),
    version: 0,
    generation: 0,
    nextToken: 0,
    subscribe: (listener) => {
      store.listeners.add(listener)
      return () => {
        store.listeners.delete(listener)
      }
    },
    getVersion: () => store.version,
  }
  return store
}

function tableAttachmentStore(memoCache: object): TableContinuationStore {
  let store = tableAttachmentStores.get(memoCache)
  if (store === undefined) {
    store = createTableContinuationStore()
    tableAttachmentStores.set(memoCache, store)
  }
  return store
}

function notifyTableContinuationStore(store: TableContinuationStore): void {
  store.version += 1
  for (const listener of [...store.listeners]) {
    try {
      listener()
    } catch {
      // A stale mounted page must not prevent another page's link refresh.
    }
  }
}

/** Stable external-store view for MirrorPage's useSyncExternalStore subscription. */
export function getTableContinuationView(memoCache: object): TableContinuationView {
  return tableAttachmentStore(memoCache)
}

export function tableContinuationStoreStats(memoCache: object): TableContinuationStats {
  const store = tableAttachmentStores.get(memoCache)
  if (store === undefined) {
    return { mountedPages: [], prefetchedPages: [], prefetchedCount: 0, inFlight: 0, generation: 0 }
  }
  return {
    mountedPages: [...store.pages.keys()].sort((first, second) => first - second),
    prefetchedPages: [...store.prefetched.values()]
      .map((entry) => entry.page)
      .sort((first, second) => first - second),
    prefetchedCount: store.prefetched.size,
    inFlight: store.inFlight.size,
    generation: store.generation,
  }
}

/** Mounted MirrorPage registers its base model here for sibling/later page link resolution. */
export function registerTablePageAttachment(
  memoCache: object,
  attachment: TablePageAttachment,
): void {
  const store = tableAttachmentStore(memoCache)
  const previous = store.pages.get(attachment.page)
  if (
    previous !== undefined &&
    sameDocumentIdentity(previous, attachment) &&
    previous.model === attachment.model
  ) {
    return
  }
  store.pages.set(attachment.page, { ...attachment })
  // A mounted model owns this page now; drop the duplicate prefetched copy.
  const key = prefetchKey(attachment)
  if (store.prefetched.has(key)) store.prefetched.delete(key)
  notifyTableContinuationStore(store)
}

/** Read a parent-prefetched previous-page model when its MirrorPage mounts later. */
export function lookupPrefetchedTablePageModel(
  memoCache: object,
  identity: TablePageIdentity,
): BilingualPageModel | undefined {
  const store = tableAttachmentStores.get(memoCache)
  if (store === undefined) return undefined
  const entry = store.prefetched.get(prefetchKey(identity))
  if (entry === undefined || entry.page !== identity.page) return undefined
  if (!sameDocumentIdentity(entry, identity)) return undefined
  return entry.model
}

/**
 * T05 parent/session prefetch: parse only the requested page model and retain
 * it (bounded LRU) for cross-page table continuation. No translation session
 * or RPC is created; failures are swallowed so callers fall back to no badge.
 * On clear/paper/document change, `isCurrent` plus the store generation reject
 * late results; mounted/prefetched models never cross document identity.
 */
export function prefetchTablePageAttachment(
  memoCache: object,
  input: PrefetchTablePageAttachment,
): Promise<void> {
  if (!Number.isInteger(input.page) || input.page < 1) return Promise.resolve()
  const store = tableAttachmentStore(memoCache)
  const mounted = store.pages.get(input.page)
  if (mounted !== undefined && sameDocumentIdentity(mounted, input)) return Promise.resolve()
  const key = prefetchKey(input)
  const cached = store.prefetched.get(key)
  if (cached !== undefined && cached.page === input.page && sameDocumentIdentity(cached, input)) {
    // Refresh LRU position without starting another parse.
    store.prefetched.delete(key)
    store.prefetched.set(key, cached)
    return Promise.resolve()
  }
  const existing = store.inFlight.get(key)
  if (existing !== undefined) return existing.promise
  const generation = store.generation
  const token = store.nextToken + 1
  store.nextToken = token
  const promise = Promise.resolve()
    .then(() => input.load())
    .then((model) => {
      if (store.generation !== generation) return
      if (store.inFlight.get(key)?.token !== token) return
      if (!input.isCurrent()) return
      const mountedNow = store.pages.get(input.page)
      if (mountedNow !== undefined && sameDocumentIdentity(mountedNow, input)) return
      store.prefetched.delete(key)
      store.prefetched.set(key, {
        paperId: input.paperId,
        bytes: input.bytes,
        page: input.page,
        ...(input.documentKey === undefined ? {} : { documentKey: input.documentKey }),
        model,
      })
      while (store.prefetched.size > MAX_PREFETCHED_TABLE_MODELS) {
        const oldest = store.prefetched.keys().next().value
        if (oldest === undefined) break
        store.prefetched.delete(oldest)
      }
      notifyTableContinuationStore(store)
    })
    .catch(() => {
      // Failure-safe: no prefetched model means no continuation badge; never surface a parse error.
    })
    .finally(() => {
      if (store.inFlight.get(key)?.token === token) store.inFlight.delete(key)
    })
  store.inFlight.set(key, { token, generation, promise })
  return promise
}

/** Pure link resolution over same-document mounted + bounded prefetched page models. */
export function linkedTablePageModel(
  memoCache: object,
  input: TablePageIdentity & { base: BilingualPageModel },
): BilingualPageModel {
  const store = tableAttachmentStore(memoCache)
  const models = new Map<number, BilingualPageModel>()
  for (const attachment of store.prefetched.values()) {
    if (attachment.page === input.page) continue
    if (!sameDocumentIdentity(attachment, input)) continue
    models.set(attachment.page, attachment.model)
  }
  for (const attachment of store.pages.values()) {
    if (attachment.page === input.page) continue
    if (!sameDocumentIdentity(attachment, input)) continue
    models.set(attachment.page, attachment.model)
  }
  models.set(input.page, input.base)
  const linked = applyTableContinuationLinks(
    [...models.values()].sort((first, second) => first.page - second.page),
  )
  return linked.find((model) => model.page === input.page) ?? input.base
}

/** Switching paper/vault/document clears all attachments and invalidates pending prefetches. */
export function clearTableContinuationStore(memoCache: object): void {
  const store = tableAttachmentStores.get(memoCache)
  if (store === undefined) return
  store.pages.clear()
  store.prefetched.clear()
  store.inFlight.clear()
  store.generation += 1
  notifyTableContinuationStore(store)
}
