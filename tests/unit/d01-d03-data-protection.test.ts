import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveHostConfig } from '../../src/host/config'
import { createGateway } from '../../src/host/index'
import { createRpcHandler } from '../../src/host/rpc'
import { noteFilePath } from '../../src/host/vault/config'
import { renderNote } from '../../src/host/vault/note'
import { patchFrontmatterContent } from '../../src/host/vault/properties'
import { writeStoredSummary } from '../../src/host/vault/summary'
import type { ParsedPage, ParsedPaper } from '../../src/shared/documents'
import type { SummaryWriteResult } from '../../src/shared/vault'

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
        averageCharsPerPage: 30,
        reasons: [],
      },
    }
  }
  return {
    PARSER_VERSION: 'd01-d03-test-parser',
    parsePdf: async (bytes: Uint8Array): Promise<ParsedPaper> =>
      buildParsed(Buffer.from(bytes).toString('utf8')),
  }
})

const PAPER_ID = 'd01-paper'
const AI_MARKER = 'D01 AI 草稿摘要结论'
let root: string

function makePdf(version: string): Buffer {
  return Buffer.from(`${version} page one content\f${version} page two content`, 'utf8')
}

function writePaper(
  vaultRoot: string,
  options: { version?: string; status?: string; lastPage?: number; tags?: string[] } = {},
) {
  const version = options.version ?? 'v1'
  const note = noteFilePath(vaultRoot, PAPER_ID)
  const pdfRelative = `Research/Papers/${PAPER_ID}/${PAPER_ID}.pdf`
  mkdirSync(path.dirname(note), { recursive: true })
  let content = renderNote({
    id: PAPER_ID,
    title: 'D01 D03 Protection Fixture',
    authors: ['Ada Lovelace'],
    tags: options.tags ?? ['orig'],
    pdfPath: pdfRelative,
  })
  content = patchFrontmatterContent(content, {
    ...(options.status === undefined ? {} : { status: options.status }),
    ...(options.lastPage === undefined ? {} : { last_page: options.lastPage }),
  })
  writeFileSync(note, content, 'utf8')
  const pdf = path.join(vaultRoot, pdfRelative)
  mkdirSync(path.dirname(pdf), { recursive: true })
  writeFileSync(pdf, makePdf(version))
  return { note, pdf }
}

function makeGateway(vaultRoot: string) {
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
            const version = userText.includes('v2 page one') ? 'v2' : 'v1'
            const summaryMode =
              typeof options.system === 'string' && options.system.includes('只输出一个 JSON 对象')
            const text = summaryMode
              ? JSON.stringify({
                  tldr: {
                    text: AI_MARKER,
                    evidence: [{ quote: `${version} page one`, page: 1 }],
                  },
                  problem: { text: '论文未明确说明', evidence: [] },
                  method: { text: '论文未明确说明', evidence: [] },
                  experiment: { text: '论文未明确说明', evidence: [] },
                  contribution: { text: '论文未明确说明', evidence: [] },
                  limitation: { text: '论文未明确说明', evidence: [] },
                })
              : 'D01 chat answer'
            return (async function* () {
              yield { type: 'text-delta', text }
              yield { type: 'finish', reason: { kind: 'stop' } }
            })()
          },
        }
      },
      inject() {},
    },
    resolveHostConfig({ dataRoot: path.join(root, 'data'), vaultPath: vaultRoot }),
  )
  const signal = new AbortController().signal
  const rpc = createRpcHandler({
    version: 'test',
    dataRoot: path.join(root, 'data'),
    model: 'deepseek-flash',
    library: gateway,
    vault: gateway.vault,
    workspace: gateway.workspace,
  })
  return { gateway, rpc, signal, requests }
}

function expectSaved(result: SummaryWriteResult | undefined) {
  expect(result?.status).toBe('saved')
  if (result?.status !== 'saved') throw new Error('expected saved summary')
  return result.summary
}

function expectConflict(result: SummaryWriteResult | undefined) {
  expect(result?.status).toBe('conflict')
  if (result?.status !== 'conflict') throw new Error('expected summary conflict')
  return result.conflict
}

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'rd-d01-d03-'))
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

describe('D01 summary write-intent lifecycle', () => {
  it('binds manual override to the confirmed snapshot and re-conflicts after another external edit', async () => {
    const vault = path.join(root, 'vault-manual')
    const { note } = writePaper(vault)
    const { gateway } = makeGateway(vault)
    const key = ((await gateway.open(PAPER_ID)) as { document: { contentKey: string } }).document
      .contentKey
    const initial = await gateway.getSummary(PAPER_ID, key)
    const base = initial.writeIntent
    expect(base).toMatchObject({ vaultRoot: vault, paperId: PAPER_ID, documentKey: key })
    expect(base?.baseSignature).toBe(initial.signature ?? '')
    const first = expectSaved(
      await gateway.saveSummaryEdit?.(
        PAPER_ID,
        '第一次摘要',
        base!.baseSignature,
        false,
        key,
        base,
      ),
    )
    expect(readFileSync(note, 'utf8')).toContain('第一次摘要')
    expect(first.writeIntent?.baseSignature).not.toBe(base!.baseSignature)

    writeStoredSummary(vault, PAPER_ID, '外部第一次改写', 'edited')
    const conflict1 = expectConflict(
      await gateway.saveSummaryEdit?.(
        PAPER_ID,
        '我的编辑',
        first.writeIntent!.baseSignature,
        false,
        key,
        first.writeIntent,
      ),
    )
    expect(conflict1.summaryChanged).toBe(true)
    expect(conflict1.sourceChanged).toBe(false)
    expect(conflict1.current.markdown).toBe('外部第一次改写')
    expect(conflict1.baseSignature).toBe(conflict1.writeIntent.baseSignature)
    expect(conflict1.writeIntent).toMatchObject({
      vaultRoot: vault,
      paperId: PAPER_ID,
      documentKey: key,
      baseSignature: conflict1.current.signature,
    })
    expect(readFileSync(note, 'utf8')).toContain('外部第一次改写')

    writeStoredSummary(vault, PAPER_ID, '外部第二次改写', 'edited')
    const staleToken = conflict1.writeIntent
    const conflict2 = expectConflict(
      await gateway.saveSummaryEdit?.(
        PAPER_ID,
        '我的编辑',
        staleToken.baseSignature,
        true,
        key,
        staleToken,
      ),
    )
    expect(conflict2.current.markdown).toBe('外部第二次改写')
    expect(conflict2.writeIntent.baseSignature).not.toBe(staleToken.baseSignature)
    expect(readFileSync(note, 'utf8')).toContain('外部第二次改写')
    expect(readFileSync(note, 'utf8')).not.toContain('我的编辑')

    await expect(
      gateway.saveSummaryEdit?.(PAPER_ID, '我的编辑', conflict2.baseSignature, true, key),
    ).rejects.toMatchObject({ code: 'ERR_VALIDATION' })
    const beforeForgedIntent = readFileSync(note, 'utf8')
    await expect(
      gateway.saveSummaryEdit?.(
        PAPER_ID,
        'NO_INTENT_MANUAL_BYPASS',
        conflict2.baseSignature,
        false,
        key,
      ),
    ).rejects.toMatchObject({ code: 'ERR_VALIDATION' })
    await expect(
      gateway.saveSummaryEdit?.(
        PAPER_ID,
        'CROSS_PAPER_TOKEN',
        conflict2.baseSignature,
        false,
        key,
        {
          ...conflict2.writeIntent,
          paperId: 'another-paper',
        },
      ),
    ).rejects.toMatchObject({ code: 'ERR_VALIDATION' })
    await expect(
      gateway.saveSummaryEdit?.(PAPER_ID, 'STALE_FORGED_BASELINE', 'stale-signature', false, key, {
        ...conflict2.writeIntent,
        baseSignature: 'stale-signature',
      }),
    ).resolves.toMatchObject({ status: 'conflict' })
    expect(readFileSync(note, 'utf8')).toBe(beforeForgedIntent)
    await expect(
      gateway.saveSummaryEdit?.(PAPER_ID, '我的编辑', conflict2.baseSignature, true, key, {
        ...conflict2.writeIntent,
        vaultRoot: path.join(vault, 'other-vault'),
      }),
    ).rejects.toMatchObject({ code: 'ERR_DOCUMENT_CHANGED' })
    expect(readFileSync(note, 'utf8')).toContain('外部第二次改写')

    const saved = expectSaved(
      await gateway.saveSummaryEdit?.(
        PAPER_ID,
        '我的编辑',
        conflict2.writeIntent.baseSignature,
        true,
        key,
        conflict2.writeIntent,
      ),
    )
    expect(readFileSync(note, 'utf8')).toContain('我的编辑')
    expect(saved.writeIntent?.baseSignature).toBe(saved.signature)
  })

  it('binds AI draft overrides to the confirmed baseline and refuses source-changed or vault-changed drafts', async () => {
    const vault = path.join(root, 'vault-ai')
    const { note, pdf } = writePaper(vault)
    const { gateway } = makeGateway(vault)
    const key1 = ((await gateway.open(PAPER_ID)) as { document: { contentKey: string } }).document
      .contentKey

    const draft = await gateway.generateSummaryDraft?.(PAPER_ID, key1)
    expect(draft?.writeIntent).toMatchObject({
      vaultRoot: vault,
      paperId: PAPER_ID,
      documentKey: key1,
    })
    const first = expectSaved(
      await gateway.commitSummaryDraft?.(PAPER_ID, draft!.draftId, false, key1, draft!.writeIntent),
    )
    expect(readFileSync(note, 'utf8')).toContain(AI_MARKER)
    expect(first.writeIntent?.baseSignature).toBe(first.signature)
    await expect(
      gateway.commitSummaryDraft?.(PAPER_ID, draft!.draftId, false, key1, draft!.writeIntent),
    ).rejects.toMatchObject({ code: 'ERR_NOT_FOUND' })

    const draft2 = await gateway.generateSummaryDraft?.(PAPER_ID, key1)
    expect(draft2).toBeDefined()
    writeStoredSummary(vault, PAPER_ID, '外部草稿冲突一', 'edited')
    const conflict1 = expectConflict(
      await gateway.commitSummaryDraft?.(
        PAPER_ID,
        draft2!.draftId,
        false,
        key1,
        draft2!.writeIntent,
      ),
    )
    expect(conflict1).toMatchObject({ summaryChanged: true, sourceChanged: false })
    expect(conflict1.current.markdown).toBe('外部草稿冲突一')
    expect(conflict1.writeIntent.baseSignature).toBe(conflict1.current.signature)
    expect(readFileSync(note, 'utf8')).toContain('外部草稿冲突一')

    writeStoredSummary(vault, PAPER_ID, '外部草稿冲突二', 'edited')
    const stale = conflict1.writeIntent
    const conflict2 = expectConflict(
      await gateway.commitSummaryDraft?.(PAPER_ID, draft2!.draftId, true, key1, stale),
    )
    expect(conflict2.current.markdown).toBe('外部草稿冲突二')
    expect(conflict2.writeIntent.baseSignature).not.toBe(stale.baseSignature)
    expect(readFileSync(note, 'utf8')).toContain('外部草稿冲突二')
    await expect(
      gateway.commitSummaryDraft?.(PAPER_ID, draft2!.draftId, true, key1),
    ).rejects.toMatchObject({ code: 'ERR_VALIDATION' })
    expect(readFileSync(note, 'utf8')).toContain('外部草稿冲突二')
    const saved = expectSaved(
      await gateway.commitSummaryDraft?.(
        PAPER_ID,
        draft2!.draftId,
        true,
        key1,
        conflict2.writeIntent,
      ),
    )
    expect(readFileSync(note, 'utf8')).toContain(AI_MARKER)
    expect(saved.writeIntent?.baseSignature).toBe(saved.signature)

    const draftOldDoc = await gateway.generateSummaryDraft?.(PAPER_ID, key1)
    expect(draftOldDoc?.writeIntent?.documentKey).toBe(key1)
    writeFileSync(pdf, makePdf('v2'))
    const key2 = ((await gateway.open(PAPER_ID)) as { document: { contentKey: string } }).document
      .contentKey
    expect(key2).not.toBe(key1)
    const before = readFileSync(note, 'utf8')
    await expect(
      gateway.commitSummaryDraft?.(
        PAPER_ID,
        draftOldDoc!.draftId,
        true,
        key2,
        draftOldDoc!.writeIntent,
      ),
    ).rejects.toMatchObject({ code: 'ERR_DOCUMENT_CHANGED' })
    expect(readFileSync(note, 'utf8')).toBe(before)

    const secondVault = path.join(root, 'vault-second')
    writePaper(secondVault, { version: 'v1' })
    const draftInFirst = await gateway.generateSummaryDraft?.(PAPER_ID, key2)
    expect(draftInFirst?.writeIntent?.vaultRoot).toBe(vault)
    await gateway.vault.set(secondVault)
    await expect(
      gateway.commitSummaryDraft?.(
        PAPER_ID,
        draftInFirst!.draftId,
        false,
        key2,
        draftInFirst!.writeIntent,
      ),
    ).rejects.toMatchObject({ code: 'ERR_DOCUMENT_CHANGED' })
    expect(readFileSync(note, 'utf8')).toBe(before)
  })
})

describe('D03 field baselines and legacy write seal', () => {
  it('refuses baseline-less status and progress writes even after reads or fresh queries', async () => {
    const vault = path.join(root, 'vault-no-baseline')
    const { note } = writePaper(vault, { status: '在读', lastPage: 2, tags: ['orig'] })
    const { gateway, rpc, signal } = makeGateway(vault)
    const before = readFileSync(note, 'utf8')
    const missingDelta = await rpc(
      'paper.properties.update',
      { id: PAPER_ID, delta: [{ op: 'set-status', status: '已读' }] },
      signal,
    )
    expect(missingDelta).toMatchObject({ ok: false, error: { code: 'ERR_VALIDATION' } })
    expect(() =>
      gateway.workspace.updateProperties({
        id: PAPER_ID,
        delta: [{ op: 'set-status', status: '已读' }] as never,
      }),
    ).toThrow(/缺少/)
    expect(() => gateway.workspace.recordReadingPosition(PAPER_ID, 3, {})).toThrow(/缺少/)
    gateway.workspace.query({ fresh: true })
    expect(() => gateway.workspace.recordReadingPosition(PAPER_ID, 3, {})).toThrow(/缺少/)
    expect(() =>
      gateway.workspace.updateProperties({
        id: PAPER_ID,
        delta: [{ op: 'set-status', status: '已读' }] as never,
      }),
    ).toThrow(/缺少/)
    expect(readFileSync(note, 'utf8')).toBe(before)

    // Only the caller's explicit baseline authorizes the write.
    const observed = gateway.workspace.updateProperties({
      id: PAPER_ID,
      delta: [
        {
          op: 'set-status',
          status: '已读',
          expectedStatus: '在读',
          expectedLastPage: 2,
        },
      ],
    })
    expect(observed.status).toBe('saved')
    expect(observed.detail).toMatchObject({ status: '已读', lastPage: 2, tags: ['orig'] })
  })

  it('rejects a stale library quick-status/reset baseline after another client fresh-query refreshes the shared workspace', async () => {
    const vault = path.join(root, 'vault-fresh-query')
    const { note } = writePaper(vault, { status: '在读', lastPage: 2, tags: ['orig'] })
    const { gateway } = makeGateway(vault)
    // Client A loads its row/detail baseline: 在读 / page 2.
    expect(gateway.workspace.detail(PAPER_ID).status).toBe('在读')
    const external = patchFrontmatterContent(readFileSync(note, 'utf8'), {
      status: '已读',
      last_page: 2,
      tags: ['orig', 'external'],
    })
    writeFileSync(note, external, 'utf8')
    // Client B does a normal fresh query in the same Host workspace.
    const fresh = gateway.workspace.query({ fresh: true })
    expect(fresh.items.find((paper) => paper.id === PAPER_ID)).toMatchObject({
      status: '已读',
      lastPage: 2,
    })

    const staleQuick = gateway.workspace.updateProperties({
      id: PAPER_ID,
      delta: [
        {
          op: 'set-status',
          status: '在读',
          expectedStatus: '在读',
          expectedLastPage: 2,
        },
      ],
    })
    expect(staleQuick).toMatchObject({
      status: 'conflict',
      conflicts: [
        {
          current: '已读',
          draft: '在读',
          reason: 'baseline-mismatch',
          currentLastPage: 2,
        },
      ],
    })
    expect(readFileSync(note, 'utf8')).toBe(external)

    const staleReset = gateway.workspace.updateProperties({
      id: PAPER_ID,
      delta: [
        {
          op: 'set-status',
          status: '待读',
          resetLastPage: true,
          expectedStatus: '在读',
          expectedLastPage: 2,
        },
      ],
    })
    expect(staleReset).toMatchObject({
      status: 'conflict',
      conflicts: [{ reason: 'baseline-mismatch', current: '已读', draft: '待读' }],
    })
    expect(readFileSync(note, 'utf8')).toBe(external)

    const staleBatchMarkRead = gateway.workspace.updateProperties({
      id: PAPER_ID,
      delta: [
        {
          op: 'set-status',
          status: '已读',
          expectedStatus: '在读',
          expectedLastPage: 2,
        },
      ],
    })
    expect(staleBatchMarkRead.status).toBe('conflict')
    expect(readFileSync(note, 'utf8')).toBe(external)

    // A tag-only edit does not need a status baseline and preserves the external state.
    const tagOnly = gateway.workspace.updateProperties({
      id: PAPER_ID,
      delta: [{ op: 'add-tag', value: 'library-tag' }],
    })
    expect(tagOnly).toMatchObject({
      status: 'saved',
      detail: { status: '已读', lastPage: 2, tags: ['orig', 'external', 'library-tag'] },
    })
    expect(readFileSync(note, 'utf8')).toContain('external')
    expect(readFileSync(note, 'utf8')).toContain('library-tag')
    expect(readFileSync(note, 'utf8')).toMatch(/^status: 已读$/m)
  })

  it('keeps external tags/status/page, reports delta conflicts, and only clears the page after a matching confirmation', async () => {
    const vault = path.join(root, 'vault-delta')
    const { note } = writePaper(vault, { status: '在读', lastPage: 2, tags: ['orig'] })
    const { gateway, rpc, signal } = makeGateway(vault)
    const detail = gateway.workspace.detail(PAPER_ID)
    expect(detail).toMatchObject({ status: '在读', lastPage: 2, tags: ['orig'] })
    const external = patchFrontmatterContent(readFileSync(note, 'utf8'), {
      status: '已读',
      last_page: 4,
      tags: ['orig', 'external'],
    })
    writeFileSync(note, external, 'utf8')

    const domainConflict = gateway.workspace.updateProperties({
      id: PAPER_ID,
      delta: [
        {
          op: 'set-status',
          status: '待读',
          resetLastPage: true,
          expectedStatus: '在读',
          expectedLastPage: 2,
        },
      ],
    })
    expect(domainConflict.status).toBe('conflict')
    expect(domainConflict.conflicts?.[0]).toMatchObject({
      current: '已读',
      draft: '待读',
      reason: 'baseline-mismatch',
      currentLastPage: 4,
      draftLastPage: null,
    })
    expect(readFileSync(note, 'utf8')).toBe(external)

    const rpcConflict = await rpc(
      'paper.properties.update',
      {
        id: PAPER_ID,
        delta: [{ op: 'set-status', status: '已读', expectedStatus: '在读', expectedLastPage: 2 }],
      },
      signal,
    )
    expect(rpcConflict).toMatchObject({
      ok: true,
      value: { status: 'conflict', conflicts: [{ reason: 'baseline-mismatch', current: '已读' }] },
    })
    expect(readFileSync(note, 'utf8')).toBe(external)

    const tagOnly = await rpc(
      'paper.properties.update',
      { id: PAPER_ID, delta: [{ op: 'add-tag', value: 'reader-tag' }] },
      signal,
    )
    expect(tagOnly).toMatchObject({
      ok: true,
      value: {
        status: 'saved',
        detail: { status: '已读', lastPage: 4, tags: ['orig', 'external', 'reader-tag'] },
      },
    })

    const reset = await rpc(
      'paper.properties.update',
      {
        id: PAPER_ID,
        delta: [
          {
            op: 'set-status',
            status: '待读',
            resetLastPage: true,
            expectedStatus: '已读',
            expectedLastPage: 4,
          },
        ],
      },
      signal,
    )
    expect(reset).toMatchObject({
      ok: true,
      value: {
        status: 'saved',
        detail: { status: '待读', tags: ['orig', 'external', 'reader-tag'] },
      },
    })
    expect(
      reset.ok && (reset.value as { detail?: { lastPage?: number } }).detail?.lastPage,
    ).toBeUndefined()
    expect(readFileSync(note, 'utf8')).toContain('tags:\n  - orig\n  - external\n  - reader-tag')
  })

  it('rejects stale progress baselines and seals note.meta.set without changing the note', async () => {
    const vault = path.join(root, 'vault-progress')
    const { note } = writePaper(vault, { status: '在读', lastPage: 2, tags: ['orig'] })
    const { gateway, rpc, signal } = makeGateway(vault)
    const key = ((await gateway.open(PAPER_ID)) as { document: { contentKey: string } }).document
      .contentKey
    await gateway.getNoteMeta(PAPER_ID)
    const external = patchFrontmatterContent(readFileSync(note, 'utf8'), {
      status: '已读',
      last_page: 2,
      tags: ['orig', 'external'],
    })
    writeFileSync(note, external, 'utf8')

    await expect(gateway.setLastPage(PAPER_ID, 3, key)).rejects.toMatchObject({
      code: 'ERR_WRITE_CONFLICT',
    })
    expect(readFileSync(note, 'utf8')).toBe(external)
    await expect(
      gateway.setLastPage(PAPER_ID, 3, key, {
        expectedStatus: '在读',
        expectedLastPage: 2,
        hasExpectedLastPage: true,
      }),
    ).rejects.toMatchObject({ code: 'ERR_WRITE_CONFLICT' })
    expect(readFileSync(note, 'utf8')).toBe(external)

    const staleRpc = await rpc(
      'paper.lastPage.set',
      {
        id: PAPER_ID,
        page: 3,
        expectedDocumentKey: key,
        expectedStatus: '在读',
        expectedLastPage: 2,
      },
      signal,
    )
    expect(staleRpc).toMatchObject({ ok: false, error: { code: 'ERR_WRITE_CONFLICT' } })
    expect(readFileSync(note, 'utf8')).toBe(external)

    const saved = await rpc(
      'paper.lastPage.set',
      {
        id: PAPER_ID,
        page: 3,
        expectedDocumentKey: key,
        expectedStatus: '已读',
        expectedLastPage: 2,
      },
      signal,
    )
    expect(saved).toMatchObject({
      ok: true,
      value: {
        status: 'saved',
        page: 3,
        detail: { id: PAPER_ID, status: '已读', lastPage: 3 },
      },
    })
    expect(readFileSync(note, 'utf8')).toMatch(/^status: 已读$/m)
    expect(readFileSync(note, 'utf8')).toMatch(/^last_page: 3$/m)
    expect(readFileSync(note, 'utf8')).toContain('external')

    const legacyMeta = await rpc(
      'note.meta.set',
      { id: PAPER_ID, tags: ['hijack'], status: '待读' },
      signal,
    )
    expect(legacyMeta).toMatchObject({
      ok: false,
      error: { code: 'ERR_LEGACY_RPC_DISABLED' },
    })
    expect(readFileSync(note, 'utf8')).toMatch(/^status: 已读$/m)
    expect(readFileSync(note, 'utf8')).toContain('external')
    expect(readFileSync(note, 'utf8')).not.toContain('hijack')
  })

  it('seals legacy summary.save and summary.generate RPCs without overwriting an existing summary while the write-intent chain still saves', async () => {
    const vault = path.join(root, 'vault-legacy-summary')
    const { note } = writePaper(vault)
    const { gateway, rpc, signal, requests } = makeGateway(vault)
    const key = ((await gateway.open(PAPER_ID)) as { document: { contentKey: string } }).document
      .contentKey

    const draft = await rpc('summary.draft', { id: PAPER_ID, expectedDocumentKey: key }, signal)
    expect(draft.ok).toBe(true)
    if (!draft.ok) return
    const draftValue = draft.value as {
      draftId: string
      writeIntent: {
        vaultRoot: string
        paperId: string
        documentKey: string
        sourceFingerprint: string
        baseSignature: string
      }
    }
    const committed = await rpc(
      'summary.commitDraft',
      {
        id: PAPER_ID,
        draftId: draftValue.draftId,
        override: false,
        expectedDocumentKey: key,
        writeIntent: draftValue.writeIntent,
        baseSignature: draftValue.writeIntent.baseSignature,
      },
      signal,
    )
    expect(committed).toMatchObject({ ok: true, value: { status: 'saved' } })
    const afterNewChain = readFileSync(note, 'utf8')
    expect(afterNewChain).toContain(AI_MARKER)
    const llmCalls = requests.length

    const legacySave = await rpc(
      'summary.save',
      { id: PAPER_ID, markdown: 'LEGACY_SAVE_BYPASS', expectedDocumentKey: key },
      signal,
    )
    expect(legacySave).toMatchObject({
      ok: false,
      error: {
        code: 'ERR_LEGACY_RPC_DISABLED',
        message: expect.stringContaining('summary.save'),
        details: { hint: expect.stringContaining('summary.saveEdit') },
      },
    })
    const legacyGenerate = await rpc(
      'summary.generate',
      { id: PAPER_ID, expectedDocumentKey: key },
      signal,
    )
    expect(legacyGenerate).toMatchObject({
      ok: false,
      error: {
        code: 'ERR_LEGACY_RPC_DISABLED',
        message: expect.stringContaining('summary.generate'),
        details: { hint: expect.stringContaining('summary.commitDraft') },
      },
    })
    expect(requests.length).toBe(llmCalls)
    expect(readFileSync(note, 'utf8')).toBe(afterNewChain)
    expect(readFileSync(note, 'utf8')).not.toContain('LEGACY_SAVE_BYPASS')

    const stored = await rpc('summary.get', { id: PAPER_ID, expectedDocumentKey: key }, signal)
    expect(stored).toMatchObject({
      ok: true,
      value: {
        markdown: expect.stringContaining(AI_MARKER),
        writeIntent: { vaultRoot: vault, paperId: PAPER_ID, documentKey: key },
      },
    })
  })
})
