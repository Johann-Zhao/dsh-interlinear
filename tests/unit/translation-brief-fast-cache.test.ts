import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LlmTextPort } from '../../src/host/llm/port'
import { loadCachedPaperBrief, preparePaperBrief } from '../../src/host/translate/brief'
import { noteFilePath, pdfFilePath } from '../../src/host/vault/config'
import { renderNote } from '../../src/host/vault/note'
import { createVaultReader, type VaultReader } from '../../src/host/vault/reader'
import type { ParsedPage, ParsedPaper } from '../../src/shared/documents'

vi.mock('../../src/host/ingest/parse', () => {
  const build = (raw: string): ParsedPaper => {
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
    parsePdf: async (bytes: Uint8Array): Promise<ParsedPaper> =>
      build(Buffer.from(bytes).toString('utf8')),
  }
})

const ID = 't07-brief-fast'
const TITLE = 'T07 Brief Fast'
const MODEL = 'tm-fast'
const OLD_SOURCE =
  'Fast-RUA learns a robot policy from simulated rollouts. Fault diagnosis uses remaining useful life.'
const NEW_SOURCE =
  'OMEGA learns a robot policy from simulated rollouts. Fault diagnosis uses remaining useful life.'
const BRIEF = JSON.stringify({
  domain: '机器人学习',
  focus: 'policy 指动作策略。',
  terms: [
    { source: 'Fast-RUA', policy: 'keep' },
    { source: 'robot policy', target: '机器人策略', policy: 'strict' },
    { source: 'fault diagnosis', target: '故障诊断', policy: 'preferred' },
  ],
})
const NEW_BRIEF = JSON.stringify({
  domain: '新内容领域',
  focus: 'OMEGA 指新内容标记。',
  terms: [{ source: 'OMEGA', target: '欧米茄', policy: 'strict' }],
})

const roots: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function seed(): { root: string; vault: string; pdf: string } {
  const root = mkdtempSync(path.join(os.tmpdir(), 'rd-t07-brief-fast-'))
  roots.push(root)
  const vault = path.join(root, 'vault')
  createVaultReader(vault)
  const pdf = pdfFilePath(vault, ID)
  mkdirSync(path.dirname(pdf), { recursive: true })
  writeFileSync(pdf, OLD_SOURCE, 'utf8')
  const note = noteFilePath(vault, ID)
  mkdirSync(path.dirname(note), { recursive: true })
  writeFileSync(note, renderNote({ id: ID, title: TITLE, authors: ['Ada'] }), 'utf8')
  return { root, vault, pdf }
}

function briefDir(vault: string): string {
  return path.join(
    vault,
    'Research',
    '.research-desk',
    'translations',
    'paper-quality-v1',
    'briefs',
  )
}

function briefFile(vault: string): string {
  const files = readdirSync(briefDir(vault)).filter((name) => name.endsWith('.json'))
  const first = files[0]
  if (first === undefined) throw new Error('expected a cached brief')
  return path.join(briefDir(vault), first)
}

function countingReader(base: VaultReader): {
  reader: VaultReader
  counts: { reads: number; identifies: number }
} {
  const counts = { reads: 0, identifies: 0 }
  const reader: VaultReader = {
    ...base,
    async readText(id) {
      counts.reads += 1
      if (base.readText === undefined) throw new Error('missing readText')
      return await base.readText(id)
    },
    async identify(id) {
      counts.identifies += 1
      if (base.identify === undefined) throw new Error('missing identify')
      return await base.identify(id)
    },
  }
  return { reader, counts }
}

async function warm(): Promise<{ vault: string; pdf: string; modelCalls: () => number }> {
  const { vault, pdf } = seed()
  let calls = 0
  const llm: LlmTextPort = {
    async complete() {
      calls += 1
      return BRIEF
    },
  }
  const prepared = await preparePaperBrief(vault, { id: ID, title: TITLE }, { llm, model: MODEL })
  expect(prepared?.domain).toBe('机器人学习')
  expect(calls).toBe(1)
  return { vault, pdf, modelCalls: () => calls }
}

describe('T07 brief fast cache hit without full-text reread', () => {
  it('loads and prepares a fresh content-bound brief with zero readText/identify/model work', async () => {
    const { vault, modelCalls } = await warm()
    const base = createVaultReader(vault)
    const document = await base.identify?.(ID)
    if (document === undefined) throw new Error('expected document identity')
    expect(document.contentKey.length).toBeGreaterThan(0)
    const { reader, counts } = countingReader(base)

    const loaded = await loadCachedPaperBrief(
      vault,
      { id: ID, title: TITLE },
      { model: MODEL, reader, document, expectedContentKey: document.contentKey },
    )
    expect(loaded?.domain).toBe('机器人学习')
    expect(loaded?.terms.map((term) => term.source)).toEqual([
      'Fast-RUA',
      'robot policy',
      'fault diagnosis',
    ])
    expect(counts).toEqual({ reads: 0, identifies: 0 })

    let failedModelCalls = 0
    const preparedAgain = await preparePaperBrief(
      vault,
      { id: ID, title: TITLE },
      {
        llm: {
          async complete() {
            failedModelCalls += 1
            throw new Error('model must not be called on a fast cache hit')
          },
        },
        model: MODEL,
        reader,
        document,
        expectedContentKey: document.contentKey,
      },
    )
    expect(preparedAgain?.domain).toBe('机器人学习')
    expect(counts).toEqual({ reads: 0, identifies: 0 })
    expect(failedModelCalls).toBe(0)
    expect(modelCalls()).toBe(1)
  })

  it('falls back to full text verification when the title changes, and rejects the stale source hash', async () => {
    const { vault } = await warm()
    const base = createVaultReader(vault)
    const document = await base.identify?.(ID)
    if (document === undefined) throw new Error('expected document identity')
    const { reader, counts } = countingReader(base)

    const changed = await loadCachedPaperBrief(
      vault,
      { id: ID, title: 'Changed Title' },
      { model: MODEL, reader, document, expectedContentKey: document.contentKey },
    )
    expect(changed).toBeUndefined()
    // Fast path refused the stale title hash and fell back to verifying the
    // full-text sourceHash; it still did not re-identify the PDF.
    expect(counts.reads).toBe(1)
    expect(counts.identifies).toBe(0)
  })

  it('requires a new content identity and rebuilds the brief after the PDF bytes change', async () => {
    const { vault, pdf } = await warm()
    const oldBase = createVaultReader(vault)
    const oldDocument = await oldBase.identify?.(ID)
    if (oldDocument === undefined) throw new Error('expected old document identity')
    writeFileSync(pdf, NEW_SOURCE, 'utf8')
    const newBase = createVaultReader(vault)
    const newDocument = await newBase.identify?.(ID)
    if (newDocument === undefined) throw new Error('expected new document identity')
    expect(newDocument.contentKey).not.toBe(oldDocument.contentKey)
    const { reader, counts } = countingReader(newBase)
    expect(
      await loadCachedPaperBrief(
        vault,
        { id: ID, title: TITLE },
        { model: MODEL, reader, document: newDocument, expectedContentKey: newDocument.contentKey },
      ),
    ).toBeUndefined()
    expect(counts.reads).toBe(0)

    let resetCalls = 0
    const rebuilt = await preparePaperBrief(
      vault,
      { id: ID, title: TITLE },
      {
        llm: {
          async complete() {
            resetCalls += 1
            return NEW_BRIEF
          },
        },
        model: MODEL,
        reader,
        document: newDocument,
        expectedContentKey: newDocument.contentKey,
      },
    )
    expect(rebuilt?.domain).toBe('新内容领域')
    expect(resetCalls).toBe(1)
    expect(counts.reads).toBe(1)
    expect(readdirSync(briefDir(vault)).filter((name) => name.endsWith('.json'))).toHaveLength(2)
  })

  it('falls back for legacy records, rejects altered digest records, and invalidates on prompt/version/contentKey mismatch', async () => {
    const { vault } = await warm()
    const base = createVaultReader(vault)
    const document = await base.identify?.(ID)
    if (document === undefined) throw new Error('expected document identity')
    const { reader, counts } = countingReader(base)
    const file = briefFile(vault)
    const original = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    expect(typeof original.titleHash).toBe('string')
    expect(typeof original.briefDigest).toBe('string')

    // A new-format record with an altered brief no longer matches its digest:
    // both fast and full paths must refuse it.
    const tampered = {
      ...original,
      brief: { ...(original.brief as Record<string, unknown>), domain: '篡改领域' },
    }
    writeFileSync(file, JSON.stringify(tampered), 'utf8')
    expect(
      await loadCachedPaperBrief(
        vault,
        { id: ID, title: TITLE },
        { model: MODEL, reader, document, expectedContentKey: document.contentKey },
      ),
    ).toBeUndefined()
    expect(counts.reads).toBe(1)

    // Ill-formed digest binding is also rejected.
    writeFileSync(file, JSON.stringify({ ...original, briefDigest: 'not-a-digest' }), 'utf8')
    expect(
      await loadCachedPaperBrief(
        vault,
        { id: ID, title: TITLE },
        { model: MODEL, reader, document, expectedContentKey: document.contentKey },
      ),
    ).toBeUndefined()
    expect(counts.reads).toBe(2)

    // Old records without the new fields deliberately fall back to full text
    // validation and remain readable.
    const legacy = { ...original }
    delete legacy.titleHash
    delete legacy.briefDigest
    writeFileSync(file, JSON.stringify(legacy), 'utf8')
    const legacyLoaded = await loadCachedPaperBrief(
      vault,
      { id: ID, title: TITLE },
      { model: MODEL, reader, document, expectedContentKey: document.contentKey },
    )
    expect(legacyLoaded?.domain).toBe('机器人学习')
    expect(counts.reads).toBe(3)

    // Model change misses by its model-versioned filename without any read.
    expect(
      await loadCachedPaperBrief(
        vault,
        { id: ID, title: TITLE },
        { model: 'other-model', reader, document, expectedContentKey: document.contentKey },
      ),
    ).toBeUndefined()
    expect(counts.reads).toBe(3)

    // Prompt version / schema / contentKey mismatch is not trusted.
    for (const [field, value] of [
      ['promptVersion', 'old-prompt'],
      ['version', 0],
      ['contentKey', 'other-content'],
    ] as const) {
      writeFileSync(file, JSON.stringify({ ...original, [field]: value }), 'utf8')
      expect(
        await loadCachedPaperBrief(
          vault,
          { id: ID, title: TITLE },
          { model: MODEL, reader, document, expectedContentKey: document.contentKey },
        ),
      ).toBeUndefined()
    }
    expect(counts.reads).toBe(6)
  })
})
