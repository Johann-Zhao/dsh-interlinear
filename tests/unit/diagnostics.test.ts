import { afterEach, describe, expect, it } from 'vitest'
import {
  configureDiagnostics,
  diag,
  diagnosticsEnabled,
  diagnosticsPath,
  emittedDiagnostics,
  MAX_DIAGNOSTIC_EVENTS,
} from '../../src/host/diagnostics'
import { newDiagnosticRequestId, sanitizeDiagnosticFields } from '../../src/shared/diagnostics'

const DATA_ROOT = 'C:/nonexistent-research-desk-test'

afterEach(() => {
  delete process.env.RESEARCH_DESK_DIAGNOSTICS
  configureDiagnostics(DATA_ROOT)
})

describe('opt-in host diagnostics', () => {
  it('is silent and creates no path by default', () => {
    delete process.env.RESEARCH_DESK_DIAGNOSTICS
    configureDiagnostics(DATA_ROOT)
    expect(diagnosticsEnabled()).toBe(false)
    const lines: string[] = []
    configureDiagnostics(DATA_ROOT, { sink: (line) => lines.push(line) })
    diag('stage', { chars: 10 })
    expect(lines).toEqual([])
    expect(diagnosticsPath()).toBeUndefined()
  })

  it('enables only with RESEARCH_DESK_DIAGNOSTICS=1 or an explicit test sink', () => {
    const lines: string[] = []
    configureDiagnostics(DATA_ROOT, { sink: (line) => lines.push(line) })
    process.env.RESEARCH_DESK_DIAGNOSTICS = '1'
    configureDiagnostics(DATA_ROOT, { sink: (line) => lines.push(line) })
    expect(diagnosticsEnabled()).toBe(true)
    expect(diagnosticsPath()).toContain('host-diag.log')
    expect(diagnosticsPath()).toContain('.cache')
    diag('env-stage', { chars: 2 })
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({ event: 'env-stage', chars: 2 })
  })

  it('records only allow-listed scalar fields when explicitly enabled', () => {
    const lines: string[] = []
    configureDiagnostics(DATA_ROOT, {
      enabled: true,
      sink: (line) => lines.push(line),
    })
    diag('translation-stage', {
      chars: 42,
      pageCount: 3,
      id: 'private-paper',
      paperId: 'private-paper',
      path: 'C:/Users/private/paper.pdf',
      message: 'private answer text',
    })
    expect(lines).toHaveLength(1)
    const record = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>
    expect(record).toMatchObject({ event: 'translation-stage', chars: 42, pageCount: 3 })
    expect(JSON.stringify(record)).not.toContain('private')
    expect(record.id).toBeUndefined()
    expect(record.path).toBeUndefined()
  })

  it('keeps only bounded request ids, stage names, statuses, counts and booleans', () => {
    const lines: string[] = []
    configureDiagnostics(DATA_ROOT, { enabled: true, sink: (line) => lines.push(line) })
    const requestId = newDiagnosticRequestId()
    diag('page-attempt', {
      requestId,
      stage: 'first-delta',
      status: 'ok',
      errorCode: 'ERR_MODEL_TIMEOUT',
      attempt: 1.4,
      batch: 2,
      blocks: 6,
      cachedBlocks: 0,
      missingBlocks: 6,
      rejectedBlocks: 1,
      translatedBlocks: 5,
      failedBlocks: 1,
      chars: 123,
      durationMs: 45.6,
      elapsedMs: 89,
      page: 3,
      cacheHit: false,
      title: 'Secret Title',
      paperId: 'secret-id',
      path: 'C:/secret/paper.pdf',
      text: 'selection content',
      prompt: 'prompt content',
      answer: 'answer content',
      message: 'private error',
      // Malformed values are dropped even for allow-listed keys.
      source: 'bad source with spaces and path C:/x',
      version: '1.0.0\nleak',
      errorCode2: 'ERR_NOPE',
    })
    diag('page-attempt', {
      requestId: 'not-a-random-uuid-but-a-paper-id',
      stage: 'BAD STAGE',
      status: '中文状态',
      errorCode: 'error: private answer',
      blocks: Number.NaN,
      chars: -5,
      cacheHit: 'true',
    })
    expect(lines).toHaveLength(2)
    const first = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>
    expect(first).toMatchObject({
      event: 'page-attempt',
      requestId,
      stage: 'first-delta',
      status: 'ok',
      errorCode: 'ERR_MODEL_TIMEOUT',
      attempt: 1,
      batch: 2,
      blocks: 6,
      cachedBlocks: 0,
      missingBlocks: 6,
      rejectedBlocks: 1,
      translatedBlocks: 5,
      failedBlocks: 1,
      chars: 123,
      durationMs: 46,
      elapsedMs: 89,
      page: 3,
      cacheHit: false,
    })
    expect(Object.keys(first).sort()).toEqual(
      [
        'ts',
        'event',
        'requestId',
        'stage',
        'status',
        'errorCode',
        'attempt',
        'batch',
        'blocks',
        'cachedBlocks',
        'missingBlocks',
        'rejectedBlocks',
        'translatedBlocks',
        'failedBlocks',
        'chars',
        'durationMs',
        'elapsedMs',
        'page',
        'cacheHit',
      ].sort(),
    )
    const { ts: _ts1, event: _event1, ...fields } = first
    expect(sanitizeDiagnosticFields(first)).toEqual(fields)
    const serialized = JSON.stringify(lines)
    for (const sensitive of [
      'Secret Title',
      'secret-id',
      'C:/secret',
      'selection content',
      'prompt content',
      'answer content',
      'private error',
      'not-a-random-uuid',
      '中文状态',
      'BAD STAGE',
    ]) {
      expect(serialized).not.toContain(sensitive)
    }
    const second = JSON.parse(lines[1] ?? '{}') as Record<string, unknown>
    expect(second).toEqual({
      ts: expect.any(String),
      event: 'page-attempt',
    })
  })

  it('bounds total events and bytes per configuration and swallows sink errors', () => {
    const lines: string[] = []
    configureDiagnostics(DATA_ROOT, { enabled: true, sink: (line) => lines.push(line) })
    for (let index = 0; index < MAX_DIAGNOSTIC_EVENTS + 500; index += 1) {
      diag('page-attempt', { stage: 'queue', requestId: newDiagnosticRequestId(), chars: index })
    }
    expect(lines.length).toBeLessThanOrEqual(MAX_DIAGNOSTIC_EVENTS)
    expect(emittedDiagnostics()).toBe(lines.length)
    expect(lines.reduce((sum, line) => sum + line.length + 1, 0)).toBeLessThanOrEqual(1_000_000)
    // A fresh configuration resets the budget.
    configureDiagnostics(DATA_ROOT, {
      enabled: true,
      sink: () => {
        throw new Error('sink failure')
      },
    })
    expect(() => diag('page-attempt', { stage: 'request' })).not.toThrow()
    expect(emittedDiagnostics()).toBe(1)
  })
})
