import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  DETAIL_TAB_LABELS,
  DetailTabBar,
  HighlightsTab,
  highlightLinkState,
  NotesTab,
  nextDetailTabKey,
  notesTabSummary,
} from '../../src/client/library/detail-tabs.js'
import type { WorkspaceDetail } from '../../src/shared/workspace.js'

function detail(overrides: Partial<WorkspaceDetail> = {}): WorkspaceDetail {
  return {
    id: 'p1',
    title: 'Paper <One>',
    authors: ['Ada'],
    aliases: [],
    year: 2025,
    venue: 'Journal',
    doi: '10.1000/test',
    tags: ['ml'],
    projects: [{ key: 'Research/Projects/agents', title: '智能体', managed: true }],
    status: '在读',
    lastPage: 3,
    summaryState: 'ai',
    hasSummary: true,
    highlightCount: 1,
    notePath: 'C:\\vault\\Research\\Papers\\p1\\p1.md',
    noteRelativePath: 'Research/Papers/p1/p1.md',
    pdfPath: 'C:\\vault\\Research\\Papers\\p1\\p1.pdf',
    pdfRelativePath: 'Research/Papers/p1/p1.pdf',
    pdfAvailable: true,
    incompatibleFields: [],
    issues: [],
    summary: { state: 'ai', hasContent: true, markdown: '摘要 **正文** <b>安全</b>' },
    highlights: [],
    note: { hasMyNotesSection: true, mine: '  我的笔记第一行\n第二行  ' },
    related: [],
    bases: { title: 'Paper <One>', status: '在读' },
    ...overrides,
  }
}

const referenceHighlight: WorkspaceDetail['highlights'][number] = {
  id: 'hl-ref',
  quote: '关键引用 <script>',
  page: 3,
  note: '值得回顾',
  storage: 'reference',
}

const legacyHighlight: WorkspaceDetail['highlights'][number] = {
  id: 'hl-old',
  quote: '旧版引用',
  page: 2,
  storage: 'legacy',
}

describe('E06 detail tabs: pure decisions', () => {
  it('maps every tab label and cycles only on supported keys', () => {
    expect(DETAIL_TAB_LABELS).toEqual({ notes: '笔记', highlights: '高亮', properties: '属性' })
    expect(nextDetailTabKey('notes', 'ArrowRight')).toBe('highlights')
    expect(nextDetailTabKey('highlights', 'ArrowRight')).toBe('properties')
    expect(nextDetailTabKey('properties', 'ArrowRight')).toBe('notes')
    expect(nextDetailTabKey('notes', 'ArrowLeft')).toBe('properties')
    expect(nextDetailTabKey('properties', 'Home')).toBe('notes')
    expect(nextDetailTabKey('notes', 'End')).toBe('properties')
    expect(nextDetailTabKey('highlights', 'ArrowUp')).toBeUndefined()
    expect(nextDetailTabKey('highlights', 'Enter')).toBeUndefined()
  })

  it('trims mine, distinguishes an empty/legacy note, and picks the latest stored highlight', () => {
    expect(notesTabSummary(detail())).toEqual({
      mine: '我的笔记第一行\n第二行',
      hasMine: true,
    })
    expect(
      notesTabSummary(
        detail({ note: { hasMyNotesSection: false }, highlights: [legacyHighlight] }),
      ),
    ).toEqual({ hasMine: false, latest: legacyHighlight })
    expect(notesTabSummary(detail({ note: { hasMyNotesSection: true, mine: '   ' } }))).toEqual({
      mine: '',
      hasMine: false,
    })
  })

  it('keeps page return and PDF-link availability tied to normalized page and PDF state', () => {
    const base = detail({ highlights: [referenceHighlight] })
    const valid = highlightLinkState(base, referenceHighlight)
    expect(valid.pageNumber).toBe(3)
    expect(valid.pdfLink).toBeTypeOf('string')
    expect(highlightLinkState(detail({ pdfRelativePath: undefined }), referenceHighlight)).toEqual({
      pageNumber: 3,
      pdfLink: undefined,
    })
    const invalidPage = highlightLinkState(base, { ...referenceHighlight, page: 0 })
    expect(invalidPage.pageNumber).toBeUndefined()
    expect(invalidPage.pdfLink).toBeUndefined()
  })
})

describe('E06 detail tabs: extracted static views', () => {
  it('renders the tablist ids, labels and roving tabindex for the active tab', () => {
    const html = renderToStaticMarkup(
      createElement(DetailTabBar, { activeTab: 'highlights', onSelectTab: () => undefined }),
    )
    expect(html).toContain('role="tablist"')
    expect(html).toContain('aria-label="论文详情内容"')
    for (const tab of ['notes', 'highlights', 'properties'] as const) {
      expect(html).toContain(`id="lib-tab-${tab}"`)
      expect(html).toContain(`aria-controls="lib-detail-tabpanel"`)
      expect(html).toContain(`>${DETAIL_TAB_LABELS[tab]}</button>`)
    }
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1)
    expect(html).toContain(
      'id="lib-tab-highlights" type="button" role="tab" class="lib-tab" aria-selected="true" aria-controls="lib-detail-tabpanel" tabindex="0"',
    )
    expect(html.match(/tabindex="-1"/g)).toHaveLength(2)
  })

  it('keeps notes, summary, latest-highlight and related-paper actions readable', () => {
    const onOpen = vi.fn()
    const onOpenObsidian = vi.fn()
    const onShowHighlights = vi.fn()
    const onSelectRelated = vi.fn()
    const view = detail({
      highlights: [legacyHighlight, referenceHighlight],
      related: [
        {
          id: 'p2',
          title: 'Related <Two>',
          authors: ['Ada'],
          aliases: [],
          tags: [],
          projects: [],
          status: '在读',
          lastPage: 4,
          summaryState: 'none',
          hasSummary: false,
          highlightCount: 0,
          notePath: 'C:\\vault\\Related.md',
          noteRelativePath: 'Related.md',
          pdfAvailable: false,
          incompatibleFields: [],
          issues: [],
        },
      ],
    })
    const html = renderToStaticMarkup(
      createElement(NotesTab, {
        detail: view,
        onOpen,
        onOpenObsidian,
        onShowHighlights,
        onSelectRelated,
      }),
    )
    expect(html).toContain('aria-label="我的笔记"')
    expect(html).toContain('我的笔记第一行\n第二行')
    expect(html).toContain('只读')
    expect(html).toContain('在 Obsidian 中编辑笔记')
    expect(html).toContain('摘要 **正文** &lt;b&gt;安全&lt;/b&gt;')
    expect(html).toContain('aria-label="最近一条高亮"')
    expect(html).toContain('第 3 页')
    expect(html).toContain('关键引用 &lt;script&gt;')
    expect(html).toContain('回原文')
    expect(html).toContain('查看全部高亮')
    expect(html).toContain('aria-label="同课题论文"')
    expect(html).toContain('Related &lt;Two&gt;')
    expect(html).not.toContain('同课题论文</h4><div>这个课题下暂时没有其他论文')
  })

  it('distinguishes empty notes and no highlights without inventing content', () => {
    const html = renderToStaticMarkup(
      createElement(NotesTab, {
        detail: detail({
          note: { hasMyNotesSection: false },
          projects: [],
          summary: { state: 'none', hasContent: false, markdown: '' },
          highlights: [],
        }),
        onOpen: () => undefined,
        onOpenObsidian: () => undefined,
        onShowHighlights: () => undefined,
        onSelectRelated: () => undefined,
      }),
    )
    expect(html).toContain('在 Obsidian 写笔记')
    expect(html).toContain('这篇笔记沿用旧模板，还没有「我的笔记」小节。')
    expect(html).toContain('还没有摘要正文。工作台不会自动生成或补写摘要。')
    expect(html).toContain('还没有高亮。阅读时保存的高亮会集中显示在这里。')
    expect(html).toContain('关联课题后，这里会显示同课题的其他论文。')
    expect(html).not.toContain('<blockquote')
  })

  it('renders highlight rows with legacy notice, return disabled state and copy actions', () => {
    const view = detail({
      highlights: [legacyHighlight, referenceHighlight],
      highlightCount: 2,
    })
    const html = renderToStaticMarkup(
      createElement(HighlightsTab, {
        detail: view,
        onOpen: () => undefined,
        onCopyPdfPageLink: async () => undefined,
        onCopyHighlightBlockRef: async () => undefined,
      }),
    )
    expect(html).toContain('旧版「## 高亮」条目仍可按页预览并回原文')
    expect(html).toContain('aria-label="第 3 页高亮"')
    expect(html).toContain('aria-label="第 2 页高亮"')
    expect(html).toContain('关键引用 &lt;script&gt;')
    expect(html).toContain('值得回顾')
    expect(html).toContain('复制 PDF 页链接')
    expect(html.match(/>复制块引用<\/button>/g)).toHaveLength(1)
    expect(html.match(/>回原文<\/button>/g)).toHaveLength(2)
    expect(html.match(/>复制 PDF 页链接<\/button>/g)).toHaveLength(2)
    expect(html).not.toContain('disabled=""')
  })

  it('keeps unavailable-PDF return and block-reference buttons safely disabled/non-present', () => {
    const withoutPdf = renderToStaticMarkup(
      createElement(HighlightsTab, {
        detail: detail({
          pdfAvailable: false,
          pdfRelativePath: undefined,
          highlights: [legacyHighlight],
          highlightCount: 1,
        }),
        onOpen: () => undefined,
        onCopyPdfPageLink: async () => undefined,
        onCopyHighlightBlockRef: async () => undefined,
      }),
    )
    expect(withoutPdf).toContain('disabled=""')
    expect(withoutPdf).toContain('title="PDF 不可用：请先重新关联 PDF；现在只能查看笔记。"')
    expect(withoutPdf).toContain('PDF 不可用：仅可查看笔记，请先重新关联 PDF')
    expect(withoutPdf).not.toContain('>复制 PDF 页链接</button>')
    expect(withoutPdf).not.toContain('>复制块引用</button>')
    expect(withoutPdf).toContain('旧版「## 高亮」条目仍可按页预览')

    const invalidPage = renderToStaticMarkup(
      createElement(HighlightsTab, {
        detail: detail({
          highlights: [{ ...referenceHighlight, page: 0 }],
          highlightCount: 1,
        }),
        onOpen: () => undefined,
        onCopyPdfPageLink: async () => undefined,
        onCopyHighlightBlockRef: async () => undefined,
      }),
    )
    expect(invalidPage).toContain('disabled=""')
    expect(invalidPage).toContain('页码不可用，暂不能回到原文')
    expect(invalidPage).not.toContain('>复制 PDF 页链接</button>')
  })

  it('renders the empty highlight state', () => {
    const html = renderToStaticMarkup(
      createElement(HighlightsTab, {
        detail: detail({ highlights: [] }),
        onOpen: () => undefined,
        onCopyPdfPageLink: async () => undefined,
        onCopyHighlightBlockRef: async () => undefined,
      }),
    )
    expect(html).toContain('还没有高亮。阅读时选中原文并保存的高亮，会按页码显示在这里。')
  })
})
