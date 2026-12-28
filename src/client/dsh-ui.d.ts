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
}
