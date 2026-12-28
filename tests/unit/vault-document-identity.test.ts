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
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LlmTextPort } from '../../src/host/llm/port'
import { preparePaperBrief } from '../../src/host/translate/brief'
import { translateInlineAttempt } from '../../src/host/translate/inline'
import { noteFilePath, pdfFilePath, vaultPaths } from '../../src/host/vault/config'
import { prepareContext } from '../../src/host/vault/context'
import { renderNote } from '../../src/host/vault/note'
import { createVaultReader } from '../../src/host/vault/reader'
import { searchContext } from '../../src/host/vault/search'
import { createWorkspace } from '../../src/host/vault/workspace'
import type { ParsedPage, ParsedPaper } from '../../src/shared/documents'
import { isAppError } from '../../src/shared/errors'

const parseState = vi.hoisted(() => ({ calls: [] as string[] }))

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
    PARSER_VERSION: 'parse-test-v1',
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
  parseState.calls.length = 0
  root = mkdtempSync(path.join(os.tmpdir(), 'rd-d04-'))
  vault = path.join(root, 'vault')
  createVaultReader(vault)
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

function sha256(raw: string): string {
  return createHash('sha256').update(raw).digest('hex')
}

function writeNote(id: string, pdfPath?: string, title = 'D04 Paper'): string {
  const file = noteFilePath(vault, id)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(
    file,
    renderNote({ id, title, authors: ['Ada'], ...(pdfPath === undefined ? {} : { pdfPath }) }),
    'utf8',
  )
  return file
}

function writePdf(id: string, raw: string, relative?: string): string {
  const file =
    relative === undefined
      ? pdfFilePath(vault, id)
      : path.isAbsolute(relative)
        ? relative
        : path.join(vault, relative)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, raw, 'utf8')
  return file
}

function seed(id: string, raw: string, options: { pdfPath?: string } = {}): string {
  const pdf = writePdf(id, raw, options.pdfPath)
  writeNote(id, options.pdfPath)
  return pdf
}

function pinMtime(pdf: string): number {
  const pinned = new Date(Math.floor(statSync(pdf).mtimeMs / 1000) * 1000)
  utimesSync(pdf, pinned, pinned)
  return pinned.getTime()
}

function replaceSameSizeSameMtime(pdf: string, raw: string, pinnedMs: number): void {
  writeFileSync(pdf, raw, 'utf8')
  const pinned = new Date(pinnedMs)
  utimesSync(pdf, pinned, pinned)
  expect(statSync(pdf).mtimeMs).toBe(pinnedMs)
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('expected promise to reject')
}

async function expectAppError(promise: Promise<unknown>, code: string): Promise<unknown> {
  const error = await rejection(promise)
  expect(isAppError(error)).toBe(true)
  expect(error).toMatchObject({ code })
  return error
}

describe('D04 one resolver: explicit pdf_path fails closed and never falls back', () => {
  it('rejects a declared missing pdf_path in reader and context while workspace agrees on the issue', async () => {
    const id = 'd04-declared-missing'
    writePdf(id, 'CONVENTION-MUST-NOT-BE-READ')
    writeNote(id, 'Research/missing-source.pdf')
    const reader = createVaultReader(vault)

    const openError = await expectAppError(reader.open(id), 'ERR_FILE_MISSING')
    expect((openError as { message: string }).message).toContain('声明的 PDF 不存在')
    await expectAppError(reader.page(id, 1), 'ERR_FILE_MISSING')
    await expectAppError(reader.pdfChunk(id, 0, 32), 'ERR_FILE_MISSING')
    await expectAppError(prepareContext(vault, id, reader), 'ERR_FILE_MISSING')

    const workspace = createWorkspace({ vaultRoot: () => vault, source: () => 'test' })
    const page = workspace.query({})
    expect(page.items[0]?.pdfAvailable).toBe(false)
    expect(page.items[0]?.pdfPath).toBeUndefined()
    expect(
      page.items[0]?.issues.some(
        (issue) => issue.code === 'pdf-missing' && issue.field === 'pdf_path',
      ),
    ).toBe(true)
  })

  it('rejects an explicit pdf_path outside Research (even if it exists) consistently', async () => {
    const id = 'd04-outside'
    const outside = path.join(root, 'outside.pdf')
    writeFileSync(outside, 'OUTSIDE-SECRET', 'utf8')
    writePdf(id, 'CONVENTION-MUST-NOT-BE-READ')
    writeNote(id, outside)
    const reader = createVaultReader(vault)

    const error = await expectAppError(reader.open(id), 'ERR_VALIDATION')
    expect((error as { message: string }).message).toContain('Research 之外')
    await expectAppError(reader.pdfChunk(id, 0, 32), 'ERR_VALIDATION')
    await expectAppError(prepareContext(vault, id, reader), 'ERR_VALIDATION')

    const workspace = createWorkspace({ vaultRoot: () => vault, source: () => 'test' })
    const paper = workspace.query({}).items[0]
    expect(paper?.pdfAvailable).toBe(false)
    expect(paper?.issues.some((issue) => issue.code === 'pdf-outside-research')).toBe(true)
  })

  it('still reads the convention path when no explicit pdf_path is declared', async () => {
    const id = 'd04-convention'
    const raw = 'CONVENTION page one\fCONVENTION page two'
    const pdf = seed(id, raw)
    pinMtime(pdf)
    const reader = createVaultReader(vault)
    const opened = await reader.open(id)
    expect(opened.page.text).toBe('CONVENTION page one')
    expect(opened.contentSha256).toBe(sha256(raw))
    expect(opened.document?.paperId).toBe(id)
    expect(opened.document?.pdfPath).toBe(pdf)
    const prepared = await prepareContext(vault, id, reader)
    expect(prepared.cached).toBe(false)
    expect(prepared.context.pages.map((page) => page.text)).toEqual([
      'CONVENTION page one',
      'CONVENTION page two',
    ])
  })
})

describe('D04 content identity invalidates context, search and brief', () => {
  it('rebuilds context/search/brief after same-size, same-mtime byte replacement', async () => {
    const id = 'd04-replaced'
    const oldRaw = 'ALPHA first old page\fALPHA second old page'
    const newRaw = 'OMEGA first new page\fOMEGA second new page'
    expect(newRaw.length).toBe(oldRaw.length)
    const pdf = seed(id, oldRaw)
    const pinned = pinMtime(pdf)
    const reader = createVaultReader(vault)

    const first = await prepareContext(vault, id, reader)
    expect(first.cached).toBe(false)
    expect(first.document?.contentSha256).toBe(sha256(oldRaw))
    expect(first.context.pages.map((page) => page.text)).toEqual([
      'ALPHA first old page',
      'ALPHA second old page',
    ])
    expect(searchContext(first.context, 'alpha')).toHaveLength(2)

    const contextCache = JSON.parse(
      readFileSync(path.join(vaultPaths(vault).cacheDir, 'context', `${id}.json`), 'utf8'),
    ) as { pdfContentSha256?: string }
    expect(contextCache.pdfContentSha256).toBe(sha256(oldRaw))

    let briefCalls = 0
    const briefLlm: LlmTextPort = {
      async complete(request) {
        briefCalls += 1
        const fresh = request.user.includes('OMEGA')
        return JSON.stringify({
          domain: fresh ? '新内容主题' : '旧内容主题',
          focus: '用于验证简报缓存身份',
          terms: [
            fresh ? { source: 'OMEGA', policy: 'keep' } : { source: 'ALPHA', policy: 'keep' },
          ],
        })
      },
    }
    const firstBrief = await preparePaperBrief(
      vault,
      { id, title: 'D04 Paper' },
      { llm: briefLlm, model: 'm' },
    )
    expect(firstBrief?.domain).toBe('旧内容主题')
    expect(briefCalls).toBe(1)

    replaceSameSizeSameMtime(pdf, newRaw, pinned)

    const second = await prepareContext(vault, id, createVaultReader(vault))
    expect(second.cached).toBe(false)
    expect(second.document?.contentSha256).toBe(sha256(newRaw))
    expect(second.context.pages.map((page) => page.text)).toEqual([
      'OMEGA first new page',
      'OMEGA second new page',
    ])
    expect(searchContext(second.context, 'omega')).toHaveLength(2)
    expect(searchContext(second.context, 'alpha')).toHaveLength(0)

    const secondBrief = await preparePaperBrief(
      vault,
      { id, title: 'D04 Paper' },
      { llm: briefLlm, model: 'm' },
    )
    expect(secondBrief?.domain).toBe('新内容主题')
    expect(secondBrief?.terms[0]?.source).toBe('OMEGA')
    expect(briefCalls).toBe(2)
    // Old brief cache is kept read-only; the new content lives in its own file.
    const briefsDir = path.join(
      vaultPaths(vault).cacheDir,
      'translations',
      'paper-quality-v1',
      'briefs',
    )
    expect(readdirSync(briefsDir)).toHaveLength(2)

    // Repeat with the new content: both caches hit and no model call is needed.
    const third = await prepareContext(vault, id, createVaultReader(vault))
    expect(third.cached).toBe(true)
    const thirdBrief = await preparePaperBrief(
      vault,
      { id, title: 'D04 Paper' },
      {
        llm: {
          async complete() {
            throw new Error('cached brief must not call the model')
          },
        },
        model: 'm',
      },
    )
    expect(thirdBrief?.domain).toBe('新内容主题')
  })

  it('never trusts a legacy mtime-only parse cache or a hashless context cache', async () => {
    const id = 'd04-legacy-cache'
    const raw = 'REAL PAGE from the actual PDF bytes'
    const pdf = seed(id, raw)
    const cacheDir = vaultPaths(vault).cacheDir
    mkdirSync(path.join(cacheDir, 'parse'), { recursive: true })
    mkdirSync(path.join(cacheDir, 'context'), { recursive: true })
    const legacyPage: ParsedPage = {
      page: 1,
      width: 500,
      height: 700,
      text: 'STALE LEGACY TEXT',
      lines: [],
      blocks: [],
    }
    const legacyParsed: ParsedPaper = {
      pageCount: 1,
      pages: [legacyPage],
      blocks: [],
      outline: [],
      metadata: {},
      quality: { level: 'high', pagesWithText: 1, averageCharsPerPage: 10, reasons: [] },
    }
    writeFileSync(
      path.join(cacheDir, 'parse', `${id}.json`),
      JSON.stringify({
        mtimeMs: statSync(pdf).mtimeMs,
        parserVersion: 'parse-test-v1',
        parsed: legacyParsed,
      }),
      'utf8',
    )
    const stat = statSync(pdf, { bigint: true })
    writeFileSync(
      path.join(cacheDir, 'context', `${id}.json`),
      JSON.stringify({
        id,
        title: 'D04 Paper',
        authors: ['Ada'],
        pageCount: 1,
        chars: 'STALE LEGACY CONTEXT'.length,
        pages: [{ page: 1, text: 'STALE LEGACY CONTEXT' }],
        keywords: ['stale'],
        preparedAt: new Date().toISOString(),
        pdfMtimeMs: statSync(pdf).mtimeMs,
        parserVersion: 'parse-test-v1',
        pdfPath: pdf,
        pdfSize: Number(stat.size),
        pdfMtimeNs: stat.mtimeNs.toString(),
        pdfCtimeNs: stat.ctimeNs.toString(),
        pdfIno: stat.ino.toString(),
        pdfDev: stat.dev.toString(),
      }),
      'utf8',
    )
    const reader = createVaultReader(vault)
    const opened = await reader.open(id)
    expect(opened.page.text).toBe(raw)
    expect(parseState.calls).toEqual([raw])
    const prepared = await prepareContext(vault, id, reader)
    expect(prepared.cached).toBe(false)
    expect(prepared.context.pages).toEqual([{ page: 1, text: raw }])
    const rebuilt = JSON.parse(
      readFileSync(path.join(cacheDir, 'context', `${id}.json`), 'utf8'),
    ) as {
      pdfContentSha256?: string
    }
    expect(rebuilt.pdfContentSha256).toBe(sha256(raw))
  })
})

describe('D04 pdf_path rebinding and duplicate ids', () => {
  it('reads the newly bound file through reader, context, search and workspace metadata', async () => {
    const id = 'd04-rebound'
    const firstRelative = 'Research/Shared/first.pdf'
    const secondRelative = 'Research/Shared/second.pdf'
    const firstRaw = 'FIRST SOURCE alpha page\fFIRST SOURCE alpha two'
    const secondRaw = 'SECOND SOURCE omega page\fSECOND SOURCE omega two'
    const firstPdf = writePdf(id, firstRaw, firstRelative)
    const secondPdf = writePdf(id, secondRaw, secondRelative)
    const pinnedFirst = pinMtime(firstPdf)
    utimesSync(firstPdf, new Date(pinnedFirst), new Date(pinnedFirst))
    writeNote(id, firstRelative)
    const reader = createVaultReader(vault)
    expect((await reader.open(id)).page.text).toBe('FIRST SOURCE alpha page')
    expect(searchContext((await prepareContext(vault, id, reader)).context, 'omega')).toEqual([])

    writeNote(id, secondRelative)
    const fresh = createVaultReader(vault)
    const opened = await fresh.open(id)
    expect(opened.page.text).toBe('SECOND SOURCE omega page')
    expect(opened.document?.pdfPath).toBe(secondPdf)
    expect(opened.contentSha256).toBe(sha256(secondRaw))
    const chunk = await fresh.pdfChunk(id, 0, 1024)
    expect(Buffer.from(chunk.base64, 'base64').toString('utf8')).toBe(secondRaw)
    const prepared = await prepareContext(vault, id, fresh)
    expect(prepared.cached).toBe(false)
    expect(prepared.document?.pdfPath).toBe(secondPdf)
    expect(searchContext(prepared.context, 'omega')).toHaveLength(2)

    const workspace = createWorkspace({ vaultRoot: () => vault, source: () => 'test' })
    const paper = workspace.query({ fresh: true }).items[0]
    expect(paper?.pdfAvailable).toBe(true)
    expect(paper?.pdfPath).toBe(secondPdf)
  })

  it('fails closed for duplicate paper ids instead of picking one note or PDF', async () => {
    const id = 'd04-duplicate'
    writePdf(id, 'FIRST DUPLICATE PDF')
    writeNote(id)
    writePdf(id, 'SECOND DUPLICATE PDF')
    const secondNote = path.join(vault, 'Research', 'Papers', 'other-folder', `${id}.md`)
    mkdirSync(path.dirname(secondNote), { recursive: true })
    writeFileSync(
      secondNote,
      renderNote({
        id,
        title: 'D04 Paper',
        authors: ['Ada'],
        pdfPath: `Research/Papers/${id}/${id}.pdf`,
      }),
      'utf8',
    )
    const reader = createVaultReader(vault)
    const error = await expectAppError(reader.open(id), 'ERR_VALIDATION')
    expect((error as { message: string }).message).toContain('2 份笔记')
    await expectAppError(prepareContext(vault, id, reader), 'ERR_VALIDATION')
    const workspace = createWorkspace({ vaultRoot: () => vault, source: () => 'test' })
    const page = workspace.query({ fresh: true })
    expect(page.totalAll).toBe(0)
    expect(page.issues.some((issue) => issue.code === 'id-duplicate')).toBe(true)
  })
})

describe('D04 translation identity: late old replies never enter new content cache', () => {
  it('binds inline translation cache to contentSha256 and keeps old/new files separate', async () => {
    const id = 'd04-translation'
    const oldRaw = 'OLD source paragraph one.'
    const newRaw = 'NEW source paragraph one.'
    expect(newRaw.length).toBe(oldRaw.length)
    const pdf = seed(id, oldRaw)
    const pinned = pinMtime(pdf)
    const oldDocument = await createVaultReader(vault).identify?.(id)
    expect(oldDocument?.contentSha256).toBe(sha256(oldRaw))
    let releaseOld: ((value: string) => void) | undefined
    const oldGate = new Promise<string>((resolve) => {
      releaseOld = resolve
    })
    const oldLlm: LlmTextPort = { complete: () => oldGate }
    const oldUnit = { id: 'p1-a', text: 'Old source paragraph one.', kind: 'body' as const }
    const newUnit = { id: 'p1-a', text: 'New source paragraph one.', kind: 'body' as const }
    const newLlm: LlmTextPort = {
      async complete() {
        return JSON.stringify({ b1: '新译文。' })
      },
    }

    const lateOldAttempt = translateInlineAttempt(vault, { id, title: 'D04 Paper' }, 1, [oldUnit], {
      llm: oldLlm,
      model: 'm',
      ...(oldDocument === undefined ? {} : { document: oldDocument }),
    })
    // Let the old request capture its identity and enter the model call.
    await new Promise((resolve) => setTimeout(resolve, 5))
    replaceSameSizeSameMtime(pdf, newRaw, pinned)
    const newDocument = await createVaultReader(vault).identify?.(id)
    expect(newDocument?.contentSha256).toBe(sha256(newRaw))
    expect(newDocument?.contentKey).not.toBe(oldDocument?.contentKey)

    const newAttempt = await translateInlineAttempt(
      vault,
      { id, title: 'D04 Paper' },
      1,
      [newUnit],
      { llm: newLlm, model: 'm', ...(newDocument === undefined ? {} : { document: newDocument }) },
    )
    expect(newAttempt.units[0]?.zh).toBe('新译文。')

    // The late reply for the old PDF resolves after the new cache was written.
    releaseOld?.(JSON.stringify({ b1: '旧译文。' }))
    const oldAttempt = await lateOldAttempt
    expect(oldAttempt.units[0]?.zh).toBe('旧译文。')

    const translationsDir = path.join(
      vaultPaths(vault).cacheDir,
      'translations',
      'paper-quality-v1',
    )
    expect(readdirSync(translationsDir)).toHaveLength(2)

    // The new content cache still serves the new translation, never the late old one.
    const cachedNew = await translateInlineAttempt(
      vault,
      { id, title: 'D04 Paper' },
      1,
      [newUnit],
      {
        llm: {
          async complete() {
            throw new Error('new content cache must hit without a model call')
          },
        },
        model: 'm',
        ...(newDocument === undefined ? {} : { document: newDocument }),
      },
    )
    expect(cachedNew.cached).toBe(true)
    expect(cachedNew.units[0]?.zh).toBe('新译文。')
    expect(existsSync(path.join(vaultPaths(vault).cacheDir, 'context'))).toBe(true)
  })
})
