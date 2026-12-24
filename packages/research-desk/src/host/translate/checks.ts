/**
 * Deterministic, deliberately conservative translation checks.
 *
 * These checks protect hard facts (numbers, citations, prescribed terms) and
 * catch obvious non-translations. They do not pretend to grade prose quality;
 * soft signals stay warnings and never reject an otherwise usable block.
 */
import type { InlineUnitKind, TranslationTerm } from '../../shared/translate.js'

export type QualityIssueCode =
  | 'untranslated'
  | 'missing_chinese'
  | 'missing_number'
  | 'missing_citation'
  | 'missing_keep_term'
  | 'missing_strict_term'

export interface QualityIssue {
  code: QualityIssueCode
  message: string
  term?: string
}

export interface BlockQualityReport {
  ok: boolean
  issues: QualityIssue[]
  warnings: string[]
}

function normalized(value: string): string {
  return value.normalize('NFKC').replace(/\r\n/g, '\n').replace(/\s+/g, ' ').trim()
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Match a source term case-insensitively with whole-word edges and a simple
 * English plural tolerance. The term itself is kept verbatim in the target.
 */
export function termOccurs(text: string, source: string): boolean {
  const term = normalized(source)
  if (!term) return false
  const variants = new Set([term])
  if (/[A-Za-z]$/.test(term)) {
    variants.add(`${term}s`)
    variants.add(`${term}es`)
    if (/y$/.test(term)) variants.add(`${term.slice(0, -1)}ies`)
    if (/fe$/.test(term)) variants.add(`${term.slice(0, -2)}ves`)
    if (/f$/.test(term)) variants.add(`${term.slice(0, -1)}ves`)
  }
  const escaped = [...variants]
    .sort((a, b) => b.length - a.length)
    .map((variant) => escapeRegExp(variant).replace(/\\?\s+/g, '\\s+'))
    .join('|')
  try {
    return new RegExp(`(?<![A-Za-z0-9])(?:${escaped})(?![A-Za-z0-9])`, 'i').test(normalized(text))
  } catch {
    return normalized(text).toLowerCase().includes(term.toLowerCase())
  }
}

export function relevantTerms(
  text: string,
  terms: readonly TranslationTerm[] | undefined,
): TranslationTerm[] {
  if (terms === undefined) return []
  return terms.filter((term) => termOccurs(text, term.source))
}

/** Stable representation of only the terms that can affect this block. */
export function termDependency(
  text: string,
  terms: readonly TranslationTerm[] | undefined,
): string {
  return JSON.stringify(
    relevantTerms(text, terms)
      .map((term) => [term.source, term.policy, term.target ?? '', term.note ?? ''])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  )
}

function hasHan(value: string): boolean {
  return /\p{Script=Han}/u.test(value)
}

function protectedNumbers(text: string): string[] {
  const source = normalized(text).replace(/\[\d+(?:\s*[-,–]\s*\d+)*\]/g, ' ')
  const found = source.match(/(?<![A-Za-z0-9])\d+(?:[.,]\d+)*(?:\s?%)?(?![A-Za-z0-9])/g) ?? []
  return found
    .map((token) => token.replace(/\s+/g, ''))
    .filter(
      (token) =>
        token.includes('.') || token.includes(',') || /\d{2,}/.test(token) || token.includes('%'),
    )
}

/**
 * Inspect one source/translation pair. `terms` is the paper ledger (or another
 * explicit glossary); only entries actually present in this source apply.
 */
export function inspectTranslation(
  sourceText: string,
  translation: string,
  terms: readonly TranslationTerm[],
  kind: InlineUnitKind,
): BlockQualityReport {
  const issues: QualityIssue[] = []
  const warnings: string[] = []
  const source = normalized(sourceText)
  const target = normalized(translation)
  if (!target) {
    issues.push({ code: 'missing_chinese', message: '译文为空。' })
    return { ok: false, issues, warnings }
  }
  if (source.length > 8 && target.toLowerCase() === source.toLowerCase()) {
    issues.push({ code: 'untranslated', message: '译文与原文相同，必须实际翻译。' })
  } else if (source.split(/\s+/).length >= 3 && !hasHan(target)) {
    issues.push({ code: 'missing_chinese', message: '译文没有中文，疑似未翻译或只保留了原文。' })
  }

  const sourceNumbers = new Map<string, number>()
  for (const token of protectedNumbers(sourceText)) {
    sourceNumbers.set(token, (sourceNumbers.get(token) ?? 0) + 1)
  }
  const targetNumbers = new Map<string, number>()
  for (const token of protectedNumbers(translation)) {
    targetNumbers.set(token, (targetNumbers.get(token) ?? 0) + 1)
  }
  for (const [token, count] of sourceNumbers) {
    if ((targetNumbers.get(token) ?? 0) < count) {
      issues.push({
        code: 'missing_number',
        message: `关键数字/数值“${token}”缺失或被改动，必须原样保留。`,
      })
    }
  }

  const citations = new Set(source.match(/\[\d+(?:\s*[-,–]\s*\d+)*\]/g) ?? [])
  for (const citation of citations) {
    if (!target.includes(citation)) {
      issues.push({
        code: 'missing_citation',
        message: `引用标记“${citation}”缺失或被改动，必须原样保留。`,
      })
    }
  }

  for (const term of relevantTerms(sourceText, terms)) {
    if (term.policy === 'keep') {
      if (!target.includes(term.source.trim())) {
        issues.push({
          code: 'missing_keep_term',
          message: `专名“${term.source}”必须原样保留，不能翻译或改写。`,
          term: term.source,
        })
      }
      continue
    }
    const expected = normalized(term.target ?? '')
    if (term.policy === 'strict') {
      if (!expected || !target.includes(expected)) {
        issues.push({
          code: 'missing_strict_term',
          message: `严格术语“${term.source}”必须使用指定译法“${term.target ?? ''}”。`,
          term: term.source,
        })
      }
    } else if (expected && !target.includes(expected)) {
      warnings.push(`语境术语“${term.source}”未采用首选译法“${term.target}”；如语境不符可忽略。`)
    }
  }

  // Heuristics are advisory only: short headings, names and formula-heavy
  // text legitimately have unusual length or language ratios.
  if (source.length >= 40 && kind === 'body') {
    const ratio = target.length / source.length
    if (ratio < 0.15 || ratio > 1.8) {
      warnings.push(`译文/原文长度比异常（${ratio.toFixed(2)}），请人工留意漏译或扩写。`)
    }
  }
  return { ok: issues.length === 0, issues, warnings }
}

export interface RepairTarget {
  id: string
  source: string
  translation: string
  report: BlockQualityReport
}

/** Give the translator exact, actionable defects and no blanket rewrite rule. */
export function repairInstructions(targets: readonly RepairTarget[]): string {
  return targets
    .map((target) => {
      const details = target.report.issues.map((issue) => issue.message).join(' ')
      return `块 ${target.id}：${details}`
    })
    .join('\n')
}
