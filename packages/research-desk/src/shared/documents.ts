/** Document model shared by the parser, the evidence binder and the reader UI. */

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface TextLine {
  page: number
  text: string
  /** Character offset in the page's plain text. */
  start: number
  end: number
  rect: Rect
  fontSize: number
}

export interface TextBlock {
  id: string
  page: number
  start: number
  end: number
  text: string
  rect: Rect
  /** Heuristic heading level (1 = section title); undefined for body text. */
  headingLevel?: 1 | 2 | 3
}

export interface ParsedPage {
  page: number
  width: number
  height: number
  text: string
  lines: TextLine[]
  blocks: TextBlock[]
}

export interface OutlineEntry {
  title: string
  page: number | null
  children: OutlineEntry[]
}

export interface ParseQuality {
  level: 'high' | 'low'
  pagesWithText: number
  averageCharsPerPage: number
  reasons: string[]
}

export interface ParsedPaper {
  pageCount: number
  pages: ParsedPage[]
  blocks: TextBlock[]
  outline: OutlineEntry[]
  metadata: { title?: string; author?: string; subject?: string }
  quality: ParseQuality
}
