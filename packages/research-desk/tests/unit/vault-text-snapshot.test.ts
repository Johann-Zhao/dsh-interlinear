import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import fsPromises from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configureDiagnostics } from '../../src/host/diagnostics'
import { buildContextSelection } from '../../src/host/vault/chat'
import { noteFilePath, pdfFilePath, vaultPaths } from '../../src/host/vault/config'
import {
  buildPaperContext,
  extractKeywords,
  prepareContext,
  summarizeContext,
} from '../../src/host/vault/context'
import { renderNote } from '../../src/host/vault/note'
import { createVaultReader } from '../../src/host/vault/reader'
import type { ParsedPage, ParsedPaper } from '../../src/shared/documents'

const parseState = vi.hoisted(() => ({
  version: 'parse-test-v1',
  calls: [] as string[],
}))

vi.mock('../../src/host/ingest/parse', () => {
  const buildParsed = (raw: string): ParsedPaper => {
    const rect = { x: 0, y: 0, width: 100, height: 12 }
    const pages: ParsedPage[] = raw.split('\f').map((text, index) => {
      const page = index + 1
      return {
        page,
        width: 600 + page,
        height: 800 + page,
        text,
        lines: [{ page, text, start: 0, end: text.length, rect, fontSize: 10 }],
        blocks: [{ id: `p${page}-b0`, page, start: 0, end: text.length, text, rect }],
      }
    })
    return {
      pageCount: pages.length,
      pages,
      blocks: pages.flatMap((page) => page.blocks),
      outline: [],
      metadata: {},
      quality: {
        level: 'high',
        pagesWithText: pages.length,
        averageCharsPerPage: 100,
        reasons: [],
      },
    }
  }
  return {
    get PARSER_VERSION() {
      return parseState.version
    },
    parsePdf: async (bytes: Uint8Array): Promise<ParsedPaper> => {
      const raw = Buffer.from(bytes).toString('utf8')
      parseState.calls.push(raw)
      return buildParsed(raw)
    },
  }
})

let root: string
let vault: string

beforeEach(() => {
  parseState.version = 'parse-test-v1'
  parseState.calls.length = 0
  root = mkdtempSync(path.join(os.tmpdir(), 'rd-text-snapshot-'))
  vault = path.join(root, 'vault')
  configureDiagnostics(root, { enabled: false })
  createVaultReader(vault)
})

afterEach(() => {
  vi.restoreAllMocks()
  configureDiagnostics(root, { enabled: false })
  rmSync(root, { recursive: true, force: true })
})

function noteText(id: string, title: string, authors: string[], pdfPath?: string): string {
  return renderNote({
    id,
    title,
    authors,
    ...(pdfPath === undefined ? {} : { pdfPath }),
  })
}

function writeNote(id: string, content: string): string {
  const file = noteFilePath(vault, id)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, content, 'utf8')
  return file
}

function writePdf(id: string, raw: string, relative?: string): string {
  const file = relative === undefined ? pdfFilePath(vault, id) : path.join(vault, relative)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, raw, 'utf8')
  return file
}

function seedPaper(
  id: string,
  raw: string,
  options: { title?: string; authors?: string[]; pdfPath?: string } = {},
): { note: string; pdf: string } {
  const pdfRelative =
    options.pdfPath === undefined ? undefined : path.relative(vault, options.pdfPath)
  const pdf = writePdf(id, raw, pdfRelative)
  const note = writeNote(
    id,
    noteText(id, options.title ?? 'Snapshot Paper', options.authors ?? ['Ada'], options.pdfPath),
  )
  return { note, pdf }
}

function parseCacheFile(id: string): string {
  return path.join(vaultPaths(vault).cacheDir, 'parse', `${id}.json`)
}

function contextCacheFile(id: string): string {
  return path.join(vaultPaths(vault).cacheDir, 'context', `${id}.json`)
}

function sha256(raw: string): string {
  return createHash('sha256').update(raw).digest('hex')
}

function fixturePage(page: number, text: string): ParsedPage {
  const rect = { x: 0, y: 0, width: 100, height: 12 }
  return {
    page,
    width: 500 + page,
    height: 700 + page,
    text,
    lines: [{ page, text, start: 0, end: text.length, rect, fontSize: 10 }],
    blocks: [{ id: `p${page}-b0`, page, start: 0, end: text.length, text, rect }],
  }
}

function fixtureParsed(pages: ParsedPage[]): ParsedPaper {
  return {
    pageCount: pages.length,
    pages,
    blocks: pages.flatMap((page) => page.blocks),
    outline: [],
    metadata: {},
    quality: {
      level: 'high',
      pagesWithText: pages.length,
      averageCharsPerPage: 100,
      reasons: [],
    },
  }
}

describe('VaultReader text snapshot cache (E02)', () => {
  it('cold-miss parses once and shares in-flight work across fullText, open, page and prepareContext', async () => {
    const id = 'cold-paper'
    const first = 'PAPER-ONE first page with bearing words'
    const second = 'PAPER-TWO second page with bearing details'
    const raw = `${first}\f${second}`
    const { pdf } = seedPaper(id, raw, { title: 'Cold Paper', authors: ['Ada'] })
    const cacheFile = parseCacheFile(id)
    const readSpy = vi.spyOn(fsPromises, 'readFile')
    const reader = createVaultReader(vault)

    const [fullA, fullB, prepared, opened, secondPage, firstPage] = await Promise.all([
      reader.fullText?.(id),
      createVaultReader(vault).fullText?.(id),
      prepareContext(vault, id, reader),
      reader.open(id),
      reader.page(id, 2),
      reader.page(id, 1),
    ])

    expect(parseState.calls).toEqual([raw])
    expect(fullA).toEqual([
      { page: 1, text: first },
      { page: 2, text: second },
    ])
    expect(fullB).toEqual(fullA)
    expect(prepared.cached).toBe(false)
    expect(prepared.context).toMatchObject({
      title: 'Cold Paper',
      pageCount: 2,
      pages: fullA,
    })
    expect(opened.page.text).toBe(first)
    expect(opened.page.lines[0]?.text).toBe(first)
    expect(opened.pageSizes).toEqual([
      { page: 1, width: 601, height: 801 },
      { page: 2, width: 602, height: 802 },
    ])
    expect(secondPage.page.text).toBe(second)
    expect(secondPage.pageCount).toBe(2)
    expect(firstPage.page.text).toBe(first)

    const parseReads = readSpy.mock.calls.filter(
      (call) => path.resolve(String(call[0])) === cacheFile,
    )
    const pdfReads = readSpy.mock.calls.filter((call) => path.resolve(String(call[0])) === pdf)
    expect(parseReads).toHaveLength(1)
    expect(pdfReads).toHaveLength(1)

    // Cache format stays compatible: original fields are present and the
    // additional file binding is optional metadata. No temp file is left.
    const cached = JSON.parse(readFileSync(cacheFile, 'utf8')) as {
      mtimeMs: number
      parserVersion: string
      parsed: ParsedPaper
      pdfPath?: string
      pdfSize?: number
      contentSha256?: string
    }
    expect(cached.mtimeMs).toBe(statSync(pdf).mtimeMs)
    expect(cached.parserVersion).toBe('parse-test-v1')
    expect(cached.parsed.pages[0]?.lines[0]?.text).toBe(first)
    expect(cached.parsed.blocks).toHaveLength(2)
    expect(cached.pdfPath).toBe(pdf)
    expect(cached.pdfSize).toBe(Buffer.byteLength(raw))
    expect(cached.contentSha256).toBe(sha256(raw))
    expect(readdirSync(path.dirname(cacheFile))).toEqual([`${id}.json`])

    // Warm calls on the same and on fresh VaultReader instances do no parse
    // cache/PDF read at all.
    readSpy.mockClear()
    const freshReader = createVaultReader(vault)
    expect(await freshReader.fullText?.(id)).toEqual(fullA)
    expect((await freshReader.open(id)).page).toMatchObject({
      page: 1,
      text: first,
      lines: [{ text: first }],
    })
    expect((await freshReader.page(id, 2)).page.text).toBe(second)
    expect((await reader.page(id, 1)).page.text).toBe(first)
    expect(await reader.fullText?.(id)).toEqual(fullA)
    expect(readSpy).not.toHaveBeenCalled()

    const again = await prepareContext(vault, id, createVaultReader(vault))
    expect(again.cached).toBe(true)
    expect(again.context.pages).toEqual(fullA)
    expect(
      readSpy.mock.calls.filter((call) => path.resolve(String(call[0])) === cacheFile),
    ).toHaveLength(0)
    expect(parseState.calls).toHaveLength(1)
  })

  it('cold-hits a content-bound parse cache fixture with one cache read and no PDF parse', async () => {
    const id = 'fixture-paper'
    const pages = [
      fixturePage(2, '  SECOND PAGE bearing fault diagnosis  '),
      fixturePage(1, '\nFIRST PAGE bearing diagnosis\n'),
      fixturePage(3, 'THIRD PAGE transfer learning bearing'),
    ]
    const { pdf } = seedPaper(id, 'raw-bytes-not-parsed')
    const cacheFile = parseCacheFile(id)
    mkdirSync(path.dirname(cacheFile), { recursive: true })
    // D04: a reusable cache record must bind parser + content SHA-256 + full
    // stat identity. Legacy three-field records without a hash are rebuilt.
    const stat = statSync(pdf, { bigint: true })
    writeFileSync(
      cacheFile,
      JSON.stringify({
        mtimeMs: statSync(pdf).mtimeMs,
        parserVersion: parseState.version,
        parsed: fixtureParsed(pages),
        pdfPath: pdf,
        pdfSize: Number(stat.size),
        mtimeNs: stat.mtimeNs.toString(),
        ctimeNs: stat.ctimeNs.toString(),
        ino: stat.ino.toString(),
        dev: stat.dev.toString(),
        contentSha256: sha256('raw-bytes-not-parsed'),
      }),
      'utf8',
    )
    const readSpy = vi.spyOn(fsPromises, 'readFile')
    const reader = createVaultReader(vault)

    const full = await reader.fullText?.(id)
    expect(full).toEqual(pages.map(({ page, text }) => ({ page, text })))
    expect(parseState.calls).toHaveLength(0)

    const opened = await reader.open(id)
    expect(opened.page.page).toBe(2)
    expect(opened.page.lines[0]?.text).toBe(pages[0]?.text)
    expect(opened.pageSizes).toEqual([
      { page: 2, width: 502, height: 702 },
      { page: 1, width: 501, height: 701 },
      { page: 3, width: 503, height: 703 },
    ])
    expect((await reader.page(id, 3)).page.text).toBe(pages[2]?.text)
    expect((await reader.page(id, 1)).page.text).toBe(pages[1]?.text)
    expect(await createVaultReader(vault).fullText?.(id)).toEqual(full)

    const parseReads = readSpy.mock.calls.filter(
      (call) => path.resolve(String(call[0])) === cacheFile,
    )
    expect(parseReads).toHaveLength(1)
    expect(readSpy).toHaveBeenCalledTimes(1)
    expect(parseState.calls).toHaveLength(0)
  })

  it('invalidates cached text when the PDF content is replaced, even with the same size and mtime', async () => {
    const id = 'changed-paper'
    const oldRaw = 'AAAA old content page one\fBBBB old page two'
    const newRaw = 'ZZZZ new content page one\fYYYY new page two'
    expect(newRaw.length).toBe(oldRaw.length)
    const { pdf } = seedPaper(id, oldRaw)
    // Pin a whole-second mtime so a replacement can restore the exact value.
    const pinned = new Date(Math.floor(statSync(pdf).mtimeMs / 1000) * 1000)
    utimesSync(pdf, pinned, pinned)
    const reader = createVaultReader(vault)

    expect(await reader.fullText?.(id)).toEqual([
      { page: 1, text: 'AAAA old content page one' },
      { page: 2, text: 'BBBB old page two' },
    ])
    expect(parseState.calls).toHaveLength(1)

    // Touch only: metadata changes, content does not. The stored content hash
    // lets the existing parse result be reused without parsing again.
    const touchedMtime = new Date(statSync(pdf).mtimeMs + 5_000)
    utimesSync(pdf, new Date(), touchedMtime)
    expect(statSync(pdf).mtimeMs).toBe(touchedMtime.getTime())
    expect(await reader.fullText?.(id)).toEqual([
      { page: 1, text: 'AAAA old content page one' },
      { page: 2, text: 'BBBB old page two' },
    ])
    expect(parseState.calls).toHaveLength(1)
    expect((await reader.open(id)).page.text).toBe('AAAA old content page one')

    // Replace the bytes with a same-size payload and restore the touched
    // mtime. Change time / inode metadata and the content hash still differ.
    writeFileSync(pdf, newRaw, 'utf8')
    utimesSync(pdf, new Date(), touchedMtime)
    expect(statSync(pdf).size).toBe(Buffer.byteLength(oldRaw))
    expect(statSync(pdf).mtimeMs).toBe(touchedMtime.getTime())

    expect(await reader.fullText?.(id)).toEqual([
      { page: 1, text: 'ZZZZ new content page one' },
      { page: 2, text: 'YYYY new page two' },
    ])
    expect(parseState.calls).toEqual([oldRaw, newRaw])
    expect((await reader.open(id)).page.text).toBe('ZZZZ new content page one')
    expect((await reader.page(id, 2)).page.text).toBe('YYYY new page two')

    const cached = JSON.parse(readFileSync(parseCacheFile(id), 'utf8')) as {
      parsed: ParsedPaper
      contentSha256?: string
    }
    expect(cached.parsed.pages[0]?.text).toBe('ZZZZ new content page one')
    expect(cached.contentSha256).toBe(sha256(newRaw))
  })

  it('invalidates the context cache when same-size PDF bytes replace the file with the same mtime', async () => {
    const id = 'context-replaced-paper'
    const oldRaw = '1111 original context page\f2222 original second page'
    const newRaw = '9999 replaced context page\f8888 replaced second page'
    expect(newRaw.length).toBe(oldRaw.length)
    const { pdf } = seedPaper(id, oldRaw, {
      title: 'Context Replacement',
      authors: ['Ada'],
    })
    const pinned = new Date(Math.floor(statSync(pdf).mtimeMs / 1000) * 1000)
    utimesSync(pdf, pinned, pinned)
    const reader = createVaultReader(vault)

    const first = await prepareContext(vault, id, reader)
    expect(first.cached).toBe(false)
    expect(first.context.pages.map((page) => page.text)).toEqual([
      '1111 original context page',
      '2222 original second page',
    ])
    expect(parseState.calls).toHaveLength(1)
    const firstRecord = JSON.parse(readFileSync(contextCacheFile(id), 'utf8')) as {
      pdfCtimeNs?: string
      pdfMtimeNs?: string
    }
    expect(firstRecord.pdfMtimeNs).toBe(statSync(pdf, { bigint: true }).mtimeNs.toString())

    writeFileSync(pdf, newRaw, 'utf8')
    utimesSync(pdf, pinned, pinned)
    expect(statSync(pdf).size).toBe(Buffer.byteLength(oldRaw))
    expect(statSync(pdf).mtimeMs).toBe(pinned.getTime())

    const second = await prepareContext(vault, id, createVaultReader(vault))
    expect(second.cached).toBe(false)
    expect(second.context.pages.map((page) => page.text)).toEqual([
      '9999 replaced context page',
      '8888 replaced second page',
    ])
    expect(parseState.calls).toEqual([oldRaw, newRaw])
    const secondRecord = JSON.parse(readFileSync(contextCacheFile(id), 'utf8')) as {
      pdfCtimeNs?: string
      pages: Array<{ page: number; text: string }>
    }
    expect(secondRecord.pages[0]?.text).toBe('9999 replaced context page')
    expect(secondRecord.pdfCtimeNs).not.toBe(firstRecord.pdfCtimeNs)

    const third = await prepareContext(vault, id, createVaultReader(vault))
    expect(third.cached).toBe(true)
    expect(third.context.pages).toEqual(second.context.pages)
    expect(parseState.calls).toHaveLength(2)
  })

  it('invalidates snapshots, geometry and context when parserVersion changes', async () => {
    const id = 'version-paper'
    const raw = 'PARSER V1 first page\fPARSER V1 second page'
    seedPaper(id, raw)
    const reader = createVaultReader(vault)

    const first = await reader.fullText?.(id)
    expect(first?.[0]?.text).toBe('PARSER V1 first page')
    expect((await reader.open(id)).page.text).toBe('PARSER V1 first page')
    const prepared = await prepareContext(vault, id, reader)
    expect(prepared.context.parserVersion).toBe('parse-test-v1')
    expect(parseState.calls).toHaveLength(1)

    parseState.version = 'parse-test-v2'
    const second = await reader.fullText?.(id)
    expect(second?.[0]?.text).toBe('PARSER V1 first page')
    expect(parseState.calls).toHaveLength(2)
    const opened = await reader.open(id)
    expect(opened.page.lines[0]?.text).toBe('PARSER V1 first page')
    expect(parseState.calls).toHaveLength(2)
    const cache = JSON.parse(readFileSync(parseCacheFile(id), 'utf8')) as {
      parserVersion: string
    }
    expect(cache.parserVersion).toBe('parse-test-v2')

    const rebuilt = await prepareContext(vault, id, reader)
    expect(rebuilt.cached).toBe(false)
    expect(rebuilt.context.parserVersion).toBe('parse-test-v2')
    expect(parseState.calls).toHaveLength(2)

    parseState.version = 'parse-test-v3'
    const third = await prepareContext(vault, id, createVaultReader(vault))
    expect(third.cached).toBe(false)
    expect(third.context.parserVersion).toBe('parse-test-v3')
    expect(parseState.calls).toHaveLength(3)
    expect((await reader.page(id, 2)).page.text).toBe('PARSER V1 second page')
    expect(parseState.calls).toHaveLength(3)
  })

  it('invalidates when the note rebinds pdf_path to another file', async () => {
    const id = 'rebound-paper'
    const firstRelative = 'Research/Shared/first-source.pdf'
    const secondRelative = 'Research/Shared/second-source.pdf'
    const firstPdf = writePdf(id, 'FIRST SOURCE alpha page\fFIRST SOURCE beta page', firstRelative)
    writeNote(id, noteText(id, 'Rebound Paper', ['Ada'], firstRelative))
    const first = await prepareContext(vault, id, createVaultReader(vault))
    expect(first.cached).toBe(false)
    expect(first.context.pages.map((page) => page.text)).toEqual([
      'FIRST SOURCE alpha page',
      'FIRST SOURCE beta page',
    ])
    expect(first.context.pdfMtimeMs).toBe(statSync(firstPdf).mtimeMs)
    expect(parseState.calls).toHaveLength(1)

    writePdf(id, 'SECOND SOURCE gamma page\fSECOND SOURCE delta page', secondRelative)
    writeNote(id, noteText(id, 'Rebound Paper', ['Ada'], secondRelative))
    const second = await prepareContext(vault, id, createVaultReader(vault))
    expect(second.cached).toBe(false)
    expect(second.context.pages.map((page) => page.text)).toEqual([
      'SECOND SOURCE gamma page',
      'SECOND SOURCE delta page',
    ])
    expect(parseState.calls).toHaveLength(2)
    const cachedRecord = JSON.parse(readFileSync(contextCacheFile(id), 'utf8')) as {
      pdfPath?: string
    }
    expect(cachedRecord.pdfPath).toBe(path.join(vault, 'Research', 'Shared', 'second-source.pdf'))

    const third = await prepareContext(vault, id, createVaultReader(vault))
    expect(third.cached).toBe(true)
    expect(third.context.pages).toEqual(second.context.pages)
    expect(parseState.calls).toHaveLength(2)
  })
})

describe('whole-paper context from one text read (E02)', () => {
  it('keeps page order, trimming, keyword, chars, coverage and truncation identical to buildPaperContext', async () => {
    const id = 'ordered-context'
    const pages = [
      fixturePage(3, '  Third page closes with bearing diagnostics and transfer learning.  '),
      fixturePage(1, '\nFirst page opens with bearing fault diagnosis and bearing learning.\n'),
      fixturePage(2, 'Second page repeats bearing diagnosis and transfer results.'),
    ]
    const { pdf } = seedPaper(id, 'raw-not-parsed', {
      title: 'Diagnosis Study',
      authors: ['Ada', 'Grace'],
    })
    const cacheFile = parseCacheFile(id)
    mkdirSync(path.dirname(cacheFile), { recursive: true })
    const stat = statSync(pdf, { bigint: true })
    writeFileSync(
      cacheFile,
      JSON.stringify({
        mtimeMs: statSync(pdf).mtimeMs,
        parserVersion: parseState.version,
        parsed: fixtureParsed(pages),
        pdfPath: pdf,
        pdfSize: Number(stat.size),
        mtimeNs: stat.mtimeNs.toString(),
        ctimeNs: stat.ctimeNs.toString(),
        ino: stat.ino.toString(),
        dev: stat.dev.toString(),
        contentSha256: sha256('raw-not-parsed'),
      }),
      'utf8',
    )
    const reader = createVaultReader(vault)
    const opened = await reader.open(id)
    const openCalls = vi.spyOn(reader, 'open')
    const pageCalls = vi.spyOn(reader, 'page')
    const fullTextCalls = vi.spyOn(reader, 'fullText')
    const info = reader.info(id)
    expect(info).toBeDefined()
    expect(opened.pageCount).toBe(3)

    const prepared = await prepareContext(vault, id, reader)
    expect(prepared.cached).toBe(false)
    expect(openCalls).not.toHaveBeenCalled()
    expect(pageCalls).not.toHaveBeenCalled()
    expect(fullTextCalls).toHaveBeenCalledTimes(1)
    const context = prepared.context

    const expected = buildPaperContext({
      id,
      title: 'Diagnosis Study',
      authors: ['Ada', 'Grace'],
      pages: pages.slice(),
      pageCount: 3,
      pdfMtimeMs: statSync(pdf).mtimeMs,
    })
    expect(context.pages.map((page) => page.page)).toEqual([1, 2, 3])
    expect(context.pages).toEqual(expected.pages)
    expect(context.pages[0]?.text).toBe(
      'First page opens with bearing fault diagnosis and bearing learning.',
    )
    expect(context.pages[0]?.text).not.toMatch(/^\s|\s$/)
    expect(context.pageCount).toBe(3)
    expect(context.chars).toBe(context.pages.reduce((sum, page) => sum + page.text.length, 0))
    expect(context.keywords).toEqual(expected.keywords)
    expect(context.keywords[0]).toBe('bearing')
    expect(context.keywords).toEqual(
      extractKeywords(context.pages.map((page) => page.text).join('\n')),
    )

    // Text-only page input is accepted too (old full ParsedPage callers stay valid).
    const textOnly = buildPaperContext({
      id,
      title: 'Diagnosis Study',
      authors: ['Ada', 'Grace'],
      pages: pages.map(({ page, text }) => ({ page, text })),
      pageCount: 3,
      pdfMtimeMs: statSync(pdf).mtimeMs,
    })
    expect(textOnly.pages).toEqual(context.pages)
    expect(textOnly.keywords).toEqual(context.keywords)
    expect(textOnly.chars).toBe(context.chars)

    const budget = { charBudget: 220, tokenBudget: 180_000 }
    const actualSelection = buildContextSelection(context, budget)
    const expectedSelection = buildContextSelection(expected, budget)
    expect(actualSelection).toEqual(expectedSelection)
    expect(actualSelection.coverage.truncated).toBe(true)
    expect(actualSelection.coverage.includedPages).toEqual([1])
    expect(actualSelection.coverage.omittedPages).toEqual([2, 3])
    expect(actualSelection.coverage.totalPages).toBe(3)
    expect(actualSelection.coverage.totalChars).toBe(context.chars)
    expect(actualSelection.text).toContain('未附上第')
    expect(actualSelection.text).toContain('/ 共 3 页')
    expect(summarizeContext(context, false).coverage).toEqual(
      buildContextSelection(context).coverage,
    )

    const summary = summarizeContext(context, true)
    expect(summary).toMatchObject({
      id,
      title: 'Diagnosis Study',
      pageCount: 3,
      chars: context.chars,
      keywords: context.keywords,
      cached: true,
    })
    expect(summary.coverage?.truncated).toBe(false)
    expect(summary.coverage?.includedPages).toEqual([1, 2, 3])

    const contextCache = JSON.parse(readFileSync(contextCacheFile(id), 'utf8')) as {
      pages: Array<{ page: number; text: string }>
      pdfPath?: string
      pdfSize?: number
      pdfMtimeNs?: string
      pdfCtimeNs?: string
    }
    expect(contextCache.pages.map((page) => page.page)).toEqual([1, 2, 3])
    expect(contextCache.pdfPath).toBe(pdf)
    expect(contextCache.pdfSize).toBe(statSync(pdf).size)
    expect(typeof contextCache.pdfMtimeNs).toBe('string')
    expect(typeof contextCache.pdfCtimeNs).toBe('string')
    expect(readdirSync(path.dirname(contextCacheFile(id)))).toEqual([`${id}.json`])
    expect(existsSync(parseCacheFile(id))).toBe(true)
    expect(parseState.calls).toHaveLength(0)
  })
})

describe('E02 opt-in first-read and context timing diagnostics', () => {
  interface DiagnosticRecord {
    ts: string
    event: string
    source?: string
    status?: string
    cacheHit?: boolean
    durationMs?: number
    pageCount?: number
    chars?: number
    version?: string
    [key: string]: unknown
  }

  const timingKeys = [
    'cacheHit',
    'chars',
    'durationMs',
    'event',
    'pageCount',
    'source',
    'status',
    'ts',
    'version',
  ]

  function timingRecords(lines: readonly string[]): DiagnosticRecord[] {
    return lines.map((line) => JSON.parse(line) as DiagnosticRecord)
  }

  function expectTimingShape(record: DiagnosticRecord): void {
    expect(Object.keys(record).sort()).toEqual([...timingKeys].sort())
    expect(typeof record.durationMs).toBe('number')
    expect(record.durationMs).toBeGreaterThanOrEqual(0)
  }

  it('stays silent while disabled: no sink line and no diagnostic log file', async () => {
    const id = 'quiet-e02-paper'
    const first = 'QUIET first page body'
    const second = 'QUIET second page body'
    const raw = `${first}\f${second}`
    seedPaper(id, raw)
    const dataRoot = path.join(root, 'diag-disabled')
    const lines: string[] = []
    configureDiagnostics(dataRoot, {
      enabled: false,
      sink: (line) => {
        lines.push(line)
      },
    })
    const reader = createVaultReader(vault)

    expect(await reader.fullText?.(id)).toEqual([
      { page: 1, text: first },
      { page: 2, text: second },
    ])
    expect((await reader.readText?.(id))?.pages).toEqual([
      { page: 1, text: first },
      { page: 2, text: second },
    ])
    const prepared = await prepareContext(vault, id, createVaultReader(vault))
    expect(prepared.cached).toBe(false)
    expect(prepared.context.pages.map((page) => page.text)).toEqual([first, second])

    expect(parseState.calls).toEqual([raw])
    expect(lines).toEqual([])
    expect(existsSync(path.join(dataRoot, '.cache', 'host-diag.log'))).toBe(false)
  })

  it('records fullText cold parse as miss and warm snapshot as hit without reparsing', async () => {
    const id = 'timed-fulltext-paper'
    const first = 'E02 FIRST full-text body for cold timing'
    const second = 'E02 SECOND full-text body for warm reuse'
    const raw = `${first}\f${second}`
    seedPaper(id, raw)
    const lines: string[] = []
    configureDiagnostics(path.join(root, 'diag-fulltext'), {
      enabled: true,
      sink: (line) => {
        lines.push(line)
      },
    })

    const cold = await createVaultReader(vault).fullText?.(id)
    const warm = await createVaultReader(vault).fullText?.(id)
    expect(cold).toEqual([
      { page: 1, text: first },
      { page: 2, text: second },
    ])
    expect(warm).toEqual(cold)
    expect(parseState.calls).toEqual([raw])

    const records = timingRecords(lines).filter(
      (record) => record.event === 'text-read' && record.source === 'fullText',
    )
    expect(records).toHaveLength(2)
    for (const record of records) expectTimingShape(record)
    expect(records[0]).toMatchObject({
      event: 'text-read',
      source: 'fullText',
      status: 'miss',
      cacheHit: false,
      pageCount: 2,
      chars: first.length + second.length,
      version: 'parse-test-v1',
    })
    expect(records[1]).toMatchObject({
      event: 'text-read',
      source: 'fullText',
      status: 'hit',
      cacheHit: true,
      pageCount: 2,
      chars: first.length + second.length,
      version: 'parse-test-v1',
    })
  })

  it('records readText with the same cold miss, warm hit and timing fields', async () => {
    const id = 'timed-readtext-paper'
    const first = 'E02 FIRST read-text body for parsing'
    const second = 'E02 SECOND read-text body for reuse'
    const raw = `${first}\f${second}`
    seedPaper(id, raw)
    const lines: string[] = []
    configureDiagnostics(path.join(root, 'diag-readtext'), {
      enabled: true,
      sink: (line) => {
        lines.push(line)
      },
    })

    const reader = createVaultReader(vault)
    const cold = await reader.readText?.(id)
    const warm = await createVaultReader(vault).readText?.(id)
    expect(cold?.pages).toEqual([
      { page: 1, text: first },
      { page: 2, text: second },
    ])
    expect(warm?.pages).toEqual(cold?.pages)
    expect(parseState.calls).toEqual([raw])

    const records = timingRecords(lines).filter(
      (record) => record.event === 'text-read' && record.source === 'readText',
    )
    expect(records).toHaveLength(2)
    for (const record of records) expectTimingShape(record)
    expect(records[0]).toMatchObject({
      source: 'readText',
      status: 'miss',
      cacheHit: false,
      pageCount: 2,
      chars: first.length + second.length,
      version: 'parse-test-v1',
    })
    expect(records[1]).toMatchObject({
      source: 'readText',
      status: 'hit',
      cacheHit: true,
      pageCount: 2,
      chars: first.length + second.length,
      version: 'parse-test-v1',
    })
  })

  it('labels open/page/identify reads by source and reuses the parsed geometry', async () => {
    const id = 'timed-open-paper'
    const first = 'E02 FIRST open-read page body'
    const second = 'E02 SECOND open-read page body'
    const raw = `${first}\f${second}`
    seedPaper(id, raw)
    const lines: string[] = []
    configureDiagnostics(path.join(root, 'diag-open'), {
      enabled: true,
      sink: (line) => {
        lines.push(line)
      },
    })
    const reader = createVaultReader(vault)

    const opened = await reader.open(id)
    const secondPage = await reader.page(id, 2)
    const identity = await reader.identify?.(id)
    expect(opened.page.text).toBe(first)
    expect(opened.page.lines[0]?.text).toBe(first)
    expect(secondPage.page.text).toBe(second)
    expect(identity?.contentSha256).toBe(sha256(raw))
    expect(parseState.calls).toEqual([raw])

    const records = timingRecords(lines)
    expect(records).toHaveLength(3)
    for (const record of records) expectTimingShape(record)
    expect(records.map(({ source, status, cacheHit }) => ({ source, status, cacheHit }))).toEqual([
      { source: 'open', status: 'miss', cacheHit: false },
      { source: 'page', status: 'hit', cacheHit: true },
      { source: 'identify', status: 'hit', cacheHit: true },
    ])
    for (const record of records) {
      expect(record).toMatchObject({
        event: 'text-read',
        pageCount: 2,
        chars: first.length + second.length,
        version: 'parse-test-v1',
      })
    }
  })

  it('distinguishes context disk hit from cold build and leaks no paper content or paths', async () => {
    const id = 'secret-e02-paper-0042'
    const title = 'CONFIDENTIAL TITLE 9f832'
    const authors = ['PRIVATE AUTHOR 77ab']
    const first = 'PRIVATE MANUSCRIPT BODY zx81'
    const second = 'SECOND PRIVATE PASSAGE qw62'
    const raw = `${first}\f${second}`
    const { pdf } = seedPaper(id, raw, { title, authors })
    const lines: string[] = []
    configureDiagnostics(path.join(root, 'diag-context'), {
      enabled: true,
      sink: (line) => {
        lines.push(line)
      },
    })

    const cold = await prepareContext(vault, id, createVaultReader(vault))
    const warm = await prepareContext(vault, id, createVaultReader(vault))
    expect(cold.cached).toBe(false)
    expect(warm.cached).toBe(true)
    expect(warm.context.pages).toEqual(cold.context.pages)
    expect(cold.context.pages.map((page) => page.text)).toEqual([first, second])
    expect(cold.context.chars).toBe(first.length + second.length)
    expect(parseState.calls).toEqual([raw])

    const records = timingRecords(lines)
    for (const record of records) expectTimingShape(record)
    expect(records.map(({ event, source, status }) => ({ event, source, status }))).toEqual([
      { event: 'text-read', source: 'identify', status: 'miss' },
      { event: 'text-read', source: 'fullText', status: 'hit' },
      { event: 'context-prepare', source: 'prepareContext', status: 'miss' },
      { event: 'text-read', source: 'identify', status: 'hit' },
      { event: 'text-read', source: 'fullText', status: 'hit' },
      { event: 'context-prepare', source: 'prepareContext', status: 'hit' },
    ])
    const contextRecords = records.filter((record) => record.event === 'context-prepare')
    expect(contextRecords).toHaveLength(2)
    expect(contextRecords[0]).toMatchObject({
      event: 'context-prepare',
      source: 'prepareContext',
      status: 'miss',
      cacheHit: false,
      pageCount: 2,
      chars: first.length + second.length,
      version: 'parse-test-v1',
    })
    expect(contextRecords[1]).toMatchObject({
      event: 'context-prepare',
      source: 'prepareContext',
      status: 'hit',
      cacheHit: true,
      pageCount: 2,
      chars: first.length + second.length,
      version: 'parse-test-v1',
    })

    const textReads = records.filter((record) => record.event === 'text-read')
    expect(textReads).toHaveLength(4)
    for (const record of textReads) expect(record.ts).toEqual(expect.any(String))

    const serialized = lines.join('\n')
    for (const secret of [id, title, ...authors, first, second, pdf, vault, root]) {
      expect(serialized).not.toContain(secret)
    }
  })
})
