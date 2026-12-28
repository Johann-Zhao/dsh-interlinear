import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { HttpClient } from '../../src/host/ingest/metadata'
import { ingestPdfFile } from '../../src/host/ingest/paper'
import { LibraryStore } from '../../src/host/store/library'
import type { ParsedPaper, TextBlock, TextLine } from '../../src/shared/documents'

const offline: HttpClient = {
  fetchJson: async () => {
    throw new Error('offline')
  },
}

const rect = { x: 0, y: 0, width: 600, height: 20 }

function makeLine(page: number, text: string, fontSize: number, start = 0): TextLine {
  return { page, text, start, end: start + text.length, rect, fontSize }
}

function makePage(text: string, lines: TextLine[]): ParsedPaper['pages'][number] {
  const block: TextBlock = {
    id: 'p1-b0',
    page: 1,
    start: 0,
    end: text.length,
    text,
    rect: { x: 0, y: 0, width: 600, height: 700 },
  }
  return { page: 1, width: 612, height: 792, text, lines, blocks: [block] }
}

function makeParsed(input: {
  title?: string
  author?: string
  text: string
  lines: TextLine[]
}): ParsedPaper {
  const page = makePage(input.text, input.lines)
  return {
    pageCount: 1,
    pages: [page],
    blocks: page.blocks,
    outline: [],
    metadata: {
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(input.author === undefined ? {} : { author: input.author }),
    },
    quality: {
      level: 'high',
      pagesWithText: 1,
      averageCharsPerPage: input.text.length,
      reasons: [],
    },
  }
}

let root: string
let store: LibraryStore
let pdfPath: string

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'research-desk-meta-'))
  store = new LibraryStore({ root })
  pdfPath = path.join(root, 'input.pdf')
  await writeFile(pdfPath, '%PDF-1.4 fixture placeholder')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('ingest metadata sanitization', () => {
  it('drops Word-doc metadata and recovers a Chinese title, author and DOI year', async () => {
    const parsed = makeParsed({
      title: 'Microsoft Word - 001-022  2024-1382  寇逸群',
      author: 'Administrator',
      text: [
        '面向认知赋能的人机协作：进展、挑战和展望',
        '寇逸群，王某某',
        '摘要：面向人机协作的认知赋能研究综述。',
        'DOI: 10.3901/jme.2025.03.001',
      ].join('\n'),
      lines: [
        makeLine(1, '面向认知赋能的人机协作：进展、挑战和展望', 20, 0),
        makeLine(1, '寇逸群，王某某', 12, 22),
        makeLine(1, '摘要：面向人机协作的认知赋能研究综述。', 10, 34),
      ],
    })

    const result = await ingestPdfFile(
      { store, http: offline, parsed: async () => parsed },
      { pdfPath },
    )
    expect(result.status).toBe('created')
    if (result.status !== 'created') return
    expect(result.record.title).toBe('面向认知赋能的人机协作：进展、挑战和展望')
    expect(result.record.authors).toEqual(['寇逸群', '王某某'])
    expect(result.record.year).toBe(2025)
    expect(result.record.id.startsWith('2025-cn-')).toBe(true)
  })

  it('uses the largest-font English title and ignores junk PDF authors', async () => {
    const parsed = makeParsed({
      author: 'administrator',
      text: [
        'Cloud-Edge Test-Time Adaptation for Cross-Domain Online Machinery Fault Diagnosis',
        'Mengliang Zhu, Qiang Liu',
        'Advanced Engineering Informatics 61 (2024) 102514',
        'DOI: 10.1016/j.aei.2024.102514',
      ].join('\n'),
      lines: [
        makeLine(
          1,
          'Cloud-Edge Test-Time Adaptation for Cross-Domain Online Machinery Fault Diagnosis',
          18,
          0,
        ),
        makeLine(1, 'Mengliang Zhu, Qiang Liu', 10, 82),
        makeLine(1, 'Advanced Engineering Informatics 61 (2024) 102514', 9, 106),
      ],
    })

    const result = await ingestPdfFile(
      { store, http: offline, parsed: async () => parsed },
      { pdfPath },
    )
    expect(result.status).toBe('created')
    if (result.status !== 'created') return
    expect(result.record.title).toContain('Cloud-Edge Test-Time Adaptation')
    expect(result.record.authors).toEqual(['Mengliang Zhu', 'Qiang Liu'])
    expect(result.record.year).toBe(2024)
    expect(result.record.id).toMatch(/^2024-zhu-/)
  })
})
