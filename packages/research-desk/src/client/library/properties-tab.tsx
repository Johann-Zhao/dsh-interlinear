import * as React from 'react'
import type { ReadingStatus } from '../../shared/vault.js'
import type {
  EditableProperty,
  PropertyConflict,
  WorkspaceDetail,
  WorkspaceProject,
} from '../../shared/workspace.js'
import { PROPERTY_LABELS, projectLabel, STATUS_VALUES } from './format.js'
import {
  formatConflictValue,
  type PropertyFormErrors,
  type PropertyFormValues,
  propertyFormFromDetail,
  sameFormValues,
} from './properties.js'
import { COLORS, MUTED_SMALL } from './view-theme.js'

const h = React.createElement

export type EditableTextField = 'title' | 'aliases' | 'authors' | 'year' | 'venue' | 'doi' | 'tags'

export interface PropertiesTabProps {
  detail: WorkspaceDetail
  managedProjects: readonly WorkspaceProject[]
  formId: string | null
  formValue: PropertyFormValues | null
  formInitial: PropertyFormValues | null
  formBase: Record<string, unknown> | null
  formErrors: PropertyFormErrors
  formBusy: boolean
  formError: string | null
  conflicts: readonly PropertyConflict[] | null
  onFieldChange: (field: EditableTextField, value: string) => void
  onToggleProject: (key: string) => void
  onStatusChange: (status: ReadingStatus) => void
  onCopyDraft: (field: EditableProperty, value: unknown) => Promise<void>
  onReload: () => Promise<void>
  onSave: () => Promise<void>
  onReset: () => void
  onDismissConflicts: () => void
}

/** Editable metadata form (conflict panel, typed fields and validation). */
export function PropertiesTab(props: PropertiesTabProps): React.ReactElement {
  const {
    detail,
    formId,
    formValue,
    formInitial,
    formBase,
    formErrors,
    formBusy,
    formError,
    conflicts,
    onFieldChange,
    onToggleProject,
    onStatusChange,
    onCopyDraft,
    onReload,
    onSave,
    onReset,
    onDismissConflicts,
  } = props
  const formReady =
    formId === detail.id && formValue !== null && formBase !== null && formInitial !== null
  const form = formReady ? (formValue as PropertyFormValues) : propertyFormFromDetail(detail)
  const initial = formReady ? (formInitial as PropertyFormValues) : form
  const dirty = formReady && !sameFormValues(form, initial)
  const incompatible = new Set<string>(detail.incompatibleFields)
  const managedProjects = props.managedProjects
  const managedKeys = new Set(managedProjects.map((project) => project.key))
  const hasUnmanaged = detail.projects.some((project) => !managedKeys.has(project.key))
  const projectsDisabled = incompatible.has('projects') || hasUnmanaged
  const fieldId = (field: string): string => `lib-prop-${field}`
  const projectChoices: Array<{ key: string; title: string; managed: boolean }> = [
    ...managedProjects.map((project) => ({
      key: project.key,
      title: projectLabel(project),
      managed: true,
    })),
    ...detail.projects
      .filter((project) => !managedKeys.has(project.key))
      .map((project) => ({ key: project.key, title: projectLabel(project), managed: false })),
  ]
  const describedBy = (field: EditableProperty, extraHint?: string): string | undefined => {
    const ids: string[] = []
    if (incompatible.has(field) || extraHint !== undefined) ids.push(`${fieldId(field)}-hint`)
    if (formErrors[field] !== undefined) ids.push(`${fieldId(field)}-error`)
    return ids.length > 0 ? ids.join(' ') : undefined
  }
  const fieldShell = (
    field: EditableProperty,
    control: React.ReactNode,
    hint?: string,
  ): React.ReactElement => {
    const bad = incompatible.has(field)
    const error = formErrors[field]
    return h(
      'div',
      { key: field, style: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 } },
      h(
        'label',
        { htmlFor: fieldId(field), style: { fontSize: 12, fontWeight: 600, color: COLORS.fg } },
        PROPERTY_LABELS[field],
      ),
      control,
      bad
        ? h(
            'div',
            {
              id: `${fieldId(field)}-hint`,
              style: { fontSize: 12, color: COLORS.danger, lineHeight: 1.5 },
            },
            '现有类型不兼容，在 Obsidian 修复',
          )
        : hint !== undefined
          ? h('div', { id: `${fieldId(field)}-hint`, style: MUTED_SMALL }, hint)
          : null,
      error !== undefined
        ? h(
            'div',
            {
              id: `${fieldId(field)}-error`,
              role: 'alert',
              style: { fontSize: 12, color: COLORS.danger, lineHeight: 1.5 },
            },
            error,
          )
        : null,
    )
  }
  const textField = (
    field: EditableTextField,
    options: {
      multiline?: boolean
      rows?: number
      placeholder?: string
      inputMode?: 'numeric' | 'text'
      hint?: string
    },
  ): React.ReactElement => {
    const shared = {
      id: fieldId(field),
      className: options.multiline === true ? 'lib-input lib-textarea' : 'lib-input',
      value: form[field],
      placeholder: options.placeholder,
      disabled: incompatible.has(field) || formBusy || !formReady,
      'aria-invalid': formErrors[field] !== undefined ? true : undefined,
      'aria-describedby': describedBy(field, options.hint),
      style: { width: '100%', minWidth: 0 },
    }
    const control =
      options.multiline === true
        ? h('textarea', {
            ...shared,
            rows: options.rows ?? 3,
            onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) =>
              onFieldChange(field, event.target.value),
          })
        : h('input', {
            ...shared,
            type: 'text',
            inputMode: options.inputMode === 'numeric' ? 'numeric' : undefined,
            onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
              onFieldChange(field, event.target.value),
          })
    return fieldShell(field, control, options.hint)
  }

  const conflictPanel =
    conflicts !== null && conflicts.length > 0
      ? h(
          'div',
          {
            role: 'alert',
            'aria-label': '保存冲突',
            style: {
              border: `1px solid ${COLORS.danger}`,
              background: 'rgba(207,34,46,0.06)',
              borderRadius: 8,
              padding: '8px 10px',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              minWidth: 0,
            },
          },
          h(
            'strong',
            { style: { fontSize: 13, color: COLORS.danger } },
            '保存时发现内容已被修改，未写入你的草稿',
          ),
          h(
            'div',
            { style: { fontSize: 12, color: COLORS.muted, lineHeight: 1.6 } },
            '以下字段的当前值与你的草稿不同。草稿已保留，不会自动覆盖；请复制你的值，或重新载入丢弃草稿。',
          ),
          ...conflicts.map((conflict) =>
            h(
              'div',
              {
                key: conflict.field,
                style: {
                  borderTop: `1px solid ${COLORS.border}`,
                  paddingTop: 6,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 3,
                  minWidth: 0,
                },
              },
              h(
                'div',
                { style: { fontWeight: 600, fontSize: 12 } },
                PROPERTY_LABELS[conflict.field] ?? conflict.field,
              ),
              h(
                'div',
                {
                  style: {
                    fontSize: 12,
                    overflowWrap: 'anywhere',
                    whiteSpace: 'pre-wrap',
                    lineHeight: 1.55,
                  },
                },
                `当前值：${formatConflictValue(conflict.field, conflict.current)}`,
              ),
              h(
                'div',
                {
                  style: {
                    fontSize: 12,
                    overflowWrap: 'anywhere',
                    whiteSpace: 'pre-wrap',
                    lineHeight: 1.55,
                  },
                },
                `你的值：${formatConflictValue(conflict.field, conflict.draft)}`,
              ),
              h(
                'div',
                null,
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'lib-btn',
                    disabled: formBusy,
                    onClick: () => void onCopyDraft(conflict.field, conflict.draft),
                  },
                  `复制我的值（${PROPERTY_LABELS[conflict.field] ?? conflict.field}）`,
                ),
              ),
            ),
          ),
          h(
            'div',
            { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
            h(
              'button',
              {
                type: 'button',
                className: 'lib-btn',
                disabled: formBusy,
                onClick: () => onDismissConflicts(),
              },
              '先保留草稿继续编辑',
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'lib-btn lib-btn-danger',
                disabled: formBusy,
                onClick: () => void onReload(),
              },
              '重新载入（丢弃草稿）',
            ),
          ),
        )
      : null

  const projectsBlock = h(
    'div',
    { key: 'projects', style: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 } },
    h(
      'div',
      {
        id: `${fieldId('projects')}-label`,
        style: { fontSize: 12, fontWeight: 600, color: COLORS.fg },
      },
      PROPERTY_LABELS.projects,
    ),
    h(
      'div',
      {
        id: fieldId('projects'),
        role: 'group',
        'aria-labelledby': `${fieldId('projects')}-label`,
        'aria-describedby': describedBy('projects'),
        style: { display: 'flex', gap: 6, flexWrap: 'wrap', minWidth: 0 },
      },
      projectChoices.length === 0
        ? h(
            'span',
            { style: MUTED_SMALL },
            '还没有可选的课题。可在右栏上方通过「关联课题」新建课题。',
          )
        : projectChoices.map((project) => {
            const on = form.projects.includes(project.key)
            return h(
              'button',
              {
                key: project.key,
                type: 'button',
                className: 'lib-chip',
                'aria-pressed': on,
                disabled: projectsDisabled || formBusy || !formReady,
                title: project.key,
                onClick: () => onToggleProject(project.key),
                style: { padding: '2px 9px', fontSize: 12, opacity: project.managed ? 1 : 0.7 },
              },
              `${on ? '✓' : '+'} ${project.title}`,
            )
          }),
    ),
    incompatible.has('projects')
      ? h(
          'div',
          {
            id: `${fieldId('projects')}-hint`,
            style: { fontSize: 12, color: COLORS.danger, lineHeight: 1.5 },
          },
          '现有类型不兼容，在 Obsidian 修复',
        )
      : hasUnmanaged
        ? h(
            'div',
            { style: { ...MUTED_SMALL, lineHeight: 1.55 } },
            '存在未解析的外部课题链接，暂不能在表单中编辑课题；请先用右栏上方的课题控件移除，或在 Obsidian 中修复。',
          )
        : h('div', { style: MUTED_SMALL }, '点选或取消课题；也可用右栏上方控件增删。'),
    formErrors.projects !== undefined
      ? h(
          'div',
          {
            id: `${fieldId('projects')}-error`,
            role: 'alert',
            style: { fontSize: 12, color: COLORS.danger },
          },
          formErrors.projects,
        )
      : null,
  )

  return h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 } },
    h(
      'form',
      {
        noValidate: true,
        onSubmit: (event: React.FormEvent<HTMLFormElement>) => {
          event.preventDefault()
          void onSave()
        },
        style: { display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 },
      },
      conflictPanel,
      formError !== null
        ? h(
            'div',
            {
              role: 'alert',
              style: {
                border: `1px solid ${COLORS.danger}`,
                borderRadius: 6,
                padding: '6px 8px',
                fontSize: 12,
                color: COLORS.danger,
                lineHeight: 1.55,
                overflowWrap: 'anywhere',
              },
            },
            formError,
          )
        : null,
      textField('title', { placeholder: '论文题名' }),
      textField('aliases', {
        multiline: true,
        rows: 2,
        placeholder: '一行一个别名',
        hint: '一行一个；会用于搜索。',
      }),
      textField('authors', {
        multiline: true,
        rows: 3,
        placeholder: '一行一位作者',
        hint: '一行一位作者；留空表示作者待补。',
      }),
      textField('year', {
        placeholder: '四位整数，留空表示未知',
        inputMode: 'numeric',
        hint: '留空表示年份未知（保存为 null）。',
      }),
      textField('venue', { placeholder: '期刊或会议名称，留空表示未知' }),
      textField('doi', { placeholder: '例如 10.xxxx/xxxxx，留空表示未知' }),
      textField('tags', {
        multiline: true,
        rows: 3,
        placeholder: '一行一个标签，可省略 #',
        hint: '一行一个标签，保存时会去掉开头的 #。',
      }),
      projectsBlock,
      fieldShell(
        'status',
        h(
          'select',
          {
            id: fieldId('status'),
            className: 'lib-input',
            value: form.status,
            disabled: incompatible.has('status') || formBusy || !formReady,
            'aria-invalid': formErrors.status !== undefined ? true : undefined,
            'aria-describedby': describedBy(
              'status',
              '退回待读时，如果上次读到第 2 页及以后，会先询问是否同时重置上次页码。',
            ),
            onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
              onStatusChange(event.target.value as ReadingStatus),
            style: { width: '100%', maxWidth: 200 },
          },
          ...STATUS_VALUES.map((status) => h('option', { key: status, value: status }, status)),
        ),
        '退回待读时，如果上次读到第 2 页及以后，会先询问是否同时重置上次页码。',
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            gap: 8,
            alignItems: 'center',
            flexWrap: 'wrap',
            paddingTop: 2,
          },
        },
        h(
          'button',
          {
            type: 'submit',
            className: 'lib-btn lib-btn-primary',
            disabled: !dirty || formBusy || !formReady,
          },
          formBusy ? '正在保存…' : '保存属性',
        ),
        dirty
          ? h(
              'button',
              {
                type: 'button',
                className: 'lib-btn',
                disabled: formBusy,
                onClick: onReset,
              },
              '放弃修改',
            )
          : null,
        !dirty && formReady ? h('span', { style: MUTED_SMALL }, '没有未保存的更改') : null,
      ),
      h(
        'div',
        { style: MUTED_SMALL },
        '只提交有改动的字段，每个字段附带本次读取时的 base。修改题名只改 frontmatter 的 title，不会改动笔记 ID、文件路径或手写一级标题。',
      ),
    ),
    h(
      'section',
      {
        'aria-label': '文件与诊断',
        style: {
          marginTop: 2,
          paddingTop: 10,
          borderTop: `1px solid ${COLORS.border}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          minWidth: 0,
        },
      },
      h(
        'h4',
        { style: { margin: 0, fontSize: 12, fontWeight: 600, color: COLORS.muted } },
        '文件与诊断',
      ),
      h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 } },
        h('span', { style: MUTED_SMALL }, '笔记相对路径'),
        h('span', { className: 'lib-mono' }, detail.noteRelativePath),
      ),
      h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 } },
        h('span', { style: MUTED_SMALL }, '笔记实际路径'),
        h('span', { className: 'lib-mono' }, detail.notePath),
      ),
      h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 } },
        h('span', { style: MUTED_SMALL }, 'PDF 相对路径'),
        h('span', { className: 'lib-mono' }, detail.pdfRelativePath ?? '未找到可用 PDF'),
      ),
      detail.pdfPath !== undefined
        ? h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 } },
            h('span', { style: MUTED_SMALL }, 'PDF 实际路径'),
            h('span', { className: 'lib-mono' }, detail.pdfPath),
          )
        : null,
      h(
        'div',
        { style: MUTED_SMALL },
        `PDF 状态：${detail.pdfAvailable ? '可用' : '不可用（仍可查看笔记）'}`,
      ),
      detail.issues.length === 0
        ? h('div', { style: MUTED_SMALL }, '未发现这篇笔记的诊断问题。')
        : h(
            'ul',
            {
              style: {
                margin: 0,
                paddingLeft: 16,
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              },
            },
            ...detail.issues.map((issue, index) =>
              h(
                'li',
                {
                  key: `${issue.code}-${index}`,
                  style: {
                    fontSize: 12,
                    color: issue.severity === 'blocking' ? COLORS.danger : COLORS.muted,
                    overflowWrap: 'anywhere',
                    lineHeight: 1.55,
                  },
                },
                `${issue.severity === 'blocking' ? '阻断' : '提醒'}：${issue.message}${issue.noteRelativePath !== undefined ? `（${issue.noteRelativePath}）` : ''}`,
              ),
            ),
          ),
    ),
  )
}
