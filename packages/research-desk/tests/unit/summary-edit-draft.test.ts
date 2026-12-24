import { describe, expect, it } from 'vitest'
import { SummaryEditDraftStore } from '../../src/client/summary-edit-draft'

describe('SummaryEditDraftStore', () => {
  it('binds each draft to its paper and baseline across switches', () => {
    const store = new SummaryEditDraftStore()
    store.save({ paperId: 'A', baseSignature: 'sig-a', markdown: 'A draft' })
    store.save({ paperId: 'B', baseSignature: 'sig-b', markdown: 'B draft' })
    expect(store.get('A')).toEqual({
      paperId: 'A',
      baseSignature: 'sig-a',
      markdown: 'A draft',
    })
    expect(store.get('B')?.baseSignature).toBe('sig-b')
  })

  it('never leaks an update for one paper into another', () => {
    const store = new SummaryEditDraftStore()
    store.save({ paperId: 'A', baseSignature: 'sig-a', markdown: 'A draft' })
    expect(store.update('B', 'wrong target')).toBeUndefined()
    expect(store.get('A')?.markdown).toBe('A draft')
    expect(store.get('B')).toBeUndefined()
  })

  it('discard removes only the named paper and keeps the original baseline on updates', () => {
    const store = new SummaryEditDraftStore()
    store.save({ paperId: 'A', baseSignature: 'sig-a', markdown: 'A draft' })
    const updated = store.update('A', 'A changed')
    expect(updated).toMatchObject({ baseSignature: 'sig-a', markdown: 'A changed' })
    expect(store.discard('B')).toBe(false)
    expect(store.get('A')?.markdown).toBe('A changed')
    expect(store.discard('A')).toBe(true)
    expect(store.keys()).toEqual([])
  })
})
