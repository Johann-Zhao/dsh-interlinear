/**
 * AI summary (M4, FR-SUM-01/02): generate a structured six-field summary with
 * verbatim evidence located in the real page text and write it into the note's
 * `## 摘要` section.
 *
 * The note stores plain Markdown, so Obsidian renders it directly and the user
 * can edit it by hand; `summary:` frontmatter records `ai` vs `edited`.
 *
 * Generation model:
 * - if the whole paper fits the prompt budget, every page is sent in one call;
 * - otherwise the paper is split into consecutive whole-page chunks (never
 *   silently dropping a page) -> map each chunk to evidence-bearing points ->
 *   one reduce call -> final six-field structured summary;
 * - every final evidence quote is checked for verbatim existence in the real
 *   page text with the QuoteBinder before any `[p.N]` is rendered; this
 *   guarantees only that the quote was located, not that it supports the claim.
 */
import { readFileSync } from 'node:fs'
import { appError } from '../../shared/errors.js'
import type { PaperContext, StoredSummary, SummaryState } from '../../shared/vault.js'
import type { LlmTextPort } from '../llm/port.js'
import { parseJsonObject } from '../llm/port.js'
import {
  CONTEXT_CHAR_BUDGET,
  CONTEXT_TOKEN_BUDGET,
  estimateTokens,
  verifyQuoteInPages,
} from './chat.js'
import { noteFilePath } from './config.js'
import { parseNote, SECTION_SUMMARY, updateNoteRawFile } from './note.js'
import { replaceSummaryContent, summarySignature } from './summary-workflow.js'

export interface SummaryFields {
  tldr: string
  problem: string
  method: string
  experiment: string
  contribution: string
  limitation: string
}

export interface SummaryEvidenceRef {
  quote: string
  page: number
}

export interface StructuredSummaryField {
  text: string
  evidence: SummaryEvidenceRef[]
}

export type StructuredSummaryFields = Record<keyof SummaryFields, StructuredSummaryField>

export interface SummaryVerificationStats {
  total: number
  verified: number
  unverified: number
}

export interface GeneratedSummary {
  markdown: string
  fields: SummaryFields
  notice: string
  verification: SummaryVerificationStats
  mode: 'single' | 'map-reduce'
  legacy: boolean
}

export interface SummaryOptions {
  /** Total prompt character budget for one LLM call (default CONTEXT_CHAR_BUDGET). */
  charBudget?: number
  /** Estimated-token budget for one LLM call (default CONTEXT_TOKEN_BUDGET). */
  tokenBudget?: number
  /** Extra attempts after malformed output per call (default 1). */
  retries?: number
}

const FIELD_KEYS = [
  'tldr',
  'problem',
  'method',
  'experiment',
  'contribution',
  'limitation',
] as const

const FIELD_LABELS: Record<keyof SummaryFields, string> = {
  tldr: '一句话',
  problem: '问题',
  method: '方法',
  experiment: '实验',
  contribution: '贡献',
  limitation: '局限',
}

export const SUMMARY_SYSTEM_PROMPT = `你是一位严谨的科研助教，要为工科本科生写一段可快速复读的论文摘要。
只依据给出的论文原文，不允许编造。中文回答，英文术语首次出现时给出中文译名。
只输出一个 JSON 对象，不要 markdown 代码围栏或解释文字。字段固定为 tldr、problem、method、experiment、contribution、limitation；每个字段的值必须是 {"text":"中文结论","evidence":[{"quote":"原文逐字短引文","page":2}]}。
要求：
1. evidence.quote 必须与原文逐字连续一致（不改写、不概括、不拼接、不加省略号），evidence.page 必须是该引文所在的真实页码（取自 [第 N 页] 标记）。
2. 每个字段 1–3 句中文。不要自己写 [p.N] 页码，页码只填在 evidence.page；程序会检查引文能否在原文中逐字定位，并为定位成功的 evidence 自动追加页码。
3. 没有原文依据的字段写“论文未明确说明”，evidence 为空数组 []；禁止编造引文、页码或结论。`

export const SUMMARY_MAP_SYSTEM_PROMPT = `你是严谨的科研阅读助教。只依据给定的论文原文片段抽取要点，用中文写；每条要点必须附原文逐字短引文 quote（与原文连续一致，不改写、不概括、不加省略号）和真实页码 page（取自 [第 N 页] 标记）；原文没有写到的不写，禁止编造。只输出一个 JSON 对象，不要 markdown 代码围栏或解释：{"points":[{"field":"tldr|problem|method|experiment|contribution|limitation|other","text":"中文要点","evidence":[{"quote":"原文逐字短引文","page":2}]}]}`

const SUMMARY_JSON_EXAMPLE =
  '{"tldr":{"text":"一句话结论","evidence":[{"quote":"原文逐字短引文","page":1}]},"problem":{"text":"论文要解决的问题","evidence":[{"quote":"原文逐字短引文","page":1}]},"method":{"text":"核心方法","evidence":[{"quote":"原文逐字短引文","page":2}]},"experiment":{"text":"实验设置与结果","evidence":[{"quote":"原文逐字短引文","page":3}]},"contribution":{"text":"主要贡献","evidence":[{"quote":"原文逐字短引文","page":3}]},"limitation":{"text":"局限","evidence":[{"quote":"原文逐字短引文","page":4}]}}'

/** Whole-paper summary prompt: always includes every page (no silent slice). */
export function buildSummaryPrompt(context: PaperContext): { system: string; user: string } {
  const pages = context.pages.map((page) => `\n[第 ${page.page} 页]\n${page.text}`).join('')
  return {
    system: SUMMARY_SYSTEM_PROMPT,
    user: `论文标题：${context.title}\n作者：${context.authors.join(', ') || '未知'}\n页数：${context.pageCount}\n${pages}\n\n请输出 JSON（不要 markdown 代码块），字段固定为：
${SUMMARY_JSON_EXAMPLE}
每个字段 1–3 句中文；evidence 至少 1 条（确实没有原文依据时写“论文未明确说明”，evidence 为 []）。`,
  }
}

function pickString(source: Record<string, unknown>, key: string): string {
  const value = source[key]
  if (typeof value === 'string') return value.trim()
  return ''
}

function parseEvidenceItem(value: unknown): SummaryEvidenceRef | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const quote = typeof record['quote'] === 'string' ? record['quote'].trim() : ''
  let page = 0
  const rawPage = record['page']
  if (typeof rawPage === 'number' && Number.isFinite(rawPage)) page = Math.trunc(rawPage)
  else if (typeof rawPage === 'string' && /^\d+$/.test(rawPage.trim()))
    page = Number(rawPage.trim())
  return { quote, page }
}

function parseEvidenceList(value: unknown): SummaryEvidenceRef[] {
  if (Array.isArray(value)) {
    return value
      .map(parseEvidenceItem)
      .filter((item): item is SummaryEvidenceRef => item !== undefined)
  }
  const single = parseEvidenceItem(value)
  return single === undefined ? [] : [single]
}

/** True when the model used the structured `{ text, evidence }` field contract. */
export function isStructuredSummary(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return FIELD_KEYS.some((key) => {
    const raw = record[key]
    return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
  })
}

/** Parse the structured summary payload (throws on structurally invalid output). */
export function parseStructuredSummaryFields(value: unknown): StructuredSummaryFields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('摘要 JSON 结构无效')
  }
  const record = value as Record<string, unknown>
  const fields = {} as StructuredSummaryFields
  for (const key of FIELD_KEYS) {
    const raw = record[key]
    if (typeof raw === 'string') {
      fields[key] = { text: raw.trim(), evidence: [] }
      continue
    }
    if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
      const fieldRecord = raw as Record<string, unknown>
      fields[key] = {
        text: pickString(fieldRecord, 'text'),
        evidence: parseEvidenceList(fieldRecord['evidence']),
      }
      continue
    }
    fields[key] = { text: '', evidence: [] }
  }
  const filled = FIELD_KEYS.filter((key) => fields[key].text.length > 0).length
  if (filled < 3) throw new Error('摘要字段过少（模型输出不完整）')
  return fields
}

/** Legacy flat string parser (kept API-compatible; also tolerates structured fields). */
export function parseSummaryFields(value: unknown): SummaryFields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('摘要 JSON 结构无效')
  }
  const record = value as Record<string, unknown>
  const read = (key: keyof SummaryFields): string => {
    const raw = record[key]
    if (typeof raw === 'string') return raw.trim()
    if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
      return pickString(raw as Record<string, unknown>, 'text')
    }
    return ''
  }
  const fields: SummaryFields = {
    tldr: read('tldr'),
    problem: read('problem'),
    method: read('method'),
    experiment: read('experiment'),
    contribution: read('contribution'),
    limitation: read('limitation'),
  }
  const filled = Object.values(fields).filter((text) => text.length > 0).length
  if (filled < 3) throw new Error('摘要字段过少（模型输出不完整）')
  return fields
}

/** Drop page citations that point outside the real page range. */
export function sanitizeCitations(markdown: string, pageCount: number): string {
  return markdown.replace(/\[p\.?\s*(\d{1,4})\]/gi, (match, raw: string) => {
    const page = Number(raw)
    return Number.isInteger(page) && page >= 1 && page <= pageCount ? match : ''
  })
}

function stripModelCitations(text: string): string {
  return text
    .replace(/\[p\.?\s*\d{1,4}\](?:\s*(?:「[^」]*」|“[^”]*”|"[^"]*"))?/gi, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([，。；：！？])/g, '$1')
    .trim()
}

const NO_FACT_PATTERN =
  /^(?:(?:本|该|这)?(?:篇)?论文|原文|本文|作者|文章|研究)?(?:中|里)?[，,：:\s]*(?:并未|尚未|没有|未)(?:明确|具体|详细|直接|清楚)?(?:说明|提及|提到|报告|给出|讨论|披露|涉及|交代|阐述|写明|描述|介绍)|^(?:未|没有|并未|尚未|无)(?:明确|具体|详细)?(?:说明|提及|提到|报告|给出|讨论|披露|涉及|交代)/

/** Statements like “论文未明确说明” are not factual claims and get no noise. */
function isNoFactStatement(text: string): boolean {
  const normalized = text.replace(/[\s。.!！；;，,：:]+$/g, '').trim()
  if (normalized.length === 0) return true
  if (normalized.length > 60) return false
  return NO_FACT_PATTERN.test(normalized)
}

export interface StructuredRenderResult {
  fields: SummaryFields
  stats: SummaryVerificationStats
}

/**
 * Clean model-written citations from structured field texts, locate each
 * evidence quote in the full page texts (existence only, not semantic
 * support), then append `[p.realPage]` markers only for located quotes.
 * Quotes that cannot be located / are missing are stated explicitly.
 */
export function renderStructuredSummaryFields(
  structured: StructuredSummaryFields,
  pages: ReadonlyArray<{ page: number; text: string }>,
): StructuredRenderResult {
  const rendered: SummaryFields = {
    tldr: '',
    problem: '',
    method: '',
    experiment: '',
    contribution: '',
    limitation: '',
  }
  let total = 0
  let verified = 0
  for (const key of FIELD_KEYS) {
    const field = structured[key]
    const cleaned = stripModelCitations(field.text)
    if (cleaned.length === 0) continue
    const verifiedPages: number[] = []
    let unverifiedHere = 0
    for (const item of field.evidence) {
      total += 1
      const claimedPage = Number.isInteger(item.page) && item.page >= 1 ? item.page : undefined
      const check = verifyQuoteInPages(pages, item.quote, claimedPage, 4)
      if (check.verified && check.page !== undefined) {
        verified += 1
        if (!verifiedPages.includes(check.page)) verifiedPages.push(check.page)
      } else {
        unverifiedHere += 1
      }
    }
    let body = cleaned
    if (verifiedPages.length > 0) {
      body += ` ${verifiedPages.map((page) => `[p.${page}]`).join('')}`
    }
    if (field.evidence.length === 0 && !isNoFactStatement(cleaned)) {
      body += '（未附原文引文）'
    }
    if (unverifiedHere > 0) {
      body += `（有 ${unverifiedHere} 条引文未在原文定位）`
    }
    rendered[key] = body
  }
  const stats: SummaryVerificationStats = { total, verified, unverified: total - verified }
  return { fields: rendered, stats }
}

/** Legacy flat-string renderer (kept API-compatible; old tests rely on it). */
export function renderSummaryMarkdown(
  fields: SummaryFields,
  pageCount: number,
  generatedAt: string,
): string {
  const lines: string[] = [`> AI 摘要（${generatedAt}）`, '']
  const push = (label: string, text: string): void => {
    const cleaned = sanitizeCitations(text, pageCount)
    if (cleaned.length === 0) return
    lines.push(`**${label}**：${cleaned}`, '')
  }
  push('一句话', fields.tldr)
  push('问题', fields.problem)
  push('方法', fields.method)
  push('实验', fields.experiment)
  push('贡献', fields.contribution)
  push('局限', fields.limitation)
  return `${lines.join('\n').trimEnd()}\n`
}

// --- Map-reduce for long papers -------------------------------------------------

interface ChunkPage {
  page: number
  text: string
  continued?: boolean
}

interface SummaryChunk {
  index: number
  pages: ChunkPage[]
  fromPage: number
  toPage: number
  user: string
}

export interface SummaryMapPoint {
  field: string
  text: string
  evidence: SummaryEvidenceRef[]
}

const MAP_FIELDS = [
  'tldr',
  'problem',
  'method',
  'experiment',
  'contribution',
  'limitation',
  'other',
]

function effectivePageCount(context: PaperContext): number {
  return context.pageCount > 0 ? context.pageCount : context.pages.length
}

function rangeLabel(from: number, to: number): string {
  return from === to ? `第 ${from} 页` : `第 ${from}–${to} 页`
}

function buildMapUserPrompt(context: PaperContext, pages: ChunkPage[], index: number): string {
  const first = pages[0]
  const last = pages[pages.length - 1]
  const from = first?.page ?? 0
  const to = last?.page ?? from
  const body = pages
    .map(
      (page) => `\n[第 ${page.page} 页]${page.continued === true ? '（续）' : ''}\n${page.text}\n`,
    )
    .join('')
  return `论文：${context.title}
作者：${context.authors.join(', ') || '未知'}
全文共 ${effectivePageCount(context)} 页；本段是第 ${index + 1} 段，仅包含${rangeLabel(from, to)}的原文，请只归纳本段（这是分段抽取，不是全文）：${body}
请只抽取本段要点并输出 JSON：{"points":[{"field":"tldr|problem|method|experiment|contribution|limitation|other","text":"中文要点","evidence":[{"quote":"原文逐字短引文","page":${from}}]}]}`
}

function fitsRequest(
  system: string,
  user: string,
  charBudget: number,
  tokenBudget: number,
): boolean {
  return (
    system.length + user.length <= charBudget && estimateTokens(`${system}\n${user}`) <= tokenBudget
  )
}

/**
 * Split the paper into consecutive chunks so that every map prompt fits the
 * given budgets. Whole pages are preferred; a single page larger than the
 * whole budget is split by characters (with the same real page marker) instead
 * of being dropped.
 */
function buildSummaryChunks(
  context: PaperContext,
  charBudget: number,
  tokenBudget: number,
): SummaryChunk[] {
  const chunks: SummaryChunk[] = []
  const fitsPages = (pages: ChunkPage[], index: number): boolean => {
    const user = buildMapUserPrompt(context, pages, index)
    return fitsRequest(SUMMARY_MAP_SYSTEM_PROMPT, user, charBudget, tokenBudget)
  }
  const pushChunk = (pages: ChunkPage[]): void => {
    if (pages.length === 0) return
    const index = chunks.length
    const fromPage = pages[0]?.page ?? 0
    const toPage = pages[pages.length - 1]?.page ?? fromPage
    chunks.push({
      index,
      pages,
      fromPage,
      toPage,
      user: buildMapUserPrompt(context, pages, index),
    })
  }

  let current: ChunkPage[] = []
  for (const page of context.pages) {
    if (current.length > 0) {
      const candidate = [...current, { page: page.page, text: page.text }]
      if (fitsPages(candidate, chunks.length)) {
        current = candidate
        continue
      }
      pushChunk(current)
      current = []
    }
    const single: ChunkPage[] = [{ page: page.page, text: page.text }]
    if (fitsPages(single, chunks.length)) {
      current = single
      continue
    }
    if (page.text.length === 0) {
      pushChunk(single)
      continue
    }
    // One page alone exceeds the budget: keep every character by splitting it.
    let rest = page.text
    let part = 0
    while (rest.length > 0) {
      const continued = part > 0
      const makePart = (length: number): ChunkPage[] => [
        {
          page: page.page,
          text: rest.slice(0, length),
          ...(continued ? { continued: true } : {}),
        },
      ]
      if (fitsPages(makePart(rest.length), chunks.length)) {
        pushChunk(makePart(rest.length))
        rest = ''
        break
      }
      let low = 1
      let high = rest.length - 1
      let best = 0
      while (low <= high) {
        const mid = Math.floor((low + high) / 2)
        if (fitsPages(makePart(mid), chunks.length)) {
          best = mid
          low = mid + 1
        } else {
          high = mid - 1
        }
      }
      if (best === 0) {
        // Even one character cannot fit next to the prompt boilerplate; send
        // the rest as one chunk rather than silently losing the page.
        pushChunk(makePart(rest.length))
        rest = ''
        break
      }
      pushChunk(makePart(best))
      rest = rest.slice(best)
      part += 1
    }
  }
  if (current.length > 0) pushChunk(current)
  return chunks
}

/** Tolerant parser for one chunk's map output. */
export function parseSummaryMapPoints(value: unknown): SummaryMapPoint[] {
  let list: unknown
  if (Array.isArray(value)) {
    list = value
  } else if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>
    if (Array.isArray(record['points'])) list = record['points']
    else if (Array.isArray(record['items'])) list = record['items']
    else if (Array.isArray(record['notes'])) list = record['notes']
  }
  if (!Array.isArray(list)) throw new Error('分块要点 JSON 缺少 points 数组')
  const points: SummaryMapPoint[] = []
  for (const item of list) {
    if (typeof item === 'string') {
      if (item.trim().length > 0) {
        points.push({ field: 'other', text: item.trim(), evidence: [] })
      }
      continue
    }
    if (typeof item !== 'object' || item === null) continue
    const record = item as Record<string, unknown>
    const text =
      pickString(record, 'text') || pickString(record, 'summary') || pickString(record, 'point')
    if (text.length === 0) continue
    const rawField =
      typeof record['field'] === 'string' ? record['field'].trim().toLowerCase() : 'other'
    const field = MAP_FIELDS.includes(rawField) ? rawField : 'other'
    points.push({
      field,
      text,
      evidence: parseEvidenceList(record['evidence'] ?? record['quotes']),
    })
  }
  if (list.length > 0 && points.length === 0) {
    throw new Error('分块要点格式无效（缺少 text）')
  }
  return points
}

function renderChunkNotes(chunks: SummaryChunk[], pointsByChunk: SummaryMapPoint[][]): string {
  return chunks
    .map((chunk, index) => {
      const points = pointsByChunk[index] ?? []
      const header = `【片段 ${index + 1}】（${rangeLabel(chunk.fromPage, chunk.toPage)}）`
      if (points.length === 0) return `${header}\n（本段未抽取到要点）`
      const lines = points.map((point) => {
        const evidence =
          point.evidence.length > 0
            ? `（引文：${point.evidence
                .map((item) => `p.${item.page}「${item.quote}」`)
                .join('；')}）`
            : '（未附引文）'
        return `- [${point.field}] ${point.text}${evidence}`
      })
      return `${header}\n${lines.join('\n')}`
    })
    .join('\n\n')
}

function buildSummaryReducePrompt(
  context: PaperContext,
  notes: string,
  chunkCount: number,
): { system: string; user: string } {
  return {
    system: SUMMARY_SYSTEM_PROMPT,
    user: `以下是对论文《${context.title}》全文分段抽取的要点（共 ${chunkCount} 段，按原文顺序）：
${notes}

请把这些要点汇总成最终摘要，输出 JSON（不要 markdown 代码围栏），字段固定为 tldr、problem、method、experiment、contribution、limitation；每个字段为 {"text":"中文结论","evidence":[{"quote":"原文逐字短引文","page":2}]}。
要求：evidence 只能使用上面要点里给出的原文引文（quote 逐字保留，page 为真实页码），不要编造；确实没有依据的字段写“论文未明确说明”且 evidence 为 []；每个字段 1–3 句中文，要覆盖所有片段的重要信息。
${SUMMARY_JSON_EXAMPLE}`,
  }
}

type FinalSummaryPayload =
  | { kind: 'structured'; structured: StructuredSummaryFields }
  | { kind: 'legacy'; fields: SummaryFields }

function validateFinalSummary(raw: unknown): FinalSummaryPayload {
  if (isStructuredSummary(raw)) {
    return { kind: 'structured', structured: parseStructuredSummaryFields(raw) }
  }
  return { kind: 'legacy', fields: parseSummaryFields(raw) }
}

async function completeValidated<T>(
  llm: LlmTextPort,
  request: { system: string; user: string; temperature?: number },
  validate: (raw: unknown) => T,
  retries: number,
): Promise<T> {
  let lastMessage = '模型返回的摘要 JSON 结构无效'
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const text = await llm.complete(request)
    let raw: unknown
    try {
      raw = parseJsonObject(text)
    } catch (error) {
      lastMessage = error instanceof Error ? error.message : String(error)
      continue
    }
    try {
      return validate(raw)
    } catch (error) {
      lastMessage = error instanceof Error ? error.message : String(error)
    }
  }
  throw appError('ERR_MODEL_RESPONSE_INVALID', lastMessage)
}

function verificationNotice(stats: SummaryVerificationStats): string {
  if (stats.total === 0) return '模型未提供结构化原文引文（已定位 0/0 条）'
  const unverified = stats.verified < stats.total ? `，${stats.unverified} 条未定位` : ''
  return `引文原文定位 ${stats.verified}/${stats.total} 条成功${unverified}`
}

function missingFieldsNotice(fields: SummaryFields): string {
  const missing = FIELD_KEYS.filter((key) => fields[key].length === 0).map(
    (key) => FIELD_LABELS[key],
  )
  return missing.length > 0 ? `；模型未返回字段：${missing.join('、')}` : ''
}

function compactPageList(pages: ReadonlyArray<number>): string {
  if (pages.length === 0) return ''
  const sorted = [...pages].sort((a, b) => a - b)
  const ranges: string[] = []
  let start = sorted[0] as number
  let prev = start
  const flush = (): void => {
    ranges.push(start === prev ? `${start}` : `${start}–${prev}`)
  }
  for (let index = 1; index < sorted.length; index += 1) {
    const current = sorted[index] as number
    if (current === prev + 1) {
      prev = current
      continue
    }
    flush()
    start = current
    prev = current
  }
  flush()
  return ranges.join('、')
}

export async function generateSummary(
  context: PaperContext,
  llm: LlmTextPort,
  now: Date = new Date(),
  options: SummaryOptions = {},
): Promise<GeneratedSummary> {
  const charBudget = Math.max(1, Math.floor(options.charBudget ?? CONTEXT_CHAR_BUDGET))
  const tokenBudget = Math.max(1, Math.floor(options.tokenBudget ?? CONTEXT_TOKEN_BUDGET))
  const retries = Math.max(0, Math.floor(options.retries ?? 1))
  const generatedAt = now.toISOString().slice(0, 10)
  const totalPages = effectivePageCount(context)
  const pages = context.pages.map((page) => ({ page: page.page, text: page.text }))
  const prompt = buildSummaryPrompt(context)

  if (
    context.pages.length === 0 ||
    fitsRequest(prompt.system, prompt.user, charBudget, tokenBudget)
  ) {
    const payload = await completeValidated(
      llm,
      { system: prompt.system, user: prompt.user, temperature: 0.2 },
      validateFinalSummary,
      retries,
    )
    if (payload.kind === 'legacy') {
      return {
        markdown: renderSummaryMarkdown(payload.fields, context.pageCount, generatedAt),
        fields: payload.fields,
        notice: `全文 ${totalPages} 页单次归纳；模型返回旧版扁平字符串，引文未做结构化定位`,
        verification: { total: 0, verified: 0, unverified: 0 },
        mode: 'single',
        legacy: true,
      }
    }
    const rendered = renderStructuredSummaryFields(payload.structured, pages)
    return {
      markdown: renderSummaryMarkdown(rendered.fields, context.pageCount, generatedAt),
      fields: rendered.fields,
      notice: `全文 ${totalPages} 页单次归纳${missingFieldsNotice(rendered.fields)}；${verificationNotice(rendered.stats)}`,
      verification: rendered.stats,
      mode: 'single',
      legacy: false,
    }
  }

  // --- Long paper: map over consecutive chunks, then one reduce call ---------
  const chunks = buildSummaryChunks(context, charBudget, tokenBudget)
  if (chunks.length === 0) {
    throw appError('ERR_MODEL_RESPONSE_INVALID', '论文没有可归纳的页面文本')
  }
  const pointsByChunk: SummaryMapPoint[][] = []
  const warnings: string[] = []
  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index] as SummaryChunk
    const points = await completeValidated(
      llm,
      { system: SUMMARY_MAP_SYSTEM_PROMPT, user: chunk.user, temperature: 0.2 },
      parseSummaryMapPoints,
      retries,
    )
    pointsByChunk.push(points)
    if (points.length === 0) {
      warnings.push(`第 ${index + 1} 段（${rangeLabel(chunk.fromPage, chunk.toPage)}）未抽取到要点`)
    }
  }
  if (pointsByChunk.every((points) => points.length === 0)) {
    throw appError('ERR_MODEL_RESPONSE_INVALID', '分段归纳未得到任何要点，无法生成摘要')
  }
  const notes = renderChunkNotes(chunks, pointsByChunk)
  const reducePrompt = buildSummaryReducePrompt(context, notes, chunks.length)
  const payload = await completeValidated(
    llm,
    { system: reducePrompt.system, user: reducePrompt.user, temperature: 0.2 },
    validateFinalSummary,
    retries,
  )
  const covered = compactPageList(context.pages.map((page) => page.page))
  const warningNotice = warnings.length > 0 ? `；${warnings.join('；')}` : ''
  if (payload.kind === 'legacy') {
    return {
      markdown: renderSummaryMarkdown(payload.fields, context.pageCount, generatedAt),
      fields: payload.fields,
      notice: `全文 ${totalPages} 页分 ${chunks.length} 段归纳，覆盖第 ${covered} 页${warningNotice}；模型返回旧版扁平字符串，引文未做结构化定位`,
      verification: { total: 0, verified: 0, unverified: 0 },
      mode: 'map-reduce',
      legacy: true,
    }
  }
  const rendered = renderStructuredSummaryFields(payload.structured, pages)
  return {
    markdown: renderSummaryMarkdown(rendered.fields, context.pageCount, generatedAt),
    fields: rendered.fields,
    notice: `全文 ${totalPages} 页分 ${chunks.length} 段归纳，覆盖第 ${covered} 页${warningNotice}${missingFieldsNotice(rendered.fields)}；${verificationNotice(rendered.stats)}`,
    verification: rendered.stats,
    mode: 'map-reduce',
    legacy: false,
  }
}

function summaryBody(content: string): string {
  const parsed = parseNote(content)
  const lines = parsed.body.split('\n')
  const start = lines.findIndex((line) => line.trim() === SECTION_SUMMARY)
  if (start < 0) return ''
  let end = lines.length
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^##\s+/.test(lines[index] ?? '') || /^#\s+/.test(lines[index] ?? '')) {
      end = index
      break
    }
  }
  return lines
    .slice(start + 1, end)
    .join('\n')
    .trim()
}

export function readStoredSummary(vaultRoot: string, id: string): StoredSummary {
  const file = noteFilePath(vaultRoot, id)
  const content = readFileSync(file, 'utf8')
  const parsed = parseNote(content)
  const state = parsed.frontmatter['summary']
  const markdown = summaryBody(content)
  const hasContent =
    markdown.length > 0 &&
    !markdown
      .split(/\r?\n/)
      .map((line) => line.replace(/^\s*>\s?/, '').trim())
      .filter((line) => line.length > 0)
      .every((line) => line.includes('读完点「生成摘要」') || line === '读完点生成摘要')
  return {
    markdown,
    state: state === 'ai' || state === 'edited' ? state : 'none',
    hasContent,
    signature: summarySignature(content),
  }
}

export function writeStoredSummary(
  vaultRoot: string,
  id: string,
  markdown: string,
  state: Exclude<SummaryState, 'none'>,
): StoredSummary {
  const file = noteFilePath(vaultRoot, id)
  updateNoteRawFile(file, (content) => replaceSummaryContent(content, markdown, state))
  return readStoredSummary(vaultRoot, id)
}
