import { describe, expect, it } from 'vitest'
import {
  type FallbackRunInput,
  selectFallbackRuns,
  sourceLineBoxes,
} from '../../src/client/translation-fallback.js'
import {
  layoutTranslationText,
  locateNormalizedText,
  normalizeTranslationText,
  translationGeometryDetailed,
} from '../../src/client/translation-layout.js'
import type { ParsedPage, TextBlock, TextLine } from '../../src/shared/documents.js'
import {
  analyzePageStructure,
  isHeadingBlock,
  isRunningHeaderOrFooter,
  linesOfBlock,
  segmentTranslationBlock,
} from '../../src/shared/translation-structure.js'

interface LineSpec {
  text: string
  x: number
  y: number
  size?: number
}

function makePage(specs: LineSpec[], pageNumber = 3): ParsedPage {
  let text = ''
  const lines: TextLine[] = []
  for (const spec of specs) {
    if (text.length > 0) text += '\n'
    const start = text.length
    text += spec.text
    const end = text.length
    const size = spec.size ?? 10
    lines.push({
      page: pageNumber,
      text: spec.text,
      start,
      end,
      rect: {
        x: spec.x,
        y: spec.y,
        width: Math.min(240, spec.text.length * size * 0.5),
        height: size,
      },
      fontSize: size,
    })
  }
  return { page: pageNumber, width: 612, height: 792, text, lines, blocks: [] }
}

function blockFor(page: ParsedPage, id: string, text: string, from: number, to: number): TextBlock {
  const lines = page.lines.slice(from, to + 1)
  const first = lines[0] as TextLine
  const top = Math.max(...lines.map((line) => line.rect.y + line.rect.height))
  const bottom = Math.min(...lines.map((line) => line.rect.y))
  const left = Math.min(...lines.map((line) => line.rect.x))
  const right = Math.max(...lines.map((line) => line.rect.x + line.rect.width))
  return {
    id,
    page: page.page,
    start: first.start,
    end: lines.at(-1)?.end ?? first.end,
    text,
    rect: { x: left, y: bottom, width: right - left, height: top - bottom },
  }
}

/** Anonymous dual-column geometry mirroring the Fast-RUA heading/paragraph rhythm. */
function dualColumnPage(): ParsedPage {
  const header = [
    { text: 'Fast-RUA: Post-Training a Real-Time Robot-Use Agent', x: 192, y: 737.9, size: 9 },
  ]
  const left: LineSpec[] = [
    { text: '2. Related Works', x: 55.4, y: 491.6, size: 12 },
    { text: '2.1. Robot-Use Agents', x: 55.4, y: 472.2 },
    { text: 'End-to-end visuomotor policies execute tasks', x: 55.4, y: 453.5 },
    { text: 'rapidly and depend on domain-specific data.', x: 55.4, y: 441.5 },
    { text: 'Prior works improve spatial grounding with', x: 55.4, y: 423.5 },
    { text: 'libraries and perception tools for robots.', x: 55.4, y: 411.5 },
  ]
  const right: LineSpec[] = [
    { text: '2.2. Agentic Post-Training with SFT and RL', x: 307.4, y: 567.9 },
    { text: 'Multi-turn post-training combining SFT with online RL', x: 307.4, y: 549.2 },
    { text: 'has driven rapid progress in computer-use agents.', x: 307.4, y: 537.2 },
    { text: 'Embodied control faces a sharp speed dilemma.', x: 307.4, y: 519.2 },
    { text: 'Length penalties still converge slowly in practice.', x: 307.4, y: 507.2 },
  ]
  const footer: LineSpec[] = [{ text: '3', x: 295.9, y: 52, size: 10 }]
  return makePage([...header, ...left, ...right, ...footer])
}

describe('page structure analysis (anonymous dual-column geometry)', () => {
  it('detects columns, typical gaps and section headings', () => {
    const page = dualColumnPage()
    const structure = analyzePageStructure(page)
    expect(structure.twoColumn).toBe(true)
    expect(structure.bodySize).toBeCloseTo(10, 5)
    expect(structure.normalGap).toBeCloseTo(2, 5)
    const headings = structure.lines
      .filter((line) => line.heading)
      .map((line) => page.lines[line.index]?.text)
    expect(headings).toEqual([
      '2. Related Works',
      '2.1. Robot-Use Agents',
      '2.2. Agentic Post-Training with SFT and RL',
    ])
  })

  it('segments a heading+paragraph legacy block at headings and reliable paragraph breaks', () => {
    const page = dualColumnPage()
    const structure = analyzePageStructure(page)
    const b32 = blockFor(
      page,
      'p3-b32',
      page.lines
        .slice(1, 7)
        .map((line) => line.text)
        .join(' '),
      1,
      6,
    )
    const segments = segmentTranslationBlock(page, b32, structure)
    expect(segments.map((segment) => segment.role)).toEqual(['heading', 'heading', 'body', 'body'])
    expect(segments[0]?.text).toBe('2. Related Works')
    expect(segments[1]?.text).toBe('2.1. Robot-Use Agents')
    expect(segments[2]?.text.split('\n')).toHaveLength(2)
    expect(segments[3]?.text.split('\n')).toHaveLength(2)

    const b33 = blockFor(
      page,
      'p3-b33',
      page.lines
        .slice(7, 12)
        .map((line) => line.text)
        .join(' '),
      7,
      11,
    )
    const rightSegments = segmentTranslationBlock(page, b33, structure)
    expect(rightSegments.map((segment) => segment.role)).toEqual(['heading', 'body', 'body'])
    expect(rightSegments[2]?.text.startsWith('Embodied control')).toBe(true)
  })

  it('rejects decimals, citations and indented list items as headings', () => {
    const page = makePage([
      {
        text: '3.14 is the ratio of circumference to diameter in this measurement.',
        x: 54,
        y: 700,
      },
      { text: 'It appears in ordinary prose that continues on the next line.', x: 54, y: 688 },
      { text: '2. Related Works', x: 54, y: 650, size: 12 },
      { text: '1. Carefully read the title and abstract first', x: 65, y: 625 },
      { text: '2. Read the section headings but ignore details', x: 65, y: 615 },
      { text: 'References', x: 54, y: 580, size: 12 },
    ])
    const structure = analyzePageStructure(page)
    const headingTexts = structure.lines
      .filter((line) => line.heading)
      .map((line) => page.lines[line.index]?.text)
    expect(headingTexts).toEqual(['2. Related Works', 'References'])
    expect(structure.lines[0]?.heading).toBe(false)
    // Indented numbered items still open a new list segment (but are not bold headings).
    const list = blockFor(page, 'p1-b9', page.lines[3]?.text ?? '', 3, 4)
    expect(linesOfBlock(page, list)).toHaveLength(2)
    const segments = segmentTranslationBlock(page, list, structure)
    expect(segments).toHaveLength(2)
    expect(segments.every((segment) => segment.role === 'list')).toBe(true)
  })

  it('marks single-line headings and running headers/footers', () => {
    const page = dualColumnPage()
    const structure = analyzePageStructure(page)
    const heading = blockFor(page, 'p3-b1', '2. Related Works', 1, 1)
    expect(isHeadingBlock(page, heading, structure)).toBe(true)
    const header = blockFor(page, 'p3-b0', page.lines[0]?.text ?? '', 0, 0)
    expect(isRunningHeaderOrFooter(page, header, structure)).toBe(true)
    const footer = blockFor(page, 'p3-b35', '3', page.lines.length - 1, page.lines.length - 1)
    expect(isRunningHeaderOrFooter(page, footer, structure)).toBe(true)
    const body = blockFor(page, 'p3-b31', page.lines[3]?.text ?? '', 3, 3)
    expect(isRunningHeaderOrFooter(page, body, structure)).toBe(false)
  })
})

describe('line rhythm thresholds and failure reasons', () => {
  const run = (top: number, height = 12) => ({ left: 20, top, width: 200, height })
  it('accepts 1.94x line spacing and reports line-spacing just above 1.95x', () => {
    // Two 10px-font lines: centre distance = 10 + gap(2) vs 1.94*10.
    const below = translationGeometryDetailed([run(0, 10), run(19.4, 10)], 10, 10)
    expect(below.geometry).toBeDefined()
    const above = translationGeometryDetailed([run(0, 10), run(19.6, 10)], 10, 10)
    expect(above.geometry).toBeUndefined()
    expect(above.reason).toBe('line-spacing')
  })

  it('reports column jumps and size/spacing-boundary failures separately', () => {
    const columnJump = translationGeometryDetailed(
      [run(0, 10), { ...run(0, 10), left: 260 }],
      10,
      10,
    )
    expect(columnJump.reason).toBe('column-jump')
    const isolated = translationGeometryDetailed([{ ...run(0, 10), width: 4 }], 10, 10)
    expect(isolated.reason).toBe('glyph-alignment')
    expect(translationGeometryDetailed([]).reason).toBe('invalid-input')
  })

  it('distinguishes missing and repeated normalized text', () => {
    const page = normalizeTranslationText('2. Related Works ... 2. Related Works')
    expect(locateNormalizedText(normalizeTranslationText('only one heading'), 'Heading')).toEqual({
      reason: 'text-missing',
    })
    expect(locateNormalizedText(page, 'Related Works')).toEqual({ reason: 'text-ambiguous' })
    expect(locateNormalizedText(page, 'not there').reason).toBe('text-missing')
  })

  it('keeps a minimum readable body font relative to the source size', () => {
    const measure = (text: string, size: number) => [...text].length * size
    // At 80% of the source font the paragraph cannot fit the tight box.
    const tooTight = layoutTranslationText(
      '这是一段不能压缩到过小字号的正文。',
      { width: 90, height: 9 },
      10,
      measure,
      false,
      8,
    )
    expect(tooTight).toBeUndefined()
    // With enough height the same floor passes.
    const readable = layoutTranslationText(
      '这是一段不能压缩到过小字号的正文。',
      { width: 200, height: 30 },
      10,
      measure,
      false,
      8,
    )
    expect(readable?.fontSize ?? 0).toBeGreaterThanOrEqual(8)
  })
})

describe('region fallback built from real glyph runs', () => {
  function fallbackPage(): ParsedPage {
    const page = makePage(
      [
        { text: 'alpha beta', x: 60, y: 700, size: 20 },
        { text: 'gamma delta', x: 60, y: 670, size: 20 },
        { text: 'other text', x: 60, y: 600, size: 20 },
      ],
      9,
    )
    page.width = 600
    page.height = 800
    page.blocks = [
      blockFor(page, 'p9-b1', 'alpha beta', 0, 0),
      blockFor(page, 'p9-b2', 'gamma delta', 1, 1),
      blockFor(page, 'p9-b3', 'other text', 2, 2),
    ]
    return page
  }
  const lineBoxes = () => {
    const page = fallbackPage()
    return { page, boxes: sourceLineBoxes(page, ['p9-b1', 'p9-b2'], 300, 400) }
  }
  // The parsed lines map to overlay boxes: (30,40,150,10) and (30,55,140,10).
  const glyph = (text: string, left: number, top: number, width = 24): FallbackRunInput => ({
    rect: { left, top: top + 1, width, height: 7 },
    text,
    rotated: false,
    fontSize: 9,
  })

  it('uses parsed line rectangles as candidate regions and real glyph strips for geometry', () => {
    const { page, boxes } = lineBoxes()
    expect(page.blocks).toHaveLength(3)
    expect(boxes).toHaveLength(2)
    const runs = [
      glyph('alpha', 30, 41, 22),
      glyph(' ', 52, 41, 3),
      glyph('beta', 55, 41, 20),
      glyph('gamma', 30, 56, 30),
      glyph('delta', 61, 56, 25),
    ]
    const selected = selectFallbackRuns(boxes.slice(0, 2), runs, 'alpha beta gamma delta')
    expect(selected.reason).toBeUndefined()
    // The whitespace-only run is ignored; real glyph runs keep their strips.
    expect(selected.runIndexes).toEqual([0, 2, 3, 4])
    // Geometry is built from glyph ink boxes (height 7), not parsed line height 10.
    expect(selected.geometry?.eraseRects).toHaveLength(2)
    expect(selected.geometry?.eraseRects[0]?.height).toBe(7)
    expect(selected.geometry?.sourceFontSize).toBe(9)
  })

  it('matches only the sent fragment of a filtered caption', () => {
    const { boxes } = lineBoxes()
    const runs = [
      glyph('alpha', 30, 41, 22),
      glyph('beta', 55, 41, 20),
      glyph('gamma', 30, 56, 30),
      glyph('delta', 61, 56, 25),
    ]
    const selected = selectFallbackRuns(boxes.slice(0, 2), runs, 'alpha beta')
    expect(selected.reason).toBeUndefined()
    expect(selected.runIndexes).toEqual([0, 1])
    expect(selected.geometry?.eraseRects).toHaveLength(1)
  })

  it('merges same-parsed-line glyph runs across a wide gap instead of rejecting column-jump', () => {
    const { boxes } = lineBoxes()
    // Gap between runs is 8 px (> 0.85 * lineHeight), but both centers are
    // inside the same parsed line region (right edge 80).
    const runs = [glyph('alpha', 30, 41, 22), glyph('beta', 60, 41, 15)]
    const selected = selectFallbackRuns(boxes.slice(0, 1), runs, 'alpha beta')
    expect(selected.reason).toBeUndefined()
    expect(selected.runIndexes).toEqual([0, 1])
    expect(selected.geometry?.eraseRects).toHaveLength(1)
    expect(selected.geometry?.eraseRects[0]).toMatchObject({ left: 30, width: 45, height: 7 })
  })

  it('rejects rotated glyphs, unrelated glyphs and unresolvable duplicates', () => {
    const { boxes } = lineBoxes()
    const base = [glyph('alpha', 30, 41, 22), glyph('beta', 55, 41, 20)]
    expect(
      selectFallbackRuns(
        boxes.slice(0, 1),
        [{ ...base[0]!, rotated: true }, base[1]!],
        'alpha beta',
      ).reason,
    ).toBe('rotated')
    expect(
      selectFallbackRuns(boxes.slice(0, 1), [base[0]!, glyph('zzz', 55, 41, 20)], 'alpha beta')
        .reason,
    ).toBe('not-matching')
    // An unrelated run that precedes otherwise matching glyphs poisons the region.
    expect(
      selectFallbackRuns(
        boxes.slice(0, 1),
        [glyph('zzz', 30, 41, 12), base[0]!, base[1]!],
        'alpha beta',
      ).reason,
    ).toBe('unrelated-glyphs')
    expect(selectFallbackRuns(boxes.slice(0, 1), [base[0]!], 'alpha beta').reason).toBe(
      'not-matching',
    )
    // Two identical fragments inside the parsed line region cannot be disambiguated.
    const duplicate = [glyph('alpha', 30, 41, 22), glyph('alpha', 200, 41, 22)]
    expect(selectFallbackRuns([{ ...boxes[0]!, width: 250 }], duplicate, 'alpha').reason).toBe(
      'ambiguous',
    )
  })
})
