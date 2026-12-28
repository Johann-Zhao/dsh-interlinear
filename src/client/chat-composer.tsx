import * as React from 'react'
import type { ChatRequestMode } from '../shared/vault.js'
import { reportChatRender } from './chat-perf.js'
import { shouldSubmitOnEnter } from './ime.js'

export interface ChatComposerHandle {
  /** Clear the draft after the parent accepted it for sending. */
  clearDraft(): void
}

export interface ChatComposerProps {
  pending: boolean
  mode: ChatRequestMode
  /**
   * Persistent draft storage owned by the parent render-stable ref. It keeps
   * an unsent question while the dock is closed and is cleared on paper switch.
   */
  draftRef: React.MutableRefObject<string>
  /** Shared with the parent so attaching a quote can focus and place the caret. */
  inputRef: React.MutableRefObject<HTMLTextAreaElement | null>
  /** Stable callback; the parent calls the imperative clear only when accepted. */
  onSubmit: (text: string) => void
  colors: { accent: string; border: string }
}

const h = React.createElement

/**
 * R04: chat draft state lives here, not on the 8k-line Workbench. Typing
 * re-renders only this memoized composer (plus its textarea), so the page
 * slots, assistant messages and their Markdown are never touched per key.
 */
const ChatComposerInner = React.forwardRef<ChatComposerHandle, ChatComposerProps>(
  function ChatComposerInner(props, ref): React.ReactElement {
    const { pending, mode, draftRef, inputRef, onSubmit, colors } = props
    reportChatRender('composer')
    const [draft, setDraft] = React.useState(() => draftRef.current)
    const composingRef = React.useRef(false)
    React.useImperativeHandle(
      ref,
      () => ({
        clearDraft: (): void => {
          composingRef.current = false
          draftRef.current = ''
          setDraft('')
        },
      }),
      [draftRef],
    )
    const submit = (): void => {
      onSubmit(draftRef.current)
    }
    return h(
      'div',
      {
        style: {
          padding: '8px 12px',
          borderTop: `1px solid ${colors.border}`,
          display: 'flex',
          gap: 8,
          alignItems: 'flex-end',
        },
      },
      h('textarea', {
        ref: inputRef,
        value: draft,
        onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => {
          const next = event.target.value
          draftRef.current = next
          setDraft(next)
        },
        onCompositionStart: () => {
          composingRef.current = true
        },
        onCompositionEnd: () => {
          composingRef.current = false
        },
        onKeyDown: (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
          if (shouldSubmitOnEnter(event.nativeEvent, composingRef.current)) {
            event.preventDefault()
            submit()
          }
        },
        placeholder: pending
          ? '等待回答…'
          : mode === 'evidence'
            ? '问论文的具体表述，例如：把提到对比学习的原句贴出来并注明页码'
            : '问你不懂的词、方法或技术，例如：什么是自注意力？这篇论文用了哪些技术？',
        rows: 2,
        style: {
          flex: 1,
          resize: 'none',
          fontFamily: 'inherit',
          fontSize: 13,
          padding: 6,
          borderRadius: 8,
          border: `1px solid ${colors.border}`,
        },
      }),
      h(
        'button',
        {
          type: 'button',
          onClick: submit,
          disabled: pending,
          style: {
            padding: '6px 14px',
            borderRadius: 8,
            border: 'none',
            background: colors.accent,
            color: '#fff',
            cursor: pending ? 'default' : 'pointer',
            opacity: pending ? 0.6 : 1,
          },
        },
        pending ? '…' : '发送',
      ),
    )
  },
)

export const ChatComposer = React.memo(ChatComposerInner)
