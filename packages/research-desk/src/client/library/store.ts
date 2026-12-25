/**
 * In-memory, per-connection session for the library workspace.
 *
 * The parent may unmount the workspace while the reader is open. Keeping the
 * committed query, selection, active tab, scroll offset and last response here
 * makes "back to the library" restore the real working state without using
 * localStorage or any persistent storage.
 */
import type { ClientConnection } from '../../shared/rpc.js'
import type {
  WorkspaceDetail,
  WorkspacePageResult,
  WorkspacePaper,
} from '../../shared/workspace.js'
import { PropertyDraftRegistry } from './property-drafts.js'
import { createDefaultQueryState, type LibraryQueryState } from './query.js'
import { emptySelection, type LibrarySelection } from './selection.js'

export const DETAIL_TABS = ['notes', 'highlights', 'properties'] as const
export type DetailTab = (typeof DETAIL_TABS)[number]

export interface LibrarySession {
  query: LibraryQueryState
  selection: LibrarySelection
  /** Last paper shown in the detail pane; restored only when the server says it still matches. */
  lastViewedId?: string
  tab: DetailTab
  /** Pixel offset of the middle list's own scroll container. */
  scrollTop: number
  /** Last successful page (possibly stale after returning from the reader). */
  result: WorkspacePageResult | null
  /** First response of the current fresh snapshot (covers up to the loaded range after validation). */
  firstPage?: WorkspacePageResult
  /** Accumulated pages matching `query`. */
  items: WorkspacePaper[]
  /** Unsaved property form drafts keyed by paper id for this connection. */
  drafts: PropertyDraftRegistry
  detail: WorkspaceDetail | null
  detailId?: string
}

export function createLibrarySession(): LibrarySession {
  return {
    query: createDefaultQueryState(),
    selection: emptySelection(),
    tab: 'notes',
    scrollTop: 0,
    result: null,
    items: [],
    drafts: new PropertyDraftRegistry(),
    detail: null,
  }
}

export class LibrarySessionStore {
  private readonly byConnection = new WeakMap<object, LibrarySession>()
  private anonymous: LibrarySession | undefined

  /** Same connection object => same session; the object is not retained strongly. */
  get(connection?: ClientConnection): LibrarySession {
    if (connection === undefined) {
      if (this.anonymous === undefined) this.anonymous = createLibrarySession()
      return this.anonymous
    }
    let session = this.byConnection.get(connection)
    if (session === undefined) {
      session = createLibrarySession()
      this.byConnection.set(connection, session)
    }
    return session
  }

  /** Forget the remembered session for one connection (used when switching libraries). */
  clear(connection?: ClientConnection): void {
    if (connection === undefined) {
      this.anonymous = undefined
      return
    }
    this.byConnection.delete(connection)
  }
}

/** Module-level singleton: survives unmount/remount of LibraryWorkspace. */
export const librarySessionStore = new LibrarySessionStore()
