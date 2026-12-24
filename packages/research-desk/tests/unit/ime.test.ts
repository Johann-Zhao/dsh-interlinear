import { describe, expect, it } from 'vitest'
import { isImeComposing, shouldSubmitOnEnter } from '../../src/client/ime'

describe('IME-safe Enter handling', () => {
  it('does not submit while the native composition flag is set', () => {
    expect(shouldSubmitOnEnter({ key: 'Enter', isComposing: true, keyCode: 13 })).toBe(false)
  })

  it('does not submit when composition is tracked only by the browser ref', () => {
    expect(shouldSubmitOnEnter({ key: 'Enter', keyCode: 13 }, true)).toBe(false)
  })

  it('treats Chromium keyCode 229 as an IME confirmation even if isComposing is absent', () => {
    expect(isImeComposing({ keyCode: 229 })).toBe(true)
    expect(shouldSubmitOnEnter({ key: 'Enter', keyCode: 229 })).toBe(false)
  })

  it('keeps Shift+Enter as a newline and ignores other keys', () => {
    expect(shouldSubmitOnEnter({ key: 'Enter', keyCode: 13, shiftKey: true })).toBe(false)
    expect(shouldSubmitOnEnter({ key: 'a', keyCode: 65 })).toBe(false)
  })

  it('submits on a normal Enter after composition ended', () => {
    expect(shouldSubmitOnEnter({ key: 'Enter', isComposing: false, keyCode: 13 })).toBe(true)
  })
})
