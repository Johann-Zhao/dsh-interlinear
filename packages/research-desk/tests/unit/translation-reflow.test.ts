import { describe, expect, it } from 'vitest'
import {
  buildReflowContent,
  captionInfoOf,
  clusterGraphics,
  reflowSelectionBoxes,
} from '../../src/client/translation-reflow.js'
import {
  analyzeTranslationPage,
  type TranslationReadingUnit,
  translationToolbarState,
} from '../../src/client/translation-state.js'
import type { ParsedPage, TextBlock, TextLine } from '../../src/shared/documents.js'
import type { TranslatedPage } from '../../src/shared/translate.js'

const W = 600
const H = 800

function rect(x: number, yTop: number, width: number, height: number) {
  // parsed blocks use bottom-left PDF coordinates
  return { x, y: H - yTop - height, width, height }
}

function makePage(blocks: Array<Omit<TextBlock, 'page'>>): ParsedPage {
  let offset = 0
  const placed = blocks.map((block) => {
    const start = offset
    offset += block.text.length + 1
    return { ...block, page: 1, start, end: start + block.text.length }
  })
  const lines: TextLine[] = placed.map((block) => ({
    page: 1,
    text: block.text,
    start: block.start,
    end: block.end,
    rect: block.rect,
    fontSize: 10,
  }))
  const text = placed.map((block) => block.text).join('\n')
  return { page: 1, width: W, height: H, text, lines, blocks: placed }
}

function b(
  id: string,
  text: string,
  x: number,
  yTop: number,
  width: number,
  height: number,
  headingLevel?: 1 | 2 | 3,
): Omit<TextBlock, 'page'> {
  return {
    id,
    start: 0,
    end: text.length,
    text,
    rect: rect(x, yTop, width, height),
    ...(headingLevel === undefined ? {} : { headingLevel }),
  }
}

function unit(
  id: string,
  role: TranslationReadingUnit['role'],
  zh: string | undefined,
  sourceText: string,
  extra: Partial<TranslationReadingUnit> = {},
): TranslationReadingUnit {
  return {
    id,
    role,
    sourceText,
    state: zh === undefined ? 'pending' : 'translated',
    stale: false,
    ...(zh === undefined ? {} : { zh }),
    ...extra,
  }
}

describe('caption lead parsing', () => {
  it('recognises figure/table leads without treating ordinary prose as captions', () => {
    expect(captionInfoOf('Figure 1. We aim to…')).toEqual({ kind: 'figure', label: '图 1' })
    expect(captionInfoOf('Fig. 2: input and output')).toEqual({ kind: 'figure', label: '图 2' })
    expect(captionInfoOf('Table 1. Accuracy (%)')).toEqual({ kind: 'table', label: '表 1' })
    expect(captionInfoOf('Figure 3 shows the architecture.')).toBeUndefined()
  })
})

describe('buildReflowContent', () => {
  const titleBlock = b(
    'p1-b0',
    'Fast-RUA: Post-Training a Real-Time Robot-Use Agent',
    140,
    40,
    320,
    16,
    2,
  )
  const author = b('p1-b1', 'RobotEra Team Institute of Example', 140, 96, 320, 12, 2)
  const link = b('p1-b2', 'Project Page: https://example.org/demo', 160, 114, 280, 10, 2)
  const figureLabel = b('p1-b3', 'Success (%)', 80, 200, 60, 6)
  const caption = b('p1-b4', 'Figure 1. A complete robot figure.', 60, 300, 480, 24)
  const abstractHeading = b('p1-b5', 'Abstract', 150, 340, 60, 12, 1)
  const abstractLine = b(
    'p1-b6',
    'Robot agents have shown promise in manipulation.',
    60,
    366,
    480,
    12,
  )

  it('lays out title, author strip, figure+caption region, then the abstract', () => {
    const page = makePage([
      titleBlock,
      author,
      link,
      figureLabel,
      caption,
      abstractHeading,
      abstractLine,
    ])
    const graphics = [
      // Many tiny bounds inside the figure area: must become one figure crop.
      { x: 0.09, y: 0.19, width: 0.81, height: 0.14 },
      { x: 0.2, y: 0.22, width: 0.2, height: 0.05 },
      { x: 0.5, y: 0.25, width: 0.3, height: 0.04 },
    ]
    const units = [
      unit('p1-b0', 'title', 'Fast-RUA：后训练实时机器人智能体', titleBlock.text),
      unit('p1-b4', 'caption', '图 1. 一个完整的机器人图示。', caption.text),
      unit('p1-b5', 'heading', '摘要', abstractHeading.text),
      unit('p1-b6', 'body', '机器人智能体在操作任务中展现出潜力。', abstractLine.text),
    ]
    const content = buildReflowContent({ page, units, graphics })
    expect(
      content.entries.map((entry) => (entry.kind === 'text' ? entry.unit.id : entry.kind)),
    ).toEqual(['p1-b0', 'frontmatter', 'figure', 'p1-b5', 'p1-b6'])
    const frontmatter = content.entries[1]
    expect(frontmatter?.kind).toBe('frontmatter')
    if (frontmatter?.kind === 'frontmatter') {
      expect(frontmatter.sourceIds).toEqual(['p1-b1', 'p1-b2'])
      // Tight around the two author/link blocks, never covering the title or figure.
      expect(frontmatter.region.y).toBeGreaterThan((40 + 16) / H)
      expect(frontmatter.region.y + frontmatter.region.height).toBeLessThan(300 / H)
    }
    const figure = content.entries[2]
    expect(figure?.kind).toBe('figure')
    if (figure?.kind === 'figure') {
      expect(figure.caption?.id).toBe('p1-b4')
      expect(figure.captionPosition).toBe('below')
      expect(figure.region.x).toBeCloseTo(0.082, 3)
      expect(figure.label).toBe('图 1')
      // The figure crop covers the drawings but stops before the caption.
      expect((figure.region.y + figure.region.height) * H).toBeLessThan(300)
      expect(figure.sourceIds).toContain('p1-b3')
    }
    expect(content.captionIds).toEqual(['p1-b4'])
    // The caption is not emitted twice.
    expect(
      content.entries.some((entry) => entry.kind === 'text' && entry.unit.id === 'p1-b4'),
    ).toBe(false)
  })

  it('clips the running-header separator out of a top figure region', () => {
    const header = b(
      'p2-b0',
      'Fast-RUA: Post-Training a Real-Time Robot-Use Agent',
      190,
      24,
      220,
      9,
    )
    const label = b('p2-b1', 'Chart label', 80, 80, 80, 6)
    const cap = b('p2-b2', 'Figure 9. Top figure.', 60, 150, 480, 20)
    const page: ParsedPage = {
      ...makePage([header, label, cap]),
      page: 2,
      lines: makePage([header, label, cap]).lines.map((line) => ({ ...line, page: 2 })),
    }
    // Header rule (y≈46..52) is clustered with the figure below it.
    const graphics = [{ x: 0.086, y: 47 / H, width: 0.81, height: 0.12 }]
    const content = buildReflowContent({
      page,
      units: [unit('p2-b2', 'caption', '图 9. 顶部图。', cap.text)],
      graphics,
    })
    const figure = content.entries.find((entry) => entry.kind === 'figure')
    expect(figure?.kind).toBe('figure')
    if (figure?.kind === 'figure') {
      // Header text bottom is 33px; region starts below header + rule and
      // before the chart label at 80px.
      expect(figure.region.y * H).toBeGreaterThan(33 + 6)
      expect(figure.region.y * H).toBeLessThan(80)
    }
  })

  it('attaches legacy caption continuation blocks and stops at the caption sentence end', () => {
    const cap = b('p4-b12', 'Figure 3. Post-training and deployment. We col-', 50, 500, 500, 26)
    const continuation = b(
      'p4-b15',
      'lect the missing digit with a marker (Figure 6A).',
      55,
      528,
      300,
      10,
    )
    const body = b(
      'p4-b16',
      'We apply online reinforcement learning in LIBERO experiments.',
      55,
      560,
      230,
      22,
    )
    const page: ParsedPage = {
      ...makePage([cap, continuation, body]),
      page: 4,
      lines: makePage([cap, continuation, body]).lines.map((line) => ({ ...line, page: 4 })),
    }
    const units = [
      unit('p4-b12', 'caption', '图 3. 后训练与部署。我们收', cap.text),
      unit('p4-b15', 'body', '集缺失的数字并用马克笔标记（图 6A）。', continuation.text),
      unit('p4-b16', 'body', '在 LIBERO 中应用在线强化学习。', body.text),
    ]
    const content = buildReflowContent({ page, units, graphics: [] })
    const texts = content.entries.filter((entry) => entry.kind === 'text')
    expect(texts.map((entry) => (entry.kind === 'text' ? entry.unit.id : ''))).toEqual([
      'p4-b12',
      'p4-b16',
    ])
    const merged = texts[0]?.kind === 'text' ? texts[0].unit : undefined
    expect(merged?.zh).toContain('我们收集缺失的数字')
    expect(merged?.sourceIds).toEqual(['p4-b12', 'p4-b15'])
    // The merged unit is what selection/highlight mapping uses.
    const boxes = reflowSelectionBoxes(content)
    expect(boxes.find((box) => box.id === 'p4-b12')?.sourceIds).toContain('p4-b15')
    expect(boxes.find((box) => box.id === 'p4-b12')?.translated).toContain('集缺失的数字')
  })

  it('joins an open legacy paragraph across a column break only on a verified hyphen', () => {
    const leftA = b('p1-b44', 'Robot agents have shown promise in manipulation,', 50, 600, 230, 10)
    const leftB = b('p1-b45', 'including calculations involv-', 50, 612, 230, 10)
    const rightA = b('p1-b58', 'ing camera intrinsics and geometry.', 320, 600, 230, 10)
    const rightB = b('p1-b59', 'We enable direct tool calls.', 320, 612, 230, 10)
    const page = makePage([leftA, leftB, rightA, rightB])
    const units = [
      unit('p1-b44', 'body', '机器人智能体已展现潜力，', leftA.text, {
        sourceIds: ['p1-b44', 'p1-b45'],
        zh: '机器人智能体已展现潜力，包括涉及',
        sourceText: `${leftA.text} ${leftB.text}`,
      }),
      unit('p1-b58', 'body', '相机内参与几何。', rightA.text, { sourceIds: ['p1-b58', 'p1-b59'] }),
    ]
    const content = buildReflowContent({ page, units, graphics: [] })
    const textEntries = content.entries.filter((entry) => entry.kind === 'text')
    expect(textEntries).toHaveLength(1)
    const merged = textEntries[0]?.kind === 'text' ? textEntries[0].unit : undefined
    expect(merged?.sourceIds).toEqual(['p1-b44', 'p1-b45', 'p1-b58', 'p1-b59'])
    expect(merged?.zh).toContain('包括涉及相机内参')
  })

  it('does not merge across a numbered section heading or an interleaved equation', () => {
    const a = b('p3-b1', 'First paragraph ends without punctuation and', 60, 100, 230, 20)
    const heading = b('p3-b2', '2. Related Works', 60, 124, 120, 12)
    const c = b('p3-b3', 'Another paragraph about the same domain perhaps', 60, 146, 230, 20)
    const formula = b('p3-b4', 'L = - sum_i y_i log p_i', 60, 170, 200, 14)
    const d = b('p3-b5', 'where p is the predicted distribution and', 60, 190, 230, 20)
    const page = makePage([a, heading, c, formula, d])
    const units = [
      unit('p3-b1', 'body', '第一段没有句号', a.text),
      unit('p3-b2', 'heading', '2. 相关工作', heading.text),
      unit('p3-b3', 'body', '另一段正文没有标点', c.text),
      unit('p3-b5', 'body', '其中 p 是预测分布', d.text),
    ]
    const content = buildReflowContent({ page, units, graphics: [] })
    const ids = content.entries.flatMap((entry) =>
      entry.kind === 'text' ? [entry.unit.id] : [entry.kind],
    )
    // The heading stays separate; the equation is preserved as an original crop
    // between the two prose units instead of being swallowed by a merge.
    expect(ids).toEqual(['p3-b1', 'p3-b2', 'p3-b3', 'original', 'p3-b5'])
  })

  it('groups table drawings and untranslated table text below a table caption', () => {
    const cap = b('p8-b5', 'Table 2. Zero-shot success rates across tasks.', 310, 70, 230, 20)
    const head = b('p8-b6', 'Task Qwen Fast-RUA', 330, 110, 190, 12)
    const row = b('p8-b7', 'Drawers 0 50', 330, 130, 190, 12)
    const next = b('p8-b9', 'Rising from 18.3% to 42.1% across model sizes.', 310, 260, 230, 30)
    const page = makePage([cap, head, row, next])
    const units = [
      unit('p8-b5', 'caption', '表 2. 零样本成功率。', cap.text),
      unit('p8-b9', 'body', '从 18.3% 上升到 42.1%。', next.text),
    ]
    const content = buildReflowContent({
      page,
      units,
      graphics: [
        { x: 0.53, y: 0.33, width: 0.34, height: 0.012 },
        { x: 0.53, y: 0.17, width: 0.34, height: 0.012 },
      ],
    })
    const table = content.entries.find((entry) => entry.kind === 'table')
    expect(table?.kind).toBe('table')
    if (table?.kind === 'table') {
      expect(table.caption?.id).toBe('p8-b5')
      expect(table.captionPosition).toBe('above')
      expect(table.sourceIds).toEqual(expect.arrayContaining(['p8-b6', 'p8-b7']))
      // The next translated paragraph is NOT part of the table crop.
      expect(table.region.y + table.region.height).toBeLessThan(260 / H)
      expect(table.region.y).toBeGreaterThan((70 + 20) / H - 0.01)
    }
  })

  it('keeps a whole formula as one original region and drops a prose fragment that duplicates translated text', () => {
    const intro = b(
      'p5-b1',
      'We minimize the following objective over the dataset.',
      60,
      100,
      230,
      40,
    )
    const math1 = b('p5-b2', 'L = -', 80, 150, 40, 10)
    const math2 = b('p5-b3', '1/2', 122, 146, 0, 20)
    const math3 = b('p5-b4', '∑_s (1/Ts) ∑_t log pθ(y_t | h_t). (2)', 126, 150, 160, 10)
    const after = b('p5-b5', 'Normalizing within each source gives equal weight.', 60, 190, 230, 24)
    const tail = b('p5-b6', 'tile, it reads and solves for x = 4', 60, 270, 40, 20)
    const page = makePage([intro, math1, math2, math3, after, tail])
    const units = [
      unit('p5-b1', 'body', '我们最小化以下目标。', intro.text),
      unit('p5-b5', 'body', '在每个来源内部归一化。', after.text, {
        sourceText: `${after.text} ${tail.text}`,
      }),
    ]
    const content = buildReflowContent({ page, units, graphics: [] })
    const originals = content.entries.filter((entry) => entry.kind === 'original')
    expect(originals).toHaveLength(1)
    if (originals[0]?.kind === 'original') {
      expect(originals[0].sourceIds).toEqual(['p5-b2', 'p5-b3', 'p5-b4'])
      expect(originals[0].label).toBe('公式 · 原文')
    }
    const ids = content.entries.map((entry) => (entry.kind === 'text' ? entry.unit.id : entry.kind))
    expect(ids).toEqual(['p5-b1', 'original', 'p5-b5'])
  })

  it('keeps pending units as placeholders instead of dropping them from the reading order', () => {
    const body = b('p1-b44', 'A pending paragraph that still needs translation.', 60, 600, 480, 14)
    const page = makePage([body])
    const units = [unit('p1-b44', 'body', undefined, body.text, { state: 'pending' })]
    const content = buildReflowContent({ page, units, graphics: [] })
    expect(content.entries).toHaveLength(1)
    expect(content.entries[0]?.kind === 'text' && content.entries[0].unit.state).toBe('pending')
    expect(reflowSelectionBoxes(content)).toEqual([])
  })
})

describe('clusterGraphics', () => {
  it('merges nearby drawing bounds and keeps far groups separate', () => {
    const clusters = clusterGraphics([
      { x: 0.1, y: 0.1, width: 0.2, height: 0.1 },
      { x: 0.3, y: 0.12, width: 0.1, height: 0.1 },
      { x: 0.1, y: 0.6, width: 0.2, height: 0.1 },
      { x: 0.0, y: 0.0, width: 0, height: 0 },
    ])
    expect(clusters).toHaveLength(2)
    expect(clusters.map((cluster) => cluster.count)).toEqual([2, 1])
  })
})

describe('role inference without a measured text layer', () => {
  it('gives cached title/heading/caption units their real roles before layout', () => {
    // A real paper title sits below the running-header zone (top 8% of page).
    const title = b(
      'p1-b0',
      'Fast-RUA: Post-Training a Real-Time Robot-Use Agent',
      140,
      70,
      320,
      16,
      2,
    )
    const author = b('p1-b1', 'RobotEra Team Tsinghua University', 140, 112, 320, 12, 2)
    const caption = b('p1-b4', 'Figure 1. A complete robot figure.', 60, 300, 480, 24)
    const heading = b('p1-b5', 'Abstract', 150, 340, 60, 12, 1)
    const body = b('p1-b6', 'Robot agents have shown promise in manipulation.', 60, 366, 480, 12)
    const page = makePage([title, author, caption, heading, body])
    const translated: TranslatedPage = {
      page: 1,
      sourceHash: 'x',
      updatedAt: '2026-12-21T00:00:00.000Z',
      blocks: [
        { id: 'p1-b0', zh: 'Fast-RUA：后训练实时机器人智能体' },
        { id: 'p1-b4', zh: '图 1. 一个完整的机器人图示。' },
        { id: 'p1-b5', zh: '摘要' },
        { id: 'p1-b6', zh: '机器人智能体在操作任务中展现出潜力。' },
      ],
      retainedBlockIds: ['p1-b1'],
    }
    // Note: no `report` (and no measured text layer) is supplied on purpose.
    const analysis = analyzeTranslationPage({ page, translated, pending: false })
    const roles = new Map(analysis.units.map((entry) => [entry.id, entry.role]))
    expect(analysis.mode).toBe('continuous')
    expect(roles.get('p1-b0')).toBe('title')
    expect(roles.get('p1-b4')).toBe('caption')
    expect(roles.get('p1-b5')).toBe('heading')
    expect(roles.get('p1-b6')).toBe('body')
  })
})

describe('translationToolbarState', () => {
  const base = analyzeTranslationPage({
    page: makePage([b('p1-b1', 'Body text here.', 60, 100, 300, 12)]),
    translated: undefined,
    pending: true,
  })
  it('shows one compact progress sentence', () => {
    expect(
      translationToolbarState(
        { ...base, mode: 'continuous', pendingIds: ['a', 'b', 'c'] },
        true,
        undefined,
        'reflow',
      ),
    ).toEqual({
      label: '正在翻译 · 还剩 3 段',
      tone: 'busy',
    })
    expect(
      translationToolbarState(
        { ...base, mode: 'continuous', pendingIds: ['a', 'b'] },
        false,
        '超时',
        'reflow',
      ),
    ).toEqual({
      label: '2 段待重试',
      tone: 'warn',
    })
    expect(
      translationToolbarState(
        { ...base, mode: 'continuous', pendingIds: [] },
        false,
        undefined,
        'reflow',
      ),
    ).toEqual({
      label: '已完成',
      tone: 'ok',
    })
    expect(
      translationToolbarState(
        { ...base, mode: 'continuous', pendingIds: [], degraded: true, detail: '与图形冲突 ×1' },
        false,
        undefined,
        'original',
      ),
    ).toEqual({
      label: '已切换为连续译文',
      tone: 'warn',
    })
  })
})
