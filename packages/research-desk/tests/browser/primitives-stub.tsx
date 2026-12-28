/**
 * Minimal browser-test stand-in for DSH's shared UI primitives.
 *
 * The production client resolves `@deepseek-ai/dsh-client-ui-primitives` from
 * the Host page's baseline module table. Headless browser suites bundle the
 * client directly with esbuild and have no DSH shell, so they alias that import
 * here. These components keep the same visible semantics (roles, labels,
 * controlled values) without pulling DSH's stylesheet.
 */
import * as React from 'react'

type AnyProps = Record<string, unknown>

export function Button(props: AnyProps): React.ReactElement {
  const { children, variant: _variant, size: _size, icon: _icon, ...rest } = props
  return React.createElement('button', { type: 'button', ...rest }, children as React.ReactNode)
}

export function Tag(props: AnyProps): React.ReactElement {
  const { children, tone: _tone, ...rest } = props
  return React.createElement('span', rest, children as React.ReactNode)
}

export function Input(props: AnyProps): React.ReactElement {
  const { icon: _icon, className, ...rest } = props
  return React.createElement(
    'span',
    { className: typeof className === 'string' ? className : undefined },
    React.createElement('input', rest),
  )
}

export function Switch(props: AnyProps): React.ReactElement {
  const checked = props.checked === true
  const disabled = props.disabled === true
  return React.createElement(
    'button',
    {
      type: 'button',
      role: 'switch',
      'aria-label': props.label as string,
      'aria-checked': checked,
      disabled,
      onClick: () => {
        if (!disabled && typeof props.onChange === 'function') {
          ;(props.onChange as (next: boolean) => void)(!checked)
        }
      },
    },
    checked ? '开' : '关',
  )
}

export function SegmentedTabs(props: AnyProps): React.ReactElement {
  const items = (props.items ?? []) as Array<{ value: string; label: unknown; id: string }>
  return React.createElement(
    'div',
    { role: 'tablist', 'aria-label': props.label as string },
    items.map((item) =>
      React.createElement(
        'button',
        {
          key: item.value,
          type: 'button',
          role: 'tab',
          id: item.id,
          'aria-selected': props.value === item.value,
          onClick: () => {
            if (typeof props.onChange === 'function') {
              ;(props.onChange as (next: string) => void)(item.value)
            }
          },
        },
        item.label as React.ReactNode,
      ),
    ),
  )
}

export function SegmentedControl(props: AnyProps): React.ReactElement {
  const options = (props.options ?? []) as Array<{
    value: string
    label: string
    disabled?: boolean
  }>
  const disabled = props.disabled === true
  return React.createElement(
    'div',
    { role: 'tablist', 'aria-label': props.label as string },
    options.map((option) =>
      React.createElement(
        'button',
        {
          key: option.value,
          type: 'button',
          role: 'tab',
          'aria-selected': props.value === option.value,
          disabled: disabled || option.disabled === true,
          onClick: () => {
            if (!disabled && props.value !== option.value && typeof props.onChange === 'function') {
              ;(props.onChange as (next: string) => void)(option.value)
            }
          },
        },
        option.label,
      ),
    ),
  )
}

type StubMenuEntry =
  | { id: string; label?: React.ReactNode; disabled?: boolean }
  | { type: 'label'; id: string; text: string }
  | { type: 'separator'; id: string }

export function Menu(props: AnyProps): React.ReactElement {
  const items = (props.items ?? []) as StubMenuEntry[]
  const open = props.open === true
  return React.createElement(
    'span',
    { className: 'rd-menu-anchor', style: { position: 'relative', display: 'inline-flex' } },
    props.anchor as React.ReactNode,
    open
      ? React.createElement(
          'div',
          { role: 'menu', className: 'rd-menu-list' },
          items.map((item) => {
            if ('type' in item && item.type === 'separator') {
              return React.createElement('hr', { key: item.id })
            }
            if ('type' in item && item.type === 'label') {
              return React.createElement(
                'div',
                { key: item.id, role: 'presentation', className: 'rd-menu-label' },
                item.text,
              )
            }
            const entry = item as { id: string; label?: React.ReactNode; disabled?: boolean }
            return React.createElement(
              'button',
              {
                key: entry.id,
                type: 'button',
                role: 'menuitemradio',
                'aria-checked': props.selectedId === entry.id,
                'data-selected': props.selectedId === entry.id ? 'true' : undefined,
                disabled: entry.disabled === true,
                onClick: () => {
                  if (typeof props.onSelect === 'function') {
                    ;(props.onSelect as (id: string) => void)(entry.id)
                  }
                },
              },
              entry.label as React.ReactNode,
            )
          }),
        )
      : null,
  )
}
