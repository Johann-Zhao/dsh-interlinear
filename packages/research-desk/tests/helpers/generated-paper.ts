/**
 * Deterministic, self-authored multi-page PDF fixtures for core tests.
 *
 * The document is assembled from original synthetic prose inside this file.
 * It never reads a third-party paper, a user note, or `tests/fixtures/*.pdf`.
 * Tests may write the returned bytes to any temporary directory.
 *
 * Layout:
 * - page 1: title, authors, abstract, keywords and two body columns;
 * - page 2: two columns plus a formula-like display line;
 * - further pages: section heading and two columns of prose.
 *
 * The same options always produce identical bytes, including two complete
 * runs of the returned Buffer.
 */

export const GENERATED_PAPER_PAGE_WIDTH = 612
export const GENERATED_PAPER_PAGE_HEIGHT = 792
export const READING_FIXTURE_TITLE = 'Reading Research Papers Reproducibly'
export const LONG_FIXTURE_TITLE = 'Attention in a Reproducible Reading Fixture'
export const READING_FIXTURE_PAGES = 3
export const LONG_FIXTURE_PAGES = 15

export interface GeneratedPaperOptions {
  /** Defaults to three pages. */
  pageCount?: number
  /** Defaults to READING_FIXTURE_TITLE for three pages and LONG_FIXTURE_TITLE for fifteen. */
  title?: string
}

const PAGE_WIDTH = GENERATED_PAPER_PAGE_WIDTH
const PAGE_HEIGHT = GENERATED_PAPER_PAGE_HEIGHT

const FONT_DICTS: ReadonlyArray<readonly [string, string]> = [
  ['F1', 'Helvetica'],
  ['F2', 'Helvetica-Bold'],
  ['F3', 'Helvetica-Oblique'],
  ['F4', 'Times-Italic'],
]

const AUTHOR_LINE = 'Ada Lovelace and Alan Turing'
const ABSTRACT =
  'Our generated paper examines how a careful literature survey and reproducible checks help readers evaluate a paper. It uses a fault diagnosis benchmark, a vibration spectrum, a deep learning model, and a remaining useful life dataset to exercise realistic terminology. Attention and transformer blocks appear only as examples in this original synthetic text.'
const KEYWORDS =
  'Keywords: reproducible evaluation, literature survey, fault diagnosis, deep learning, benchmark dataset, generated paper.'
const FORMULA_LINE = 'E = m c^2 + p x + k'

const SUBJECTS = [
  'Reproducible reading workflows',
  'Careful literature surveys',
  'Local benchmark datasets',
  'Transparent evidence checks',
  'Structured reading notes',
  'Deterministic test fixtures',
  'Two-column paper layouts',
  'Vector formula displays',
  'Section level summaries',
  'Grounded terminology lists',
  'Independent verification passes',
  'Bounded text excerpts',
] as const

const VERBS = [
  'help researchers',
  'let reviewers',
  'allow editors',
  'support readers',
  'enable students',
  'guide authors',
  'invite collaborators to',
  'challenge analysts to',
] as const

const DETAILS = [
  'compare each claim with the original evidence',
  'follow an argument across columns and pages',
  'check a quotation against its cited page',
  'separate methods from results and discussion',
  'measure layout quality before translation',
  'record key terms next to their source context',
  'verify that generated examples remain deterministic',
  'trace every summary back to the paper text',
  'read both columns without mixing adjacent lanes',
  'recover after a failed import without losing work',
  'keep notes readable when a model is unavailable',
  'test PDF parsing with files created in memory',
] as const

const SECTION_HEADINGS = [
  '3 Method',
  '4 Experiments',
  '5 Results',
  '6 Analysis',
  '7 Discussion',
  '8 Reproducibility',
  '9 Implementation',
  '10 Evaluation',
  '11 Ablation Study',
  '12 Robustness',
  '13 Limitations',
  '14 Conclusion',
  '15 Appendix',
  '16 Summary',
] as const

function escapePdfText(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
}

/** One absolutely positioned text run; `top` is the baseline measured from the top edge. */
function text(font: string, size: number, x: number, top: number, value: string): string {
  const y = PAGE_HEIGHT - top
  return `BT /${font} ${size} Tf 1 0 0 1 ${x} ${y} Tm (${escapePdfText(value)}) Tj ET`
}

function wrapText(value: string, maxChars: number): string[] {
  const lines: string[] = []
  let current = ''
  for (const word of value.split(/\s+/)) {
    if (word.length > maxChars) {
      throw new Error(`fixture word is longer than ${maxChars} characters: ${word}`)
    }
    const candidate = current.length === 0 ? word : `${current} ${word}`
    if (candidate.length <= maxChars) {
      current = candidate
    } else {
      if (current.length > 0) lines.push(current)
      current = word
    }
  }
  if (current.length > 0) lines.push(current)
  return lines
}

/** Deterministic prose: each sentence is original synthetic text built from local word banks. */
function sentenceAt(index: number): string {
  const subject = SUBJECTS[index % SUBJECTS.length]
  const verb = VERBS[Math.floor(index / SUBJECTS.length) % VERBS.length]
  const detail = DETAILS[Math.floor(index / (SUBJECTS.length * VERBS.length)) % DETAILS.length]
  return `${subject} ${verb} ${detail}.`
}

function paragraphAt(sentenceIndex: number): string {
  return `${sentenceAt(sentenceIndex)} ${sentenceAt(sentenceIndex + 1)}`
}

/** Places a wrapped body paragraph and returns the top baseline for the next paragraph. */
function placeParagraph(
  ops: string[],
  x: number,
  top: number,
  value: string,
  maxChars: number,
): number {
  const lines = wrapText(value, maxChars)
  for (const [index, line] of lines.entries()) {
    ops.push(text('F1', 10, x, top + index * 12, line))
  }
  // A 24pt gap from the last baseline starts a new parser block (threshold is 20pt).
  return top + (lines.length - 1) * 12 + 24
}

function pageOne(title: string, nextParagraph: () => string): string {
  const ops: string[] = []
  ops.push(text('F2', 18, 72, 78, title))
  ops.push(text('F1', 10, 72, 102, AUTHOR_LINE))
  ops.push(text('F2', 12, 54, 132, 'Abstract'))

  let abstractTop = 150
  const abstractLines = wrapText(ABSTRACT, 88)
  for (const [index, line] of abstractLines.entries()) {
    ops.push(text('F1', 10, 54, abstractTop + index * 12, line))
  }
  abstractTop += (abstractLines.length - 1) * 12

  const keywordsTop = abstractTop + 22
  const keywordLines = wrapText(KEYWORDS, 92)
  for (const [index, line] of keywordLines.entries()) {
    ops.push(text('F3', 9.5, 54, keywordsTop + index * 11, line))
  }
  const keywordsLast = keywordsTop + (keywordLines.length - 1) * 11

  const bodyTop = keywordsLast + 26
  ops.push(text('F2', 12, 54, bodyTop, '1 Introduction'))
  ops.push(text('F2', 12, 322, bodyTop, '2 Related Work'))

  let leftTop = bodyTop + 22
  for (let index = 0; index < 3; index += 1) {
    leftTop = placeParagraph(ops, 54, leftTop, nextParagraph(), 41)
  }
  let rightTop = bodyTop + 22
  for (let index = 0; index < 3; index += 1) {
    rightTop = placeParagraph(ops, 322, rightTop, nextParagraph(), 41)
  }

  if (Math.max(leftTop, rightTop) - 24 > PAGE_HEIGHT - 54) {
    throw new Error('generated page 1 body exceeds the page height')
  }
  return `${ops.join('\n')}\n`
}

function laterPage(pageNumber: number, nextParagraph: () => string): string {
  const ops: string[] = []
  const heading = SECTION_HEADINGS[pageNumber - 2] ?? `Section ${pageNumber}`
  ops.push(text('F2', 12, 54, 84, heading))

  let leftTop = 106
  for (let index = 0; index < 3; index += 1) {
    leftTop = placeParagraph(ops, 54, leftTop, nextParagraph(), 41)
  }

  if (pageNumber === 2) {
    // Formula-like display line in a math-styled face, separated from prose.
    ops.push(text('F4', 11, 108, leftTop, FORMULA_LINE))
    leftTop += 24
  }

  let rightTop = 106
  for (let index = 0; index < 3; index += 1) {
    rightTop = placeParagraph(ops, 322, rightTop, nextParagraph(), 41)
  }

  if (Math.max(leftTop, rightTop) - 24 > PAGE_HEIGHT - 54) {
    throw new Error(`generated page ${pageNumber} body exceeds the page height`)
  }
  return `${ops.join('\n')}\n`
}

function streamObject(content: string): string {
  return `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}endstream`
}

/**
 * Build a complete, valid PDF as deterministic bytes.
 * No filesystem or network access is performed.
 */
export function buildFixturePaper(options: GeneratedPaperOptions = {}): Buffer {
  const pageCount = options.pageCount ?? READING_FIXTURE_PAGES
  if (!Number.isInteger(pageCount) || pageCount < 2 || pageCount > 16) {
    throw new Error('generated paper pageCount must be an integer from 2 through 16')
  }
  const defaultTitle = pageCount === LONG_FIXTURE_PAGES ? LONG_FIXTURE_TITLE : READING_FIXTURE_TITLE
  const title = options.title ?? defaultTitle
  if (title.length === 0) throw new Error('generated paper title must not be empty')

  let sentenceIndex = 0
  const nextParagraph = (): string => {
    const value = paragraphAt(sentenceIndex)
    sentenceIndex += 2
    return value
  }

  const contents: string[] = [pageOne(title, nextParagraph)]
  for (let pageNumber = 2; pageNumber <= pageCount; pageNumber += 1) {
    contents.push(laterPage(pageNumber, nextParagraph))
  }

  const objects: string[] = []
  const addObject = (body: string): number => {
    objects.push(body)
    return objects.length
  }

  const catalogId = addObject('')
  const pagesId = addObject('')
  const fontIds: Record<string, number> = {}
  for (const [name, baseFont] of FONT_DICTS) {
    fontIds[name] = addObject(
      `<< /Type /Font /Subtype /Type1 /BaseFont /${baseFont} /Encoding /WinAnsiEncoding >>`,
    )
  }
  const fontResources = FONT_DICTS.map(([name]) => `/${name} ${fontIds[name]} 0 R`).join(' ')

  const pageIds: number[] = []
  for (const content of contents) {
    const contentId = addObject(streamObject(content))
    const pageId = addObject(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] ` +
        `/Resources << /Font << ${fontResources} >> >> /Contents ${contentId} 0 R >>`,
    )
    pageIds.push(pageId)
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`
  objects[pagesId - 1] =
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`

  // Intentionally omit an Info title/author dictionary so ingest tests exercise
  // layout-based title extraction rather than relying on embedded metadata.
  const chunks: Buffer[] = []
  let offset = 0
  const push = (value: string): void => {
    const chunk = Buffer.from(value, 'latin1')
    chunks.push(chunk)
    offset += chunk.length
  }
  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n')
  const offsets: number[] = []
  objects.forEach((body, index) => {
    offsets[index + 1] = offset
    push(`${index + 1} 0 obj\n${body}\nendobj\n`)
  })
  const xrefOffset = offset
  push(`xref\n0 ${objects.length + 1}\n`)
  push('0000000000 65535 f \n')
  for (let id = 1; id <= objects.length; id += 1) {
    push(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`)
  }
  push(
    `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\n` +
      `startxref\n${xrefOffset}\n%%EOF\n`,
  )
  return Buffer.concat(chunks)
}
