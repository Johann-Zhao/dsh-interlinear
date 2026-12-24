import { describe, expect, it, vi } from 'vitest'
import { PageTranslationSession } from '../../src/client/bilingual/page-session'
import {
  CLIENT_DIAGNOSTIC_EVENT_LIMIT,
  CLIENT_DIAGNOSTIC_REQUEST_LIMIT,
  type ClientDiagnosticEvent,
  createClientDiagnostics,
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
