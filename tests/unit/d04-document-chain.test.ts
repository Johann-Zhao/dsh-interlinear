import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveHostConfig } from '../../src/host/config'
import { createGateway } from '../../src/host/index'
import { createRpcHandler } from '../../src/host/rpc'
import { noteFilePath, pdfFilePath } from '../../src/host/vault/config'
import { renderNote } from '../../src/host/vault/note'
import type { ParsedPage, ParsedPaper } from '../../src/shared/documents'

vi.mock('../../src/host/ingest/parse', () => {
  const buildParsed = (raw: string): ParsedPaper => {
    const rect = { x: 0, y: 0, width: 100, height: 12 }
    const pages: ParsedPage[] = raw.split('\f').map((text, index) => {
      const page = index + 1
      return {
        page,
        width: 600,
        height: 800,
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
        averageCharsPerPage: 20,
        reasons: [],
      },
    }
  }
  return {
    PARSER_VERSION: 'd04-test-parser',
    parsePdf: async (bytes: Uint8Array): Promise<ParsedPaper> =>
      buildParsed(Buffer.from(bytes).toString('utf8')),
  }
})

const PAPER_ID = 'd04-paper'
const ANSWER = 'Mock complete answer for the current document.'
let root: string
let vault: string

function makePdf(version: string): Buffer {
  return Buffer.from(`${version} page one needle\f${version} page two needle`, 'utf8')
}

function writePaper(version: string, pdfRelative = `Research/Papers/${PAPER_ID}/${PAPER_ID}.pdf`) {
  const note = noteFilePath(vault, PAPER_ID)
  mkdirSync(path.dirname(note), { recursive: true })
  writeFileSync(
    note,
    renderNote({
      id: PAPER_ID,
      title: 'D04 Document Chain',
      authors: ['Ada Lovelace'],
      pdfPath: pdfRelative,
    }),
    'utf8',
  )
  const pdf = path.join(vault, pdfRelative)
  mkdirSync(path.dirname(pdf), { recursive: true })
  writeFileSync(pdf, makePdf(version))
  return { note, pdf }
}

function makeGateway() {
  const requests: Array<Record<string, unknown>> = []
  const gateway = createGateway(
    {
      get(name: string): unknown {
        if (name !== 'llm') return undefined
        return {
          stream(options: Record<string, unknown>) {
            requests.push(options)
            const messages = options.messages as
              | Array<{ content?: Array<{ text?: string }> }>
              | undefined
            const userText = messages?.[0]?.content?.[0]?.text ?? ''
            const summaryMode =
              typeof options.system === 'string' && options.system.includes('只输出一个 JSON 对象')
            const version = userText.includes('v2 page one') ? 'v2' : 'v1'
            const text = summaryMode
              ? JSON.stringify({
                  tldr: {
                    text: 'D04摘要结论',
                    evidence: [{ quote: `${version} page one`, page: 1 }],
                  },
                  problem: { text: '论文未明确说明', evidence: [] },
                  method: { text: '论文未明确说明', evidence: [] },
                  experiment: { text: '论文未明确说明', evidence: [] },
                  contribution: { text: '论文未明确说明', evidence: [] },
                  limitation: { text: '论文未明确说明', evidence: [] },
                })
              : ANSWER
            return (async function* () {
              yield { type: 'text-delta', text }
              yield { type: 'finish', reason: { kind: 'stop' } }
            })()
          },
        }
      },
      inject() {},
    },
    resolveHostConfig({
      dataRoot: path.join(root, 'data'),
      vaultPath: vault,
    }),
  )
  const signal = new AbortController().signal
  const rpc = createRpcHandler({
    version: 'test',
    dataRoot: path.join(root, 'data'),
    model: 'deepseek-flash',
    library: gateway,
    vault: gateway.vault,
  })
  return { gateway, rpc, requests, signal }
}

async function waitDone(
  gateway: ReturnType<typeof createGateway>,
  jobId: string,
): Promise<Awaited<ReturnType<ReturnType<typeof createGateway>['pollChat']>>> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
    const status = await gateway.pollChat(jobId)
    if (status.done) return status
  }
  throw new Error('chat job did not finish')
}

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'rd-d04-chain-'))
  vault = path.join(root, 'vault')
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

describe('D04 real-vault document pin chain', () => {
  it('rejects stale reads and writes after same-name content replacement, then accepts the new key', async () => {
    const { note, pdf } = writePaper('v1')
    const { gateway } = makeGateway()
    const opened = await gateway.open(PAPER_ID)
    const key1 = (opened as { document: { contentKey: string; contentSha256: string } }).document
      .contentKey
    expect(key1).toContain('d04-test-parser:')

    const page = (await gateway.openPage(PAPER_ID, 1, key1)) as {
      document: { contentKey: string }
    }
    expect(page.document.contentKey).toBe(key1)
    const chunk = (await gateway.pdfChunk(PAPER_ID, 0, 64, key1)) as {
      documentKey?: string
      bytesRead: number
    }
    expect(chunk.bytesRead).toBeGreaterThan(0)
    expect(chunk.documentKey).toBe(key1)
    const hits = await gateway.searchPaper(PAPER_ID, 'needle', key1)
    expect(hits.length).toBeGreaterThan(0)
    expect(hits.every((hit) => hit.documentKey === key1)).toBe(true)

    await gateway.saveSummary(PAPER_ID, 'V1 summary', key1)
    await gateway.setLastPage(PAPER_ID, 2, key1, {
      expectedStatus: '待读',
      expectedLastPage: null,
      hasExpectedLastPage: true,
    })
    const highlighted = await gateway.addHighlight(
      PAPER_ID,
      { quote: 'v1 page one', page: 1 },
      key1,
    )
    expect(highlighted.some((entry) => entry.quote === 'v1 page one')).toBe(true)
    expect(readFileSync(note, 'utf8')).toContain('V1 summary')

    writeFileSync(pdf, makePdf('v2'))
    const afterReplace = readFileSync(note, 'utf8')
    await expect(gateway.openPage(PAPER_ID, 1, key1)).rejects.toMatchObject({
      code: 'ERR_DOCUMENT_CHANGED',
    })
    await expect(gateway.pdfChunk(PAPER_ID, 0, 64, key1)).rejects.toMatchObject({
      code: 'ERR_DOCUMENT_CHANGED',
    })
    await expect(gateway.searchPaper(PAPER_ID, 'v2', key1)).rejects.toMatchObject({
      code: 'ERR_DOCUMENT_CHANGED',
    })
    await expect(gateway.generateSummary(PAPER_ID, key1)).rejects.toMatchObject({
      code: 'ERR_DOCUMENT_CHANGED',
    })
    await expect(gateway.generateSummaryDraft?.(PAPER_ID, key1)).rejects.toMatchObject({
      code: 'ERR_DOCUMENT_CHANGED',
    })
    await expect(
      gateway.saveSummaryEdit?.(PAPER_ID, 'V1 manual override', 'stale-signature', true, key1),
    ).rejects.toMatchObject({ code: 'ERR_VALIDATION' })
    await expect(gateway.saveSummary(PAPER_ID, 'stale summary', key1)).rejects.toMatchObject({
      code: 'ERR_DOCUMENT_CHANGED',
    })
    await expect(
      gateway.addHighlight(PAPER_ID, { quote: 'stale highlight', page: 1 }, key1),
    ).rejects.toMatchObject({ code: 'ERR_DOCUMENT_CHANGED' })
    await expect(gateway.removeHighlight(PAPER_ID, highlighted[0]!.id, key1)).rejects.toMatchObject(
      { code: 'ERR_DOCUMENT_CHANGED' },
    )
    await expect(gateway.setLastPage(PAPER_ID, 1, key1)).rejects.toMatchObject({
      code: 'ERR_DOCUMENT_CHANGED',
    })
    expect(readFileSync(note, 'utf8')).toBe(afterReplace)

    const reopened = (await gateway.open(PAPER_ID)) as {
      document: { contentKey: string }
    }
    const key2 = reopened.document.contentKey
    expect(key2).not.toBe(key1)
    const newChunk = (await gateway.pdfChunk(PAPER_ID, 0, 64, key2)) as { documentKey?: string }
    expect(newChunk.documentKey).toBe(key2)
    const newPage = (await gateway.openPage(PAPER_ID, 2, key2)) as {
      document: { contentKey: string }
      page: { page: number }
    }
    expect(newPage.page.page).toBe(2)
    expect(newPage.document.contentKey).toBe(key2)
    const newHits = await gateway.searchPaper(PAPER_ID, 'v2', key2)
    expect(newHits.length).toBeGreaterThan(0)
    expect(newHits.every((hit) => hit.documentKey === key2)).toBe(true)
    await gateway.setLastPage(PAPER_ID, 1, key2, {
      expectedStatus: '在读',
      expectedLastPage: 2,
      hasExpectedLastPage: true,
    })
    await gateway.saveSummary(PAPER_ID, 'V2 summary', key2)
    expect(readFileSync(note, 'utf8')).toContain('V2 summary')

    // Old clients omit the pin; they still work, but get no documentKey echo.
    const oldPage = (await gateway.openPage(PAPER_ID, 1)) as {
      document: { contentKey: string }
    }
    expect(oldPage.document.contentKey).toBe(key2)
    const oldChunk = (await gateway.pdfChunk(PAPER_ID, 0, 64)) as { documentKey?: string }
    expect(oldChunk.documentKey).toBeUndefined()
    const oldHits = await gateway.searchPaper(PAPER_ID, 'v2')
    expect(oldHits.every((hit) => hit.documentKey === undefined)).toBe(true)
    await gateway.saveSummary(PAPER_ID, 'Old client summary')
    expect(readFileSync(note, 'utf8')).toContain('Old client summary')
  })

  it('binds summary drafts, manual edits, chat.start and AI excerpts to the same content key', async () => {
    const { note, pdf } = writePaper('v1')
    const { gateway, requests } = makeGateway()
    const opened = (await gateway.open(PAPER_ID)) as {
      document: { contentKey: string }
    }
    const key1 = opened.document.contentKey

    const draft = await gateway.generateSummaryDraft?.(PAPER_ID, key1)
    expect(draft).toBeDefined()
    const committed = await gateway.commitSummaryDraft?.(
      PAPER_ID,
      draft!.draftId,
      false,
      key1,
      draft!.writeIntent,
    )
    expect(committed?.status).toBe('saved')
    expect(readFileSync(note, 'utf8')).toContain('D04摘要结论')
    const callsAfterDraft = requests.length

    const staleDraft = await gateway.generateSummaryDraft?.(PAPER_ID, key1)
    expect(staleDraft).toBeDefined()
    const callsBeforeReplace = requests.length

    const oldChat = await gateway.startChat(
      PAPER_ID,
      { question: '旧文档的问题', mode: 'explain' },
      key1,
    )
    const oldStatus = await waitDone(gateway, oldChat.jobId)
    expect(oldStatus.answer?.answer).toBe(ANSWER)
    const chatRequest = requests.at(-1)
    expect(chatRequest?.provider).toBe('deepseek-official')
    expect(chatRequest?.model).toBe('deepseek-flash')
    const callsBeforeReplaceDone = requests.length

    writeFileSync(pdf, makePdf('v2'))
    const afterReplace = readFileSync(note, 'utf8')
    const key2 = ((await gateway.open(PAPER_ID)) as { document: { contentKey: string } }).document
      .contentKey
    expect(key2).not.toBe(key1)

    await expect(
      gateway.commitSummaryDraft?.(
        PAPER_ID,
        staleDraft!.draftId,
        false,
        key2,
        staleDraft!.writeIntent,
      ),
    ).rejects.toMatchObject({ code: 'ERR_DOCUMENT_CHANGED' })
    await expect(
      gateway.saveSummaryEdit?.(
        PAPER_ID,
        'stale edit',
        draft!.writeIntent!.baseSignature,
        true,
        key1,
        draft!.writeIntent,
      ),
    ).rejects.toMatchObject({ code: 'ERR_DOCUMENT_CHANGED' })
    await expect(
      gateway.saveAiExcerpt?.(
        PAPER_ID,
        {
          question: '旧文档的问题',
          answer: ANSWER,
          mode: 'explain',
          savedAt: '2026-12-25T00:00:00.000Z',
        },
        key1,
      ),
    ).rejects.toMatchObject({ code: 'ERR_DOCUMENT_CHANGED' })
    await expect(
      gateway.saveAiExcerpt?.(
        PAPER_ID,
        {
          question: '旧文档的问题',
          answer: ANSWER,
          mode: 'explain',
          savedAt: '2026-12-25T00:00:00.000Z',
        },
        key2,
      ),
    ).rejects.toMatchObject({ code: 'ERR_VALIDATION' })
    await expect(
      gateway.startChat(PAPER_ID, { question: '换文后的问题', mode: 'explain' }, key1),
    ).rejects.toMatchObject({ code: 'ERR_DOCUMENT_CHANGED' })
    expect(requests.length).toBe(callsBeforeReplaceDone)
    expect(readFileSync(note, 'utf8')).toBe(afterReplace)
    expect(callsAfterDraft).toBe(1)
    expect(callsBeforeReplace).toBe(2)
    expect(callsBeforeReplaceDone).toBe(3)

    const newChat = await gateway.startChat(
      PAPER_ID,
      { question: '新文档的问题', mode: 'explain' },
      key2,
    )
    const newStatus = await waitDone(gateway, newChat.jobId)
    expect(newStatus.answer?.answer).toBe(ANSWER)
    const saved = await gateway.saveAiExcerpt?.(
      PAPER_ID,
      {
        question: '新文档的问题',
        answer: ANSWER,
        mode: 'explain',
        savedAt: '2026-12-25T00:00:01.000Z',
      },
      key2,
    )
    expect(saved?.created).toBe(true)
    expect(readFileSync(note, 'utf8')).toContain('新文档的问题')
  })

  it('fails closed after rebind, duplicate ids and missing PDFs', async () => {
    const { note, pdf } = writePaper('v1')
    const { gateway } = makeGateway()
    const key1 = ((await gateway.open(PAPER_ID)) as { document: { contentKey: string } }).document
      .contentKey

    const alternateRelative = `Research/Papers/${PAPER_ID}/alternate.pdf`
    const alternatePath = path.join(vault, alternateRelative)
    writeFileSync(alternatePath, makePdf('v3'))
    writeFileSync(
      note,
      renderNote({
        id: PAPER_ID,
        title: 'D04 Document Chain',
        authors: ['Ada Lovelace'],
        pdfPath: alternateRelative,
      }),
      'utf8',
    )
    await expect(gateway.openPage(PAPER_ID, 1, key1)).rejects.toMatchObject({
      code: 'ERR_DOCUMENT_CHANGED',
    })
    const key3 = ((await gateway.open(PAPER_ID)) as { document: { contentKey: string } }).document
      .contentKey
    expect(key3).not.toBe(key1)
    await expect(gateway.openPage(PAPER_ID, 1, key3)).resolves.toMatchObject({
      page: { page: 1 },
    })

    const duplicateDir = path.join(vault, 'Research', 'Papers', `${PAPER_ID}-duplicate`)
    mkdirSync(duplicateDir, { recursive: true })
    const duplicateNote = path.join(duplicateDir, 'duplicate.md')
    writeFileSync(
      duplicateNote,
      renderNote({
        id: PAPER_ID,
        title: 'Duplicate id',
        authors: ['Other'],
        pdfPath: `Research/Papers/${PAPER_ID}/alternate.pdf`,
      }),
      'utf8',
    )
    await expect(gateway.openPage(PAPER_ID, 1, key3)).rejects.toMatchObject({
      code: 'ERR_DOCUMENT_CHANGED',
    })
    await expect(gateway.pdfChunk(PAPER_ID, 0, 64)).rejects.toMatchObject({
      code: expect.stringMatching(/^ERR_(DUPLICATE|VALIDATION)$/),
    })
    unlinkSync(duplicateNote)

    unlinkSync(alternatePath)
    unlinkSync(pdf)
    await expect(gateway.openPage(PAPER_ID, 1, key3)).rejects.toMatchObject({
      code: 'ERR_DOCUMENT_CHANGED',
    })
    await expect(gateway.open(PAPER_ID)).rejects.toMatchObject({ code: 'ERR_FILE_MISSING' })
  })

  it('exposes the expectedDocumentKey protocol and maps failures through RPC while accepting old requests', async () => {
    writePaper('v1')
    const { rpc, signal } = makeGateway()
    const opened = await rpc('paper.open', { id: PAPER_ID }, signal)
    expect(opened.ok).toBe(true)
    if (!opened.ok) return
    const key1 = (opened.value as { document: { contentKey: string } }).document.contentKey

    const page = await rpc(
      'paper.page',
      { id: PAPER_ID, page: 1, expectedDocumentKey: key1 },
      signal,
    )
    expect(page.ok).toBe(true)
    if (page.ok) {
      expect((page.value as { document: { contentKey: string } }).document.contentKey).toBe(key1)
    }
    const chunk = await rpc(
      'paper.pdfChunk',
      { id: PAPER_ID, offset: 0, length: 64, expectedDocumentKey: key1 },
      signal,
    )
    expect(chunk.ok).toBe(true)
    if (chunk.ok) expect((chunk.value as { documentKey: string }).documentKey).toBe(key1)
    const oldChunk = await rpc('paper.pdfChunk', { id: PAPER_ID, offset: 0, length: 64 }, signal)
    expect(oldChunk.ok).toBe(true)
    if (oldChunk.ok)
      expect((oldChunk.value as { documentKey?: string }).documentKey).toBeUndefined()
    const hits = await rpc(
      'paper.search',
      { id: PAPER_ID, query: 'needle', expectedDocumentKey: key1 },
      signal,
    )
    expect(hits.ok).toBe(true)
    if (hits.ok) {
      expect(
        (hits.value as Array<{ documentKey?: string }>).every((hit) => hit.documentKey === key1),
      ).toBe(true)
    }
    const invalid = await rpc(
      'paper.page',
      { id: PAPER_ID, page: 1, expectedDocumentKey: '' },
      signal,
    )
    expect(invalid).toMatchObject({ ok: false, error: { code: 'ERR_VALIDATION' } })
    const draft = await rpc('summary.draft', { id: PAPER_ID, expectedDocumentKey: key1 }, signal)
    expect(draft.ok).toBe(true)
    if (!draft.ok) return
    const draftValue = draft.value as {
      draftId: string
      writeIntent?: {
        vaultRoot: string
        paperId: string
        documentKey: string
        sourceFingerprint: string
        baseSignature: string
      }
    }
    const draftId = draftValue.draftId
    const draftIntent = draftValue.writeIntent

    writeFileSync(pdfFilePath(vault, PAPER_ID), makePdf('v2'))
    const afterReplace = readFileSync(noteFilePath(vault, PAPER_ID), 'utf8')
    const stalePage = await rpc(
      'paper.page',
      { id: PAPER_ID, page: 1, expectedDocumentKey: key1 },
      signal,
    )
    expect(stalePage).toMatchObject({
      ok: false,
      error: { code: 'ERR_DOCUMENT_CHANGED', details: { hint: expect.any(String) } },
    })
    const staleChunk = await rpc(
      'paper.pdfChunk',
      { id: PAPER_ID, offset: 0, length: 64, expectedDocumentKey: key1 },
      signal,
    )
    expect(staleChunk).toMatchObject({ ok: false, error: { code: 'ERR_DOCUMENT_CHANGED' } })
    const staleProgress = await rpc(
      'paper.lastPage.set',
      { id: PAPER_ID, page: 2, expectedDocumentKey: key1 },
      signal,
    )
    expect(staleProgress).toMatchObject({ ok: false, error: { code: 'ERR_DOCUMENT_CHANGED' } })
    const staleSummary = await rpc(
      'summary.save',
      { id: PAPER_ID, markdown: 'stale via rpc', expectedDocumentKey: key1 },
      signal,
    )
    expect(staleSummary).toMatchObject({
      ok: false,
      error: {
        code: 'ERR_LEGACY_RPC_DISABLED',
        details: { hint: expect.stringContaining('summary.saveEdit') },
      },
    })
    const legacyGenerate = await rpc(
      'summary.generate',
      { id: PAPER_ID, expectedDocumentKey: key1 },
      signal,
    )
    expect(legacyGenerate).toMatchObject({
      ok: false,
      error: {
        code: 'ERR_LEGACY_RPC_DISABLED',
        details: { hint: expect.stringContaining('summary.commitDraft') },
      },
    })
    for (const [method, payload] of [
      ['paper.search', { id: PAPER_ID, query: 'v2', expectedDocumentKey: key1 }],
      ['context.prepare', { id: PAPER_ID, expectedDocumentKey: key1 }],
      ['highlight.list', { id: PAPER_ID, expectedDocumentKey: key1 }],
      ['highlight.add', { id: PAPER_ID, quote: 'stale', page: 1, expectedDocumentKey: key1 }],
      ['highlight.remove', { id: PAPER_ID, highlightId: 'hl-01', expectedDocumentKey: key1 }],
      ['summary.draft', { id: PAPER_ID, expectedDocumentKey: key1 }],
      [
        'summary.commitDraft',
        {
          id: PAPER_ID,
          draftId,
          override: true,
          expectedDocumentKey: key1,
          ...(draftIntent === undefined
            ? {}
            : { writeIntent: draftIntent, baseSignature: draftIntent.baseSignature }),
        },
      ],
      [
        'summary.saveEdit',
        {
          id: PAPER_ID,
          markdown: 'stale edit',
          baseSignature: draftIntent?.baseSignature ?? 'old',
          override: true,
          expectedDocumentKey: key1,
          ...(draftIntent === undefined ? {} : { writeIntent: draftIntent }),
        },
      ],
      [
        'aiExcerpt.save',
        {
          id: PAPER_ID,
          question: 'stale',
          answer: 'stale',
          mode: 'explain',
          savedAt: '2026-12-25T00:00:00.000Z',
          expectedDocumentKey: key1,
        },
      ],
    ] as const) {
      expect(await rpc(method, payload as Record<string, unknown>, signal)).toMatchObject({
        ok: false,
        error: { code: 'ERR_DOCUMENT_CHANGED' },
      })
    }
    const staleChat = await rpc(
      'chat.start',
      {
        id: PAPER_ID,
        question: 'stale rpc question',
        mode: 'explain',
        expectedDocumentKey: key1,
      },
      signal,
    )
    expect(staleChat).toMatchObject({ ok: false, error: { code: 'ERR_DOCUMENT_CHANGED' } })
    expect(readFileSync(noteFilePath(vault, PAPER_ID), 'utf8')).toBe(afterReplace)

    const oldPage = await rpc('paper.page', { id: PAPER_ID, page: 1 }, signal)
    expect(oldPage.ok).toBe(true)
    if (oldPage.ok) {
      expect((oldPage.value as { document: { contentKey: string } }).document.contentKey).not.toBe(
        key1,
      )
    }
    const oldProgress = await rpc('paper.lastPage.set', { id: PAPER_ID, page: 2 }, signal)
    expect(oldProgress).toMatchObject({
      ok: false,
      error: { code: 'ERR_WRITE_CONFLICT' },
    })
  })
})
