/**
 * Plain-text block translation used by the readable mirror page.
 *
 * The RPC name (`translate.inline`) and the type prefix are kept for wire
 * compatibility with older clients, but the current client sends semantic
 * title/heading/body/caption blocks, not in-place glyph boxes. Geometry stays
 * entirely on the client: PDF points, fonts, figures and line breaks are
 * deliberately absent from requests and caches. A unit id identifies one
 * extracted block; it must never be reused for different source text.
 */
/** Overall deadline for translating one selected passage (client + Host). */
export const SELECTION_TRANSLATE_TIMEOUT_MS = 60_000
/** Deadline for the Host's optional model fallback when looking up one term. */
export const LOOKUP_MODEL_TIMEOUT_MS = 30_000

export interface TranslationStatusErrorInput {
  extractError?: string
  error?: string
  errorCode?: string
  refreshError?: string
  refreshErrorCode?: string
  firstFailedMessage?: string
}

export interface TranslationStatusError {
  error?: string
  errorCode?: string
}

/**
 * Pick the error text shown by the mirror page together with the structured
 * code of that exact source. Old snapshots have no codes and still yield the
 * same error string as before; a code is never attached to a different error.
 */
export function selectTranslationStatusError(
  input: TranslationStatusErrorInput,
): TranslationStatusError {
  const translationError = input.refreshError ?? input.error
  const error = input.extractError ?? translationError ?? input.firstFailedMessage
  if (error === undefined) return {}
  if (input.extractError !== undefined || translationError === undefined) return { error }
  const code = input.refreshError !== undefined ? input.refreshErrorCode : input.errorCode
  return code === undefined ? { error } : { error, errorCode: code }
}

export type InlineUnitKind = 'title' | 'heading' | 'body' | 'caption'

/** Policy for a terminology item extracted for one paper. */
export type TranslationTermPolicy = 'keep' | 'strict' | 'preferred'

export interface TranslationTerm {
  source: string
  /** Required for strict/preferred; absent for keep. */
  target?: string
  policy: TranslationTermPolicy
  /** Short sense or usage reminder; never shown in the translated page. */
  note?: string
}

/** Small, source-grounded translation brief for one paper. */
export interface TranslationBrief {
  domain: string
  focus: string
  terms: TranslationTerm[]
}

/**
 * T07: whether a response used a verified paper brief. `missing` means no
 * cached brief was available (for example a hot cache hit); `failed` means
 * preparation was attempted and produced no usable brief. Both fall back to
 * the generic academic recipe (`brief: undefined`). Older responses omit it.
 */
export type TranslationBriefStatus = 'ready' | 'missing' | 'failed'

/**
 * T03: opt-in progress phases before the first real model batch can answer.
 * A Host may return a synthetic `waitingPhase` result while it waits for the
 * cached recipe, paper brief, or first model batch. Clients must acknowledge
 * the phase on the next request; legacy clients omit `acceptWaitingPhases`
 * and keep the settled behavior without synthetic replies.
 */
export type InlineTranslationWaitingPhase = 'cache' | 'brief' | 'first-batch'

/** Text-only neighbours sent alongside a bounded translation batch. */
export interface InlineTranslationContext {
  section?: string
  before?: string[]
  after?: string[]
}

export interface InlineSourceUnit {
  id: string
  text: string
  kind: InlineUnitKind
}

export interface InlineTranslatedUnit extends InlineSourceUnit {
  zh?: string
}

export interface InlineTranslationRequest {
  id: string
  page: number
  extractionVersion: string
  /** Optional random correlation id for opt-in timing diagnostics only. */
  requestId?: string
  includeReferences?: boolean
  force?: boolean
  /**
   * T07b opt-in for deferred partial replies. Only newer clients that know
   * `pendingIds` may set this to true. Omitted/false keeps the legacy settled
   * reply: cached hits plus the remaining blocks generated in the same call,
   * never `pendingIds` (and never deferring a partial hit across requests).
   */
  acceptDeferredPartial?: boolean
  /**
   * T03 opt-in: the client understands synthetic `waitingPhase` replies and
   * will retry the same batch with `acknowledgedWaitingPhase`. Omitted/false
   * keeps the legacy single settled reply.
   */
  acceptWaitingPhases?: boolean
  /**
   * T03: the waiting phase the client has already shown; the next request may
   * perform that stage's actual work (cache inspection, brief preparation or
   * the first model batch) and either return the next phase or the real result.
   */
  acknowledgedWaitingPhase?: InlineTranslationWaitingPhase
  context?: InlineTranslationContext
  units: InlineSourceUnit[]
}

export interface InlineTranslationResult {
  page: number
  /** Translated units only; missing/invalid response items are omitted. */
  units: InlineTranslatedUnit[]
  /** Requested ids not contained in `units` (never accepted yet). */
  missingIds: string[]
  /**
   * T07 deferred partial response: ids that were not attempted in THIS reply
   * because other requested blocks came from cache. Callers should show the
   * accepted `units` now and request only these ids again. They are not
   * failures: never mark them failed or send the accepted blocks back to the
   * model. Absent for legacy replies and for settled results.
   */
  pendingIds?: string[]
  cached: boolean
  skipped?: 'references' | 'empty'
  /** Optional so older Hosts/clients remain wire-compatible (T07). */
  briefStatus?: TranslationBriefStatus
  /**
   * T03 synthetic progress reply: no units were attempted in this reply.
   * Always paired with empty `units`, and only sent when the request opted in
   * with `acceptWaitingPhases`. Clients show a fixed waiting label and resend
   * the same batch with `acknowledgedWaitingPhase`; missingIds here are not
   * failures and never receive a repair token.
   */
  waitingPhase?: InlineTranslationWaitingPhase
}

/**
 * Text-free reason a block was not accepted. `missing_output` is a protocol
 * failure (the model omitted the block), not a prose-quality judgment.
 */
export type InlineTranslationIssueCode =
  | 'untranslated'
  | 'missing_chinese'
  | 'missing_number'
  | 'missing_citation'
  | 'missing_keep_term'
  | 'missing_strict_term'
  | 'missing_output'

/** Structured failure detail; never carries the source or candidate text. */
export interface InlineTranslationIssue {
  code: InlineTranslationIssueCode
  message: string
  term?: string
}

/** One block still awaiting an accepted translation after staged checking. */
export interface InlineRejectedUnit {
  id: string
  issues: InlineTranslationIssue[]
  /** Checked candidates so far: 1 after the first pass, 2 after the single repair. */
  attempts?: number
}

/**
 * Text-free summary of why otherwise usable blocks could not all be produced.
 * Never carries source text, prompts, candidate translations or raw provider
 * messages; callers may show the message as the concrete failure reason.
 */
export interface InlineTranslationError {
  code: string
  message: string
}

/**
 * Result of one staged first pass. Passing blocks are already durable in the
 * page cache; rejected blocks are only summarized and can be repaired once
 * with the opaque, short-lived single-use token.
 */
export interface InlineTranslationAttemptResult extends InlineTranslationResult {
  rejected: InlineRejectedUnit[]
  repairToken?: string
  /**
   * Present when accepted/cached blocks are returned but a later batch ended
   * with a timeout, cancellation, unavailable model or other failure. The
   * remaining `missingIds` then have no repair token; use this safe summary as
   * their failure reason instead of a generic "model returned nothing".
   */
  error?: InlineTranslationError
}

/**
 * Result of the single targeted repair pass. `units` contains only blocks
 * newly accepted by this pass; blocks already accepted by the first pass stay
 * in the cache untouched.
 */
export interface InlineTranslationRepairResult extends InlineTranslationResult {
  id?: string
  rejected: InlineRejectedUnit[]
  /** Present only when the repair call itself failed, timed out or was aborted. */
  error?: InlineTranslationError
}

/**
 * Wire request for `translate.repair`. Only the opaque token is required;
 * optional paper/page assertions reject a token presented for another paper.
 */
export interface InlineTranslationRepairRequest {
  repairToken: string
  id?: string
  page?: number
  /** Random id of the page attempt this repair belongs to (diagnostics only). */
  requestId?: string
}
