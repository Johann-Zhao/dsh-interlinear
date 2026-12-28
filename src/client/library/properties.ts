/**
 * Pure property-editing rules: form values, dirty-field patches with captured
 * bases, quick deltas, the "待读 resets last page" confirmation, and the
 * conflict presentation helpers. No RPC or React lives here.
 */
import type { ReadingStatus } from '../../shared/vault.js'
import type {
  EditableProperty,
  PropertyConflict,
  PropertyDelta,
  PropertyPatch,
  PropertyUpdateRequest,
  PropertyUpdateResult,
  WorkspaceBatchSelection,
  WorkspaceBatchUpdateRequest,
  WorkspaceDetail,
} from '../../shared/workspace.js'

export const EDITABLE_FIELDS: readonly EditableProperty[] = [
  'title',
  'aliases',
  'authors',
  'year',
  'venue',
  'doi',
  'tags',
  'projects',
  'status',
]

export interface PropertyFormValues {
  title: string
  /** One alias per line. */
  aliases: string
  /** One author per line. */
  authors: string
  /** Raw text; an empty string means an unknown year (null on save). */
  year: string
  venue: string
  doi: string
  /** One tag per line, leading `#` is optional. */
  tags: string
  /** Canonical project keys selected in the form. */
  projects: string[]
  status: ReadingStatus
}

export type PropertyFormErrors = Partial<Record<EditableProperty, string>>

export interface NormalizedPropertyValues {
  title: string
  aliases: string[]
  authors: string[]
  year: number | null
  venue: string | null
  doi: string | null
  tags: string[]
  projects: string[]
  status: ReadingStatus
}

export type PropertyFormDetail = Pick<
  WorkspaceDetail,
  'title' | 'aliases' | 'authors' | 'year' | 'venue' | 'doi' | 'tags' | 'projects' | 'status'
>

export function propertyFormFromDetail(detail: PropertyFormDetail): PropertyFormValues {
  return {
    title: detail.title,
    aliases: detail.aliases.join('\n'),
    authors: detail.authors.join('\n'),
    year: detail.year === undefined ? '' : String(detail.year),
    venue: detail.venue ?? '',
    doi: detail.doi ?? '',
    tags: detail.tags.join('\n'),
    projects: detail.projects.map((project) => project.key),
    status: detail.status,
  }
}

export function sameFormValues(a: PropertyFormValues, b: PropertyFormValues): boolean {
  return (
    a.title === b.title &&
    a.aliases === b.aliases &&
    a.authors === b.authors &&
    a.year === b.year &&
    a.venue === b.venue &&
    a.doi === b.doi &&
    a.tags === b.tags &&
    a.status === b.status &&
    a.projects.length === b.projects.length &&
    a.projects.every((key, index) => key === b.projects[index])
  )
}

export interface ParseLineListOptions {
  /** Tags may be typed as `#tag`; the canonical value has no leading hashes. */
  stripLeadingHash?: boolean
}

/** Split a one-item-per-line textarea; trim, drop blanks and de-duplicate in order. */
export function parseLineList(value: string, options: ParseLineListOptions = {}): string[] {
  const result: string[] = []
  for (const rawLine of value.split(/\r?\n|\r/)) {
    let item = rawLine.trim()
    if (options.stripLeadingHash === true) item = item.replace(/^#+/, '').trim()
    if (item.length === 0 || result.includes(item)) continue
    result.push(item)
  }
  return result
}

export type YearParseResult = { ok: true; value: number | null } | { ok: false; message: string }

const YEAR_ERROR = '发表年份应为四位整数（1000–2200），留空表示未知'

export function parseYearInput(value: string): YearParseResult {
  const text = value.trim()
  if (text.length === 0) return { ok: true, value: null }
  if (!/^\d{4}$/.test(text)) return { ok: false, message: YEAR_ERROR }
  const year = Number(text)
  if (!Number.isInteger(year) || year < 1000 || year > 2200) {
    return { ok: false, message: YEAR_ERROR }
  }
  return { ok: true, value: year }
}

export type NormalizeFormResult =
  | { ok: true; values: NormalizedPropertyValues }
  | { ok: false; errors: PropertyFormErrors }

export function normalizePropertyForm(form: PropertyFormValues): NormalizeFormResult {
  const errors: PropertyFormErrors = {}
  const title = form.title.trim()
  if (title.length === 0) errors.title = '题名不能为空'
  const year = parseYearInput(form.year)
  if (!year.ok) errors.year = year.message
  if (!['待读', '在读', '已读'].includes(form.status)) errors.status = '阅读状态不合法'
  if (Object.keys(errors).length > 0 || !year.ok) return { ok: false, errors }

  const venue = form.venue.trim()
  const doi = form.doi.trim()
  return {
    ok: true,
    values: {
      title,
      aliases: parseLineList(form.aliases),
      authors: parseLineList(form.authors),
      year: year.value,
      venue: venue.length > 0 ? venue : null,
      doi: doi.length > 0 ? doi : null,
      tags: parseLineList(form.tags, { stripLeadingHash: true }),
      projects: parseLineList(form.projects.join('\n')),
      status: form.status,
    },
  }
}

export function samePropertyValue(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (left === null || right === null || left === undefined || right === undefined) return false
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((item, index) => samePropertyValue(item, right[index]))
    )
  }
  if (typeof left === 'object' && typeof right === 'object') {
    return JSON.stringify(left) === JSON.stringify(right)
  }
  return false
}

export interface BuildPropertyPatchInput {
  detail: Pick<WorkspaceDetail, 'incompatibleFields'>
  /** Last-read `detail.bases` captured for this draft. */
  base: Record<string, unknown>
  form: PropertyFormValues
  /** Fields handled by a dedicated delta (for example status + resetLastPage). */
  skip?: readonly EditableProperty[]
}

export type PropertyPatchBuild =
  | { ok: true; changed: false; fields: [] }
  | {
      ok: true
      changed: true
      patch: PropertyPatch
      base: Record<string, unknown>
      fields: EditableProperty[]
    }
  | { ok: false; errors: PropertyFormErrors }

/**
 * Only fields whose draft value differs from the captured base are submitted.
 * Each of those fields carries its own captured base value. Incompatible
 * fields are never included even if a stale draft somehow differs.
 */
export function buildPropertyPatch(input: BuildPropertyPatchInput): PropertyPatchBuild {
  const normalized = normalizePropertyForm(input.form)
  if (!normalized.ok) return { ok: false, errors: normalized.errors }
  const values = normalized.values
  const patch: Record<string, unknown> = {}
  const baseOut: Record<string, unknown> = {}
  const fields: EditableProperty[] = []
  for (const field of EDITABLE_FIELDS) {
    if (input.skip?.includes(field) === true) continue
    if (input.detail.incompatibleFields.includes(field)) continue
    const value: unknown = values[field]
    const baseValue = input.base[field]
    if (samePropertyValue(value, baseValue)) continue
    patch[field] = value
    baseOut[field] = baseValue
    fields.push(field)
  }
  if (fields.length === 0) return { ok: true, changed: false, fields: [] }
  return {
    ok: true,
    changed: true,
    patch: patch as PropertyPatch,
    base: baseOut,
    fields,
  }
}

// --- Quick status changes and the 待读 reset prompt -------------------------

export interface StatusBaseline {
  status: ReadingStatus
  lastPage: number | null
}

export function quickStatusDelta(
  status: ReadingStatus,
  options: { resetLastPage?: boolean; baseline: StatusBaseline },
): PropertyDelta[] {
  const baseline = {
    expectedStatus: options.baseline.status,
    expectedLastPage: options.baseline.lastPage,
  }
  if (status === '待读' && options.resetLastPage === true) {
    return [{ op: 'set-status', status, resetLastPage: true, ...baseline }]
  }
  return [{ op: 'set-status', status, ...baseline }]
}

export function needsResetPagePrompt(
  targetStatus: ReadingStatus,
  lastPage: number | undefined | null,
): boolean {
  return (
    targetStatus === '待读' &&
    typeof lastPage === 'number' &&
    Number.isFinite(lastPage) &&
    Math.trunc(lastPage) > 1
  )
}

export type StatusChangePlan =
  | { kind: 'unchanged' }
  | { kind: 'apply'; delta: PropertyDelta[] }
  | { kind: 'confirm-reset'; delta: PropertyDelta[] }

/**
 * Plan a quick status change from the detail header or a row menu.
 * Going back to 待读 after reading past page 1 always asks first; the caller
 * writes only after the user confirms with `resetLastPage: true`.
 */
export function planStatusChange(
  target: ReadingStatus,
  current: ReadingStatus,
  lastPage?: number | null,
): StatusChangePlan {
  if (target === current) return { kind: 'unchanged' }
  const baseline: StatusBaseline = { status: current, lastPage: lastPage ?? null }
  if (needsResetPagePrompt(target, lastPage)) {
    return { kind: 'confirm-reset', delta: quickStatusDelta(target, { baseline }) }
  }
  return { kind: 'apply', delta: quickStatusDelta(target, { baseline }) }
}

export interface PropertyResetContinuation {
  /** Delta to send with `resetLastPage: true` after the user confirms. */
  statusDelta: PropertyDelta[]
  /** Baseline observed when the reset prompt opened. */
  statusBaseline: StatusBaseline
  /** Other changed fields, submitted as a second patch after the delta succeeds. */
  patch?: PropertyPatch
  base?: Record<string, unknown>
  fields?: EditableProperty[]
}

export type PropertySavePlan =
  | { kind: 'invalid'; errors: PropertyFormErrors }
  | { kind: 'unchanged' }
  | {
      kind: 'patch'
      patch: PropertyPatch
      base: Record<string, unknown>
      fields: EditableProperty[]
    }
  | ({ kind: 'ask-reset' } & PropertyResetContinuation)

/**
 * Decide what saving the property form would submit.
 *
 * - invalid input never reaches the server;
 * - a draft equal to the captured base is "unchanged";
 * - a status change to 待读 with lastPage > 1 asks first and keeps any other
 *   changed fields for the continuation after the confirmed reset delta.
 */
export function planPropertySave(
  detail: Pick<WorkspaceDetail, 'incompatibleFields' | 'lastPage'>,
  base: Record<string, unknown>,
  form: PropertyFormValues,
): PropertySavePlan {
  const normalized = normalizePropertyForm(form)
  if (!normalized.ok) return { kind: 'invalid', errors: normalized.errors }
  const statusChanged = !samePropertyValue(normalized.values.status, base.status)
  if (statusChanged && needsResetPagePrompt(normalized.values.status, detail.lastPage)) {
    const statusBaseline: StatusBaseline = {
      status: base.status as ReadingStatus,
      lastPage: detail.lastPage ?? null,
    }
    const rest = buildPropertyPatch({ detail, base, form, skip: ['status'] })
    if (!rest.ok) return { kind: 'invalid', errors: rest.errors }
    if (rest.changed) {
      return {
        kind: 'ask-reset',
        statusDelta: quickStatusDelta('待读', { baseline: statusBaseline }),
        statusBaseline,
        patch: rest.patch,
        base: rest.base,
        fields: rest.fields,
      }
    }
    return {
      kind: 'ask-reset',
      statusDelta: quickStatusDelta('待读', { baseline: statusBaseline }),
      statusBaseline,
    }
  }
  const built = buildPropertyPatch({ detail, base, form })
  if (!built.ok) return { kind: 'invalid', errors: built.errors }
  if (!built.changed) return { kind: 'unchanged' }
  return { kind: 'patch', patch: built.patch, base: built.base, fields: built.fields }
}

export function buildDeltaRequest(id: string, delta: PropertyDelta[]): PropertyUpdateRequest {
  return { id, delta }
}

/** D02: copy the explicit selection and one of the supported batch delta shapes. */
export function buildBatchRequest(
  selection: WorkspaceBatchSelection,
  payload:
    | { delta: PropertyDelta[]; itemDeltas?: undefined }
    | { itemDeltas: Array<{ id: string; delta: PropertyDelta[] }>; delta?: undefined },
): WorkspaceBatchUpdateRequest {
  const copiedSelection: WorkspaceBatchSelection = {
    token: selection.token,
    criteriaHash: selection.criteriaHash,
    ids: [...selection.ids],
  }
  if (payload.delta !== undefined) {
    return {
      selection: copiedSelection,
      delta: payload.delta.map((delta) => ({ ...delta })),
    }
  }
  return {
    selection: copiedSelection,
    itemDeltas: payload.itemDeltas.map((item) => ({
      id: item.id,
      delta: item.delta.map((delta) => ({ ...delta })),
    })),
  }
}

export function buildPatchRequest(
  id: string,
  patch: PropertyPatch,
  base: Record<string, unknown>,
): PropertyUpdateRequest {
  return { id, patch, base }
}

// --- Quick deltas and batch operations --------------------------------------

export function normalizeTag(value: string): string {
  return value.trim().replace(/^#+/, '').trim()
}

export function addTagDelta(value: string): PropertyDelta[] {
  const tag = normalizeTag(value)
  return tag.length > 0 ? [{ op: 'add-tag', value: tag }] : []
}

export function addProjectDelta(project: string): PropertyDelta[] {
  const key = project.trim()
  return key.length > 0 ? [{ op: 'add-project', project: key }] : []
}

export function removeProjectDelta(project: string): PropertyDelta[] {
  const key = project.trim()
  return key.length > 0 ? [{ op: 'remove-project', project: key }] : []
}

export type BatchOperation =
  | { kind: 'add-project'; project: string }
  | { kind: 'add-tag'; tag: string }
  | { kind: 'mark-read' }

/** Deltas for one paper in a batch; `undefined` when the input is empty. */
export function batchDeltasFor(
  operation: BatchOperation,
  baseline?: StatusBaseline,
): PropertyDelta[] | undefined {
  switch (operation.kind) {
    case 'add-project': {
      const delta = addProjectDelta(operation.project)
      return delta.length > 0 ? delta : undefined
    }
    case 'add-tag': {
      const delta = addTagDelta(operation.tag)
      return delta.length > 0 ? delta : undefined
    }
    case 'mark-read':
      return baseline === undefined ? undefined : quickStatusDelta('已读', { baseline })
  }
}

export interface UpdateOutcomeSummary {
  ok: boolean
  message: string
}

export function summarizeUpdateResult(
  result: Pick<PropertyUpdateResult, 'status'>,
  texts: { saved: string; unchanged: string; conflict?: string },
): UpdateOutcomeSummary {
  if (result.status === 'saved') return { ok: true, message: texts.saved }
  if (result.status === 'unchanged') return { ok: true, message: texts.unchanged }
  return { ok: false, message: texts.conflict ?? '与当前内容冲突，未写入' }
}

// --- Conflict display -------------------------------------------------------

function itemToText(item: unknown): string {
  if (typeof item === 'string') return item
  if (typeof item === 'number' || typeof item === 'boolean') return String(item)
  if (item === null || item === undefined) return ''
  try {
    return JSON.stringify(item) ?? String(item)
  } catch {
    return String(item)
  }
}

/** Human-readable value for a conflict row ("当前值" / "你的值"). */
export function formatConflictValue(field: EditableProperty, value: unknown): string {
  if (value === null || value === undefined) return '（空）'
  if (Array.isArray(value)) {
    if (value.length === 0) return '（空）'
    const separator = field === 'authors' || field === 'aliases' || field === 'tags' ? '、' : '\n'
    return value.map(itemToText).join(separator)
  }
  if (typeof value === 'string') return value.length > 0 ? value : '（空）'
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return itemToText(value) || '（空）'
}

/** Exactly the text placed on the clipboard by "复制我的值". */
export function propertyValueForClipboard(field: EditableProperty, value: unknown): string {
  if (value === null || value === undefined) return ''
  if (Array.isArray(value))
    return value
      .map(itemToText)
      .filter((item) => item.length > 0)
      .join('\n')
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return itemToText(value)
}

export function rebuildConflictDraft(
  conflict: PropertyConflict,
  form: PropertyFormValues,
): PropertyFormValues {
  // The conflict already carries the server-normalized draft. Keep this helper
  // for callers that want a form snippet; the panel itself renders `conflict`.
  return { ...form }
}
