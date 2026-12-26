import * as React from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { ChatMode, EvidenceCitation } from '../shared/vault.js'
import { buildCitationView, formatCitationCounts } from './chat-evidence.js'
import { reportChatRender } from './chat-perf.js'
import { type AssistantMessageStatus, canSaveAssistantMessage } from './chat-session.js'

export interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
  citations?: EvidenceCitation[]
  mode?: ChatMode
  messageId?: string
  status?: AssistantMessageStatus
  error?: string
  paperId?: string
}

export interface ChatMessageColors {
  fg: string
  muted: string
  border: string
}

export interface ChatMessageListProps {
  messages: ChatMessage[]
  /** Sentence shown only while the conversation is empty. */
  emptyText: string | undefined
  activePaperId: string
  colors: ChatMessageColors
  onJumpCitation: (citation: EvidenceCitation) => void
  onJumpUnverifiedPage: (page: number) => void
  onSaveExcerpt: (message: ChatMessage, question: string) => void
}

interface ChatMessageItemProps extends Omit<ChatMessageListProps, 'messages' | 'emptyText'> {
  message: ChatMessage
  questionBefore: string | undefined
}

const h = React.createElement
/** Stable plugin list: a fresh array here would defeat Markdown memoization. */
const REMARK_PLUGINS = [remarkGfm]

const ChatMarkdown = React.memo(function ChatMarkdown(props: {
  messageId: string | undefined
  content: string
}): React.ReactElement {
  reportChatRender('markdown', { messageId: props.messageId, chars: props.content.length })
  return h(
    'div',
    { className: 'rd-chat-md' },
    h(ReactMarkdown, { remarkPlugins: REMARK_PLUGINS }, props.content),
  )
})

/**
 * R04: a single memoized message. Its `message` object reference only changes
 * for the message that a poll updates, so streaming one answer never
 * re-renders or re-parses the other Markdown answers.
 */
const ChatMessageItem = React.memo(function ChatMessageItem(
  props: ChatMessageItemProps,
): React.ReactElement {
  const { message, questionBefore, activePaperId, colors } = props
  reportChatRender('message', { messageId: message.messageId })
  const isAssistant = message.role === 'assistant'
  const canSaveExcerpt = canSaveAssistantMessage(
    message,
    activePaperId,
    message.paperId ?? activePaperId,
  )
  const citations = message.citations ?? []
  // Streaming placeholder (content === '') and error replies show no evidence area.
  const showEvidence =
    isAssistant &&
    message.mode !== 'explain' &&
    message.content.trim().length > 0 &&
    citations.length > 0
  const citationViews = showEvidence ? citations.map((citation) => buildCitationView(citation)) : []
  return h(
    'div',
    {
      style: {
        alignSelf: isAssistant ? 'flex-start' : 'flex-end',
        maxWidth: '92%',
        whiteSpace: isAssistant ? 'normal' : 'pre-wrap',
        lineHeight: 1.7,
        padding: '8px 10px',
        borderRadius: 10,
        background: isAssistant ? '#f5f5f5' : 'rgba(0,90,255,0.10)',
      },
    },
    isAssistant
      ? h(
          React.Fragment,
          null,
          message.mode === undefined
            ? null
            : h(
                'div',
                {
                  'data-rd-answer-mode': message.mode,
                  style: {
                    fontSize: 11,
                    color: colors.muted,
                    marginBottom: 4,
                    letterSpacing: '0.02em',
                  },
                },
                message.mode === 'explain' ? '讲解 · 用自己的话帮你理解' : '原文依据 · 逐字定位',
              ),
          h(ChatMarkdown, {
            messageId: message.messageId,
            content: message.content,
          }),
          message.error !== undefined
            ? h(
                'div',
                {
                  role: 'alert',
                  'data-rd-chat-error': message.status ?? 'failed',
                  style: {
                    marginTop: 4,
                    color: '#b42318',
                    fontSize: 12,
                  },
                },
                message.error,
              )
            : null,
          canSaveExcerpt
            ? h(
                'button',
                {
                  type: 'button',
                  'data-rd-save-excerpt': message.messageId,
                  onClick: () => {
                    props.onSaveExcerpt(message, questionBefore ?? '')
                  },
                  style: {
                    marginTop: 6,
                    padding: '2px 8px',
                    borderRadius: 6,
                    border: `1px solid ${colors.border}`,
                    background: 'transparent',
                    color: colors.muted,
                    cursor: 'pointer',
                    fontSize: 11,
                  },
                },
                '保存这条回答到 AI 摘录',
              )
            : null,
        )
      : message.content,
    showEvidence
      ? h(
          'div',
          {
            'data-rd-citations': '1',
            style: {
              marginTop: 8,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'flex-start',
              gap: 6,
              maxWidth: '100%',
            },
          },
          h(
            'div',
            { style: { fontSize: 11, color: colors.muted } },
            formatCitationCounts(citations),
          ),
          ...citationViews.map((view, citationIndex) => {
            const citation = view.citation
            const key = `${citation.id ?? 'cite'}-${citationIndex}`
            if (view.kind === 'verified') {
              return h(
                'button',
                {
                  key,
                  type: 'button',
                  onClick: () => {
                    props.onJumpCitation(citation)
                  },
                  title: view.highlightable
                    ? `跳到第 ${view.page} 页并高亮原文`
                    : `跳到第 ${view.page} 页`,
                  style: {
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'flex-start',
                    gap: 2,
                    maxWidth: '100%',
                    boxSizing: 'border-box',
                    textAlign: 'left',
                    whiteSpace: 'normal',
                    wordBreak: 'break-word',
                    padding: '4px 9px',
                    borderRadius: 6,
                    border: '1px solid rgba(26,127,55,0.35)',
                    background: 'rgba(26,127,55,0.07)',
                    color: '#1a7f37',
                    cursor: 'pointer',
                    fontSize: 11,
                    fontFamily: 'inherit',
                    lineHeight: 1.6,
                  },
                },
                h('span', { style: { fontWeight: 600 } }, view.badgeText),
                view.relocatedNote === undefined
                  ? null
                  : h(
                      'span',
                      { style: { color: '#1a7f37', fontWeight: 400 } },
                      `模型标注为第 ${citation.claimedPage} 页，${view.relocatedNote}`,
                    ),
                view.evidenceText.length === 0
                  ? null
                  : h(
                      'span',
                      { style: { color: colors.fg, fontWeight: 400 } },
                      `原文：“${view.evidenceText}”`,
                    ),
              )
            }
            const claimedPage = view.page
            const pageLabel = view.pageLabel
            return h(
              'div',
              {
                key,
                style: {
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'flex-start',
                  gap: 2,
                  maxWidth: '100%',
                  boxSizing: 'border-box',
                  whiteSpace: 'normal',
                  wordBreak: 'break-word',
                  padding: '4px 9px',
                  borderRadius: 6,
                  border: '1px solid rgba(180,83,9,0.40)',
                  background: 'rgba(180,83,9,0.07)',
                  color: '#9a4a00',
                  fontSize: 11,
                  lineHeight: 1.6,
                },
              },
              h('span', { style: { fontWeight: 600 } }, view.badgeText),
              h('span', null, view.reasonText),
              view.quoteText === undefined
                ? null
                : h(
                    'span',
                    { style: { color: colors.muted, fontWeight: 400 } },
                    `模型声称的原文：“${view.quoteText}”`,
                  ),
              claimedPage === undefined || pageLabel === undefined
                ? null
                : h(
                    'button',
                    {
                      type: 'button',
                      title: '仅按模型标注跳转，该引文未在原文定位',
                      onClick: () => {
                        if (claimedPage !== undefined) props.onJumpUnverifiedPage(claimedPage)
                      },
                      style: {
                        border: 'none',
                        background: 'transparent',
                        padding: 0,
                        color: '#9a4a00',
                        textDecoration: 'underline',
                        cursor: 'pointer',
                        fontSize: 11,
                        fontFamily: 'inherit',
                      },
                    },
                    pageLabel,
                  ),
            )
          }),
        )
      : null,
  )
})

/**
 * R04: the conversation list is memoized separately from the chat dock so
 * unrelated Workbench state (search, notes, selection, streaming status) does
 * not reach the Markdown answers unless their own message objects change.
 */
export const ChatMessageList = React.memo(function ChatMessageList(
  props: ChatMessageListProps,
): React.ReactElement {
  const { messages, emptyText, activePaperId, colors } = props
  reportChatRender('chat-list')
  const children: React.ReactNode[] = []
  if (messages.length === 0) {
    children.push(
      h('div', { key: 'empty', style: { color: colors.muted, lineHeight: 1.8 } }, emptyText ?? ''),
    )
  }
  let lastQuestion: string | undefined
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    if (message === undefined) continue
    if (message.role === 'user') lastQuestion = message.content
    children.push(
      h(ChatMessageItem, {
        key: `${index}-${message.role}`,
        message,
        questionBefore: lastQuestion,
        activePaperId,
        colors,
        onJumpCitation: props.onJumpCitation,
        onJumpUnverifiedPage: props.onJumpUnverifiedPage,
        onSaveExcerpt: props.onSaveExcerpt,
      }),
    )
  }
  return h(
    'div',
    {
      style: {
        flex: 1,
        minHeight: 0,
        overflowY: 'auto',
        padding: '12px 14px',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      },
    },
    ...children,
  )
})
