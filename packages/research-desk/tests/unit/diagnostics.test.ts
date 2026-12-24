import { describe, expect, it } from 'vitest'
import { configureDiagnostics, diag, diagnosticsPath } from '../../src/host/diagnostics'

describe('opt-in host diagnostics', () => {
  it('is silent and creates no path by default', () => {
    delete process.env.RESEARCH_DESK_DIAGNOSTICS
    configureDiagnostics('C:/nonexistent-research-desk-test')
    const lines: string[] = []
    configureDiagnostics('C:/nonexistent-research-desk-test', { sink: (line) => lines.push(line) })
    diag('stage', { chars: 10 })
    expect(lines).toEqual([])
    expect(diagnosticsPath()).toBeUndefined()
  })

  it('records only allow-listed scalar fields when explicitly enabled', () => {
    const lines: string[] = []
    configureDiagnostics('C:/nonexistent-research-desk-test', {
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
    configureDiagnostics('C:/nonexistent-research-desk-test')
  })
})
