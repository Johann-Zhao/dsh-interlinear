import { describe, expect, it } from 'vitest'
import { formatHighlightBlockRef } from '../../src/client/library/format'

describe('verified highlight block references', () => {
  it('uses the actual note path, block id and readable page alias', () => {
    expect(
      formatHighlightBlockRef(
        'Research/Papers/demo/renamed paper.md',
        'hl-a73de921b617',
        2,
        '合成论文',
      ),
    ).toBe('[[Research/Papers/demo/renamed paper#^hl-a73de921b617|合成论文 · 第 2 页]]')
  })

  it('refuses invalid ids and page numbers instead of emitting a broken reference', () => {
    expect(formatHighlightBlockRef('Research/Papers/a/a.md', 'hl-0123456789abc', 2, 'A')).toBe(
      '[[Research/Papers/a/a#^hl-0123456789abc|A · 第 2 页]]',
    )
    // 17 characters: Obsidian 1.14.4 resolves this as the whole note, not the block.
    expect(
      formatHighlightBlockRef('Research/Papers/a/a.md', 'hl-0123456789abcd', 2, 'A'),
    ).toBeUndefined()
    expect(
      formatHighlightBlockRef('Research/Papers/a/a.md', 'hl-bad#alias', 2, 'A'),
    ).toBeUndefined()
    expect(formatHighlightBlockRef('Research/Papers/a/a.md', 'hl-01', 0, 'A')).toBeUndefined()
    expect(formatHighlightBlockRef('', 'hl-01', 1, 'A')).toBeUndefined()
  })
})
