/** Prompt templates. Versioned so caches and provenance can be invalidated (FR-EVID-04). */
import type { PageSource } from '../evidence/binder.js'

export const FIVEC_PROMPT_VERSION = 'fivec-v1'
export const TRANSLATE_PROMPT_VERSION = 'translate-v1'
/** Whole-block v2 caches stay readable; new translations are structured and stored under v3. */
export const PAPER_TRANSLATE_PROMPT_VERSION = 'paper-translate-v3'
export const PAPER_TRANSLATE_WHOLE_BLOCK_VERSION = 'paper-translate-v2'
export const PAPER_TRANSLATE_SEGMENTATION_VERSION = 'translation-units-v1'
export const LOOKUP_PROMPT_VERSION = 'lookup-v1'

export const FIVEC_SYSTEM = `你是科研阅读助教，只做定位、翻译和拆解，不替读者下结论。
规则：
1. 只输出一个 JSON 对象，不要输出任何解释文字或 Markdown 围栏。
2. 所有断言都必须给出原文逐字引用 quote（必须与给定原文完全一致，包括大小写与标点），并给出页码 page。
3. 找不到逐字原文的内容一律不要输出；不要改写 quote，不要自己编造句子。
4. text 用中文写，是这条证据的中文概括，必须与 quote 表达同一件事。
5. context 最多 4 条，contributions 最多 5 条，按重要性排序。
6. 输出结构：{"category":"...","context":[{"text":"...","quote":"...","page":3}],"contributions":[{"text":"...","quote":"...","page":5}]}`

export interface FiveCPromptInput {
  title: string
  pages: PageSource[]
  /** Hard cap for the paper text sent to the model (default 60k chars). */
  maxChars?: number
}

/** Page-marked paper text so the model can cite a page for every quote. */
export function buildFiveCUserPrompt(input: FiveCPromptInput): {
  text: string
  sentChars: number
  truncated: boolean
} {
  const maxChars = input.maxChars ?? 60_000
  const parts: string[] = [`论文标题：${input.title}`]
  let sent = 0
  let truncated = false
  for (const page of input.pages) {
    const header = `\n\n[[page ${page.page}]]\n`
    const remaining = maxChars - sent - header.length
    if (remaining <= 0) {
      truncated = true
      break
    }
    const body = page.text.slice(0, remaining)
    if (body.length < page.text.length) truncated = true
    parts.push(`${header}${body}`)
    sent += header.length + body.length
    if (truncated) break
  }
  parts.push(
    '\n\n请基于以上原文输出 JSON：category 是论文类型（研究/方法/实验/综述/教程），context 是背景与问题，contributions 是主要贡献；每条都要 quote + page。',
  )
  return { text: parts.join(''), sentChars: sent, truncated }
}

export interface TranslatePromptInput {
  text: string
  context?: string
  glossary: ReadonlyArray<{ term: string; zh: string }>
}

export const TRANSLATE_SYSTEM = `你是英文学术论文翻译助手，面向英语基础薄弱的中国工科学生。
规则：
1. 只输出中文译文，不要解释、不要注释、不要保留 Markdown。
2. 术语必须使用给定术语表中的固定译法；术语表没有的专有名词保留英文原文。
3. 保持原句的逻辑关系（因果、对比、让步），不要增删信息。
4. 存在歧义时按字面直译，不要自由发挥。`

export function buildTranslateUserPrompt(input: TranslatePromptInput): string {
  const glossary =
    input.glossary.length === 0
      ? '（无固定术语）'
      : input.glossary.map((entry) => `${entry.term} => ${entry.zh}`).join('\n')
  const context =
    input.context === undefined || input.context.trim().length === 0
      ? '（无额外上下文）'
      : input.context.slice(0, 600)
  return `术语表：\n${glossary}\n\n上下文：\n${context}\n\n待翻译原文：\n${input.text}\n\n请只输出中文译文。`
}

export const PAPER_TRANSLATE_SYSTEM = `你是学术论文翻译助手，面向英语基础薄弱的中国工科学生。
规则：
1. 只输出一个 JSON 对象，不要 Markdown 围栏、不要解释；键必须与输入块编号完全一致。
2. 只翻译输入中给出的英文块，不增删信息，不合并或拆分块。
3. 术语必须使用给定术语表的固定译法；术语表没有的专有名词保留英文。
4. 保留公式、变量名、引用编号（如 [15]）和图表编号（如 Fig. 1、Table 2）。
5. 图注、表注要翻译；表格内部数字和公式块由程序跳过，不需要处理。
6. 存在歧义时按字面直译，不要自由发挥。`

export const PAPER_TRANSLATE_UNIT_SYSTEM = `你是学术论文翻译助手，面向英语基础薄弱的中国工科学生。
规则：
1. 只输出一个 JSON 对象，不要 Markdown 围栏、不要解释；键必须与输入单元编号完全一致。
2. 输入中的每个单元是已经切分好的章节标题、自然段、列表项或图注。逐个翻译，不合并、不拆分、不增删信息。
3. 章节标题译成简短的中文标题，不要加句号；正文按自然的中文学术段落翻译。
4. 术语必须使用给定术语表的固定译法；术语表没有的专有名词保留英文。
5. 保留公式、变量名、引用编号（如 [15]）和图表编号（如 Fig. 1、Table 2）。
6. 存在歧义时按字面直译，不要自由发挥。`

export const LOOKUP_SYSTEM = `你是工科术语讲解助手，面向科研零基础的学生。规则：
1. 只输出 JSON 对象，不要围栏或解释文字。
2. 一句话定义不超过 40 个汉字；展开解释 3-5 句，说明它在这篇论文里承担什么作用。
3. 如果需要先补前置知识，最多给 3 条，每条写清「先补什么」和一句建议材料方向。
4. 不确定的内容写「不确定」，不要编造。
5. 输出结构：{"zh":"术语中文名","oneLine":"...","explanation":"...","prereqs":["..."]}`

export function buildLookupUserPrompt(input: { term: string; context?: string }): string {
  const context =
    input.context === undefined || input.context.trim().length === 0
      ? '（无上下文）'
      : input.context.slice(0, 800)
  return `术语：${input.term}\n\n所在句子/段落：\n${context}\n\n请输出 JSON。`
}
