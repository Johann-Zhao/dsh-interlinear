import { describe, expect, it, vi } from 'vitest'
import { PageTranslationSession } from '../../src/client/bilingual/page-session'
import {
  CLIENT_DIAGNOSTIC_EVENT_LIMIT,
  CLIENT_DIAGNOSTIC_REQUEST_LIMIT,
  type ClientDiagnosticEvent,
  createClientDiagnostics,
  PageAttemptTracker,
} from '../../src/client/client-diagnostics'
import { newDiagnosticRequestId } from '../../src/shared/diagnostics'
import type {
  InlineSourceUnit,
  InlineTranslationRepairResult,
  InlineTranslationResult,
} from '../../src/shared/translate'

const unit = (id: string): InlineSourceUnit => ({ id, text: `source ${id}`, kind: 'body' })
const resultFor = (units: readonly InlineSourceUnit[]): InlineTranslationResult => ({
  page: 1,
  units: units.map((item) => ({ ...item, zh: `译文 ${item.id}` })),
  missingIds: [],
  cached: false,
})

describe('client diagnostics reporter', () => {
  it('is silent and does no work until enabled', () => {
    const send = vi.fn()
    const reporter = createClientDiagnostics({ send })
    expect(reporter.isEnabled).toBe(false)
    expect(
      reporter.report('page-attempt', {
        requestId: newDiagnosticRequestId(),
        stage: 'request-start',
      }),
    ).toBe(false)
    expect(reporter.report('selection-attempt', { requestId: 'private-id', stage: 'click' })).toBe(
      false,
    )
    expect(send).not.toHaveBeenCalled()
  })

  it('sanitizes allow-listed fields only and drops invalid ids, stages and events', () => {
    const sent: ClientDiagnosticEvent[] = []
    const reporter = createClientDiagnostics({
      enabled: true,
      send: (event) => {
        sent.push(event)
      },
    })
    const requestId = newDiagnosticRequestId()
    expect(
      reporter.report('page-attempt', {
        requestId,
        stage: 'first-paint',
        page: 2,
        blocks: 3,
        elapsedMs: 12.4,
        title: 'Private Paper Title',
        paperId: 'private-paper-id',
        path: 'C:/private/paper.pdf',
        text: 'private paragraph',
        message: 'private error',
      }),
    ).toBe(true)
    expect(sent).toEqual([
      {
        event: 'page-attempt',
        requestId,
        stage: 'first-paint',
        page: 2,
        blocks: 3,
        elapsedMs: 12,
      },
    ])
    expect(JSON.stringify(sent)).not.toContain('private')
    expect(sent[0]).not.toHaveProperty('title')
    expect(sent[0]).not.toHaveProperty('paperId')
    expect(sent[0]).not.toHaveProperty('path')

    // Unknown event names, invalid request ids and non-shared events never send.
    expect(
      reporter.report('vault-set', { requestId: newDiagnosticRequestId(), stage: 'complete' }),
    ).toBe(false)
    expect(reporter.report('lookup-attempt', { requestId, stage: 'complete' })).toBe(false)
    expect(reporter.report('page-attempt', { requestId: 'paper-id', stage: 'request-start' })).toBe(
      false,
    )
    expect(reporter.report('page-attempt', { requestId, stage: 'BAD STAGE' })).toBe(false)
    expect(sent).toHaveLength(1)
  })

  it('swallows send errors and never lets a reporter failure break work', async () => {
    const throwing = createClientDiagnostics({
      enabled: true,
      send: () => {
        throw new Error('transport failed')
      },
    })
    expect(
      throwing.report('page-attempt', {
        requestId: newDiagnosticRequestId(),
        stage: 'request-start',
      }),
    ).toBe(true)
    const rejecting = createClientDiagnostics({
      enabled: true,
      send: async () => {
        throw new Error('transport rejected')
      },
    })
    expect(
      rejecting.report('page-attempt', {
        requestId: newDiagnosticRequestId(),
        stage: 'request-start',
      }),
    ).toBe(true)
    await Promise.resolve()
  })

  it('bounds events per request id and per page load', () => {
    const sent: ClientDiagnosticEvent[] = []
    const reporter = createClientDiagnostics({
      enabled: true,
      send: (event) => {
        sent.push(event)
      },
    })
    const first = newDiagnosticRequestId()
    for (let index = 0; index < CLIENT_DIAGNOSTIC_REQUEST_LIMIT + 10; index += 1) {
      reporter.report('page-attempt', { requestId: first, stage: 'queue-start', batch: index + 1 })
    }
    expect(sent).toHaveLength(CLIENT_DIAGNOSTIC_REQUEST_LIMIT)
    reporter.report('page-attempt', { requestId: newDiagnosticRequestId(), stage: 'request-start' })
    expect(sent).toHaveLength(CLIENT_DIAGNOSTIC_REQUEST_LIMIT + 1)

    const flood = createClientDiagnostics({
      enabled: true,
      send: (event) => {
        sent.push(event)
      },
    })
    sent.length = 0
    for (let index = 0; index < CLIENT_DIAGNOSTIC_EVENT_LIMIT + 100; index += 1) {
      flood.report('selection-attempt', {
        requestId: newDiagnosticRequestId(),
        stage: 'click',
        chars: index,
      })
    }
    expect(sent).toHaveLength(CLIENT_DIAGNOSTIC_EVENT_LIMIT)
    expect(flood.report('selection-attempt', { requestId: first, stage: 'click' })).toBe(false)
  })
})

describe('page session request correlation ids', () => {
  it('uses one id per attempt, rotates on refresh/retry and reuses it for repair', async () => {
    const ids = [
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
      '33333333-3333-4333-8333-333333333333',
    ]
    let next = 0
    const session = new PageTranslationSession('paper', 1, {
      createRequestId: () => ids[next++] ?? newDiagnosticRequestId(),
    })
    const requestIds: string[] = []
    const repairIds: string[] = []
    let needsRepair = true
    session.configure(
      async (batch, options) => {
        requestIds.push(options.requestId)
        if (needsRepair) {
          return {
            page: 1,
            units: [],
            missingIds: batch.map((item) => item.id),
            rejected: batch.map((item) => ({
              id: item.id,
              issues: [{ code: 'missing_output', message: '缺少译文' }],
              attempts: 1,
            })),
            repairToken: 'repair-token-1',
            cached: false,
          }
        }
        return resultFor(batch)
      },
      async (_request, options): Promise<InlineTranslationRepairResult> => {
        repairIds.push(options.requestId)
        return {
          page: 1,
          units: [{ ...unit('a'), zh: '返修译文' }],
          missingIds: [],
          rejected: [],
          cached: false,
        }
      },
    )
    session.setUnits([unit('a')])
    session.setActive(true)
    await session.idle()
    expect(requestIds).toEqual([ids[0]])
    expect(repairIds).toEqual([ids[0]])
    expect(session.getSnapshot().attemptId).toBe(ids[0])
    expect(session.getSnapshot().phase).toBe('complete')

    needsRepair = false
    session.refresh()
    await session.idle()
    expect(requestIds).toEqual([ids[0], ids[1]])
    expect(session.getSnapshot().attemptId).toBe(ids[1])

    session.retry()
    expect(session.getSnapshot().attemptId).toBe(ids[2])
    await session.idle()
  })
})

describe('E01 page attempt stage tracker', () => {
  it('creates no request id, clock read or send while diagnostics are off', () => {
    const createRequestId = vi.fn(() => newDiagnosticRequestId())
    const now = vi.fn(() => 100)
    const send = vi.fn()
    const diagnostics = createClientDiagnostics({ send })
    const tracker = new PageAttemptTracker(diagnostics, { createRequestId, now })
    expect(tracker.begin()).toBeUndefined()
    expect(createRequestId).not.toHaveBeenCalled()
    expect(now).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    expect(diagnostics.reset).toBeTypeOf('function')
  })

  it('reports click → extract → canvas-ready → first-visible under one request id with elapsed/duration timing', () => {
    const sent: ClientDiagnosticEvent[] = []
    const diagnostics = createClientDiagnostics({
      enabled: true,
      send: (event) => {
        sent.push(event)
      },
    })
    let clock = 1000
    const tracker = new PageAttemptTracker(diagnostics, {
      now: () => clock,
      createRequestId: () => '11111111-1111-4111-8111-111111111111',
    })
    const attempt = tracker.begin()
    expect(attempt?.requestId).toBe('11111111-1111-4111-8111-111111111111')
    expect(sent).toEqual([
      {
        event: 'page-attempt',
        requestId: '11111111-1111-4111-8111-111111111111',
        stage: 'click',
        elapsedMs: 0,
      },
    ])
    clock += 5
    attempt?.setPage(2, 10)
    expect(sent).toHaveLength(1)
    // first-visible before canvas-ready is ignored, never fabricated.
    attempt?.firstVisible(2, { blocks: 3 })
    expect(sent).toHaveLength(1)
    attempt?.extractStart(2, { cacheHit: false })
    expect(sent.at(-1)).toEqual({
      event: 'page-attempt',
      requestId: attempt?.requestId,
      stage: 'extract-start',
      elapsedMs: 5,
      page: 2,
      pageCount: 10,
      cacheHit: false,
    })
    clock += 30
    attempt?.extractEnd(2, { status: 'ok' })
    expect(sent.at(-1)).toEqual({
      event: 'page-attempt',
      requestId: attempt?.requestId,
      stage: 'extract-end',
      elapsedMs: 35,
      durationMs: 30,
      page: 2,
      pageCount: 10,
      status: 'ok',
      cacheHit: false,
    })
    clock += 20
    attempt?.canvasReady(2)
    expect(sent.at(-1)).toEqual({
      event: 'page-attempt',
      requestId: attempt?.requestId,
      stage: 'canvas-ready',
      elapsedMs: 55,
      durationMs: 20,
      page: 2,
      pageCount: 10,
    })
    // Repeated canvas/extract notifications do not duplicate milestones.
    attempt?.canvasReady(2)
    attempt?.extractStart(2)
    expect(sent).toHaveLength(4)
    clock += 25
    attempt?.firstVisible(2, { blocks: 3 })
    expect(sent.at(-1)).toEqual({
      event: 'page-attempt',
      requestId: attempt?.requestId,
      stage: 'first-visible',
      elapsedMs: 80,
      durationMs: 25,
      page: 2,
      pageCount: 10,
      blocks: 3,
    })
    attempt?.firstVisible(2, { blocks: 99 })
    expect(sent).toHaveLength(5)
    expect(sent.map((event) => event.stage)).toEqual([
      'click',
      'extract-start',
      'extract-end',
      'canvas-ready',
      'first-visible',
    ])
  })

  it('drops stale/superseded/cancelled/delayed attempt stages and stops after disable', () => {
    const sent: ClientDiagnosticEvent[] = []
    const diagnostics = createClientDiagnostics({
      enabled: true,
      send: (event) => {
        sent.push(event)
      },
    })
    let clock = 10
    let next = 0
    const ids = [
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
      '33333333-3333-4333-8333-333333333333',
    ]
    const tracker = new PageAttemptTracker(diagnostics, {
      now: () => clock++,
      createRequestId: () => ids[next++] ?? newDiagnosticRequestId(),
    })
    const first = tracker.begin({ page: 1, pageCount: 2 })
    expect(first?.requestId).toBe(ids[0])
    first?.extractStart(1)
    // A different page can never satisfy this attempt.
    first?.extractEnd(2)
    first?.canvasReady(2)
    expect(sent.filter((event) => event.requestId === ids[0])).toHaveLength(2)
    const second = tracker.begin({ page: 1, pageCount: 2 })
    expect(second?.requestId).toBe(ids[1])
    // Superseded handle can no longer emit.
    first?.extractEnd(1)
    first?.canvasReady(1)
    first?.firstVisible(1)
    expect(sent.filter((event) => event.requestId === ids[0])).toHaveLength(2)
    second?.extractStart(1)
    second?.extractEnd(1)
    second?.canvasReady(1)
    diagnostics.setEnabled(false)
    second?.firstVisible(1)
    expect(sent.filter((event) => event.requestId === ids[1]).map((event) => event.stage)).toEqual([
      'click',
      'extract-start',
      'extract-end',
      'canvas-ready',
    ])
    diagnostics.setEnabled(true)
    const third = tracker.begin({ page: 2, pageCount: 3 })
    expect(third?.requestId).toBe(ids[2])
    tracker.cancel()
    third?.extractStart(2)
    expect(sent.filter((event) => event.requestId === ids[2]).map((event) => event.stage)).toEqual([
      'click',
    ])
    // Turning diagnostics off prevents even constructing a new request id.
    diagnostics.setEnabled(false)
    const before = next
    const beforeNow = clock
    expect(tracker.begin()).toBeUndefined()
    expect(next).toBe(before)
    expect(clock).toBe(beforeNow)
  })

  it('keeps only allow-listed stage/field data when wired to the shared sanitizer', () => {
    const sent: ClientDiagnosticEvent[] = []
    const diagnostics = createClientDiagnostics({
      enabled: true,
      send: (event) => {
        sent.push(event)
      },
    })
    const tracker = new PageAttemptTracker(diagnostics, {
      now: () => 50,
      createRequestId: () => newDiagnosticRequestId(),
    })
    const attempt = tracker.begin({ page: 2, pageCount: 9 })
    attempt?.extractStart(2, { cacheHit: true })
    attempt?.extractEnd(2, { status: 'ok', cacheHit: true })
    attempt?.canvasReady(2)
    attempt?.firstVisible(2, { blocks: 11 })
    const serialized = JSON.stringify(sent)
    expect(sent.every((event) => event.event === 'page-attempt')).toBe(true)
    expect(sent.map((event) => event.stage)).toEqual([
      'click',
      'extract-start',
      'extract-end',
      'canvas-ready',
      'first-visible',
    ])
    expect(sent.find((event) => event.stage === 'extract-end')).toMatchObject({
      cacheHit: true,
      status: 'ok',
    })
    expect(sent.find((event) => event.stage === 'first-visible')).toMatchObject({ blocks: 11 })
    for (const forbidden of ['title', 'paperId', 'path', 'text', 'quote', 'message']) {
      expect(serialized).not.toContain(`"${forbidden}"`)
    }
  })
})
