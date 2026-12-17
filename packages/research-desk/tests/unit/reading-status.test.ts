import { describe, expect, it } from 'vitest'
import { effectiveReadingStatus } from '../../src/shared/vault'

describe('effectiveReadingStatus', () => {
  it('treats a paper with real reading progress as 在读 even if old metadata still says 待读', () => {
    expect(effectiveReadingStatus('待读', 2)).toBe('在读')
    expect(effectiveReadingStatus('待读', 14)).toBe('在读')
    expect(effectiveReadingStatus(undefined, 3)).toBe('在读')
  })

  it('keeps unopened / first-page papers as 待读', () => {
    expect(effectiveReadingStatus('待读', undefined)).toBe('待读')
    expect(effectiveReadingStatus('待读', 1)).toBe('待读')
    expect(effectiveReadingStatus('unknown', 0)).toBe('待读')
    expect(effectiveReadingStatus(undefined, Number.NaN)).toBe('待读')
  })

  it('preserves explicit 在读 and 已读 decisions', () => {
    expect(effectiveReadingStatus('在读', 1)).toBe('在读')
    expect(effectiveReadingStatus('已读', 1)).toBe('已读')
    expect(effectiveReadingStatus('已读', 6)).toBe('已读')
  })
})
