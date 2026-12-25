import { describe, expect, it } from 'vitest'
import {
  type BilingualGraphicBox,
  type BilingualPageModel,
  type BilingualRawItem,
  bilingualSourceUnits,
  buildBilingualModel,
  MEDIA_FALLBACK_GRACE_MS,
  planBilingualMedia,
} from '../../src/client/bilingual/model.js'
import { PageTranslationSession } from '../../src/client/bilingual/page-session.js'
import { inlineToolbarModel } from '../../src/client/bilingual/toolbar-status.js'
import type {
  InlineSourceUnit,
  InlineTranslationAttemptResult,
  InlineTranslationResult,
} from '../../src/shared/translate.js'

function line(
  text: string,
  x: number,
  baseline: number,
  width: number,
  fontName = 'body',
): BilingualRawItem {
  return {
    str: text,
    transform: [10, 0, 0, 10, x, baseline],
    width,
    height: 10,
    fontName,
  }
}

function rect(x: number, y: number, width: number, height: number): BilingualGraphicBox {
  return { x: x / 612, y: y / 792, width: width / 612, height: height / 792 }
}

const LATE_GRAPHICS = [rect(98, 120, 210, 1.2), rect(98, 174, 210, 1.2)]

/** Text evidence alone cannot confirm a table; two recorded horizontal rules can. */
function rulesLateBase(page = 10): BilingualPageModel {
  return buildBilingualModel({
    page,
    width: 612,
    height: 792,
    items: [
      line('Table 9', 100, 100, 35),
      line('84.10 12.30 70.25', 120, 145, 150),
      line('The measured values above are preserved as original table pixels.', 72, 240, 340),
    ],
  })
}

function paragraph(index: number, length = 520): string {
  const stem = `Paragraph ${index} reports measured accuracy and latency across the evaluation settings while preserving the original benchmark evidence. `
  let text = stem.repeat(Math.ceil(length / stem.length)).slice(0, length)
  if (!text.endsWith('.')) text = `${text.slice(0, length - 1)}.`
  return text
}

/** Two aligned tables, two captions and nine prose paragraphs (11 final units / 4 batches). */
function twoTableBase(page = 8): BilingualPageModel {
  const rows = (start: number, values: readonly string[]): BilingualRawItem[] => [
    line('Model', 100, start, 25),
    line('Score', 205, start, 30),
    line('Delta', 265, start, 30),
    line('Fast-RUA', 100, start + 15, 40),
    line(values[0] ?? '', 205, start + 15, 25),
    line(values[1] ?? '', 265, start + 15, 25),
    line('Baseline', 100, start + 30, 40),
    line(values[2] ?? '', 205, start + 30, 25),
    line(values[3] ?? '', 265, start + 30, 25),
    line('Ablation', 100, start + 45, 40),
    line(values[4] ?? '', 205, start + 45, 25),
    line(values[5] ?? '', 265, start + 45, 25),
  ]
  return buildBilingualModel({
    page,
    width: 612,
    height: 792,
    items: [
      line('Table 1. Accuracy and latency on the held-out benchmark.', 110, 100, 330),
      ...rows(130, ['84.10', '12.30', '70.25', '18.40', '61.40', '21.80']),
      line(paragraph(1), 72, 210, 468),
      line(paragraph(2), 72, 240, 468),
      line(paragraph(3), 72, 270, 468),
      line(paragraph(4), 72, 300, 468),
      line('Table 2. Ablation results across evaluation settings.', 110, 335, 330),
      ...rows(365, ['91.20', '+2.10', '88.40', '+0.80', '86.10', '-1.10']),
      line(paragraph(5), 72, 445, 468),
      line(paragraph(6), 72, 475, 468),
      line(paragraph(7), 72, 505, 468),
      line(paragraph(8), 72, 535, 468),
      line(paragraph(9), 72, 565, 468),
    ],
  })
}

function unitsOf(model: BilingualPageModel | undefined): InlineSourceUnit[] {
  return model === undefined ? [] : bilingualSourceUnits(model, false)
}

/** Mirrors PageTranslationSession.nextPendingBatch(maxChars 1600, maxUnits 6). */
function batchesOf(units: readonly InlineSourceUnit[]): InlineSourceUnit[][] {
  const batches: InlineSourceUnit[][] = []
  let batch: InlineSourceUnit[] = []
  let chars = 0
  for (const unit of units) {
    if (batch.length > 0 && (batch.length >= 6 || chars + unit.text.length > 1600)) {
      batches.push(batch)
      batch = []
      chars = 0
    }
    batch.push(unit)
    chars += unit.text.length
  }
  if (batch.length > 0) batches.push(batch)
  return batches
}

function resultFor(
  page: number,
  units: readonly InlineSourceUnit[],
  accepted: readonly InlineSourceUnit[] = units,
): InlineTranslationResult {
  return {
    page,
    units: accepted.map((unit) => ({ ...unit, zh: `译文 ${unit.id}` })),
    missingIds: units
      .filter((unit) => !accepted.some((item) => item.id === unit.id))
      .map((unit) => unit.id),
    cached: false,
  }
}

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('T01 media readiness planning', () => {
  it('stays extracting/waiting before the grace expires and never sends early', () => {
    const base = rulesLateBase()
    expect(planBilingualMedia({ hasSourceCanvas: true, fallbackElapsed: false })).toEqual({
      mode: 'extracting',
      degraded: false,
    })
    expect(
      planBilingualMedia({ model: base, hasSourceCanvas: true, fallbackElapsed: false }),
    ).toMatchObject({ mode: 'waiting', degraded: false })
    expect(
      planBilingualMedia({
        model: base,
        graphics: LATE_GRAPHICS,
        hasSourceCanvas: false,
        fallbackElapsed: false,
      }),
    ).toMatchObject({ mode: 'waiting', degraded: false })
    expect(MEDIA_FALLBACK_GRACE_MS).toBeGreaterThan(0)
    expect(MEDIA_FALLBACK_GRACE_MS).toBeLessThanOrEqual(2000)
  })

  it('falls back to determinable text blocks after the bounded grace when graphics are absent', () => {
    const base = rulesLateBase()
    const fallback = planBilingualMedia({
      model: base,
      hasSourceCanvas: true,
      fallbackElapsed: true,
    })
    expect(fallback).toMatchObject({ mode: 'fallback', degraded: true })
    const units = unitsOf(fallback.displayModel)
    expect(units.map((unit) => unit.text)).toEqual([
      'Table 9',
      '84.10 12.30 70.25',
      'The measured values above are preserved as original table pixels.',
    ])
    expect(fallback.displayModel?.blocks.filter((block) => block.kind === 'table')).toEqual([])
  })

  it('keeps the normal ready path final-visible-only and never uses fallback when media is ready', () => {
    const base = rulesLateBase()
    const ready = planBilingualMedia({
      model: base,
      graphics: LATE_GRAPHICS,
      hasSourceCanvas: true,
      fallbackElapsed: false,
    })
    expect(ready).toMatchObject({ mode: 'ready', degraded: false })
    expect(unitsOf(ready.displayModel).map((unit) => unit.text)).toEqual([
      'Table 9',
      'The measured values above are preserved as original table pixels.',
    ])
    expect(ready.displayModel?.blocks.filter((block) => block.kind === 'table')).toHaveLength(1)
    // Even if a stale fallback flag is still set, ready media always wins.
    const lateReady = planBilingualMedia({
      model: base,
      graphics: LATE_GRAPHICS,
      hasSourceCanvas: true,
      fallbackElapsed: true,
    })
    expect(lateReady).toMatchObject({ mode: 'ready', degraded: false })
    expect(unitsOf(lateReady.displayModel)).toEqual(unitsOf(ready.displayModel))
    // A missing painted canvas after the grace still translates only the already cropped blocks.
    const canvasFallback = planBilingualMedia({
      model: base,
      graphics: LATE_GRAPHICS,
      hasSourceCanvas: false,
      fallbackElapsed: true,
    })
    expect(canvasFallback).toMatchObject({ mode: 'fallback', degraded: true })
    expect(unitsOf(canvasFallback.displayModel)).toEqual(unitsOf(ready.displayModel))
  })

  it('refines late graphics to the final visible blocks with stable ids and no duplicates', () => {
    const base = rulesLateBase()
    const fallback = planBilingualMedia({
      model: base,
      hasSourceCanvas: true,
      fallbackElapsed: true,
    })
    const ready = planBilingualMedia({
      model: base,
      graphics: LATE_GRAPHICS,
      hasSourceCanvas: true,
      fallbackElapsed: false,
    })
    const before = unitsOf(fallback.displayModel)
    const after = unitsOf(ready.displayModel)
    expect(before).toHaveLength(3)
    expect(after).toHaveLength(2)
    const covered = before.find((unit) => unit.text === '84.10 12.30 70.25')
    expect(covered).toBeDefined()
    expect(after.some((unit) => unit.id === covered?.id)).toBe(false)
    expect(
      after.every((unit) => before.some((old) => old.id === unit.id && old.text === unit.text)),
    ).toBe(true)
    const ids = after.map((unit) => unit.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ready.displayModel?.blocks.filter((block) => block.kind === 'table')).toHaveLength(1)
    expect(ready.displayModel?.blocks.find((block) => block.id === ids[0])?.kind).toBe('caption')
  })

  it('normal two-table page sends only its two captions and nine prose blocks in four batches', () => {
    const base = twoTableBase()
    const ready = planBilingualMedia({
      model: base,
      graphics: [],
      hasSourceCanvas: true,
      fallbackElapsed: false,
    })
    expect(ready).toMatchObject({ mode: 'ready', degraded: false })
    const model = ready.displayModel
    expect(model?.blocks.filter((block) => block.kind === 'table')).toHaveLength(2)
    expect(model?.blocks.filter((block) => block.kind === 'caption')).toHaveLength(2)
    const units = unitsOf(model)
    expect(units).toHaveLength(11)
    expect(units.filter((unit) => unit.kind === 'caption')).toHaveLength(2)
    expect(units.filter((unit) => unit.kind === 'body')).toHaveLength(9)
    expect(units.map((unit) => unit.text)).toEqual([
      'Table 1. Accuracy and latency on the held-out benchmark.',
      paragraph(1),
      paragraph(2),
      paragraph(3),
      paragraph(4),
      'Table 2. Ablation results across evaluation settings.',
      paragraph(5),
      paragraph(6),
      paragraph(7),
      paragraph(8),
      paragraph(9),
    ])
    for (const numeric of [
      '84.10',
      '12.30',
      '70.25',
      '18.40',
      '61.40',
      '21.80',
      '91.20',
      '+2.10',
      '88.40',
      '+0.80',
      '86.10',
      '-1.10',
    ]) {
      expect(units.some((unit) => unit.text.includes(numeric))).toBe(false)
    }
    const batches = batchesOf(units)
    expect(batches.map((batch) => batch.length)).toEqual([3, 3, 3, 2])
    expect(batches.flat().map((unit) => unit.id)).toEqual(units.map((unit) => unit.id))
    expect(new Set(units.map((unit) => unit.id)).size).toBe(11)
  })
})

describe('T01 late media refinement in PageTranslationSession', () => {
  it('after late graphics requests only the still-missing final visible blocks, never the already accepted prose', async () => {
    const base = rulesLateBase()
    const fallbackUnits = unitsOf(
      planBilingualMedia({ model: base, hasSourceCanvas: true, fallbackElapsed: true })
        .displayModel,
    )
    const finalUnits = unitsOf(
      planBilingualMedia({
        model: base,
        graphics: LATE_GRAPHICS,
        hasSourceCanvas: true,
        fallbackElapsed: false,
      }).displayModel,
    )
    expect(fallbackUnits.map((unit) => unit.text)).toEqual([
      'Table 9',
      '84.10 12.30 70.25',
      'The measured values above are preserved as original table pixels.',
    ])
    const firstBatch = deferred<InlineTranslationResult>()
    const requested: string[][] = []
    const session = new PageTranslationSession('paper-t01-partial', 10, {
      maxChars: 1600,
      maxUnits: 1,
    })
    session.configure(async (batch) => {
      requested.push(batch.map((unit) => unit.id))
      if (requested.length === 1) return firstBatch.promise
      return resultFor(10, batch)
    })
    session.setUnits(fallbackUnits)
    session.setActive(true)
    expect(requested).toEqual([[fallbackUnits[0]?.id]])
    // Late rules arrive while the caption is still in flight: the numeric row
    // is covered, the caption keeps its id/text (kind refines to caption) and
    // only the remaining prose paragraph should be requested next.
    session.setUnits(finalUnits)
    firstBatch.resolve(resultFor(10, fallbackUnits.slice(0, 1)))
    await session.idle()
    expect(requested).toEqual([[fallbackUnits[0]?.id], [finalUnits[1]?.id]])
    const snapshot = session.getSnapshot()
    expect(snapshot).toMatchObject({
      phase: 'complete',
      translated: 2,
      total: 2,
      pending: 0,
      failedCount: 0,
      runningIds: [],
    })
    expect(snapshot.units.map((unit) => [unit.id, unit.kind])).toEqual([
      [finalUnits[0]?.id, 'caption'],
      [finalUnits[1]?.id, 'body'],
    ])
    expect(Object.keys(snapshot.zh).sort()).toEqual(finalUnits.map((unit) => unit.id).sort())
    expect(snapshot.zh[fallbackUnits[1]?.id ?? '']).toBeUndefined()
    expect(snapshot.zh[finalUnits[0]?.id ?? '']).toBe(`译文 ${finalUnits[0]?.id}`)
    expect(snapshot.zh[finalUnits[1]?.id ?? '']).toBe(`译文 ${finalUnits[1]?.id}`)
  })

  it('hides a covered block after fallback completed, keeps accepted uncovered translations and sends nothing again', async () => {
    const base = rulesLateBase()
    const fallbackUnits = unitsOf(
      planBilingualMedia({ model: base, hasSourceCanvas: true, fallbackElapsed: true })
        .displayModel,
    )
    const finalUnits = unitsOf(
      planBilingualMedia({
        model: base,
        graphics: LATE_GRAPHICS,
        hasSourceCanvas: true,
        fallbackElapsed: false,
      }).displayModel,
    )
    expect(fallbackUnits).toHaveLength(3)
    expect(finalUnits).toHaveLength(2)
    const requested: string[][] = []
    const session = new PageTranslationSession('paper-t01', 10, { maxChars: 1600, maxUnits: 6 })
    session.configure(async (batch) => {
      requested.push(batch.map((unit) => unit.id))
      return resultFor(10, batch)
    })
    session.setUnits(fallbackUnits)
    session.setActive(true)
    await session.idle()
    expect(requested).toEqual([fallbackUnits.map((unit) => unit.id)])
    const initial = session.getSnapshot()
    expect(initial).toMatchObject({ phase: 'complete', translated: 3, total: 3, pending: 0 })
    expect(Object.keys(initial.zh).sort()).toEqual(fallbackUnits.map((unit) => unit.id).sort())

    session.setUnits(finalUnits)
    session.setActive(true)
    await session.idle()
    const refined = session.getSnapshot()
    expect(requested).toHaveLength(1)
    expect(refined).toMatchObject({
      phase: 'complete',
      translated: 2,
      total: 2,
      pending: 0,
      failedCount: 0,
      runningIds: [],
    })
    expect(refined.units.map((unit) => unit.id)).toEqual(finalUnits.map((unit) => unit.id))
    expect(new Set(refined.units.map((unit) => unit.id)).size).toBe(2)
    expect(Object.keys(refined.zh).sort()).toEqual(finalUnits.map((unit) => unit.id).sort())
    for (const unit of finalUnits) {
      expect(refined.zh[unit.id]).toBe(`译文 ${unit.id}`)
    }
    expect(refined.zh['p10-b6']).toBeUndefined()
    expect(refined.error).toBeUndefined()
    expect(refined.units.some((unit) => unit.text.includes('84.10'))).toBe(false)
  })

  it('does not repair or request again a covered block that was still in flight when graphics arrived', async () => {
    const base = rulesLateBase()
    const fallbackUnits = unitsOf(
      planBilingualMedia({ model: base, hasSourceCanvas: true, fallbackElapsed: true })
        .displayModel,
    )
    const finalUnits = unitsOf(
      planBilingualMedia({
        model: base,
        graphics: LATE_GRAPHICS,
        hasSourceCanvas: true,
        fallbackElapsed: false,
      }).displayModel,
    )
    const covered = fallbackUnits.find((unit) => unit.text === '84.10 12.30 70.25')
    expect(covered).toBeDefined()
    const gate = deferred<InlineTranslationAttemptResult>()
    let requestCalls = 0
    let repairCalls = 0
    const session = new PageTranslationSession('paper-t01-flight', 10, {
      maxChars: 1600,
      maxUnits: 6,
    })
    session.configure(
      async () => {
        requestCalls += 1
        return gate.promise
      },
      async () => {
        repairCalls += 1
        return {
          page: 10,
          units: [],
          missingIds: [],
          rejected: [],
          cached: false,
        }
      },
    )
    session.setUnits(fallbackUnits)
    session.setActive(true)
    expect(requestCalls).toBe(1)
    expect(session.getSnapshot().runningIds).toHaveLength(3)
    // The late crop covers the numeric row before the first batch returns.
    session.setUnits(finalUnits)
    const accepted = fallbackUnits.filter((unit) => unit.id !== covered?.id)
    gate.resolve({
      page: 10,
      units: accepted.map((unit) => ({ ...unit, zh: `译文 ${unit.id}` })),
      missingIds: covered === undefined ? [] : [covered.id],
      rejected:
        covered === undefined
          ? []
          : [{ id: covered.id, issues: [{ code: 'missing_output', message: '缺少数字行' }] }],
      repairToken: 'repair-covered-only',
      cached: false,
    })
    await session.idle()
    const snapshot = session.getSnapshot()
    expect(requestCalls).toBe(1)
    expect(repairCalls).toBe(0)
    expect(snapshot).toMatchObject({
      phase: 'complete',
      translated: 2,
      total: 2,
      pending: 0,
      failedCount: 0,
      runningIds: [],
    })
    expect(snapshot.units.map((unit) => unit.id)).toEqual(finalUnits.map((unit) => unit.id))
    expect(Object.keys(snapshot.zh).sort()).toEqual(finalUnits.map((unit) => unit.id).sort())
    expect(snapshot.zh[covered?.id ?? '']).toBeUndefined()
    expect(snapshot.error).toBeUndefined()
  })
})

describe('T01 toolbar fallback notice', () => {
  const complete = {
    page: 10,
    phase: 'ready' as const,
    state: 'complete' as const,
    translated: 11,
    pending: 0,
    failed: 0,
    total: 11,
    hasReferences: false,
    refreshing: false,
    inFlight: 0,
  }

  it('keeps the existing completed label without mediaFallback', () => {
    expect(inlineToolbarModel(complete).label).toBe('右页已译 11/11 段 · 可读中文版式')
    expect(inlineToolbarModel({ ...complete, mediaFallback: false }).label).toBe(
      '右页已译 11/11 段 · 可读中文版式',
    )
  })

  it('never reports a silent normal completion for fallback text translation', () => {
    const model = inlineToolbarModel({ ...complete, mediaFallback: true })
    expect(model).toMatchObject({
      label: '右页已译 11/11 段 · 图像未就绪，先译正文',
      tone: 'normal',
      busy: false,
      canRedo: true,
    })
    expect(model.label).not.toContain('可读中文版式')
  })

  it('keeps the fallback note visible during work, partial wait and cancellation', () => {
    expect(
      inlineToolbarModel({
        ...complete,
        state: 'translating',
        translated: 7,
        pending: 4,
        inFlight: 1,
        mediaFallback: true,
      }),
    ).toMatchObject({
      label: '正在翻译 1 段 · 已完成 7/11 段 · 图像未就绪，先译正文',
      tone: 'busy',
      busy: true,
      canStop: true,
    })
    expect(
      inlineToolbarModel({
        ...complete,
        state: 'waitingRetry',
        translated: 7,
        pending: 4,
        mediaFallback: true,
      }),
    ).toMatchObject({
      label: '已保留 7 段 · 还有 4 段 · 图像未就绪，先译正文',
      tone: 'normal',
      canRetry: true,
      retryLabel: '补译剩余 4 段',
    })
    expect(
      inlineToolbarModel({
        ...complete,
        state: 'cancelled',
        translated: 7,
        pending: 4,
        mediaFallback: true,
      }),
    ).toMatchObject({
      label: '已停止 · 已保留 7 段 · 还有 4 段 · 图像未就绪，先译正文',
      tone: 'muted',
      canRetry: true,
    })
  })
})
