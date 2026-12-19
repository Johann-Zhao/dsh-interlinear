/**
 * Paper Q&A over the preheated whole-paper context (FR-CHAT-02/03/04).
 *
 * The prompt asks the model to cite pages as `[p.N]「原文逐字短引文」`. Every
 * quoted passage is checked for verbatim existence in the real page text with
 * the QuoteBinder before it is shown. That guarantee is only that the quote
 * was located in the PDF text, not that it semantically supports the claim.
 * Markers that cannot be located are rendered as `[未在原文定位]` and never
 * appear as trustworthy page citations.
 */
import { appError } from '../../shared/errors.js'
import type {
  ChatAnswer,
  ChatMode,
  ChatQuestion,
  ContextCoverage,
  EvidenceCitation,
  PaperContext,
} from '../../shared/vault.js'
import { type BindTier, normalizeText, QuoteBinder } from '../evidence/binder.js'
import type { LlmTextPort } from '../llm/port.js'

/** Paper-body character budget for one prompt (covers a 79-page English paper). */
export const CONTEXT_CHAR_BUDGET = 600_000
/** Paper-body token estimate budget for one prompt. */
export const CONTEXT_TOKEN_BUDGET = 180_000

export interface ContextBudgetOptions {
  charBudget?: number
  tokenBudget?: number
}

export const CHAT_SYSTEM_PROMPT = `你是一位耐心、严谨的科研助教，正在帮助学生读懂一篇论文。
学生是中文母语的工科本科生，科研基础薄弱、英文吃力。

要求：
1. 用中文回答；英文术语首次出现时给出中文译名。
2. 每条事实性结论都必须紧跟属于自己的原文引用，格式固定为 [p.N]「原文逐字短引文」（如 [p.3]「we propose a …」）。每个分点、每项技术细节都要各自附逐字短引文，不能用一句笼统的话支撑多条没有引文的技术细节。N 必须是引文所在的真实页码，引号内必须是论文原文中连续出现的逐字短句：不改写、不概括、不拼接、不加省略号，长度约 4–30 个英文词或 8–80 个汉字。
3. 只依据我给你的论文原文回答；原文没写的内容必须明确说“论文中没有提到”，禁止编造、猜测或凭常识补充。找不到能逐字对应的原文依据时，直接说明原文中没有找到相关表述，不要用只标页码、没有逐字引文的断言来回答，也不要给出没有原文依据的页码。
4. 学生追问细节时，先给结论，再给一两句解释；解释中的每条事实同样要各自附上逐字引文。
5. 回答简洁，控制在 400 字以内；除非学生要求展开。
6. 如果原文只附上了部分页面，只能依据已附上的页面回答；问题涉及未附上的页面时，明确说明“论文已附上的部分没有提到”。`

/** Tutoring contract used by the default learning/explanation mode. */
export const CHAT_EXPLAIN_SYSTEM_PROMPT = `你是一位很会讲课的科研助教，正在帮助一名中文母语、工科本科、科研基础薄弱且英文吃力的学生真正理解论文里的专业术语和技术。
你的任务不是复述或摘抄论文，而是把论文当作背景，用自己的话把概念和技术讲到学生能懂、能自己复述。

回答原则：
1. 先直接回答学生真正问的那件事，语气自然、有耐心，不套固定模板，也不为了显得完整而堆小标题。学生追问时接着上文讲，先澄清可能的误解，别机械重复定义。
2. 对术语或技术：先用大白话说“它是什么”，再讲“为什么需要它、解决什么问题”“它怎样工作（可写成输入→关键步骤→输出）”，最后落到“在这篇论文的方法或实验里，它具体起什么作用”。合适时给一个短类比或具体例子建立直觉，并说明类比在哪里不完全成立。
3. 不要把回答写成论文摘要、原文翻译或一串引文。不需要逐字引用，不要写页码引用标记 [p.N]，不要使用“原文已定位”的引证格式或为每个分句找证据。即使之前的对话里出现过这些标记，也不要在本轮模仿或输出。
4. 用论文的视角但要分清信息层次：论文明确使用或说明了某技术时，可以自然地讲“论文用了它 / 把……用于…… / 将它作为……的一部分”。不要编造论文没有写出的公式、超参数、数据、实验结果、作者动机或结论；不要为了显得有依据而声称论文验证了某个一般原理。
5. 你可以在论文背景之外补充理解所必需的通用学科知识，例如术语的通常定义、前置概念、典型直觉、一般优缺点和类比。这类内容要明确标成“补充背景”或“一般来说”，让学生知道它不是论文原话或作者主张。如果论文只用了某术语而没有解释它，就说“论文使用了这个概念，但没有在这里展开定义”，然后给出通用的解释，再把论文里的用法与一般原理分开。
6. 如果问题涉及论文的具体做法而附页信息不足，要区分“我目前看到的已附页面没有给出这个细节”和“论文绝对没有”；可以说明一般情况，但不要假装知道论文未提供的细节。只有明确附上了相关页面时才下确定结论；不要引用当前未附上的段落。
7. 如果某个原因或目的是你的教学解读而不是论文明确说明，要用“一种理解是……”或“从方法结构看可能是……”标出这是推断，不要说成作者认为。
8. 英文术语第一次出现时保留原词，并用括号给出常见中文译名；之后用学生容易理解的中文讲。篇幅随问题复杂度调整：简单追问可以一两段说清，术语或技术的主体讲解通常约 500–900 个汉字；学生要简短再压缩，要深入可展开。`

const NO_SOURCE_CUE =
  /(?:不要|不用|不需要|无需|不必|别给?|别写|不做).{0,16}(?:引用|引文|逐字|原句|原话|摘录|摘抄|找原文|页码|出处)|(?:不要|不用|不需要|无需|别).{0,6}(?:原文|原句|引文)|(?:用|讲|说).{0,4}(?:大白话|通俗|人话)|通俗(?:地|一点)?(?:讲|解释|说)|without\s+(?:any\s+)?(?:quotes?|quotations?|citations?|verbatim)|in\s+(?:your|plain|simple)\s+(?:own\s+)?words/i
const SOURCE_CUE =
  /原文|原句|原话|逐字|引文|引述|出处|页码|第\s*(?:\d+|[一二三四五六七八九十百]+)\s*页|第几页|哪一?页|\b(?:quote|quotes|quotation|verbatim|citation|cite|exact wording|which page|what page)\b|(?:引用|摘录|摘抄|贴出|摘出).{0,10}(?:原文|原句|段落|句子|出处)|(?:where|find).{0,24}(?:the paper|authors?|text).{0,24}(?:say|state|write|mention|report|claim)/i
const CHINESE_PAPER_SUBJECT = /论文|文章|作者|本文|该研究|这项研究|摘要|引言|实验结果|正文/
const CHINESE_VERIFY =
  /(?:有没有|是否|真的).{0,26}(?:提到|提及|说到|说过|报告|报道|做过|进行|使用|用过|提出|证明|定义|发现|给出|包含|出现|采用)|(?:在哪|哪里|何处).{0,8}(?:提到|提及|说|写|定义|报告)/
const CHINESE_REPORTING =
  /报告|报道|指出|发现|提出|声称|认为|证明|得出|总结|贡献|创新点?|局限|实验结果|实验设置|数据集|评价指标|准确率|精度|结论/
const CHINESE_REPORT_ASK =
  /(?:主要|核心|关键|论文|文章的).{0,8}(?:贡献|创新点?|结论|局限(?:性)?|不足|实验结果|实验设置|数据集|评价指标|性能结果|研究问题|工作)|(?:贡献|创新点?|主要结论|实验(?:的)?结果|实验设置|数据集|评价指标|准确率|精度|分数|指标|局限(?:性)?|未来工作|作者是谁).{0,12}(?:是什么|有哪些|是多少|多少|为多少|怎么样|如何|分别)|(?:作者|论文|本文|作者们).{0,8}(?:为什么|为何|凭什么).{0,16}(?:选择|选用|采用|使用|用)/
const ENGLISH_REPORT_ASK =
  /\b(?:what\s+(?:are|were|is|was)\s+(?:the\s+)?(?:paper'?s\s+)?(?:contributions?|limitations?|findings?|results?|conclusions?|main idea)|(?:main|key)\s+(?:contributions?|findings?|results?|conclusions?)|what\s+(?:results?|accuracy|dataset|metric)\b|did\s+the\s+(?:paper|authors?)\s+(?:report|achieve|use|prove|mention|define|claim)|does\s+the\s+(?:paper|authors?)\s+(?:report|use|prove|mention|define|claim|show)|why\s+did\s+the\s+(?:paper|authors?)\s+(?:choose|use|adopt|select))\b/

/**
 * Resolve the answer contract. Explanation is the learning-first default;
 * source/evidence mode is selected only for explicit quotation, page,
 * verification or paper-reporting requests (or an explicit mode override).
 */
export function resolveChatMode(question: Pick<ChatQuestion, 'question' | 'mode'>): ChatMode {
  if (question.mode === 'explain' || question.mode === 'evidence') return question.mode
  const text = question.question.normalize('NFKC').trim().toLowerCase()
  if (NO_SOURCE_CUE.test(text)) return 'explain'
  if (SOURCE_CUE.test(text) || ENGLISH_REPORT_ASK.test(text)) return 'evidence'
  if (
    CHINESE_PAPER_SUBJECT.test(text) &&
    (CHINESE_VERIFY.test(text) || CHINESE_REPORTING.test(text) || CHINESE_REPORT_ASK.test(text))
  ) {
    return 'evidence'
  }
  if (CHINESE_REPORT_ASK.test(text)) return 'evidence'
  return 'explain'
}

function isCjkCodePoint(codePoint: number): boolean {
  return (
    (codePoint >= 0x3000 && codePoint <= 0x303f) ||
    (codePoint >= 0x3040 && codePoint <= 0x30ff) ||
    (codePoint >= 0x3400 && codePoint <= 0x4dbf) ||
    (codePoint >= 0x4e00 && codePoint <= 0x9fff) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7af) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xff00 && codePoint <= 0xffef)
  )
}

/**
 * Cheap, model-agnostic token estimate: CJK ≈ 1 token/char, everything else
 * ≈ 4 chars/token, plus a small fixed padding for chat/template overhead.
 */
export function estimateTokens(text: string): number {
  let cjk = 0
  let other = 0
  for (const char of text) {
    const codePoint = char.codePointAt(0) ?? 0
    if (isCjkCodePoint(codePoint)) cjk += 1
    else other += 1
  }
  return Math.ceil(cjk + other / 4) + 8
}

function effectivePageCount(context: PaperContext): number {
  return context.pageCount > 0 ? context.pageCount : context.pages.length
}

function headerText(context: PaperContext): string {
  return `论文标题：${context.title}\n作者：${context.authors.join(', ') || '未知'}\n页数：${context.pageCount}\n\n`
}

/** Compact page list, e.g. [3,4,5,9] -> `3–5、9`. */
function compactRanges(pages: ReadonlyArray<number>): string {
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

function omittedNotice(omittedPages: ReadonlyArray<number>, totalPages: number): string {
  return `\n[提示：上下文预算不足，未附上第 ${compactRanges(omittedPages)} 页 / 共 ${totalPages} 页。请只依据已附上的页面回答；如果问题涉及未附上的页面，请明确说明论文已附上的部分没有提到。]\n`
}

export interface ContextSelection {
  text: string
  coverage: ContextCoverage
}

/**
 * Select whole pages in order until either the character or estimated-token
 * budget is exhausted. Never sends a partial page and never silently drops
 * pages: anything omitted is listed in `coverage` and in a trailing notice.
 */
export function buildContextSelection(
  context: PaperContext,
  options: ContextBudgetOptions = {},
): ContextSelection {
  const charBudget = Math.max(1, Math.floor(options.charBudget ?? CONTEXT_CHAR_BUDGET))
  const tokenBudget = Math.max(1, Math.floor(options.tokenBudget ?? CONTEXT_TOKEN_BUDGET))
  const pages = context.pages
  const totalPages = effectivePageCount(context)
  const totalChars = pages.reduce((sum, page) => sum + page.text.length, 0)
  const header = headerText(context)

  const compose = (count: number): string => {
    const parts: string[] = [header]
    for (let index = 0; index < count; index += 1) {
      const page = pages[index]
      if (page === undefined) break
      parts.push(`\n[第 ${page.page} 页]\n${page.text}\n`)
    }
    const omitted = pages.slice(count).map((page) => page.page)
    if (omitted.length > 0) parts.push(omittedNotice(omitted, totalPages))
    return parts.join('')
  }
  const fits = (text: string): boolean =>
    text.length <= charBudget && estimateTokens(text) <= tokenBudget

  const includedPages: number[] = []
  let sentChars = 0
  let includedCount = 0
  for (let index = 0; index < pages.length; index += 1) {
    const page = pages[index]
    if (page === undefined) continue
    const candidate = compose(index + 1)
    if (!fits(candidate)) break
    includedPages.push(page.page)
    sentChars += page.text.length
    includedCount = index + 1
  }
  const omittedPages = pages.slice(includedCount).map((page) => page.page)
  const text = compose(includedCount)
  const bodyText = pages
    .slice(0, includedCount)
    .map((page) => page.text)
    .join('\n')
  const coverage: ContextCoverage = {
    totalPages,
    includedPages,
    omittedPages,
    sentChars,
    totalChars,
    estimatedTokens: bodyText.length > 0 ? estimateTokens(bodyText) : 0,
    truncated: omittedPages.length > 0,
  }
  return { text, coverage }
}

/** Page-marked whole-paper context for prompts (kept string-returning for callers). */
export function buildContextText(
  context: PaperContext,
  options: ContextBudgetOptions = {},
): string {
  return buildContextSelection(context, options).text
}

export interface ChatPrompt {
  system: string
  user: string
  mode: ChatMode
}

export const CHAT_QUOTE_MAX_CHARS = 12_000
export const CHAT_HISTORY_TURNS = 6
export const CHAT_HISTORY_TURN_CHARS = 4_000

export function buildChatPrompt(
  context: PaperContext,
  question: ChatQuestion,
  options: ContextBudgetOptions = {},
): ChatPrompt {
  const mode = resolveChatMode(question)
  const sections: string[] = [buildContextSelection(context, options).text]
  if (question.quoteText !== undefined && question.quoteText.trim().length > 0) {
    const page = question.quotePage === undefined ? '' : `（p.${question.quotePage}）`
    sections.push(
      `\n学生选中的原文${page}：\n> ${question.quoteText.trim().slice(0, CHAT_QUOTE_MAX_CHARS)}\n`,
    )
  }
  const history = (question.history ?? []).slice(-CHAT_HISTORY_TURNS)
  if (history.length > 0) {
    sections.push(
      `\n之前的对话：\n${history
        .map(
          (turn) =>
            `${turn.role === 'user' ? '学生' : '助教'}：${turn.content.slice(0, CHAT_HISTORY_TURN_CHARS)}`,
        )
        .join('\n')}\n`,
    )
  }
  sections.push(`\n学生的问题：${question.question.trim()}`)
  return {
    system: mode === 'explain' ? CHAT_EXPLAIN_SYSTEM_PROMPT : CHAT_SYSTEM_PROMPT,
    user: sections.join(''),
    mode,
  }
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

export interface PageText {
  page: number
  text: string
}

export interface QuoteVerification {
  verified: boolean
  page?: number
  tier?: BindTier
  matchedText?: string
  pageMismatch?: boolean
  reason?: string
}

const ELLIPSIS_PATTERN = /…|⋯|\.{3,}/
const MIN_QUOTE_CHARS = 4
/** A fuzzy (substring-tier) match must cover most of the normalized quote. */
const SUBSTRING_MIN_COVERAGE = 0.8

function recoverOriginalMatchedText(
  pages: ReadonlyArray<PageText>,
  pageNumber: number,
  matchedText: string | undefined,
): string | undefined {
  if (matchedText === undefined) return undefined
  const page = pages.find((item) => item.page === pageNumber)
  if (page === undefined) return matchedText
  const index = page.text.toLowerCase().indexOf(matchedText)
  if (index < 0) return matchedText
  return page.text.slice(index, index + matchedText.length)
}

/**
 * Locate a model-supplied verbatim quote in the real page texts.
 *
 * This checks only existence and location of the quoted text in the PDF, not
 * whether the quote semantically supports the surrounding claim.
 * - exact / normalized (whitespace, ligatures, hyphen line breaks, smart quotes)
 *   matches are accepted, including a case-insensitive retry;
 * - substring-tier matches are accepted only when they cover ≥ 80% of the quote
 *   (so a fabricated sentence that happens to share a common phrase fails);
 * - ellipsis-joined or < 4-char quotes are never accepted as verbatim;
 * - when the quote exists on another page, `page` is the real page and
 *   `pageMismatch` is true.
 */
export function verifyQuoteInPages(
  pages: ReadonlyArray<PageText>,
  quote: string,
  claimedPage?: number,
  minChars = MIN_QUOTE_CHARS,
): QuoteVerification {
  const trimmed = quote.trim()
  if (trimmed.length === 0) return { verified: false, reason: '未提供原文引文' }
  if (ELLIPSIS_PATTERN.test(trimmed)) {
    return { verified: false, reason: '引文含省略号，不是连续的逐字原文' }
  }
  const quoteNorm = normalizeText(trimmed)
  if (quoteNorm.length < MIN_QUOTE_CHARS) {
    return { verified: false, reason: '引文过短，无法在原文中逐字定位' }
  }
  const minimum = Math.max(MIN_QUOTE_CHARS, minChars)
  const sources = pages.map((page) => ({ page: page.page, text: page.text }))

  const attempt = (
    candidatePages: ReadonlyArray<PageText>,
    candidateQuote: string,
    lowercase: boolean,
  ): { accepted?: QuoteVerification; raw: ReturnType<QuoteBinder['bindClaim']> } => {
    const binder = new QuoteBinder(
      candidatePages.map((page) => ({ page: page.page, text: page.text })),
    )
    const raw = binder.bindClaim(
      {
        text: '',
        quote: candidateQuote,
        ...(claimedPage !== undefined ? { page: claimedPage } : {}),
      },
      minimum,
    )
    if (!raw.verified || raw.page === undefined) return { raw }
    if (raw.tier === 'substring') {
      const matchedNorm = normalizeText(raw.matchedText ?? '').length
      if (matchedNorm < Math.ceil(quoteNorm.length * SUBSTRING_MIN_COVERAGE)) return { raw }
    }
    const matchedText = lowercase
      ? recoverOriginalMatchedText(pages, raw.page, raw.matchedText)
      : raw.matchedText
    return {
      raw,
      accepted: {
        verified: true,
        page: raw.page,
        ...(raw.tier !== undefined ? { tier: raw.tier } : {}),
        ...(matchedText !== undefined ? { matchedText } : {}),
        pageMismatch: raw.pageMismatch === true,
      },
    }
  }

  const first = attempt(pages, trimmed, false)
  if (first.accepted !== undefined) return first.accepted

  const lowerPages = pages.map((page) => ({ page: page.page, text: page.text.toLowerCase() }))
  const second = attempt(lowerPages, trimmed.toLowerCase(), true)
  if (second.accepted !== undefined) return second.accepted

  if (first.raw.verified === true && first.raw.tier === 'substring') {
    return { verified: false, reason: '引文与原文仅部分重合，不是逐字连续的原文' }
  }
  if (second.raw.verified === true && second.raw.tier === 'substring') {
    return { verified: false, reason: '引文与原文仅部分重合，不是逐字连续的原文' }
  }
  if (first.raw.reason === 'quote too short') {
    return { verified: false, reason: '引文过短，无法在原文中逐字定位' }
  }
  return { verified: false, reason: '引文未在原文中定位（可能被改写或编造）' }
}

const CITATION_PATTERN = /\[p\.?\s*(\d{1,4})\](?:\s*(?:「([^」]*)」|“([^”]*)”|"([^"]*)"))?/gi

function extractClaim(answer: string, markerIndex: number): string | undefined {
  const prefix = answer.slice(0, markerIndex)
  const segments = prefix.split(/[。！？!?；;\n]/)
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const raw = (segments[index] ?? '').trim()
    if (raw.length === 0) continue
    const cleaned = raw
      .replace(/^[-*+]\s+/, '')
      .replace(/^\d+[.)、]\s*/, '')
      .replace(CITATION_PATTERN, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (cleaned.length > 0) return cleaned.slice(-200)
  }
  return undefined
}

export interface AskPaperDeps {
  llm: LlmTextPort
}

/**
 * Locate and normalize all citation markers in a model answer. `verified`
 * here means only that the verbatim quote was found in the real page text,
 * not that it semantically supports the claim.
 *
 * - located quote -> answer marker becomes `[p.actualPage]` and a citation
 *   with `verified: true` is returned (claimedPage kept when the model mislabeled it);
 * - quote missing / fabricated / too short -> answer marker becomes `[未在原文定位]`
 *   (the fabricated quote is removed), and a citation with `verified: false` is
 *   returned only when the claimed page is a real page;
 * - legacy `[p.N]` without a quote -> `[未在原文定位]`, plus an unlocated citation
 *   for a legal page (keeps old page-set expectations working).
 */
export function finalizeChatAnswer(
  context: PaperContext,
  answer: string,
  coverage?: ContextCoverage,
): ChatAnswer {
  const pages = context.pages
  const pageCount = effectivePageCount(context)
  const citations: EvidenceCitation[] = []
  const rendered: string[] = []
  let cursor = 0
  const pattern = new RegExp(CITATION_PATTERN.source, CITATION_PATTERN.flags)
  let match: RegExpExecArray | null = pattern.exec(answer)
  while (match !== null) {
    rendered.push(answer.slice(cursor, match.index))
    cursor = match.index + match[0].length
    const claimedPage = Number(match[1])
    const rawQuote = match[2] ?? match[3] ?? match[4]
    const quote = rawQuote === undefined ? '' : rawQuote.trim()
    const claim = extractClaim(answer, match.index)
    const legalClaimed =
      Number.isInteger(claimedPage) && claimedPage >= 1 && claimedPage <= pageCount

    if (quote.length > 0) {
      const check = verifyQuoteInPages(pages, quote, claimedPage, MIN_QUOTE_CHARS)
      if (check.verified && check.page !== undefined) {
        const actualPage = check.page
        citations.push({
          id: `c-${citations.length + 1}`,
          page: actualPage,
          label: `第 ${actualPage} 页`,
          ...(claimedPage !== actualPage ? { claimedPage } : {}),
          verified: true,
          quote,
          ...(claim !== undefined ? { claim } : {}),
          ...(check.tier !== undefined ? { tier: check.tier } : {}),
          ...(check.matchedText !== undefined ? { matchedText: check.matchedText } : {}),
        })
        rendered.push(`[p.${actualPage}]`)
      } else {
        const reason = check.reason ?? '引文未在原文中定位'
        if (legalClaimed) {
          citations.push({
            id: `c-${citations.length + 1}`,
            page: claimedPage,
            label: `第 ${claimedPage} 页`,
            claimedPage,
            verified: false,
            quote,
            ...(claim !== undefined ? { claim } : {}),
            reason,
          })
        }
        rendered.push('[未在原文定位]')
      }
    } else {
      if (legalClaimed) {
        citations.push({
          id: `c-${citations.length + 1}`,
          page: claimedPage,
          label: `第 ${claimedPage} 页`,
          claimedPage,
          verified: false,
          ...(claim !== undefined ? { claim } : {}),
          reason: '未提供原文引文，无法定位原文',
        })
      }
      rendered.push('[未在原文定位]')
    }
    match = pattern.exec(answer)
  }
  rendered.push(answer.slice(cursor))

  const selection = buildContextSelection(context)
  return {
    answer: rendered.join('').trim(),
    citations,
    contextChars: selection.text.length,
    keywords: context.keywords,
    mode: 'evidence',
    context: coverage ?? selection.coverage,
  }
}

const EXPLAIN_CITATION_HYGIENE =
  /(?:\[p\.?\s*\d{1,4}\]|［p\.?\s*\d{1,4}］)(?:\s*(?:「[^」]*」|“[^”]*”|"[^"]*"))?/gi

/**
 * Finalize a tutoring answer. Explanations deliberately have no quotation
 * contract: prose stays intact and no evidence cards are produced. Only stray
 * project citation syntax is stripped defensively (e.g. imitated from history).
 */
export function finalizeExplainAnswer(
  context: PaperContext,
  answer: string,
  coverage?: ContextCoverage,
): ChatAnswer {
  const selection = buildContextSelection(context)
  return {
    answer: answer.replace(EXPLAIN_CITATION_HYGIENE, '').trim(),
    citations: [],
    contextChars: selection.text.length,
    keywords: context.keywords,
    mode: 'explain',
    context: coverage ?? selection.coverage,
  }
}

/** Stream text deltas into a single answer (used by the polling chat job). */
export async function collectStreamAnswer(
  stream: AsyncIterable<Record<string, unknown>>,
  context: PaperContext,
  coverage?: ContextCoverage,
  mode: ChatMode = 'evidence',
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
  const effective = coverage ?? buildContextSelection(context).coverage
  return mode === 'explain'
    ? finalizeExplainAnswer(context, text, effective)
    : finalizeChatAnswer(context, text, effective)
}

export async function askPaper(
  context: PaperContext,
  question: ChatQuestion,
  deps: AskPaperDeps,
  coverage?: ContextCoverage,
): Promise<ChatAnswer> {
  if (question.question.trim().length === 0) {
    throw appError('ERR_VALIDATION', '问题不能为空')
  }
  const selection = buildContextSelection(context)
  const prompt = buildChatPrompt(context, question)
  const answer = await deps.llm.complete(
    {
      system: prompt.system,
      user: prompt.user,
      temperature: prompt.mode === 'explain' ? 0.5 : 0.3,
    },
    undefined,
  )
  return prompt.mode === 'explain'
    ? finalizeExplainAnswer(context, answer, coverage ?? selection.coverage)
    : finalizeChatAnswer(context, answer, coverage ?? selection.coverage)
}
