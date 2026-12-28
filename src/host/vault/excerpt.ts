/** Append-only AI excerpts. Only an explicit user action reaches this module. */
import { createHash } from 'node:crypto'
import { appError } from '../../shared/errors.js'
import type { EvidenceCitation } from '../../shared/vault.js'

export interface AiExcerptInput {
  question: string
  answer: string
  mode?: 'explain' | 'evidence'
  citations?: EvidenceCitation[]
  savedAt: string
}

export function aiExcerptMarker(
  input: Pick<AiExcerptInput, 'question' | 'answer' | 'mode'>,
): string {
  return createHash('sha256')
    .update(JSON.stringify([input.question.trim(), input.answer.trim(), input.mode ?? 'explain']))
    .digest('hex')
    .slice(0, 20)
}

function blockquote(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')
}

function renderExcerpt(input: AiExcerptInput, marker: string): string {
  const mode = input.mode === 'evidence' ? '原文依据' : 'AI 讲解'
  const lines = [
    `<!-- rd-ai-id: ${marker} · 用户主动保存；以下内容由 AI 生成，不是论文原文摘录。 -->`,
    `### ${input.savedAt} · ${mode}`,
    '',
    `**我的问题：** ${input.question.trim()}`,
    '',
    blockquote(input.answer.trim()),
    '',
  ]
  if (mode === '原文依据' && (input.citations ?? []).length > 0) {
    lines.push('**回答引用的原文定位（需回到 PDF 页核对）：**', '')
    for (const citation of input.citations ?? []) {
      if (citation.verified !== true || citation.quote === undefined || citation.page < 1) continue
      lines.push(
        `- 第 ${citation.page} 页：${citation.quote.replace(/\s+/g, ' ').trim().slice(0, 500)}`,
      )
    }
    lines.push('')
  }
  return `${lines.join('\n').trimEnd()}\n`
}

/** Insert only before the next real H1/H2 or at a missing section's EOF. Existing text is untouched. */
export function appendAiExcerpt(
  content: string,
  input: AiExcerptInput,
): { content: string; marker: string; created: boolean } {
  const question = input.question.trim()
  const answer = input.answer.trim()
  if (question.length === 0 || answer.length === 0) {
    throw appError('ERR_VALIDATION', '只保存有实际问题和回答的 AI 内容')
  }
  if (answer.length > 40_000) throw appError('ERR_TEXT_TOO_LONG', '这条 AI 回答太长，请分段保存')
  const marker = aiExcerptMarker({
    question,
    answer,
    ...(input.mode === undefined ? {} : { mode: input.mode }),
  })
  if (content.includes(`rd-ai-id: ${marker}`)) return { content, marker, created: false }
  const excerpt = renderExcerpt({ ...input, question, answer }, marker)
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const lines: Array<{ start: number; text: string; end: number }> = []
  let cursor = 0
  while (cursor < content.length) {
    const nl = content.indexOf('\n', cursor)
    const end = nl < 0 ? content.length : nl + 1
    lines.push({
      start: cursor,
      end,
      text: content.slice(cursor, nl < 0 ? content.length : nl).replace(/\r$/, ''),
    })
    cursor = end
  }
  const headings: number[] = []
  let fence: string | undefined
  for (let index = 0; index < lines.length; index += 1) {
    const text = lines[index]?.text ?? ''
    const markerMatch = /^\s*(`{3,}|~{3,})/.exec(text)
    if (markerMatch !== null) {
      const char = markerMatch[1]?.[0] ?? '`'
      if (fence === undefined) fence = char
      else if (fence === char) fence = undefined
      continue
    }
    if (fence === undefined && text.trim() === '## AI 摘录') headings.push(index)
  }
  if (headings.length > 1) {
    throw appError('ERR_NOTE_CORRUPT', 'AI 摘录标题出现多次，无法确定追加位置')
  }
  const heading = headings[0]
  if (heading === undefined) {
    const prefix = content.endsWith('\n') ? content : `${content}${eol}`
    const spacer = prefix.endsWith(`${eol}${eol}`) ? '' : eol
    return {
      content: `${prefix}${spacer}## AI 摘录${eol}${eol}${excerpt.replace(/\n/g, eol)}`,
      marker,
      created: true,
    }
  }
  let boundary = lines.length
  let inFence: string | undefined
  for (let index = heading + 1; index < lines.length; index += 1) {
    const text = lines[index]?.text ?? ''
    const markerMatch = /^\s*(`{3,}|~{3,})/.exec(text)
    if (markerMatch !== null) {
      const char = markerMatch[1]?.[0] ?? '`'
      if (inFence === undefined) inFence = char
      else if (inFence === char) inFence = undefined
      continue
    }
    if (inFence === undefined && /^#{1,2}\s+/.test(text)) {
      boundary = index
      break
    }
  }
  if (inFence !== undefined)
    throw appError('ERR_NOTE_CORRUPT', 'AI 摘录节内代码围栏未闭合，不能安全追加')
  const insertAt = lines[boundary]?.start ?? content.length
  const before = content.slice(0, insertAt).replace(/\s+$/, '')
  const after = content.slice(insertAt)
  return {
    content: `${before}${eol}${eol}${excerpt.replace(/\n/g, eol)}${after.length === 0 ? '' : `${eol}${after}`}`,
    marker,
    created: true,
  }
}
