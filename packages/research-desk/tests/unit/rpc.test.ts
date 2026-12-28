import { describe, expect, it } from 'vitest'
import { resolveHostConfig } from '../../src/host/config'
import { createRpcHandler, type LibraryGateway, parseChatQuestion } from '../../src/host/rpc'
import type { PaperRecord, PaperSummary } from '../../src/shared/library'
import { summarize } from '../../src/shared/library'
import { RPC_METHODS } from '../../src/shared/rpc'

const fixedNow = new Date('2026-10-20T04:00:00.000Z')

const record: PaperRecord = {
  schema: 1,
  id: '2011-randall-rolling-element',
  title: 'Rolling element bearing diagnostics — A tutorial',
  authors: ['Randall, S.'],
  venue: 'MSSP',
  year: 2011,
  doi: '10.1016/j.ymssp.2010.07.017',
  labels: ['fault-diagnosis'],
  primaryLabel: 'fault-diagnosis',
  archiveState: 'unread',
  readingState: 'unread',
  tier: 'skim',
  passes: [],
  humanFields: [],
  createdAt: fixedNow.toISOString(),
  updatedAt: fixedNow.toISOString(),
}

const gateway: LibraryGateway = {
  list: async (): Promise<PaperSummary[]> => [summarize(record)],
  get: async (id) => (id === record.id ? record : undefined),
  importFile: async () => ({ status: 'created', record, pageCount: 3, quality: 'high' }),
  importFolder: async () => [
    { file: 'a.pdf', status: 'created', id: record.id, title: record.title },
  ],
  updateMeta: async (_id, patch) => ({ ...record, ...(patch as Partial<PaperRecord>) }),
  open: async () => ({ record, pageCount: 3, page: { page: 1 }, base64: '' }),
  openPage: async () => ({ record, pageCount: 3, page: { page: 2 } }),
  pdfChunk: async (offset, length) => ({ offset, size: length, base64: '', bytesRead: 0 }),
  translate: async () => ({
    translation: '译文',
    cached: false,
    termsUsed: [],
    glossaryViolations: [],
    chunks: 1,
  }),
  translateInline: async (_id, request) => ({
    page: request.page,
    units: [],
    missingIds: request.units.map((unit) => unit.id),
    cached: false,
  }),
  lookup: async () => undefined,
  highlights: async () => [],
  addHighlight: async (id, input) => [{ id: 'hl-01', quote: input.quote, page: input.page }],
  removeHighlight: async () => [],
  prepareContext: async (id) => ({
    id,
    title: 'X',
    pageCount: 3,
    chars: 1000,
    keywords: ['k'],
    cached: false,
  }),
  askPaper: async () => ({
    answer: '答案 [p.1]',
    citations: [{ page: 1, label: '第 1 页' }],
    contextChars: 1000,
    keywords: [],
  }),
  getSummary: async () => ({ markdown: '', state: 'none' }),
  generateSummary: async () => ({ markdown: '**一句话**：x [p.1]', state: 'ai' }),
  saveSummary: async (_id, markdown) => ({ markdown, state: 'edited' }),
  startChat: async () => ({ jobId: 'job-1' }),
  pollChat: async () => ({ text: '答案 [p.1]', done: true }),
  getNoteMeta: async (id) => ({
    id,
    title: 'X',
    authors: [],
    tags: ['t'],
    status: '待读',
  }),
  setNoteMeta: async (id, patch) => ({
    id,
    title: 'X',
    authors: [],
    tags: patch.tags ?? [],
    status: patch.status ?? '待读',
  }),
  getLastPage: async () => null,
  setLastPage: async (_id, page) => ({
    status: 'saved',
    page,
    detail: { status: '待读', lastPage: page } as never,
  }),
  searchPaper: async () => [
    { page: 2, count: 1, snippet: 'x', occurrences: [{ ordinal: 0, snippet: 'x' }] },
  ],
  previewNote: async () => '---\nid: x\n---\n\n## 摘要\n',
  uploadStart: async () => ({ uploadId: 'up-1', chunkSize: 1024 }),
  uploadChunk: async (_uploadId, _offset, base64) => ({
    received: base64.length,
    size: base64.length,
  }),
  uploadFinish: async () => ({ status: 'created', record }),
  uploadAbort: async () => ({ aborted: false }),
}

function handler(overrides: Partial<Parameters<typeof createRpcHandler>[0]> = {}) {
  return createRpcHandler({
    version: '0.1.0',
    dataRoot: 'C:/Users/test/Documents/ResearchDesk',
    model: 'deepseek-flash',
    now: () => fixedNow,
    library: gateway,
    ...overrides,
  })
}

const signal = new AbortController().signal

describe('host rpc', () => {
  it('answers ping with version, data root and host time', async () => {
    const result = await handler()('ping', {}, signal)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value).toEqual({
        ok: true,
        version: '0.1.0',
        dataRoot: 'C:/Users/test/Documents/ResearchDesk',
        time: fixedNow.toISOString(),
      })
    }
  })

  it('answers settings.get', async () => {
    const result = await handler()('settings.get', {}, signal)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value).toEqual({
        dataRoot: 'C:/Users/test/Documents/ResearchDesk',
        model: 'deepseek-flash',
      })
    }
  })

  it('lists library summaries', async () => {
    const result = await handler()('library.list', {}, signal)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value).toEqual([summarize(record)])
    }
  })

  it('returns null for an unknown paper and validates the id parameter', async () => {
    const missing = await handler()('library.get', { id: 'nope' }, signal)
    expect(missing).toEqual({ ok: true, value: null })

    const invalid = await handler()('library.get', {}, signal)
    expect(invalid.ok).toBe(false)
    if (!invalid.ok) expect(invalid.error.code).toBe('ERR_VALIDATION')
  })

  it('imports by path and reports the created record', async () => {
    const result = await handler()('library.import', { pdfPath: 'C:/papers/a.pdf' }, signal)
    expect(result.ok).toBe(true)
    if (result.ok) {
      const value = result.value as { status: string; record: PaperRecord; quality: string }
      expect(value.status).toBe('created')
      expect(value.record.id).toBe(record.id)
      expect(value.quality).toBe('high')
    }
  })

  it('rejects library.import without pdfPath', async () => {
    const result = await handler()('library.import', {}, signal)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('ERR_VALIDATION')
  })

  it('returns a clear error when the library backend is missing', async () => {
    const result = await handler({ library: undefined })('library.list', {}, signal)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('ERR_NOT_FOUND')
  })

  it('rejects unknown endpoints with ERR_NOT_FOUND', async () => {
    const result = await handler()('nope', {}, signal)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('ERR_NOT_FOUND')
  })

  it('turns thrown errors into ERR_INTERNAL failures', async () => {
    const result = await handler({
      library: {
        ...gateway,
        list: async () => {
          throw new Error('disk on fire')
        },
      },
    })('library.list', {}, signal)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.code).toBe('ERR_INTERNAL')
      expect(result.error.message).toBe('disk on fire')
    }
  })
})

describe('translation context RPC contract', () => {
  it('forwards an optional paperId for scoped selection translation only when valid', async () => {
    let seen: unknown
    const scoped = handler({
      library: {
        ...gateway,
        translate: async (input) => {
          seen = input
          return {
            translation: '有上下文的译文',
            cached: false,
            termsUsed: [],
            glossaryViolations: [],
            chunks: 1,
          }
        },
      },
    })
    const result = await scoped(
      'translate.selection',
      { text: 'The method works.', paperId: record.id },
      signal,
    )
    expect(result.ok).toBe(true)
    expect(seen).toEqual({ text: 'The method works.', paperId: record.id })
    const invalid = await scoped(
      'translate.selection',
      { text: 'The method works.', paperId: '../outside' },
      signal,
    )
    expect(invalid.ok).toBe(false)
    if (!invalid.ok) expect(invalid.error.code).toBe('ERR_VALIDATION')
  })

  it('forwards connection cancellation into selection translation and lookup', async () => {
    const controller = new AbortController()
    let translateSignal: AbortSignal | undefined
    let lookupSignal: AbortSignal | undefined
    const scoped = handler({
      library: {
        ...gateway,
        translate: async (_input, options) => {
          translateSignal = options?.signal
          throw new Error('翻译请求已取消')
        },
        lookup: async (_input, options) => {
          lookupSignal = options?.signal
          return undefined
        },
      },
    })
    const translated = await scoped(
      'translate.selection',
      { text: 'The method works.' },
      controller.signal,
    )
    expect(translated.ok).toBe(false)
    expect(translateSignal).toBe(controller.signal)

    const looked = await scoped('lookup.term', { term: 'envelope spectrum' }, controller.signal)
    expect(looked.ok).toBe(true)
    expect(lookupSignal).toBe(controller.signal)
  })

  it('validates and forwards bounded page context without forwarding geometry', async () => {
    let seenContext: unknown
    const scoped = handler({
      library: {
        ...gateway,
        translateInline: async (_id, request) => {
          seenContext = request.context
          return {
            page: request.page,
            units: request.units.map((unit) => ({ ...unit, zh: '译文' })),
            missingIds: [],
            cached: false,
          }
        },
      },
    })
    const base = {
      id: 'paper-one',
      page: 2,
      extractionVersion: 'bilingual-page-v2',
      units: [{ id: 'p2-a', kind: 'body', text: 'A paragraph.' }],
    }
    const good = await scoped(
      'translate.inline',
      { ...base, context: { section: 'Methods', before: ['Prior text.'], after: ['Later text.'] } },
      signal,
    )
    expect(good.ok).toBe(true)
    expect(seenContext).toEqual({
      section: 'Methods',
      before: ['Prior text.'],
      after: ['Later text.'],
    })
    const bad = await scoped(
      'translate.inline',
      { ...base, context: { before: 'not-a-list' } },
      signal,
    )
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error.code).toBe('ERR_VALIDATION')
  })
})

describe('host config', () => {
  it('uses the row config when provided', () => {
    const resolved = resolveHostConfig({ dataRoot: ' D:/papers ', model: 'custom-model' })
    expect(resolved.dataRoot).toBe('D:/papers')
    expect(resolved.model).toBe('custom-model')
  })

  it('falls back to defaults', () => {
    const resolved = resolveHostConfig(undefined)
    expect(resolved.dataRoot.endsWith('ResearchDesk')).toBe(true)
    expect(resolved.model).toBe('deepseek-flash')
    expect(resolved.translationModel).toBe('deepseek-flash')
  })

  it('keeps translation model independent from the general default', () => {
    const resolved = resolveHostConfig({
      model: 'deepseek-flash',
      translationModel: ' quality-pro ',
    })
    expect(resolved.model).toBe('deepseek-flash')
    expect(resolved.translationModel).toBe('quality-pro')
  })

  it('resolves provider routes and reasoning efforts independently', () => {
    const defaults = resolveHostConfig(undefined)
    expect(defaults.modelProvider).toBe('deepseek-official')
    expect(defaults.translationProvider).toBe('deepseek-official')
    expect(defaults.reasoningEffort).toBeUndefined()

    const resolved = resolveHostConfig({
      modelProvider: ' opencode-go ',
      model: 'deepseek-v4.1-flash',
      reasoningEffort: ' max ',
      translationProvider: 'deepseek-official',
      translationReasoningEffort: ' low ',
    })
    expect(resolved).toMatchObject({
      modelProvider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      reasoningEffort: 'max',
      translationProvider: 'deepseek-official',
      translationReasoningEffort: 'low',
    })
  })
})

describe('vault endpoints', () => {
  const vaultInfo = {
    vaultRoot: 'D:/vault',
    researchRoot: 'D:/vault/Research',
    source: 'obsidian-open' as const,
    candidates: [{ path: 'D:/vault', open: true }],
    papers: [],
  }
  const vault = {
    set: async (value: string) => ({
      ...vaultInfo,
      vaultRoot: value,
      source: 'config' as const,
    }),
    scan: async () => [],
    migrate: async () => ({ items: [], created: 0, skipped: 0, failed: 0 }),
  }

  it('retires vault.get and library.page from the RPC protocol and handler', async () => {
    expect(RPC_METHODS).not.toContain('vault.get')
    expect(RPC_METHODS).not.toContain('library.page')

    let vaultReads = 0
    const legacyVault = {
      ...vault,
      get: async () => {
        vaultReads += 1
        return vaultInfo
      },
    }
    const retiredVault = await handler({ vault: legacyVault })('vault.get', {}, signal)
    expect(retiredVault.ok).toBe(false)
    if (!retiredVault.ok) {
      expect(retiredVault.error.code).toBe('ERR_NOT_FOUND')
      expect(retiredVault.error.message).toContain('vault.get')
    }
    expect(vaultReads).toBe(0)

    let pageReads = 0
    const legacyLibrary = {
      ...gateway,
      libraryPage: async () => {
        pageReads += 1
        return { items: [], total: 0 }
      },
    }
    const retiredPage = await handler({
      library: legacyLibrary as unknown as LibraryGateway,
    })('library.page', {}, signal)
    expect(retiredPage.ok).toBe(false)
    if (!retiredPage.ok) {
      expect(retiredPage.error.code).toBe('ERR_NOT_FOUND')
      expect(retiredPage.error.message).toContain('library.page')
    }
    expect(pageReads).toBe(0)
  })

  it('switches the vault path and reports the new source', async () => {
    const result = await handler({ vault })('vault.set', { path: 'E:/new-vault' }, signal)
    expect(result.ok).toBe(true)
    if (result.ok) {
      const value = result.value as { vaultRoot: string; source: string }
      expect(value.vaultRoot).toBe('E:/new-vault')
      expect(value.source).toBe('config')
    }
  })

  it('requires the path parameter', async () => {
    const result = await handler({ vault })('vault.set', {}, signal)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('ERR_VALIDATION')
  })
})

describe('chat question forwarding', () => {
  it('forwards quote and history through chat.start to the gateway', async () => {
    let received: unknown
    const result = await handler({
      library: {
        ...gateway,
        startChat: async (_id, question) => {
          received = question
          return { jobId: 'job-forwarded' }
        },
      },
    })(
      'chat.start',
      {
        id: record.id,
        question: '解释一下这个过程',
        mode: 'evidence',
        quoteText: 'A long selected passage. '.repeat(80),
        quotePage: 3,
        history: [
          { role: 'user', content: '上一问' },
          { role: 'assistant', content: '上一答' },
          { role: 'system', content: 'must be dropped' },
          { role: 'assistant', content: 42 },
        ],
      },
      signal,
    )
    expect(result.ok).toBe(true)
    expect(received).toEqual({
      question: '解释一下这个过程',
      quoteText: 'A long selected passage. '.repeat(80),
      quotePage: 3,
      mode: 'evidence',
      history: [
        { role: 'user', content: '上一问' },
        { role: 'assistant', content: '上一答' },
      ],
    })
  })

  it('keeps a 12,000-character quote complete (not truncated to 1,200)', () => {
    const quote = '科研工作台'.repeat(2400)
    expect(quote.length).toBe(12_000)
    const parsed = parseChatQuestion({ question: 'q', quoteText: quote, quotePage: 2 })
    expect(parsed.quoteText).toBe(quote)
    expect(parsed.quoteText?.length).toBe(12_000)
    expect(parsed.quotePage).toBe(2)
  })

  it('does not drop history when chat.start is given empty optional fields', async () => {
    let received: unknown
    await handler({
      library: {
        ...gateway,
        startChat: async (_id, question) => {
          received = question
          return { jobId: 'job-2' }
        },
      },
    })('chat.start', { id: record.id, question: '继续', quoteText: '  ', history: [] }, signal)
    expect(received).toEqual({ question: '继续' })
  })

  it('forwards every declared answer mode and rejects unknown modes before the gateway', async () => {
    expect(parseChatQuestion({ question: 'q', mode: 'auto' }).mode).toBe('auto')
    expect(parseChatQuestion({ question: 'q', mode: 'explain' }).mode).toBe('explain')
    let called = false
    const result = await handler({
      library: {
        ...gateway,
        startChat: async () => {
          called = true
          return { jobId: 'never' }
        },
      },
    })('chat.start', { id: record.id, question: 'q', mode: 'quote-everything' }, signal)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('ERR_VALIDATION')
    expect(called).toBe(false)
  })

  it('rejects path-like paper ids before reaching the gateway', async () => {
    let called = false
    const result = await handler({
      library: {
        ...gateway,
        startChat: async () => {
          called = true
          return { jobId: 'never' }
        },
      },
    })('chat.start', { id: '../outside', question: 'q' }, signal)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('ERR_VALIDATION')
    expect(called).toBe(false)
  })
})
