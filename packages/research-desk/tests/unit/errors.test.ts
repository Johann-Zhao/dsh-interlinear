import { describe, expect, it } from 'vitest'
import { appError, ERROR_CODES, isAppError, toFailure } from '../../src/shared/errors'

describe('errors', () => {
  it('covers every error code with a hint', () => {
    for (const code of ERROR_CODES) {
      const error = appError(code, 'test')
      expect(error.code).toBe(code)
      expect(error.hint.length).toBeGreaterThan(0)
    }
  })

  it('keeps a custom hint', () => {
    const error = appError('ERR_NOT_FOUND', 'missing', '去看看别的')
    expect(error.hint).toBe('去看看别的')
  })

  it('normalizes AppError into the RPC failure envelope', () => {
    const failure = toFailure(appError('ERR_DUPLICATE', '已经存在'))
    expect(failure.ok).toBe(false)
    expect(failure.error.code).toBe('ERR_DUPLICATE')
    expect(failure.error.details.hint).toBeTypeOf('string')
  })

  it('normalizes unknown errors into ERR_INTERNAL', () => {
    const failure = toFailure(new Error('boom'))
    expect(failure.ok).toBe(false)
    expect(failure.error.code).toBe('ERR_INTERNAL')
    expect(failure.error.message).toBe('boom')
  })

  it('recognizes AppError shapes', () => {
    expect(isAppError({ code: 'ERR_NOT_FOUND', message: 'x', hint: 'y' })).toBe(true)
    expect(isAppError({ code: 'ERR_NOT_FOUND' })).toBe(false)
    expect(isAppError(null)).toBe(false)
  })
})
