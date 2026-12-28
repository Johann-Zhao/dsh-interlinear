import type { CSSProperties } from 'react'

/** Shared design tokens and text styles for the library workspace view modules. */
export const COLORS = {
  fg: 'var(--dsw-alias-label-primary, #1f2328)',
  muted: 'var(--dsw-alias-label-secondary, #57606a)',
  border: 'var(--dsw-alias-border-default, rgba(31, 35, 40, 0.15))',
  surface: 'var(--dsw-alias-bg-surface, rgba(127, 127, 127, 0.06))',
  accent: 'var(--dsw-alias-brand-primary, #1f6feb)',
  solid: 'var(--dsw-alias-bg-base, #fff)',
  danger: 'var(--dsw-alias-label-danger, #cf222e)',
  success: 'var(--dsw-alias-label-success, #1a7f37)',
  hover: 'rgba(127,127,127,0.08)',
} as const

export const MUTED_SMALL: CSSProperties = {
  fontSize: 11,
  color: COLORS.muted,
  lineHeight: 1.5,
}
export const SMALL_TEXT: CSSProperties = {
  fontSize: 12,
  color: COLORS.muted,
  lineHeight: 1.6,
}
export const SECTION_TITLE: CSSProperties = { margin: 0, fontSize: 13, fontWeight: 600 as const }
export const SECTION_ROW: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  flexWrap: 'wrap',
  minWidth: 0,
}
export const NOTE_SECTION: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  minWidth: 0,
  paddingBottom: 12,
  borderBottom: `1px solid ${COLORS.border}`,
}
