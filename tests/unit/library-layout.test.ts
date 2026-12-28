import { describe, expect, it } from 'vitest'
import {
  formatDetailEmptyHint,
  formatMatchCount,
  LIBRARY_NARROW_MAX_WIDTH,
  LIBRARY_WIDE_MIN_WIDTH,
  libraryListEmptyCopy,
  planLibraryColumns,
  planLibraryFooter,
} from '../../src/client/library/layout'

describe('L05 library container layout planning', () => {
  it('uses three columns at wide container widths and falls back to wide before measuring', () => {
    for (const width of [LIBRARY_WIDE_MIN_WIDTH, 1366, 1440, null, undefined]) {
      const plan = planLibraryColumns(width)
      expect(plan.mode, String(width)).toBe('three')
      expect(plan.columns, String(width)).toBe(3)
      expect(plan.wide, String(width)).toBe(true)
      expect(plan.narrow, String(width)).toBe(false)
      expect(plan.compact, String(width)).toBe(false)
      expect(plan.gridTemplateColumns).toBe('196px minmax(0, 1fr) 340px')
      expect(plan.gap).toBe(12)
      expect(plan.panePadding).toBe(12)
    }
  })

  it('uses two columns between the narrow and wide thresholds', () => {
    for (const width of [LIBRARY_WIDE_MIN_WIDTH - 1, 960, 900, LIBRARY_NARROW_MAX_WIDTH]) {
      const plan = planLibraryColumns(width)
      expect(plan.mode, String(width)).toBe('two')
      expect(plan.columns, String(width)).toBe(2)
      expect(plan.wide, String(width)).toBe(false)
      expect(plan.narrow, String(width)).toBe(false)
      expect(plan.compact, String(width)).toBe(false)
      expect(plan.gridTemplateColumns).toBe('minmax(0, 1fr) 340px')
      expect(plan.gap).toBe(12)
    }
  })

  it('switches to a compact single column below the narrow threshold', () => {
    for (const width of [LIBRARY_NARROW_MAX_WIDTH - 1, 600, 0, -10, Number.NaN]) {
      const plan = planLibraryColumns(width)
      expect(plan.mode, String(width)).toBe('one')
      expect(plan.columns, String(width)).toBe(1)
      expect(plan.wide, String(width)).toBe(false)
      expect(plan.narrow, String(width)).toBe(true)
      expect(plan.compact, String(width)).toBe(true)
      expect(plan.gridTemplateColumns).toBe('minmax(0, 1fr)')
      expect(plan.gap).toBe(8)
      expect(plan.panePadding).toBe(10)
      expect(plan.topbarGap).toBe(6)
    }
  })

  it('adapts between wide, compact and back when the container width changes', () => {
    const wide = planLibraryColumns(1400)
    const compact = planLibraryColumns(520)
    const medium = planLibraryColumns(880)
    const wideAgain = planLibraryColumns(1024)
    expect([wide.columns, medium.columns, compact.columns, wideAgain.columns]).toEqual([3, 2, 1, 3])
    expect([wide.compact, medium.compact, compact.compact, wideAgain.compact]).toEqual([
      false,
      false,
      true,
      false,
    ])
  })
})

describe('L05 deduplicated counts and footer', () => {
  it('reports only the current match count in the list header', () => {
    expect(formatMatchCount(0)).toBe('匹配 0 篇')
    expect(formatMatchCount(3)).toBe('匹配 3 篇')
    expect(formatMatchCount(120)).toBe('匹配 120 篇')
    expect(formatMatchCount(-4)).toBe('匹配 0 篇')
    expect(formatMatchCount(Number.NaN)).toBe('匹配 0 篇')
    expect(formatMatchCount(3)).not.toContain('全库')
  })

  it('shows loaded-range text only when another page exists', () => {
    expect(planLibraryFooter(50, 120, true)).toEqual({
      show: true,
      text: '已加载 50 / 共 120 篇',
    })
    expect(planLibraryFooter(100, 120, true)).toEqual({
      show: true,
      text: '已加载 100 / 共 120 篇',
    })
    // Complete results, no cursor, or a stale cursor at the end stay quiet.
    expect(planLibraryFooter(50, 50, false)).toEqual({ show: false, text: '' })
    expect(planLibraryFooter(120, 120, true)).toEqual({ show: false, text: '' })
    expect(planLibraryFooter(50, 120, false)).toEqual({ show: false, text: '' })
    expect(planLibraryFooter(100, 50, true)).toEqual({ show: false, text: '' })
  })
})

describe('L05 compact empty-state copy', () => {
  it('keeps empty list states to a short next step without multi-line placeholder copy', () => {
    const library = libraryListEmptyCopy('empty-library')
    expect(library).toEqual({ title: '论文库还是空的', hint: '导入 PDF 开始整理论文。' })

    const filtered = libraryListEmptyCopy('filter-empty')
    expect(filtered.title).toBe('没有匹配的论文')
    expect(filtered.hint).toContain('清除筛选')
    expect(filtered.hint).toContain('搜索')

    expect(libraryListEmptyCopy('no-results')).toEqual({
      title: '暂时没有可显示的论文',
      hint: '请重试读取。',
    })
    expect(libraryListEmptyCopy('no-connection').hint).toBe('连接恢复后会自动读取。')
    expect(libraryListEmptyCopy('loading')).toEqual({ title: '正在读取论文库…', hint: '' })
    expect(libraryListEmptyCopy('error', '网络断开')).toEqual({
      title: '读取论文库失败',
      hint: '网络断开',
    })
    expect(libraryListEmptyCopy('error')).toEqual({
      title: '读取论文库失败',
      hint: '请稍后重试。',
    })
    for (const state of [
      'no-connection',
      'loading',
      'error',
      'empty-library',
      'filter-empty',
      'no-results',
    ] as const) {
      const copy = libraryListEmptyCopy(state)
      expect(copy.hint).not.toContain('\n')
      expect(copy.title.length).toBeLessThanOrEqual(16)
    }
  })

  it('renders the empty detail as one-line next-step guidance', () => {
    expect(formatDetailEmptyHint(true)).toBe('从左侧选择论文查看详情')
    expect(formatDetailEmptyHint(false)).toBe('导入 PDF 后即可查看论文详情')
    expect(formatDetailEmptyHint(true)).not.toContain('\n')
  })
})
