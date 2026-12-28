import { describe, expect, it } from 'vitest'
import { classifyByKeywords, DEFAULT_TAXONOMY } from '../../src/host/classify/taxonomy'

describe('classifyByKeywords', () => {
  it('classifies a bearing fault-diagnosis paper', () => {
    const result = classifyByKeywords(
      'Fault diagnosis of rolling bearing using envelope spectrum and vibration analysis',
    )
    expect(result.labels).toContain('fault-diagnosis')
    expect(result.labels).toContain('signal-processing')
    expect(result.primaryLabel).toBe('fault-diagnosis')
    expect(result.confidence).toBeGreaterThan(0.5)
    expect(result.evidence[0]?.hits.length).toBeGreaterThan(0)
  })

  it('classifies a review paper', () => {
    const result = classifyByKeywords(
      'A survey and roadmap of machine learning for machine fault diagnosis',
    )
    expect(result.primaryLabel).toBe('review')
  })

  it('classifies deep learning and RUL together', () => {
    const result = classifyByKeywords(
      'LSTM based remaining useful life prediction with degradation modeling',
    )
    expect(result.labels).toContain('prognostics-rul')
    expect(result.labels).toContain('deep-learning')
  })

  it('falls back to "other" with low confidence when nothing matches', () => {
    const result = classifyByKeywords('a study of urban bicycle lane design')
    expect(result.labels).toEqual(['other'])
    expect(result.primaryLabel).toBe('other')
    expect(result.confidence).toBeLessThan(0.3)
  })

  it('returns at most three labels', () => {
    const result = classifyByKeywords(
      'survey of deep learning for bearing fault diagnosis with vibration signal and benchmark dataset',
    )
    expect(result.labels.length).toBeLessThanOrEqual(3)
  })

  it('keeps the taxonomy ids unique', () => {
    const ids = DEFAULT_TAXONOMY.map((label) => label.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})
