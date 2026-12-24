import { describe, expect, it } from 'vitest'
import {
  type BilingualRawItem,
  bilingualSourceUnits,
  buildBilingualModel,
} from '../../src/client/bilingual/model.js'

/**
 * Synthetic first pages only. These fixtures never read a real paper or the
 * user's library; every line is constructed here so the classification rules
 * can be exercised deterministically.
 */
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

function buildPage(items: BilingualRawItem[], page = 1) {
  return buildBilingualModel({ page, width: 612, height: 792, items })
}

const BODY_LINES = [
  'Large language models have recently become a central tool for',
  'scientific writing, yet reliable reading support still depends on',
  'careful extraction of the document structure and its reading order.',
  'In this paper we study how a first page should be segmented so that',
  'authors, affiliations, contact links, and substantive prose remain',
  'distinct while every sentence of the abstract and the first section',
  'stays available for translation, inspection, and careful citation.',
]

function proseLines(startBaseline: number, lines: readonly string[] = BODY_LINES) {
  return lines.map((text, index) =>
    line(text, 72, startBaseline + index * 12, 10, Math.min(440, text.length * 5 + 8)),
  )
}

function expectStableBlocks(
  model: ReturnType<typeof buildBilingualModel>,
  expectedKinds: readonly string[],
) {
  expect(model.blocks.map((block) => block.kind)).toEqual(expectedKinds)
  expect(new Set(model.blocks.map((block) => block.id)).size).toBe(model.blocks.length)
  model.blocks.forEach((block, index) => {
    expect(block.order).toBe(index)
    expect(block.id.startsWith(`p${model.page}-`)).toBe(true)
    expect(block.text.trim().length).toBeGreaterThan(0)
    expect(Number.isFinite(block.x + block.y + block.width + block.height)).toBe(true)
    expect(block.width).toBeGreaterThan(0)
    expect(block.height).toBeGreaterThan(0)
  })
}

describe('T04 first-page metadata and prose retention (synthetic)', () => {
  it('keeps the first body paragraph when front matter ends inside the old 24% band', () => {
    const items: BilingualRawItem[] = [
      line('A Practical Study of Dependable Widgets', 110, 60, 20, 392, 'bold'),
      // Five author names shared across three lines.
      line('Alice Example, Bob Example, and Carol Example', 160, 92, 10, 292, 'meta'),
      line('David Example, Erin Example, and Frank Example', 160, 104, 10, 292, 'meta'),
      line('Grace Example and Henry Example', 200, 116, 10, 212, 'meta'),
      // Two affiliations, one per line.
      line('Department of Computer Science, Example University', 150, 132, 10, 312),
      line('Example Institute of Technology, Example City, USA', 150, 144, 10, 312),
      line('alice.example@example.edu, bob.example@example.edu', 170, 160, 10, 272, 'meta'),
      line('Code: https://github.com/example/widgets', 170, 172, 10, 272, 'meta'),
      ...proseLines(190),
    ]
    const model = buildPage(items)
    // The old fallback treated everything above 24% of the page as meta, so
    // the first body line above was swallowed and the paragraph lost its start.
    expect(model.columns).toBe(1)
    expect(model.blocks[0]?.kind).toBe('title')
    expect(model.blocks[0]?.text).toBe('A Practical Study of Dependable Widgets')
    expect(model.blocks[0]?.translatable).toBe(true)

    const meta = model.blocks.filter((block) => block.kind === 'meta')
    expect(meta.map((block) => block.text)).toEqual([
      'Alice Example, Bob Example, and Carol Example',
      'David Example, Erin Example, and Frank Example',
      'Grace Example and Henry Example',
      'Department of Computer Science, Example University',
      'Example Institute of Technology, Example City, USA',
      'alice.example@example.edu, bob.example@example.edu',
      'Code: https://github.com/example/widgets',
    ])
    expect(meta.every((block) => block.translatable === false)).toBe(true)
    expect(meta.every((block) => block.reason === 'front-matter')).toBe(true)

    const paragraphs = model.blocks.filter((block) => block.kind === 'paragraph')
    expect(paragraphs).toHaveLength(1)
    expect(paragraphs[0]?.text).toBe(BODY_LINES.join(' '))
    expect(paragraphs[0]?.translatable).toBe(true)
    expect(paragraphs[0]?.reference).toBe(false)
    expectStableBlocks(model, [
      'title',
      'meta',
      'meta',
      'meta',
      'meta',
      'meta',
      'meta',
      'meta',
      'paragraph',
    ])
    // Every surviving block stays positioned in the original page order.
    expect(model.blocks.at(-1)?.y).toBeGreaterThan(model.blocks[6]?.y ?? 0)

    const units = bilingualSourceUnits(model)
    expect(units.map((unit) => unit.kind)).toEqual(['title', 'body'])
    expect(units[1]?.text).toBe(BODY_LINES.join(' '))
    expect(units.some((unit) => unit.text.includes('@'))).toBe(false)
  })

  it('preserves a standalone email and project link below 24% as non-translatable meta', () => {
    const items: BilingualRawItem[] = [
      line('A Practical Study of Dependable Widgets', 110, 58, 20, 392, 'bold'),
      line('Alice Example, Bob Example, and Carol Example', 160, 84, 10, 292, 'meta'),
      line('David Example, Erin Example, and Frank Example', 160, 96, 10, 292, 'meta'),
      line('Grace Example and Henry Example', 200, 108, 10, 212, 'meta'),
      line('Department of Computer Science, Example University', 150, 124, 10, 312),
      line('Example Institute of Technology, Example City, USA', 150, 136, 10, 312),
      line('Example Center for Reliable Software, Example City, USA', 150, 148, 10, 312),
      line('Example National Laboratory, Example City, USA', 150, 160, 10, 312),
      // These sit below the old 190pt fallback, so the old model sent them to
      // the translator as a "paragraph" containing an email and a GitHub URL.
      line('alice.example@example.edu', 230, 202, 10, 152, 'meta'),
      line('Code: https://github.com/example/widgets', 170, 214, 10, 272, 'meta'),
      ...proseLines(238, [
        ...BODY_LINES,
        'The method is evaluated on synthetic layouts with explicit checks.',
      ]),
    ]
    const model = buildPage(items)
    const meta = model.blocks.filter((block) => block.kind === 'meta')
    expect(meta).toHaveLength(9)
    expect(meta.at(-2)?.text).toBe('alice.example@example.edu')
    expect(meta.at(-1)?.text).toBe('Code: https://github.com/example/widgets')
    expect(meta.every((block) => block.translatable === false)).toBe(true)
    expect(meta.every((block) => block.reason === 'front-matter')).toBe(true)

    const paragraphs = model.blocks.filter((block) => block.kind === 'paragraph')
    expect(paragraphs).toHaveLength(1)
    expect(paragraphs[0]?.text).toBe(
      [...BODY_LINES, 'The method is evaluated on synthetic layouts with explicit checks.'].join(
        ' ',
      ),
    )
    expect(paragraphs[0]?.translatable).toBe(true)
    expectStableBlocks(model, [
      'title',
      'meta',
      'meta',
      'meta',
      'meta',
      'meta',
      'meta',
      'meta',
      'meta',
      'meta',
      'paragraph',
    ])

    const units = bilingualSourceUnits(model)
    expect(units.map((unit) => unit.kind)).toEqual(['title', 'body'])
    expect(units.some((unit) => unit.text.includes('@'))).toBe(false)
    expect(units.some((unit) => unit.text.includes('github.com'))).toBe(false)
    // Metadata is still displayed/copyable even though it is never translated.
    expect(model.blocks.map((block) => block.text).join('\n')).toContain(
      'alice.example@example.edu',
    )
    expect(model.blocks.map((block) => block.text).join('\n')).toContain(
      'Code: https://github.com/example/widgets',
    )
  })

  it('keeps every abstract sentence when an Abstract heading exists', () => {
    const abstractFirst = [
      'We study how the first page of a scientific article can be split',
      'into readable parts without losing author names or abstract sentences.',
      'Our method keeps contact links in their original written form.',
    ]
    const abstractSecond = [
      'Only substantive prose and headings are sent to the translator.',
      'Every sentence of the abstract remains available to the reader.',
    ]
    const intro = [
      'The first section opens with a discussion of reliable reading order.',
      'It explains why extraction should precede any model translation.',
      'We then describe the evaluation and report the main findings.',
      'Finally we summarize the contribution and outline the paper.',
    ]
    const items: BilingualRawItem[] = [
      line('A Practical Study of Dependable Widgets', 110, 56, 20, 392, 'bold'),
      line('Alice Example, Bob Example, and Carol Example', 160, 86, 10, 292, 'meta'),
      line('David Example, Erin Example, and Frank Example', 160, 98, 10, 292, 'meta'),
      line('Grace Example and Henry Example', 200, 110, 10, 212, 'meta'),
      line('Department of Computer Science, Example University', 150, 126, 10, 312),
      line('Example Institute of Technology, Example City, USA', 150, 138, 10, 312),
      line('alice.example@example.edu', 230, 152, 10, 152, 'meta'),
      line('Project: https://example.org/widgets', 190, 164, 10, 232, 'meta'),
      line('Abstract', 285, 186, 12, 42, 'bold'),
      ...abstractFirst.map((text, index) => line(text, 72, 204 + index * 12, 10, 440)),
      ...abstractSecond.map((text, index) => line(text, 72, 254 + index * 12, 10, 440)),
      line('1 Introduction', 72, 292, 12, 100, 'bold'),
      ...intro.map((text, index) => line(text, 72, 310 + index * 12, 10, 440)),
    ]
    const model = buildPage(items)
    expect(model.columns).toBe(1)
    expect(model.blocks[0]?.kind).toBe('title')
    expect(model.blocks[0]?.translatable).toBe(true)
    const meta = model.blocks.filter((block) => block.kind === 'meta')
    expect(meta).toHaveLength(7)
    expect(meta.every((block) => block.translatable === false)).toBe(true)
    expect(meta.map((block) => block.text)).toEqual([
      'Alice Example, Bob Example, and Carol Example',
      'David Example, Erin Example, and Frank Example',
      'Grace Example and Henry Example',
      'Department of Computer Science, Example University',
      'Example Institute of Technology, Example City, USA',
      'alice.example@example.edu',
      'Project: https://example.org/widgets',
    ])

    const headings = model.blocks.filter((block) => block.kind === 'heading')
    expect(headings.map((block) => block.text)).toEqual(['Abstract', '1 Introduction'])
    expect(headings.every((block) => block.translatable)).toBe(true)

    const paragraphs = model.blocks.filter((block) => block.kind === 'paragraph')
    expect(paragraphs.map((block) => block.text)).toEqual([
      abstractFirst.join(' '),
      abstractSecond.join(' '),
      intro.join(' '),
    ])
    expect(paragraphs.every((block) => block.translatable)).toBe(true)
    expect(paragraphs.every((block) => block.reference === false)).toBe(true)
    expectStableBlocks(model, [
      'title',
      'meta',
      'meta',
      'meta',
      'meta',
      'meta',
      'meta',
      'meta',
      'heading',
      'paragraph',
      'paragraph',
      'heading',
      'paragraph',
    ])

    const units = bilingualSourceUnits(model)
    expect(units.map((unit) => unit.kind)).toEqual([
      'title',
      'heading',
      'body',
      'body',
      'heading',
      'body',
    ])
    expect(units.filter((unit) => unit.kind === 'body').map((unit) => unit.text)).toEqual([
      abstractFirst.join(' '),
      abstractSecond.join(' '),
      intro.join(' '),
    ])
    expect(units.some((unit) => unit.text.includes('@'))).toBe(false)
    expect(units.some((unit) => unit.text.includes('https://'))).toBe(false)
  })

  it('detects both columns when a first page has no Abstract heading and prose starts high', () => {
    const left = [
      'First, we describe the reading pipeline used by the',
      'system to separate columns before any translation starts.',
      'The left column introduces the problem and the goals of',
      'the study, then summarizes the main empirical findings.',
      'We also explain why early prose must reach the reader',
      'without waiting for titles or contact information to be',
      'translated by the remote model.',
    ]
    const right = [
      'The right column continues the argument and reports how',
      'each paragraph is kept intact when the page is read in',
      'column order. Nothing in either column is dropped because',
      'the first page has no explicit abstract heading at all.',
      'Instead, the first substantive paragraph opens the section',
      'directly and must be translated before any heading or link.',
      'Our measurements confirm that this ordering keeps reading.',
    ]
    const columnLines = (texts: readonly string[], x: number) =>
      texts.map((text, index) => line(text, x, 140 + index * 12, 10, 230))
    const items: BilingualRawItem[] = [
      line('A Reliable Direction for Reading Two Columns', 120, 52, 18, 372, 'bold'),
      line('Alice Example and Bob Example', 211, 78, 10, 190, 'meta'),
      line('Example University, Department of Computing', 160, 90, 10, 292),
      line('alice@example.edu', 261, 102, 10, 90, 'meta'),
      line('Code: https://example.org/code', 200, 114, 10, 212, 'meta'),
      ...columnLines(left, 60),
      ...columnLines(right, 330),
    ]
    const model = buildPage(items)
    expect(model.columns).toBe(2)
    expect(model.blocks[0]?.kind).toBe('title')
    expect(model.blocks[0]?.translatable).toBe(true)

    const meta = model.blocks.filter((block) => block.kind === 'meta')
    expect(meta).toHaveLength(4)
    expect(meta.map((block) => block.text)).toEqual([
      'Alice Example and Bob Example',
      'Example University, Department of Computing',
      'alice@example.edu',
      'Code: https://example.org/code',
    ])
    expect(meta.every((block) => block.translatable === false)).toBe(true)

    const paragraphs = model.blocks.filter((block) => block.kind === 'paragraph')
    expect(paragraphs).toHaveLength(2)
    expect(paragraphs.map((block) => block.lane)).toEqual(['left', 'right'])
    expect(paragraphs.map((block) => block.text)).toEqual([left.join(' '), right.join(' ')])
    expect(paragraphs.every((block) => block.translatable)).toBe(true)
    // Left column is read before the right column, and all body prose is kept.
    expect(paragraphs[0]?.order).toBeLessThan(paragraphs[1]?.order ?? -1)
    expect(paragraphs[0]?.x).toBeLessThan(paragraphs[1]?.x ?? 0)
    expect(paragraphs[0]?.width).toBeLessThan(612 * 0.52)
    expect(paragraphs[1]?.width).toBeLessThan(612 * 0.52)
    expectStableBlocks(model, ['title', 'meta', 'meta', 'meta', 'meta', 'paragraph', 'paragraph'])
    const units = bilingualSourceUnits(model)
    expect(units.map((unit) => unit.kind)).toEqual(['title', 'body', 'body'])
    expect(units.map((unit) => unit.text)).toEqual([
      'A Reliable Direction for Reading Two Columns',
      left.join(' '),
      right.join(' '),
    ])
  })

  it('keeps body sentences that mention a URL or email while preserving contact lines', () => {
    const abstractText = [
      'The public benchmark is available at https://example.org/widgets',
      'for every reader, and correspondence may be sent to',
      'carol.example@example.edu whenever a result needs clarification.',
      'We thank the example community for testing all reported results.',
    ]
    const introText = [
      'Our evaluation uses the public test suite at https://example.org/suite',
      'and readers can request the raw logs by writing to',
      'alice.example@example.edu before the end of the review period.',
      'The remaining sections describe the protocol and its limitations.',
    ]
    const items: BilingualRawItem[] = [
      line('Contact Lines Are Not Prose', 170, 54, 20, 272, 'bold'),
      // An email at the end of an author line is still author metadata.
      line('Alice Example, Bob Example, alice.example@example.edu', 120, 86, 10, 372, 'meta'),
      // A URL at the end of an affiliation line is still affiliation metadata.
      line('Example University, https://example.edu', 140, 98, 10, 332),
      line('carol.example@example.edu', 228, 110, 10, 156, 'meta'),
      line('https://example.org/widgets', 210, 122, 10, 192, 'meta'),
      line('Abstract', 285, 146, 12, 42, 'bold'),
      ...abstractText.map((text, index) => line(text, 72, 164 + index * 12, 10, 440)),
      line('1 Introduction', 72, 232, 12, 80, 'bold'),
      ...introText.map((text, index) => line(text, 72, 250 + index * 12, 10, 440)),
      // Standalone contact lines below the abstract stay in page order and
      // never reach the translator or its batch budget.
      line('Corresponding author: carol.example@example.edu', 72, 330, 10, 300, 'meta'),
      line('Code: https://example.org/widgets', 72, 342, 10, 280, 'meta'),
    ]
    const model = buildPage(items)
    expect(model.columns).toBe(1)
    expect(model.blocks[0]?.kind).toBe('title')

    const meta = model.blocks.filter((block) => block.kind === 'meta')
    expect(meta.map((block) => block.text)).toEqual([
      'Alice Example, Bob Example, alice.example@example.edu',
      'Example University, https://example.edu',
      'carol.example@example.edu',
      'https://example.org/widgets',
      'Corresponding author: carol.example@example.edu',
      'Code: https://example.org/widgets',
    ])
    expect(meta.every((block) => block.translatable === false)).toBe(true)
    expect(meta.every((block) => block.reason === 'front-matter')).toBe(true)

    const paragraphs = model.blocks.filter((block) => block.kind === 'paragraph')
    expect(paragraphs.map((block) => block.text)).toEqual([
      abstractText.join(' '),
      introText.join(' '),
    ])
    expect(paragraphs.every((block) => block.translatable)).toBe(true)
    expect(paragraphs[0]?.text).toContain('https://example.org/widgets')
    expect(paragraphs[0]?.text).toContain('carol.example@example.edu')
    expect(paragraphs[1]?.text).toContain('https://example.org/suite')
    expect(paragraphs[1]?.text).toContain('alice.example@example.edu')
    // Standalone contact lines below the abstract keep their page position.
    expect(meta.at(-2)?.order ?? 0).toBeGreaterThan(paragraphs[1]?.order ?? 0)
    expect(meta.at(-1)?.order ?? 0).toBeGreaterThan(meta.at(-2)?.order ?? 0)
    expectStableBlocks(model, [
      'title',
      'meta',
      'meta',
      'meta',
      'meta',
      'heading',
      'paragraph',
      'heading',
      'paragraph',
      'meta',
      'meta',
    ])

    const units = bilingualSourceUnits(model)
    expect(units.map((unit) => unit.kind)).toEqual(['title', 'heading', 'body', 'heading', 'body'])
    expect(units.some((unit) => unit.text === 'carol.example@example.edu')).toBe(false)
    expect(units.some((unit) => unit.text.startsWith('Corresponding author:'))).toBe(false)
    expect(units.some((unit) => unit.text.startsWith('Code:'))).toBe(false)
    expect(units.some((unit) => unit.text === 'https://example.org/widgets')).toBe(false)
  })

  it('keeps a cover notice printed above the title as metadata and still finds the abstract', () => {
    const notice = [
      'Provided proper attribution is provided by the Example Press for this',
      'synthetic preprint, which may be reproduced for scholarly use only.',
      'All other rights remain with the authors of this synthetic paper.',
    ]
    const abstract = [
      'This synthetic abstract states the purpose of the study in full.',
      'A second sentence ensures that no abstract content is dropped.',
    ]
    const items: BilingualRawItem[] = [
      ...notice.map((text, index) => line(text, 140, 70 + index * 12, 12, 332, 'notice')),
      line('A Practical Study of Dependable Widgets', 130, 126, 18, 352, 'bold'),
      line('Alice Example and Bob Example', 210, 152, 10, 190, 'meta'),
      line('Example University, Department of Computing', 160, 164, 10, 292),
      line('alice@example.edu', 261, 176, 10, 90, 'meta'),
      line('Project: https://example.org/widgets', 190, 188, 10, 232, 'meta'),
      line('Abstract', 285, 214, 12, 42, 'bold'),
      ...abstract.map((text, index) => line(text, 72, 232 + index * 12, 10, 440)),
      line('1 Introduction', 72, 270, 12, 100, 'bold'),
      ...proseLines(288, BODY_LINES.slice(0, 4)),
    ]
    const model = buildPage(items)
    expect(model.columns).toBe(1)
    expect(model.blocks[0]?.kind).toBe('title')
    expect(model.blocks[0]?.text).toBe('A Practical Study of Dependable Widgets')
    expect(model.blocks[0]?.translatable).toBe(true)

    const meta = model.blocks.filter((block) => block.kind === 'meta')
    expect(meta.map((block) => block.text)).toEqual([
      ...notice,
      'Alice Example and Bob Example',
      'Example University, Department of Computing',
      'alice@example.edu',
      'Project: https://example.org/widgets',
    ])
    expect(meta.every((block) => block.translatable === false)).toBe(true)
    expect(meta.every((block) => block.reason === 'front-matter')).toBe(true)

    const paragraphs = model.blocks.filter((block) => block.kind === 'paragraph')
    expect(paragraphs.map((block) => block.text)).toEqual([
      abstract.join(' '),
      BODY_LINES.slice(0, 4).join(' '),
    ])
    expect(paragraphs.every((block) => block.translatable)).toBe(true)
    expect(
      model.blocks.some((block) => block.kind === 'heading' && block.text === 'Abstract'),
    ).toBe(true)
    const units = bilingualSourceUnits(model)
    expect(units.some((unit) => unit.text.includes('Provided proper attribution'))).toBe(false)
    expect(units.filter((unit) => unit.kind === 'body').map((unit) => unit.text)).toEqual([
      abstract.join(' '),
      BODY_LINES.slice(0, 4).join(' '),
    ])
  })

  it('treats a first page that opens directly with prose as translatable body', () => {
    const direct = [
      'A reader who opens a paper without any running title on the page',
      'should still receive the opening prose as early as possible.',
      'No abstract heading, author list, or affiliation precedes this text,',
      'so every body-sized sentence belongs to the first paragraph.',
      'The extractor must not reserve the top quarter of the page as meta',
      'when there is no title or front matter to occupy that region.',
      'Instead it begins the paragraph at the first prose line and keeps',
      'every sentence available for translation and careful inspection.',
    ]
    const items: BilingualRawItem[] = direct.map((text, index) =>
      line(text, 72, 88 + index * 12, 10, 440),
    )
    const model = buildPage(items)
    expect(model.columns).toBe(1)
    expect(model.blocks.map((block) => block.kind)).toEqual(['paragraph'])
    expect(model.blocks[0]?.text).toBe(direct.join(' '))
    expect(model.blocks[0]?.translatable).toBe(true)
    expect(model.blocks[0]?.reason).toBeUndefined()
    expect(bilingualSourceUnits(model).map((unit) => unit.kind)).toEqual(['body'])
  })
})
