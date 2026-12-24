import { describe, expect, it } from 'vitest'
import {
  inspectTranslation,
  relevantTerms,
  repairInstructions,
  termDependency,
  termOccurs,
} from '../../src/host/translate/checks'
import type { TranslationTerm } from '../../src/shared/translate'

const terms: TranslationTerm[] = [
  { source: 'Fast-RUA', policy: 'keep' },
  { source: 'policy', policy: 'preferred', target: '策略', note: '本文指动作策略' },
  { source: 'remaining useful life', policy: 'strict', target: '剩余使用寿命' },
  { source: 'unrelated term', policy: 'strict', target: '不应出现' },
]

describe('terminology matching and dependency', () => {
  it('matches case, phrase spacing and simple English plurals at word edges', () => {
    expect(termOccurs('FAST-RUA is fast.', 'Fast-RUA')).toBe(true)
    expect(termOccurs('remaining  useful lives', 'remaining useful life')).toBe(true)
    expect(termOccurs('policymakers', 'policy')).toBe(false)
    expect(termOccurs('policies and policy', 'policy')).toBe(true)
  })

  it('selects only source-present terms and changes dependency only for those terms', () => {
    const selected = relevantTerms('The Fast-RUA policy predicts remaining useful life.', terms)
    expect(selected.map((term) => term.source)).toEqual([
      'Fast-RUA',
      'policy',
      'remaining useful life',
    ])
    const before = termDependency('The method works.', terms)
    const after = termDependency('The method works better.', terms)
    expect(after).toBe(before)
    expect(termDependency('The Fast-RUA method.', terms)).not.toBe(before)
  })
})

describe('inspectTranslation hard checks', () => {
  it('accepts a faithful professional translation with required values and terms', () => {
    const source = 'Fast-RUA reports remaining useful life above 87.3% in 2026 [12].'
    const report = inspectTranslation(
      source,
      'Fast-RUA 在 2026 年报告剩余使用寿命高于 87.3% [12]。',
      terms,
      'body',
    )
    expect(report).toEqual({ ok: true, issues: [], warnings: [] })
  })

  it('reports missing numbers, citations, kept names and strict terms with actionable detail', () => {
    const report = inspectTranslation(
      'Fast-RUA improves remaining useful life from 12.5% to 20.0% [12].',
      '该方法提高了剩余寿命，效果明显。',
      terms,
      'body',
    )
    expect(report.ok).toBe(false)
    expect(report.issues.map((issue) => issue.code)).toEqual([
      'missing_number',
      'missing_number',
      'missing_citation',
      'missing_keep_term',
      'missing_strict_term',
    ])
    expect(report.issues.find((issue) => issue.code === 'missing_citation')?.message).toContain(
      '[12]',
    )
    const repair = repairInstructions([{ id: 'b1', source: 'x', translation: 'y', report }])
    expect(repair).toContain('块 b1')
    expect(repair).toContain('87.3%'.replace('87.3%', '12.5%'))
    expect(repair).toContain('[12]')
  })

  it('does not force addition, omission or contradicted direction through terminology heuristics', () => {
    const source = 'The method may reduce error, but does not improve accuracy.'
    const report = inspectTranslation(source, '该方法可能降低错误，但不能提高准确率。', [], 'body')
    expect(report.ok).toBe(true)
    // A fluent-looking inversion has no missing surface token; it is explicitly
    // outside what these deterministic checks claim to prove.
    const inverted = inspectTranslation(source, '该方法一定降低错误，并提高准确率。', [], 'body')
    expect(inverted.ok).toBe(true)
  })

  it('keeps preferred translations advisory rather than hard failures', () => {
    const report = inspectTranslation(
      'Fast-RUA learns a robot policy in simulation.',
      'Fast-RUA 在仿真中学习机器人行为方案。',
      terms,
      'body',
    )
    expect(report.ok).toBe(true)
    expect(report.warnings.some((warning) => warning.includes('策略'))).toBe(true)
  })

  it('rejects echoed English or output with no Chinese, and skips attached 3D tokens', () => {
    const echoed = inspectTranslation(
      'This method works on this page.',
      'This method works on this page.',
      [],
      'body',
    )
    expect(echoed.ok).toBe(false)
    expect(echoed.issues.some((issue) => issue.code === 'untranslated')).toBe(true)
    const noChinese = inspectTranslation(
      'This method works on a robot.',
      'A robot method.',
      [],
      'body',
    )
    expect(noChinese.issues.some((issue) => issue.code === 'missing_chinese')).toBe(true)
    const dimensional = inspectTranslation(
      '3D printing has been widely used in recent years for rapid prototyping.',
      '三维打印近年来已广泛用于快速原型制造。',
      [],
      'body',
    )
    expect(dimensional.ok).toBe(true)
  })

  it('keeps unusual length as a warning only', () => {
    const source =
      'This sentence is deliberately much longer than its concise Chinese rendering for testing.'
    const report = inspectTranslation(source, '很短。', [], 'body')
    expect(report.ok).toBe(true)
    expect(report.warnings.some((warning) => warning.includes('长度比'))).toBe(true)
  })
})
