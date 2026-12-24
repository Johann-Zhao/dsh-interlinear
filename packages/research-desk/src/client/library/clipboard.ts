/**
 * Write text to the system clipboard.
 *
 * Prefers the async Clipboard API; when it is unavailable or rejects, falls
 * back to the selection-based copy path on a hidden textarea. When neither
 * path succeeds the caller receives one fixed, user-readable error.
 */
export async function copyTextToClipboard(text: string): Promise<void> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard !== undefined &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text)
      return
    } catch {
      // Fall through to the selection-based copy path.
    }
  }
  if (typeof document !== 'undefined') {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.top = '-1000px'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    area.setSelectionRange(0, area.value.length)
    let ok = false
    try {
      ok = document.execCommand('copy')
    } catch {
      ok = false
    }
    area.remove()
    if (ok) return
  }
  throw new Error('当前环境不支持自动复制，请手动选择文本复制')
}
