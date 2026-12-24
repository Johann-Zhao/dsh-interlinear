import { describe, expect, it } from 'vitest'
import { canSaveAssistantMessage, classifyChatPoll } from '../../src/client/chat-session'
import type { ChatJobStatus } from '../../src/shared/vault'

describe('chat poll outcomes', () => {
  it('keeps a non-terminal poll as streaming text', () => {
    expect(classifyChatPoll({ done: false, text: '部分' })).toEqual({
      kind: 'stream',
      text: '部分',
    })
  })

  it('treats done without an error as a failure when no complete answer exists', () => {
    expect(classifyChatPoll({ done: true, text: '半截' })).toMatchObject({ kind: 'failed' })
  })

  it('treats a terminal error as an error, never an answer', () => {
    expect(classifyChatPoll({ done: true, text: '半截', error: '超时' })).toEqual({
      kind: 'failed',
      message: '超时',
    })
  })

  it('returns completed only with a terminal answer', () => {
    const status: ChatJobStatus = {
      done: true,
      text: '完整回答',
      answer: {
        answer: '完整回答',
        citations: [],
        contextChars: 1,
        keywords: [],
        context: {
          totalPages: 1,
          includedPages: [1],
          omittedPages: [],
          sentChars: 1,
          totalChars: 1,
          estimatedTokens: 1,
          truncated: false,
        },
        mode: 'explain',
      },
    }
    expect(classifyChatPoll(status).kind).toBe('completed')
  })
})

describe('AI excerpt eligibility', () => {
  it('requires a completed assistant answer for the current paper', () => {
    const base = { role: 'assistant' as const, content: '完整回答' }
    expect(canSaveAssistantMessage({ ...base, status: 'completed' }, 'A', 'A')).toBe(true)
    expect(canSaveAssistantMessage({ ...base, status: 'streaming' }, 'A', 'A')).toBe(false)
    expect(canSaveAssistantMessage({ ...base, status: 'failed' }, 'A', 'A')).toBe(false)
    expect(canSaveAssistantMessage({ ...base, status: 'completed' }, 'B', 'A')).toBe(false)
    expect(canSaveAssistantMessage({ ...base, status: 'completed', content: '  ' }, 'A', 'A')).toBe(
      false,
    )
  })
})
