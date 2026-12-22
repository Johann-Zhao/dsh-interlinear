import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { afterEach, describe, expect, it } from 'vitest'
import { planInlineTranslation, splitBetweenColumns } from '../../src/client/inline/layout.js'
import {
  buildInlineModel,
  type InlinePageModel,
  type InlineRawItem,
  inlineSourceUnits,
} from '../../src/client/inline/model.js'
import { translateInlineUnits } from '../../src/host/translate/inline.js'

function line(
  text: string,
  x: number,
  baseline: number,
  size = 10,
  width = text.length * size * 0.5,
): InlineRawItem {
  return { str: text, transform: [size, 0, 0, size, x, baseline], width, height: size }
}

function pageFixture(): InlineRawItem[] {
  return [
    line('A Study of Rolling Bearing Diagnostics', 110, 80, 18, 380),
    line('Alice Example', 260, 115, 10, 80),
    line('ABSTRACT', 50, 165, 11, 65),
    line(
      'This paper studies bearing faults using a simple envelope spectrum method',
      50,
      185,
      10,
      490,
    ),
    line(
      'and reports results on two experimental data sets with labelled faults.',
      50,
      197,
      10,
      480,
    ),
    line(
      'A second paragraph begins after a larger vertical gap and explains the',
      50,
      225,
      10,
      490,
    ),
    line(
      'proposed estimator and its practical use in condition monitoring work.',
      50,
      237,
      10,
      485,
    ),
    line('Figure 1. Bearing test rig and measured vibration signals.', 90, 280, 9, 360),
    line('where x = y + z is an inline equation', 50, 315, 10, 300),
  ]
}

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('inline single-source extraction', () => {
  it('builds paragraphs, captions and fixed areas without string re-matching', () => {
    const model = buildInlineModel({ page: 1, width: 612, height: 792, items: pageFixture() })
    const title = model.units.find((unit) => unit.kind === 'title')
    expect(title?.text).toBe('A Study of Rolling Bearing Diagnostics')
    expect(title?.eligible).toBe(true)
    const body = model.units.filter((unit) => unit.kind === 'body' && unit.eligible)
    expect(body).toHaveLength(2)
    expect(body[0]?.text).toContain('simple envelope spectrum method and reports')
    expect(body[1]?.text).toContain('A second paragraph begins')
    const author = model.units.find((unit) => unit.text === 'Alice Example')
    expect(author?.eligible).toBe(false)
    expect(author?.reason).toBe('front-matter')
    expect(model.units.find((unit) => unit.kind === 'caption')?.eligible).toBe(true)
    expect(model.units.find((unit) => /where x/.test(unit.text))?.reason).toBe('equation')
    // Source boxes and source text belong to the same object; no offsets from
    // another parser are ever applied to them.
    expect(body[0]?.boxes).toHaveLength(2)
    expect(body[0]?.boxes[0]?.x).toBe(50)
    expect(inlineSourceUnits(model).every((unit) => unit.text.length > 0)).toBe(true)
  })

  it('extracts a real PDF page using viewport coordinates', async () => {
    const data = new Uint8Array(
      readFileSync(
        path.resolve(import.meta.dirname, '../fixtures/keshav-2007-how-to-read-a-paper.pdf'),
      ),
    )
    type TestPage = {
      getViewport(options: { scale: number }): {
        width: number
        height: number
        transform: number[]
      }
      getTextContent(): Promise<{ items: unknown[] }>
    }
    const loadingTask = getDocument({ data, disableWorker: true }) as {
      promise: Promise<{
        getPage(page: number): Promise<TestPage>
        loadingTask: { destroy(): Promise<void> }
      }>
    }
    const doc = await loadingTask.promise
    const page = await doc.getPage(1)
    const viewport = page.getViewport({ scale: 1 })
    const content = await page.getTextContent()
    const items: InlineRawItem[] = []
    for (const raw of content.items as Array<{
      str?: string
      transform?: number[]
      width?: number
      height?: number
    }>) {
      if (typeof raw.str !== 'string' || raw.str.length === 0) continue
      const transform = raw.transform ?? []
      const size = Math.hypot(transform[2] ?? 0, transform[3] ?? 0)
      const matrix = viewport.transform
      const tx =
        (matrix[0] ?? 1) * (transform[4] ?? 0) +
        (matrix[2] ?? 0) * (transform[5] ?? 0) +
        (matrix[4] ?? 0)
      const ty =
        (matrix[1] ?? 0) * (transform[4] ?? 0) +
        (matrix[3] ?? -1) * (transform[5] ?? 0) +
        (matrix[5] ?? 0)
      items.push({
        str: raw.str,
        transform: [size, 0, 0, size, tx, ty],
        width: raw.width ?? 0,
        height: raw.height ?? size,
      })
    }
    const model = buildInlineModel({
      page: 1,
      width: viewport.width,
      height: viewport.height,
      items,
    })
    expect(
      model.units.some((unit) => /How to Read a Paper/.test(unit.text) && unit.kind === 'title'),
    ).toBe(true)
    expect(model.units.some((unit) => unit.eligible && unit.kind === 'body')).toBe(true)
    expect(model.units.find((unit) => /S\. Keshav/.test(unit.text))?.eligible).toBe(false)
    await doc.loadingTask.destroy()
  })
})

describe('constrained in-place planner', () => {
  it('splits one translated paragraph between original columns at natural punctuation', () => {
    const pieces = splitBetweenColumns(
      '第一列讨论机器人操作的能力。第二列说明真实部署中的延迟与计算负担。',
      [0.5, 0.5],
    )
    expect(pieces).toHaveLength(2)
    expect(pieces.join('')).toBe(
      '第一列讨论机器人操作的能力。第二列说明真实部署中的延迟与计算负担。',
    )
    expect(pieces[0]?.at(-1)).toBe('。')
  })

  function model(): InlinePageModel {
    const built = buildInlineModel({ page: 1, width: 612, height: 792, items: pageFixture() })
    return built
  }

  it('grows only downward, pushing later translated paragraphs in the same lane', () => {
    const source = model()
    const translations = Object.fromEntries(
      source.units.filter((unit) => unit.eligible).map((unit) => [unit.id, '中文译文']),
    )
    const plan = planInlineTranslation({
      model: source,
      translations,
      scale: 1,
      measure: (unit) => (unit.kind === 'caption' ? 18 : 40),
    })
    const body = plan.placements.filter((unit) => unit.kind === 'body')
    expect(body).toHaveLength(2)
    expect(plan.placements.some((unit) => unit.kind === 'title')).toBe(true)
    expect(plan.fallbackIds).toEqual([])
    expect(body[1]!.y).toBeGreaterThanOrEqual(body[0]!.y + 40)
    expect(plan.height).toBeGreaterThanOrEqual(792)
  })

  it('keeps a fixed figure and falls back only the paragraph that cannot fit', () => {
    const source = model()
    const eligible = source.units.filter((unit) => unit.eligible)
    const translations = Object.fromEntries(eligible.map((unit) => [unit.id, '中文译文']))
    // A foreground drawing under the title leaves too little room for a tall
    // translated title. Fixed content must not move and the whole page stays
    // in its original layout; only that title is a local fallback.
    const plan = planInlineTranslation({
      model: source,
      translations,
      scale: 1,
      graphics: [{ x: 0.05, y: 0.16, width: 0.8, height: 0.06 }],
      measure: (unit) => (unit.kind === 'title' ? 120 : 30),
    })
    expect(plan.fallbackIds.length).toBeGreaterThan(0)
    for (const placed of plan.placements) {
      const rect = { x: 0, y: 0.16 * 792, width: 612, height: 0.06 * 792 }
      const overlaps = placed.y < rect.y + rect.height && placed.y + 30 > rect.y
      expect(overlaps && placed.x < rect.x + rect.width).toBe(false)
    }
    expect(plan.placements.length + plan.fallbackIds.length).toBe(eligible.length)
  })
})

describe('Host inline translation and cache', () => {
  it('stores only successful plain text and reuses it without a model call', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'rd-inline-'))
    roots.push(root)
    let calls = 0
    const llm = {
      async complete(request: { user: string }): Promise<string> {
        calls += 1
        const ids = [...request.user.matchAll(/\[\[(b\d+)\]\]/g)].map((match) => match[1])
        return JSON.stringify(Object.fromEntries(ids.map((id) => [id, `中文-${id}`])))
      },
    }
    const units = [
      { id: 'p1-c0', text: 'First paragraph.', kind: 'body' as const },
      { id: 'p1-c18', text: 'Second paragraph.', kind: 'body' as const },
    ]
    const first = await translateInlineUnits(root, { id: 'paper-1', title: 'Paper' }, 1, units, {
      llm,
    })
    expect(first.cached).toBe(false)
    expect(first.units.map((unit) => unit.zh)).toEqual(['中文-b1', '中文-b2'])
    expect(first.missingIds).toEqual([])
    expect(calls).toBe(1)
    const second = await translateInlineUnits(root, { id: 'paper-1', title: 'Paper' }, 1, units, {
      llm,
    })
    expect(second.cached).toBe(true)
    expect(calls).toBe(1)
    // A changed source at the same id is never allowed to reuse old Chinese.
    const changed = [{ ...units[0]!, text: 'Changed source paragraph.' }]
    const third = await translateInlineUnits(root, { id: 'paper-1', title: 'Paper' }, 1, changed, {
      llm,
    })
    expect(third.cached).toBe(false)
    expect(calls).toBe(2)
    expect(third.units[0]?.zh).toBe('中文-b1')
  })
})
