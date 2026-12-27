/**
 * Deterministic, self-authored two-page PDF for the browser harness.
 *
 * Everything here is written from scratch: a tiny PDF 1.4 serializer, standard
 * Type 1 fonts (no embedded/copyrighted font program), vector graphics, a
 * two-column page, a formula-like display line and page-2 prose. No external
 * PDF, real paper or user note is read. `buildMiniPdf()` returns identical
 * bytes on every call, so tests can generate their input in a temp directory.
 *
 * Run directly to inspect the fixture:
 *   node tests/helpers/mini-pdf.mjs <output.pdf>
 */
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PAGE_WIDTH = 612
const PAGE_HEIGHT = 792

export const MINI_PDF_TITLE = 'A Reproducible Reading Fixture'
export const MINI_PDF_AUTHOR_LINE = 'Ada Lovelace and Alan Turing'
export const MINI_PDF_PAGES = Object.freeze([
  Object.freeze({ page: 1, width: PAGE_WIDTH, height: PAGE_HEIGHT }),
  Object.freeze({ page: 2, width: PAGE_WIDTH, height: PAGE_HEIGHT }),
])
export const MINI_PDF_META = Object.freeze({
  title: MINI_PDF_TITLE,
  authors: MINI_PDF_AUTHOR_LINE,
  pages: MINI_PDF_PAGES,
  pageCount: MINI_PDF_PAGES.length,
})

const FONT_DICTS = [
  ['F1', 'Helvetica'],
  ['F2', 'Helvetica-Bold'],
  ['F3', 'Helvetica-Oblique'],
  ['F4', 'Times-Italic'],
]

function escapePdfText(text) {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
}

/** One absolutely positioned text run; `top` is the baseline measured from the top edge. */
function text(font, size, x, top, value) {
  const y = PAGE_HEIGHT - top
  return `BT /${font} ${size} Tf 1 0 0 1 ${x} ${y} Tm (${escapePdfText(value)}) Tj ET`
}

function pageOneContent() {
  const ops = []
  // Front matter: title, authors, abstract label.
  ops.push(text('F2', 20, 136, 86, MINI_PDF_TITLE))
  ops.push(text('F1', 10, 54, 112, MINI_PDF_AUTHOR_LINE))
  ops.push(text('F2', 12, 54, 140, 'Abstract'))

  // Left column.
  ops.push(text('F2', 12, 54, 180, '1 Introduction'))
  const intro = [
    'Reading reproducible papers helps us check',
    'each claim against the original evidence.',
    'We build a small isolated document and',
    'measure how its text is laid out.',
  ]
  for (const [index, line] of intro.entries()) {
    ops.push(text('F1', 10, 54, 202 + index * 12, line))
  }

  const provenance = [
    'The same page is rendered as pixels and',
    'as selectable text. Both views come from',
    'one generated input, so every test run',
    'starts from a small deterministic file.',
  ]
  for (const [index, line] of provenance.entries()) {
    ops.push(text('F1', 10, 54, 262 + index * 12, line))
  }

  // Formula-like display line in a math-styled face (not body Helvetica).
  ops.push(text('F4', 11, 92, 330, 'E = m c^2 + p x + k'))

  const afterFormula = [
    'A display equation stays as an image',
    'because its layout carries meaning.',
    'Prose above and below it remains text',
    'and can be translated in reading order.',
  ]
  for (const [index, line] of afterFormula.entries()) {
    ops.push(text('F1', 10, 54, 368 + index * 12, line))
  }

  // Right column.
  ops.push(text('F2', 12, 322, 180, '2 Method'))
  const method = [
    'We draw the page geometry with simple',
    'vector commands and place short lines of',
    'text at fixed baselines. A real parser',
    'turns those commands into selectable',
    'glyphs for the mirror page.',
  ]
  for (const [index, line] of method.entries()) {
    ops.push(text('F1', 10, 322, 202 + index * 12, line))
  }

  const ordering = [
    'Each block is translated in reading order.',
    'A delayed reply must never reorder text or',
    'delete a block that already arrived. The',
    'test waits for the whole page to settle.',
  ]
  for (const [index, line] of ordering.entries()) {
    ops.push(text('F1', 10, 322, 274 + index * 12, line))
  }

  // A small vector figure in the right column (light panel, circle, signal line).
  const figureBottom = PAGE_HEIGHT - 408
  ops.push('q')
  ops.push('0.92 0.95 0.99 rg')
  ops.push(`360 ${figureBottom} 160 70 re f`)
  ops.push('0.32 0.40 0.52 RG 1 w')
  ops.push(`360 ${figureBottom} 160 70 re S`)
  ops.push('0.93 0.58 0.25 rg')
  const cx = 402
  const cy = PAGE_HEIGHT - 373
  const r = 18
  const k = 9.94
  ops.push(
    [
      `${cx + r} ${cy} m`,
      `${cx + r} ${cy + k} ${cx + k} ${cy + r} ${cx} ${cy + r} c`,
      `${cx - k} ${cy + r} ${cx - r} ${cy + k} ${cx - r} ${cy} c`,
      `${cx - r} ${cy - k} ${cx - k} ${cy - r} ${cx} ${cy - r} c`,
      `${cx + k} ${cy - r} ${cx + r} ${cy - k} ${cx + r} ${cy} c`,
      'f',
    ].join(' '),
  )
  ops.push('0.18 0.36 0.62 RG 2 w')
  ops.push(`430 ${cy} m 504 ${cy} l S`)
  ops.push('Q')
  // Tiny in-figure label (below body size, so it belongs to the artwork, not prose).
  ops.push(text('F1', 7, 442, 380, 'signal'))

  // Caption in the right column.
  ops.push(text('F1', 9, 322, 424, 'Figure 1: A generated vector signal for layout tests.'))

  return `${ops.join('\n')}\n`
}

function pageTwoContent() {
  const ops = []
  ops.push(text('F2', 12, 54, 84, '3 Results'))
  const results = [
    'The second page confirms that pagination works.',
    'Each page is extracted on its own and keeps',
    'its own batch of source units. The first page',
    'can be read while the next page is still being',
    'prepared. No content from the first page is',
    'repeated on the second page.',
  ]
  for (const [index, line] of results.entries()) {
    ops.push(text('F1', 10, 54, 108 + index * 12, line))
  }

  const footerProse = [
    'All text in this fixture was written for this',
    'test harness and generated by local code.',
    'No third-party paper or real user note is',
    'bundled or required to run these checks.',
  ]
  for (const [index, line] of footerProse.entries()) {
    ops.push(text('F1', 10, 54, 194 + index * 12, line))
  }
  return `${ops.join('\n')}\n`
}

/** Additional deterministic prose pages for the opt-in multi-page fixture. */
function extraPageContent(pageNumber) {
  const ops = []
  ops.push(text('F2', 14, 54, 84, `Multi-page Fixture — Page ${pageNumber}`))
  const lines = [
    `This is page ${pageNumber} of the generated multi-page reading`,
    'fixture. It exists only to exercise scrolling, anchoring and',
    'reader chrome beyond the default two-page fixture.',
    '',
    'Each page repeats a known heading and a stable paragraph so',
    'real PDF.js rendering and selectable text can be observed at',
    'first, middle and final positions in a long document.',
    '',
    `Page ${pageNumber} continuation: layout changes must keep the`,
    'material point under the reader viewport stable, including',
    'while a zoom preview, a resize, or an asynchronous reflow',
    'arrives in a different order than the initiating gesture.',
    '',
    `Generated marker: MULTI-PAGE-${pageNumber}. No external paper`,
    'or user file is read by this fixture.',
  ]
  for (const [index, line] of lines.entries()) {
    if (line.length > 0) ops.push(text('F1', 10, 54, 124 + index * 15, line))
  }
  return `${ops.join('\n')}\n`
}

function streamObject(content) {
  return `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}endstream`
}

/** Build the complete PDF as a Buffer (also a Uint8Array). */
export function buildMiniPdf(pageCount = 2) {
  const count = Number.isInteger(pageCount) && pageCount >= 2 ? Math.min(pageCount, 64) : 2
  const objects = []
  const addObject = (body) => {
    objects.push(body)
    return objects.length
  }

  // Reserve ids first so pages can reference the catalog-independent objects.
  const catalogId = addObject('')
  const pagesId = addObject('')
  const fontIds = {}
  for (const [name, baseFont] of FONT_DICTS) {
    fontIds[name] = addObject(
      `<< /Type /Font /Subtype /Type1 /BaseFont /${baseFont} /Encoding /WinAnsiEncoding >>`,
    )
  }
  const fontResources = FONT_DICTS.map(([name]) => `/${name} ${fontIds[name]} 0 R`).join(' ')
  const contents = [pageOneContent(), pageTwoContent()]
  for (let page = 3; page <= count; page += 1) contents.push(extraPageContent(page))
  const pageIds = []
  for (const content of contents) {
    const contentId = addObject(streamObject(content))
    const pageId = addObject(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] ` +
        `/Resources << /Font << ${fontResources} >> >> /Contents ${contentId} 0 R >>`,
    )
    pageIds.push(pageId)
  }
  const infoId = addObject(
    `<< /Title (${escapePdfText(MINI_PDF_TITLE)}) /Author (Research Desk browser fixtures) ` +
      '/Creator (tests/helpers/mini-pdf.mjs) /CreationDate (D:20260101000000Z) >>',
  )
  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`
  objects[pagesId - 1] =
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`

  const chunks = []
  let offset = 0
  const push = (value) => {
    const chunk = Buffer.from(value, 'latin1')
    chunks.push(chunk)
    offset += chunk.length
  }
  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n')
  const offsets = []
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
    `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\n` +
      `startxref\n${xrefOffset}\n%%EOF\n`,
  )
  return Buffer.concat(chunks)
}

const isDirectRun =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isDirectRun) {
  const target = process.argv[2]
  if (target === undefined) {
    console.error('usage: node tests/helpers/mini-pdf.mjs <output.pdf>')
    process.exitCode = 2
  } else {
    const bytes = buildMiniPdf()
    await writeFile(target, bytes)
    console.log(`wrote ${target} (${bytes.length} bytes)`)
  }
}
