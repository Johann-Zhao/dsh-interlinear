/**
 * KeyboardEvent fields shared by native and React synthetic events.
 * Enter during IME composition selects a candidate; it must never submit.
 */
export interface EnterKeyLike {
  key: string
  isComposing?: boolean
  keyCode?: number
  shiftKey?: boolean
}

export function isImeComposing(event: Pick<EnterKeyLike, 'isComposing' | 'keyCode'>): boolean {
  // keyCode 229 is the compatibility signal still emitted by Chromium IMEs
  // when isComposing is not visible on the DOM event. Enter-only callers use
  // this so ordinary keys are never affected.
  return event.isComposing === true || event.keyCode === 229
}

/** Enter submits, unless an IME owns it or Shift asks for a newline. */
export function shouldSubmitOnEnter(event: EnterKeyLike, composing = false): boolean {
  if (event.key !== 'Enter' || event.shiftKey === true) return false
  if (composing || isImeComposing(event)) return false
  return true
}
