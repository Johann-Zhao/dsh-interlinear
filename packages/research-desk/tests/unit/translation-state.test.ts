import { describe, expect, it } from 'vitest'
import type {
  TranslationBlockReport,
  TranslationLayoutReport,
} from '../../src/client/translation-page.js'
import {
  highlightedRanges,
  mapTranslatedSelection,
} from '../../src/client/translation-selection.js'
import {
  analyzeTranslationPage,
  continuousSelectionBoxes,
  isTranslationLayoutComplete,
} from '../../src/client/translation-state.js'
import type { ParsedPage } from '../../src/shared/documents.js'
import type { TranslatedPage } from '../../src/shared/translate.js'
import type { HighlightEntry } from '../../src/shared/vault.js'

function page(): ParsedPage {
  let text = ''
  const texts = ['Title', 'First paragraph text.', 'Second paragraph text.']
  const blocks = texts.map((value, index) => {
    const start = text.length
    if (index > 0) text += '\n'
    text += value
    const adjustedStart = index === 0 ? 0 : start + 1
    return {
      id: `p2-b${index}`,
      page: 2,
      start: adjustedStart,
      end: text.length,
      text: value,
      rect: { x: 60, y: 700 - index * 60, width: 300, height: 20 },
    }
  })
  return { page: 2, width: 600, height: 800, text, lines: [], blocks }
}

function translatedPage(overrides: Partial<TranslatedPage> = {}): TranslatedPage {
  return {
    page: 2,
    sourceHash: 'hash',
    updatedAt: '2026-12-20T00:00:00.000Z',
    blocks: [
      { id: 'p2-b0', zh: '标题' },
      { id: 'p2-b1', zh: '第一段。' },
    ],
    ...overrides,
  }
}

function layoutReport(
  entries: Array<Partial<TranslationBlockReport> & { id: string }>,
): TranslationLayoutReport {
  const blocks: TranslationBlockReport[] = entries.map((entry) => ({
    role: 'body',
    hasTranslation: entry.outcome !== 'missing',
    outcome: 'placed',
    ...entry,
  }))
  return {
    page: 2,
    blocks,
    counts: {
      expected: blocks.filter((block) => block.role !== 'header').length,
      placed: blocks.filter((block) => block.outcome === 'placed').length,
      failed: blocks.filter((block) => block.outcome === 'failed').length,
      retained: blocks.filter((block) => block.role === 'header').length,
      missing: blocks.filter((block) => block.outcome === 'missing').length,
    },
  }
}

describe('page-level translation decision', () => {
  it('shows loading and error states before any cache arrives', () => {
    const loading = analyzeTranslationPage({
      page: page(),
      pending: true,
      tokenEstimate: '约 900 tokens',
    })
    expect(loading.mode).toBe('loading')
    expect(loading.status).toContain('正在翻译第 2 页')
    expect(loading.status).toContain('约 900 tokens')
    const idle = analyzeTranslationPage({ page: page(), pending: false })
    expect(idle.mode).toBe('loading')
    expect(idle.status).toContain('滚动到本页时翻译')
    const failed = analyzeTranslationPage({ page: page(), pending: false, error: '模型超时' })
    expect(failed.mode).toBe('error')
    expect(failed.badge).toBe('翻译失败')
    expect(failed.status).toContain('模型超时')
  })

  it('shows the original page with the concrete skip reason', () => {
    const references = analyzeTranslationPage({
      page: page(),
      translated: translatedPage({ skipped: 'references', blocks: [] }),
      pending: false,
    })
    expect(references.mode).toBe('original')
    expect(references.originalReason).toBe('references')
    expect(references.status).toContain('参考文献')
    expect(
      analyzeTranslationPage({
        page: page(),
        translated: translatedPage({ skipped: 'chinese', blocks: [] }),
        pending: false,
      }).originalReason,
    ).toBe('chinese')
    expect(
      analyzeTranslationPage({
        page: page(),
        translated: translatedPage({ skipped: 'empty', blocks: [] }),
        pending: false,
      }).originalReason,
    ).toBe('empty')
    const preview = analyzeTranslationPage({
      page: page(),
      translated: translatedPage(),
      report: layoutReport([
        { id: 'p2-b0', outcome: 'placed' },
        { id: 'p2-b1', outcome: 'placed' },
      ]),
      pending: false,
      showOriginal: true,
    })
    expect(preview.mode).toBe('original')
    expect(preview.originalReason).toBe('preview')
  })

  it('uses in-place only when every expected block was safely placed', () => {
    const complete = analyzeTranslationPage({
      page: page(),
      translated: translatedPage(),
      report: layoutReport([
        { id: 'p2-b0', role: 'heading', outcome: 'placed' },
        { id: 'p2-b1', outcome: 'placed' },
        { id: 'p2-b0-header', role: 'header', outcome: 'retained' },
      ]),
      pending: false,
    })
    expect(complete.mode).toBe('in-place')
    expect(complete.badge).toBe('原位显示')
    expect(complete.status).toContain('译文已缓存')
    expect(complete.status).toContain('原位显示')
    expect(complete.placedIds).toEqual(['p2-b0', 'p2-b1'])
    expect(complete.retainedIds).toEqual(['p2-b0-header'])
    // A cached page whose text layer has not been measured yet must show continuous
    // Chinese, never the in-place (English-bitmap) mode.
    const waiting = analyzeTranslationPage({
      page: page(),
      translated: translatedPage(),
      pending: false,
    })
    expect(waiting.mode).toBe('continuous')
    expect(waiting.degraded).toBe(false)
    expect(waiting.badge).toBe('连续译文')
    expect(waiting.status).toContain('文字层就绪后自动核验原位')
  })

  it('falls back to continuous Chinese when one block cannot be placed, with reasons', () => {
    const analysis = analyzeTranslationPage({
      page: page(),
      translated: translatedPage({
        blocks: [
          { id: 'p2-b0', zh: '标题' },
          { id: 'p2-b1', zh: '第一段。' },
        ],
      }),
      report: layoutReport([
        { id: 'p2-b0', role: 'heading', outcome: 'placed' },
        {
          id: 'p2-b1',
          outcome: 'failed',
          reason: 'line-spacing',
          reasons: { primary: 'line-spacing', structured: 'unverified' },
        },
      ]),
      pending: false,
    })
    expect(analysis.mode).toBe('continuous')
    expect(analysis.degraded).toBe(true)
    expect(analysis.badge).toBe('已切换为连续译文')
    expect(analysis.detail).toBe('行距过大 ×1')
    expect(analysis.status).toContain('已切换为连续译文')
    expect(analysis.status).toContain('原位排版未达标：行距过大 ×1')
    expect(analysis.failedIds).toEqual(['p2-b1'])
    expect(analysis.placedIds).toEqual(['p2-b0'])
    expect(analysis.units.map((unit) => unit.state)).toEqual(['translated', 'translated'])
  })

  it('原版对照 keeps passing blocks in place and turns only conflicts into aside notes', () => {
    const analysis = analyzeTranslationPage({
      page: page(),
      translated: translatedPage(),
      report: layoutReport([
        { id: 'p2-b0', role: 'heading', outcome: 'placed' },
        {
          id: 'p2-b1',
          outcome: 'failed',
          reason: 'graphics-overlap',
          reasons: { primary: 'graphics-overlap' },
        },
      ]),
      pending: false,
      partialInPlace: true,
    })
    expect(analysis.mode).toBe('partial')
    expect(analysis.degraded).toBe(true)
    expect(analysis.placedIds).toEqual(['p2-b0'])
    expect(analysis.failedIds).toEqual(['p2-b1'])
    expect(analysis.detail).toBe('与图形冲突 ×1')
    expect(analysis.badge).toBe('部分原位 · 1 条旁注')
    expect(analysis.status).toContain('原位显示 1 块')
    expect(analysis.status).toContain('1 处冲突以旁注展示')
    expect(analysis.status).toContain('与图形冲突 ×1')
    expect(analysis.units.map((unit) => [unit.id, unit.destination])).toEqual([
      ['p2-b0', 'in-place'],
      ['p2-b1', 'aside'],
    ])
    // Without the opt-in flag the historical whole-page fallback is unchanged.
    const original = analyzeTranslationPage({
      page: page(),
      translated: translatedPage(),
      report: layoutReport([
        { id: 'p2-b0', role: 'heading', outcome: 'placed' },
        { id: 'p2-b1', outcome: 'failed', reason: 'graphics-overlap' },
      ]),
      pending: false,
    })
    expect(original.mode).toBe('continuous')
  })

  it('partial in-place falls back to continuous when nothing was placed or a paragraph straddles a conflict', () => {
    const nonePlaced = analyzeTranslationPage({
      page: page(),
      translated: translatedPage(),
      report: layoutReport([
        { id: 'p2-b0', role: 'heading', outcome: 'failed', reason: 'graphics-overlap' },
        { id: 'p2-b1', outcome: 'failed', reason: 'graphics-overlap' },
      ]),
      pending: false,
      partialInPlace: true,
    })
    expect(nonePlaced.mode).toBe('continuous')
    expect(nonePlaced.badge).toBe('已切换为连续译文')

    const allPlaced = analyzeTranslationPage({
      page: page(),
      translated: translatedPage({
        blocks: [
          { id: 'p2-b0', zh: '标题' },
          { id: 'p2-b1', zh: '第一段。' },
          { id: 'p2-b2', zh: '第二段。' },
        ],
      }),
      report: layoutReport([
        { id: 'p2-b0', role: 'heading', outcome: 'placed' },
        { id: 'p2-b1', outcome: 'placed' },
        { id: 'p2-b2', outcome: 'placed' },
      ]),
      pending: false,
      partialInPlace: true,
    })
    expect(allPlaced.mode).toBe('in-place')

    // Legacy single-line fragments merge into one reading paragraph: if only
    // one of the merged source blocks failed, showing it in place would drop
    // or duplicate text, so the whole page stays continuous.
    let text = ''
    const texts = ['First paragraph line without an ending,', 'second line finishes it.']
    const lines = texts.map((value, index) => {
      const start = index === 0 ? 0 : texts[0]!.length + 1
      return {
        page: 2,
        text: value,
        start,
        end: start + value.length,
        rect: { x: 60, y: 700 - index * 14, width: 300, height: 12 },
        fontSize: 10,
      }
    })
    text = texts.join('\n')
    const straddlePage: ParsedPage = {
      page: 2,
      width: 600,
      height: 800,
      text,
      lines,
      blocks: lines.map((line, index) => ({
        id: `p2-b${index}`,
        page: 2,
        start: line.start,
        end: line.end,
        text: line.text,
        rect: line.rect,
      })),
    }
    const stuck = analyzeTranslationPage({
      page: straddlePage,
      translated: {
        page: 2,
        sourceHash: 'hash',
        updatedAt: '2026-12-20T00:00:00.000Z',
        blocks: [
          { id: 'p2-b0', zh: '第一行没有句号，' },
          { id: 'p2-b1', zh: '第二行把它写完。' },
        ],
      },
      report: layoutReport([
        { id: 'p2-b0', outcome: 'placed' },
        { id: 'p2-b1', outcome: 'failed', reason: 'line-spacing' },
      ]),
      pending: false,
      partialInPlace: true,
    })
    expect(stuck.mode).toBe('continuous')
  })

  it('counts pending and stale ids once each and marks old text as to-update', () => {
    const partial = analyzeTranslationPage({
      page: page(),
      translated: translatedPage({ missingBlockIds: ['p2-b1', 'p2-b2', 'p2-b2'] }),
      report: layoutReport([
        { id: 'p2-b0', outcome: 'placed' },
        { id: 'p2-b1', outcome: 'missing' },
        { id: 'p2-b2', outcome: 'missing' },
      ]),
      pending: false,
    })
    expect(partial.mode).toBe('continuous')
    expect(partial.degraded).toBe(false)
    expect(partial.pendingIds).toEqual(['p2-b1', 'p2-b2'])
    expect(partial.badge).toBe('还有 2 段待译')
    expect(partial.status).toContain('还有 2 段待译')
    expect(partial.units.find((unit) => unit.id === 'p2-b2')?.state).toBe('pending')

    const stale = analyzeTranslationPage({
      page: page(),
      translated: translatedPage({ missingBlockIds: ['p2-b1', 'p2-b1'] }),
      report: layoutReport([
        { id: 'p2-b0', outcome: 'placed' },
        { id: 'p2-b1', outcome: 'placed' },
      ]),
      pending: false,
      error: '模型超时',
    })
    expect(stale.mode).toBe('continuous')
    expect(stale.pendingIds).toEqual(['p2-b1'])
    expect(stale.staleIds).toEqual(['p2-b1'])
    expect(stale.badge).toBe('还有 1 段待译')
    expect(stale.status).toContain('沿用旧译文，待更新')
    expect(stale.status).toContain('翻译中断：模型超时')
    expect(stale.units.find((unit) => unit.id === 'p2-b1')?.state).toBe('stale')
  })

  it('keeps a page in continuous mode once the reader has scrolled or selected it', () => {
    const analysis = analyzeTranslationPage({
      page: page(),
      translated: translatedPage(),
      report: layoutReport([
        { id: 'p2-b0', outcome: 'placed' },
        { id: 'p2-b1', outcome: 'placed' },
      ]),
      pending: false,
      pinnedContinuous: true,
    })
    expect(analysis.mode).toBe('continuous')
    expect(analysis.pinned).toBe(true)
    expect(analysis.degraded).toBe(false)
    expect(analysis.badge).toBe('连续译文')
    expect(analysis.status).toContain('保持当前阅读位置')
  })
})

describe('structured unit state (P1)', () => {
  function structured(): ParsedPage {
    const base = page()
    base.blocks = [
      base.blocks[0]!,
      { ...base.blocks[0]!, id: 'p2-b1', start: 6, end: 26, text: 'First paragraph text.' },
    ]
    return base
  }
  function unitsTranslated(overrides: Partial<TranslatedPage> = {}): TranslatedPage {
    return {
      page: 2,
      sourceHash: 'hash',
      updatedAt: '2026-12-20T00:00:00.000Z',
      blocks: [{ id: 'p2-b1', zh: '第一段。' }],
      units: [
        {
          id: 'p2-b1-u0',
          parentId: 'p2-b1',
          start: 6,
          end: 18,
          role: 'heading',
          zh: '标题',
          sourceText: 'First paragraph',
        },
        {
          id: 'p2-b1-u1',
          parentId: 'p2-b1',
          start: 18,
          end: 25,
          role: 'body',
          zh: '第一段。',
          sourceText: 'text.',
        },
        { id: 'p2-b1-u2', parentId: 'p2-b1', start: 25, end: 26, role: 'body', sourceText: '' },
      ],
      ...overrides,
    }
  }
  function unitReport(outcomes: Array<'placed' | 'missing' | 'failed'>): TranslationLayoutReport {
    return layoutReport(
      outcomes.map((outcome, index) => ({
        id: `p2-b1-u${index}`,
        role: index === 0 ? 'heading' : 'body',
        outcome,
        ...(outcome === 'failed' ? { reason: 'fit-failed' as const } : {}),
      })),
    )
  }

  it('uses unit ids for pending/placed state and ignores parent-block missing ids', () => {
    const analysis = analyzeTranslationPage({
      page: structured(),
      translated: unitsTranslated({
        missingUnitIds: ['p2-b1-u2'],
        missingBlockIds: ['p2-b1'],
      }),
      report: unitReport(['placed', 'placed', 'missing']),
      pending: false,
    })
    expect(analysis.mode).toBe('continuous')
    expect(analysis.pendingIds).toEqual(['p2-b1-u2'])
    expect(analysis.failedIds).toEqual([])
    expect(analysis.placedIds).toEqual(['p2-b1-u0', 'p2-b1-u1'])
    expect(analysis.units.map((unit) => `${unit.id}:${unit.role}:${unit.state}`)).toEqual([
      'p2-b1-u0:heading:translated',
      'p2-b1-u1:body:translated',
      'p2-b1-u2:body:pending',
    ])
    expect(analysis.status).toContain('还有 1 段待译')
  })

  it('marks translated units that are being refreshed as stale', () => {
    const translated = unitsTranslated({ missingUnitIds: ['p2-b1-u1'], missingBlockIds: ['p2-b1'] })
    const tail = translated.units?.[2]
    if (tail !== undefined) tail.zh = '尾注'
    const analysis = analyzeTranslationPage({
      page: structured(),
      translated,
      report: unitReport(['placed', 'placed', 'placed']),
      pending: false,
    })
    expect(analysis.pendingIds).toEqual(['p2-b1-u1'])
    expect(analysis.staleIds).toEqual(['p2-b1-u1'])
    expect(analysis.units.find((unit) => unit.id === 'p2-b1-u1')?.state).toBe('stale')
    expect(analysis.status).toContain('沿用旧译文，待更新')
  })

  it('derives continuous selection boxes with the same unit ids for highlight mapping', () => {
    const analysis = analyzeTranslationPage({
      page: structured(),
      translated: unitsTranslated(),
      report: unitReport(['placed', 'placed', 'missing']),
      pending: false,
    })
    const boxes = continuousSelectionBoxes(analysis)
    expect(boxes.map((box) => box.id)).toEqual(['p2-b1-u0', 'p2-b1-u1'])
    const heading = boxes[0]
    if (heading === undefined) throw new Error('expected heading box')
    expect(heading.heading).toBe(true)
    const mapped = mapTranslatedSelection(heading as never, 0, 2)
    expect(mapped?.quote).toBe('First paragraph')
    const highlight = {
      id: 'h1',
      quote: 'First paragraph',
      page: 2,
      zhQuote: '标题',
      zhBlockId: 'p2-b1-u0',
    } as HighlightEntry
    expect(highlightedRanges(heading as never, [highlight])).toEqual([{ start: 0, end: 2 }])
    // An older Chinese highlight anchored to the parent parsed block still maps
    // into the child unit that contains the quoted text.
    const legacyAnchor = { ...highlight, zhBlockId: 'p2-b1' } as HighlightEntry
    expect(highlightedRanges(heading as never, [legacyAnchor])).toEqual([{ start: 0, end: 2 }])
  })
})

describe('legacy header-only caches and completeness (docs/24)', () => {
  it('never claims in-place with zero body blocks and explains references vs empty', () => {
    const report = layoutReport([{ id: 'p2-b0', role: 'header', outcome: 'retained' }])
    const references = analyzeTranslationPage({
      page: page(),
      translated: translatedPage({
        blocks: [{ id: 'p2-b0', zh: '重复页眉' }],
        hasReferences: true,
        includeReferences: false,
      }),
      report,
      pending: false,
    })
    expect(references.mode).toBe('original')
    expect(references.originalReason).toBe('references')
    expect(references.badge).toBe('原页 · 参考文献')
    expect(references.status).toContain('参考文献')
    expect(references.placedIds).toEqual([])
    expect(references.units).toEqual([])

    const empty = analyzeTranslationPage({
      page: page(),
      translated: translatedPage({
        blocks: [{ id: 'p2-b0', zh: '重复页眉' }],
      }),
      report,
      pending: false,
    })
    expect(empty.mode).toBe('original')
    expect(empty.originalReason).toBe('empty')
    expect(empty.badge).toBe('原页 · 无可译正文')
    expect(empty.status).toContain('无可译正文')
  })

  it('requires the complete placed id set, including after an explicit retry', () => {
    expect(
      isTranslationLayoutComplete(
        layoutReport([
          { id: 'p2-b0', role: 'heading', outcome: 'placed' },
          { id: 'p2-b1', outcome: 'placed' },
        ]),
      ),
    ).toBe(true)
    expect(
      isTranslationLayoutComplete(
        layoutReport([
          { id: 'p2-b0', outcome: 'placed' },
          { id: 'p2-b1', outcome: 'failed', reason: 'erasure-incomplete' },
        ]),
      ),
    ).toBe(false)
    expect(
      isTranslationLayoutComplete(
        layoutReport([{ id: 'p2-b0', role: 'header', outcome: 'retained' }]),
      ),
    ).toBe(false)
  })

  it('surfaces legacy non-prose blocks retained in the original in the status', () => {
    const analysis = analyzeTranslationPage({
      page: page(),
      translated: translatedPage({
        retainedBlockIds: ['p2-b1-label'],
      }),
      report: layoutReport([
        { id: 'p2-b0', role: 'heading', outcome: 'placed' },
        { id: 'p2-b1', outcome: 'placed' },
      ]),
      pending: false,
    })
    expect(analysis.mode).toBe('in-place')
    expect(analysis.retainedOriginalCount).toBe(1)
    expect(analysis.status).toContain('保留原文 1 块')
  })
})

describe('continuous reading paragraph grouping (docs/24)', () => {
  function readingPage(texts: readonly string[], lefts?: readonly number[]): ParsedPage {
    let text = ''
    const lines: ParsedPage['lines'] = []
    const blocks: ParsedPage['blocks'] = []
    texts.forEach((value, index) => {
      const start = text.length
      if (index > 0) text += '\n'
      text += value
      const adjusted = index === 0 ? 0 : start + 1
      const left = lefts?.[index] ?? 60
      const y = 120 - index * 12
      lines.push({
        page: 2,
        text: value,
        start: adjusted,
        end: text.length,
        rect: { x: left, y, width: index === texts.length - 1 ? 120 : 200, height: 10 },
        fontSize: 10,
      })
      blocks.push({
        id: `p2-b${index}`,
        page: 2,
        start: adjusted,
        end: text.length,
        text: value,
        rect: { x: left, y, width: 200, height: 10 },
      })
    })
    return { page: 2, width: 600, height: 800, text, lines, blocks }
  }

  function translatedLines(): TranslatedPage {
    return translatedPage({
      blocks: [
        { id: 'p2-b0', zh: '我们研究' },
        { id: 'p2-b1', zh: '轴承故障诊断' },
        { id: 'p2-b2', zh: '深度学习。' },
        { id: 'p2-b3', zh: '下一段。' },
      ],
    })
  }

  it('joins normal-rhythm line fragments into paragraphs and stops at sentence ends', () => {
    const parsed = readingPage([
      'We study the problem of',
      'bearing fault diagnosis using',
      'deep learning in this work.',
      'The next paragraph starts here.',
    ])
    const analysis = analyzeTranslationPage({
      page: parsed,
      translated: translatedLines(),
      report: layoutReport([
        { id: 'p2-b0', outcome: 'placed' },
        { id: 'p2-b1', outcome: 'placed' },
        { id: 'p2-b2', outcome: 'placed' },
        { id: 'p2-b3', outcome: 'placed' },
      ]),
      pending: false,
    })
    expect(analysis.units).toHaveLength(2)
    expect(analysis.units[0]?.id).toBe('p2-b0')
    expect(analysis.units[0]?.zh).toBe('我们研究轴承故障诊断深度学习。')
    expect(analysis.units[0]?.sourceIds).toEqual(['p2-b0', 'p2-b1', 'p2-b2'])
    expect(analysis.units[0]?.sourceText).toContain('bearing fault diagnosis')
    expect(analysis.units[1]?.id).toBe('p2-b3')
    expect(analysis.placedIds).toEqual(['p2-b0', 'p2-b1', 'p2-b2', 'p2-b3'])
  })

  it('keeps old per-line highlight anchors and selection boxes pointing at internal ids', () => {
    const parsed = readingPage([
      'We study the problem of',
      'bearing fault diagnosis using',
      'deep learning in this work.',
    ])
    const analysis = analyzeTranslationPage({
      page: parsed,
      translated: translatedPage({
        blocks: [
          { id: 'p2-b0', zh: '我们研究' },
          { id: 'p2-b1', zh: '轴承故障诊断' },
          { id: 'p2-b2', zh: '深度学习。' },
        ],
      }),
      report: layoutReport([
        { id: 'p2-b0', outcome: 'placed' },
        { id: 'p2-b1', outcome: 'placed' },
        { id: 'p2-b2', outcome: 'placed' },
      ]),
      pending: false,
    })
    expect(analysis.units).toHaveLength(1)
    const boxes = continuousSelectionBoxes(analysis)
    expect(boxes).toHaveLength(1)
    const box = boxes[0]
    if (box === undefined) throw new Error('expected grouped selection box')
    expect(box.id).toBe('p2-b0')
    expect(box.sourceIds).toEqual(['p2-b0', 'p2-b1', 'p2-b2'])
    expect(box.lines).toEqual(['我们研究轴承故障诊断深度学习。'])
    expect(box.source).toContain('bearing fault diagnosis')
    const oldAnchor = {
      id: 'h1',
      quote: 'bearing fault diagnosis using',
      page: 2,
      zhQuote: '轴承故障诊断',
      zhBlockId: 'p2-b1',
    } as HighlightEntry
    expect(highlightedRanges(box as never, [oldAnchor])).toEqual([{ start: 4, end: 10 }])
    const groupedAnchor = { ...oldAnchor, zhBlockId: 'p2-b0' } as HighlightEntry
    expect(highlightedRanges(box as never, [groupedAnchor])).toEqual([{ start: 4, end: 10 }])
  })

  it('does not group when the next line is indented like a new paragraph', () => {
    const parsed = readingPage(['We study the problem of', 'an indented continuation'], [60, 72])
    const analysis = analyzeTranslationPage({
      page: parsed,
      translated: translatedPage({
        blocks: [
          { id: 'p2-b0', zh: '我们研究' },
          { id: 'p2-b1', zh: '一个缩进续段' },
        ],
      }),
      report: layoutReport([
        { id: 'p2-b0', outcome: 'placed' },
        { id: 'p2-b1', outcome: 'placed' },
      ]),
      pending: false,
    })
    expect(analysis.units.map((unit) => unit.id)).toEqual(['p2-b0', 'p2-b1'])
  })
})
