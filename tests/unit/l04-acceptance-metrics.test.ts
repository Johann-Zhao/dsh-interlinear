import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HttpClient } from '../../src/host/ingest/metadata'
import type { AnalyzedPdf } from '../../src/host/ingest/paper'
import { createNativeImporter } from '../../src/host/vault/native-import'
import * as noteModule from '../../src/host/vault/note.js'
import { createWorkspace, scanWorkspace } from '../../src/host/vault/workspace'

const roots: string[] = []
const VAULT_PDF_BYTES = 32 * 1024
const INPUT_BYTES = 48 * 1024

function note(id: string): string {
  return [
    '---',
    `id: ${id}`,
    `title: "Vault ${id}"`,
    'authors:',
    '  - Alice',
    'year: 2025',
    'status: 待读',
    'summary: none',
    `pdf_path: Research/Papers/${id}/${id}.pdf`,
    '---',
    '',
    `# Vault ${id}`,
    '',
  ].join('\n')
}

function seedVault(count: number): { root: string; vault: string } {
  const root = mkdtempSync(path.join(os.tmpdir(), 'rd-l04-metrics-'))
  roots.push(root)
  const vault = path.join(root, 'vault')
  for (let index = 0; index < count; index += 1) {
    const id = `p${String(index).padStart(3, '0')}`
    const dir = path.join(vault, 'Research', 'Papers', id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, `${id}.md`), note(id), 'utf8')
    const pdf = Buffer.alloc(VAULT_PDF_BYTES, 0x41 + (index % 20))
    Buffer.from(`%PDF-1.4 vault fixture ${id}\n`, 'latin1').copy(pdf)
    writeFileSync(path.join(dir, `${id}.pdf`), pdf)
  }
  return { root, vault }
}

function mb(value: number): number {
  return Math.round((value / 1024 / 1024) * 100) / 100
}

function makeInputs(root: string, prefix: string, count: number): string[] {
  const dir = path.join(root, 'inputs')
  mkdirSync(dir, { recursive: true })
  const files: string[] = []
  for (let index = 0; index < count; index += 1) {
    const file = path.join(dir, `${prefix}-${index}.pdf`)
    const bytes = Buffer.alloc(INPUT_BYTES, 0x30 + index + (prefix === 'second' ? 10 : 0))
    Buffer.from(`%PDF-1.4 ${prefix} ${index}\n`, 'latin1').copy(bytes)
    writeFileSync(file, bytes)
    files.push(file)
  }
  return files
}

describe('L04 500-paper real vault byte/counter measurements', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  })

  it('measures first and second batches with real bytes/hashes/scan counters and process memory', async () => {
    const { root, vault } = seedVault(500)
    const firstFiles = makeInputs(root, 'first', 3)
    const secondFiles = makeInputs(root, 'second', 3)
    const counters = {
      scanCalls: 0,
      hashCalls: 0,
      hashBytes: 0,
      analysisFiles: 0,
      analysisInputBytes: 0,
    }
    let peak = process.memoryUsage()
    const observe = (): void => {
      const current = process.memoryUsage()
      peak = {
        rss: Math.max(peak.rss, current.rss),
        heapTotal: Math.max(peak.heapTotal, current.heapTotal),
        heapUsed: Math.max(peak.heapUsed, current.heapUsed),
        external: Math.max(peak.external, current.external),
        arrayBuffers: Math.max(peak.arrayBuffers, current.arrayBuffers),
      }
    }
    const importer = createNativeImporter({
      vaultRoot: vault,
      http: {
        fetchJson: async () => {
          throw new Error('offline')
        },
      } as HttpClient,
      now: () => new Date('2026-12-27T00:00:00.000Z'),
      scan: (vaultRoot) => {
        counters.scanCalls += 1
        observe()
        const result = scanWorkspace(vaultRoot)
        observe()
        return result
      },
      hashFile: async (file) => {
        const bytes = readFileSync(file)
        counters.hashCalls += 1
        counters.hashBytes += bytes.length
        observe()
        return createHash('sha256').update(bytes).digest('hex')
      },
      analyze: async ({ pdfPath }): Promise<AnalyzedPdf> => {
        const bytes = readFileSync(pdfPath)
        counters.analysisFiles += 1
        counters.analysisInputBytes += bytes.length
        const index = counters.analysisFiles
        observe()
        return {
          bytes,
          sha1: createHash('sha1').update(bytes).digest('hex'),
          sha256: createHash('sha256').update(bytes).digest('hex'),
          parsed: {
            pageCount: 1,
            quality: { level: 'high', reasons: [] },
            pages: [{ page: 1, text: 'fixture', chars: 7 }],
            metadata: {},
          },
          meta: {
            title: `L04 Metrics Batch ${index}`,
            authors: ['Ada Lovelace'],
            year: 2026,
            source: 'pdf',
          },
          classification: { labels: [] },
        } as unknown as AnalyzedPdf
      },
    })

    const parseSpy = vi.spyOn(noteModule, 'parseNote')
    const memoryBefore = process.memoryUsage()
    peak = memoryBefore
    parseSpy.mockClear()
    const firstStart = performance.now()
    const firstResults = []
    for (const file of firstFiles) {
      firstResults.push(await importer.importFile(file))
      observe()
    }
    const firstMs = Math.round(performance.now() - firstStart)
    const firstParse = parseSpy.mock.calls.length
    const afterFirst = {
      scanCalls: counters.scanCalls,
      hashCalls: counters.hashCalls,
      hashBytes: counters.hashBytes,
      analysisFiles: counters.analysisFiles,
      analysisInputBytes: counters.analysisInputBytes,
      parseCalls: firstParse,
    }
    expect(firstResults.map((result) => result.status)).toEqual(['created', 'created', 'created'])
    expect(afterFirst.scanCalls).toBe(1)
    expect(afterFirst.hashCalls).toBe(500)
    expect(afterFirst.hashBytes).toBe(500 * VAULT_PDF_BYTES)
    expect(afterFirst.analysisFiles).toBe(3)
    expect(afterFirst.analysisInputBytes).toBe(3 * INPUT_BYTES)
    expect(afterFirst.parseCalls).toBeGreaterThanOrEqual(500)

    parseSpy.mockClear()
    const secondStart = performance.now()
    const secondResults = []
    for (const file of secondFiles) {
      secondResults.push(await importer.importFile(file))
      observe()
    }
    const secondMs = Math.round(performance.now() - secondStart)
    const secondParse = parseSpy.mock.calls.length
    const afterSecond = {
      scanCalls: counters.scanCalls,
      hashCalls: counters.hashCalls,
      hashBytes: counters.hashBytes,
      analysisFiles: counters.analysisFiles,
      analysisInputBytes: counters.analysisInputBytes,
      parseCalls: secondParse,
    }
    expect(secondResults.map((result) => result.status)).toEqual(['created', 'created', 'created'])
    expect(afterSecond.scanCalls).toBe(1)
    expect(afterSecond.hashCalls).toBe(500)
    expect(afterSecond.hashBytes).toBe(500 * VAULT_PDF_BYTES)
    expect(afterSecond.analysisFiles).toBe(6)
    expect(afterSecond.analysisInputBytes).toBe(6 * INPUT_BYTES)
    expect(afterSecond.parseCalls).toBeLessThan(20)

    const createdIds = [...firstResults, ...secondResults].map((result) => result.record.id)
    expect(new Set(createdIds).size).toBe(6)
    for (const id of createdIds) {
      const dir = path.join(vault, 'Research', 'Papers', id)
      expect(readdirSync(dir).sort()).toEqual([`${id}.md`, `${id}.pdf`].sort())
    }
    const finalMemory = process.memoryUsage()
    observe()
    const workspace = createWorkspace({ vaultRoot: () => vault, source: () => 'setting' })
    expect(workspace.query({ limit: 1 }).totalAll).toBe(506)

    // A new importer/gateway process has no in-memory cache: the next import
    // must scan and hash the whole current vault again (documented residual).
    const restartInput = makeInputs(root, 'restart', 1)[0] as string
    const beforeRestart = { ...counters }
    const restartPeak = process.memoryUsage()
    const restartImporter = createNativeImporter({
      vaultRoot: vault,
      http: {
        fetchJson: async () => {
          throw new Error('offline')
        },
      } as HttpClient,
      now: () => new Date('2026-12-27T00:00:00.000Z'),
      scan: (vaultRoot) => {
        counters.scanCalls += 1
        const result = scanWorkspace(vaultRoot)
        restartPeak.rss = Math.max(restartPeak.rss, process.memoryUsage().rss)
        return result
      },
      hashFile: async (file) => {
        const bytes = readFileSync(file)
        counters.hashCalls += 1
        counters.hashBytes += bytes.length
        const now = process.memoryUsage()
        restartPeak.rss = Math.max(restartPeak.rss, now.rss)
        return createHash('sha256').update(bytes).digest('hex')
      },
      analyze: async ({ pdfPath }): Promise<AnalyzedPdf> => {
        const bytes = readFileSync(pdfPath)
        counters.analysisFiles += 1
        counters.analysisInputBytes += bytes.length
        const index = counters.analysisFiles
        return {
          bytes,
          sha1: createHash('sha1').update(bytes).digest('hex'),
          sha256: createHash('sha256').update(bytes).digest('hex'),
          parsed: {
            pageCount: 1,
            quality: { level: 'high', reasons: [] },
            pages: [{ page: 1, text: 'fixture', chars: 7 }],
            metadata: {},
          },
          meta: {
            title: `L04 Metrics Batch ${index}`,
            authors: ['Ada Lovelace'],
            year: 2026,
            source: 'pdf',
          },
          classification: { labels: [] },
        } as unknown as AnalyzedPdf
      },
    })
    parseSpy.mockClear()
    const restartStart = performance.now()
    const restartResult = await restartImporter.importFile(restartInput)
    const restartMs = Math.round(performance.now() - restartStart)
    const restartParse = parseSpy.mock.calls.length
    expect(restartResult.status).toBe('created')
    const restart = {
      scanCallsDelta: counters.scanCalls - beforeRestart.scanCalls,
      hashCallsDelta: counters.hashCalls - beforeRestart.hashCalls,
      hashBytesDelta: counters.hashBytes - beforeRestart.hashBytes,
      parseCallsDelta: restartParse,
      elapsedMs: restartMs,
      rssAfterMb: mb(restartPeak.rss),
    }
    expect(restart.scanCallsDelta).toBe(1)
    expect(restart.hashCallsDelta).toBe(506)
    expect(restart.hashBytesDelta).toBe(500 * VAULT_PDF_BYTES + 6 * INPUT_BYTES)
    expect(restart.parseCallsDelta).toBeGreaterThanOrEqual(500)

    const metrics = {
      vault: {
        papers: 500,
        pdfBytesEach: VAULT_PDF_BYTES,
        pdfBytesTotal: 500 * VAULT_PDF_BYTES,
      },
      firstBatch: {
        files: 3,
        inputBytes: 3 * INPUT_BYTES,
        elapsedMs: firstMs,
        scanCalls: afterFirst.scanCalls,
        scanCallsDelta: afterFirst.scanCalls,
        hashCalls: afterFirst.hashCalls,
        hashCallsDelta: afterFirst.hashCalls,
        hashBytes: afterFirst.hashBytes,
        hashBytesDelta: afterFirst.hashBytes,
        parseCalls: afterFirst.parseCalls,
        parseCallsDelta: afterFirst.parseCalls,
      },
      secondBatch: {
        files: 3,
        inputBytes: 3 * INPUT_BYTES,
        elapsedMs: secondMs,
        scanCalls: afterSecond.scanCalls,
        scanCallsDelta: afterSecond.scanCalls - afterFirst.scanCalls,
        hashCalls: afterSecond.hashCalls,
        hashCallsDelta: afterSecond.hashCalls - afterFirst.hashCalls,
        hashBytes: afterSecond.hashBytes,
        hashBytesDelta: afterSecond.hashBytes - afterFirst.hashBytes,
        parseCalls: afterSecond.parseCalls,
        parseCallsDelta: afterSecond.parseCalls,
      },
      analysisInputBytesTotal: counters.analysisInputBytes,
      newImporterRestartProbe: restart,
      memoryMb: {
        rssBefore: mb(memoryBefore.rss),
        rssPeak: mb(peak.rss),
        rssPeakDelta: mb(peak.rss - memoryBefore.rss),
        rssAfter: mb(finalMemory.rss),
        heapUsedBefore: mb(memoryBefore.heapUsed),
        heapUsedPeak: mb(peak.heapUsed),
        heapUsedPeakDelta: mb(peak.heapUsed - memoryBefore.heapUsed),
        heapUsedAfter: mb(finalMemory.heapUsed),
        externalPeak: mb(peak.external),
        arrayBuffersPeak: mb(peak.arrayBuffers),
      },
      persistedImporterCache: false,
      note: 'process.memoryUsage only; no forced GC; absolute values include Vitest and seed buffers, not a desktop SLA',
    }
    console.info('L04_500_LIBRARY_METRICS', JSON.stringify(metrics))
  }, 90_000)
})
