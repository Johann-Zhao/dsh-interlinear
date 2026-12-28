/** `paper.md` frontmatter read/write with schema validation (ADR-0003). */
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { z } from 'zod'
import { appError } from '../../shared/errors.js'
import type { PaperRecord } from '../../shared/library.js'

const passSchema = z.object({
  n: z.number().int().positive(),
  started: z.string(),
  minutes: z.number().nonnegative().optional(),
  model: z.string().optional(),
  promptVersion: z.string().optional(),
  costCny: z.number().nonnegative().optional(),
})

const paperSchema = z.object({
  schema: z.literal(1),
  id: z.string().min(1),
  title: z.string().min(1),
  authors: z.array(z.string()),
  venue: z.string().optional(),
  year: z.number().int().optional(),
  doi: z.string().optional(),
  abstract: z.string().optional(),
  pdfPath: z.string().optional(),
  pdfSha1: z.string().optional(),
  parseQuality: z.enum(['high', 'low']).optional(),
  labels: z.array(z.string()),
  primaryLabel: z.string().optional(),
  archiveState: z.enum(['unread', 'reading', 'read']),
  readingState: z.enum(['unread', 'pass1_done', 'pass2_done', 'pass3_done', 'internalized']),
  tier: z.enum(['close', 'skim', 'archive']),
  intent: z
    .enum(['newcomer', 'new_field', 'author_push', 'keyword_push', 'review_or_talk'])
    .optional(),
  passes: z.array(passSchema),
  humanFields: z.array(z.string()),
  nextStep: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
})

export interface ParsedPaperMarkdown {
  record: PaperRecord
  body: string
}

export function splitFrontmatter(content: string): { data: unknown; body: string } {
  const normalized = content.replace(/\r\n/g, '\n')
  if (!normalized.startsWith('---\n')) {
    throw appError('ERR_PARSE_FAILED', 'paper.md 缺少 frontmatter（文件必须以 --- 开头）')
  }
  const end = normalized.indexOf('\n---', 4)
  if (end < 0) {
    throw appError('ERR_PARSE_FAILED', 'paper.md 的 frontmatter 没有结束标记 ---')
  }
  const yamlText = normalized.slice(4, end)
  const body = normalized.slice(end + 4).replace(/^\n+/, '')
  try {
    return { data: parseYaml(yamlText), body }
  } catch (error) {
    throw appError(
      'ERR_PARSE_FAILED',
      `paper.md frontmatter 不是合法 YAML：${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

export function parsePaperMarkdown(content: string): ParsedPaperMarkdown {
  const { data, body } = splitFrontmatter(content)
  const parsed = paperSchema.safeParse(data)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw appError(
      'ERR_VALIDATION',
      `paper.md frontmatter 字段不合法：${issue?.path.join('.') ?? '?'} ${issue?.message ?? ''}`,
    )
  }
  return { record: parsed.data, body }
}

export function serializePaperMarkdown(record: PaperRecord, body = ''): string {
  const yamlText = stringifyYaml(record, { lineWidth: 100 }).trimEnd()
  const notes = body.trim().length > 0 ? body.trimEnd() : `# ${record.title}\n`
  return `---\n${yamlText}\n---\n\n${notes}\n`
}
