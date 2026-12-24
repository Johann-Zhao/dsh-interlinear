/**
 * Per-paper, in-memory drafts for the library property form.
 *
 * A draft is bound to its paper id and carries the server baseline captured
 * when editing started (`formBase`), plus the initial normalized form for
 * dirty checks. Drafts live on the per-connection LibrarySession, never in
 * persistent storage, and are reconciled against fresh details whenever a
 * paper is reloaded.
 */
import type { WorkspaceDetail } from '../../shared/workspace.js'
import { type PropertyFormValues, propertyFormFromDetail, sameFormValues } from './properties.js'

export interface PropertyDraft {
  readonly paperId: string
  readonly form: PropertyFormValues
  readonly formInitial: PropertyFormValues
  readonly formBase: Record<string, unknown>
  /** True once the user changed any field, even if it was reverted to the same text. */
  readonly edited: boolean
}

export interface PropertyFormState {
  formId: string | null
  form: PropertyFormValues | null
  formInitial: PropertyFormValues | null
  formBase: Record<string, unknown> | null
  formEdited: boolean
}

export type PropertyFormDetailInput = Pick<
  WorkspaceDetail,
  | 'id'
  | 'title'
  | 'aliases'
  | 'authors'
  | 'year'
  | 'venue'
  | 'doi'
  | 'tags'
  | 'projects'
  | 'status'
  | 'bases'
>

export function clonePropertyFormValues(form: PropertyFormValues): PropertyFormValues {
  return { ...form, projects: [...form.projects] }
}

function cloneDraft(draft: PropertyDraft): PropertyDraft {
  return {
    paperId: draft.paperId,
    form: clonePropertyFormValues(draft.form),
    formInitial: clonePropertyFormValues(draft.formInitial),
    formBase: { ...draft.formBase },
    edited: draft.edited,
  }
}

export function isPropertyFormDirty(
  state: Pick<PropertyFormState, 'form' | 'formInitial'>,
): boolean {
  return (
    state.form !== null &&
    state.formInitial !== null &&
    !sameFormValues(state.form, state.formInitial)
  )
}

/**
 * Snapshot only edited or dirty forms. A clean, untouched form returns null
 * and must not create or keep a draft.
 */
export function createPropertyDraft(state: PropertyFormState): PropertyDraft | null {
  const { formId, form, formInitial, formBase } = state
  if (formId === null || form === null || formInitial === null || formBase === null) return null
  const dirty = !sameFormValues(form, formInitial)
  if (!dirty && !state.formEdited) return null
  return {
    paperId: formId,
    form: clonePropertyFormValues(form),
    formInitial: clonePropertyFormValues(formInitial),
    formBase: { ...formBase },
    edited: state.formEdited || dirty,
  }
}

export function propertyDraftFormState(draft: PropertyDraft): PropertyFormState {
  return {
    formId: draft.paperId,
    form: clonePropertyFormValues(draft.form),
    formInitial: clonePropertyFormValues(draft.formInitial),
    formBase: { ...draft.formBase },
    formEdited: draft.edited,
  }
}

export function propertyDetailFormState(detail: PropertyFormDetailInput): PropertyFormState {
  const form = propertyFormFromDetail(detail)
  return {
    formId: detail.id,
    form,
    formInitial: clonePropertyFormValues(form),
    formBase: { ...detail.bases },
    formEdited: false,
  }
}

export interface ReconcilePropertyFormInput {
  detail: PropertyFormDetailInput
  current: PropertyFormState
  /** Draft stored for this paper id (if any); drafts for other papers must not be passed. */
  draft?: PropertyDraft
  /** Explicit reset/discard or a successful save: always take the server detail. */
  force?: boolean
}

export interface ReconcilePropertyFormResult {
  state: PropertyFormState
  source: 'current' | 'draft' | 'detail'
}

/**
 * Decide what the property form should show when a detail arrives.
 *
 * - An explicit reset (`force`) always replaces the form with the detail.
 * - A currently edited/dirty form for the same paper is never overwritten by
 *   an external detail refresh; its fields, baseline and errors stay.
 * - Otherwise, a saved draft for the same paper is restored verbatim, so
 *   switching papers / returning from the reader keeps the user's text and
 *   the original base used for conflict detection.
 * - Only when none of those apply does the fresh detail seed the form.
 */
export function reconcilePropertyForm(
  input: ReconcilePropertyFormInput,
): ReconcilePropertyFormResult {
  if (input.force === true) {
    return { state: propertyDetailFormState(input.detail), source: 'detail' }
  }
  const current = input.current
  if (
    current.formId === input.detail.id &&
    current.form !== null &&
    current.formInitial !== null &&
    current.formBase !== null &&
    (current.formEdited || isPropertyFormDirty(current))
  ) {
    return {
      state: {
        formId: current.formId,
        form: clonePropertyFormValues(current.form),
        formInitial: clonePropertyFormValues(current.formInitial),
        formBase: { ...current.formBase },
        formEdited: true,
      },
      source: 'current',
    }
  }
  if (input.draft !== undefined && input.draft.paperId === input.detail.id) {
    return { state: propertyDraftFormState(input.draft), source: 'draft' }
  }
  return { state: propertyDetailFormState(input.detail), source: 'detail' }
}

/** In-memory drafts keyed by paper id, scoped to one connection's session. */
export class PropertyDraftRegistry {
  private readonly drafts = new Map<string, PropertyDraft>()

  get(paperId: string): PropertyDraft | undefined {
    return this.drafts.get(paperId)
  }

  save(draft: PropertyDraft): PropertyDraft {
    const stored = cloneDraft(draft)
    this.drafts.set(stored.paperId, stored)
    return stored
  }

  /**
   * Persist `state` when it is edited or dirty; otherwise remove the draft for
   * the paper the complete clean form belongs to. Incomplete forms are ignored.
   */
  capture(state: PropertyFormState): PropertyDraft | null {
    const draft = createPropertyDraft(state)
    if (draft !== null) return this.save(draft)
    if (
      state.formId !== null &&
      state.form !== null &&
      state.formInitial !== null &&
      state.formBase !== null
    ) {
      this.drafts.delete(state.formId)
    }
    return null
  }

  discard(paperId: string): boolean {
    return this.drafts.delete(paperId)
  }

  clear(): void {
    this.drafts.clear()
  }

  keys(): string[] {
    return [...this.drafts.keys()]
  }

  size(): number {
    return this.drafts.size
  }
}
