import { type ComponentProps, createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  Banners,
  BaseAssetSection,
  baseAssetDescription,
  type ChromeUi,
  InfoPopover,
  Topbar,
} from '../../src/client/library/chrome.js'
import { formatVaultSource } from '../../src/client/library/format.js'
import type {
  ObsidianBaseStatus,
  WorkspacePageResult,
  WorkspaceProject,
} from '../../src/shared/workspace.js'

type ElementLike = { type?: unknown; props?: Record<string, unknown> }

function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node === null || typeof node !== 'object') return ''
  return textOf((node as ElementLike).props?.children)
}

function findElement(node: unknown, predicate: (element: ElementLike) => boolean): ElementLike {
  if (Array.isArray(node)) {
    for (const child of node) {
      try {
        return findElement(child, predicate)
      } catch {
        // continue siblings
      }
    }
    throw new Error('element not found')
  }
  if (node === null || typeof node !== 'object') throw new Error('element not found')
  const element = node as ElementLike
  if (predicate(element)) return element
  const children = element.props?.children
  if (children !== undefined) return findElement(children, predicate)
  throw new Error('element not found')
}

const base: ObsidianBaseStatus = {
  relativePath: 'Research/论文库.base',
  state: 'missing',
  canInstall: true,
  message: '尚未安装',
}

function ui(overrides: Partial<ChromeUi> = {}): ChromeUi {
  return {
    infoOpen: false,
    importOpen: false,
    queryLoading: false,
    queryError: null,
    focusNotice: null,
    notice: null,
    baseStatus: base,
    baseBusy: false,
    baseError: null,
    importBusy: false,
    importNotice: null,
    importError: null,
    ...overrides,
  }
}

const project: WorkspaceProject = {
  key: 'Research/Projects/agents',
  title: '智能体',
  managed: true,
  file: 'C:\\vault\\Research\\Projects\\agents.md',
}

function result(overrides: Partial<WorkspacePageResult> = {}): WorkspacePageResult {
  return {
    items: [],
    totalMatched: 3,
    totalAll: 12,
    facets: {
      status: { 待读: 7, 在读: 2, 已读: 3 },
      flags: { 'with-highlights': 4, 'with-summary': 5, 'needs-info': 1 },
      tags: [],
      projects: [],
    },
    nextCursor: null,
    snapshotId: 'snap',
    issues: [
      {
        code: 'pdf-missing',
        message: '缺少 PDF',
        severity: 'warning',
        noteRelativePath: 'Research/Papers/p1.md',
      },
      { code: 'id-missing', message: '阻断项', severity: 'blocking', id: 'p2' },
    ],
    projects: [project],
    vault: {
      root: 'C:\\vault\\library',
      researchRoot: 'C:\\vault\\library\\Research',
      source: 'setting',
      checkedAt: '2026-12-27T00:00:00.000Z',
    },
    ...overrides,
  }
}

function topbarProps(overrides: Partial<ComponentProps<typeof Topbar>> = {}) {
  return {
    ui: ui(),
    result: result(),
    draftQ: '读取草稿',
    layout: { topbarGap: 8, wide: true },
    hasConnection: true,
    infoButtonRef: { current: null },
    searchRef: { current: null },
    importButtonRef: { current: null },
    onToggleInfo: vi.fn(),
    onInfoClose: vi.fn(),
    onInstallBase: vi.fn(),
    onRefreshBase: vi.fn(),
    onSubmitSearch: vi.fn(),
    onSearchDraftChange: vi.fn(),
    onSearchCompositionStart: vi.fn(),
    onSearchCompositionEnd: vi.fn(),
    onSearchKeyDown: vi.fn(),
    onRefresh: vi.fn(),
    onToggleImportPanel: vi.fn(),
    renderImportPanel: vi.fn(() => createElement('span', { 'data-panel': 'import' }, 'IMPORT')),
    ...overrides,
  }
}

function bannerProps(overrides: Partial<ComponentProps<typeof Banners>> = {}) {
  return {
    ui: ui(),
    importProgress: '',
    importResult: null,
    hasResult: true,
    onClearImportError: vi.fn(),
    onClearFocusNotice: vi.fn(),
    onClearNotice: vi.fn(),
    onRetryQuery: vi.fn(),
    ...overrides,
  }
}

describe('R10 chrome: pure base description', () => {
  it('keeps every base state/busy description', () => {
    expect(baseAssetDescription(null, false)).toBe('尚未检查论文库 Base。')
    expect(baseAssetDescription(null, true)).toBe('正在检查论文库 Base…')
    expect(
      baseAssetDescription({ ...base, state: 'installed', canInstall: false }, false),
    ).toContain('已安装，内容与经验证模板一致')
    expect(
      baseAssetDescription({ ...base, state: 'modified', canInstall: false }, false),
    ).toContain('已有同名 Base，但内容与经验证模板不同')
    expect(
      baseAssetDescription(
        { ...base, state: 'blocked', canInstall: false, message: '版本不匹配' },
        false,
      ),
    ).toBe('未安装：版本不匹配')
    expect(baseAssetDescription({ ...base, state: 'missing', canInstall: true }, false)).toContain(
      '可选：在 Obsidian 中启用自带的 Bases 后',
    )
    expect(
      baseAssetDescription({ ...base, state: 'missing', canInstall: true }, true),
    ).not.toContain('尚未检查')
  })
})

describe('R10 chrome: BaseAssetSection and InfoPopover', () => {
  it('keeps install/refresh actions and error state wired to props', () => {
    const onInstall = vi.fn()
    const onRefresh = vi.fn()
    const enabled = renderToStaticMarkup(
      createElement(BaseAssetSection, {
        ui: { baseStatus: base, baseBusy: false, baseError: null },
        onInstall,
        onRefresh,
      }),
    )
    expect(enabled).toContain('Obsidian 原生论文库')
    expect(enabled).toContain('可选 · 模板已在 1.14.4 验证')
    expect(enabled).toContain('Research/论文库.base')
    expect(enabled).toContain('已有同名文件时不会覆盖')
    expect(enabled).toContain('安装论文库 Base')
    expect(enabled).not.toContain('正在安装…')
    expect(enabled).not.toContain('role="alert"')
    const tree = BaseAssetSection({
      ui: { baseStatus: base, baseBusy: false, baseError: null },
      onInstall,
      onRefresh,
    })
    const install = findElement(
      tree,
      (element) =>
        element.type === 'button' && textOf(element.props?.children).includes('安装论文库 Base'),
    )
    ;(install.props?.onClick as (() => void) | undefined)?.()
    expect(onInstall).toHaveBeenCalledTimes(1)

    const error = renderToStaticMarkup(
      createElement(BaseAssetSection, {
        ui: { baseStatus: null, baseBusy: false, baseError: '检查失败' },
        onInstall,
        onRefresh,
      }),
    )
    expect(error).toContain('尚未检查论文库 Base。')
    expect(error).toContain('role="alert"')
    expect(error).toContain('检查失败')
    expect(error).toContain('重新检查')
    const errorTree = BaseAssetSection({
      ui: { baseStatus: null, baseBusy: false, baseError: '检查失败' },
      onInstall,
      onRefresh,
    })
    const refresh = findElement(
      errorTree,
      (element) => element.type === 'button' && textOf(element.props?.children) === '重新检查',
    )
    ;(refresh.props?.onClick as (() => void) | undefined)?.()
    expect(onRefresh).toHaveBeenCalledTimes(1)

    const busy = renderToStaticMarkup(
      createElement(BaseAssetSection, {
        ui: { baseStatus: base, baseBusy: true, baseError: null },
        onInstall,
        onRefresh,
      }),
    )
    expect(busy).toContain('正在安装…')
    expect(busy).toContain('disabled=""')
  })

  it('renders vault info/issues plus base section and closes via backdrop/close button', () => {
    const onClose = vi.fn()
    const props = {
      ui: {
        baseStatus: { ...base, state: 'installed' as const, canInstall: false },
        baseBusy: false,
        baseError: null,
      },
      result: result(),
      onClose,
      onInstallBase: vi.fn(),
      onRefreshBase: vi.fn(),
    }
    const html = renderToStaticMarkup(createElement(InfoPopover, props))
    expect(html).toContain('id="lib-vault-info"')
    expect(html).toContain('role="dialog" aria-label="论文库信息"')
    expect(html).toContain('width:min(440px, calc(100vw - 24px))')
    expect(html).toContain('C:\\vault\\library')
    expect(html).toContain('C:\\vault\\library\\Research')
    expect(html).toContain(formatVaultSource('setting'))
    expect(html).toContain('12 篇')
    expect(html).toContain('2 项')
    expect(html).toContain('提醒：缺少 PDF')
    expect(html).toContain('阻断：阻断项')
    expect(html).toContain('Research/Papers/p1.md')
    expect(html).toContain('论文 p2')
    expect(html).toContain('Obsidian 原生论文库')
    expect(html).toContain('已安装，内容与经验证模板一致')
    const tree = InfoPopover(props) as ElementLike
    const close = findElement(
      tree,
      (element) => element.type === 'button' && textOf(element.props?.children) === '关闭',
    )
    ;(close.props?.onClick as (() => void) | undefined)?.()
    expect(onClose).toHaveBeenCalledTimes(1)

    const empty = renderToStaticMarkup(
      createElement(InfoPopover, {
        ...props,
        result: null,
        ui: { baseStatus: null, baseBusy: false, baseError: null },
      }),
    )
    expect(empty).toContain('尚未读取论文库')
    expect(empty).toContain('尚未读取')
    expect(empty).toContain('尚未检查论文库 Base。')
    expect(empty).not.toContain('Research 目录')
  })
})

describe('R10 chrome: Topbar and Banners interactions', () => {
  it('keeps topbar identities/ARIA and forwards search/composition/refresh/import callbacks', () => {
    const props = topbarProps()
    const html = renderToStaticMarkup(createElement(Topbar, props))
    expect(html).toContain('library <span')
    expect(html).toContain('>▾</span></button>')
    expect(html).toContain('aria-haspopup="dialog"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('aria-controls="lib-vault-info"')
    expect(html).toContain('role="search"')
    expect(html).toContain('value="读取草稿"')
    expect(html).toContain('placeholder="搜标题、作者、别名、标签或 DOI（Enter 提交）"')
    expect(html).toContain('aria-label="搜索论文"')
    expect(html).toContain('aria-controls="lib-paper-list"')
    expect(html).toContain('title="提交搜索（Enter）"')
    expect(html).toContain('>搜索</button>')
    expect(html).toContain('title="重新读取当前知识库的磁盘内容"')
    expect(html).toContain('>刷新</button>')
    expect(html).toContain('aria-controls="lib-import-menu"')
    expect(html).toContain('导入 <span')
    expect(html).not.toContain('IMPORT')

    const tree = Topbar(props)
    const info = findElement(
      tree,
      (element) => element.type === 'button' && textOf(element.props?.children).includes('library'),
    )
    ;(info.props?.onClick as (() => void) | undefined)?.()
    expect(props.onToggleInfo).toHaveBeenCalledTimes(1)
    const input = findElement(tree, (element) => element.props?.['aria-label'] === '搜索论文')
    ;(input.props?.onChange as ((event: { target: { value: string } }) => void) | undefined)?.({
      target: { value: '新草稿' },
    })
    expect(props.onSearchDraftChange).toHaveBeenCalledWith('新草稿')
    ;(input.props?.onCompositionStart as (() => void) | undefined)?.()
    ;(input.props?.onKeyDown as ((event: unknown) => void) | undefined)?.({ key: 'Enter' })
    ;(input.props?.onCompositionEnd as (() => void) | undefined)?.()
    expect(props.onSearchCompositionStart).toHaveBeenCalledTimes(1)
    expect(props.onSearchKeyDown).toHaveBeenCalledTimes(1)
    expect(props.onSearchCompositionEnd).toHaveBeenCalledTimes(1)
    const form = findElement(tree, (element) => element.type === 'form')
    ;(form.props?.onSubmit as ((event: { preventDefault: () => void }) => void) | undefined)?.({
      preventDefault: () => undefined,
    })
    expect(props.onSubmitSearch).toHaveBeenCalledTimes(1)
    const refresh = findElement(
      tree,
      (element) => element.type === 'button' && textOf(element.props?.children) === '刷新',
    )
    ;(refresh.props?.onClick as (() => void) | undefined)?.()
    expect(props.onRefresh).toHaveBeenCalledTimes(1)
    const importButton = findElement(
      tree,
      (element) => element.type === 'button' && textOf(element.props?.children).includes('导入'),
    )
    ;(importButton.props?.onClick as (() => void) | undefined)?.()
    expect(props.onToggleImportPanel).toHaveBeenCalledTimes(1)

    const loading = renderToStaticMarkup(
      createElement(Topbar, {
        ...props,
        ui: ui({ infoOpen: true, importOpen: true, queryLoading: true, baseStatus: null }),
        result: null,
        hasConnection: false,
      }),
    )
    expect(loading).toContain('论文库 <span')
    expect(loading).toContain('>刷新</button>')
    expect(loading).toContain('aria-expanded="true"')
    expect(loading).toContain('IMPORT')
    expect(loading).toContain('id="lib-vault-info"')
    expect(loading.match(/disabled=""/g)?.length).toBe(1)
  })

  it('renders every banner kind and routes close/retry actions to props', () => {
    const props = bannerProps({
      ui: ui({
        importBusy: true,
        importNotice: '队列说明',
        importError: '导入错误文本',
        queryError: '查询错误文本',
        queryLoading: true,
        focusNotice: { message: '焦点提示文本' },
        notice: { kind: 'success', text: '成功提示文本' },
      }),
      importProgress: '正在上传样例.pdf',
      importResult: createElement('span', { 'data-result': 'yes' }, 'RESULT'),
    })
    const html = renderToStaticMarkup(createElement(Banners, props))
    expect(html).toContain('正在上传样例.pdf')
    expect(html).toContain('RESULT')
    expect(html).toContain('导入失败：导入错误文本')
    expect(html).toContain('读取论文库失败：查询错误文本（仍显示上次成功读取的内容）')
    expect(html).toContain('焦点提示文本')
    expect(html).toContain('成功提示文本')
    expect(html.match(/role="status"/g)).toHaveLength(3)
    expect(html.match(/role="alert"/g)).toHaveLength(2)

    const tree = Banners(props) as ElementLike
    const clickText = (text: string): void => {
      const button = findElement(
        tree,
        (element) => element.type === 'button' && textOf(element.props?.children) === text,
      )
      ;(button.props?.onClick as (() => void) | undefined)?.()
    }
    clickText('关闭提示')
    clickText('重试')
    clickText('知道了')
    clickText('关闭')
    expect(props.onClearImportError).toHaveBeenCalledTimes(1)
    expect(props.onRetryQuery).toHaveBeenCalledTimes(1)
    expect(props.onClearFocusNotice).toHaveBeenCalledTimes(1)
    expect(props.onClearNotice).toHaveBeenCalledTimes(1)
    const retry = findElement(
      tree,
      (element) => element.type === 'button' && textOf(element.props?.children) === '重试',
    )
    expect(retry.props?.disabled).toBe(true)

    expect(renderToStaticMarkup(createElement(Banners, bannerProps()))).toBe('')
    const fallbackProgress = renderToStaticMarkup(
      createElement(
        Banners,
        bannerProps({ importProgress: '', ui: ui({ importNotice: '稍候提示' }) }),
      ),
    )
    expect(fallbackProgress).not.toContain('import-status')
    expect(fallbackProgress).toContain('稍候提示')
    const busyText = renderToStaticMarkup(
      createElement(Banners, bannerProps({ ui: ui({ importBusy: true }) })),
    )
    expect(busyText).toContain('正在导入，请稍候…')
  })
})
