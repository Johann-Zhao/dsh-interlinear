/** First-pass 5C prefill: model proposes, the binder verifies, unbound items vanish. */
import { z } from 'zod'
import { appError } from '../../shared/errors.js'
import {
  type BinderStats,
  bindClaims,
  type PageSource,
  type RawClaim,
  type VerifiedClaim,
} from '../evidence/binder.js'
import { completeJson, type LlmTextPort } from '../llm/port.js'
import { buildFiveCUserPrompt, FIVEC_PROMPT_VERSION, FIVEC_SYSTEM } from '../llm/prompts.js'

const citationSchema = z.object({
  text: z.string().min(1),
  quote: z.string().min(4),
  page: z.number().int().positive(),
})

const responseSchema = z.object({
  category: z.string().min(1),
  context: z.array(citationSchema).max(8).default([]),
  contributions: z.array(citationSchema).max(8).default([]),
})

export interface FiveCInput {
  title: string
  pages: PageSource[]
  maxChars?: number
}

export interface FiveCDraft {
  category: string
  context: VerifiedClaim[]
  contributions: VerifiedClaim[]
  stats: BinderStats
  dropped: number
  promptVersion: string
  sentChars: number
  truncated: boolean
}

export interface FiveCDeps {
  llm: LlmTextPort
  model?: string
}

/**
 * Pre-fill the 5C card for the first pass.
 * Every returned item is bound to a verified page/quote; unbound items are dropped
 * and counted, never shown to the user (FR-EVID-02/03).
 */
export async function prefillFiveC(deps: FiveCDeps, input: FiveCInput): Promise<FiveCDraft> {
  const prompt = buildFiveCUserPrompt({
    title: input.title,
    pages: input.pages,
    ...(input.maxChars === undefined ? {} : { maxChars: input.maxChars }),
  })

  const raw = await completeJson(deps.llm, {
    system: FIVEC_SYSTEM,
    user: prompt.text,
    ...(deps.model === undefined ? {} : { model: deps.model }),
  })

  const parsed = responseSchema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw appError(
      'ERR_MODEL_RESPONSE_INVALID',
      `5C 预填结构不合法：${issue?.path.join('.') ?? '?'} ${issue?.message ?? ''}`,
    )
  }

  const rawClaims: RawClaim[] = []
  parsed.data.context.forEach((item, index) => {
    rawClaims.push({ id: `ctx-${index + 1}`, text: item.text, quote: item.quote, page: item.page })
  })
  parsed.data.contributions.forEach((item, index) => {
    rawClaims.push({ id: `ctb-${index + 1}`, text: item.text, quote: item.quote, page: item.page })
  })

  const bound = bindClaims(input.pages, rawClaims)
  return {
    category: parsed.data.category,
    context: bound.claims.filter((claim) => claim.id.startsWith('ctx-')),
    contributions: bound.claims.filter((claim) => claim.id.startsWith('ctb-')),
    stats: bound.stats,
    dropped: bound.stats.dropped,
    promptVersion: FIVEC_PROMPT_VERSION,
    sentChars: prompt.sentChars,
    truncated: prompt.truncated,
  }
}
