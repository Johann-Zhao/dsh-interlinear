import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configureDiagnostics } from '../../src/host/diagnostics'
import { createGateway } from '../../src/host/index'
import type { DshLlmService } from '../../src/host/llm/dsh-adapter'
import { createRpcHandler } from '../../src/host/rpc'
import { noteFilePath, pdfFilePath } from '../../src/host/vault/config'
import { renderNote } from '../../src/host/vault/note'
import { createVaultReader } from '../../src/host/vault/reader'
import { newDiagnosticRequestId, sanitizeDiagnosticFields } from '../../src/shared/diagnostics'
import type { ParsedPage, ParsedPaper } from '../../src/shared/documents'
import type { InlineSourceUnit, InlineTranslationAttemptResult } from '../../src/shared/translate'

vi.mock('../../src/host/ingest/parse', () => {
  const buildParsed = (raw: string): ParsedPaper => {
    const rect = { x: 0, y: 0, width: 100, height: 12 }
    const pages: ParsedPage[] = raw.split('\f').map((text, index) => {
      const page = index + 1
      return {
        page,
        width: 600,
        height: 800,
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

const PAPER_ID = 'paper-secret-01'
const PAPER_TITLE = 'Secret Paper Title'
const MODEL = 'tm-a'
const BRIEF_JSON = JSON.stringify({
  domain: '科研方法',
  focus: 'method 在本页指实验方法。',
  terms: [{ source: 'method', target: '方法', policy: 'strict' }],
})
const UNIT_A: InlineSourceUnit = { id: 'p1-a', text: 'The method works.', kind: 'body' }
const UNIT_B: InlineSourceUnit = { id: 'p1-b', text: 'A second paragraph appears.', kind: 'body' }

let root: string
let vault: string

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'rd-e01-diag-'))
  vault = path.join(root, 'vault')
  createVaultReader(vault)
  mkdirSync(vault, { recursive: true })
})

afterEach(() => {
  delete process.env.RESEARCH_DESK_DIAGNOSTICS
  configureDiagnostics(path.join(root, 'data'))
  rmSync(root, { recursive: true, force: true })
})

function seed(id: string, raw: string, title = PAPER_TITLE): void {
  const pdf = pdfFilePath(vault, id)
  mkdirSync(path.dirname(pdf), { recursive: true })
  writeFileSync(pdf, raw, 'utf8')
  const note = noteFilePath(vault, id)
  mkdirSync(path.dirname(note), { recursive: true })
  writeFileSync(note, renderNote({ id, title, authors: ['Ada'] }), 'utf8')
}

function enableSink(): string[] {
  const lines: string[] = []
  configureDiagnostics(path.join(root, 'data'), { enabled: true, sink: (line) => lines.push(line) })
  return lines
}

type ModelKind = 'brief' | 'inline' | 'selection'
type ModelReply = string | { fail: string } | 'hang'

function classify(options: Record<string, unknown>): {
  kind: ModelKind
  model: string
  system: string
  user: string
} {
  const messages = options.messages as Array<{ content?: Array<{ text?: string }> }> | undefined
  const user = messages?.[0]?.content?.[0]?.text ?? ''
  const system = typeof options.system === 'string' ? options.system : ''
  const model = typeof options.model === 'string' ? options.model : ''
  const kind: ModelKind = system.includes('项目术语负责人')
    ? 'brief'
    : system.includes('只输出译文本身')
      ? 'selection'
      : 'inline'
  return { kind, model, system, user }
}

function fakeModel(
  handler: (call: ReturnType<typeof classify>) => ModelReply,
  options: { stream?: boolean; chunkDelayMs?: number } = {},
): { service: DshLlmService; calls: Array<ReturnType<typeof classify>> } {
  const calls: Array<ReturnType<typeof classify>> = []
  const service: DshLlmService = {
    stream(raw) {
      const call = classify(raw)
      calls.push(call)
      const reply = handler(call)
      return (async function* () {
        if (reply === 'hang') {
          await new Promise<void>(() => {})
          return
        }
        if (typeof reply !== 'string') throw new Error(reply.fail)
        if (options.stream === true && reply.length > 2) {
          const cut = Math.max(1, Math.floor(reply.length / 2))
          yield { type: 'text-delta', text: reply.slice(0, cut) }
          await new Promise((resolve) => setTimeout(resolve, options.chunkDelayMs ?? 8))
          yield { type: 'text-delta', text: reply.slice(cut) }
        } else {
          yield { type: 'text-delta', text: reply }
        }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  return { service, calls }
}

function inlineReply(user: string, zh: (index: number) => string = () => '该方法有效。'): string {
  const ids = [...user.matchAll(/\[\[(b\d+)\]\]/g)].flatMap((match) =>
    match[1] === undefined ? [] : [match[1]],
  )
  return JSON.stringify(
    Object.fromEntries(ids.map((id, index) => [id, zh(Number(id.replace('b', '')) || index + 1)])),
  )
}

function gatewayWith(service: DshLlmService | undefined) {
  const ctx = {
    get(name: string): unknown {
      return name === 'llm' ? service : undefined
    },
    inject() {},
  }
  return createGateway(ctx, {
    dataRoot: path.join(root, 'data'),
    vaultPath: vault,
    model: 'chat-model',
    translationModel: MODEL,
  })
}

function rpcFor(gateway: ReturnType<typeof createGateway>) {
  return createRpcHandler({
    version: 'test',
    dataRoot: path.join(root, 'data'),
    model: 'chat-model',
    library: gateway,
    vault: gateway.vault,
  })
}

function attemptPayload(
  units: readonly InlineSourceUnit[],
  requestId: string | undefined,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: PAPER_ID,
    page: 1,
    extractionVersion: 'test-extract',
    includeReferences: false,
    units: [...units],
    ...(requestId === undefined ? {} : { requestId }),
    ...extra,
  }
}

function parsed(lines: readonly string[]): Array<Record<string, unknown>> {
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>)
}

function eventsOf(
  lines: readonly string[],
  event: string,
  requestId: string,
): Array<Record<string, unknown>> {
  return parsed(lines).filter((record) => record.event === event && record.requestId === requestId)
}

function expectOnlyAllowListedRecords(lines: readonly string[]): void {
  for (const record of parsed(lines)) {
    expect(typeof record.ts).toBe('string')
    expect(typeof record.event).toBe('string')
    const { ts: _ts, event: _event, ...fields } = record
    expect(sanitizeDiagnosticFields(fields)).toEqual(fields)
  }
}

const signal = new AbortController().signal

describe('E01 opt-in page timing diagnostics', () => {
  it('correlates a cold page from request through first delta/check to completion with no content leak', async () => {
    seed(PAPER_ID, 'The method works. Additional paper source text.')
    const lines = enableSink()
    const model = fakeModel(
      (call) => (call.kind === 'brief' ? BRIEF_JSON : inlineReply(call.user, () => '该方法有效。')),
      { stream: true, chunkDelayMs: 12 },
    )
    const rpc = rpcFor(gatewayWith(model.service))
    const requestId = newDiagnosticRequestId()
    const result = await rpc('translate.attempt', attemptPayload([UNIT_A], requestId), signal)
    expect(result.ok).toBe(true)
    if (result.ok) {
      const value = result.value as InlineTranslationAttemptResult
      expect(value.briefStatus).toBe('ready')
      expect(value.units[0]?.zh).toBe('该方法有效。')
      expect(value.missingIds).toEqual([])
    }

    const events = eventsOf(lines, 'page-attempt', requestId)
    const stages = events.map((event) => event.stage)
    for (const stage of [
      'request',
      'resolve',
      'brief',
      'queue',
      'cache',
      'model-start',
      'first-delta',
      'model-complete',
      'check',
      'complete',
    ]) {
      expect(stages).toContain(stage)
    }
    expect(events.every((event) => event.requestId === requestId)).toBe(true)
    expect(events.every((event) => event.page === 1)).toBe(true)
    const firstDelta = events.find((event) => event.stage === 'first-delta')
    const modelComplete = events.find((event) => event.stage === 'model-complete')
    expect(firstDelta).toMatchObject({ blocks: 1, attempt: 1, batch: 1 })
    expect(typeof firstDelta?.chars).toBe('number')
    expect(typeof firstDelta?.durationMs).toBe('number')
    expect(modelComplete).toMatchObject({ status: 'ok', blocks: 1 })
    expect(Number(modelComplete?.durationMs)).toBeGreaterThanOrEqual(Number(firstDelta?.durationMs))
    expect(Number(modelComplete?.chars)).toBeGreaterThan(0)
    expect(stages.indexOf('first-delta')).toBeLessThan(stages.indexOf('model-complete'))
    const cache = events.find((event) => event.stage === 'cache')
    expect(cache).toMatchObject({
      status: 'miss',
      cacheHit: false,
      blocks: 1,
      cachedBlocks: 0,
      missingBlocks: 1,
    })
    const check = events.find((event) => event.stage === 'check')
    expect(check).toMatchObject({
      status: 'accepted',
      blocks: 1,
      rejectedBlocks: 0,
      attempt: 1,
      batch: 1,
    })
    const briefs = events.filter((event) => event.stage === 'brief')
    expect(briefs.map((event) => event.status)).toEqual(['missing', 'ready'])
    expect(events.find((event) => event.stage === 'complete')).toMatchObject({
      status: 'ok',
      cacheHit: false,
      blocks: 1,
      translatedBlocks: 1,
      missingBlocks: 0,
    })
    expectOnlyAllowListedRecords(lines)
    const serialized = JSON.stringify(lines)
    for (const sensitive of [
      PAPER_ID,
      PAPER_TITLE,
      UNIT_A.text,
      '该方法有效。',
      '科研方法',
      '实验方法',
      vault,
    ]) {
      expect(serialized).not.toContain(sensitive)
    }
  })

  it('distinguishes a hot complete cache hit without starting the model or brief work', async () => {
    seed(PAPER_ID, 'The method works. Additional paper source text.')
    const warmLines = enableSink()
    const warm = fakeModel((call) =>
      call.kind === 'brief' ? BRIEF_JSON : inlineReply(call.user, () => '该方法有效。'),
    )
    const warmRpc = rpcFor(gatewayWith(warm.service))
    const warmId = newDiagnosticRequestId()
    expect((await warmRpc('translate.attempt', attemptPayload([UNIT_A], warmId), signal)).ok).toBe(
      true,
    )
    expect(eventsOf(warmLines, 'page-attempt', warmId).length).toBeGreaterThan(0)

    const lines = enableSink()
    const hung = fakeModel(() => 'hang')
    const rpc = rpcFor(gatewayWith(hung.service))
    const requestId = newDiagnosticRequestId()
    const result = await rpc('translate.attempt', attemptPayload([UNIT_A], requestId), signal)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect((result.value as InlineTranslationAttemptResult).cached).toBe(true)
      expect((result.value as InlineTranslationAttemptResult).briefStatus).toBe('ready')
    }
    expect(hung.calls).toHaveLength(0)
    const events = eventsOf(lines, 'page-attempt', requestId)
    const stages = events.map((event) => event.stage)
    expect(stages).toContain('cache')
    expect(stages).toContain('complete')
    for (const stage of ['model-start', 'first-delta', 'model-complete', 'check']) {
      expect(stages).not.toContain(stage)
    }
    expect(events.find((event) => event.stage === 'cache')).toMatchObject({
      status: 'hit',
      cacheHit: true,
      blocks: 1,
      cachedBlocks: 1,
      missingBlocks: 0,
    })
    expect(events.filter((event) => event.stage === 'brief')).toEqual([
      expect.objectContaining({ status: 'ready', cacheHit: true }),
    ])
    expect(events.find((event) => event.stage === 'complete')).toMatchObject({
      status: 'ok',
      cacheHit: true,
      translatedBlocks: 1,
      missingBlocks: 0,
    })
    expectOnlyAllowListedRecords(lines)
  })

  it('distinguishes a partial cache hit: returns cached blocks first, then sends only the missing block', async () => {
    seed(PAPER_ID, 'The method works. A second paragraph appears.')
    enableSink()
    const warm = fakeModel((call) =>
      call.kind === 'brief' ? BRIEF_JSON : inlineReply(call.user, () => '该方法有效。'),
    )
    const warmRpc = rpcFor(gatewayWith(warm.service))
    expect(
      (
        await warmRpc(
          'translate.attempt',
          attemptPayload([UNIT_A], newDiagnosticRequestId()),
          signal,
        )
      ).ok,
    ).toBe(true)

    const lines = enableSink()
    const model = fakeModel((call) => inlineReply(call.user, () => '第二段译文出现。'))
    const rpc = rpcFor(gatewayWith(model.service))
    const requestId = newDiagnosticRequestId()
    const first = await rpc(
      'translate.attempt',
      attemptPayload([UNIT_A, UNIT_B], requestId, { acceptDeferredPartial: true }),
      signal,
    )
    expect(first.ok).toBe(true)
    if (first.ok) {
      const value = first.value as InlineTranslationAttemptResult
      expect(value.units).toEqual([{ ...UNIT_A, zh: '该方法有效。' }])
      expect(value.missingIds).toEqual(['p1-b'])
      expect(value.pendingIds).toEqual(['p1-b'])
      expect(value.cached).toBe(true)
      expect(value.rejected).toEqual([])
    }
    // The deferred cached reply must not wait for brief/model work on B.
    expect(model.calls).toHaveLength(0)
    let events = eventsOf(lines, 'page-attempt', requestId)
    expect(events.find((event) => event.stage === 'defer')).toMatchObject({
      status: 'cached-partial',
      blocks: 1,
      cachedBlocks: 1,
      missingBlocks: 1,
    })
    expect(events.some((event) => event.stage === 'model-start')).toBe(false)
    expect(events.find((event) => event.stage === 'complete')).toMatchObject({
      status: 'partial',
      cacheHit: true,
      blocks: 2,
      translatedBlocks: 1,
      missingBlocks: 1,
    })

    // The follow-up requests only B; A stays a zero-model cached block.
    const second = await rpc(
      'translate.attempt',
      attemptPayload([UNIT_B], requestId, { acceptDeferredPartial: true }),
      signal,
    )
    expect(second.ok).toBe(true)
    if (second.ok) {
      const value = second.value as InlineTranslationAttemptResult
      expect(value.units).toEqual([{ ...UNIT_B, zh: '第二段译文出现。' }])
      expect(value.missingIds).toEqual([])
      expect(value.pendingIds).toBeUndefined()
      expect(value.cached).toBe(false)
    }
    expect(model.calls.map((call) => call.kind)).toEqual(['inline'])
    events = eventsOf(lines, 'page-attempt', requestId)
    expect(events.find((event) => event.stage === 'cache')).toMatchObject({
      status: 'partial',
      cacheHit: true,
      blocks: 2,
      cachedBlocks: 1,
      missingBlocks: 1,
    })
    expect(events.find((event) => event.stage === 'model-start')).toMatchObject({
      blocks: 1,
      attempt: 1,
      batch: 1,
    })
    expect(events.find((event) => event.stage === 'check')).toMatchObject({
      status: 'accepted',
      blocks: 1,
      rejectedBlocks: 0,
    })
    const completes = events.filter((event) => event.stage === 'complete')
    expect(completes).toHaveLength(2)
    expect(completes[1]).toMatchObject({
      status: 'ok',
      cacheHit: false,
      blocks: 1,
      translatedBlocks: 1,
      missingBlocks: 0,
    })
    expectOnlyAllowListedRecords(lines)
  })

  it('records a failed brief status yet still completes the page translation', async () => {
    seed(PAPER_ID, 'The method works. Additional paper source text.')
    const lines = enableSink()
    const model = fakeModel((call) =>
      call.kind === 'brief' ? '{}' : inlineReply(call.user, () => '该方法有效。'),
    )
    const rpc = rpcFor(gatewayWith(model.service))
    const requestId = newDiagnosticRequestId()
    const result = await rpc('translate.attempt', attemptPayload([UNIT_A], requestId), signal)
    expect(result.ok).toBe(true)
    if (result.ok)
      expect((result.value as InlineTranslationAttemptResult).briefStatus).toBe('failed')
    expect(model.calls.map((call) => call.kind)).toEqual(['brief', 'inline'])
    const events = eventsOf(lines, 'page-attempt', requestId)
    expect(events.filter((event) => event.stage === 'brief').map((event) => event.status)).toEqual([
      'missing',
      'failed',
    ])
    expect(events.find((event) => event.stage === 'complete')).toMatchObject({
      status: 'ok',
      translatedBlocks: 1,
    })
    expectOnlyAllowListedRecords(lines)
  })

  it('correlates the first-pass rejection and targeted repair under the same random request id', async () => {
    seed(PAPER_ID, 'Accuracy reaches 95.4% in 2026. Additional paper source text.')
    const lines = enableSink()
    const badUnit: InlineSourceUnit = {
      id: 'p1-bad',
      text: 'Accuracy reaches 95.4% in 2026.',
      kind: 'body',
    }
    let inlineCalls = 0
    const model = fakeModel((call) => {
      if (call.kind === 'brief') return BRIEF_JSON
      inlineCalls += 1
      return JSON.stringify({
        b1: inlineCalls === 1 ? '准确率明显提高。' : '2026 年准确率达到 95.4%。',
      })
    })
    const rpc = rpcFor(gatewayWith(model.service))
    const requestId = newDiagnosticRequestId()
    const first = await rpc('translate.attempt', attemptPayload([badUnit], requestId), signal)
    expect(first.ok).toBe(true)
    let repairToken: string | undefined
    if (first.ok) {
      const value = first.value as InlineTranslationAttemptResult
      expect(value.units).toEqual([])
      expect(value.missingIds).toEqual(['p1-bad'])
      expect(value.rejected[0]?.issues.length).toBeGreaterThan(0)
      repairToken = value.repairToken
      expect(typeof repairToken).toBe('string')
    }
    if (repairToken === undefined) throw new Error('expected a repair token')
    const firstEvents = eventsOf(lines, 'page-attempt', requestId)
    expect(firstEvents.find((event) => event.stage === 'model-complete')).toMatchObject({
      status: 'ok',
      attempt: 1,
      batch: 1,
    })
    expect(firstEvents.find((event) => event.stage === 'check')).toMatchObject({
      status: 'rejected',
      blocks: 1,
      rejectedBlocks: 1,
      attempt: 1,
    })
    expect(firstEvents.find((event) => event.stage === 'complete')).toMatchObject({
      status: 'partial',
      attempt: 1,
      translatedBlocks: 0,
      missingBlocks: 1,
    })

    const repaired = await rpc(
      'translate.repair',
      { repairToken, id: PAPER_ID, page: 1, requestId },
      signal,
    )
    expect(repaired.ok).toBe(true)
    if (repaired.ok) {
      expect((repaired.value as { missingIds: string[] }).missingIds).toEqual([])
      expect((repaired.value as { units: Array<{ zh: string }> }).units[0]?.zh).toBe(
        '2026 年准确率达到 95.4%。',
      )
    }
    expect(model.calls.map((call) => call.kind)).toEqual(['brief', 'inline', 'inline'])
    const repairEvents = eventsOf(lines, 'page-attempt', requestId).filter(
      (event) => event.attempt === 2,
    )
    expect(repairEvents.map((event) => event.stage)).toEqual([
      'repair-request',
      'queue',
      'model-start',
      'first-delta',
      'model-complete',
      'check',
      'repair-done',
      'complete',
    ])
    expect(repairEvents.find((event) => event.stage === 'check')).toMatchObject({
      status: 'accepted',
      blocks: 1,
      rejectedBlocks: 0,
      attempt: 2,
    })
    expect(repairEvents.find((event) => event.stage === 'repair-done')).toMatchObject({
      status: 'ok',
      blocks: 1,
      translatedBlocks: 1,
      rejectedBlocks: 0,
    })
    expect(repairEvents.find((event) => event.stage === 'complete')).toMatchObject({
      status: 'ok',
      attempt: 2,
      translatedBlocks: 1,
      missingBlocks: 0,
    })
    expectOnlyAllowListedRecords(lines)
    const serialized = JSON.stringify(lines)
    for (const sensitive of [
      badUnit.text,
      '准确率明显提高。',
      '2026 年准确率达到 95.4%。',
      PAPER_ID,
      PAPER_TITLE,
    ]) {
      expect(serialized).not.toContain(sensitive)
    }
  })

  it('records model failure and cancellation as distinct terminal statuses without error text', async () => {
    seed(PAPER_ID, 'The method works. Additional paper source text.')
    const lines = enableSink()
    const failing = fakeModel(() => ({ fail: 'network down: secret provider detail' }))
    const failingRpc = rpcFor(gatewayWith(failing.service))
    const failedId = newDiagnosticRequestId()
    const failed = await failingRpc('translate.attempt', attemptPayload([UNIT_A], failedId), signal)
    expect(failed.ok).toBe(false)
    const failedEvents = eventsOf(lines, 'page-attempt', failedId)
    expect(failedEvents.find((event) => event.stage === 'model-complete')).toMatchObject({
      status: 'failed',
      errorCode: 'ERR_MODEL_TIMEOUT',
    })
    expect(failedEvents.find((event) => event.stage === 'complete')).toMatchObject({
      status: 'failed',
      errorCode: 'ERR_MODEL_TIMEOUT',
    })
    const serialized = JSON.stringify(lines)
    for (const sensitive of [
      'network down',
      'secret provider',
      PAPER_ID,
      PAPER_TITLE,
      UNIT_A.text,
    ]) {
      expect(serialized).not.toContain(sensitive)
    }

    const cancelLines = enableSink()
    const model = fakeModel((call) =>
      call.kind === 'brief' ? BRIEF_JSON : inlineReply(call.user, () => '该方法有效。'),
    )
    const cancelRpc = rpcFor(gatewayWith(model.service))
    const cancelledId = newDiagnosticRequestId()
    const cancelledController = new AbortController()
    cancelledController.abort()
    const cancelled = await cancelRpc(
      'translate.attempt',
      attemptPayload([UNIT_A], cancelledId),
      cancelledController.signal,
    )
    expect(cancelled.ok).toBe(false)
    const cancelledEvents = eventsOf(cancelLines, 'page-attempt', cancelledId)
    expect(cancelledEvents.find((event) => event.stage === 'complete')).toMatchObject({
      status: 'cancelled',
      errorCode: 'ERR_MODEL_TIMEOUT',
    })
    expect(cancelledEvents.map((event) => event.stage)).not.toContain('model-start')
    expectOnlyAllowListedRecords(cancelLines)
  })
})

describe('E01 opt-in selection and lookup diagnostics', () => {
  it('distinguishes offline dictionary hits/misses from model selection translation and cache hits', async () => {
    seed(PAPER_ID, 'The method works. Additional paper source text.')
    const lines = enableSink()
    const model = fakeModel(
      (call) =>
        call.kind === 'brief'
          ? BRIEF_JSON
          : call.kind === 'selection'
            ? '该方法运行良好。'
            : inlineReply(call.user, () => '该方法有效。'),
      { stream: true, chunkDelayMs: 8 },
    )
    const rpc = rpcFor(gatewayWith(model.service))

    const hitId = newDiagnosticRequestId()
    const hit = await rpc('lookup.term', { term: 'the', localOnly: true, requestId: hitId }, signal)
    expect(hit.ok).toBe(true)
    const hitEvents = eventsOf(lines, 'lookup-attempt', hitId)
    expect(hitEvents).toEqual([
      expect.objectContaining({ stage: 'complete', status: 'offline-dictionary' }),
    ])
    expect(model.calls).toHaveLength(0)

    const missId = newDiagnosticRequestId()
    await rpc('lookup.term', { term: 'zzzznotaterm', localOnly: true, requestId: missId }, signal)
    expect(eventsOf(lines, 'lookup-attempt', missId)).toEqual([
      expect.objectContaining({ stage: 'complete', status: 'local-miss' }),
    ])
    expect(model.calls).toHaveLength(0)

    const selectionId = newDiagnosticRequestId()
    const first = await rpc(
      'translate.selection',
      { text: 'The method works well.', paperId: PAPER_ID, requestId: selectionId },
      signal,
    )
    expect(first.ok).toBe(true)
    if (first.ok) {
      expect((first.value as { translation: string }).translation).toBe('该方法运行良好。')
      expect((first.value as { cached: boolean }).cached).toBe(false)
    }
    expect(model.calls.map((call) => call.kind)).toEqual(['brief', 'selection'])
    const events = eventsOf(lines, 'selection-attempt', selectionId)
    const stages = events.map((event) => event.stage)
    for (const stage of [
      'request',
      'resolve',
      'brief',
      'cache',
      'model-start',
      'first-delta',
      'model-complete',
      'check',
      'complete',
    ]) {
      expect(stages).toContain(stage)
    }
    expect(stages.indexOf('first-delta')).toBeLessThan(stages.indexOf('model-complete'))
    expect(events.find((event) => event.stage === 'cache')).toMatchObject({
      status: 'miss',
      cacheHit: false,
    })
    expect(events.find((event) => event.stage === 'check')).toMatchObject({
      status: 'accepted',
      blocks: 1,
      rejectedBlocks: 0,
    })
    expect(events.find((event) => event.stage === 'complete')).toMatchObject({
      status: 'ok',
      cacheHit: false,
      blocks: 1,
      chars: '该方法运行良好。'.length,
    })

    const cachedId = newDiagnosticRequestId()
    const before = model.calls.length
    const cached = await rpc(
      'translate.selection',
      { text: 'The method works well.', paperId: PAPER_ID, requestId: cachedId },
      signal,
    )
    expect(cached.ok).toBe(true)
    if (cached.ok) expect((cached.value as { cached: boolean }).cached).toBe(true)
    expect(model.calls).toHaveLength(before)
    const cachedEvents = eventsOf(lines, 'selection-attempt', cachedId)
    expect(cachedEvents.find((event) => event.stage === 'cache')).toMatchObject({
      status: 'hit',
      cacheHit: true,
    })
    expect(cachedEvents.find((event) => event.stage === 'complete')).toMatchObject({
      status: 'ok',
      cacheHit: true,
    })
    expect(cachedEvents.map((event) => event.stage)).not.toContain('model-start')

    const serialized = JSON.stringify(lines)
    for (const sensitive of [
      'The method works well.',
      '该方法运行良好。',
      'zzzznotaterm',
      '科研方法',
      PAPER_ID,
      PAPER_TITLE,
      vault,
    ]) {
      expect(serialized).not.toContain(sensitive)
    }
    expectOnlyAllowListedRecords(lines)
  })
})

describe('E01 diagnostics RPC gating', () => {
  it('stays silent when disabled, discovers enablement from ping and sanitizes client batches', async () => {
    const lines: string[] = []
    configureDiagnostics(path.join(root, 'data'), { sink: (line) => lines.push(line) })
    const gateway = gatewayWith(undefined)
    const rpc = rpcFor(gateway)
    const requestId = newDiagnosticRequestId()
    const pingOff = await rpc('ping', {}, signal)
    expect(pingOff.ok).toBe(true)
    if (pingOff.ok) expect(pingOff.value).not.toHaveProperty('diagnostics')
    const recordOff = await rpc(
      'diagnostics.record',
      {
        events: [
          { event: 'page-attempt', requestId, stage: 'request-start' },
          { event: 'vault-set', requestId, stage: 'complete' },
        ],
      },
      signal,
    )
    expect(recordOff).toEqual({ ok: true, value: { accepted: 0 } })
    expect(lines).toEqual([])

    const enabledLines = enableSink()
    const pingOn = await rpc('ping', {}, signal)
    expect(pingOn.ok).toBe(true)
    if (pingOn.ok) expect(pingOn.value).toMatchObject({ diagnostics: true })
    const recordOn = await rpc(
      'diagnostics.record',
      {
        events: [
          {
            event: 'page-attempt',
            requestId,
            stage: 'request-start',
            page: 1,
            title: 'Private Title',
            paperId: 'private-paper',
            path: 'C:/private/paper.pdf',
            text: 'private selection',
          },
          { event: 'vault-set', requestId, stage: 'complete' },
          { event: 'page-attempt', requestId: 'paper-id', stage: 'click' },
          { event: 'selection-attempt', requestId, stage: 'BAD STAGE' },
        ],
      },
      signal,
    )
    expect(recordOn).toEqual({ ok: true, value: { accepted: 1 } })
    const logged = eventsOf(enabledLines, 'page-attempt', requestId)
    expect(logged).toEqual([
      {
        ts: expect.any(String),
        event: 'page-attempt',
        requestId,
        stage: 'request-start',
        page: 1,
      },
    ])
    const serialized = JSON.stringify(enabledLines)
    for (const sensitive of ['Private Title', 'private-paper', 'C:/private', 'private selection']) {
      expect(serialized).not.toContain(sensitive)
    }
    expectOnlyAllowListedRecords(enabledLines)

    const tooMany = await rpc(
      'diagnostics.record',
      {
        events: Array.from({ length: 33 }, () => ({
          event: 'page-attempt',
          requestId,
          stage: 'request-start',
        })),
      },
      signal,
    )
    expect(tooMany.ok).toBe(false)
    if (!tooMany.ok) expect(tooMany.error.code).toBe('ERR_VALIDATION')
    expect(eventsOf(enabledLines, 'page-attempt', requestId)).toHaveLength(1)
  })

  it('accepts the page-reading click/extract/canvas/visible stages and keeps private fields out of Host logs', async () => {
    const lines: string[] = []
    configureDiagnostics(path.join(root, 'data'), {
      enabled: true,
      sink: (line) => lines.push(line),
    })
    const rpc = rpcFor(gatewayWith(undefined))
    const requestId = newDiagnosticRequestId()
    const stages = [
      { stage: 'click', elapsedMs: 0 },
      { stage: 'extract-start', elapsedMs: 4, page: 2, pageCount: 7, cacheHit: false },
      { stage: 'extract-end', elapsedMs: 19, durationMs: 15, page: 2, pageCount: 7, status: 'ok' },
      { stage: 'canvas-ready', elapsedMs: 42, durationMs: 23, page: 2, pageCount: 7 },
      {
        stage: 'first-visible',
        elapsedMs: 71,
        durationMs: 29,
        page: 2,
        pageCount: 7,
        blocks: 3,
        title: 'Private Reading Title',
        paperId: 'private-paper-reading',
        path: 'C:/private/reading.pdf',
        text: 'Private translated body',
        quote: 'Private quoted sentence',
        message: 'private failure text',
      },
    ]
    const recorded = await rpc(
      'diagnostics.record',
      { events: stages.map((stage) => ({ event: 'page-attempt', requestId, ...stage })) },
      signal,
    )
    expect(recorded).toEqual({ ok: true, value: { accepted: 5 } })
    expect(eventsOf(lines, 'page-attempt', requestId)).toEqual([
      expect.objectContaining({ stage: 'click', elapsedMs: 0 }),
      expect.objectContaining({
        stage: 'extract-start',
        elapsedMs: 4,
        page: 2,
        pageCount: 7,
        cacheHit: false,
      }),
      expect.objectContaining({
        stage: 'extract-end',
        elapsedMs: 19,
        durationMs: 15,
        page: 2,
        status: 'ok',
      }),
      expect.objectContaining({
        stage: 'canvas-ready',
        elapsedMs: 42,
        durationMs: 23,
        page: 2,
      }),
      expect.objectContaining({
        stage: 'first-visible',
        elapsedMs: 71,
        durationMs: 29,
        page: 2,
        blocks: 3,
      }),
    ])
    const serialized = JSON.stringify(lines)
    for (const sensitive of [
      'Private Reading Title',
      'private-paper-reading',
      'C:/private/reading.pdf',
      'Private translated body',
      'Private quoted sentence',
      'private failure text',
    ]) {
      expect(serialized).not.toContain(sensitive)
    }
    expectOnlyAllowListedRecords(lines)
    // Non-random ids, unknown events and malformed stage names are refused.
    const denied = await rpc(
      'diagnostics.record',
      {
        events: [
          { event: 'page-attempt', requestId: 'paper-id', stage: 'click' },
          { event: 'vault-set', requestId: newDiagnosticRequestId(), stage: 'click' },
          { event: 'page-attempt', requestId: newDiagnosticRequestId(), stage: 'BAD STAGE' },
        ],
      },
      signal,
    )
    expect(denied).toEqual({ ok: true, value: { accepted: 0 } })
  })
})

describe('E01 disabled diagnostics', () => {
  it('does not emit or alter page translation when both sides are off', async () => {
    seed(PAPER_ID, 'The method works. Additional paper source text.')
    const lines: string[] = []
    configureDiagnostics(path.join(root, 'data'), { sink: (line) => lines.push(line) })
    const model = fakeModel((call) =>
      call.kind === 'brief' ? BRIEF_JSON : inlineReply(call.user, () => '该方法有效。'),
    )
    const rpc = rpcFor(gatewayWith(model.service))
    const result = await rpc(
      'translate.attempt',
      attemptPayload([UNIT_A], newDiagnosticRequestId()),
      signal,
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      const value = result.value as InlineTranslationAttemptResult
      expect(value.units[0]?.zh).toBe('该方法有效。')
    }
    expect(lines).toEqual([])
  })
})

describe('T03 waiting diagnostic semantics', () => {
  it('records synthetic waiting phases as waiting stages and only the real result as complete', async () => {
    seed(PAPER_ID, 'The method works. Additional paper source text.')
    const lines = enableSink()
    const model = fakeModel((call) =>
      call.kind === 'brief' ? BRIEF_JSON : inlineReply(call.user, () => '该方法有效。'),
    )
    const rpc = rpcFor(gatewayWith(model.service))
    const requestId = newDiagnosticRequestId()
    const base = attemptPayload([UNIT_A], requestId, {
      acceptDeferredPartial: true,
      acceptWaitingPhases: true,
    })
    const cache = await rpc('translate.attempt', base, signal)
    expect(cache.ok).toBe(true)
    if (cache.ok) expect(cache.value).toMatchObject({ waitingPhase: 'cache', units: [] })
    const brief = await rpc(
      'translate.attempt',
      { ...base, acknowledgedWaitingPhase: 'cache' },
      signal,
    )
    expect(brief.ok).toBe(true)
    if (brief.ok) expect(brief.value).toMatchObject({ waitingPhase: 'brief', units: [] })
    const firstBatch = await rpc(
      'translate.attempt',
      { ...base, acknowledgedWaitingPhase: 'brief' },
      signal,
    )
    expect(firstBatch.ok).toBe(true)
    if (firstBatch.ok) {
      expect(firstBatch.value).toMatchObject({ waitingPhase: 'first-batch', units: [] })
    }
    const final = await rpc(
      'translate.attempt',
      { ...base, acknowledgedWaitingPhase: 'first-batch' },
      signal,
    )
    expect(final.ok).toBe(true)
    if (final.ok) {
      expect(final.value).toMatchObject({ briefStatus: 'ready', missingIds: [] })
      expect((final.value as InlineTranslationAttemptResult).units[0]?.zh).toBe('该方法有效。')
    }

    const events = eventsOf(lines, 'page-attempt', requestId)
    const waiting = events.filter((event) => event.stage === 'waiting')
    expect(waiting.map((event) => event.status)).toEqual(['cache', 'brief', 'first-batch'])
    expect(waiting.every((event) => event.durationMs === undefined)).toBe(true)
    expect(events.filter((event) => event.stage === 'brief').map((event) => event.status)).toEqual([
      'missing',
      'ready',
    ])
    const completed = events.filter((event) => event.stage === 'complete')
    expect(completed).toHaveLength(1)
    expect(completed[0]).toMatchObject({
      status: 'ok',
      blocks: 1,
      translatedBlocks: 1,
      missingBlocks: 0,
    })
    expect(
      events.some(
        (event) =>
          event.stage === 'complete' &&
          typeof event.status === 'string' &&
          event.status.startsWith('waiting-'),
      ),
    ).toBe(false)
    expectOnlyAllowListedRecords(lines)
  })
})
