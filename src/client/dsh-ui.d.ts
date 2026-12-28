/**
 * Runtime-provided DSH browser modules. The Web client keeps
 * `@deepseek-ai/dsh-client-ui-primitives` in its baseline module table
 * (`immediately: true`), so the bundle only carries this type declaration and
 * resolves the implementation from the Host page at runtime.
 */
declare const __RD_PACKAGE_NAME__: string

declare module '@deepseek-ai/dsh-client-ui-primitives' {
  export function Switch(p: {
    checked: boolean
    onChange: (next: boolean) => void
    label: string
    disabled?: boolean
    title?: string
    className?: string
    autoFocus?: boolean
    describedBy?: string
  }): import('react').ReactNode

  export interface SegmentedTab<V extends string = string> {
    value: V
    label: import('react').ReactNode
    id: string
    panelId: string
  }

  export function SegmentedTabs<V extends string>(p: {
    items: readonly [SegmentedTab<V>, ...SegmentedTab<V>[]]
    value: V
    onChange: (value: V) => void
    label: string
    className?: string
    size?: 'sm' | 'md'
  }): import('react').ReactNode

  export interface SegmentedControlOption<V extends string = string> {
    value: V
    label: string
    disabled?: boolean
    title?: string
  }

  export function SegmentedControl<V extends string>(p: {
    id: string
    value: V
    options: readonly SegmentedControlOption<V>[]
    onChange: (next: V) => void
    label: string
    disabled?: boolean
    className?: string
  }): import('react').ReactNode

  export function Button(
    p: {
      variant?: 'primary' | 'ghost' | 'outline' | 'toolbar'
      size?: 'md' | 'sm'
      icon?: import('react').ReactNode
      className?: string
      children?: import('react').ReactNode
    } & import('react').ButtonHTMLAttributes<HTMLButtonElement>,
  ): import('react').ReactNode

  export function Tag(p: {
    tone?: 'outline' | 'solid' | 'neutral' | 'quiet' | 'success' | 'info' | 'warning' | 'danger'
    className?: string
    children?: import('react').ReactNode
  }): import('react').ReactNode

  export function Input(
    p: {
      icon?: import('react').ReactNode
      className?: string
    } & import('react').InputHTMLAttributes<HTMLInputElement>,
  ): import('react').ReactNode

  export interface MenuItem {
    id: string
    label: import('react').ReactNode
    disabled?: boolean
    danger?: boolean
    icon?: import('react').ReactNode
    shortcut?: { keys: readonly string[]; aria?: string }
    submenu?: readonly MenuEntry[]
  }

  export interface MenuSeparator {
    type: 'separator'
    id: string
  }

  export interface MenuLabel {
    type: 'label'
    id: string
    text: string
  }

  export type MenuEntry = MenuItem | MenuSeparator | MenuLabel

  export function Menu(p: {
    open: boolean
    anchor: import('react').ReactNode
    items?: readonly MenuEntry[]
    children?: import('react').ReactNode
    selectedId?: string
    selectedIds?: readonly string[]
    onSelect?: (id: string) => void
    onClose: () => void
    align?: 'start' | 'end'
    side?: 'bottom' | 'top' | 'right'
    portal?: boolean
    autoFocus?: boolean
    closeOnPointerLeave?: boolean
    dense?: boolean
    compact?: boolean
    selection?: 'check' | 'fill'
    minWidthFromAnchor?: boolean
    className?: string
    listClassName?: string
  }): import('react').ReactNode
}
