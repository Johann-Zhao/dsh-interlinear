import * as React from 'react'
import type { ReadingStatus } from '../../shared/vault.js'
import type {
  WorkspaceDetail,
  WorkspaceProject,
  WorkspaceProjectRef,
} from '../../shared/workspace.js'
import { projectLabel, STATUS_VALUES } from './format.js'
import { needsResetPagePrompt } from './properties.js'
import { COLORS, MUTED_SMALL } from './view-theme.js'

const h = React.createElement

/** Reading CTA label for the focused paper header. */
export function continueReadingLabel(detail: Pick<WorkspaceDetail, 'lastPage'>): string {
  return detail.lastPage !== undefined && detail.lastPage > 1
    ? `继续阅读 · 第 ${detail.lastPage} 页`
    : '继续阅读'
}

/** Managed projects that can still be linked to this paper. */
export function projectCandidates(
  linked: readonly Pick<WorkspaceProjectRef, 'key'>[],
  projects: readonly WorkspaceProject[],
): WorkspaceProject[] {
  return projects.filter((project) => !linked.some((existing) => existing.key === project.key))
}

export function projectPanelEmptyMessage(projectsLoaded: boolean): string {
  return projectsLoaded ? '没有其他可关联的已有课题。' : '正在读取课题列表…'
}

export function canCreateProject(projectBusy: boolean, projectNewName: string): boolean {
  return !projectBusy && projectNewName.trim().length > 0
}

export interface ProjectPanelControls {
  projects: readonly WorkspaceProject[]
  projectsLoaded: boolean
  projectBusy: boolean
  projectNewName: string
  usePapersTemplate: boolean
  panelError: string | null
  onAddExisting: (key: string) => void
  onNewProjectNameChange: (value: string) => void
  onCreateProject: () => void
  onUsePapersTemplateChange: (checked: boolean) => void
}

export interface ProjectPanelProps extends ProjectPanelControls {
  detail: WorkspaceDetail
  incompatibleProjects: boolean
  open: boolean
}

/** Inline project link/create controls for one focused paper. Pure props, no state. */
export function ProjectPanel(props: ProjectPanelProps): React.ReactElement | null {
  if (!props.open || props.incompatibleProjects) return null
  const candidates = projectCandidates(props.detail.projects, props.projects)
  return h(
    'div',
    {
      id: 'lib-project-panel',
      style: {
        border: `1px solid ${COLORS.border}`,
        borderRadius: 8,
        padding: '8px 10px',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        background: COLORS.surface,
        minWidth: 0,
      },
    },
    candidates.length === 0
      ? h('div', { style: MUTED_SMALL }, projectPanelEmptyMessage(props.projectsLoaded))
      : h(
          'div',
          { style: { display: 'flex', gap: 6, flexWrap: 'wrap', minWidth: 0 } },
          ...candidates.map((project) =>
            h(
              'button',
              {
                key: project.key,
                type: 'button',
                className: 'lib-btn',
                disabled: props.projectBusy,
                title: project.key,
                onClick: () => props.onAddExisting(project.key),
                style: { whiteSpace: 'normal', textAlign: 'left' },
              },
              `+ ${projectLabel(project)}`,
            ),
          ),
        ),
    h(
      'div',
      { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', minWidth: 0 } },
      h('input', {
        id: 'lib-new-project-input',
        type: 'text',
        className: 'lib-input',
        value: props.projectNewName,
        placeholder: '新建课题名称',
        'aria-label': '新建课题名称',
        disabled: props.projectBusy,
        onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
          props.onNewProjectNameChange(event.target.value),
        onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault()
            props.onCreateProject()
          }
        },
        style: { flex: '1 1 150px', minWidth: 0 },
      }),
      h(
        'button',
        {
          type: 'button',
          className: 'lib-btn',
          disabled: props.projectBusy || props.projectNewName.trim().length === 0,
          onClick: () => props.onCreateProject(),
        },
        props.projectBusy ? '正在创建…' : '新建并关联',
      ),
    ),
    h(
      'label',
      {
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          fontSize: 12,
          color: COLORS.fg,
          lineHeight: 1.5,
          cursor: props.projectBusy ? 'default' : 'pointer',
          minWidth: 0,
        },
      },
      h('input', {
        type: 'checkbox',
        checked: props.usePapersTemplate,
        disabled: props.projectBusy,
        onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
          props.onUsePapersTemplateChange(event.target.checked),
      }),
      h(
        'span',
        { style: { minWidth: 0, overflowWrap: 'anywhere' } },
        '附上「本课题论文」动态清单（Bases）',
      ),
    ),
    h(
      'div',
      { style: MUTED_SMALL },
      '新建会在当前库的 Research/Projects 中创建课题笔记，并自动关联到这篇论文。勾选后模板会自带只读的关联论文表；课题正文仍由你在 Obsidian 中维护。',
    ),
    props.panelError !== null
      ? h(
          'div',
          {
            role: 'alert',
            style: {
              fontSize: 12,
              color: COLORS.danger,
              lineHeight: 1.55,
              overflowWrap: 'anywhere',
            },
          },
          props.panelError,
        )
      : null,
  )
}

export interface DetailHeaderProps {
  detail: WorkspaceDetail
  mutationBusy: boolean
  detailLoading: boolean
  projectBusy: boolean
  projectPanelOpen: boolean
  projectButtonRef: React.Ref<HTMLButtonElement>
  onOpen: (id: string) => void
  onOpenObsidian: (notePath: string) => void
  onRemoveProject: (key: string, title: string) => void
  onToggleProjectPanel: () => void
  onQuickStatus: (status: ReadingStatus) => void
  projectPanel: ProjectPanelControls
}

/** Focused-paper title, reading actions, linked project chips, project panel and quick status. */
export function DetailHeader(props: DetailHeaderProps): React.ReactElement {
  const { detail } = props
  const incompatibleProjects = detail.incompatibleFields.includes('projects')
  return h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 } },
    h(
      'h3',
      {
        style: {
          margin: 0,
          fontSize: 16,
          lineHeight: 1.45,
          overflowWrap: 'anywhere',
          wordBreak: 'break-word',
        },
      },
      detail.title,
    ),
    h(
      'div',
      { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', minWidth: 0 } },
      h(
        'button',
        {
          type: 'button',
          className: 'lib-btn lib-btn-primary',
          disabled: !detail.pdfAvailable,
          'aria-describedby': !detail.pdfAvailable ? 'lib-pdf-unavailable' : undefined,
          title: detail.pdfAvailable
            ? '打开阅读器继续阅读'
            : 'PDF 不可用：请先重新关联 PDF，或仅查看笔记',
          onClick: () => {
            if (detail.pdfAvailable) props.onOpen(detail.id)
          },
        },
        continueReadingLabel(detail),
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'lib-btn',
          title: '在 Obsidian 中打开这篇论文的笔记文件',
          onClick: () => props.onOpenObsidian(detail.notePath),
        },
        '在 Obsidian 打开',
      ),
      props.mutationBusy ? h('span', { role: 'status', style: MUTED_SMALL }, '正在保存…') : null,
      props.detailLoading
        ? h('span', { role: 'status', style: MUTED_SMALL }, '正在刷新详情…')
        : null,
    ),
    !detail.pdfAvailable
      ? h(
          'div',
          {
            id: 'lib-pdf-unavailable',
            style: { fontSize: 12, color: COLORS.muted, lineHeight: 1.55 },
          },
          '没有可用的 PDF：请先重新关联 PDF，或仅查看笔记。',
        )
      : null,
    h(
      'div',
      {
        role: 'group',
        'aria-label': '关联课题',
        style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', minWidth: 0 },
      },
      h('span', { style: { fontSize: 12, color: COLORS.muted } }, '课题'),
      detail.projects.length === 0
        ? h('span', { style: { fontSize: 12, color: COLORS.muted } }, '未关联')
        : detail.projects.map((project) =>
            h(
              'span',
              {
                key: project.key,
                className: 'lib-chip',
                style: {
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3,
                  maxWidth: '100%',
                  borderRadius: 999,
                  padding: '2px 4px 2px 9px',
                },
              },
              h(
                'span',
                { style: { minWidth: 0, overflowWrap: 'anywhere' } },
                projectLabel(project),
              ),
              h(
                'button',
                {
                  type: 'button',
                  'aria-label': `移除关联课题：${projectLabel(project)}`,
                  title: incompatibleProjects
                    ? '现有类型不兼容，在 Obsidian 修复'
                    : '移出课题（只移除链接，不删除课题笔记）',
                  disabled: incompatibleProjects || props.projectBusy || props.mutationBusy,
                  onClick: () => props.onRemoveProject(project.key, projectLabel(project)),
                  style: {
                    border: 0,
                    background: 'transparent',
                    padding: '0 3px',
                    color: 'inherit',
                    lineHeight: 1,
                    fontSize: 13,
                    flexShrink: 0,
                  },
                },
                '×',
              ),
            ),
          ),
      h(
        'button',
        {
          ref: props.projectButtonRef,
          type: 'button',
          className: 'lib-btn',
          'aria-expanded': props.projectPanelOpen,
          'aria-controls': 'lib-project-panel',
          disabled: incompatibleProjects || props.projectBusy,
          title: incompatibleProjects
            ? '现有类型不兼容，在 Obsidian 修复'
            : '关联已有课题或新建课题',
          onClick: props.onToggleProjectPanel,
          style: { padding: '2px 8px' },
        },
        props.projectPanelOpen ? '收起课题面板' : '+ 关联课题',
      ),
    ),
    incompatibleProjects
      ? h(
          'div',
          { style: { fontSize: 12, color: COLORS.danger, lineHeight: 1.55 } },
          '课题字段现有类型不兼容，在 Obsidian 修复后才能增删关联。',
        )
      : null,
    h(ProjectPanel, {
      detail,
      incompatibleProjects,
      open: props.projectPanelOpen,
      ...props.projectPanel,
    }),
    h(
      'div',
      {
        role: 'group',
        'aria-label': '阅读状态',
        style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', minWidth: 0 },
      },
      h('span', { style: { fontSize: 12, color: COLORS.muted } }, '状态'),
      ...STATUS_VALUES.map((status) =>
        h(
          'button',
          {
            key: status,
            type: 'button',
            className: 'lib-chip',
            'aria-pressed': detail.status === status,
            disabled: props.mutationBusy,
            title:
              status === '待读' && needsResetPagePrompt('待读', detail.lastPage)
                ? '退回待读会先询问是否同时重置上次页码'
                : `改为「${status}」`,
            onClick: () => props.onQuickStatus(status),
            style: { padding: '2px 10px', fontSize: 12 },
          },
          status,
        ),
      ),
    ),
  )
}
