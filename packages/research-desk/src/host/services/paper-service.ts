/** Paper-level services behind the RPC layer: open, 5C prefill, notes, metadata edit. */
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ParsedPage, ParsedPaper } from '../../shared/documents.js'
import { appError } from '../../shared/errors.js'
import type { LookupResult } from '../../shared/lexicon.js'
import type { PaperRecord, PaperSummary } from '../../shared/library.js'
import { DEFAULT_PHM_GLOSSARY } from '../content/phm-glossary.js'
import type { PageSource } from '../evidence/binder.js'
import { sha1Hex } from '../ingest/paper.js'
import { parsePdf } from '../ingest/parse.js'
import type { LlmTextPort } from '../llm/port.js'
import { buildLookupUserPrompt, LOOKUP_SYSTEM } from '../llm/prompts.js'
import { type LookupPorts, lookupTerm } from '../lookup/dictionary.js'
import { lookupOfflineDictionary } from '../lookup/offline-dict.js'
import { type SavedNotes, type SaveNotesInput, saveReadingNotes } from '../notes/service.js'
import { type FiveCDraft, prefillFiveC } from '../read/fivec.js'
import type { LibraryStore } from '../store/library.js'
import { cacheDir } from '../store/paths.js'
import {
  createMemoryCache,
  type TranslateResult,
  type TranslationCache,
  translateSelection,
} from '../translate/service.js'

export interface OpenPaperResult {
  record: PaperRecord
  pageCount: number
  page: ParsedPage
  /** Cheap geometry for all pages, already known from the parsed paper. */
  pageSizes?: Array<{ page: number; width: number; height: number }>
  /** Total PDF bytes; the client pulls them via paper.pdfChunk. */
  pdfSize: number
}

export interface SaveNotesResult extends SavedNotes {
  record: PaperRecord
}

export interface PaperServiceDeps {
  store: LibraryStore
  llm?: LlmTextPort
  /**
   * Lazy model lookup for the legacy paper service (selection translation,
   * lookup fallback, 5C prefill). The model service may be mounted after this
   * plugin; resolving it on demand avoids permanently caching `undefined`.
   */
  getLlm?: () => LlmTextPort | undefined
  now?: () => Date
  /** Test seam: return a parsed paper without touching a PDF file. */
  loadParsedForTest?: (record: PaperRecord) => Promise<ParsedPaper>
  translationCache?: TranslationCache
}

export interface PaperService {
  list(): Promise<PaperSummary[]>
  get(id: string): Promise<PaperRecord | undefined>
  open(id: string): Promise<OpenPaperResult>
  page(
    id: string,
    pageNumber: number,
  ): Promise<{ record: PaperRecord; pageCount: number; page: ParsedPage }>
  pdfChunk(
    id: string,
    offset: number,
    length: number,
  ): Promise<{ offset: number; size: number; base64: string; bytesRead: number }>
  prefillFiveC(id: string): Promise<FiveCDraft>
  saveNotes(input: SaveNotesInput): Promise<SaveNotesResult>
  getNotes(id: string): Promise<{ record: PaperRecord; body: string; claims?: unknown }>
  translate(input: { text: string; context?: string }): Promise<TranslateResult>
  lookup(input: { term: string; context?: string }): Promise<LookupResult | undefined>
  updateMeta(
    id: string,
    patch: Partial<Pick<PaperRecord, 'title' | 'authors' | 'year' | 'venue' | 'doi'>>,
  ): Promise<PaperRecord>
}

function requireLlm(llm: LlmTextPort | undefined): LlmTextPort {
  if (llm === undefined) {
    throw appError(
      'ERR_MODEL_TIMEOUT',
      '模型服务不可用：请确认 Harness 的模型配置',
      '检查设置里的模型提供商后重试。',
    )
  }
  return llm
}

export function createPaperService(deps: PaperServiceDeps): PaperService {
  const { store } = deps
  const now = deps.now ?? (() => new Date())
  const translationCache = deps.translationCache ?? createMemoryCache()
  const currentLlm = (): LlmTextPort | undefined => deps.getLlm?.() ?? deps.llm

  async function loadParsed(record: PaperRecord): Promise<ParsedPaper> {
    if (deps.loadParsedForTest !== undefined) return deps.loadParsedForTest(record)
    if (record.pdfPath === undefined) {
      throw appError('ERR_FILE_MISSING', '这条记录没有关联 PDF，无法打开阅读器')
    }
    const absolute = store.absolute(record.pdfPath)
    let bytes: Uint8Array
    try {
      bytes = new Uint8Array(await fs.readFile(absolute))
    } catch {
      throw appError('ERR_FILE_MISSING', `找不到 PDF：${record.pdfPath}`, '重新定位文件后重试。')
    }
    const sha1 = record.pdfSha1 ?? sha1Hex(bytes)
    const cacheFile = store.absolute(path.join(cacheDir(sha1), 'parse.json'))
    try {
      const cached = JSON.parse(await fs.readFile(cacheFile, 'utf8')) as ParsedPaper
      if (cached?.pages?.length > 0) return cached
    } catch {
      // cache miss is normal
    }
    const parsed = await parsePdf(bytes)
    await fs.mkdir(path.dirname(cacheFile), { recursive: true })
    await fs.writeFile(cacheFile, JSON.stringify(parsed), 'utf8')
    return parsed
  }

  return {
    list: () => store.listSummaries(),
    get: (id) => store.get(id),

    async open(id) {
      const record = await store.get(id)
      if (record === undefined) throw appError('ERR_NOT_FOUND', `论文不存在：${id}`)
      const parsed = await loadParsed(record)
      const page = parsed.pages[0]
      if (page === undefined) throw appError('ERR_PARSE_FAILED', '这篇 PDF 没有可读页面')
      const absolute = record.pdfPath === undefined ? undefined : store.absolute(record.pdfPath)
      // Large PDFs are streamed through paper.pdfChunk instead of one huge RPC payload.
      const pdfSize = absolute === undefined ? 0 : (await fs.stat(absolute)).size
      return {
        record,
        pageCount: parsed.pageCount,
        page,
        pageSizes: parsed.pages.map((item) => ({
          page: item.page,
          width: item.width,
          height: item.height,
        })),
        pdfSize,
      }
    },

    async pdfChunk(id, offset, length) {
      const record = await store.get(id)
      if (record === undefined) throw appError('ERR_NOT_FOUND', `论文不存在：${id}`)
      if (record.pdfPath === undefined) throw appError('ERR_FILE_MISSING', '这条记录没有关联 PDF')
      const absolute = store.absolute(record.pdfPath)
      const size = (await fs.stat(absolute)).size
      if (offset < 0 || offset >= size) throw appError('ERR_VALIDATION', 'offset 超出文件范围')
      const safeLength = Math.max(1, Math.min(length, 1024 * 1024, size - offset))
      const handle = await fs.open(absolute, 'r')
      try {
        const buffer = Buffer.alloc(safeLength)
        const { bytesRead } = await handle.read(buffer, 0, safeLength, offset)
        return { offset, size, base64: buffer.subarray(0, bytesRead).toString('base64'), bytesRead }
      } finally {
        await handle.close()
      }
    },

    async page(id, pageNumber) {
      const record = await store.get(id)
      if (record === undefined) throw appError('ERR_NOT_FOUND', `论文不存在：${id}`)
      const parsed = await loadParsed(record)
      const page = parsed.pages.find((candidate) => candidate.page === pageNumber)
      if (page === undefined) throw appError('ERR_NOT_FOUND', `第 ${pageNumber} 页不存在`)
      return { record, pageCount: parsed.pageCount, page }
    },

    async prefillFiveC(id) {
      const record = await store.get(id)
      if (record === undefined) throw appError('ERR_NOT_FOUND', `论文不存在：${id}`)
      const llm = requireLlm(currentLlm())
      const parsed = await loadParsed(record)
      const pages: PageSource[] = parsed.pages.map((page) => ({
        page: page.page,
        text: page.text,
        blocks: page.blocks,
      }))
      return prefillFiveC({ llm }, { title: record.title, pages })
    },

    async saveNotes(input) {
      return saveReadingNotes({ store, now }, input)
    },

    async getNotes(id) {
      const markdown = await store.getMarkdown(id)
      if (markdown === undefined) throw appError('ERR_NOT_FOUND', `论文不存在：${id}`)
      let claims: unknown
      try {
        claims = JSON.parse(await fs.readFile(store.absolute(`Papers/${id}/claims.json`), 'utf8'))
      } catch {
        claims = undefined
      }
      return {
        record: markdown.record,
        body: markdown.body,
        ...(claims === undefined ? {} : { claims }),
      }
    },

    async translate(input) {
      const llm = requireLlm(currentLlm())
      return translateSelection({ llm, cache: translationCache }, input)
    },

    async lookup(input) {
      const ports: LookupPorts = {
        domain: DEFAULT_PHM_GLOSSARY,
        dictionary: (term) => lookupOfflineDictionary(term),
      }
      const activeLlm = currentLlm()
      if (activeLlm !== undefined) {
        const llm = activeLlm
        ports.model = async (term, context) => {
          const raw = await llm.complete({
            system: LOOKUP_SYSTEM,
            user: buildLookupUserPrompt({ term, ...(context === undefined ? {} : { context }) }),
          })
          try {
            const parsed = JSON.parse(raw) as { explanation?: string; oneLine?: string }
            return parsed.explanation ?? parsed.oneLine ?? raw
          } catch {
            return raw
          }
        }
      }
      return lookupTerm(input.term, ports, input.context)
    },

    async updateMeta(id, patch) {
      return store.update(id, patch)
    },
  }
}
