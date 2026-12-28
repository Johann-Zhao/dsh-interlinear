import { type ComponentProps, createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  canCreateProject,
  continueReadingLabel,
  DetailHeader,
  ProjectPanel,
  projectCandidates,
  projectPanelEmptyMessage,
} from '../../src/client/library/detail-header.js'
import type { WorkspaceDetail, WorkspaceProject } from '../../src/shared/workspace.js'

const project: WorkspaceProject = {
  key: 'Research/Projects/agents',
  title: '智能体',
  managed: true,
  file: 'C:\\vault\\Research\\Projects\\agents.md',
}
const second: WorkspaceProject = {
  key: 'Research/Projects/robotics',
  title: '机器人学',
  managed: true,
  file: 'C:\\vault\\Research\\Projects\\robotics.md',
}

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
    projects: [project],
    status: '在读',
    lastPage: 3,
    summaryState: 'none',
    hasSummary: false,
    highlightCount: 0,
    notePath: 'C:\\vault\\Research\\Papers\\p1\\p1.md',
    noteRelativePath: 'Research/Papers/p1/p1.md',
    pdfPath: 'C:\\vault\\Research\\Papers\\p1\\p1.pdf',
    pdfRelativePath: 'Research/Papers/p1/p1.pdf',
    pdfAvailable: true,
    incompatibleFields: [],
    issues: [],
    summary: { state: 'none', hasContent: false, markdown: '' },
    highlights: [],
    note: { hasMyNotesSection: false },
    related: [],
    bases: { title: 'Paper <One>', status: '在读' },
    ...overrides,
  }
}

function controls(overrides: Partial<ComponentProps<typeof ProjectPanel>> = {}) {
  return {
    detail: detail(),
    incompatibleProjects: false,
    open: true,
    projects: [project, second],
    projectsLoaded: true,
    projectBusy: false,
    projectNewName: '',
    usePapersTemplate: false,
    panelError: null,
    onAddExisting: vi.fn(),
    onNewProjectNameChange: vi.fn(),
    onCreateProject: vi.fn(),
    onUsePapersTemplateChange: vi.fn(),
    ...overrides,
  }
}

function headerProps(overrides: Partial<ComponentProps<typeof DetailHeader>> = {}) {
  const { detail: panelDetail, incompatibleProjects, open, ...projectPanel } = controls()
  void panelDetail
  void incompatibleProjects
  void open
  return {
    detail: detail(),
    mutationBusy: false,
    detailLoading: false,
    projectBusy: false,
    projectPanelOpen: false,
    projectButtonRef: { current: null },
    onOpen: vi.fn(),
    onOpenObsidian: vi.fn(),
    onRemoveProject: vi.fn(),
    onToggleProjectPanel: vi.fn(),
    onQuickStatus: vi.fn(),
    projectPanel,
    ...overrides,
  }
}

describe('E06 detail header: pure decisions', () => {
  it('formats the continue-reading label with and without a saved page > 1', () => {
    expect(continueReadingLabel({})).toBe('继续阅读')
    expect(continueReadingLabel({ lastPage: 1 })).toBe('继续阅读')
    expect(continueReadingLabel({ lastPage: 2 })).toBe('继续阅读 · 第 2 页')
    expect(continueReadingLabel({ lastPage: 17 })).toBe('继续阅读 · 第 17 页')
  })

  it('filters only unlinked managed projects and keeps catalog order', () => {
    expect(projectCandidates(detail().projects, [project, second])).toEqual([second])
    expect(projectCandidates([], [project, second])).toEqual([project, second])
    expect(projectCandidates([project, second], [project, second])).toEqual([])
    expect(projectPanelEmptyMessage(true)).toBe('没有其他可关联的已有课题。')
    expect(projectPanelEmptyMessage(false)).toBe('正在读取课题列表…')
  })

  it('enables project creation only when idle and the trimmed name is nonempty', () => {
    expect(canCreateProject(false, '新课题')).toBe(true)
    expect(canCreateProject(false, '  bounded  ')).toBe(true)
    expect(canCreateProject(false, '   ')).toBe(false)
    expect(canCreateProject(false, '')).toBe(false)
    expect(canCreateProject(true, '新课题')).toBe(false)
  })
})

describe('E06 detail header: extracted static views', () => {
  it('renders the focused title, reading/Obsidian actions, project chips and quick status', () => {
    const html = renderToStaticMarkup(createElement(DetailHeader, headerProps()))
    expect(html).toContain('Paper &lt;One&gt;')
    expect(html).toContain('继续阅读 · 第 3 页')
    expect(html).toContain('title="打开阅读器继续阅读"')
    expect(html).toContain('在 Obsidian 打开')
    expect(html).toContain('title="在 Obsidian 中打开这篇论文的笔记文件"')
    expect(html).toContain('role="group" aria-label="关联课题"')
    expect(html).toContain('智能体')
    expect(html).toContain('aria-label="移除关联课题：智能体"')
    expect(html).toContain('title="移出课题（只移除链接，不删除课题笔记）"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('aria-controls="lib-project-panel"')
    expect(html).toContain('+ 关联课题')
    expect(html).toContain('role="group" aria-label="阅读状态"')
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1)
    expect(html).toContain('title="改为「已读」"')
    expect(html).not.toContain('id="lib-project-panel"')
    expect(html).not.toContain('正在保存…')
    expect(html).not.toContain('正在刷新详情…')
  })

  it('keeps unavailable-PDF, busy/loading statuses and unlinked project copy explicit', () => {
    const html = renderToStaticMarkup(
      createElement(
        DetailHeader,
        headerProps({
          detail: detail({ pdfAvailable: false, lastPage: 1, projects: [] }),
          mutationBusy: true,
          detailLoading: true,
        }),
      ),
    )
    expect(html).toContain('继续阅读</button>')
    expect(html).toContain('disabled=""')
    expect(html).toContain('aria-describedby="lib-pdf-unavailable"')
    expect(html).toContain('title="PDF 不可用：请先重新关联 PDF，或仅查看笔记"')
    expect(html).toContain('id="lib-pdf-unavailable"')
    expect(html).toContain('没有可用的 PDF：请先重新关联 PDF，或仅查看笔记。')
    expect(html).toContain('>未关联</span>')
    expect(html).toContain('正在保存…')
    expect(html).toContain('正在刷新详情…')
    expect(html.match(/role="status"/g)).toHaveLength(2)
  })

  it('disables project controls and omits the panel for incompatible project fields', () => {
    const html = renderToStaticMarkup(
      createElement(
        DetailHeader,
        headerProps({
          detail: detail({ incompatibleFields: ['projects'] }),
          projectPanelOpen: true,
        }),
      ),
    )
    expect(html).toContain('title="现有类型不兼容，在 Obsidian 修复"')
    expect(html).toContain('课题字段现有类型不兼容，在 Obsidian 修复后才能增删关联。')
    expect(html).toContain('aria-expanded="true"')
    expect(html).toContain('收起课题面板')
    expect(html).not.toContain('id="lib-project-panel"')
  })

  it('renders existing project candidates and create controls with live disabled rules', () => {
    const html = renderToStaticMarkup(
      createElement(ProjectPanel, controls({ projectNewName: '   ', panelError: '创建失败示例' })),
    )
    expect(html).toContain('id="lib-project-panel"')
    expect(html).toContain('title="Research/Projects/robotics"')
    expect(html).toContain('+ 机器人学')
    expect(html).not.toContain('+ 智能体')
    expect(html).toContain('id="lib-new-project-input"')
    expect(html).toContain('placeholder="新建课题名称"')
    expect(html).toContain('aria-label="新建课题名称"')
    expect(html).toContain('value="   "')
    expect(html).toContain('附上「本课题论文」动态清单（Bases）')
    expect(html).toContain('role="alert"')
    expect(html).toContain('创建失败示例')
    expect(html).toContain('<button type="button" class="lib-btn" disabled="">新建并关联</button>')
    expect(html).toContain('title="Research/Projects/robotics"')
  })

  it('renders busy create copy, checked template and both empty-candidate messages', () => {
    const busy = renderToStaticMarkup(
      createElement(
        ProjectPanel,
        controls({ projectNewName: '新课题', projectBusy: true, usePapersTemplate: true }),
      ),
    )
    expect(busy).toContain('>正在创建…</button>')
    expect(busy).toContain('checked=""')
    expect(busy).toContain('cursor:default')
    expect(busy).not.toContain('创建失败示例')
    const loadedEmpty = renderToStaticMarkup(
      createElement(ProjectPanel, controls({ projects: [project] })),
    )
    expect(loadedEmpty).toContain('没有其他可关联的已有课题。')
    const loading = renderToStaticMarkup(
      createElement(ProjectPanel, controls({ projects: [], projectsLoaded: false })),
    )
    expect(loading).toContain('正在读取课题列表…')
    expect(renderToStaticMarkup(createElement(ProjectPanel, controls({ open: false })))).toBe('')
    expect(
      renderToStaticMarkup(createElement(ProjectPanel, controls({ incompatibleProjects: true }))),
    ).toBe('')
  })
})
