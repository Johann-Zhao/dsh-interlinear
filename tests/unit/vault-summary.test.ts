import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { LlmTextPort } from '../../src/host/llm/port'
import { estimateTokens } from '../../src/host/vault/chat'
import { noteFilePath, vaultPaths } from '../../src/host/vault/config'
import { buildPaperContext } from '../../src/host/vault/context'
import { renderNote } from '../../src/host/vault/note'
import {
  buildSummaryPrompt,
  generateSummary,
  parseStructuredSummaryFields,
  parseSummaryFields,
  readStoredSummary,
  renderStructuredSummaryFields,
  renderSummaryMarkdown,
  SUMMARY_MAP_SYSTEM_PROMPT,
  SUMMARY_SYSTEM_PROMPT,
  sanitizeCitations,
  writeStoredSummary,
} from '../../src/host/vault/summary'
import type { PaperContext } from '../../src/shared/vault'

let root: string
let vault: string

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'rd-summary-'))
  vault = path.join(root, 'vault')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const pageOf = (page: number, text: string) => ({ page, text }) as never

function ctxOf(pages: Array<[number, string]>, title = 'Demo Paper'): PaperContext {
  return buildPaperContext({
    id: 'x',
    title,
    authors: ['Ada'],
    pages: pages.map(([page, text]) => pageOf(page, text)),
    pageCount: pages.length,
    pdfMtimeMs: 1,
  })
}

const context = {
  id: 'x',
  title: 'Demo Paper',
  authors: ['Ada'],
  pageCount: 3,
  chars: 100,
  pages: [pageOf(1, 'abstract text'), pageOf(2, 'method text'), pageOf(3, 'experiments')],
  keywords: ['demo'],
  preparedAt: '2026-01-01T00:00:00.000Z',
  pdfMtimeMs: 1,
}

const evidenceContext = ctxOf([
  [1, 'Abstract: We study bearing fault diagnosis under limited labels.'],
  [2, 'Our method uses a contrastive pretraining objective with a lightweight encoder.'],
  [3, 'Experiments on three datasets show a 4.2% accuracy gain over the baseline.'],
  [4, 'The approach requires substantial GPU memory, which limits deployment on embedded devices.'],
])

function structuredJson(
  fields: Record<string, { text: string; evidence: Array<{ quote: string; page: number }> }>,
): string {
  return JSON.stringify(fields)
}

function validStructuredFields(): Record<
  string,
  { text: string; evidence: Array<{ quote: string; page: number }> }
> {
  return {
    tldr: {
      text: '一句话结论',
      evidence: [{ quote: 'We study bearing fault diagnosis under limited labels.', page: 1 }],
    },
    problem: {
      text: '研究少标签故障诊断',
      evidence: [{ quote: 'We study bearing fault diagnosis under limited labels.', page: 1 }],
    },
    method: {
      text: '对比预训练方法',
      evidence: [
        {
          quote: 'Our method uses a contrastive pretraining objective with a lightweight encoder.',
          page: 2,
        },
      ],
    },
    experiment: {
      text: '三个数据集上提升 4.2%',
      evidence: [
        {
          quote: 'Experiments on three datasets show a 4.2% accuracy gain over the baseline.',
          page: 3,
        },
      ],
    },
    contribution: {
      text: '提出轻量编码器',
      evidence: [
        {
          quote: 'Our method uses a contrastive pretraining objective with a lightweight encoder.',
          page: 2,
        },
      ],
    },
    limitation: { text: '论文未明确说明局限', evidence: [] },
  }
}

describe('summary prompt and rendering', () => {
  it('includes title, pages and the structured JSON field contract', () => {
    const prompt = buildSummaryPrompt(context)
    expect(prompt.user).toContain('Demo Paper')
    expect(prompt.user).toContain('[第 2 页]')
    expect(prompt.user).toContain('"limitation"')
    expect(prompt.user).toContain('"evidence"')
    expect(prompt.user).toContain('"quote"')
    expect(prompt.user).toContain('"page"')
    expect(prompt.system).toContain('[p.N]')
    expect(prompt.system).toContain('逐字')
    expect(prompt.system).toContain('禁止编造')
    expect(prompt.system).not.toContain('```')
  })

  it('keeps every page in the single-shot prompt beyond the old 120k slice', () => {
    const pages: Array<[number, string]> = []
    for (let index = 1; index <= 5; index += 1) {
      const head = `HEAD-${index} `
      const tail = `TAIL-${index}`
      const filler = 'paper text '.repeat(2500) // 27,500 chars per page
      pages.push([index, `${head}${filler}${tail}`])
    }
    const huge = ctxOf(pages)
    expect(huge.pages.reduce((sum, page) => sum + page.text.length, 0)).toBeGreaterThan(120_000)
    const prompt = buildSummaryPrompt(huge)
    for (let index = 1; index <= 5; index += 1) {
      expect(prompt.user).toContain(`[第 ${index} 页]`)
      expect(prompt.user).toContain(`TAIL-${index}`)
    }
    expect(prompt.user).not.toContain('超出上下文预算')
  })

  it('validates the model JSON and renders bullet fields (legacy strings)', () => {
    const fields = parseSummaryFields({
      tldr: '一句话 [p.1]',
      problem: '问题 [p.2]',
      method: '方法 [p.2]',
      experiment: '实验 [p.3]',
      contribution: '贡献 [p.3]',
      limitation: '局限 [p.99]',
    })
    const markdown = renderSummaryMarkdown(fields, 3, '2026-10-21')
    expect(markdown).toContain('AI 摘要（2026-10-21）')
    expect(markdown).toContain('**一句话**：一句话 [p.1]')
    // invalid page citation is stripped (page 99 does not exist)
    expect(markdown).toContain('**局限**：局限')
    expect(markdown).not.toContain('[p.99]')
    expect(() => parseSummaryFields({ tldr: 'x' })).toThrow()
  })

  it('sanitizes out-of-range citations only', () => {
    expect(sanitizeCitations('a [p.1] b [p.9]', 3)).toBe('a [p.1] b ')
  })

  it('generates via the llm port and flags legacy flat-string output as unverified', async () => {
    const result = await generateSummary(context, {
      complete: async () =>
        JSON.stringify({
          tldr: '结论 [p.1]',
          problem: '问题 [p.1]',
          method: '方法 [p.2]',
          experiment: '实验 [p.3]',
          contribution: '贡献 [p.3]',
          limitation: '未说明',
        }),
    })
    expect(result.fields.method).toBe('方法 [p.2]')
    expect(result.markdown).toContain('**方法**：方法 [p.2]')
    expect(result.legacy).toBe(true)
    expect(result.mode).toBe('single')
    expect(result.notice).toContain('旧版扁平字符串')
    expect(result.notice).toContain('引文未做结构化定位')
  })
})

describe('structured evidence verification and rendering', () => {
  it('parses structured fields and rejects too few filled fields', () => {
    const structured = parseStructuredSummaryFields(validStructuredFields())
    expect(structured.method.text).toBe('对比预训练方法')
    expect(structured.method.evidence).toEqual([
      {
        quote: 'Our method uses a contrastive pretraining objective with a lightweight encoder.',
        page: 2,
      },
    ])
    expect(() => parseStructuredSummaryFields({ tldr: { text: 'x', evidence: [] } })).toThrow()
  })

  it('renders only located real pages, cleans model citations, and labels unlocated/missing evidence', () => {
    const structured = parseStructuredSummaryFields({
      tldr: {
        text: '论文研究少标签轴承故障诊断 [p.1]',
        evidence: [{ quote: 'We study bearing fault diagnosis under limited labels.', page: 1 }],
      },
      problem: {
        // Quote exists on page 2 but the model claimed page 1 -> real page 2.
        text: '问题：少标签故障诊断 [p.1]',
        evidence: [
          {
            quote:
              'Our method uses a contrastive pretraining objective with a lightweight encoder.',
            page: 1,
          },
        ],
      },
      method: {
        text: '模型写的方法结论 [p.2]',
        evidence: [
          { quote: 'A completely fabricated sentence that is not in the paper.', page: 2 },
        ],
      },
      experiment: {
        text: '实验结论没有附引文 [p.3]',
        evidence: [],
      },
      contribution: {
        text: '论文未明确说明贡献。',
        evidence: [],
      },
      limitation: {
        // Two verified quotes on the same real page are deduplicated; one is mislabeled.
        text: '部署受显存限制 [p.1]',
        evidence: [
          {
            quote:
              'The approach requires substantial GPU memory, which limits deployment on embedded devices.',
            page: 1,
          },
          { quote: 'requires substantial GPU memory', page: 4 },
        ],
      },
    })
    const rendered = renderStructuredSummaryFields(structured, evidenceContext.pages)
    expect(rendered.fields.tldr).toBe('论文研究少标签轴承故障诊断 [p.1]')
    expect(rendered.fields.problem).toBe('问题：少标签故障诊断 [p.2]')
    expect(rendered.fields.method).toBe('模型写的方法结论（有 1 条引文未在原文定位）')
    expect(rendered.fields.experiment).toBe('实验结论没有附引文（未附原文引文）')
    // “论文未明确说明” is not a factual claim -> no noise added.
    expect(rendered.fields.contribution).toBe('论文未明确说明贡献。')
    expect(rendered.fields.limitation).toBe('部署受显存限制 [p.4]')
    expect(rendered.stats).toEqual({ total: 5, verified: 4, unverified: 1 })

    const markdown = renderSummaryMarkdown(rendered.fields, evidenceContext.pageCount, '2026-10-21')
    expect(markdown).toContain('**一句话**：论文研究少标签轴承故障诊断 [p.1]')
    expect(markdown).toContain('**问题**：问题：少标签故障诊断 [p.2]')
    expect(markdown).toContain('（有 1 条引文未在原文定位）')
    expect(markdown).toContain('（未附原文引文）')
    expect(markdown).not.toContain('completely fabricated')
    expect(markdown).not.toContain('[p.99]')
  })

  it('generates a single-call structured summary with verified evidence and a notice', async () => {
    const calls: Array<{ system: string; user: string }> = []
    const llm: LlmTextPort = {
      complete: async (request) => {
        calls.push({ system: request.system, user: request.user })
        return structuredJson({
          tldr: {
            text: '论文研究少标签轴承故障诊断 [p.3]',
            evidence: [
              { quote: 'We study bearing fault diagnosis under limited labels.', page: 1 },
            ],
          },
          problem: {
            text: '问题结论',
            evidence: [
              { quote: 'We study bearing fault diagnosis under limited labels.', page: 1 },
            ],
          },
          method: {
            text: '方法结论 [p.2]',
            evidence: [
              {
                quote:
                  'Our method uses a contrastive pretraining objective with a lightweight encoder.',
                page: 2,
              },
            ],
          },
          experiment: {
            text: '实验结论',
            evidence: [
              {
                quote: 'Experiments on three datasets show a 4.2% accuracy gain over the baseline.',
                page: 3,
              },
            ],
          },
          contribution: {
            text: '贡献结论',
            evidence: [
              {
                quote:
                  'Our method uses a contrastive pretraining objective with a lightweight encoder.',
                page: 2,
              },
            ],
          },
          limitation: {
            text: '论文未明确说明局限',
            evidence: [],
          },
        })
      },
    }
    const now = new Date('2026-10-21T08:00:00Z')
    const result = await generateSummary(evidenceContext, llm, now)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.system).toBe(SUMMARY_SYSTEM_PROMPT)
    expect(calls[0]?.user).toContain('[第 4 页]')
    expect(calls[0]?.user).toContain('limitation')
    expect(result.mode).toBe('single')
    expect(result.legacy).toBe(false)
    expect(result.markdown).toContain('AI 摘要（2026-10-21）')
    // Model's own [p.3] is stripped; verified evidence appends the real page 1.
    expect(result.fields.tldr).toBe('论文研究少标签轴承故障诊断 [p.1]')
    expect(result.fields.method).toBe('方法结论 [p.2]')
    expect(result.fields.limitation).toBe('论文未明确说明局限')
    // The model's wrong [p.3] on tldr is cleaned; only the verified experiment page 3 remains.
    expect(result.fields.tldr).not.toContain('[p.3]')
    expect(result.markdown).toContain('**实验**：实验结论 [p.3]')
    expect(result.verification).toEqual({ total: 5, verified: 5, unverified: 0 })
    expect(result.notice).toContain('全文 4 页单次归纳')
    expect(result.notice).toContain('引文原文定位 5/5 条成功')
  })

  it('sends a 79-page ~324k-character paper in one structured call', async () => {
    const pages: Array<[number, string]> = []
    for (let index = 1; index <= 79; index += 1) {
      const head = `P${index}-HEAD `
      const tail = `P${index}-TAIL`
      pages.push([
        index,
        `${head}${'This is an English paper sentence about methods. '.repeat(84)}${tail}`,
      ])
    }
    const paper = ctxOf(pages, 'Long Survey')
    expect(paper.pages.reduce((sum, page) => sum + page.text.length, 0)).toBeGreaterThan(300_000)
    const calls: Array<{ system: string; user: string }> = []
    const result = await generateSummary(paper, {
      complete: async (request) => {
        calls.push({ system: request.system, user: request.user })
        return structuredJson(validStructuredFields())
      },
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.user).toContain('[第 79 页]')
    expect(calls[0]?.user).toContain('P79-TAIL')
    expect(result.mode).toBe('single')
    expect(result.notice).toContain('全文 79 页单次归纳')
  })

  it('marks every unverified evidence item and missing evidence explicitly', async () => {
    const result = await generateSummary(evidenceContext, {
      complete: async () =>
        structuredJson({
          tldr: {
            text: '结论一 [p.1]',
            evidence: [
              { quote: 'This sentence was fabricated by the model for testing.', page: 1 },
            ],
          },
          problem: { text: '问题没有引文 [p.2]', evidence: [] },
          method: {
            text: '方法 [p.2]',
            evidence: [
              {
                quote:
                  'Our method uses a contrastive pretraining objective with a lightweight encoder.',
                page: 2,
              },
            ],
          },
          experiment: { text: '实验 [p.3]', evidence: [] },
          contribution: { text: '论文未提及贡献', evidence: [] },
          limitation: { text: '局限 [p.4]', evidence: [] },
        }),
    })
    expect(result.fields.tldr).toBe('结论一（有 1 条引文未在原文定位）')
    expect(result.fields.problem).toBe('问题没有引文（未附原文引文）')
    expect(result.fields.method).toBe('方法 [p.2]')
    expect(result.fields.experiment).toBe('实验（未附原文引文）')
    expect(result.fields.contribution).toBe('论文未提及贡献')
    expect(result.fields.limitation).toBe('局限（未附原文引文）')
    expect(result.markdown).not.toContain('[p.1]')
    expect(result.markdown).not.toContain('fabricated by the model')
    expect(result.verification).toEqual({ total: 2, verified: 1, unverified: 1 })
    expect(result.notice).toContain('引文原文定位 1/2 条成功')
    expect(result.notice).toContain('1 条未定位')
  })
})

// --- Map-reduce fake LLM helpers ----------------------------------------------

const LONG_PAGE_COUNT = 9
const LONG_CHAR_BUDGET = 1200

function longPaper(count = LONG_PAGE_COUNT): PaperContext {
  const pages: Array<[number, string]> = []
  for (let index = 1; index <= count; index += 1) {
    pages.push([
      index,
      `PAGE-${index} This is the evidence sentence for page ${index}. Second evidence sentence page ${index}. ` +
        'padding words for the chunk budget '.repeat(6),
    ])
  }
  return ctxOf(pages, 'Long Paper')
}

type ChatRequest = { system: string; user: string; temperature?: number }

function isMapRequest(request: ChatRequest): boolean {
  return request.system === SUMMARY_MAP_SYSTEM_PROMPT
}

function pageNumbersIn(text: string): number[] {
  return [...text.matchAll(/\[第\s+(\d+)\s+页\]/g)].map((match) => Number(match[1]))
}

function mapReplyFor(request: ChatRequest): string {
  const pages = pageNumbersIn(request.user)
  const first = pages[0] ?? 1
  const last = pages[pages.length - 1] ?? first
  return JSON.stringify({
    points: [
      {
        field: 'method',
        text: `CHUNK-POINT-${first}-${last}`,
        evidence: [{ quote: `This is the evidence sentence for page ${first}.`, page: first }],
      },
      {
        field: 'experiment',
        text: `SECOND-POINT-${first}`,
        evidence: [{ quote: `Second evidence sentence page ${first}.`, page: first }],
      },
    ],
  })
}

function reduceReplyFor(request: ChatRequest): string {
  const markers = [
    ...new Set([...request.user.matchAll(/CHUNK-POINT-\d+-\d+/g)].map((match) => match[0])),
  ]
  const evidences = [...request.user.matchAll(/p\.(\d+)「([^」]+)」/g)].map((match) => ({
    page: Number(match[1]),
    quote: match[2] as string,
  }))
  const keys = ['tldr', 'problem', 'method', 'experiment', 'contribution', 'limitation']
  const payload: Record<
    string,
    { text: string; evidence: Array<{ quote: string; page: number }> }
  > = {}
  keys.forEach((key, index) => {
    payload[key] = {
      text: `汇总-${index + 1}：${markers.join(' ')}`,
      evidence: evidences.slice(0, Math.min(2, evidences.length)),
    }
  })
  return JSON.stringify(payload)
}

describe('long-paper map-reduce summary', () => {
  it('maps only each chunk within budget, feeds every chunk point to one reduce call, and renders all chunk info', async () => {
    const paper = longPaper()
    const requests: ChatRequest[] = []
    const llm: LlmTextPort = {
      complete: async (request) => {
        const recorded: ChatRequest = { system: request.system, user: request.user }
        requests.push(recorded)
        return isMapRequest(recorded) ? mapReplyFor(recorded) : reduceReplyFor(recorded)
      },
    }
    const result = await generateSummary(paper, llm, new Date('2026-10-21T08:00:00Z'), {
      charBudget: LONG_CHAR_BUDGET,
    })
    const mapRequests = requests.filter(isMapRequest)
    const reduceRequests = requests.filter((request) => !isMapRequest(request))
    expect(mapRequests.length).toBeGreaterThan(1)
    expect(reduceRequests).toHaveLength(1)
    expect(requests.length).toBeGreaterThan(1)
    expect(reduceRequests[0]?.system).toBe(SUMMARY_SYSTEM_PROMPT)

    const seenPages: number[] = []
    for (const request of mapRequests) {
      // Each map prompt fits the configured budget.
      expect(request.system.length + request.user.length).toBeLessThanOrEqual(LONG_CHAR_BUDGET)
      expect(estimateTokens(`${request.system}\n${request.user}`)).toBeLessThanOrEqual(180_000)
      // It contains only its own chunk's pages (pairwise disjoint).
      const pages = pageNumbersIn(request.user)
      expect(pages.length).toBeGreaterThan(0)
      for (const page of pages) {
        expect(seenPages).not.toContain(page)
        seenPages.push(page)
      }
      // Every page in the chunk appears with its real [第 N 页] marker.
      for (const page of pages) expect(request.user).toContain(`[第 ${page} 页]`)
    }
    expect([...seenPages].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
    // No chunk leaked text from a page outside that chunk.
    for (const request of mapRequests) {
      for (let page = 1; page <= LONG_PAGE_COUNT; page += 1) {
        if (pageNumbersIn(request.user).includes(page)) continue
        expect(request.user).not.toContain(`evidence sentence for page ${page}.`)
      }
    }

    // Reduce prompt contains every chunk's point markers and evidence.
    const reduceUser = reduceRequests[0]?.user ?? ''
    const uniqueMarkers = [
      ...new Set([...reduceUser.matchAll(/CHUNK-POINT-\d+-\d+/g)].map((match) => match[0])),
    ]
    expect(uniqueMarkers.length).toBeGreaterThan(1)
    for (let index = 1; index <= LONG_PAGE_COUNT; index += 1) {
      expect(seenPages).toContain(index)
    }
    expect(reduceUser).toContain('【片段 1】')
    expect(reduceUser).toContain(`【片段 ${mapRequests.length}】`)
    expect(reduceUser).not.toContain('This is the evidence sentence for page 1. '.repeat(2))

    // Final markdown/fields cover every chunk's recognizable marker.
    for (const marker of uniqueMarkers) {
      expect(result.fields.tldr).toContain(marker)
      expect(result.fields.method).toContain(marker)
      expect(result.fields.limitation).toContain(marker)
    }
    expect(result.fields.problem).toContain('汇总-2')
    expect(result.fields.experiment).toContain('汇总-4')
    expect(result.markdown).toContain('**一句话**：汇总-1')
    expect(result.markdown).toContain('**局限**：汇总-6')
    expect(result.mode).toBe('map-reduce')
    expect(result.legacy).toBe(false)
    expect(result.notice).toContain(`全文 ${LONG_PAGE_COUNT} 页分 ${mapRequests.length} 段归纳`)
    expect(result.notice).toContain('覆盖第 1–9 页')
    expect(result.notice).toContain('引文原文定位')
    expect(result.verification.verified).toBe(result.verification.total)
    expect(result.verification.total).toBeGreaterThan(0)
  })

  it('retries a malformed map output once and then succeeds', async () => {
    const paper = longPaper()
    let mapAttempts = 0
    let reduceCalls = 0
    const result = await generateSummary(
      paper,
      {
        complete: async (request) => {
          const recorded: ChatRequest = { system: request.system, user: request.user }
          if (isMapRequest(recorded)) {
            mapAttempts += 1
            if (mapAttempts === 1)
              return 'not json at all, the model rambled instead of returning points'
            return mapReplyFor(recorded)
          }
          reduceCalls += 1
          return reduceReplyFor(recorded)
        },
      },
      new Date('2026-10-21T08:00:00Z'),
      { charBudget: LONG_CHAR_BUDGET },
    )
    expect(result.mode).toBe('map-reduce')
    expect(reduceCalls).toBe(1)
    const segments = Number(/分 (\d+) 段归纳/.exec(result.notice)?.[1])
    expect(segments).toBeGreaterThan(1)
    expect(mapAttempts).toBe(segments + 1)
    expect(result.notice).not.toContain('未抽取到要点')
    expect(result.verification.verified).toBe(result.verification.total)
  })

  it('fails with ERR_MODEL_RESPONSE_INVALID after retries when map output stays malformed', async () => {
    let mapAttempts = 0
    let reduceCalls = 0
    const llm: LlmTextPort = {
      complete: async (request) => {
        if (request.system === SUMMARY_MAP_SYSTEM_PROMPT) {
          mapAttempts += 1
          return '{"points":"this is not an array"}'
        }
        reduceCalls += 1
        return structuredJson(validStructuredFields())
      },
    }
    await expect(
      generateSummary(longPaper(), llm, new Date('2026-10-21T08:00:00Z'), {
        charBudget: LONG_CHAR_BUDGET,
      }),
    ).rejects.toMatchObject({ code: 'ERR_MODEL_RESPONSE_INVALID' })
    expect(mapAttempts).toBe(2)
    expect(reduceCalls).toBe(0)
  })

  it('states an omitted/empty chunk explicitly in notice instead of hiding it', async () => {
    const paper = longPaper()
    let mapCalls = 0
    const result = await generateSummary(
      paper,
      {
        complete: async (request) => {
          const recorded: ChatRequest = { system: request.system, user: request.user }
          if (isMapRequest(recorded)) {
            mapCalls += 1
            if (mapCalls === 1) return '{"points":[]}'
            return mapReplyFor(recorded)
          }
          return reduceReplyFor(recorded)
        },
      },
      new Date('2026-10-21T08:00:00Z'),
      { charBudget: LONG_CHAR_BUDGET },
    )
    expect(mapCalls).toBeGreaterThan(1)
    expect(result.notice).toContain('未抽取到要点')
    expect(result.notice).toContain(`分 ${mapCalls} 段归纳`)
    expect(result.notice).toContain('覆盖第 1–9 页')
  })

  it('splits a single oversized page without dropping any of its text', async () => {
    const tokens = Array.from(
      { length: 20 },
      (_, index) => `OVERSIZE-TOKEN-${String(index + 1).padStart(2, '0')}`,
    )
    const paper = ctxOf(
      [[1, tokens.join(' ') + ' ' + 'filler words '.repeat(120)]],
      'One Huge Page',
    )
    const mapUsers: string[] = []
    const result = await generateSummary(
      paper,
      {
        complete: async (request) => {
          const recorded: ChatRequest = { system: request.system, user: request.user }
          if (isMapRequest(recorded)) {
            mapUsers.push(recorded.user)
            return '{"points":[{"field":"other","text":"要点","evidence":[]}]}'
          }
          return structuredJson({
            ...validStructuredFields(),
            tldr: { text: '单页要点', evidence: [] },
          })
        },
      },
      new Date('2026-10-21T08:00:00Z'),
      { charBudget: 700 },
    )
    expect(mapUsers.length).toBeGreaterThan(1)
    for (const user of mapUsers) {
      // still contains the real page marker
      expect(user).toContain('[第 1 页]')
      expect(user.length + SUMMARY_MAP_SYSTEM_PROMPT.length).toBeLessThanOrEqual(700)
    }
    // Concatenating the chunk bodies in order reconstructs the whole page text:
    // no character is dropped (a chunk boundary may fall inside a word).
    const original = paper.pages[0]?.text ?? ''
    const reconstructed = mapUsers
      .map((user) => {
        const prefix = '不是全文）：'
        const afterPrefix = user.slice(user.indexOf(prefix) + prefix.length)
        const suffixIndex = afterPrefix.lastIndexOf('\n请只抽取本段要点并输出 JSON')
        const body = afterPrefix.slice(0, suffixIndex).trim()
        return body.replace(/^\[第 1 页\](?:（续）)?\n/, '')
      })
      .join('')
    expect(reconstructed).toBe(original)
    expect(tokens.some((token) => reconstructed.includes(token))).toBe(true)
    expect(result.mode).toBe('map-reduce')
    expect(result.notice).toContain('覆盖第 1 页')
  })
})

describe('summary note persistence', () => {
  async function seed(id: string): Promise<void> {
    const dir = path.join(vaultPaths(vault).papersDir, id)
    await mkdir(dir, { recursive: true })
    await writeFile(
      noteFilePath(vault, id),
      renderNote({ id, title: 'Demo', authors: ['Ada'] }),
      'utf8',
    )
  }

  it('writes the summary section and flips frontmatter state', async () => {
    await seed('x')
    const stored = writeStoredSummary(vault, 'x', '**一句话**：结论 [p.1]', 'ai')
    expect(stored.state).toBe('ai')
    expect(readStoredSummary(vault, 'x').markdown).toContain('结论 [p.1]')
    expect(readStoredSummary(vault, 'x').state).toBe('ai')

    const edited = writeStoredSummary(vault, 'x', '我自己改的摘要', 'edited')
    expect(edited.state).toBe('edited')
    expect(readStoredSummary(vault, 'x').markdown).toBe('我自己改的摘要')
  })
})
