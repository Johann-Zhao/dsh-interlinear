import type { ChatJobStatus } from '../shared/vault.js'

export type AssistantMessageStatus = 'streaming' | 'completed' | 'failed' | 'cancelled'

export type ChatPollOutcome =
  | { kind: 'stream'; text: string }
  | { kind: 'completed'; answer: NonNullable<ChatJobStatus['answer']> }
  | { kind: 'failed'; message: string }

/**
 * Only a terminal status carrying a complete answer may produce a saveable
 * message. A fulfilled poll with neither answer nor error is a failure, not
 * a successful empty response.
 */
export function classifyChatPoll(status: ChatJobStatus): ChatPollOutcome {
  if (!status.done) return { kind: 'stream', text: status.text }
  if (status.error !== undefined) return { kind: 'failed', message: status.error }
  if (status.answer === undefined) {
    return { kind: 'failed', message: '问答已结束，但没有返回完整回答，请重试。' }
  }
  return { kind: 'completed', answer: status.answer }
}

export function canSaveAssistantMessage(
  message: { role: 'user' | 'assistant'; status?: AssistantMessageStatus; content: string },
  currentPaperId: string,
  messagePaperId: string,
): boolean {
  return (
    message.role === 'assistant' &&
    message.status === 'completed' &&
    messagePaperId === currentPaperId &&
    message.content.trim().length > 0
  )
}
