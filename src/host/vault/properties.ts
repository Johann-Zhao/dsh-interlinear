/**
 * Lossless frontmatter field editing.
 *
 * Obsidian notes are shared documents. Owned fields are replaced at their
 * existing YAML source ranges; unrelated keys, comments, quoting and the body
 * keep their exact bytes (including CRLF and a UTF-8 BOM).
 */
import { isMap, isScalar, parseDocument, stringify } from 'yaml'
import { appError } from '../../shared/errors.js'

export interface FrontmatterSpan {
  yamlStart: number
  yamlEnd: number
  closeStart: number
}

export function frontmatterSpan(content: string): FrontmatterSpan | undefined {
  const bom = content.charCodeAt(0) === 0xfeff ? 1 : 0
  const opening = /^---[ \t]*(\r?\n)/.exec(content.slice(bom))
  if (opening === null) return undefined
  const yamlStart = bom + opening[0].length
  const closing = /^---[ \t]*(?=\r?\n|$)/m.exec(content.slice(yamlStart))
  if (closing === null) return undefined
  return {
    yamlStart,
    yamlEnd: yamlStart + closing.index,
    closeStart: yamlStart + closing.index,
  }
}

function documentFor(content: string) {
  const span = frontmatterSpan(content)
  if (span === undefined) {
    throw appError('ERR_NOTE_CORRUPT', '笔记缺少完整 YAML frontmatter，已拒绝写入')
  }
  const yamlText = content.slice(span.yamlStart, span.yamlEnd)
  const document = parseDocument(yamlText, { keepSourceTokens: true, prettyErrors: false })
  if (document.errors.length > 0 || !isMap(document.contents)) {
    throw appError('ERR_NOTE_CORRUPT', '笔记的 YAML frontmatter 已损坏，已拒绝写入')
  }
  return { span, yamlText, document }
}

function renderPair(key: string, value: unknown, eol: string): string {
  return stringify({ [key]: value }, { lineWidth: 0 })
    .trimEnd()
    .replace(/\r?\n/g, eol)
}

/** Replace only the supplied owned fields; an absent field is inserted before the closing fence. */
export function patchFrontmatterContent(
  content: string,
  changes: Readonly<Record<string, unknown>>,
): string {
  const entries = Object.entries(changes)
  if (entries.length === 0) return content
  const { span, document } = documentFor(content)
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const map = document.contents
  if (!isMap(map)) throw appError('ERR_NOTE_CORRUPT', 'YAML 根节点不是属性表')

  const edits: Array<{ start: number; end: number; text: string }> = []
  const additions: string[] = []
  for (const [key, value] of entries) {
    if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(key)) {
      throw appError('ERR_VALIDATION', `不允许写入的字段：${key}`)
    }
    const pairs = map.items.filter((pair) => isScalar(pair.key) && pair.key.value === key)
    if (pairs.length > 1) {
      throw appError('ERR_NOTE_CORRUPT', `属性 ${key} 出现多次，无法安全确定要修改的位置`)
    }
    const pair = pairs[0]
    if (pair === undefined) {
      additions.push(renderPair(key, value, eol))
      continue
    }
    const keyStart = pair.key?.range?.[0]
    if (
      keyStart === undefined ||
      (isScalar(pair.value) && pair.value.value === null && pair.value.range === undefined)
    ) {
      throw appError('ERR_NOTE_CORRUPT', `属性 ${key} 的原始位置无法确定`)
    }
    const valueEnd = pair.value?.range?.[1] ?? keyStart + key.length + 1
    const original = content.slice(span.yamlStart + keyStart, span.yamlStart + valueEnd)
    const trailingNewline = original.endsWith('\r\n') ? '\r\n' : original.endsWith('\n') ? '\n' : ''
    edits.push({
      start: span.yamlStart + keyStart,
      end: span.yamlStart + valueEnd,
      text: `${renderPair(key, value, eol)}${trailingNewline}`,
    })
  }

  let next = content
  // Apply from the end so earlier source ranges stay valid.
  edits.sort((a, b) => b.start - a.start)
  for (const edit of edits) {
    next = `${next.slice(0, edit.start)}${edit.text}${next.slice(edit.end)}`
  }
  if (additions.length > 0) {
    const insertAt = span.closeStart
    let prefix = ''
    if (insertAt > 0 && next[insertAt - 1] !== '\n') prefix += eol
    next = `${next.slice(0, insertAt)}${prefix}${additions.join(eol)}${eol}${next.slice(insertAt)}`
  }
  // Never turn a successful edit into a second parse failure.
  try {
    documentFor(next)
  } catch {
    throw appError('ERR_NOTE_CORRUPT', '修改后的 frontmatter 无法重新解析，已放弃写入')
  }
  return next
}
