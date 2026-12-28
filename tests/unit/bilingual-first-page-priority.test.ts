import { describe, expect, it } from 'vitest'
import {
  bilingualFirstPageUnits,
  prioritizeFirstPageUnits,
} from '../../src/client/bilingual/first-page-priority.js'
import {
  type BilingualRawItem,
  type BilingualSourceUnit,
  bilingualSourceUnits,
  buildBilingualModel,
} from '../../src/client/bilingual/model.js'
import { translationBatches } from '../../src/client/bilingual/translation.js'

/** Synthetic first page with title, front matter and four body paragraphs. */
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

function firstPage() {
  const abstractOne = [
    'This abstract opens with a complete sentence about reading order.',
    'It continues with a second sentence that must stay intact.',
  ]
  const abstractTwo = [
    'The second abstract paragraph explains the evaluation protocol.',
    'It closes the abstract without losing any of its statements.',
  ]
  const introOne = [
    'The introduction explains why the first paragraph should be translated',
    'before titles, headings, or other page furniture are considered.',
  ]
  const introTwo = [
    'Finally this paragraph describes the measurements and their limits.',
    'Every sentence here is part of the substantive prose of the page.',
  ]
  const items: BilingualRawItem[] = [
    line('A Practical Study of Dependable Widgets', 110, 54, 20, 392, 'bold'),
    line('Alice Example, Bob Example, and Carol Example', 160, 84, 10, 292, 'meta'),
    line('Department of Computer Science, Example University', 150, 96, 10, 312),
    line('alice.example@example.edu', 230, 108, 10, 152, 'meta'),
    line('Code: https://github.com/example/widgets', 170, 120, 10, 272, 'meta'),
    line('Abstract', 285, 144, 12, 42, 'bold'),
    ...abstractOne.map((text, index) => line(text, 72, 162 + index * 12, 10, 440)),
    ...abstractTwo.map((text, index) => line(text, 72, 198 + index * 12, 10, 440)),
    line('1 Introduction', 72, 238, 12, 100, 'bold'),
    ...introOne.map((text, index) => line(text, 72, 256 + index * 12, 10, 440)),
    ...introTwo.map((text, index) => line(text, 72, 296 + index * 12, 10, 440)),
  ]
  const model = buildBilingualModel({ page: 1, width: 612, height: 792, items })
  return {
    model,
    texts: {
      title: 'A Practical Study of Dependable Widgets',
      abstractOne: abstractOne.join(' '),
      abstractTwo: abstractTwo.join(' '),
      introOne: introOne.join(' '),
      introTwo: introTwo.join(' '),
    },
  }
}

const unit = (
  id: string,
  kind: BilingualSourceUnit['kind'],
  text = `text of ${id}`,
): BilingualSourceUnit => ({ id, kind, text })

describe('first-page priority translation units', () => {
  it('leads with the first substantive prose and keeps reading order for the rest', () => {
    const { model, texts } = firstPage()
    const reading = bilingualSourceUnits(model)
    expect(reading.map((item) => item.kind)).toEqual([
      'title',
      'heading',
      'body',
      'body',
      'heading',
      'body',
      'body',
    ])
    expect(reading.map((item) => item.text)).toEqual([
      texts.title,
      'Abstract',
      texts.abstractOne,
      texts.abstractTwo,
      '1 Introduction',
      texts.introOne,
      texts.introTwo,
    ])
    // Front matter is not a source unit at all; it cannot occupy a batch slot.
    expect(reading).toHaveLength(7)
    expect(reading.some((item) => item.text.includes('@'))).toBe(false)
    expect(reading.some((item) => item.text.includes('https://'))).toBe(false)

    const [title, abstractHeading, abstractA, abstractB, introHeading, introC, introD] =
      reading as [
        BilingualSourceUnit,
        BilingualSourceUnit,
        BilingualSourceUnit,
        BilingualSourceUnit,
        BilingualSourceUnit,
        BilingualSourceUnit,
        BilingualSourceUnit,
      ]
    const prioritized = bilingualFirstPageUnits(model)
    expect(prioritized.map((item) => item.id)).toEqual([
      abstractA.id,
      title.id,
      abstractHeading.id,
      abstractB.id,
      introHeading.id,
      introC.id,
      introD.id,
    ])
    expect(prioritized[0]?.kind).toBe('body')
    expect(prioritized[0]?.text).toBe(texts.abstractOne)
    // Every unit survives exactly once and rendering order is untouched.
    expect([...prioritized].map((item) => item.id).sort()).toEqual(
      [...reading].map((item) => item.id).sort(),
    )
    expect(prioritized).toHaveLength(reading.length)
    expect(bilingualSourceUnits(model)).toEqual(reading)

    // With normal limits the title may join the first batch, but it never
    // displaces the prose at the head of that batch.
    const batches = translationBatches(prioritized, { maxChars: 1600, maxUnits: 6 })
    expect(batches[0]?.[0]?.id).toBe(abstractA.id)
    expect(batches[0]?.[0]?.kind).toBe('body')
    expect(batches[0]?.some((item) => item.id === title.id)).toBe(true)
    expect(
      batches.flat().every((item) => item.kind !== 'body' || item.text.trim().length > 0),
    ).toBe(true)
    expect(batches.flat()).toHaveLength(reading.length)

    // Even a one-slot batch must contain the substantive prose, not the title.
    const tiny = translationBatches(prioritized, { maxChars: 1600, maxUnits: 1 })
    expect(tiny[0]?.map((item) => item.id)).toEqual([abstractA.id])
    expect(tiny.flat()).toHaveLength(reading.length)
  })

  it('promotes visible or preferred prose without changing the order of the rest', () => {
    const { model, texts } = firstPage()
    const reading = bilingualSourceUnits(model)
    const [title, abstractHeading, abstractA, abstractB, introHeading, introC, introD] =
      reading as [
        BilingualSourceUnit,
        BilingualSourceUnit,
        BilingualSourceUnit,
        BilingualSourceUnit,
        BilingualSourceUnit,
        BilingualSourceUnit,
        BilingualSourceUnit,
      ]

    const visible = bilingualFirstPageUnits(model, {
      visibleIds: [introD.id, title.id, 'p1-b999999'],
    })
    expect(visible.map((item) => item.id)).toEqual([
      introD.id,
      title.id,
      abstractHeading.id,
      abstractA.id,
      abstractB.id,
      introHeading.id,
      introC.id,
    ])
    // The visible prose is ahead of the title even though the title was also
    // reported as visible: only prose is promoted.
    expect(visible[0]?.text).toBe(texts.introTwo)
    expect(visible[0]?.kind).toBe('body')

    const preferred = prioritizeFirstPageUnits(reading, { preferredIds: [abstractB.id] })
    expect(preferred.map((item) => item.id)).toEqual([
      abstractB.id,
      title.id,
      abstractHeading.id,
      abstractA.id,
      introHeading.id,
      introC.id,
      introD.id,
    ])

    // Both option sources are a union; promoted prose keeps reading order.
    const both = bilingualFirstPageUnits(model, {
      visibleIds: [introD.id],
      preferredIds: [abstractA.id, introC.id],
    })
    expect(both.map((item) => item.id)).toEqual([
      abstractA.id,
      introC.id,
      introD.id,
      title.id,
      abstractHeading.id,
      abstractB.id,
      introHeading.id,
    ])
    expect(both.flatMap((item) => item.id)).not.toContain('')

    // A preferred non-prose block does not displace prose: default lead wins.
    const nonProse = prioritizeFirstPageUnits(reading, {
      preferredIds: [title.id, introHeading.id],
    })
    expect(nonProse.map((item) => item.id)).toEqual([
      abstractA.id,
      title.id,
      abstractHeading.id,
      abstractB.id,
      introHeading.id,
      introC.id,
      introD.id,
    ])

    // Nothing is removed or duplicated by any option combination.
    for (const ordered of [visible, preferred, both, nonProse]) {
      expect(ordered).toHaveLength(reading.length)
      expect([...ordered].map((item) => item.id).sort()).toEqual(
        [...reading].map((item) => item.id).sort(),
      )
    }
  })

  it('never filters short prose and leaves prose-free pages in reading order', () => {
    const short = unit('p1-short', 'body', 'OK.')
    const long = unit('p1-long', 'body', 'A substantially longer paragraph '.repeat(80))
    const units = [
      unit('p1-title', 'title'),
      unit('p1-heading', 'heading'),
      short,
      long,
      unit('p1-caption', 'caption'),
    ]
    const ordered = prioritizeFirstPageUnits(units)
    expect(ordered.map((item) => item.id)).toEqual([
      'p1-short',
      'p1-title',
      'p1-heading',
      'p1-long',
      'p1-caption',
    ])
    expect(ordered[0]).toBe(short)
    expect(ordered).toContain(long)
    expect(ordered).toHaveLength(units.length)
    // Pure: input order and identity are untouched, and the result is a copy.
    expect(units.map((item) => item.id)).toEqual([
      'p1-title',
      'p1-heading',
      'p1-short',
      'p1-long',
      'p1-caption',
    ])
    expect(ordered).not.toBe(units)

    // A later short prose unit is still substantive; the helper has no length
    // threshold and promotes it when the reader is looking at it.
    const viewed = prioritizeFirstPageUnits(units, { visibleIds: ['p1-long', 'p1-heading'] })
    expect(viewed.map((item) => item.id)).toEqual([
      'p1-long',
      'p1-title',
      'p1-heading',
      'p1-short',
      'p1-caption',
    ])

    const noProse = [unit('p1-title', 'title'), unit('p1-heading', 'heading')]
    expect(prioritizeFirstPageUnits(noProse).map((item) => item.id)).toEqual([
      'p1-title',
      'p1-heading',
    ])
    expect(prioritizeFirstPageUnits([])).toEqual([])
  })

  it('uses the same ordered batches the translation session would build', () => {
    const { model } = firstPage()
    const prioritized = bilingualFirstPageUnits(model)
    const batches = translationBatches(prioritized, { maxChars: 120, maxUnits: 2 })
    // The first batch is prose (possibly with the title when it fits); later
    // batches still contain the remaining prose and headings exactly once.
    expect(batches[0]?.[0]?.kind).toBe('body')
    const all = batches.flat().map((item) => item.id)
    expect(all.sort()).toEqual(
      bilingualSourceUnits(model)
        .map((item) => item.id)
        .sort(),
    )
    expect(new Set(all).size).toBe(all.length)
  })
})
