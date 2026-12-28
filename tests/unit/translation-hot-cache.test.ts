import { createHash } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGateway } from '../../src/host/index'
import type { DshLlmService } from '../../src/host/llm/dsh-adapter'
import type { LlmTextPort } from '../../src/host/llm/port'
import { createRpcHandler } from '../../src/host/rpc'
import * as briefModule from '../../src/host/translate/brief'
import { loadCachedPaperBrief, preparePaperBrief } from '../../src/host/translate/brief'
import { translateInlineAttempt } from '../../src/host/translate/inline'
import { noteFilePath, pdfFilePath } from '../../src/host/vault/config'
import { renderNote } from '../../src/host/vault/note'
import { createVaultReader } from '../../src/host/vault/reader'
import type { ParsedPage, ParsedPaper } from '../../src/shared/documents'
import type {
  InlineSourceUnit,
  InlineTranslationAttemptResult,
  InlineTranslationRequest,
} from '../../src/shared/translate'

vi.mock('../../src/host/ingest/parse', () => {
  const buildParsed = (raw: string): ParsedPaper => {
    const rect = { x: 0, y: 0, width: 100, height: 12 }
    const pages: ParsedPage[] = raw.split('\f').map((text, index) => {
      const page = index + 1
      return {
        page,
        width: 600 + page,
        height: 800 + page,
        text,
        lines: [{ page, text, start: 0, end: text.length, rect, fontSize: 10 }],
        blocks: [{ id: `p${page}-b0`, page, start: 0, end: text.length, text, rect }],
      }
    })
    return {
      pageCount: pages.length,
      pages,
      blocks: pages.flatMap((page) => page.blocks),
      outline: [],
      metadata: {},
      quality: {
        level: 'high',
        pagesWithText: pages.length,
        averageCharsPerPage: 100,
        reasons: [],
      },
    }
  }
  return {
    PARSER_VERSION: 'parse-test-v1',
    parsePdf: async (bytes: Uint8Array): Promise<ParsedPaper> =>
      buildParsed(Buffer.from(bytes).toString('utf8')),
  }
})

const PAPER_ID = 't07-paper'
const PAPER_TITLE = 'T07 Paper'
const MODEL = 'tm-a'
const BRIEF_JSON = JSON.stringify({
  domain: '科研方法',
  focus: 'method 在本页指实验方法。',
  terms: [{ source: 'method', target: '方法', policy: 'strict' }],
})
const NEW_BRIEF_JSON = JSON.stringify({
  domain: '新内容领域',
  focus: 'OMEGA 指新内容的标记。',
  terms: [{ source: 'method', target: '方法', policy: 'strict' }],
})
const UNIT_A: InlineSourceUnit = { id: 'p1-a', text: 'The method works.', kind: 'body' }

let root: string
let vault: string

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'rd-t07-hot-'))
  vault = path.join(root, 'vault')
  createVaultReader(vault)
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

function seed(id: string, raw: string, title = PAPER_TITLE): string {
  const pdf = pdfFilePath(vault, id)
  mkdirSync(path.dirname(pdf), { recursive: true })
  writeFileSync(pdf, raw, 'utf8')
  const note = noteFilePath(vault, id)
  mkdirSync(path.dirname(note), { recursive: true })
  writeFileSync(note, renderNote({ id, title, authors: ['Ada'] }), 'utf8')
  return pdf
}

function briefCacheDir(): string {
  return path.join(
    vault,
    'Research',
    '.research-desk',
    'translations',
    'paper-quality-v1',
    'briefs',
  )
}

function onlyBriefCacheFile(): string {
  const files = readdirSync(briefCacheDir()).filter((name) => name.endsWith('-brief.json'))
  expect(files).toHaveLength(1)
  return path.join(briefCacheDir(), files[0] as string)
}

function requestFor(
  id: string,
  units: readonly InlineSourceUnit[],
  force = false,
): InlineTranslationRequest {
  return {
    id,
    page: 1,
    extractionVersion: 'test-extract',
    includeReferences: false,
    units: [...units],
    ...(force ? { force: true } : {}),
  }
}

function inlineReply(user: string, zh: (id: string) => string = () => '该方法有效。'): string {
  const ids = [...user.matchAll(/\[\[(b\d+)\]\]/g)].flatMap((match) =>
    match[1] === undefined ? [] : [match[1]],
  )
  return JSON.stringify(Object.fromEntries(ids.map((id) => [id, zh(id)])))
}

type ModelKind = 'brief' | 'inline' | 'selection'
interface ModelCall {
  kind: ModelKind
  model: string
  system: string
  user: string
}

function fakeModel(handler: (call: ModelCall) => string | 'hang') {
  const calls: ModelCall[] = []
  const service: DshLlmService = {
    stream(options: Record<string, unknown>) {
      const messages = options.messages as Array<{ content?: Array<{ text?: string }> }> | undefined
      const user = messages?.[0]?.content?.[0]?.text ?? ''
      const system = typeof options.system === 'string' ? options.system : ''
      const model = typeof options.model === 'string' ? options.model : ''
      const kind: ModelKind = system.includes('项目术语负责人')
        ? 'brief'
        : system.includes('只输出译文本身')
          ? 'selection'
          : 'inline'
      const call: ModelCall = { kind, model, system, user }
      calls.push(call)
      const reply = handler(call)
      return (async function* () {
        if (reply === 'hang') {
          await new Promise<void>(() => {})
          return
        }
        yield { type: 'text-delta', text: reply }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  return { service, calls }
}

function gatewayWith(
  service: DshLlmService | undefined,
  translationModel = MODEL,
  model = 'test-model',
) {
  const ctx = {
    get(name: string): unknown {
      return name === 'llm' ? service : undefined
    },
    inject() {},
  }
  return createGateway(ctx, {
    dataRoot: path.join(root, 'data'),
    vaultPath: vault,
    model,
    translationModel,
  })
}

async function within<T>(promise: Promise<T>, ms = 800): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

async function warmBrief(domain = '科研方法', id = PAPER_ID, title = PAPER_TITLE): Promise<void> {
  const brief: LlmTextPort = {
    async complete() {
      return domain === '科研方法' ? BRIEF_JSON : NEW_BRIEF_JSON
    },
  }
  const prepared = await preparePaperBrief(vault, { id, title }, { llm: brief, model: MODEL })
  expect(prepared?.domain).toBe(domain)
}

describe('T07 hot page translation before brief preparation', () => {
  it('serves a complete cache hit with a cached brief while the model never resolves', async () => {
    seed(PAPER_ID, 'The method works. Additional paper source text.')
    const warm = fakeModel((call) =>
      call.kind === 'brief' ? BRIEF_JSON : inlineReply(call.user, () => '该方法有效。'),
    )
    const gateway = gatewayWith(warm.service)
    const first = await gateway.translateInlineAttempt(PAPER_ID, requestFor(PAPER_ID, [UNIT_A]))
    expect(first).toMatchObject({ briefStatus: 'ready', cached: false })
    expect(first.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])
    expect(warm.calls.map((call) => call.kind)).toEqual(['brief', 'inline'])

    const hung = fakeModel(() => 'hang')
    const hotGateway = gatewayWith(hung.service)
    const cached = await within(
      hotGateway.translateInlineAttempt(PAPER_ID, requestFor(PAPER_ID, [UNIT_A])),
    )
    expect(cached).toMatchObject({ cached: true, briefStatus: 'ready', missingIds: [] })
    expect(cached.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])
    expect(hung.calls).toHaveLength(0)
  })

  it('serves a complete briefless cache hit without waiting for brief generation and reports missing', async () => {
    seed(PAPER_ID, 'The method works. Additional paper source text.')
    // D04: real-paper caches are keyed by content identity, so seed the
    // briefless entry with the same DocumentRef the gateway will resolve.
    const document = await createVaultReader(vault).identify?.(PAPER_ID)
    if (document === undefined) throw new Error('the seeded paper has no document identity')
    let directCalls = 0
    const direct: LlmTextPort = {
      async complete() {
        directCalls += 1
        return JSON.stringify({ b1: '该方法有效。' })
      },
    }
    const wrote = await translateInlineAttempt(
      vault,
      { id: PAPER_ID, title: PAPER_TITLE },
      1,
      [UNIT_A],
      { llm: direct, model: MODEL, document },
    )
    expect(wrote.cached).toBe(false)
    expect(directCalls).toBe(1)

    const hung = fakeModel(() => 'hang')
    const gateway = gatewayWith(hung.service)
    const cached = await within(
      gateway.translateInlineAttempt(PAPER_ID, requestFor(PAPER_ID, [UNIT_A])),
    )
    expect(cached).toMatchObject({ cached: true, briefStatus: 'missing', missingIds: [] })
    expect(cached.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])
    expect(hung.calls).toHaveLength(0)
  })

  it('never reuses a briefless cache entry under the brief-ready recipe', async () => {
    seed(PAPER_ID, 'The method works. Additional paper source text.')
    const briefless = await translateInlineAttempt(
      vault,
      { id: PAPER_ID, title: PAPER_TITLE },
      1,
      [UNIT_A],
      {
        llm: {
          async complete() {
            return JSON.stringify({ b1: '旧通用译文。' })
          },
        },
        model: MODEL,
      },
    )
    expect(briefless.units[0]?.zh).toBe('旧通用译文。')
    await warmBrief()

    const model = fakeModel((call) =>
      call.kind === 'brief' ? '{}' : inlineReply(call.user, () => '该方法有效。'),
    )
    const gateway = gatewayWith(model.service)
    const result = await gateway.translateInlineAttempt(PAPER_ID, requestFor(PAPER_ID, [UNIT_A]))
    expect(result).toMatchObject({ cached: false, briefStatus: 'ready' })
    expect(result.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])
    expect(model.calls.map((call) => call.kind)).toEqual(['inline'])
    expect(model.calls[0]?.user).toContain('领域：科研方法')
    expect(model.calls[0]?.user).not.toContain('未提供论文简报')
  })

  it('marks failed brief preparation explicitly, falls back to the briefless key and cools down', async () => {
    seed(PAPER_ID, 'The method works. Additional paper source text.')
    const model = fakeModel((call) => {
      if (call.kind === 'brief') return '{}'
      if (call.user.includes('The method works.')) {
        return JSON.stringify({ b1: '该方法有效。' })
      }
      return JSON.stringify({ b1: '第二段已译。' })
    })
    const gateway = gatewayWith(model.service)
    const first = await gateway.translateInlineAttempt(PAPER_ID, requestFor(PAPER_ID, [UNIT_A]))
    expect(first).toMatchObject({ briefStatus: 'failed', cached: false })
    expect(first.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])
    expect(model.calls.map((call) => call.kind)).toEqual(['brief', 'inline'])

    const secondUnit: InlineSourceUnit = {
      id: 'p1-b',
      text: 'A second block appears.',
      kind: 'body',
    }
    const second = await gateway.translateInlineAttempt(PAPER_ID, {
      ...requestFor(PAPER_ID, [UNIT_A, secondUnit]),
      acceptDeferredPartial: true,
    })
    // The cached block is shown first; brief cooldown is resolved when the
    // pending block is actually requested in the follow-up.
    expect(second).toMatchObject({
      cached: true,
      briefStatus: 'missing',
      missingIds: ['p1-b'],
      pendingIds: ['p1-b'],
    })
    expect(second.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])
    expect(model.calls.map((call) => call.kind)).toEqual(['brief', 'inline'])

    const resumed = await gateway.translateInlineAttempt(PAPER_ID, {
      ...requestFor(PAPER_ID, [secondUnit]),
      acceptDeferredPartial: true,
    })
    expect(resumed.briefStatus).toBe('failed')
    expect(resumed.pendingIds).toBeUndefined()
    expect(resumed.units).toEqual([{ ...secondUnit, zh: '第二段已译。' }])
    expect(model.calls.filter((call) => call.kind === 'brief')).toHaveLength(1)
    expect(model.calls.map((call) => call.kind)).toEqual(['brief', 'inline', 'inline'])
    const secondInline = model.calls[2]
    expect(secondInline?.kind).toBe('inline')
    expect(secondInline?.user).toContain('未提供论文简报')
    expect(secondInline?.user).not.toContain('领域：科研方法')
  })

  it('invalidates cached brief and translations when the translation model changes', async () => {
    seed(PAPER_ID, 'The method works. Additional paper source text.')
    const modelA = fakeModel((call) =>
      call.kind === 'brief' ? BRIEF_JSON : inlineReply(call.user, () => '模型甲译文：方法。'),
    )
    const first = await gatewayWith(modelA.service, 'tm-a').translateInlineAttempt(
      PAPER_ID,
      requestFor(PAPER_ID, [UNIT_A]),
    )
    expect(first).toMatchObject({ briefStatus: 'ready', cached: false })
    expect(first.units[0]?.zh).toBe('模型甲译文：方法。')

    const modelB = fakeModel((call) =>
      call.kind === 'brief' ? BRIEF_JSON : inlineReply(call.user, () => '模型乙译文：方法。'),
    )
    const second = await gatewayWith(modelB.service, 'tm-b').translateInlineAttempt(
      PAPER_ID,
      requestFor(PAPER_ID, [UNIT_A]),
    )
    expect(second).toMatchObject({ briefStatus: 'ready', cached: false })
    expect(second.units[0]?.zh).toBe('模型乙译文：方法。')
    expect(modelB.calls.map((call) => call.kind)).toEqual(['brief', 'inline'])
    expect(modelB.calls.every((call) => call.model === 'tm-b')).toBe(true)
    // A page cache stores one accepted quality-keyed entry per block; switching
    // away from tm-a overwrites it, and switching to tm-b never reuses tm-a's
    // brief or translation. (Switching back re-generates instead of serving a
    // wrong-model result.)
  })

  it('invalidates the cached page entry when the requested source text changes', async () => {
    seed(PAPER_ID, 'The method works. Additional paper source text.')
    const warm = fakeModel((call) =>
      call.kind === 'brief' ? BRIEF_JSON : inlineReply(call.user, () => '该方法有效。'),
    )
    const first = await gatewayWith(warm.service).translateInlineAttempt(
      PAPER_ID,
      requestFor(PAPER_ID, [UNIT_A]),
    )
    expect(first.cached).toBe(false)

    const changed: InlineSourceUnit = { id: 'p1-a', text: 'The method works well.', kind: 'body' }
    const changes = fakeModel((call) => inlineReply(call.user, () => '这个方法效果很好。'))
    const second = await gatewayWith(changes.service).translateInlineAttempt(
      PAPER_ID,
      requestFor(PAPER_ID, [changed]),
    )
    expect(second).toMatchObject({ briefStatus: 'ready', cached: false })
    expect(second.units).toEqual([{ ...changed, zh: '这个方法效果很好。' }])
    expect(changes.calls.map((call) => call.kind)).toEqual(['inline'])
    expect(changes.calls[0]?.user).toContain('领域：科研方法')
  })

  it('invalidates cached brief and translations after PDF content changes at the same size and mtime', async () => {
    const id = 't07-identity'
    const oldRaw = 'The method works. ALPHA'
    const newRaw = 'The method works. OMEGA'
    expect(newRaw.length).toBe(oldRaw.length)
    const pdf = seed(id, oldRaw)
    const pinned = Math.floor(statSync(pdf).mtimeMs / 1000) * 1000
    utimesSync(pdf, new Date(pinned), new Date(pinned))

    const warm = fakeModel((call) =>
      call.kind === 'brief' ? BRIEF_JSON : inlineReply(call.user, () => '旧内容译文该方法有效。'),
    )
    const first = await gatewayWith(warm.service).translateInlineAttempt(
      id,
      requestFor(id, [UNIT_A]),
    )
    expect(first).toMatchObject({ briefStatus: 'ready', cached: false })
    expect(first.units[0]?.zh).toBe('旧内容译文该方法有效。')

    writeFileSync(pdf, newRaw, 'utf8')
    utimesSync(pdf, new Date(pinned), new Date(pinned))

    const fresh = fakeModel((call) =>
      call.kind === 'brief'
        ? NEW_BRIEF_JSON
        : inlineReply(call.user, () => '新内容译文该方法有效。'),
    )
    const second = await gatewayWith(fresh.service).translateInlineAttempt(
      id,
      requestFor(id, [UNIT_A]),
    )
    expect(second).toMatchObject({ briefStatus: 'ready', cached: false })
    expect(second.units[0]?.zh).toBe('新内容译文该方法有效。')
    expect(fresh.calls.map((call) => call.kind)).toEqual(['brief', 'inline'])
    expect(fresh.calls[0]?.user).toContain('OMEGA')
    expect(fresh.calls[1]?.user).toContain('领域：新内容领域')
  })
})

describe('T07 hot selection translation before brief preparation', () => {
  it('serves a cached selection with its cached brief while the model never resolves', async () => {
    seed(PAPER_ID, 'The method works. Additional paper source text.')
    let mode: 'warm' | 'hang' = 'warm'
    const model = fakeModel((call) => {
      if (mode === 'hang') return 'hang'
      return call.kind === 'brief' ? BRIEF_JSON : '该方法有效。'
    })
    const gateway = gatewayWith(model.service)
    const first = await gateway.translate({ text: 'The method works.', paperId: PAPER_ID })
    expect(first).toMatchObject({
      cached: false,
      briefStatus: 'ready',
      translation: '该方法有效。',
    })
    expect(model.calls.map((call) => call.kind)).toEqual(['brief', 'selection'])

    mode = 'hang'
    const before = model.calls.length
    const cached = await within(gateway.translate({ text: 'The method works.', paperId: PAPER_ID }))
    expect(cached).toMatchObject({
      cached: true,
      briefStatus: 'ready',
      translation: '该方法有效。',
    })
    expect(model.calls).toHaveLength(before)
  })

  it('serves a briefless cached selection before any brief generation and reports missing', async () => {
    seed(PAPER_ID, 'The method works. Additional paper source text.')
    let hang = false
    let briefCalls = 0
    const model = fakeModel((call) => {
      if (hang) return 'hang'
      if (call.kind === 'brief') {
        briefCalls += 1
        return '{}'
      }
      return '该方法有效。'
    })
    const gateway = gatewayWith(model.service)
    const first = await gateway.translate({ text: 'The method works.', paperId: PAPER_ID })
    expect(first).toMatchObject({
      cached: false,
      briefStatus: 'failed',
      translation: '该方法有效。',
    })
    expect(briefCalls).toBe(1)

    hang = true
    const before = model.calls.length
    const cached = await within(gateway.translate({ text: 'The method works.', paperId: PAPER_ID }))
    expect(cached).toMatchObject({
      cached: true,
      briefStatus: 'missing',
      translation: '该方法有效。',
    })
    expect(model.calls).toHaveLength(before)
  })
})

describe('T07 loadCachedPaperBrief', () => {
  it('reads only a matching model/title/source brief without touching a model', async () => {
    const id = 't07-load'
    const pdf = seed(id, 'The method works. paper source body.')
    await warmBrief('科研方法', id)
    const prepared = await loadCachedPaperBrief(vault, { id, title: PAPER_TITLE }, { model: MODEL })
    expect(prepared?.domain).toBe('科研方法')
    expect(
      await loadCachedPaperBrief(vault, { id, title: PAPER_TITLE }, { model: 'tm-b' }),
    ).toBeUndefined()
    expect(
      await loadCachedPaperBrief(vault, { id, title: 'Different Title' }, { model: MODEL }),
    ).toBeUndefined()
    writeFileSync(pdf, 'The method works? Changed paper source body.', 'utf8')
    expect(
      await loadCachedPaperBrief(vault, { id, title: PAPER_TITLE }, { model: MODEL }),
    ).toBeUndefined()
  })

  it('does not read paper text when no cached brief file exists', async () => {
    const id = 't07-nofile'
    seed(id, 'The method works. paper source body.')
    const base = createVaultReader(vault)
    const document = await base.identify?.(id)
    let readTextCalls = 0
    const reader = {
      ...base,
      readText: async (paperId: string) => {
        readTextCalls += 1
        if (base.readText === undefined) throw new Error('missing reader.readText')
        return base.readText(paperId)
      },
    }
    const brief = await loadCachedPaperBrief(
      vault,
      { id, title: PAPER_TITLE },
      {
        model: MODEL,
        reader,
        ...(document === undefined ? {} : { document }),
        ...(document === undefined ? {} : { expectedContentKey: document.contentKey }),
      },
    )
    expect(brief).toBeUndefined()
    expect(readTextCalls).toBe(0)
  })
})

describe('T07 protocol compatibility', () => {
  it('keeps old attempt results without briefStatus assignable', () => {
    const legacy: InlineTranslationAttemptResult = {
      page: 1,
      units: [],
      missingIds: ['a'],
      cached: false,
      rejected: [],
    }
    expect(legacy.briefStatus).toBeUndefined()
  })
})

describe('T07 deferred partial cache hits', () => {
  const UNIT_B: InlineSourceUnit = {
    id: 'p1-b',
    text: 'A second paragraph appears.',
    kind: 'body',
  }

  it('returns a briefless cached block before brief preparation or model work on missing blocks', async () => {
    seed(PAPER_ID, 'The method works. A second paragraph appears.')
    const document = await createVaultReader(vault).identify?.(PAPER_ID)
    if (document === undefined) throw new Error('the seeded paper has no document identity')
    const direct: LlmTextPort = {
      async complete() {
        return JSON.stringify({ b1: '该方法有效。' })
      },
    }
    const wrote = await translateInlineAttempt(
      vault,
      { id: PAPER_ID, title: PAPER_TITLE },
      1,
      [UNIT_A],
      { llm: direct, model: MODEL, document },
    )
    expect(wrote.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])

    // Both the brief model and the missing-block model would hang forever.
    const hung = fakeModel(() => 'hang')
    const deferred = await within(
      gatewayWith(hung.service).translateInlineAttempt(PAPER_ID, {
        ...requestFor(PAPER_ID, [UNIT_A, UNIT_B]),
        acceptDeferredPartial: true,
      }),
    )
    expect(deferred).toMatchObject({
      cached: true,
      briefStatus: 'missing',
      missingIds: ['p1-b'],
      pendingIds: ['p1-b'],
    })
    expect(deferred.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])
    expect(hung.calls).toHaveLength(0)
  })

  it('defers only the missing block, generates it once on the follow-up, then serves a full zero-model hit', async () => {
    seed(PAPER_ID, 'The method works. A second paragraph appears.')
    await warmBrief()
    const warm = fakeModel((call) =>
      call.kind === 'brief' ? BRIEF_JSON : inlineReply(call.user, () => '该方法有效。'),
    )
    const warmGateway = gatewayWith(warm.service)
    const first = await warmGateway.translateInlineAttempt(PAPER_ID, requestFor(PAPER_ID, [UNIT_A]))
    expect(first).toMatchObject({ briefStatus: 'ready', cached: false })
    expect(first.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])
    expect(warm.calls.map((call) => call.kind)).toEqual(['inline'])

    const hung = fakeModel(() => 'hang')
    const hungGateway = gatewayWith(hung.service)
    const deferred = await within(
      hungGateway.translateInlineAttempt(PAPER_ID, {
        ...requestFor(PAPER_ID, [UNIT_A, UNIT_B]),
        acceptDeferredPartial: true,
      }),
    )
    expect(deferred).toMatchObject({
      cached: true,
      briefStatus: 'ready',
      missingIds: ['p1-b'],
      pendingIds: ['p1-b'],
    })
    expect(deferred.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])
    expect(hung.calls).toHaveLength(0)

    // The follow-up asks only for B; A must not be sent to the model again.
    const later = fakeModel((call) =>
      call.kind === 'brief' ? BRIEF_JSON : inlineReply(call.user, () => '第二段已译。'),
    )
    const laterGateway = gatewayWith(later.service)
    const second = await laterGateway.translateInlineAttempt(PAPER_ID, {
      ...requestFor(PAPER_ID, [UNIT_B]),
      acceptDeferredPartial: true,
    })
    expect(second).toMatchObject({ briefStatus: 'ready', cached: false, missingIds: [] })
    expect(second.pendingIds).toBeUndefined()
    expect(second.units).toEqual([{ ...UNIT_B, zh: '第二段已译。' }])
    expect(later.calls.map((call) => call.kind)).toEqual(['inline'])
    expect(later.calls[0]?.user).toContain(UNIT_B.text)
    expect(later.calls[0]?.user).not.toContain(UNIT_A.text)

    // With both blocks accepted, the complete request is a zero-model hit.
    const complete = await within(
      hungGateway.translateInlineAttempt(PAPER_ID, {
        ...requestFor(PAPER_ID, [UNIT_A, UNIT_B]),
        acceptDeferredPartial: true,
      }),
    )
    expect(complete).toMatchObject({ cached: true, missingIds: [], briefStatus: 'ready' })
    expect(complete.pendingIds).toBeUndefined()
    expect(complete.units).toEqual([
      { ...UNIT_A, zh: '该方法有效。' },
      { ...UNIT_B, zh: '第二段已译。' },
    ])
    expect(hung.calls).toHaveLength(0)
    expect(later.calls).toHaveLength(1)
  })

  it('keeps a legacy partial request settled: cached plus generated blocks, never pendingIds', async () => {
    seed(PAPER_ID, 'The method works. A second paragraph appears.')
    await warmBrief()
    const warm = fakeModel((call) =>
      call.kind === 'brief' ? BRIEF_JSON : inlineReply(call.user, () => '该方法有效。'),
    )
    const first = await gatewayWith(warm.service).translateInlineAttempt(
      PAPER_ID,
      requestFor(PAPER_ID, [UNIT_A]),
    )
    expect(first).toMatchObject({ briefStatus: 'ready', missingIds: [] })
    expect(first.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])

    // Old cached client: no acceptDeferredPartial flag. A partial cache hit
    // must be completed in this reply, exactly as before T07 opt-in.
    const legacyModel = fakeModel((call) => inlineReply(call.user, () => '第二段已译。'))
    const settled = await gatewayWith(legacyModel.service).translateInlineAttempt(
      PAPER_ID,
      requestFor(PAPER_ID, [UNIT_A, UNIT_B]),
    )
    expect(settled).toMatchObject({
      briefStatus: 'ready',
      cached: false,
      missingIds: [],
      rejected: [],
    })
    expect(settled.pendingIds).toBeUndefined()
    expect(settled.units).toEqual([
      { ...UNIT_A, zh: '该方法有效。' },
      { ...UNIT_B, zh: '第二段已译。' },
    ])
    expect(legacyModel.calls.map((call) => call.kind)).toEqual(['inline'])
    expect(legacyModel.calls[0]?.user).toContain(UNIT_B.text)
    expect(legacyModel.calls[0]?.user).not.toContain(UNIT_A.text)
  })
})

describe('T03 opt-in waiting phase protocol', () => {
  it('reports cache, brief and first-batch phases in order before the real cold-page result', async () => {
    seed(PAPER_ID, 'The method works. Additional paper source text.')
    const model = fakeModel((call) =>
      call.kind === 'brief' ? BRIEF_JSON : inlineReply(call.user, () => '该方法有效。'),
    )
    const gateway = gatewayWith(model.service)
    const base = {
      ...requestFor(PAPER_ID, [UNIT_A]),
      acceptDeferredPartial: true,
      acceptWaitingPhases: true,
    }

    const cache = await gateway.translateInlineAttempt(PAPER_ID, base)
    expect(cache).toMatchObject({
      page: 1,
      units: [],
      missingIds: [UNIT_A.id],
      cached: false,
      rejected: [],
      waitingPhase: 'cache',
    })
    expect(model.calls).toHaveLength(0)

    const brief = await gateway.translateInlineAttempt(PAPER_ID, {
      ...base,
      acknowledgedWaitingPhase: 'cache',
    })
    expect(brief).toMatchObject({ waitingPhase: 'brief', units: [], cached: false })
    expect(model.calls).toHaveLength(0)

    const firstBatch = await gateway.translateInlineAttempt(PAPER_ID, {
      ...base,
      acknowledgedWaitingPhase: 'brief',
    })
    expect(firstBatch).toMatchObject({ waitingPhase: 'first-batch', units: [], cached: false })
    expect(model.calls.map((call) => call.kind)).toEqual(['brief'])

    const final = await gateway.translateInlineAttempt(PAPER_ID, {
      ...base,
      acknowledgedWaitingPhase: 'first-batch',
    })
    expect(final.waitingPhase).toBeUndefined()
    expect(final).toMatchObject({ briefStatus: 'ready', cached: false, missingIds: [] })
    expect(final.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])
    expect(model.calls.map((call) => call.kind)).toEqual(['brief', 'inline'])
  })

  it('keeps the legacy settled reply for clients that do not opt in', async () => {
    seed(PAPER_ID, 'The method works. Additional paper source text.')
    const model = fakeModel((call) =>
      call.kind === 'brief' ? BRIEF_JSON : inlineReply(call.user, () => '该方法有效。'),
    )
    const gateway = gatewayWith(model.service)
    const settled = await gateway.translateInlineAttempt(PAPER_ID, requestFor(PAPER_ID, [UNIT_A]))
    expect(settled.waitingPhase).toBeUndefined()
    expect(settled).toMatchObject({ briefStatus: 'ready', cached: false, missingIds: [] })
    expect(settled.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])
    expect(model.calls.map((call) => call.kind)).toEqual(['brief', 'inline'])
  })

  it('skips brief on a warm brief and serves a complete cache hit without another model call', async () => {
    seed(PAPER_ID, 'The method works. Additional paper source text.')
    await warmBrief()
    const model = fakeModel((call) =>
      call.kind === 'brief' ? BRIEF_JSON : inlineReply(call.user, () => '该方法有效。'),
    )
    const gateway = gatewayWith(model.service)
    const base = {
      ...requestFor(PAPER_ID, [UNIT_A]),
      acceptDeferredPartial: true,
      acceptWaitingPhases: true,
    }

    const cache = await gateway.translateInlineAttempt(PAPER_ID, base)
    expect(cache.waitingPhase).toBe('cache')

    const firstBatch = await gateway.translateInlineAttempt(PAPER_ID, {
      ...base,
      acknowledgedWaitingPhase: 'cache',
    })
    expect(firstBatch.waitingPhase).toBe('first-batch')
    expect(model.calls).toHaveLength(0)

    const final = await gateway.translateInlineAttempt(PAPER_ID, {
      ...base,
      acknowledgedWaitingPhase: 'first-batch',
    })
    expect(final.waitingPhase).toBeUndefined()
    expect(final).toMatchObject({ briefStatus: 'ready', cached: false, missingIds: [] })
    expect(final.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])
    expect(model.calls.map((call) => call.kind)).toEqual(['inline'])

    const cachedProbe = await gateway.translateInlineAttempt(PAPER_ID, base)
    expect(cachedProbe.waitingPhase).toBe('cache')
    const cached = await gateway.translateInlineAttempt(PAPER_ID, {
      ...base,
      acknowledgedWaitingPhase: 'cache',
    })
    expect(cached.waitingPhase).toBeUndefined()
    expect(cached).toMatchObject({ cached: true, briefStatus: 'ready', missingIds: [] })
    expect(cached.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])
    expect(model.calls.map((call) => call.kind)).toEqual(['inline'])
  })

  it('forwards the two optional opt-in fields through the RPC translator endpoint', async () => {
    let seen: InlineTranslationRequest | undefined
    const handler = createRpcHandler({
      version: '0.1.0',
      dataRoot: 'C:/tmp/t03-waiting-rpc',
      model: 'test-model',
      library: {
        translateInlineAttempt: async (
          _id: string,
          request: InlineTranslationRequest,
        ): Promise<InlineTranslationAttemptResult> => {
          seen = request
          return {
            page: request.page,
            units: [],
            missingIds: request.units.map((unit) => unit.id),
            cached: false,
            rejected: [],
            waitingPhase: 'cache',
          }
        },
      } as never,
    })
    const response = await handler(
      'translate.attempt',
      {
        id: PAPER_ID,
        page: 1,
        extractionVersion: 'test-extract',
        units: [UNIT_A],
        acceptWaitingPhases: true,
        acknowledgedWaitingPhase: 'cache',
        acceptDeferredPartial: true,
      },
      new AbortController().signal,
    )
    expect(response.ok).toBe(true)
    expect(seen).toMatchObject({
      acceptWaitingPhases: true,
      acknowledgedWaitingPhase: 'cache',
      acceptDeferredPartial: true,
    })
    if (response.ok) {
      expect(response.value).toMatchObject({ waitingPhase: 'cache', units: [] })
    }
  })

  it('serves an opt-in forced refresh through waiting phases into a new model batch', async () => {
    seed(PAPER_ID, 'The method works. Additional paper source text.')
    let inlineCalls = 0
    const model = fakeModel((call) => {
      if (call.kind === 'brief') return BRIEF_JSON
      inlineCalls += 1
      return inlineReply(call.user, () => (inlineCalls === 1 ? '该方法有效。' : '该方法同样有效。'))
    })
    const gateway = gatewayWith(model.service)
    const initial = await gateway.translateInlineAttempt(PAPER_ID, {
      ...requestFor(PAPER_ID, [UNIT_A]),
      acceptDeferredPartial: true,
    })
    expect(initial).toMatchObject({ cached: false, briefStatus: 'ready', missingIds: [] })
    expect(initial.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])
    expect(model.calls.map((call) => call.kind)).toEqual(['brief', 'inline'])

    const base = {
      ...requestFor(PAPER_ID, [UNIT_A], true),
      acceptDeferredPartial: true,
      acceptWaitingPhases: true,
    }
    const cache = await gateway.translateInlineAttempt(PAPER_ID, base)
    expect(cache).toMatchObject({ waitingPhase: 'cache' })
    expect(model.calls.map((call) => call.kind)).toEqual(['brief', 'inline'])

    const firstBatch = await gateway.translateInlineAttempt(PAPER_ID, {
      ...base,
      acknowledgedWaitingPhase: 'cache',
    })
    expect(firstBatch.waitingPhase).toBe('first-batch')
    expect(model.calls.map((call) => call.kind)).toEqual(['brief', 'inline'])

    const refreshed = await gateway.translateInlineAttempt(PAPER_ID, {
      ...base,
      acknowledgedWaitingPhase: 'first-batch',
    })
    expect(refreshed.waitingPhase).toBeUndefined()
    expect(refreshed).toMatchObject({
      cached: false,
      briefStatus: 'ready',
      missingIds: [],
    })
    expect(refreshed.units).toEqual([{ ...UNIT_A, zh: '该方法同样有效。' }])
    expect(model.calls.map((call) => call.kind)).toEqual(['brief', 'inline', 'inline'])
  })

  it('reuses a successful ack-brief outcome on first-batch without re-reading or re-preparing brief', async () => {
    seed(PAPER_ID, 'The method works. Additional paper source text.')
    const prepareSpy = vi.spyOn(briefModule, 'preparePaperBrief')
    const loadSpy = vi.spyOn(briefModule, 'loadCachedPaperBrief')
    const model = fakeModel((call) =>
      call.kind === 'brief' ? BRIEF_JSON : inlineReply(call.user, () => '该方法有效。'),
    )
    const gateway = gatewayWith(model.service)
    const base = {
      ...requestFor(PAPER_ID, [UNIT_A]),
      acceptDeferredPartial: true,
      acceptWaitingPhases: true,
    }
    expect((await gateway.translateInlineAttempt(PAPER_ID, base)).waitingPhase).toBe('cache')
    expect(
      (
        await gateway.translateInlineAttempt(PAPER_ID, {
          ...base,
          acknowledgedWaitingPhase: 'cache',
        })
      ).waitingPhase,
    ).toBe('brief')
    expect(
      (
        await gateway.translateInlineAttempt(PAPER_ID, {
          ...base,
          acknowledgedWaitingPhase: 'brief',
        })
      ).waitingPhase,
    ).toBe('first-batch')
    expect(prepareSpy).toHaveBeenCalledTimes(1)
    const readsAfterBrief = loadSpy.mock.calls.length
    expect(readsAfterBrief).toBe(1)
    expect(model.calls.map((call) => call.kind)).toEqual(['brief'])

    const final = await gateway.translateInlineAttempt(PAPER_ID, {
      ...base,
      acknowledgedWaitingPhase: 'first-batch',
    })
    expect(final.waitingPhase).toBeUndefined()
    expect(final).toMatchObject({ briefStatus: 'ready', missingIds: [] })
    expect(final.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])
    expect(prepareSpy).toHaveBeenCalledTimes(1)
    expect(loadSpy.mock.calls.length).toBe(readsAfterBrief)
    expect(model.calls.map((call) => call.kind)).toEqual(['brief', 'inline'])
  })

  it('reuses an explicit brief failure on first-batch without re-preparing or re-reading brief', async () => {
    seed(PAPER_ID, 'The method works. Additional paper source text.')
    const prepareSpy = vi.spyOn(briefModule, 'preparePaperBrief')
    const loadSpy = vi.spyOn(briefModule, 'loadCachedPaperBrief')
    const model = fakeModel((call) =>
      call.kind === 'brief' ? '{}' : inlineReply(call.user, () => '该方法有效。'),
    )
    const gateway = gatewayWith(model.service)
    const base = {
      ...requestFor(PAPER_ID, [UNIT_A]),
      acceptDeferredPartial: true,
      acceptWaitingPhases: true,
    }
    expect((await gateway.translateInlineAttempt(PAPER_ID, base)).waitingPhase).toBe('cache')
    expect(
      (
        await gateway.translateInlineAttempt(PAPER_ID, {
          ...base,
          acknowledgedWaitingPhase: 'cache',
        })
      ).waitingPhase,
    ).toBe('brief')
    expect(
      (
        await gateway.translateInlineAttempt(PAPER_ID, {
          ...base,
          acknowledgedWaitingPhase: 'brief',
        })
      ).waitingPhase,
    ).toBe('first-batch')
    expect(prepareSpy).toHaveBeenCalledTimes(1)
    const readsAfterBrief = loadSpy.mock.calls.length
    expect(readsAfterBrief).toBe(1)
    expect(model.calls.map((call) => call.kind)).toEqual(['brief'])

    const final = await gateway.translateInlineAttempt(PAPER_ID, {
      ...base,
      acknowledgedWaitingPhase: 'first-batch',
    })
    expect(final.waitingPhase).toBeUndefined()
    expect(final).toMatchObject({ briefStatus: 'failed', missingIds: [] })
    expect(final.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])
    expect(prepareSpy).toHaveBeenCalledTimes(1)
    expect(loadSpy.mock.calls.length).toBe(readsAfterBrief)
    expect(model.calls.map((call) => call.kind)).toEqual(['brief', 'inline'])
  })

  it('does not cache or cooldown an aborted ack-brief outcome and prepares once on retry', async () => {
    seed(PAPER_ID, 'The method works. Additional paper source text.')
    const prepareSpy = vi.spyOn(briefModule, 'preparePaperBrief')
    let hangBrief = true
    const model = fakeModel((call) => {
      if (call.kind === 'brief') return hangBrief ? 'hang' : BRIEF_JSON
      return inlineReply(call.user, () => '该方法有效。')
    })
    const gateway = gatewayWith(model.service)
    const base = {
      ...requestFor(PAPER_ID, [UNIT_A]),
      acceptDeferredPartial: true,
      acceptWaitingPhases: true,
    }
    expect((await gateway.translateInlineAttempt(PAPER_ID, base)).waitingPhase).toBe('cache')
    expect(
      (
        await gateway.translateInlineAttempt(PAPER_ID, {
          ...base,
          acknowledgedWaitingPhase: 'cache',
        })
      ).waitingPhase,
    ).toBe('brief')
    const abort = new AbortController()
    const pending = gateway.translateInlineAttempt(
      PAPER_ID,
      { ...base, acknowledgedWaitingPhase: 'brief' },
      { signal: abort.signal },
    )
    for (let index = 0; index < 100 && model.calls.length === 0; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2))
    }
    expect(model.calls.map((call) => call.kind)).toEqual(['brief'])
    abort.abort()
    await expect(pending).rejects.toMatchObject({ code: 'ERR_MODEL_TIMEOUT' })
    expect(prepareSpy).toHaveBeenCalledTimes(1)
    expect(model.calls.map((call) => call.kind)).toEqual(['brief'])

    hangBrief = false
    const retried = await gateway.translateInlineAttempt(PAPER_ID, {
      ...base,
      acknowledgedWaitingPhase: 'first-batch',
    })
    expect(retried.waitingPhase).toBeUndefined()
    expect(retried).toMatchObject({ briefStatus: 'ready', missingIds: [] })
    expect(retried.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])
    expect(prepareSpy).toHaveBeenCalledTimes(2)
    expect(model.calls.map((call) => call.kind)).toEqual(['brief', 'brief', 'inline'])
  })
})

describe('T03/T07 outcome narrowing and cache revalidation', () => {
  it('does not remember a transient non-cooldown brief failure so first-batch can prepare and recover', async () => {
    seed(PAPER_ID, 'The method transient reader failure can recover.')
    const realPrepare = briefModule.preparePaperBrief
    const prepareSpy = vi.spyOn(briefModule, 'preparePaperBrief')
    prepareSpy.mockImplementationOnce(async () => undefined)
    prepareSpy.mockImplementation((...args) => realPrepare(...args))
    const model = fakeModel((call) =>
      call.kind === 'brief' ? BRIEF_JSON : inlineReply(call.user, () => '该方法有效。'),
    )
    const gateway = gatewayWith(model.service)
    const base = {
      ...requestFor(PAPER_ID, [UNIT_A]),
      acceptDeferredPartial: true,
      acceptWaitingPhases: true,
    }
    expect((await gateway.translateInlineAttempt(PAPER_ID, base)).waitingPhase).toBe('cache')
    expect(
      (
        await gateway.translateInlineAttempt(PAPER_ID, {
          ...base,
          acknowledgedWaitingPhase: 'cache',
        })
      ).waitingPhase,
    ).toBe('brief')
    expect(
      (
        await gateway.translateInlineAttempt(PAPER_ID, {
          ...base,
          acknowledgedWaitingPhase: 'brief',
        })
      ).waitingPhase,
    ).toBe('first-batch')
    expect(prepareSpy).toHaveBeenCalledTimes(1)
    expect(model.calls).toHaveLength(0)

    const recovered = await gateway.translateInlineAttempt(PAPER_ID, {
      ...base,
      acknowledgedWaitingPhase: 'first-batch',
    })
    expect(recovered.waitingPhase).toBeUndefined()
    expect(recovered).toMatchObject({ briefStatus: 'ready', missingIds: [] })
    expect(recovered.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])
    expect(prepareSpy).toHaveBeenCalledTimes(2)
    expect(model.calls.map((call) => call.kind)).toEqual(['brief', 'inline'])
  })

  it('does not remember missing outcome and prepares once an LLM becomes available', async () => {
    seed(PAPER_ID, 'The method awaits an available model.')
    const model = fakeModel((call) =>
      call.kind === 'brief' ? BRIEF_JSON : inlineReply(call.user, () => '该方法有效。'),
    )
    let service: DshLlmService | undefined
    const ctx = {
      get(name: string): unknown {
        return name === 'llm' ? service : undefined
      },
      inject() {},
    }
    const gateway = createGateway(ctx, {
      dataRoot: path.join(root, 'data'),
      vaultPath: vault,
      model: 'test-model',
      translationModel: MODEL,
    })
    const base = {
      ...requestFor(PAPER_ID, [UNIT_A]),
      acceptDeferredPartial: true,
      acceptWaitingPhases: true,
    }
    expect((await gateway.translateInlineAttempt(PAPER_ID, base)).waitingPhase).toBe('cache')
    const missing = await gateway.translateInlineAttempt(PAPER_ID, {
      ...base,
      acknowledgedWaitingPhase: 'brief',
    })
    expect(missing.waitingPhase).toBe('first-batch')
    expect(model.calls).toHaveLength(0)

    service = model.service
    const recovered = await gateway.translateInlineAttempt(PAPER_ID, {
      ...base,
      acknowledgedWaitingPhase: 'first-batch',
    })
    expect(recovered.waitingPhase).toBeUndefined()
    expect(recovered).toMatchObject({ briefStatus: 'ready', missingIds: [] })
    expect(recovered.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])
    expect(model.calls.map((call) => call.kind)).toEqual(['brief', 'inline'])
  })

  it('reuses a cooldown-backed explicit failure without retrying or extending the cooldown', async () => {
    seed('t09-cooldown-paper', 'The method cooldown-backed explicit failure source.')
    let now = 4_000_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    let validBrief = false
    const model = fakeModel((call) =>
      call.kind === 'brief'
        ? validBrief
          ? BRIEF_JSON
          : '{}'
        : inlineReply(call.user, () => '该方法有效。'),
    )
    const prepareSpy = vi.spyOn(briefModule, 'preparePaperBrief')
    const gateway = gatewayWith(model.service)
    const base = {
      ...requestFor('t09-cooldown-paper', [UNIT_A], true),
      acceptDeferredPartial: true,
      acceptWaitingPhases: true,
    }
    expect((await gateway.translateInlineAttempt('t09-cooldown-paper', base)).waitingPhase).toBe(
      'cache',
    )
    expect(
      (
        await gateway.translateInlineAttempt('t09-cooldown-paper', {
          ...base,
          acknowledgedWaitingPhase: 'cache',
        })
      ).waitingPhase,
    ).toBe('brief')
    expect(
      (
        await gateway.translateInlineAttempt('t09-cooldown-paper', {
          ...base,
          acknowledgedWaitingPhase: 'brief',
        })
      ).waitingPhase,
    ).toBe('first-batch')
    expect(prepareSpy).toHaveBeenCalledTimes(1)
    expect(model.calls.map((call) => call.kind)).toEqual(['brief'])

    const reused = await gateway.translateInlineAttempt('t09-cooldown-paper', {
      ...base,
      acknowledgedWaitingPhase: 'first-batch',
    })
    expect(reused).toMatchObject({ briefStatus: 'failed', missingIds: [] })
    expect(reused.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])
    expect(prepareSpy).toHaveBeenCalledTimes(1)
    expect(model.calls.map((call) => call.kind)).toEqual(['brief', 'inline'])

    // 4m50s after the explicit failure the original 5m cooldown is still
    // active: ack brief must not call the model again, and the cooldown-backed
    // outcome is remembered for the pending first-batch.
    now += 290_000
    expect((await gateway.translateInlineAttempt('t09-cooldown-paper', base)).waitingPhase).toBe(
      'cache',
    )
    expect(
      (
        await gateway.translateInlineAttempt('t09-cooldown-paper', {
          ...base,
          acknowledgedWaitingPhase: 'cache',
        })
      ).waitingPhase,
    ).toBe('brief')
    expect(
      (
        await gateway.translateInlineAttempt('t09-cooldown-paper', {
          ...base,
          acknowledgedWaitingPhase: 'brief',
        })
      ).waitingPhase,
    ).toBe('first-batch')
    expect(prepareSpy).toHaveBeenCalledTimes(2)
    expect(model.calls.map((call) => call.kind)).toEqual(['brief', 'inline'])

    // Cross the original 5m deadline but stay inside the 30s outcome TTL:
    // the failed outcome must be discarded by cooldown recheck and normal
    // preparation now succeeds, proving the cooldown was not extended.
    now += 10_001
    validBrief = true
    const recovered = await gateway.translateInlineAttempt('t09-cooldown-paper', {
      ...base,
      acknowledgedWaitingPhase: 'first-batch',
    })
    expect(recovered.waitingPhase).toBeUndefined()
    expect(recovered).toMatchObject({ briefStatus: 'ready', missingIds: [] })
    expect(recovered.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])
    expect(prepareSpy).toHaveBeenCalledTimes(3)
    expect(model.calls.map((call) => call.kind)).toEqual(['brief', 'inline', 'brief', 'inline'])
  })

  it('discards a ready outcome when its brief cache file is modified, even with same size and mtime', async () => {
    seed(PAPER_ID, 'The method external cache revalidation source.')
    const prepareSpy = vi.spyOn(briefModule, 'preparePaperBrief')
    const loadSpy = vi.spyOn(briefModule, 'loadCachedPaperBrief')
    const model = fakeModel((call) =>
      call.kind === 'brief' ? BRIEF_JSON : inlineReply(call.user, () => '该方法有效。'),
    )
    const gateway = gatewayWith(model.service)
    const base = {
      ...requestFor(PAPER_ID, [UNIT_A]),
      acceptDeferredPartial: true,
      acceptWaitingPhases: true,
    }
    expect((await gateway.translateInlineAttempt(PAPER_ID, base)).waitingPhase).toBe('cache')
    expect(
      (
        await gateway.translateInlineAttempt(PAPER_ID, {
          ...base,
          acknowledgedWaitingPhase: 'cache',
        })
      ).waitingPhase,
    ).toBe('brief')
    expect(
      (
        await gateway.translateInlineAttempt(PAPER_ID, {
          ...base,
          acknowledgedWaitingPhase: 'brief',
        })
      ).waitingPhase,
    ).toBe('first-batch')
    expect(prepareSpy).toHaveBeenCalledTimes(1)
    expect(loadSpy).toHaveBeenCalledTimes(1)

    // Freshness/outcome-staleness test, not a tamper-resistance claim: the
    // local cache is non-malicious and the normal reader intentionally accepts
    // a valid cache record whose stored digest was recomputed after the edit.
    const file = onlyBriefCacheFile()
    const beforeStat = statSync(file)
    const mutated = JSON.parse(readFileSync(file, 'utf8')) as {
      brief: { focus: string } & Record<string, unknown>
      briefDigest: string
    }
    expect(mutated.brief.focus).toContain('实验方法')
    mutated.brief.focus = mutated.brief.focus.replace('实验方法', '实验方案')
    mutated.briefDigest = createHash('sha256')
      .update(`brief-body\0${JSON.stringify(mutated.brief)}`)
      .digest('hex')
    const nextText = `${JSON.stringify(mutated, null, 2)}\n`
    expect(Buffer.byteLength(nextText, 'utf8')).toBe(beforeStat.size)
    writeFileSync(file, nextText, 'utf8')
    utimesSync(file, beforeStat.atime, beforeStat.mtime)
    expect(statSync(file).size).toBe(beforeStat.size)

    const result = await gateway.translateInlineAttempt(PAPER_ID, {
      ...base,
      acknowledgedWaitingPhase: 'first-batch',
    })
    expect(result).toMatchObject({ briefStatus: 'ready', missingIds: [] })
    expect(result.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])
    expect(loadSpy).toHaveBeenCalledTimes(2)
    expect(prepareSpy).toHaveBeenCalledTimes(1)
    expect(model.calls.map((call) => call.kind)).toEqual(['brief', 'inline'])
    expect(model.calls.find((call) => call.kind === 'inline')?.user).toContain('实验方案')
  })

  it('discards a ready outcome when its brief cache file is deleted and re-prepares through normal flow', async () => {
    seed(PAPER_ID, 'The method deleted cache revalidation source.')
    const prepareSpy = vi.spyOn(briefModule, 'preparePaperBrief')
    const loadSpy = vi.spyOn(briefModule, 'loadCachedPaperBrief')
    const model = fakeModel((call) =>
      call.kind === 'brief' ? BRIEF_JSON : inlineReply(call.user, () => '该方法有效。'),
    )
    const gateway = gatewayWith(model.service)
    const base = {
      ...requestFor(PAPER_ID, [UNIT_A]),
      acceptDeferredPartial: true,
      acceptWaitingPhases: true,
    }
    expect((await gateway.translateInlineAttempt(PAPER_ID, base)).waitingPhase).toBe('cache')
    expect(
      (
        await gateway.translateInlineAttempt(PAPER_ID, {
          ...base,
          acknowledgedWaitingPhase: 'cache',
        })
      ).waitingPhase,
    ).toBe('brief')
    expect(
      (
        await gateway.translateInlineAttempt(PAPER_ID, {
          ...base,
          acknowledgedWaitingPhase: 'brief',
        })
      ).waitingPhase,
    ).toBe('first-batch')
    expect(prepareSpy).toHaveBeenCalledTimes(1)
    expect(loadSpy).toHaveBeenCalledTimes(1)

    rmSync(onlyBriefCacheFile())
    const result = await gateway.translateInlineAttempt(PAPER_ID, {
      ...base,
      acknowledgedWaitingPhase: 'first-batch',
    })
    expect(result).toMatchObject({ briefStatus: 'ready', missingIds: [] })
    expect(result.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])
    expect(loadSpy).toHaveBeenCalledTimes(2)
    expect(prepareSpy).toHaveBeenCalledTimes(2)
    expect(model.calls.map((call) => call.kind)).toEqual(['brief', 'brief', 'inline'])
  })
})

describe('T03/T07 snapshot backing availability', () => {
  for (const status of ['not-backed-by-disk', 'capture-failed'] as const) {
    it(`does not silently reuse a ready outcome when snapshot status is ${status}`, async () => {
      seed(PAPER_ID, `The method snapshot ${status} fallback source.`)
      const snapshotSpy = vi
        .spyOn(briefModule, 'snapshotPaperBriefCache')
        .mockReturnValueOnce({ status })
      const prepareSpy = vi.spyOn(briefModule, 'preparePaperBrief')
      const loadSpy = vi.spyOn(briefModule, 'loadCachedPaperBrief')
      const model = fakeModel((call) =>
        call.kind === 'brief' ? BRIEF_JSON : inlineReply(call.user, () => '该方法有效。'),
      )
      const gateway = gatewayWith(model.service)
      const base = {
        ...requestFor(PAPER_ID, [UNIT_A]),
        acceptDeferredPartial: true,
        acceptWaitingPhases: true,
      }
      expect((await gateway.translateInlineAttempt(PAPER_ID, base)).waitingPhase).toBe('cache')
      expect(
        (
          await gateway.translateInlineAttempt(PAPER_ID, {
            ...base,
            acknowledgedWaitingPhase: 'cache',
          })
        ).waitingPhase,
      ).toBe('brief')
      expect(
        (
          await gateway.translateInlineAttempt(PAPER_ID, {
            ...base,
            acknowledgedWaitingPhase: 'brief',
          })
        ).waitingPhase,
      ).toBe('first-batch')
      expect(snapshotSpy).toHaveBeenCalledTimes(1)
      expect(prepareSpy).toHaveBeenCalledTimes(1)
      expect(loadSpy).toHaveBeenCalledTimes(1)
      expect(model.calls.map((call) => call.kind)).toEqual(['brief'])

      const result = await gateway.translateInlineAttempt(PAPER_ID, {
        ...base,
        acknowledgedWaitingPhase: 'first-batch',
      })
      expect(result.waitingPhase).toBeUndefined()
      expect(result).toMatchObject({ briefStatus: 'ready', missingIds: [] })
      expect(result.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])
      // Conservative drop: first-batch falls back to normal disk load (already
      // valid here), not the unvalidated in-memory ready outcome.
      expect(loadSpy).toHaveBeenCalledTimes(2)
      expect(prepareSpy).toHaveBeenCalledTimes(1)
      expect(model.calls.map((call) => call.kind)).toEqual(['brief', 'inline'])
    })
  }
})
