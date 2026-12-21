/**
 * Pure page-level translation display decision, shared by the bilingual
 * side-by-side view, the Chinese single-page view, the toolbar and footers.
 */
import type { ParsedPage } from '../shared/documents.js'
import type { TranslatedPage } from '../shared/translate.js'
import { analyzePageStructure } from '../shared/translation-structure.js'
import type { TranslationLayoutReport } from './translation-page.js'
import { classifyPageRoles, type TranslationBlockRole } from './translation-roles.js'

export interface TranslationReadingUnit {
  /** Stable source block id (P0) or translation-unit id (P1). */
  id: string
  /** P1: parent parsed block id (for legacy highlight anchors). */
  parentId?: string
  role: TranslationBlockRole
  /** Full cached Chinese text; undefined when the unit has no translation yet. */
  zh?: string
  sourceText: string
  state: 'translated' | 'stale' | 'pending' | 'retained'
  /** Present in missingBlockIds while an older translation is still shown. */
  stale: boolean
  /** P1: structured Host unit (already a heading/paragraph; never merged here). */
  unitBacked?: boolean
  /** Internal source ids when several legacy single-line fragments form one reading paragraph. */
  sourceIds?: string[]
  /** Final destination after the page-level decision. */
  destination?: 'in-place' | 'continuous' | 'pending' | 'retained' | 'original' | 'aside'
}

export interface TranslationPageAnalysis {
  page: number
  mode: 'loading' | 'error' | 'original' | 'continuous' | 'in-place' | 'partial'
  /** Why the original page is shown instead of a translation. */
  originalReason?: 'references' | 'chinese' | 'empty' | 'preview'
  error?: string
  /** True when continuous Chinese replaced a failed in-place layout. */
  degraded: boolean
  pinned: boolean
  /** Every unit in reading order (retained headers omitted) for continuous display. */
  units: TranslationReadingUnit[]
  pendingIds: string[]
  staleIds: string[]
  failedIds: string[]
  placedIds: string[]
  retainedIds: string[]
  /** Legacy cache view: non-prose/figure-label blocks intentionally kept in the original. */
  retainedOriginalCount: number
  /** Short badge for the toolbar, e.g. 原位显示 / 连续译文 / 还有 N 段待译. */
  badge: string
  /** Footer / toolbar status sentence. */
  status: string
  /** Human-readable summary of in-place layout failures. */
  detail?: string
}

export interface TranslationPageAnalysisInput {
  page: ParsedPage
  translated?: TranslatedPage
  report?: TranslationLayoutReport
  pending: boolean
  error?: string
  /** Once the reader has scrolled/selected the continuous view, keep it. */
  pinnedContinuous?: boolean
  /** Single-page "temporarily view original page". */
  showOriginal?: boolean
  /** Average source chars per token estimate shown while translating. */
  tokenEstimate?: string
  /**
   * 原版对照 (docs/25): keep every block that passed the strict in-place check
   * in place and show only the conflicting blocks as numbered aside notes
   * instead of pushing the whole page into continuous text.
   */
  partialInPlace?: boolean
}

const REASON_LABEL: Record<string, string> = {
  'text-layer-not-ready': '文字层未就绪',
  'text-missing': '未找到对应原文',
  'text-ambiguous': '原文不唯一',
  'glyph-mismatch': '原文片段不完整',
  rotated: '旋转文字',
  'line-spacing': '行距过大',
  'column-jump': '跨栏或栏间不连续',
  'glyph-alignment': '字形对齐失败',
  'graphics-overlap': '与图形冲突',
  'erasure-incomplete': '擦除范围不完整',
  'bounds-outside': '超出可覆盖区域',
  unverified: '结构未确认',
  'off-page': '超出页面可读区域',
  'box-collision': '译文框碰撞',
  'fit-failed': '可读字号下容纳不足',
}

export function failureReasonLabel(reason: string | undefined): string {
  if (reason === undefined) return '原因未知'
  return REASON_LABEL[reason] ?? reason
}

/**
 * An in-place layout is complete only when every non-header expected entry is
 * actually in the placed id set (not merely "no failure" booleans).
 */
export function isTranslationLayoutComplete(report: TranslationLayoutReport): boolean {
  const expected = report.blocks.filter(
    (entry) => entry.role !== 'header' && entry.outcome !== 'retained',
  )
  if (expected.length === 0) return false
  const placed = new Set(
    report.blocks.filter((entry) => entry.outcome === 'placed').map((entry) => entry.id),
  )
  return (
    report.counts.failed === 0 &&
    report.counts.missing === 0 &&
    expected.every((entry) => placed.has(entry.id))
  )
}

function summarizeFailures(
  report: TranslationLayoutReport | undefined,
  failedIds: string[],
): string | undefined {
  if (report === undefined || failedIds.length === 0) return undefined
  const counts = new Map<string, number>()
  for (const block of report.blocks) {
    if (!failedIds.includes(block.id)) continue
    const label = failureReasonLabel(block.reason)
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  if (counts.size === 0) return undefined
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([label, count]) => `${label} ×${count}`)
    .join('、')
}

const CAPTION = /^\s*(?:fig(?:ure)?\.?|table)\s*\d+/i

function roleOf(
  report: TranslationLayoutReport | undefined,
  id: string,
  sourceText: string,
  inferred?: ReadonlyMap<string, TranslationBlockRole>,
): TranslationBlockRole {
  const entry = report?.blocks.find((block) => block.id === id)
  if (entry !== undefined) return entry.role
  // Before (or without) a measured text layer, infer title/heading/list roles
  // from the parsed page so cached Chinese can be typeset immediately.
  const fromPage = inferred?.get(id)
  if (fromPage !== undefined) return fromPage
  if (CAPTION.test(sourceText)) return 'caption'
  return 'body'
}

const SENTENCE_ENDING = /[.!?。！？:：;；]["'”’»)\]]*$/u
const LIST_OR_NUMBER_START = /^\s*(?:[•·▪◦●‣–—-]\s+|\d{1,2}[.)]\s+\p{Lu})/u

interface ReadingFragment {
  unit: TranslationReadingUnit
  lineIndex: number
  blockOrder: number
}

function mergeReadingFragments(fragments: readonly ReadingFragment[]): TranslationReadingUnit {
  const first = fragments[0]?.unit
  if (first === undefined) throw new Error('empty reading fragment group')
  let zh = ''
  let sourceText = ''
  const sourceIds: string[] = []
  for (const { unit } of fragments) {
    const part = (unit.zh ?? '').trim()
    if (zh !== '' && /[A-Za-z0-9]$/u.test(zh) && /^[A-Za-z0-9]/u.test(part)) zh += ' '
    zh += part
    if (sourceText !== '') sourceText += ' '
    sourceText += unit.sourceText.trim()
    sourceIds.push(...(unit.sourceIds ?? [unit.id]))
  }
  return {
    id: first.id,
    role: first.role,
    zh,
    sourceText,
    state: 'translated',
    stale: false,
    sourceIds,
  }
}

/**
 * Old whole-block caches sometimes store one physical text line per block
 * (e.g. page 1 abstracts). For the continuous reader, join consecutive
 * single-line body fragments that share a column, font size and normal line
 * rhythm and whose previous line has no sentence-ending punctuation / next
 * line has no paragraph indent. Internal ids are kept in `sourceIds` so
 * highlights still map. P1 structured units are never re-grouped; ambiguous
 * or unusual geometry keeps the original order.
 */
export function groupReadingUnits(
  units: readonly TranslationReadingUnit[],
  page: ParsedPage,
): TranslationReadingUnit[] {
  if (units.length < 2 || page.lines.length === 0 || page.blocks.length === 0) return [...units]
  const structure = analyzePageStructure(page)
  const blockOrder = new Map(page.blocks.map((block, index) => [block.id, index]))
  const eligible = new Map<string, ReadingFragment>()
  for (const unit of units) {
    if (unit.unitBacked === true) continue
    if (unit.role !== 'body' || unit.state !== 'translated' || unit.zh === undefined) continue
    const block = page.blocks.find((candidate) => candidate.id === unit.id)
    if (block === undefined) continue
    const ownedLines: number[] = []
    for (let index = 0; index < page.lines.length; index += 1) {
      const line = page.lines[index]
      if (line !== undefined && line.start >= block.start && line.end <= block.end)
        ownedLines.push(index)
    }
    if (ownedLines.length !== 1) continue
    const lineIndex = ownedLines[0]
    if (lineIndex === undefined) continue
    const layout = structure.lines[lineIndex]
    if (layout === undefined || layout.heading) continue
    eligible.set(unit.id, {
      unit,
      lineIndex,
      blockOrder: blockOrder.get(block.id) ?? -1,
    })
  }
  if (eligible.size === 0) return [...units]

  const canJoin = (left: ReadingFragment, right: ReadingFragment): boolean => {
    const a = structure.lines[left.lineIndex]
    const b = structure.lines[right.lineIndex]
    const aLine = page.lines[left.lineIndex]
    const bLine = page.lines[right.lineIndex]
    if (a === undefined || b === undefined || aLine === undefined || bLine === undefined)
      return false
    if (right.blockOrder <= left.blockOrder) return false
    if (a.column !== b.column) return false
    if (Math.abs(aLine.fontSize - bLine.fontSize) > structure.bodySize * 0.08) return false
    const gap = aLine.rect.y - (bLine.rect.y + bLine.rect.height)
    if (gap < -structure.bodySize * 0.25) return false
    if (gap > structure.normalGap + structure.bodySize * 0.42) return false
    const indent = bLine.rect.x - aLine.rect.x
    if (indent > structure.bodySize * 0.7) return false
    if (Math.abs(indent) > structure.bodySize * 2.2) return false
    const shared =
      Math.min(aLine.rect.x + aLine.rect.width, bLine.rect.x + bLine.rect.width) -
      Math.max(aLine.rect.x, bLine.rect.x)
    if (shared < Math.min(aLine.rect.width, bLine.rect.width) * 0.4) return false
    const previous = left.unit.sourceText.trim()
    const next = right.unit.sourceText.trim()
    if (previous === '' || next === '') return false
    if (SENTENCE_ENDING.test(previous)) return false
    if (LIST_OR_NUMBER_START.test(next)) return false
    return true
  }

  const merged: TranslationReadingUnit[] = []
  let group: ReadingFragment[] = []
  const flush = (): void => {
    if (group.length === 1) {
      const only = group[0]?.unit
      if (only !== undefined) merged.push(only)
    } else if (group.length > 1) {
      merged.push(mergeReadingFragments(group))
    }
    group = []
  }
  for (const unit of units) {
    const fragment = eligible.get(unit.id)
    if (fragment === undefined) {
      flush()
      merged.push(unit)
      continue
    }
    const previous = group.at(-1)
    if (previous === undefined) {
      group = [fragment]
    } else if (canJoin(previous, fragment)) {
      group.push(fragment)
    } else {
      flush()
      group = [fragment]
    }
  }
  flush()
  return merged
}

/**
 * Decide what the right-hand (Chinese) page must show. `report` only exists
 * after the current text layer has been measured; before that the reader
 * shows continuous Chinese or a loading placeholder — never a raw English
 * bitmap under an incomplete ink layer.
 */
export function analyzeTranslationPage(
  input: TranslationPageAnalysisInput,
): TranslationPageAnalysis {
  const {
    page,
    translated,
    report,
    pending,
    error,
    pinnedContinuous = false,
    showOriginal = false,
  } = input
  const empty = {
    page: page.page,
    degraded: false,
    pinned: pinnedContinuous,
    units: [] as TranslationReadingUnit[],
    pendingIds: [] as string[],
    staleIds: [] as string[],
    failedIds: [] as string[],
    placedIds: [] as string[],
    retainedIds: [] as string[],
    retainedOriginalCount: 0,
  }
  if (translated === undefined) {
    if (error !== undefined) {
      return {
        ...empty,
        mode: 'error',
        error,
        badge: '翻译失败',
        status: `翻译失败：${error}`,
      }
    }
    return {
      ...empty,
      mode: 'loading',
      badge: pending ? '正在翻译' : '待翻译',
      status: pending
        ? `正在翻译第 ${page.page} 页${input.tokenEstimate === undefined ? '' : `（${input.tokenEstimate}）`}`
        : `滚动到本页时翻译${input.tokenEstimate === undefined ? '' : `（${input.tokenEstimate}）`}`,
    }
  }
  const skip = translated.skipped
  const retainedOriginalCount = translated.retainedBlockIds?.length ?? 0
  const retainedNote = retainedOriginalCount > 0 ? ` · 保留原文 ${retainedOriginalCount} 块` : ''
  if (skip === 'references') {
    return {
      ...empty,
      mode: 'original',
      originalReason: 'references',
      badge: '原页 · 参考文献',
      status: '参考文献，已跳过翻译（可勾选“包含参考文献”）',
    }
  }
  if (skip === 'chinese') {
    return {
      ...empty,
      mode: 'original',
      originalReason: 'chinese',
      badge: '原页 · 中文',
      status: '原文已是中文，无需翻译',
    }
  }
  if (skip === 'empty') {
    return {
      ...empty,
      mode: 'original',
      originalReason: 'empty',
      badge: '原页 · 无可译文字',
      status: '此页无可译文字（无文字层，或仅含图表与公式）',
    }
  }
  if (showOriginal) {
    return {
      ...empty,
      mode: 'original',
      originalReason: 'preview',
      badge: '原页 · 临时查看',
      status: '正在临时查看原页；可切回连续译文',
    }
  }

  const translatedById = new Map(translated.blocks.map((block) => [block.id, block]))
  const missingSet = new Set(translated.missingBlockIds ?? [])
  const reportById = new Map((report?.blocks ?? []).map((block) => [block.id, block]))
  const units: TranslationReadingUnit[] = []
  const seen = new Set<string>()
  const unitBacked = translated.units !== undefined
  const missingUnitSet = new Set(translated.missingUnitIds ?? [])
  if (translated.units !== undefined) {
    // P1 structured units: ids/roles/order come straight from the Host; a unit
    // with old zh text that is still listed as missing is "stale, to update".
    for (const unit of translated.units) {
      const role = unit.role as TranslationBlockRole
      if (role === 'header' || seen.has(unit.id)) continue
      seen.add(unit.id)
      const zh = (unit.zh ?? '').trim()
      const hasText = zh !== ''
      const pendingMark = missingUnitSet.has(unit.id) || !hasText
      const stale = hasText && pendingMark
      const slice = page.text.slice(unit.start, unit.end).trim()
      units.push({
        id: unit.id,
        parentId: unit.parentId,
        role,
        unitBacked: true,
        ...(hasText ? { zh: unit.zh } : {}),
        sourceText: unit.sourceText ?? slice,
        state: !hasText ? 'pending' : stale ? 'stale' : 'translated',
        stale,
      })
    }
    for (const id of missingUnitSet) {
      if (seen.has(id)) continue
      seen.add(id)
      units.push({
        id,
        role: 'unknown',
        sourceText: '',
        state: 'pending',
        stale: false,
        unitBacked: true,
      })
    }
  } else {
    const inferredRoles = report === undefined ? classifyPageRoles(page) : undefined
    const pushUnit = (id: string, sourceText: string, role: TranslationBlockRole): void => {
      if (role === 'header' || seen.has(id)) return
      seen.add(id)
      const block = translatedById.get(id)
      const zh = block?.zh.trim() ?? ''
      const hasText = zh !== ''
      const stale = missingSet.has(id) && hasText
      units.push({
        id,
        role,
        ...(hasText ? { zh: block?.zh } : {}),
        sourceText,
        state: !hasText ? 'pending' : stale ? 'stale' : 'translated',
        stale,
      })
    }
    for (const source of page.blocks) {
      const block = translatedById.get(source.id)
      if (block === undefined && !missingSet.has(source.id)) continue
      const sourceText = block?.sourceText ?? source.text
      pushUnit(source.id, sourceText, roleOf(report, source.id, sourceText, inferredRoles))
    }
    // Translations whose source block is no longer part of the parsed page must
    // still be visible (never silently dropped during a schema transition).
    for (const block of translated.blocks) {
      if (seen.has(block.id)) continue
      if (reportById.get(block.id)?.role === 'header') continue
      if (!page.blocks.some((source) => source.id === block.id)) {
        pushUnit(
          block.id,
          block.sourceText ?? '',
          roleOf(report, block.id, block.sourceText ?? '', inferredRoles),
        )
      }
    }
  }
  const headerIds = new Set(
    (report?.blocks ?? []).filter((block) => block.role === 'header').map((block) => block.id),
  )
  const pendingSet = new Set<string>()
  if (unitBacked) {
    for (const id of missingUnitSet) pendingSet.add(id)
  } else {
    for (const id of missingSet) if (!headerIds.has(id)) pendingSet.add(id)
  }
  for (const unit of units) if (unit.state === 'pending') pendingSet.add(unit.id)
  const pendingIds = [...pendingSet]
  const staleIds = units.filter((unit) => unit.stale).map((unit) => unit.id)
  const placedIds: string[] = []
  const failedIds: string[] = []
  const retainedIds: string[] = []
  for (const entry of report?.blocks ?? []) {
    if (entry.role === 'header') retainedIds.push(entry.id)
    else if (entry.outcome === 'placed') placedIds.push(entry.id)
    else if (entry.outcome === 'failed') failedIds.push(entry.id)
  }
  const pendingCount = pendingIds.length
  const staleNote = staleIds.length > 0 ? '沿用旧译文，待更新' : undefined
  const readingUnits = groupReadingUnits(units, page)
  const withDestination = (destination: 'in-place' | 'continuous'): TranslationReadingUnit[] =>
    readingUnits.map((unit) => ({
      ...unit,
      destination:
        destination === 'in-place'
          ? 'in-place'
          : unit.state === 'pending'
            ? 'pending'
            : 'continuous',
    }))

  // No measured layout yet (text layer loading / page not rastered): show
  // readable continuous Chinese right away instead of an English bitmap.
  if (report === undefined) {
    const base = pendingCount > 0 ? `连续译文 · 还有 ${pendingCount} 段待译` : '连续译文'
    return {
      ...empty,
      units: withDestination('continuous'),
      pendingIds,
      staleIds,
      failedIds,
      placedIds,
      retainedIds,
      mode: 'continuous',
      pinned: pinnedContinuous,
      retainedOriginalCount,
      badge: pendingCount > 0 ? `还有 ${pendingCount} 段待译` : '连续译文',
      status:
        pendingCount > 0
          ? `第 ${page.page} 页 · ${base}${staleNote === undefined ? '' : `（${staleNote}）`}${retainedNote}`
          : `第 ${page.page} 页 · 连续译文（文字层就绪后自动核验原位）${retainedNote}`,
    }
  }

  // Expected translatable entries are every non-header report row. A legacy
  // cache can contain only a repeated running header on a references page (or
  // an otherwise untranslatable page); never claim "原位显示" with zero body
  // blocks actually placed.
  const expectedEntries = (report.blocks ?? []).filter(
    (entry) => entry.role !== 'header' && entry.outcome !== 'retained',
  )
  if (expectedEntries.length === 0) {
    if (translated.hasReferences === true && translated.includeReferences !== true) {
      return {
        ...empty,
        mode: 'original',
        originalReason: 'references',
        badge: '原页 · 参考文献',
        status: '参考文献，已跳过翻译（可勾选“包含参考文献”）',
      }
    }
    return {
      ...empty,
      mode: 'original',
      originalReason: 'empty',
      badge: '原页 · 无可译正文',
      status: '本页无可译正文（缓存中没有可放置的译文）',
    }
  }
  const placedSet = new Set(placedIds)
  const failedSet = new Set(failedIds)
  // Only claim in-place when the placed id set covers every expected entry.
  // Anything pending/failed is handled by the existing branches; an entry that
  // is neither placed nor pending/failed is conservatively treated as failed.
  for (const entry of expectedEntries) {
    if (placedSet.has(entry.id) || failedSet.has(entry.id) || pendingSet.has(entry.id)) continue
    failedIds.push(entry.id)
    failedSet.add(entry.id)
  }
  const allPlaced = expectedEntries.every((entry) => placedSet.has(entry.id))
  const detail = summarizeFailures(report, failedIds)
  const degraded = failedIds.length > 0
  if (pendingCount === 0 && !degraded && allPlaced && !pinnedContinuous) {
    return {
      ...empty,
      units: withDestination('in-place'),
      pendingIds,
      staleIds,
      failedIds,
      placedIds,
      retainedIds,
      mode: 'in-place',
      pinned: false,
      retainedOriginalCount,
      badge: '原位显示',
      status: `第 ${page.page} 页 · 译文已缓存 · 原位显示${retainedNote}`,
    }
  }
  // 原版对照局部冲突：通过的区块继续原位，冲突区保留原像素并以编号旁注
  // 展示中文（默认展开）。只有当某条阅读单元同时横跨原位成功与失败的源块时
  // 才放弃局部模式，避免同一段译文在两处出现。
  if (
    input.partialInPlace === true &&
    pendingCount === 0 &&
    degraded &&
    placedIds.length > 0 &&
    !pinnedContinuous
  ) {
    const destinationOf = (unit: TranslationReadingUnit): 'in-place' | 'aside' | 'pending' => {
      if (unit.state === 'pending') return 'pending'
      const internal = unit.sourceIds ?? [unit.id]
      const placedInside = internal.some((id) => placedSet.has(id))
      const failedInside = internal.some((id) => failedSet.has(id)) || failedSet.has(unit.id)
      if (failedInside && !placedInside) return 'aside'
      if (failedInside && placedInside) return 'pending'
      return 'in-place'
    }
    const unitsWithDestination = readingUnits.map((unit) => ({
      ...unit,
      destination: destinationOf(unit),
    }))
    const mixed = readingUnits.some(
      (unit) => unit.state !== 'pending' && destinationOf(unit) === 'pending',
    )
    const asideCount = unitsWithDestination.filter((unit) => unit.destination === 'aside').length
    if (!mixed && asideCount > 0) {
      return {
        ...empty,
        units: unitsWithDestination,
        pendingIds,
        staleIds,
        failedIds,
        placedIds,
        retainedIds,
        mode: 'partial',
        pinned: false,
        degraded: true,
        retainedOriginalCount,
        ...(detail === undefined ? {} : { detail }),
        badge: `部分原位 · ${asideCount} 条旁注`,
        status: `第 ${page.page} 页 · 原位显示 ${placedIds.length} 块，${asideCount} 处冲突以旁注展示${
          detail === undefined ? '' : `（${detail}）`
        }${retainedNote}`,
      }
    }
  }
  const failedPending = pendingCount > 0
  let badge: string
  if (failedPending) badge = `还有 ${pendingCount} 段待译`
  else if (degraded) badge = '已切换为连续译文'
  else badge = '连续译文'
  let status: string
  if (failedPending) {
    status = `第 ${page.page} 页 · 译文已缓存 · 连续译文 · 还有 ${pendingCount} 段待译${staleNote === undefined ? '' : `（${staleNote}）`}`
  } else if (degraded) {
    status = `第 ${page.page} 页 · 已切换为连续译文（原位排版未达标${detail === undefined ? '' : `：${detail}`}）`
  } else {
    status = `第 ${page.page} 页 · 译文已缓存 · 连续译文（保持当前阅读位置）`
  }
  if (error !== undefined && failedPending) status = `${status} · 翻译中断：${error}`
  status = `${status}${retainedNote}`
  return {
    ...empty,
    units: withDestination('continuous'),
    pendingIds,
    staleIds,
    failedIds,
    placedIds,
    retainedIds,
    mode: 'continuous',
    pinned: pinnedContinuous,
    degraded,
    retainedOriginalCount,
    ...(detail === undefined ? {} : { detail }),
    badge,
    status,
  }
}

/**
 * The single compact status shown in the translation toolbar: "正在翻译 · 还剩
 * 3 段" / "已完成" / "2 段待重试". Layout-failure details belong in 更多 → 排版详情.
 */
export function translationToolbarState(
  analysis: TranslationPageAnalysis | undefined,
  waiting: boolean,
  error: string | undefined,
  layout: 'reflow' | 'original',
): { label: string; tone: 'ok' | 'busy' | 'warn' } {
  if (analysis === undefined) return { label: '正在准备…', tone: 'ok' }
  if (analysis.mode === 'error') return { label: '翻译失败', tone: 'warn' }
  if (analysis.mode === 'loading') {
    if (waiting) return { label: '正在翻译…', tone: 'busy' }
    return error === undefined
      ? { label: '待翻译', tone: 'warn' }
      : { label: '翻译失败', tone: 'warn' }
  }
  if (analysis.mode === 'original') return { label: analysis.badge, tone: 'ok' }
  if (analysis.mode === 'partial') return { label: analysis.badge, tone: 'warn' }
  const pending = analysis.pendingIds.length
  if (pending > 0) {
    if (waiting) return { label: `正在翻译 · 还剩 ${pending} 段`, tone: 'busy' }
    if (error !== undefined) return { label: `${pending} 段待重试`, tone: 'warn' }
    return { label: `${pending} 段待译`, tone: 'warn' }
  }
  if (error !== undefined) return { label: '翻译失败', tone: 'warn' }
  if (layout === 'reflow') return { label: '已完成', tone: 'ok' }
  if (analysis.mode === 'in-place') return { label: '原位显示', tone: 'ok' }
  if (analysis.degraded) return { label: '已切换为连续译文', tone: 'warn' }
  return { label: '已完成', tone: 'ok' }
}

export interface InPlaceSelectionBox {
  id: string
  parentId?: string
  sourceIds: string[]
  source: string
  translated: string
  lines: string[]
  bounds: { left: number; top: number; width: number; height: number }
  eraseRects: { left: number; top: number; width: number; height: number }[]
  lineHeight: number
  fontSize: number
  heading: boolean
  title: boolean
  caption: boolean
  fontFamily: string
}

/**
 * Selection/highlight metadata for continuous-reading units. They have no
 * in-place geometry, but share the same id/source/zh mapping as placed boxes.
 */
export function continuousSelectionBoxes(analysis: TranslationPageAnalysis): InPlaceSelectionBox[] {
  return analysis.units.flatMap((unit) => {
    const zh = unit.zh?.trim() ?? ''
    if (zh === '') return []
    return [
      {
        id: unit.id,
        ...(unit.parentId === undefined ? {} : { parentId: unit.parentId }),
        sourceIds:
          unit.sourceIds ?? (unit.parentId === undefined ? [unit.id] : [unit.id, unit.parentId]),
        source: unit.sourceText,
        translated: zh,
        lines: [zh],
        bounds: { left: 0, top: 0, width: 0, height: 0 },
        eraseRects: [],
        lineHeight: 1,
        fontSize: 1,
        heading: unit.role === 'heading' || unit.role === 'title',
        title: unit.role === 'title',
        caption: unit.role === 'caption',
        fontFamily: '',
      },
    ]
  })
}
