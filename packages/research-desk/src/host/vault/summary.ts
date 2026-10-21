/**
 * AI summary (M4, FR-SUM-01/02): generate a structured 5-field summary with
 * page citations and write it into the note's `## 摘要` section.
 *
 * The note stores plain Markdown, so Obsidian renders it directly and the user
 * can edit it by hand; `summary:` frontmatter records `ai` vs `edited`.
 */
import { readFileSync } from 'node:fs'
import type { PaperContext, StoredSummary, SummaryState } from '../../shared/vault.js'
import type { LlmTextPort } from '../llm/port.js'
import { completeJson } from '../llm/port.js'
import { noteFilePath } from './config.js'
import { parseNote, SECTION_SUMMARY, updateNoteFile } from './note.js'

export interface SummaryFields {
  tldr: string
  problem: string
  method: string
  experiment: string
  contribution: string
  limitation: string
}

export const SUMMARY_SYSTEM_PROMPT = `你是一位严谨的科研助教，要为工科本科生写一段可快速复读的论文摘要。
只依据给出的论文原文，不允许编造。中文回答，英文术语首次出现时给出中文译名。
每个要点后用 [p.N] 标注原文页码（N 为真实页码），没有依据的要点写“论文未明确说明”。`

export function buildSummaryPrompt(context: PaperContext): { system: string; user: string } {
  const pages = context.pages
    .map((page) => `\n[第 ${page.page} 页]\n${page.text}`)
    .join('')
    .slice(0, 120_000)
  return {
    system: SUMMARY_SYSTEM_PROMPT,
    user: `论文标题：${context.title}\n作者：${context.authors.join(', ') || '未知'}\n页数：${context.pageCount}\n${pages}\n\n请输出 JSON（不要 markdown 代码块），字段固定为：
{"tldr":"一句话结论","problem":"论文要解决的问题","method":"核心方法","experiment":"实验设置与结果","contribution":"主要贡献","limitation":"局限"}
每个字段 1–3 句中文，尽量带 [p.N] 页码引用。`,
  }
}

function pickString(source: Record<string, unknown>, key: string): string {
  const value = source[key]
  if (typeof value === 'string') return value.trim()
  return ''
}

export function parseSummaryFields(value: unknown): SummaryFields {
  if (typeof value !== 'object' || value === null) throw new Error('摘要 JSON 结构无效')
  const record = value as Record<string, unknown>
  const fields: SummaryFields = {
    tldr: pickString(record, 'tldr'),
    problem: pickString(record, 'problem'),
    method: pickString(record, 'method'),
    experiment: pickString(record, 'experiment'),
    contribution: pickString(record, 'contribution'),
    limitation: pickString(record, 'limitation'),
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

export async function generateSummary(
  context: PaperContext,
  llm: LlmTextPort,
  now: Date = new Date(),
): Promise<{ markdown: string; fields: SummaryFields }> {
  const prompt = buildSummaryPrompt(context)
  const raw = await completeJson(llm, {
    system: prompt.system,
    user: prompt.user,
    temperature: 0.2,
  })
  const fields = parseSummaryFields(raw)
  const generatedAt = now.toISOString().slice(0, 10)
  return { markdown: renderSummaryMarkdown(fields, context.pageCount, generatedAt), fields }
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
  return {
    markdown: summaryBody(content),
    state: state === 'ai' || state === 'edited' ? state : 'none',
  }
}

export function writeStoredSummary(
  vaultRoot: string,
  id: string,
  markdown: string,
  state: Exclude<SummaryState, 'none'>,
): StoredSummary {
  const file = noteFilePath(vaultRoot, id)
  updateNoteFile(file, { summary: markdown, frontmatter: { summary: state } })
  return readStoredSummary(vaultRoot, id)
}
