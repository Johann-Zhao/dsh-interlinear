/**
 * Paper Q&A over the preheated whole-paper context (FR-CHAT-02/03/04).
 *
 * The prompt asks the model to cite pages as `[p.N]`; citations are parsed and
 * validated against the real page count so the UI can jump back to evidence.
 */
import { appError } from '../../shared/errors.js'
import type { ChatAnswer, ChatQuestion, PaperContext } from '../../shared/vault.js'
import type { LlmTextPort } from '../llm/port.js'

/** ~120k chars ≈ 60k tokens: comfortably inside a 1M-token context. */
export const CONTEXT_CHAR_BUDGET = 120_000

export const CHAT_SYSTEM_PROMPT = `你是一位耐心、严谨的科研助教，正在帮助学生读懂一篇论文。
学生是中文母语的工科本科生，科研基础薄弱、英文吃力。

要求：
1. 用中文回答；英文术语首次出现时给出中文译名。
2. 任何事实性结论后面标注页码，格式固定为 [p.N]（如 [p.3]）。
3. 只依据我给你的论文原文回答；原文没写的内容要明确说“论文中没有提到”，不要编造。
4. 学生追问细节时，先给结论，再给一两句解释，必要时引用原文英文短句。
5. 回答简洁，控制在 400 字以内；除非学生要求展开。`

export function buildContextText(context: PaperContext): string {
  const header = `论文标题：${context.title}\n作者：${context.authors.join(', ') || '未知'}\n页数：${context.pageCount}\n\n`
  const parts: string[] = [header]
  let used = header.length
  for (const page of context.pages) {
    const block = `\n[第 ${page.page} 页]\n${page.text}\n`
    if (used + block.length > CONTEXT_CHAR_BUDGET) {
      parts.push(
        `\n[提示：原文超出上下文预算，第 ${page.page} 页起的内容未附上。如问题涉及后面内容，请依据已给出的部分回答并说明限制。]\n`,
      )
      break
    }
    parts.push(block)
    used += block.length
  }
  return parts.join('')
}

export interface ChatPrompt {
  system: string
  user: string
}

export function buildChatPrompt(context: PaperContext, question: ChatQuestion): ChatPrompt {
  const sections: string[] = [buildContextText(context)]
  if (question.quoteText !== undefined && question.quoteText.trim().length > 0) {
    const page = question.quotePage === undefined ? '' : `（p.${question.quotePage}）`
    sections.push(`\n学生选中的原文${page}：\n> ${question.quoteText.trim().slice(0, 12000)}\n`)
  }
  const history = (question.history ?? []).slice(-6)
  if (history.length > 0) {
    sections.push(
      `\n之前的对话：\n${history
        .map((turn) => `${turn.role === 'user' ? '学生' : '助教'}：${turn.content.slice(0, 800)}`)
        .join('\n')}\n`,
    )
  }
  sections.push(`\n学生的问题：${question.question.trim()}`)
  return { system: CHAT_SYSTEM_PROMPT, user: sections.join('') }
}

/** Extract `[p.N]` citations, keeping only real pages in first-seen order. */
export function parsePageCitations(answer: string, pageCount: number): number[] {
  const seen: number[] = []
  const pattern = /\[p\.?\s*(\d{1,4})\]/gi
  let match: RegExpExecArray | null = pattern.exec(answer)
  while (match !== null) {
    const page = Number(match[1])
    if (Number.isInteger(page) && page >= 1 && page <= pageCount && !seen.includes(page)) {
      seen.push(page)
    }
    match = pattern.exec(answer)
  }
  return seen
}

export interface AskPaperDeps {
  llm: LlmTextPort
}

/** Validate + decorate a model answer with real page citations. */
export function finalizeChatAnswer(context: PaperContext, answer: string): ChatAnswer {
  const citations = parsePageCitations(answer, context.pageCount).map((page) => ({
    page,
    label: `第 ${page} 页`,
  }))
  return {
    answer: answer.trim(),
    citations,
    contextChars: buildContextText(context).length,
    keywords: context.keywords,
  }
}

/** Stream text deltas into a single answer (used by the polling chat job). */
export async function collectStreamAnswer(
  stream: AsyncIterable<Record<string, unknown>>,
  context: PaperContext,
): Promise<ChatAnswer> {
  let text = ''
  for await (const chunk of stream) {
    const type = chunk.type
    if (type === 'text-delta' && typeof chunk.text === 'string') {
      text += chunk.text
      continue
    }
    if (type === 'finish') {
      const reason = chunk.reason as { kind?: string; failure?: { message?: string } } | undefined
      if (reason?.kind === 'error' || reason?.kind === 'aborted') {
        throw appError(
          'ERR_MODEL_TIMEOUT',
          `模型调用失败：${reason.failure?.message ?? reason.kind}`,
        )
      }
    }
  }
  if (text.trim().length === 0) throw appError('ERR_MODEL_RESPONSE_INVALID', '模型返回为空')
  return finalizeChatAnswer(context, text)
}

export async function askPaper(
  context: PaperContext,
  question: ChatQuestion,
  deps: AskPaperDeps,
): Promise<ChatAnswer> {
  if (question.question.trim().length === 0) {
    throw appError('ERR_VALIDATION', '问题不能为空')
  }
  const prompt = buildChatPrompt(context, question)
  const answer = await deps.llm.complete(
    { system: prompt.system, user: prompt.user, temperature: 0.3 },
    undefined,
  )
  return finalizeChatAnswer(context, answer)
}
