import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  type ClientDiagnosticEvent,
  createClientDiagnostics,
  PageAttemptTracker,
} from '../../src/client/client-diagnostics'
import { configureDiagnostics } from '../../src/host/diagnostics'
import type { LlmTextPort } from '../../src/host/llm/port'
import { loadCachedPaperBrief, preparePaperBrief } from '../../src/host/translate/brief'
import { repairInlineTranslation, translateInlineAttempt } from '../../src/host/translate/inline'
import { buildContextSelection } from '../../src/host/vault/chat'
import { noteFilePath, pdfFilePath, vaultPaths } from '../../src/host/vault/config'
import { prepareContext, summarizeContext } from '../../src/host/vault/context'
import { renderNote } from '../../src/host/vault/note'
import {
  createVaultReader,
  resetVaultReaderRuntimeStats,
  vaultReaderRuntimeStats,
} from '../../src/host/vault/reader'
import { buildFixturePaper, READING_FIXTURE_TITLE } from '../helpers/generated-paper'

const roots: string[] = []
const TITLE = READING_FIXTURE_TITLE

afterEach(() => {
  configureDiagnostics(path.join(os.tmpdir(), 'e02-disabled'), { enabled: false })
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function seed(
  id: string,
  root = mkdtempSync(path.join(os.tmpdir(), 'rd-e02-coverage-')),
): { root: string; vault: string; pdf: string } {
  if (!roots.includes(root)) roots.push(root)
  const vault = path.join(root, 'vault')
  const pdf = pdfFilePath(vault, id)
  mkdirSync(path.dirname(pdf), { recursive: true })
  writeFileSync(pdf, buildFixturePaper())
  mkdirSync(path.dirname(noteFilePath(vault, id)), { recursive: true })
  writeFileSync(
    noteFilePath(vault, id),
    renderNote({
      id,
      title: TITLE,
      authors: ['Ada Lovelace', 'Alan Turing'],
      pdfPath: `Research/Papers/${id}/${id}.pdf`,
    }),
    'utf8',
  )
  return { root, vault, pdf }
}

const readCounters = [
  'parsePdfCalls',
  'pdfReadCalls',
  'pdfBytesRead',
  'parseCacheReadAttempts',
  'parseCacheHits',
  'parseCacheWrites',
] as const

function readSnapshot() {
  const stats = vaultReaderRuntimeStats()
  return Object.fromEntries(readCounters.map((key) => [key, stats[key]]))
}

describe('E02 real-PDF runtime evidence with VaultReader counters', () => {
  it('cold open parses/reads the PDF once; page turns, zoom/open geometry and text APIs stay hot', async () => {
    const { vault, pdf, root } = seed('e02-cycle')
    resetVaultReaderRuntimeStats()
    const reader = createVaultReader(vault)
    const opened = await reader.open('e02-cycle')
    expect(opened.pageCount).toBe(3)
    expect(opened.page).toMatchObject({ page: 1 })
    expect(opened.page.text.length).toBeGreaterThan(20)
    const openedSizes = opened.pageSizes ?? []
    expect(openedSizes).toHaveLength(3)
    expect(openedSizes.every((size) => size.width > 0 && size.height > 0)).toBe(true)
    expect(vaultReaderRuntimeStats()).toMatchObject({
      openCalls: 1,
      geometryMisses: 1,
      geometryHits: 0,
      parsePdfCalls: 1,
      pdfReadCalls: 1,
      pdfBytesRead: statSync(pdf).size,
      parseCacheReadAttempts: 1,
      parseCacheHits: 0,
      parseCacheWrites: 1,
    })

    // Reader page navigation: every requested page reuses geometry without
    // reopening the PDF, hashing it or consulting the parse cache again.
    for (const pageNumber of [2, 3, 1]) {
      const result = await reader.page('e02-cycle', pageNumber)
      expect(result.page.page).toBe(pageNumber)
      expect(result.pageCount).toBe(3)
      expect(result.page.lines.length).toBeGreaterThan(0)
    }
    // Host open + page requests re-emitted for a zoom/window geometry refresh.
    const reopened = await reader.open('e02-cycle')
    expect((reopened.pageSizes ?? []).map((size) => [size.width, size.height])).toEqual(
      openedSizes.map((size) => [size.width, size.height]),
    )
    expect((await reader.page('e02-cycle', 2)).page.page).toBe(2)
    expect(vaultReaderRuntimeStats()).toMatchObject({
      openCalls: 2,
      pageCalls: 4,
      geometryHits: 5,
      geometryMisses: 1,
    })
    expect(readSnapshot()).toEqual({
      parsePdfCalls: 1,
      pdfReadCalls: 1,
      pdfBytesRead: statSync(pdf).size,
      parseCacheReadAttempts: 1,
      parseCacheHits: 0,
      parseCacheWrites: 1,
    })

    // readText/fullText/identify/prepareContext all share that one snapshot;
    // a fresh reader instance in the same process also stays memory-hot.
    expect((await reader.readText?.('e02-cycle'))?.pages).toHaveLength(3)
    expect(await reader.fullText?.('e02-cycle')).toHaveLength(3)
    expect(await reader.identify?.('e02-cycle')).toMatchObject({
      contentSha256: opened.contentSha256,
    })
    expect(readSnapshot()).toEqual({
      parsePdfCalls: 1,
      pdfReadCalls: 1,
      pdfBytesRead: statSync(pdf).size,
      parseCacheReadAttempts: 1,
      parseCacheHits: 0,
      parseCacheWrites: 1,
    })

    const coldContext = await prepareContext(vault, 'e02-cycle', reader)
    expect(coldContext.cached).toBe(false)
    expect(coldContext.context.pageCount).toBe(3)
    const sameProcessReader = createVaultReader(vault)
    const cachedContext = await prepareContext(vault, 'e02-cycle', sameProcessReader)
    expect(cachedContext.cached).toBe(true)
    expect(cachedContext.document).toEqual(coldContext.document)
    expect(readSnapshot()).toEqual({
      parsePdfCalls: 1,
      pdfReadCalls: 1,
      pdfBytesRead: statSync(pdf).size,
      parseCacheReadAttempts: 1,
      parseCacheHits: 0,
      parseCacheWrites: 1,
    })

    const beforeSelection = vaultReaderRuntimeStats()
    const selection = buildContextSelection(coldContext.context, {
      charBudget: 1_200,
      tokenBudget: 180_000,
    })
    expect(selection.coverage.totalPages).toBe(3)
    expect(selection.text.length).toBeGreaterThan(0)
    expect(summarizeContext(coldContext.context, true).coverage).toEqual(
      buildContextSelection(coldContext.context).coverage,
    )
    expect(vaultReaderRuntimeStats()).toEqual(beforeSelection)
    expect(existsSync(root)).toBe(true)
  })

  it('switching papers evicts geometry only: reopen reads the bound parse cache once but never reparses/reads the PDF', async () => {
    const { vault, pdf, root } = seed('e02-geometry-a', undefined)
    const seededB = seed('e02-geometry-b', root)
    resetVaultReaderRuntimeStats()
    const reader = createVaultReader(vault)
    await reader.open('e02-geometry-a')
    expect(vaultReaderRuntimeStats()).toMatchObject({
      parsePdfCalls: 1,
      pdfReadCalls: 1,
      geometryMisses: 1,
      geometryHits: 0,
    })
    await reader.open('e02-geometry-b')
    // A's geometry was evicted by B (bounded LRU = one geometry); B parses once.
    expect(vaultReaderRuntimeStats()).toMatchObject({
      parsePdfCalls: 2,
      pdfReadCalls: 2,
      geometryMisses: 2,
      geometryHits: 0,
    })
    // A's long-lived text snapshot is still in memory for text-only callers.
    const aText = await reader.readText?.('e02-geometry-a')
    expect(aText?.pages).toHaveLength(3)
    expect(vaultReaderRuntimeStats()).toMatchObject({ snapshotHits: 1 })
    expect(vaultReaderRuntimeStats().parsePdfCalls).toBe(2)
    expect(vaultReaderRuntimeStats().pdfReadCalls).toBe(2)
    expect(vaultReaderRuntimeStats().parseCacheReadAttempts).toBe(2)

    // Reopening A asks for geometry again: one parse-cache JSON read, no
    // PDF byte read, no parse. The following page turn is geometry-hot.
    const reopenedA = await reader.open('e02-geometry-a')
    expect(reopenedA.pageCount).toBe(3)
    expect(vaultReaderRuntimeStats()).toMatchObject({
      parsePdfCalls: 2,
      pdfReadCalls: 2,
      parseCacheReadAttempts: 3,
      parseCacheHits: 1,
      parseCacheWrites: 2,
      geometryMisses: 3,
    })
    expect(statSync(pdf).size).toBeGreaterThan(0)
    expect(statSync(seededB.pdf).size).toBeGreaterThan(0)
    await reader.page('e02-geometry-a', 2)
    expect(vaultReaderRuntimeStats()).toMatchObject({
      parsePdfCalls: 2,
      pdfReadCalls: 2,
      parseCacheReadAttempts: 3,
      geometryHits: 1,
    })
  })

  it('brief preparation, cached brief lookup and normal/repair inline paths perform no extra vault parse or PDF read', async () => {
    const { vault, pdf, root } = seed('e02-brief')
    const id = 'e02-brief'
    const briefJson = JSON.stringify({
      domain: 'research reading methods',
      focus: 'paper refers to a research article in this fixture.',
      terms: [{ source: 'paper', target: '\u8bba\u6587', policy: 'strict' }],
    })
    let calls = 0
    const llm: LlmTextPort = {
      async complete() {
        calls += 1
        return briefJson
      },
    }
    resetVaultReaderRuntimeStats()
    const first = await preparePaperBrief(vault, { id, title: TITLE }, { llm, model: 'e02-model' })
    expect(first?.terms.map((term) => term.source)).toEqual(['paper'])
    expect(vaultReaderRuntimeStats()).toMatchObject({
      parsePdfCalls: 1,
      pdfReadCalls: 1,
      pdfBytesRead: statSync(pdf).size,
      parseCacheReadAttempts: 1,
      parseCacheWrites: 1,
    })
    const afterCold = readSnapshot()
    const second = await preparePaperBrief(vault, { id, title: TITLE }, { llm, model: 'e02-model' })
    expect(second).toEqual(first)
    expect(calls).toBe(1)
    expect(readSnapshot()).toEqual(afterCold)
    expect(await loadCachedPaperBrief(vault, { id, title: TITLE }, { model: 'e02-model' })).toEqual(
      first,
    )
    expect(readSnapshot()).toEqual(afterCold)
    const document = await createVaultReader(vault).identify?.(id)
    expect(document).toBeDefined()
    const beforeLookup = vaultReaderRuntimeStats()
    const fast = await loadCachedPaperBrief(
      vault,
      { id, title: TITLE },
      { model: 'e02-model', document, reader: createVaultReader(vault) },
    )
    expect(fast).toEqual(first)
    const afterLookup = vaultReaderRuntimeStats()
    expect(afterLookup.readTextCalls).toBe(beforeLookup.readTextCalls)
    expect(afterLookup.fullTextCalls).toBe(beforeLookup.fullTextCalls)
    expect(afterLookup.identifyCalls).toBe(beforeLookup.identifyCalls)
    expect(readSnapshot()).toEqual(afterCold)

    // Normal translate.inline consumes client-extracted units: a cold vault
    // paper is not opened or parsed at all.
    resetVaultReaderRuntimeStats()
    const unit = { id: 'p1-a', text: 'The method works.', kind: 'body' as const }
    const translated = await translateInlineAttempt(
      vault,
      { id: 'e02-inline-cold', title: 'Inline Cold' },
      1,
      [unit],
      {
        llm: {
          async complete() {
            return JSON.stringify({ b1: '\u8be5\u65b9\u6cd5\u6709\u6548\u3002' })
          },
        },
        model: 'e02-model',
      },
    )
    expect(translated.units[0]?.zh).toBe('\u8be5\u65b9\u6cd5\u6709\u6548\u3002')
    expect(vaultReaderRuntimeStats()).toMatchObject({
      readersCreated: 0,
      identifyCalls: 0,
      readTextCalls: 0,
      parsePdfCalls: 0,
      pdfReadCalls: 0,
    })

    // Repair re-checks document identity through identify(), which is memory
    // geometry-hot after the original text was opened once.
    const repairId = 'e02-inline-repair'
    const repairSeed = seed(repairId, root)
    resetVaultReaderRuntimeStats()
    const repairDocument = await createVaultReader(vault).identify?.(repairId)
    expect(repairDocument).toBeDefined()
    expect(vaultReaderRuntimeStats()).toMatchObject({ parsePdfCalls: 1, pdfReadCalls: 1 })
    resetVaultReaderRuntimeStats()
    const repairUnit = {
      id: 'p1-a',
      text: 'The method works for 95.4% of cases.',
      kind: 'body' as const,
    }
    let repairCalls = 0
    const repairLlm: LlmTextPort = {
      async complete() {
        repairCalls += 1
        return JSON.stringify({
          b1:
            repairCalls === 1
              ? '\u8be5\u65b9\u6cd5\u6709\u6548\u3002'
              : '\u8be5\u65b9\u6cd5\u5bf995.4%\u7684\u60c5\u51b5\u6709\u6548\u3002',
        })
      },
    }
    const failed = await translateInlineAttempt(
      vault,
      { id: repairId, title: TITLE },
      1,
      [repairUnit],
      {
        llm: repairLlm,
        model: 'e02-model',
        document: repairDocument,
      },
    )
    expect(failed.repairToken).toBeTypeOf('string')
    expect(vaultReaderRuntimeStats().parsePdfCalls).toBe(0)
    const repaired = await repairInlineTranslation(failed.repairToken as string, {
      model: 'e02-model',
    })
    expect(repairCalls).toBe(2)
    expect(repaired.units[0]?.zh).toBe(
      '\u8be5\u65b9\u6cd5\u5bf995.4%\u7684\u60c5\u51b5\u6709\u6548\u3002',
    )
    expect(vaultReaderRuntimeStats()).toMatchObject({
      identifyCalls: 1,
      geometryHits: 1,
      parsePdfCalls: 0,
      pdfReadCalls: 0,
      parseCacheReadAttempts: 0,
      parseCacheWrites: 0,
    })
    expect(statSync(repairSeed.pdf).size).toBeGreaterThan(0)
  })

  it('restart is process-local: a fresh module reads the bound cache, and reparses only if that cache is gone', async () => {
    const id = 'e02-restart'
    const { vault, pdf } = seed(id)
    vi.resetModules()
    const coldModule = await import('../../src/host/vault/reader.js')
    coldModule.resetVaultReaderRuntimeStats()
    await coldModule.createVaultReader(vault).open(id)
    expect(coldModule.vaultReaderRuntimeStats()).toMatchObject({
      parsePdfCalls: 1,
      pdfReadCalls: 1,
      parseCacheReadAttempts: 1,
      parseCacheHits: 0,
      parseCacheWrites: 1,
    })
    expect(existsSync(path.join(vaultPaths(vault).cacheDir, 'parse', `${id}.json`))).toBe(true)

    // New module = new process-local memory/geometry, disk parse cache remains.
    vi.resetModules()
    const restartWithCache = await import('../../src/host/vault/reader.js')
    restartWithCache.resetVaultReaderRuntimeStats()
    await restartWithCache.createVaultReader(vault).open(id)
    expect(restartWithCache.vaultReaderRuntimeStats()).toMatchObject({
      parsePdfCalls: 0,
      pdfReadCalls: 0,
      parseCacheReadAttempts: 1,
      parseCacheHits: 1,
      parseCacheWrites: 0,
      geometryMisses: 1,
    })

    // Deleting only the disk parse cache forces the one necessary cold parse.
    rmSync(path.join(vaultPaths(vault).cacheDir, 'parse', `${id}.json`), { force: true })
    vi.resetModules()
    const coldNoCache = await import('../../src/host/vault/reader.js')
    coldNoCache.resetVaultReaderRuntimeStats()
    await coldNoCache.createVaultReader(vault).open(id)
    expect(coldNoCache.vaultReaderRuntimeStats()).toMatchObject({
      parsePdfCalls: 1,
      pdfReadCalls: 1,
      pdfBytesRead: statSync(pdf).size,
      parseCacheHits: 0,
      parseCacheWrites: 1,
    })
  })

  it('first-read observability: opt-in Host timing plus E01 click-to-first-visible elapsed', async () => {
    const { root, vault } = seed('e02-timing')
    const lines: string[] = []
    configureDiagnostics(path.join(root, 'diag'), {
      enabled: true,
      sink: (line) => lines.push(line),
    })
    resetVaultReaderRuntimeStats()
    const reader = createVaultReader(vault)
    await reader.open('e02-timing')
    await reader.page('e02-timing', 2)
    await reader.fullText?.('e02-timing')
    const records = lines.map((line) => JSON.parse(line) as Record<string, unknown>)
    const reads = records.filter((record) => record.event === 'text-read')
    expect(reads.map((record) => [record.source, record.status, record.cacheHit])).toEqual([
      ['open', 'miss', false],
      ['page', 'hit', true],
      ['fullText', 'hit', true],
    ])
    for (const record of reads) {
      expect(record.durationMs).toEqual(expect.any(Number))
      expect(record.durationMs as number).toBeGreaterThanOrEqual(0)
      expect(record.pageCount).toBe(3)
    }
    const serialized = lines.join('\n')
    for (const secret of ['e02-timing', TITLE, vault, root]) {
      expect(serialized).not.toContain(secret)
    }

    const sent: ClientDiagnosticEvent[] = []
    const client = createClientDiagnostics({
      enabled: true,
      send: (event) => {
        sent.push(event)
      },
    })
    let clock = 1_000
    const tracker = new PageAttemptTracker(client, {
      now: () => clock,
      createRequestId: () => '11111111-1111-4111-8111-111111111111',
    })
    const attempt = tracker.begin({ page: 1, pageCount: 3 })
    expect(sent.at(-1)).toMatchObject({ event: 'page-attempt', stage: 'click', elapsedMs: 0 })
    clock += 12
    attempt?.extractStart(1, { cacheHit: false })
    clock += 88
    attempt?.extractEnd(1, { status: 'ok' })
    clock += 70
    attempt?.canvasReady(1)
    clock += 35
    attempt?.firstVisible(1, { blocks: 4 })
    expect(sent.at(-1)).toMatchObject({
      event: 'page-attempt',
      requestId: attempt?.requestId,
      stage: 'first-visible',
      elapsedMs: 205,
      durationMs: 35,
      page: 1,
      pageCount: 3,
      blocks: 4,
    })
    expect(sent.map((event) => event.stage)).toEqual([
      'click',
      'extract-start',
      'extract-end',
      'canvas-ready',
      'first-visible',
    ])
  })
})
