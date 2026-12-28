/**
 * R04 test-only render probe. The closure is a no-op unless a browser test
 * installs `window.__RD_CHAT_RENDER_PROBE__ = { renders: [] }`; production
 * behavior and UI never depend on it.
 */
export interface ChatRenderProbeEvent {
  component: 'composer' | 'chat-list' | 'message' | 'markdown'
  messageId?: string
  chars?: number
  at: number
}

interface ChatPerfWindow {
  __RD_CHAT_RENDER_PROBE__?: { renders: ChatRenderProbeEvent[] }
}

export function reportChatRender(
  component: ChatRenderProbeEvent['component'],
  details?: { messageId?: string; chars?: number },
): void {
  const probe = (globalThis as unknown as ChatPerfWindow).__RD_CHAT_RENDER_PROBE__
  if (probe === undefined) return
  const event: ChatRenderProbeEvent = { component, at: performance.now() }
  if (details?.messageId !== undefined) event.messageId = details.messageId
  if (details?.chars !== undefined) event.chars = details.chars
  probe.renders.push(event)
}
