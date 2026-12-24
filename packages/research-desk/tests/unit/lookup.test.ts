import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PHM_GLOSSARY,
  glossaryEntriesFor,
  glossaryVersion,
} from '../../src/host/content/phm-glossary'
import { type LookupPorts, lookupTerm, normalizeTerm } from '../../src/host/lookup/dictionary'
import type { LexiconEntry } from '../../src/shared/lexicon'

const personalEntry: LexiconEntry = {
  term: 'envelope spectrum',
  zh: '包络谱（我的定义）',
  oneLine: '个人笔记里的定义',
  source: 'personal',
}
const paperEntry: LexiconEntry = {
  term: 'envelope spectrum',
  zh: '包络谱（本文定义）',
  oneLine: '本文术语表里的定义',
  source: 'paper',
}

function ports(overrides: Partial<LookupPorts> = {}): LookupPorts {
  return {
    personal: new Map([[normalizeTerm('envelope spectrum'), personalEntry]]),
    paper: new Map([[normalizeTerm('envelope spectrum'), paperEntry]]),
    domain: DEFAULT_PHM_GLOSSARY,
    ...overrides,
  }
}

describe('normalizeTerm', () => {
  it('lowercases and collapses whitespace', () => {
    expect(normalizeTerm('  Envelope   Spectrum ')).toBe('envelope spectrum')
  })
})

describe('lookupTerm layers', () => {
  it('prefers the personal dictionary', async () => {
    const result = await lookupTerm('Envelope Spectrum', ports())
    expect(result?.layer).toBe('personal')
    expect(result?.entry.zh).toBe('包络谱（我的定义）')
  })

  it('falls back to the paper glossary when no personal entry exists', async () => {
    const result = await lookupTerm('envelope spectrum', ports({ personal: undefined }))
    expect(result?.layer).toBe('paper')
  })

  it('falls back to the PHM domain pack', async () => {
    const result = await lookupTerm('remaining useful life', ports())
    expect(result?.layer).toBe('domain')
    expect(result?.entry.zh).toBe('剩余使用寿命')
    expect(result?.entry.prereqs?.length).toBeGreaterThan(0)
  })

  it('asks the model as the last resort and extracts a one-line definition', async () => {
    const calls: Array<{ term: string; context?: string }> = []
    const result = await lookupTerm('order tracking', {
      domain: DEFAULT_PHM_GLOSSARY,
      model: async (term, context) => {
        calls.push(context === undefined ? { term } : { term, context })
        return '阶次跟踪是一种变转速下的等角度采样技术。它可以让频谱更清晰。'
      },
    })
    expect(result?.layer).toBe('model')
    expect(result?.entry.oneLine.startsWith('阶次跟踪')).toBe(true)
    expect(calls[0]?.context).toBeUndefined()
  })

  it('can resolve only local layers for selection translation', async () => {
    let modelCalls = 0
    const result = await lookupTerm(
      'order tracking',
      {
        domain: [],
        model: async () => {
          modelCalls += 1
          return '不应被调用'
        },
      },
      'bearing order tracking',
      { localOnly: true },
    )
    expect(result).toBeUndefined()
    expect(modelCalls).toBe(0)
  })

  it('still returns local matches in local-only mode without consulting the model', async () => {
    let modelCalls = 0
    const result = await lookupTerm(
      'remaining useful life',
      {
        domain: DEFAULT_PHM_GLOSSARY,
        model: async () => {
          modelCalls += 1
          return '不应被调用'
        },
      },
      undefined,
      { localOnly: true },
    )
    expect(result?.layer).toBe('domain')
    expect(modelCalls).toBe(0)
  })

  it('returns undefined when every layer misses and no model is configured', async () => {
    expect(await lookupTerm('unknown terminology', ports({ domain: [] }))).toBeUndefined()
  })

  it('returns undefined for empty input', async () => {
    expect(await lookupTerm('   ', ports())).toBeUndefined()
  })

  it('swallows model failures', async () => {
    const result = await lookupTerm('order tracking', {
      domain: [],
      model: async () => {
        throw new Error('timeout')
      },
    })
    expect(result).toBeUndefined()
  })
})

describe('PHM glossary content pack', () => {
  it('has unique lowercase terms and valid Chinese names', () => {
    const terms = DEFAULT_PHM_GLOSSARY.map((entry) => entry.term.toLowerCase())
    expect(new Set(terms).size).toBe(terms.length)
    for (const entry of DEFAULT_PHM_GLOSSARY) {
      expect(entry.zh.length).toBeGreaterThan(0)
      expect(entry.oneLine.length).toBeLessThanOrEqual(40)
      expect(entry.source).toBe('domain')
    }
  })

  it('matches entries that occur in a text', () => {
    const entries = glossaryEntriesFor(
      'We use envelope spectrum and remaining useful life estimation.',
    )
    expect(entries.map((entry) => entry.term)).toEqual([
      'remaining useful life',
      'envelope spectrum',
    ])
  })

  it('exposes a stable version string for cache keys', () => {
    expect(glossaryVersion()).toMatch(/^phm-\d{4}-\d{2}-\d{2}-\d+$/)
  })
})
