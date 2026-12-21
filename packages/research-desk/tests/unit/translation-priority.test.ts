import { describe, expect, it } from 'vitest'
import { coldStartPriorityIds } from '../../src/client/translation-priority.js'
import type { ParsedPage, TextBlock } from '../../src/shared/documents.js'
import type { TranslatedPage } from '../../src/shared/translate.js'

const W = 600
const H = 800

function makePage(
  specs: Array<{
    id: string
    text: string
    yTop: number
    height: number
    headingLevel?: 1 | 2 | 3
  }>,
): ParsedPage {
  let offset = 0
  const blocks: TextBlock[] = specs.map((spec) => {
    const start = offset
    offset += spec.text.length + 1
    return {
      id: spec.id,
      page: 1,
      start,
      end: start + spec.text.length,
      text: spec.text,
      rect: { x: 50, y: H - spec.yTop - spec.height, width: 500, height: spec.height },
      ...(spec.headingLevel === undefined ? {} : { headingLevel: spec.headingLevel }),
    }
  })
  return {
    page: 1,
    width: W,
    height: H,
    text: specs.map((spec) => spec.text).join('\n'),
    lines: specs.map((spec, index) => ({
      page: 1,
      text: spec.text,
      start: blocks[index]?.start ?? 0,
      end: blocks[index]?.end ?? 0,
      rect: blocks[index]?.rect ?? { x: 0, y: 0, width: 0, height: 0 },
      fontSize: 10,
    })),
    blocks,
  }
}

const page = makePage([
  {
    id: 'p1-b0',
    text: 'Fast-RUA: Post-Training a Real-Time Robot-Use Agent',
    yTop: 80,
    height: 16,
    headingLevel: 2,
  },
  { id: 'p1-b1', text: '1. Introduction', yTop: 120, height: 12 },
  {
    id: 'p1-b2',
    text: 'Visible first paragraph about robot manipulation that the reader is looking at right now.',
    yTop: 150,
    height: 40,
  },
  {
    id: 'p1-b3',
    text: 'Visible second paragraph continues the introduction with more details about the method.',
    yTop: 200,
    height: 40,
  },
  {
    id: 'p1-b4',
    text: 'Off-screen long paragraph far below describing experiments and ablations in detail.',
    yTop: 500,
    height: 40,
  },
  {
    id: 'p1-b5',
    text: 'Figure 1. Caption visible below the first paragraph on this page.',
    yTop: 260,
    height: 20,
  },
])

const ROLE_BY_BLOCK: Record<string, 'title' | 'heading' | 'caption' | 'body'> = {
  'p1-b0': 'title',
  'p1-b1': 'heading',
  'p1-b5': 'caption',
}

function checklist(ids: string[], missing: string[]): TranslatedPage {
  return {
    page: 1,
    sourceHash: 'hash',
    updatedAt: '2026-12-21T00:00:00.000Z',
    blocks: [],
    units: ids.map((id) => {
      const block = page.blocks.find((candidate) => candidate.id === id)
      return {
        id: `${id}-u0`,
        parentId: id,
        start: block?.start ?? 0,
        end: block?.end ?? 0,
        role: ROLE_BY_BLOCK[id] ?? 'body',
        sourceText: block?.text ?? '',
      }
    }),
    missingUnitIds: missing.map((id) => `${id}-u0`),
  }
}

describe('coldStartPriorityIds', () => {
  it('puts the visible paragraph first, then a short title/heading, then the rest of the screen', () => {
    const translated = checklist(
      ['p1-b0', 'p1-b1', 'p1-b2', 'p1-b3', 'p1-b4', 'p1-b5'],
      ['p1-b0', 'p1-b1', 'p1-b2', 'p1-b3', 'p1-b4', 'p1-b5'],
    )
    const ordered = coldStartPriorityIds(page, translated, { top: 0.14, bottom: 0.38 })
    expect(ordered.slice(0, 4)).toEqual([
      'p1-b2-u0', // visible paragraph first
      'p1-b0-u0', // short title fits the first budget next
      'p1-b1-u0', // short heading
      'p1-b3-u0', // remaining visible paragraph
    ])
    // The visible caption and then the off-screen paragraph follow.
    expect(ordered.slice(4)).toEqual(['p1-b5-u0', 'p1-b4-u0'])
  })

  it('falls back to the first real body paragraph when nothing on screen is a paragraph', () => {
    const translated = checklist(
      ['p1-b0', 'p1-b1', 'p1-b2', 'p1-b4'],
      ['p1-b0', 'p1-b1', 'p1-b2', 'p1-b4'],
    )
    // At the very top only the title/heading are on screen.
    const ordered = coldStartPriorityIds(page, translated, { top: 0.05, bottom: 0.12 })
    expect(ordered[0]).toBe('p1-b2-u0')
  })

  it('ignores units that are already translated and stale units still listed as missing', () => {
    const translated: TranslatedPage = {
      ...checklist(['p1-b0', 'p1-b1', 'p1-b2', 'p1-b3'], ['p1-b3']),
      units: [
        { id: 'p1-b0-u0', parentId: 'p1-b0', start: 0, end: 10, role: 'title', zh: '标题' },
        { id: 'p1-b1-u0', parentId: 'p1-b1', start: 0, end: 10, role: 'heading', zh: '旧标题' },
        { id: 'p1-b2-u0', parentId: 'p1-b2', start: 0, end: 10, role: 'body', zh: '旧译文' },
        { id: 'p1-b3-u0', parentId: 'p1-b3', start: 0, end: 10, role: 'body' },
      ],
      missingUnitIds: ['p1-b1-u0', 'p1-b3-u0'],
    }
    const ordered = coldStartPriorityIds(page, translated, { top: 0.14, bottom: 0.5 })
    // The stale heading waits behind the visible paragraph that has no text yet.
    expect(ordered).toEqual(['p1-b3-u0', 'p1-b1-u0'])
  })

  it('orders legacy missing block ids by the same rules without a structured checklist', () => {
    const translated: TranslatedPage = {
      page: 1,
      sourceHash: 'hash',
      updatedAt: '2026-12-21T00:00:00.000Z',
      blocks: [],
      missingBlockIds: ['p1-b4', 'p1-b2', 'p1-b0'],
    }
    const ordered = coldStartPriorityIds(page, translated, { top: 0.14, bottom: 0.38 })
    expect(ordered[0]).toBe('p1-b2')
    expect(ordered[1]).toBe('p1-b0')
    expect(ordered).toContain('p1-b4')
    expect(coldStartPriorityIds(page, undefined, { top: 0, bottom: 1 })).toEqual([])
  })
})
