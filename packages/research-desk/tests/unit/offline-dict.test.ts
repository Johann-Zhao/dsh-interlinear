import { describe, expect, it } from 'vitest'
import { DEFAULT_PHM_GLOSSARY } from '../../src/host/content/phm-glossary'
import { lookupTerm } from '../../src/host/lookup/dictionary'
import { dictionaryVariants, lookupOfflineDictionary } from '../../src/host/lookup/offline-dict'
import { isWordLikeSelection } from '../../src/shared/selection'

describe('offline dictionary', () => {
  it('resolves common words and inflected forms', () => {
    expect(lookupOfflineDictionary('paper')?.zh).toContain('纸')
    expect(lookupOfflineDictionary('diagnosis')?.zh).toContain('诊断')
    expect(lookupOfflineDictionary('researchers')).toBeDefined()
    expect(lookupOfflineDictionary('maintenance')?.oneLine).toContain('维护')
  })

  it('generates plausible base forms for inflections', () => {
    expect(dictionaryVariants('researchers')).toContain('researcher')
    expect(dictionaryVariants('studies')).toContain('study')
    expect(dictionaryVariants('processing')).toContain('process')
  })

  it('prefers the PHM domain glossary over the generic dictionary', async () => {
    const term = DEFAULT_PHM_GLOSSARY[0]?.term ?? ''
    expect(term.length).toBeGreaterThan(0)
    const result = await lookupTerm(term, {
      domain: DEFAULT_PHM_GLOSSARY,
      dictionary: lookupOfflineDictionary,
    })
    expect(result?.layer).toBe('domain')
  })

  it('marks single words as word-like selections', () => {
    expect(isWordLikeSelection('fault')).toBe(true)
    expect(isWordLikeSelection('predictive maintenance')).toBe(true)
    expect(isWordLikeSelection('The fault diagnosis method is based on compressed sensing.')).toBe(
      false,
    )
  })
})
