import { afterEach, describe, expect, it, vi } from 'vitest'
import { copyTextToClipboard } from '../../src/client/library/clipboard'

const UNSUPPORTED = '当前环境不支持自动复制，请手动选择文本复制'

function stubAsyncClipboard(writeText: (text: string) => Promise<void>) {
  const mock = vi.fn(writeText)
  vi.stubGlobal('navigator', { clipboard: { writeText: mock } })
  return mock
}

/** Minimal DOM surface used by the selection-based fallback, with call order recorded. */
function stubDocument(execResult: () => boolean) {
  const events: string[] = []
  const style: Record<string, string> = {}
  const area = {
    value: '',
    style,
    setAttribute: vi.fn((name: string, value: string) => {
      events.push(`setAttribute:${name}=${value}`)
    }),
    select: vi.fn(() => {
      events.push('select')
    }),
    setSelectionRange: vi.fn((start: number, end: number) => {
      events.push(`setSelectionRange:${start}:${end}`)
    }),
    remove: vi.fn(() => {
      events.push('remove')
    }),
  }
  const appendChild = vi.fn((node: unknown) => {
    events.push('appendChild')
    return node
  })
  const createElement = vi.fn((tag: string) => {
    events.push(`createElement:${tag}`)
    return area
  })
  const execCommand = vi.fn((command: string) => {
    events.push(`execCommand:${command}`)
    return execResult()
  })
  vi.stubGlobal('document', {
    createElement,
    body: { appendChild },
    execCommand,
  })
  return { area, style, appendChild, createElement, execCommand, events }
}

async function failureOf(text: string): Promise<unknown> {
  return copyTextToClipboard(text).then(
    () => undefined,
    (reason: unknown) => reason,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('library clipboard writer', () => {
  it('prefers the async Clipboard API and leaves the fallback DOM untouched', async () => {
    const writeText = stubAsyncClipboard(async () => undefined)
    const doc = stubDocument(() => {
      throw new Error('fallback must not run')
    })
    const text = 'Smith et al. (2024)\n[[Smith 2024]] 第 3 页'

    await expect(copyTextToClipboard(text)).resolves.toBeUndefined()

    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText).toHaveBeenCalledWith(text)
    expect(doc.createElement).not.toHaveBeenCalled()
    expect(doc.execCommand).not.toHaveBeenCalled()
    expect(doc.events).toEqual([])
  })

  it('falls back to a hidden readonly textarea when navigator is unavailable', async () => {
    vi.stubGlobal('navigator', undefined)
    const doc = stubDocument(() => true)
    const text = '第一行\n第二行 with spaces'

    await expect(copyTextToClipboard(text)).resolves.toBeUndefined()

    expect(doc.area.value).toBe(text)
    expect(doc.area.setAttribute).toHaveBeenCalledWith('readonly', '')
    expect(doc.style).toEqual({ position: 'fixed', top: '-1000px', opacity: '0' })
    expect(doc.appendChild).toHaveBeenCalledWith(doc.area)
    expect(doc.area.select).toHaveBeenCalledTimes(1)
    expect(doc.area.setSelectionRange).toHaveBeenCalledWith(0, text.length)
    expect(doc.execCommand).toHaveBeenCalledWith('copy')
    expect(doc.area.remove).toHaveBeenCalledTimes(1)
    expect(doc.events).toEqual([
      'createElement:textarea',
      'setAttribute:readonly=',
      'appendChild',
      'select',
      `setSelectionRange:0:${text.length}`,
      'execCommand:copy',
      'remove',
    ])
  })

  it('uses the fallback when a clipboard object exists without writeText', async () => {
    vi.stubGlobal('navigator', { clipboard: {} })
    const doc = stubDocument(() => true)

    await expect(copyTextToClipboard('no async writer')).resolves.toBeUndefined()

    expect(doc.area.value).toBe('no async writer')
    expect(doc.execCommand).toHaveBeenCalledWith('copy')
    expect(doc.area.remove).toHaveBeenCalledTimes(1)
  })

  it('falls back when writeText rejects and resolves only after the fallback copies', async () => {
    const writeText = stubAsyncClipboard(async () => {
      throw new Error('permission denied')
    })
    const doc = stubDocument(() => true)
    const text = 'fallback after rejection'

    await expect(copyTextToClipboard(text)).resolves.toBeUndefined()

    expect(writeText).toHaveBeenCalledWith(text)
    expect(doc.area.value).toBe(text)
    expect(doc.execCommand).toHaveBeenCalledWith('copy')
    expect(doc.area.remove).toHaveBeenCalledTimes(1)
  })

  it('rejects with the fixed message when execCommand returns false', async () => {
    vi.stubGlobal('navigator', {})
    const doc = stubDocument(() => false)

    const error = await failureOf('no copy')

    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toBe(UNSUPPORTED)
    expect(doc.area.remove).toHaveBeenCalledTimes(1)
    expect(doc.events.at(-1)).toBe('remove')
  })

  it('treats a thrown execCommand as failure and still removes the textarea', async () => {
    vi.stubGlobal('navigator', {})
    const doc = stubDocument(() => {
      throw new Error('document.execCommand is not available')
    })

    const error = await failureOf('no copy')

    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toBe(UNSUPPORTED)
    expect(doc.area.remove).toHaveBeenCalledTimes(1)
    expect(doc.events.at(-1)).toBe('remove')
  })

  it('reports the fixed message when both the async API and the fallback fail', async () => {
    const writeText = stubAsyncClipboard(async () => {
      throw new Error('permission denied')
    })
    const doc = stubDocument(() => false)

    const error = await failureOf('both fail')

    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toBe(UNSUPPORTED)
    expect(writeText).toHaveBeenCalledWith('both fail')
    expect(doc.area.value).toBe('both fail')
    expect(doc.area.remove).toHaveBeenCalledTimes(1)
  })

  it('rejects with the fixed message when neither a clipboard writer nor document exists', async () => {
    vi.stubGlobal('navigator', {})
    vi.stubGlobal('document', undefined)

    const error = await failureOf('no browser surface')

    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toBe(UNSUPPORTED)
  })

  it('copies an empty string through the fallback instead of treating it as unsupported', async () => {
    vi.stubGlobal('navigator', undefined)
    const doc = stubDocument(() => true)

    await expect(copyTextToClipboard('')).resolves.toBeUndefined()

    expect(doc.area.value).toBe('')
    expect(doc.area.setSelectionRange).toHaveBeenCalledWith(0, 0)
    expect(doc.execCommand).toHaveBeenCalledWith('copy')
    expect(doc.area.remove).toHaveBeenCalledTimes(1)
  })
})
