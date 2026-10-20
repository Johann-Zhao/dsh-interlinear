/** File-backed paper library: Markdown + frontmatter are the source of truth. */
import fs from 'node:fs/promises'
import path from 'node:path'
import { appError } from '../../shared/errors.js'
import {
  canAdvance,
  missingGateFields,
  type PaperMeta,
  type PaperRecord,
  type PaperSummary,
  type ReadingState,
  summarize,
  type Tier,
} from '../../shared/library.js'
import { parsePaperMarkdown, serializePaperMarkdown, splitFrontmatter } from './frontmatter.js'
import { paperId as buildPaperId, paperMarkdownPath, paperPdfPath, uniqueId } from './paths.js'

export interface CreatePaperInput {
  meta: PaperMeta
  labels?: string[]
  primaryLabel?: string
  tier?: Tier
  parseQuality?: 'high' | 'low'
  pdfBytes?: Uint8Array
  pdfSourcePath?: string
  pdfSha1?: string
}

export interface LibraryStoreOptions {
  root: string
  now?: () => Date
}

export class LibraryStore {
  private readonly root: string
  private readonly now: () => Date

  constructor(options: LibraryStoreOptions) {
    this.root = options.root
    this.now = options.now ?? (() => new Date())
  }

  absolute(relative: string): string {
    return path.join(this.root, relative)
  }

  async ensureLayout(): Promise<void> {
    await fs.mkdir(this.absolute('Papers'), { recursive: true })
    await fs.mkdir(this.absolute('Inbox'), { recursive: true })
    await fs.mkdir(this.absolute('.cache'), { recursive: true })
  }

  async list(): Promise<PaperRecord[]> {
    await this.ensureLayout()
    const papersDir = this.absolute('Papers')
    const entries = await fs.readdir(papersDir, { withFileTypes: true })
    const records: PaperRecord[] = []
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const record = await this.get(entry.name)
      if (record !== undefined) records.push(record)
    }
    return records.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  async listSummaries(): Promise<PaperSummary[]> {
    return (await this.list()).map(summarize)
  }

  async get(id: string): Promise<PaperRecord | undefined> {
    const file = this.absolute(paperMarkdownPath(id))
    try {
      const content = await fs.readFile(file, 'utf8')
      return parsePaperMarkdown(content).record
    } catch (error) {
      if (isNotFound(error)) return undefined
      throw error
    }
  }

  async save(record: PaperRecord): Promise<void> {
    const file = this.absolute(paperMarkdownPath(record.id))
    await fs.mkdir(path.dirname(file), { recursive: true })
    // Never clobber the human-written notes body when the frontmatter changes.
    const body = await this.readBodyIfAny(file)
    await this.writeAtomic(file, serializePaperMarkdown(record, body))
  }

  private async readBodyIfAny(file: string): Promise<string> {
    try {
      return splitFrontmatter(await fs.readFile(file, 'utf8')).body
    } catch {
      return ''
    }
  }

  /** Paper record plus the human-readable Markdown body (notes area). */
  async getMarkdown(id: string): Promise<{ record: PaperRecord; body: string } | undefined> {
    const file = this.absolute(paperMarkdownPath(id))
    try {
      const content = await fs.readFile(file, 'utf8')
      return parsePaperMarkdown(content)
    } catch (error) {
      if (isNotFound(error)) return undefined
      throw error
    }
  }

  /** Rewrite only the notes body, keeping the existing frontmatter. */
  async saveBody(id: string, body: string): Promise<void> {
    const current = await this.getMarkdown(id)
    if (current === undefined) throw appError('ERR_NOT_FOUND', `论文不存在：${id}`)
    const file = this.absolute(paperMarkdownPath(id))
    await this.writeAtomic(file, serializePaperMarkdown(current.record, body))
  }

  async create(input: CreatePaperInput): Promise<PaperRecord> {
    await this.ensureLayout()
    const existing = await this.list()
    const taken = new Set(existing.map((record) => record.id))
    const id = uniqueId(buildPaperId(input.meta), taken)
    const timestamp = this.now().toISOString()

    let pdfPath: string | undefined
    if (input.pdfBytes !== undefined) {
      const relative = paperPdfPath(id)
      const absolute = this.absolute(relative)
      await fs.mkdir(path.dirname(absolute), { recursive: true })
      await fs.writeFile(absolute, input.pdfBytes)
      pdfPath = relative
    } else if (input.pdfSourcePath !== undefined) {
      pdfPath = input.pdfSourcePath
    }

    const record: PaperRecord = {
      schema: 1,
      id,
      title: input.meta.title,
      authors: input.meta.authors,
      ...(input.meta.venue === undefined ? {} : { venue: input.meta.venue }),
      ...(input.meta.year === undefined ? {} : { year: input.meta.year }),
      ...(input.meta.doi === undefined ? {} : { doi: input.meta.doi }),
      ...(input.meta.abstract === undefined ? {} : { abstract: input.meta.abstract }),
      ...(pdfPath === undefined ? {} : { pdfPath }),
      ...(input.pdfSha1 === undefined ? {} : { pdfSha1: input.pdfSha1 }),
      ...(input.parseQuality === undefined ? {} : { parseQuality: input.parseQuality }),
      labels: input.labels ?? [],
      ...(input.primaryLabel === undefined ? {} : { primaryLabel: input.primaryLabel }),
      archiveState: 'unread',
      readingState: 'unread',
      tier: input.tier ?? 'skim',
      passes: [],
      humanFields: [],
      createdAt: timestamp,
      updatedAt: timestamp,
    }
    await this.save(record)
    return record
  }

  async update(
    id: string,
    patch: Partial<PaperRecord>,
    humanFields?: string[],
  ): Promise<PaperRecord> {
    const current = await this.get(id)
    if (current === undefined) throw appError('ERR_NOT_FOUND', `论文不存在：${id}`)
    const next: PaperRecord = {
      ...current,
      ...patch,
      schema: 1,
      id: current.id,
      createdAt: current.createdAt,
      updatedAt: this.now().toISOString(),
      humanFields: humanFields ?? current.humanFields,
    }
    await this.save(next)
    return next
  }

  /** Advance the reading state, enforcing transitions and human-filled gates. */
  async advance(id: string, to: ReadingState): Promise<PaperRecord> {
    const current = await this.get(id)
    if (current === undefined) throw appError('ERR_NOT_FOUND', `论文不存在：${id}`)
    if (!canAdvance(current.readingState, to)) {
      throw appError(
        'ERR_VALIDATION',
        `状态不能从 ${current.readingState} 跳到 ${to}（必须按三遍顺序推进）`,
        '先完成上一遍，再推进到下一遍。',
      )
    }
    const missing = missingGateFields(current, to)
    if (missing.length > 0) {
      throw appError(
        'ERR_VALIDATION',
        `还不能完成这一遍：缺少人写字段 ${missing.join('、')}`,
        '补齐这些字段后再点完成（AI 不能代写）。',
      )
    }
    return this.update(id, { readingState: to })
  }

  async findDuplicate(input: { doi?: string; sha1?: string }): Promise<PaperRecord | undefined> {
    const records = await this.list()
    return records.find((record) => {
      if (input.doi !== undefined && record.doi?.toLowerCase() === input.doi.toLowerCase())
        return true
      return input.sha1 !== undefined && record.pdfSha1 === input.sha1
    })
  }

  private async writeAtomic(file: string, content: string): Promise<void> {
    const temporary = `${file}.tmp-${Math.random().toString(36).slice(2, 8)}`
    await fs.writeFile(temporary, content, 'utf8')
    await fs.rename(temporary, file)
  }
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === 'ENOENT'
  )
}
