import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { PaperRows, rowDomId, statusBadgeStyle } from '../../src/client/library/list-rows.js'
import { COLORS } from '../../src/client/library/view-theme.js'
import type { WorkspacePaper } from '../../src/shared/workspace.js'

function paper(id: string, overrides: Partial<WorkspacePaper> = {}): WorkspacePaper {
  return {
    id,
    title: `Paper <${id}>`,
    authors: ['Ada Lovelace', 'Alan Turing'],
    aliases: [],
    year: 2024,
    venue: 'Journal',
    doi: '10.1000/test',
    tags: ['ml'],
    projects: [],
    status: '待读',
    lastPage: 7,
    pageCount: 10,
    summaryState: 'none',
    hasSummary: false,
    highlightCount: 0,
    notePath: `C:\\vault\\Research\\Papers\\${id}\\${id}.md`,
    noteRelativePath: `Research/Papers/${id}/${id}.md`,
    pdfAvailable: false,
    incompatibleFields: [],
    issues: [],
    ...overrides,
  }
}

describe('E06 list rows: pure helpers', () => {
  it('keeps stable row/menu DOM ids and original status badge colours', () => {
    expect(rowDomId('p051')).toBe('lib-row-p051')
    expect(statusBadgeStyle('已读')).toEqual({
      color: 'var(--dsw-alias-label-success, #1a7f37)',
      background: 'rgba(26,127,55,0.10)',
    })
    expect(statusBadgeStyle('在读')).toEqual({
      color: COLORS.accent,
      background: 'rgba(31,111,235,0.10)',
    })
    expect(statusBadgeStyle('待读')).toEqual({
      color: COLORS.muted,
      background: COLORS.surface,
    })
  })
})

describe('E06 list rows: extracted static markup', () => {
  it('keeps selection/focus/meta and per-row menu accessibility tied to props', () => {
    const items = [
      paper('p1', { status: '在读', highlightCount: 2, hasSummary: true, summaryState: 'ai' }),
      paper('p2', { status: '已读', lastPage: 10 }),
    ]
    const html = renderToStaticMarkup(
      createElement(PaperRows, {
        items,
        selection: {
          focusedId: 'p1',
          selectedIds: ['p1', 'p2'],
          anchorId: 'p1',
        },
        openMenuPaperId: 'p2',
        onRowClick: vi.fn(),
        onOpen: vi.fn(),
        onRowKeyDown: vi.fn(),
        onRowContextMenu: vi.fn(),
        onRowMenuButton: vi.fn(),
      }),
    )
    expect(html).toContain('id="lib-row-p1"')
    expect(html).toContain('id="lib-row-p2"')
    expect(html.match(/role="option"/g)).toHaveLength(2)
    expect(html.match(/aria-controls="lib-detail-pane"/g)).toHaveLength(2)
    expect(html.match(/aria-selected="true"/g)).toHaveLength(2)
    expect(html).toContain('data-focused="true"')
    expect(html).toContain('data-focused="false"')
    expect(html).toContain('title="单击预览，双击或按 Enter 继续阅读"')
    expect(html).toContain('Paper &lt;p1&gt;')
    expect(html).toContain('Paper &lt;p2&gt;')
    expect(html).toContain('>在读</span>')
    expect(html).toContain('>已读</span>')
    expect(html).toContain('Ada Lovelace')
    expect(html).toContain('2024')
    expect(html).toContain('上次第 7 / 10 页')
    expect(html).toContain('上次第 10 / 10 页')
    expect(html).toContain('id="lib-more-p1"')
    expect(html).toContain('id="lib-more-p2"')
    expect(html).toContain('aria-label="更多操作：Paper &lt;p1&gt;"')
    expect(html).toContain('aria-haspopup="menu"')
    expect(html).toContain('aria-expanded="true"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('aria-controls="lib-row-menu"')
    expect(html.match(/aria-controls="lib-row-menu"/g)).toHaveLength(1)
    expect(html.match(/>⋯<\/button>/g)).toHaveLength(2)
  })

  it('marks only matching selected/unselected rows without synthetic options', () => {
    const html = renderToStaticMarkup(
      createElement(PaperRows, {
        items: [paper('only')],
        selection: { focusedId: undefined, selectedIds: [], anchorId: undefined },
        onRowClick: vi.fn(),
        onOpen: vi.fn(),
        onRowKeyDown: vi.fn(),
        onRowContextMenu: vi.fn(),
        onRowMenuButton: vi.fn(),
      }),
    )
    expect(html).toContain('aria-selected="false"')
    expect(html).toContain('data-focused="false"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('aria-controls="lib-row-menu"')
    expect(html).toContain('>待读</span>')
    expect(
      renderToStaticMarkup(
        createElement(PaperRows, {
          items: [],
          selection: { focusedId: undefined, selectedIds: [], anchorId: undefined },
          onRowClick: vi.fn(),
          onOpen: vi.fn(),
          onRowKeyDown: vi.fn(),
          onRowContextMenu: vi.fn(),
          onRowMenuButton: vi.fn(),
        }),
      ),
    ).toBe('<div style="min-width:0"></div>')
  })
})
