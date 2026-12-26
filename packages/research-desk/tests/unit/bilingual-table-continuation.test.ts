import { describe, expect, it } from 'vitest'
import {
  type BilingualMirrorMemo,
  clearBilingualMemoCache,
  linkedTablePageModel,
  registerTablePageAttachment,
} from '../../src/client/bilingual/mirror-page.js'
import {
  attachMedia,
  type BilingualPageModel,
  type BilingualRawItem,
  buildBilingualModel,
} from '../../src/client/bilingual/model.js'
import {
  clearTableContinuationStore,
  lookupPrefetchedTablePageModel,
  MAX_PREFETCHED_TABLE_MODELS,
  prefetchTablePageAttachment,
  tableContinuationStoreStats,
} from '../../src/client/bilingual/table-continuation-store.js'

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

function alignedRows(startBaseline: number): BilingualRawItem[] {
  return [
    line('Model', 100, startBaseline, 25),
    line('Acc.', 205, startBaseline, 25),
    line('Latency', 265, startBaseline, 35),
    line('Fast-RUA', 100, startBaseline + 15, 40),
    line('84.10', 205, startBaseline + 15, 25),
    line('12.30', 265, startBaseline + 15, 25),
    line('Baseline', 100, startBaseline + 30, 40),
    line('70.25', 205, startBaseline + 30, 25),
    line('18.40', 265, startBaseline + 30, 25),
    line('Ablation', 100, startBaseline + 45, 40),
    line('61.40', 205, startBaseline + 45, 25),
    line('21.80', 265, startBaseline + 45, 25),
  ]
}

function tablePage(page: number, caption: string, top = false): BilingualPageModel {
  const captionBaseline = top ? 80 : 500
  const rowBaseline = captionBaseline + 30
  const base = buildBilingualModel({
    page,
    width: 612,
    height: 792,
    items: [line(caption, 183, captionBaseline, 35), ...alignedRows(rowBaseline)],
  })
  return attachMedia(base, [])
}

function tablesOf(model: BilingualPageModel | undefined) {
  return model?.blocks.filter((block) => block.kind === 'table') ?? []
}

function tableContinuation(paperId: string, bytes: Uint8Array, page: number) {
  return {
    paperId,
    bytes,
    page,
  }
}

describe('T05 cross-page table continuation wiring', () => {
  it('links an explicit continued label and a bare repeated label to the previous-page table without changing captions or merging crops', () => {
    for (const caption of ['Table 2 (continued)', 'Table 2']) {
      const cache = new Map<number, BilingualMirrorMemo>()
      const bytes = new Uint8Array([1, 2, 3])
      const first = tablePage(8, 'Table 2', false)
      const second = tablePage(9, caption, true)
      const firstTable = tablesOf(first)[0]
      const secondTable = tablesOf(second)[0]
      expect(firstTable?.id).toBe('p8-table-1')
      expect(secondTable?.id).toBe('p9-table-1')
      expect(firstTable?.continued).toBeUndefined()

      registerTablePageAttachment(cache, {
        ...tableContinuation('paper-a', bytes, 8),
        model: first,
      })
      const linkedSecond = linkedTablePageModel(cache, {
        ...tableContinuation('paper-a', bytes, 9),
        base: second,
      })
      const linkedTable = tablesOf(linkedSecond)[0]
      expect(linkedTable).toMatchObject({
        id: 'p9-table-1',
        kind: 'table',
        continued: true,
        continuationOf: 'p8-table-1',
        x: secondTable?.x,
        y: secondTable?.y,
        width: secondTable?.width,
        height: secondTable?.height,
      })
      expect(linkedTable?.continuedTo).toBeUndefined()
      // The continuation page never inherits or duplicates the previous page's table.
      expect(tablesOf(linkedSecond).map((block) => block.id)).toEqual(['p9-table-1'])
      // Captions are untouched: a bare repeated label stays the same caption and
      // is not rewritten, removed or marked as a new first-table title.
      const captionBlock = linkedSecond.blocks.find((block) => block.kind === 'caption')
      expect(captionBlock?.text).toBe(caption)
      expect(
        linkedSecond.blocks.some((block) => block.kind === 'caption' && block.continued === true),
      ).toBe(false)
      // The cached base model used for future associations stays unmodified.
      // An explicit "(continued)" label is already marked by attachMedia; a
      // bare repeated label only gains `continued` in the linked result above.
      if (caption === 'Table 2') {
        expect(tablesOf(second)[0]?.continued).toBeUndefined()
      }
      expect(tablesOf(second)[0]?.continuationOf).toBeUndefined()

      registerTablePageAttachment(cache, {
        ...tableContinuation('paper-a', bytes, 9),
        model: second,
      })
      const linkedFirst = linkedTablePageModel(cache, {
        ...tableContinuation('paper-a', bytes, 8),
        base: first,
      })
      const firstLinkedTable = tablesOf(linkedFirst)[0]
      expect(firstLinkedTable?.continuedTo).toBe('p9-table-1')
      // The first page gets the outgoing link only; its table/title is not
      // upgraded into a continuation and gets no continued flag for a badge.
      expect(firstLinkedTable?.continued).toBeUndefined()
      expect(firstLinkedTable?.continuationOf).toBeUndefined()
      const firstCaption = linkedFirst.blocks.find((block) => block.kind === 'caption')
      expect(firstCaption?.text).toBe('Table 2')
      expect(firstCaption?.kind).toBe('caption')
    }
  })

  it('recomputes symmetrically regardless of which page registers first', () => {
    const cache = new Map<number, BilingualMirrorMemo>()
    const bytes = new Uint8Array([4])
    const first = tablePage(8, 'Table 2', false)
    const second = tablePage(9, 'Table 2 (continued)', true)
    registerTablePageAttachment(cache, {
      ...tableContinuation('paper-a', bytes, 9),
      model: second,
    })
    const beforePrevious = linkedTablePageModel(cache, {
      ...tableContinuation('paper-a', bytes, 8),
      base: first,
    })
    // The association is symmetric across the document's cached pages: the
    // first page already knows its outgoing link, while the second page has
    // not yet been given its incoming `continued` link in this read.
    expect(tablesOf(beforePrevious)[0]?.continuedTo).toBe('p9-table-1')
    expect(tablesOf(beforePrevious)[0]?.continuationOf).toBeUndefined()
    expect(tablesOf(beforePrevious)[0]?.continued).toBeUndefined()

    registerTablePageAttachment(cache, {
      ...tableContinuation('paper-a', bytes, 8),
      model: first,
    })
    const afterFirst = linkedTablePageModel(cache, {
      ...tableContinuation('paper-a', bytes, 8),
      base: first,
    })
    const afterSecond = linkedTablePageModel(cache, {
      ...tableContinuation('paper-a', bytes, 9),
      base: second,
    })
    expect(tablesOf(afterFirst)[0]?.continuedTo).toBe('p9-table-1')
    expect(tablesOf(afterFirst)[0]?.continued).toBeUndefined()
    expect(tablesOf(afterSecond)[0]?.continued).toBe(true)
    expect(tablesOf(afterSecond)[0]?.continuationOf).toBe('p8-table-1')
  })

  it('never links pages across documents, memo caches, unrelated table labels or after cache clearing', () => {
    const cacheA = new Map<number, BilingualMirrorMemo>()
    const cacheB = new Map<number, BilingualMirrorMemo>()
    const bytesA = new Uint8Array([1])
    const bytesB = new Uint8Array([2])
    const first = tablePage(8, 'Table 2', false)
    const bareContinuation = tablePage(9, 'Table 2', true)
    const unrelated = tablePage(9, 'Table 1', true)
    registerTablePageAttachment(cacheA, {
      ...tableContinuation('paper-a', bytesA, 8),
      model: first,
    })

    // Same memoCache, but different document bytes or paperId: no cross-talk.
    for (const scope of [
      tableContinuation('paper-a', bytesB, 9),
      tableContinuation('paper-b', bytesA, 9),
      tableContinuation('paper-b', bytesB, 9),
    ]) {
      const linked = linkedTablePageModel(cacheA, { ...scope, base: bareContinuation })
      expect(tablesOf(linked)[0]?.continued).toBeUndefined()
      expect(tablesOf(linked)[0]?.continuationOf).toBeUndefined()
    }
    // Another memoCache is a separate scope even with the same document key.
    const otherCache = linkedTablePageModel(cacheB, {
      ...tableContinuation('paper-a', bytesA, 9),
      base: bareContinuation,
    })
    expect(tablesOf(otherCache)[0]?.continued).toBeUndefined()
    // Unrelated labels in the same document stay ordinary tables.
    const unrelatedLinked = linkedTablePageModel(cacheA, {
      ...tableContinuation('paper-a', bytesA, 9),
      base: unrelated,
    })
    expect(tablesOf(unrelatedLinked)[0]?.continued).toBeUndefined()
    expect(tablesOf(unrelatedLinked)[0]?.continuationOf).toBeUndefined()
    // Registering a page 9 under another document cannot borrow page 8 from paper-a.
    registerTablePageAttachment(cacheA, {
      ...tableContinuation('paper-b', bytesB, 9),
      model: bareContinuation,
    })
    const otherDocument = linkedTablePageModel(cacheA, {
      ...tableContinuation('paper-b', bytesB, 9),
      base: bareContinuation,
    })
    expect(tablesOf(otherDocument)[0]?.continued).toBeUndefined()
    // The same document still links; overwriting page 9 with paper-a is isolated by key.
    registerTablePageAttachment(cacheA, {
      ...tableContinuation('paper-a', bytesA, 9),
      model: bareContinuation,
    })
    const sameDocument = linkedTablePageModel(cacheA, {
      ...tableContinuation('paper-a', bytesA, 9),
      base: bareContinuation,
    })
    expect(tablesOf(sameDocument)[0]?.continued).toBe(true)
    expect(tablesOf(sameDocument)[0]?.continuationOf).toBe('p8-table-1')

    // Clearing the per-paper memo cache also forgets its attachment scope.
    clearBilingualMemoCache(cacheA)
    const afterClear = linkedTablePageModel(cacheA, {
      ...tableContinuation('paper-a', bytesA, 9),
      base: bareContinuation,
    })
    expect(tablesOf(afterClear)[0]?.continued).toBeUndefined()
    expect(tablesOf(afterClear)[0]?.continuationOf).toBeUndefined()
  })
})

describe('T05 parent/session prefetch for unmounted previous pages', () => {
  it('prefetches only the previous page model and links page 9 before page 8 is ever mounted', async () => {
    const cache = new Map<number, BilingualMirrorMemo>()
    const bytes = new Uint8Array([7, 8, 9])
    const first = tablePage(8, 'Table 2', false)
    const second = tablePage(9, 'Table 2', true)
    let loads = 0
    const load = async (): Promise<BilingualPageModel> => {
      loads += 1
      return first
    }
    const request = {
      paperId: 'paper-a',
      bytes,
      page: 8,
      documentKey: 'doc-a',
      load,
      isCurrent: () => true,
    }
    // Concurrent/duplicate parent requests share one parse.
    await Promise.all([
      prefetchTablePageAttachment(cache, request),
      prefetchTablePageAttachment(cache, { ...request }),
    ])
    expect(loads).toBe(1)
    await prefetchTablePageAttachment(cache, { ...request })
    expect(loads).toBe(1)
    expect(
      lookupPrefetchedTablePageModel(cache, {
        paperId: 'paper-a',
        bytes,
        page: 8,
        documentKey: 'doc-a',
      }),
    ).toBe(first)

    const linked = linkedTablePageModel(cache, {
      paperId: 'paper-a',
      bytes,
      page: 9,
      documentKey: 'doc-a',
      base: second,
    })
    expect(tablesOf(linked)[0]).toMatchObject({
      id: 'p9-table-1',
      continued: true,
      continuationOf: 'p8-table-1',
    })
    expect(tablesOf(linked)[0]?.continuedTo).toBeUndefined()
    expect(tableContinuationStoreStats(cache)).toMatchObject({
      mountedPages: [],
      prefetchedPages: [8],
      prefetchedCount: 1,
      inFlight: 0,
    })
  })

  it('never lets prefetched or mounted page models cross paper, documentKey or byte identity', async () => {
    const cache = new Map<number, BilingualMirrorMemo>()
    const bytesA = new Uint8Array([1, 1])
    const bytesB = new Uint8Array([2, 2])
    const first = tablePage(8, 'Table 2', false)
    const second = tablePage(9, 'Table 2', true)
    await prefetchTablePageAttachment(cache, {
      paperId: 'paper-a',
      bytes: bytesA,
      page: 8,
      documentKey: 'doc-a1',
      load: async () => first,
      isCurrent: () => true,
    })
    const linkedWithin = linkedTablePageModel(cache, {
      paperId: 'paper-a',
      bytes: bytesA,
      page: 9,
      documentKey: 'doc-a1',
      base: second,
    })
    expect(tablesOf(linkedWithin)[0]?.continued).toBe(true)

    // Same prefetched page 8 must not link across any part of the identity.
    for (const scope of [
      { paperId: 'paper-a', bytes: bytesA, documentKey: 'doc-a2' },
      { paperId: 'paper-b', bytes: bytesA, documentKey: 'doc-a1' },
      { paperId: 'paper-a', bytes: bytesB, documentKey: 'doc-a1' },
      { paperId: 'paper-a', bytes: bytesA, documentKey: undefined },
    ]) {
      const linked = linkedTablePageModel(cache, { ...scope, page: 9, base: second })
      expect(tablesOf(linked)[0]?.continued).toBeUndefined()
      expect(tablesOf(linked)[0]?.continuationOf).toBeUndefined()
    }

    // A mounted page-8 model follows the same identity boundary.
    registerTablePageAttachment(cache, {
      paperId: 'paper-b',
      bytes: bytesB,
      page: 8,
      documentKey: 'doc-b1',
      model: first,
    })
    const otherDocument = linkedTablePageModel(cache, {
      paperId: 'paper-a',
      bytes: bytesA,
      page: 9,
      documentKey: 'doc-a2',
      base: second,
    })
    expect(tablesOf(otherDocument)[0]?.continued).toBeUndefined()
    const paperB = linkedTablePageModel(cache, {
      paperId: 'paper-b',
      bytes: bytesB,
      page: 9,
      documentKey: 'doc-b1',
      base: second,
    })
    expect(tablesOf(paperB)[0]).toMatchObject({
      continued: true,
      continuationOf: 'p8-table-1',
    })
  })

  it('fails safe to no badge and drops late prefetches after clear or session mismatch', async () => {
    const cache = new Map<number, BilingualMirrorMemo>()
    const bytes = new Uint8Array([3, 4])
    const first = tablePage(8, 'Table 2', false)
    const second = tablePage(9, 'Table 2', true)
    await expect(
      prefetchTablePageAttachment(cache, {
        paperId: 'paper-a',
        bytes,
        page: 8,
        documentKey: 'doc-a',
        load: async () => {
          throw new Error('模拟上页解析失败')
        },
        isCurrent: () => true,
      }),
    ).resolves.toBeUndefined()
    expect(tableContinuationStoreStats(cache)).toMatchObject({
      prefetchedCount: 0,
      inFlight: 0,
    })
    const failed = linkedTablePageModel(cache, {
      paperId: 'paper-a',
      bytes,
      page: 9,
      documentKey: 'doc-a',
      base: second,
    })
    expect(tablesOf(failed)[0]?.continued).toBeUndefined()

    let release: ((model: BilingualPageModel) => void) | undefined
    const pending = prefetchTablePageAttachment(cache, {
      paperId: 'paper-a',
      bytes,
      page: 8,
      documentKey: 'doc-a',
      load: () =>
        new Promise<BilingualPageModel>((resolve) => {
          release = resolve
        }),
      isCurrent: () => true,
    })
    await Promise.resolve()
    clearTableContinuationStore(cache)
    release?.(first)
    await pending
    expect(tableContinuationStoreStats(cache)).toMatchObject({
      prefetchedCount: 0,
      inFlight: 0,
    })
    const afterClear = linkedTablePageModel(cache, {
      paperId: 'paper-a',
      bytes,
      page: 9,
      documentKey: 'doc-a',
      base: second,
    })
    expect(tablesOf(afterClear)[0]?.continued).toBeUndefined()

    // A late result whose session guard reports stale is also discarded.
    let releaseStale: ((model: BilingualPageModel) => void) | undefined
    let current = true
    const stale = prefetchTablePageAttachment(cache, {
      paperId: 'paper-a',
      bytes,
      page: 8,
      documentKey: 'doc-a',
      load: () =>
        new Promise<BilingualPageModel>((resolve) => {
          releaseStale = resolve
        }),
      isCurrent: () => current,
    })
    await Promise.resolve()
    current = false
    releaseStale?.(first)
    await stale
    expect(tableContinuationStoreStats(cache)).toMatchObject({
      prefetchedCount: 0,
      inFlight: 0,
    })
  })

  it('bounds retained prefetched models and drops the duplicate when a prefetched page mounts', async () => {
    const cache = new Map<number, BilingualMirrorMemo>()
    const bytes = new Uint8Array([5, 6])
    for (const page of [8, 9, 10]) {
      const model = tablePage(page, 'Table 2', page > 8)
      await prefetchTablePageAttachment(cache, {
        paperId: 'paper-a',
        bytes,
        page,
        documentKey: 'doc-a',
        load: async () => model,
        isCurrent: () => true,
      })
    }
    expect(MAX_PREFETCHED_TABLE_MODELS).toBe(2)
    expect(tableContinuationStoreStats(cache).prefetchedPages).toEqual([9, 10])
    expect(
      lookupPrefetchedTablePageModel(cache, {
        paperId: 'paper-a',
        bytes,
        page: 8,
        documentKey: 'doc-a',
      }),
    ).toBeUndefined()
    expect(
      lookupPrefetchedTablePageModel(cache, {
        paperId: 'paper-a',
        bytes,
        page: 10,
        documentKey: 'doc-a',
      }),
    ).toBeDefined()

    const mountedModel = tablePage(10, 'Table 2', true)
    registerTablePageAttachment(cache, {
      paperId: 'paper-a',
      bytes,
      page: 10,
      documentKey: 'doc-a',
      model: mountedModel,
    })
    const stats = tableContinuationStoreStats(cache)
    expect(stats.mountedPages).toEqual([10])
    expect(stats.prefetchedPages).toEqual([9])
    expect(stats.prefetchedCount).toBeLessThanOrEqual(MAX_PREFETCHED_TABLE_MODELS)
  })
})
