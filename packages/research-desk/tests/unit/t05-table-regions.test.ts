import { describe, expect, it } from 'vitest'
import {
  attachMedia,
  type BilingualRawItem,
  bilingualSourceUnits,
  buildBilingualModel,
} from '../../src/client/bilingual/model.js'
import {
  applyTableContinuationLinks,
  associateTableCaptions,
  associateTableContinuations,
  type BilingualTableLineEvidence,
  detectTableRegions,
  recognizeTableCaption,
  tableCaptionKind,
} from '../../src/client/bilingual/table-regions.js'

function line(
  str: string,
  x: number,
  baseline: number,
  size = 10,
  width = Math.max(4, str.length * size * 0.5),
  fontName = 'body',
): BilingualRawItem {
  return { str, transform: [size, 0, 0, size, x, baseline], width, height: size, fontName }
}

function alignedRows(startBaseline = 130): BilingualRawItem[] {
  return [
    line('Model', 100, startBaseline, 10, 25),
    line('Acc.', 205, startBaseline, 10, 25),
    line('Latency', 265, startBaseline, 10, 35),
    line('Fast-RUA', 100, startBaseline + 15, 10, 40),
    line('84.10', 205, startBaseline + 15, 10, 25),
    line('12.30', 265, startBaseline + 15, 10, 25),
    line('Baseline', 100, startBaseline + 30, 10, 40),
    line('70.25', 205, startBaseline + 30, 10, 25),
    line('18.40', 265, startBaseline + 30, 10, 25),
    line('Ablation', 100, startBaseline + 45, 10, 40),
    line('61.40', 205, startBaseline + 45, 10, 25),
    line('21.80', 265, startBaseline + 45, 10, 25),
  ]
}

function tablePage(
  page: number,
  caption: string,
  options: { captionBaseline?: number; rowBaseline?: number; captionX?: number } = {},
) {
  const captionBaseline = options.captionBaseline ?? 100
  const captionX = options.captionX ?? 183
  const items: BilingualRawItem[] = [
    line(caption, captionX, captionBaseline, 10, 35),
    ...alignedRows(options.rowBaseline ?? captionBaseline + 30),
  ]
  return buildBilingualModel({ page, width: 612, height: 792, items })
}

function rect(x: number, y: number, width: number, height: number) {
  return { x: x / 612, y: y / 792, width: width / 612, height: height / 792 }
}

describe('T05 bare table captions', () => {
  it('recognizes Table 2 / Table S11 / Table 2 (continued) as independent lines', () => {
    for (const [index, caption] of ['Table 2', 'Table S11', 'Table 2 (continued)'].entries()) {
      const model = tablePage(8 + index, caption)
      const captions = model.blocks.filter((block) => block.kind === 'caption')
      expect(captions).toHaveLength(1)
      expect(captions[0]?.text).toBe(caption)
      expect(captions[0]?.id).toBe(`p${8 + index}-b0`)
      // Caption classification doesn't lose the table's numeric lines as prose
      // in the base model; attachMedia below removes them only when cropping.
      expect(tableCaptionKind(caption)).toBe(
        caption.includes('continued') ? 'continued-label' : 'bare-label',
      )
      const rebuilt = tablePage(8 + index, caption)
      expect(rebuilt.blocks.map((block) => [block.id, block.kind, block.text])).toEqual(
        model.blocks.map((block) => [block.id, block.kind, block.text]),
      )
    }
  })

  it('keeps prose mentions and wrapped reference lines as paragraphs', () => {
    const mention = line(
      'Table 2 summarizes the results on all held-out benchmarks.',
      72,
      120,
      10,
      340,
    )
    const chineseMention = line('见 Table 2', 72, 136, 10, 58)
    const mentionModel = buildBilingualModel({
      page: 3,
      width: 612,
      height: 792,
      items: [mention, chineseMention],
    })
    expect(mentionModel.blocks.filter((block) => block.kind === 'caption')).toHaveLength(0)
    const mentionText = mentionModel.blocks.map((block) => block.text).join('\n')
    expect(mentionText).toContain('Table 2 summarizes')
    expect(mentionText).toContain('见 Table 2')

    const wrapped = buildBilingualModel({
      page: 3,
      width: 612,
      height: 792,
      items: [
        line('The detailed comparison appears in', 72, 120, 10, 180),
        line('Table 2', 218, 133, 10, 35),
        line('for all held-out evaluation settings.', 72, 146, 10, 180),
      ],
    })
    expect(wrapped.blocks.filter((block) => block.kind === 'caption')).toHaveLength(0)
    expect(wrapped.blocks.some((block) => block.kind === 'paragraph')).toBe(true)
  })

  it('does not accept a plain standalone label without typography or table evidence', () => {
    const model = buildBilingualModel({
      page: 3,
      width: 612,
      height: 792,
      items: [line('Table 2', 100, 120, 10, 35)],
    })
    expect(model.blocks.filter((block) => block.kind === 'caption')).toHaveLength(0)
    expect(model.blocks[0]?.kind).toBe('paragraph')
    expect(model.blocks[0]?.text).toBe('Table 2')
  })

  it('keeps caption recognition conservative when no table rows support it', () => {
    const evidence: BilingualTableLineEvidence = {
      text: 'Table 2',
      x: 100,
      right: 135,
      baseline: 120,
      top: 111,
      bottom: 123,
      fontSize: 10,
      fontName: 'body',
      lane: 'full',
    }
    expect(
      recognizeTableCaption(evidence, {
        width: 612,
        height: 792,
        bodyFontSize: 10,
        bodyFontName: 'body',
        lines: [evidence],
      }),
    ).toBeUndefined()
    expect(
      recognizeTableCaption(
        { ...evidence, text: 'Table 2 summarizes this.' },
        {
          width: 612,
          height: 792,
          bodyFontSize: 10,
          bodyFontName: 'body',
          lines: [evidence],
        },
      ),
    ).toBeUndefined()
  })
})

describe('T05 table regions and media integration', () => {
  it('detects aligned numeric rows without graphics and attaches a table crop', () => {
    const base = tablePage(8, 'Table 2')
    const regions = detectTableRegions({
      page: 8,
      width: 612,
      height: 792,
      bodyFontSize: base.bodyFontSize,
      columns: base.columns,
      lines: base.tableLines ?? [],
    })
    expect(regions).toHaveLength(1)
    expect(regions[0]?.basis).toBe('aligned')
    expect(regions[0]?.rowCount).toBeGreaterThanOrEqual(4)
    expect(regions[0]?.numericRows).toBeGreaterThanOrEqual(3)
    expect(regions[0]?.columns.length).toBeGreaterThanOrEqual(2)
    expect(regions[0]?.x).toBeLessThanOrEqual(100)
    expect((regions[0]?.x ?? 0) + (regions[0]?.width ?? 0)).toBeGreaterThanOrEqual(300)

    const model = attachMedia(base, [])
    const tables = model.blocks.filter((block) => block.kind === 'table')
    const captions = model.blocks.filter((block) => block.kind === 'caption')
    expect(tables).toHaveLength(1)
    expect(captions).toHaveLength(1)
    expect(tables[0]?.captionId).toBe(captions[0]?.id)
    expect(tables[0]?.tableRegionId).toBe(regions[0]?.id)
    expect(tables[0]?.translatable).toBe(false)
    expect(model.tableRegions?.[0]?.tableBlockId).toBe(tables[0]?.id)
    const units = bilingualSourceUnits(model)
    expect(units.map((unit) => unit.kind)).toEqual(['caption'])
    expect(units[0]?.text).toBe('Table 2')
    // Table cells appear once, in the original-art crop, never as translated
    // paragraphs or units; no digit string survives as a block text.
    expect(model.blocks.filter((block) => block.kind === 'paragraph')).toHaveLength(0)
    const visibleText = model.blocks.map((block) => block.text).join(' ')
    for (const value of ['84.10', '12.30', '70.25', '18.40', '61.40', '21.80']) {
      expect(visibleText).not.toContain(value)
      expect(units.some((unit) => unit.text.includes(value))).toBe(false)
    }
    expect(visibleText.match(/Table 2/g)).toHaveLength(1)
  })

  it('combines horizontal/vertical rules with aligned columns and excludes the caption band', () => {
    const base = tablePage(9, 'Table S11')
    const graphics = [rect(98, 114, 204, 1.2), rect(98, 139, 204, 1.2), rect(98, 183, 204, 1.2)]
    const model = attachMedia(base, graphics)
    const region = model.tableRegions?.[0]
    const table = model.blocks.find((block) => block.kind === 'table')
    const caption = model.blocks.find((block) => block.kind === 'caption')
    expect(region?.basis).toBe('rules+aligned')
    expect(region?.captionId).toBe(caption?.id)
    expect(region?.tableBlockId).toBe(table?.id)
    expect(table?.y).toBeGreaterThanOrEqual((caption?.y ?? 0) + (caption?.height ?? 0) + 0.5)
    expect(table?.y).toBeLessThanOrEqual(114)
    expect((table?.y ?? 0) + (table?.height ?? 0)).toBeGreaterThanOrEqual(183)
    expect(bilingualSourceUnits(model).map((unit) => unit.text)).toEqual(['Table S11'])
  })

  it('keeps surrounding prose as paragraphs and includes a wrapped label row in the crop', () => {
    const items: BilingualRawItem[] = [
      line('Table 2', 183, 100, 10, 35, 'bold'),
      line('Model', 100, 130, 10, 25),
      line('Acc.', 205, 130, 10, 25),
      line('Latency', 265, 130, 10, 35),
      line('Fast-RUA', 100, 145, 10, 40),
      line('84.10', 205, 145, 10, 25),
      line('12.30', 265, 145, 10, 25),
      line('with extra modules', 100, 157, 10, 75),
      line('Baseline', 100, 169, 10, 40),
      line('70.25', 205, 169, 10, 25),
      line('18.40', 265, 169, 10, 25),
      line('Ablation', 100, 184, 10, 40),
      line('61.40', 205, 184, 10, 25),
      line('21.80', 265, 184, 10, 25),
      line('The proposed method improves the overall accuracy on every split.', 72, 240, 10, 330),
      line('These gains remain stable under the matched latency budget.', 72, 252, 10, 310),
    ]
    const base = buildBilingualModel({ page: 11, width: 612, height: 792, items })
    expect(base.blocks.find((block) => block.kind === 'caption')?.text).toBe('Table 2')
    const model = attachMedia(base, [])
    const table = model.blocks.find((block) => block.kind === 'table')
    expect(table).toBeDefined()
    expect((table?.y ?? 0) + (table?.height ?? 0)).toBeGreaterThanOrEqual(184)
    expect((table?.y ?? 0) + (table?.height ?? 0)).toBeLessThan(240)
    expect(table?.y ?? 0).toBeGreaterThan(100)
    const paragraphs = model.blocks.filter((block) => block.kind === 'paragraph')
    expect(paragraphs.map((block) => block.text)).toEqual([
      'The proposed method improves the overall accuracy on every split. These gains remain stable under the matched latency budget.',
    ])
    const units = bilingualSourceUnits(model)
    expect(units.map((unit) => unit.kind)).toEqual(['caption', 'body'])
    expect(units[1]?.text).toContain('These gains remain stable')
    expect(units.some((unit) => unit.text.includes('with extra modules'))).toBe(false)
  })

  it('promotes a bare label only when rule evidence confirms a table below it', () => {
    const items: BilingualRawItem[] = [
      line('Table 7', 100, 100, 10, 35),
      line('This paragraph sits well below that standalone line.', 72, 260, 10, 280),
    ]
    const base = buildBilingualModel({ page: 10, width: 612, height: 792, items })
    expect(base.blocks.find((block) => block.text === 'Table 7')?.kind).toBe('paragraph')
    const rules = [rect(98, 120, 210, 1.2), rect(98, 174, 210, 1.2)]
    const model = attachMedia(base, rules)
    expect(model.blocks.find((block) => block.text === 'Table 7')?.kind).toBe('caption')
    expect(model.blocks.find((block) => block.kind === 'table')?.captionId).toBe(
      model.blocks.find((block) => block.text === 'Table 7')?.id,
    )
    // The unrelated prose remains a normal paragraph.
    expect(
      model.blocks.some(
        (block) =>
          block.kind === 'paragraph' && block.text.includes('This paragraph sits well below'),
      ),
    ).toBe(true)
  })

  it('rejects unstable candidates and never turns single-column prose into a table', () => {
    const evidence: BilingualTableLineEvidence[] = []
    for (let index = 0; index < 6; index += 1) {
      evidence.push({
        text: `Ordinary prose line ${index} with several words.`,
        x: 72,
        right: 300,
        baseline: 100 + index * 14,
        top: 92 + index * 14,
        bottom: 104 + index * 14,
        fontSize: 10,
        fontName: 'body',
        lane: 'full',
      })
    }
    expect(
      detectTableRegions({
        page: 2,
        width: 612,
        height: 792,
        bodyFontSize: 10,
        lines: evidence,
      }),
    ).toEqual([])
    const twoRows = buildBilingualModel({
      page: 2,
      width: 612,
      height: 792,
      items: [
        line('Model', 100, 100, 10, 25),
        line('Acc.', 205, 100, 10, 25),
        line('Fast-RUA', 100, 115, 10, 40),
        line('84.10', 205, 115, 10, 25),
      ],
    })
    expect(
      detectTableRegions({
        page: 2,
        width: 612,
        height: 792,
        bodyFontSize: twoRows.bodyFontSize,
        columns: twoRows.columns,
        lines: twoRows.tableLines ?? [],
      }),
    ).toEqual([])
  })

  it('keeps side-by-side bare captions and their rule crops separate', () => {
    const items: BilingualRawItem[] = [
      line('Table 1', 157, 82, 9, 32, 'bold'),
      line('Table 2 (continued)', 373, 82, 9, 90, 'bold'),
      line('Model', 60, 117, 9, 28),
      line('MMMU', 162, 117, 9, 32),
      line('ERQA', 262, 117, 9, 24),
      line('Qwen', 60, 129, 9, 35),
      line('80.70', 172, 129, 9, 24),
      line('68.50', 264, 129, 9, 24),
      line('Fast-RUA', 60, 141, 9, 50),
      line('84.10', 172, 141, 9, 24),
      line('70.25', 264, 141, 9, 24),
      line('Task', 324, 117, 9, 22),
      line('Fast-RUA', 437, 117, 9, 40),
      line('Col A', 453, 117, 9, 20),
      line('(C) Drawers', 324, 137, 9, 80),
      line('50', 453, 137, 9, 10),
      line('70', 502, 137, 9, 10),
      line('(D) Sorting', 324, 149, 9, 70),
      line('30', 453, 149, 9, 10),
      line('80', 502, 149, 9, 10),
    ]
    const base = buildBilingualModel({ page: 8, width: 612, height: 792, items })
    expect(base.columns).toBe(2)
    expect(
      base.blocks.filter((block) => block.kind === 'caption').map((block) => block.lane),
    ).toEqual(['left', 'right'])
    const rules = [
      rect(59.8, 92.8, 229.5, 6.2),
      rect(59.8, 108.3, 229.5, 6.2),
      rect(59.8, 142.3, 229.5, 6.2),
      rect(322.7, 102.1, 205.6, 6.2),
      rect(322.7, 126.8, 205.6, 6.2),
      rect(322.7, 182.5, 205.6, 6.2),
    ]
    const model = attachMedia(base, rules)
    const tables = model.blocks.filter((block) => block.kind === 'table')
    expect(tables).toHaveLength(2)
    expect(tables.map((block) => block.lane).sort()).toEqual(['left', 'right'])
    expect(tables[0]?.x).toBeLessThan(tables[1]?.x ?? 0)
    expect(tables[0]?.continued).toBeUndefined()
    expect(tables[1]?.continued).toBe(true)
    expect(tables[0]?.captionId).not.toBe(tables[1]?.captionId)
    expect(
      bilingualSourceUnits(model)
        .map((unit) => unit.text)
        .sort(),
    ).toEqual(['Table 1', 'Table 2 (continued)'])
    expect(model.blocks.some((block) => block.kind === 'paragraph')).toBe(false)
  })

  it('associates captions one-to-one by placement and horizontal span', () => {
    const regions = detectTableRegions({
      page: 4,
      width: 612,
      height: 792,
      bodyFontSize: 10,
      lines: tablePage(4, 'Table 2').tableLines ?? [],
    })
    expect(regions).toHaveLength(1)
    const matched = associateTableCaptions(
      [
        {
          id: 'caption-left',
          text: 'Table 1',
          x: 60,
          y: 74,
          width: 70,
          height: 11,
          lane: 'left',
        },
        {
          id: 'caption-right',
          text: 'Table 2',
          x: 183,
          y: 91.4,
          width: 35,
          height: 11.6,
          lane: 'full',
        },
      ],
      regions,
      { bodyFontSize: 10 },
    )
    expect(matched).toHaveLength(1)
    expect(matched[0]?.captionId).toBe('caption-right')
    expect(matched[0]?.placement).toBe('above')
  })
})

describe('T05 continuation metadata', () => {
  it('links cross-page Table 2 -> Table 2 (continued) without merging crops', () => {
    const first = attachMedia(
      tablePage(8, 'Table 2', { captionBaseline: 500, rowBaseline: 530 }),
      [],
    )
    const second = attachMedia(
      tablePage(9, 'Table 2 (continued)', { captionBaseline: 80, rowBaseline: 110 }),
      [],
    )
    const firstTable = first.blocks.find((block) => block.kind === 'table')
    const secondTable = second.blocks.find((block) => block.kind === 'table')
    expect(firstTable?.id).toBe('p8-table-1')
    expect(secondTable?.id).toBe('p9-table-1')
    expect(second.blocks.filter((block) => block.kind === 'table')).toHaveLength(1)

    const links = associateTableContinuations([first, second])
    expect(links).toHaveLength(1)
    expect(links[0]).toMatchObject({
      previousTableId: 'p8-table-1',
      nextTableId: 'p9-table-1',
      previousPage: 8,
      nextPage: 9,
      samePage: false,
    })
    expect(links[0]?.reasons).toEqual(
      expect.arrayContaining([
        'continued-label',
        'repeated-table-label',
        'repeated-header',
        'repeated-columns',
      ]),
    )
    const linked = applyTableContinuationLinks([first, second], links)
    expect(linked[0]?.blocks.find((block) => block.kind === 'table')?.continuedTo).toBe(
      'p9-table-1',
    )
    expect(linked[1]?.blocks.find((block) => block.kind === 'table')?.continuationOf).toBe(
      'p8-table-1',
    )
    expect(linked[1]?.blocks.find((block) => block.kind === 'table')?.continued).toBe(true)
    // Crops stay per page and have identical local rectangles to the originals.
    expect(linked[0]?.blocks.find((block) => block.kind === 'table')).toMatchObject({
      x: firstTable?.x,
      y: firstTable?.y,
      width: firstTable?.width,
      height: firstTable?.height,
    })
    expect(linked[1]?.blocks.find((block) => block.kind === 'table')).toMatchObject({
      x: secondTable?.x,
      y: secondTable?.y,
      width: secondTable?.width,
      height: secondTable?.height,
    })
    expect(first.blocks.some((block) => block.continuedTo !== undefined)).toBe(false)
  })

  it('links same-page continued tables and refuses unrelated adjacent labels', () => {
    const samePageItems: BilingualRawItem[] = [
      line('Table 3', 183, 95, 10, 35),
      ...alignedRows(125),
      line('Table 3 (continued)', 168, 230, 10, 65),
      ...alignedRows(260),
    ]
    const page = attachMedia(
      buildBilingualModel({ page: 6, width: 612, height: 792, items: samePageItems }),
      [],
    )
    expect(page.blocks.filter((block) => block.kind === 'table')).toHaveLength(2)
    const samePageLinks = associateTableContinuations([page])
    expect(samePageLinks).toHaveLength(1)
    expect(samePageLinks[0]?.samePage).toBe(true)
    expect(samePageLinks[0]?.previousPage).toBe(6)
    expect(samePageLinks[0]?.nextPage).toBe(6)
    const tables = page.blocks.filter((block) => block.kind === 'table')
    expect(tables[1]?.y).toBeGreaterThan((tables[0]?.y ?? 0) + (tables[0]?.height ?? 0))

    const unrelatedFirst = attachMedia(tablePage(8, 'Table 1'), [])
    const unrelatedSecond = attachMedia(
      tablePage(9, 'Table 2', { captionBaseline: 80, rowBaseline: 110 }),
      [],
    )
    expect(associateTableContinuations([unrelatedFirst, unrelatedSecond])).toEqual([])
  })
})
