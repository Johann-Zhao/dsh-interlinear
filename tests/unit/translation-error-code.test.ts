import { describe, expect, it } from 'vitest'
import { selectTranslationStatusError } from '../../src/shared/translate'

describe('T09b mirror status error code mapping', () => {
  it('keeps the error string and matching code from the winning translation error source', () => {
    expect(
      selectTranslationStatusError({
        error: '模型未配置',
        errorCode: 'ERR_MODEL_UNAVAILABLE',
      }),
    ).toEqual({ error: '模型未配置', errorCode: 'ERR_MODEL_UNAVAILABLE' })

    expect(
      selectTranslationStatusError({
        error: '旧稿重译失败',
        errorCode: 'ERR_MODEL_TIMEOUT',
        refreshError: '重译返回格式不合法',
        refreshErrorCode: 'ERR_MODEL_RESPONSE_INVALID',
        firstFailedMessage: '单块失败',
      }),
    ).toEqual({ error: '重译返回格式不合法', errorCode: 'ERR_MODEL_RESPONSE_INVALID' })
  })

  it('never attaches a code to an error from another source', () => {
    // Explicit extraction failures take precedence over translation errors and
    // have no structured translation code.
    expect(
      selectTranslationStatusError({
        extractError: '无法抽取右页',
        error: '翻译模型不可用',
        errorCode: 'ERR_MODEL_UNAVAILABLE',
        refreshError: '重译超时',
        refreshErrorCode: 'ERR_MODEL_TIMEOUT',
      }),
    ).toEqual({ error: '无法抽取右页' })

    // A refresh error without its own code must not borrow the current error's code.
    expect(
      selectTranslationStatusError({
        error: '当前错误',
        errorCode: 'ERR_MODEL_UNAVAILABLE',
        refreshError: '无代码重译错误',
      }),
    ).toEqual({ error: '无代码重译错误' })

    // Only a per-block failure message remains (after both translation errors
    // are absent): same legacy string, no code.
    expect(selectTranslationStatusError({ firstFailedMessage: '单块失败' })).toEqual({
      error: '单块失败',
    })
  })

  it('keeps legacy snapshots without errorCode working unchanged', () => {
    expect(selectTranslationStatusError({ error: '旧错误，无结构化码' })).toEqual({
      error: '旧错误，无结构化码',
    })
    expect(
      selectTranslationStatusError({
        refreshError: '旧的重译错误',
        error: '旧错误',
      }),
    ).toEqual({ error: '旧的重译错误' })
    expect(selectTranslationStatusError({})).toEqual({})
  })
})
