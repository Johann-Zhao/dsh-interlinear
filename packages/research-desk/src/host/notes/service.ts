/** Reading notes: 5C card body + claims.json, with the human-field gate (FR-NOTE-01/03). */
import fs from 'node:fs/promises'
import path from 'node:path'
import { appError } from '../../shared/errors.js'
import type { PaperRecord, PassRecord, ReadingState } from '../../shared/library.js'
import type { BinderStats, VerifiedClaim } from '../evidence/binder.js'
import type { LibraryStore } from '../store/library.js'
import { paperClaimsPath } from '../store/paths.js'

export interface FiveCSnapshot {
  category: string
  context: VerifiedClaim[]
  contributions: VerifiedClaim[]
  stats?: BinderStats
  promptVersion?: string
}

export interface HumanNotes {
  /** One-sentence judgement of the method's validity (human only). */
  correctness?: string
  /** Clarity judgement (human only). */
  clarity?: string
  /** read | skip | maybe */
  decision?: 'read' | 'skip' | 'maybe'
  /** Answers to the six questions (human only). */
  sixQuestions?: string
  /** One-sentence take-away (human only). */
  takeHome?: string
}

export interface SaveNotesInput {
  id: string
  fiveC?: FiveCSnapshot
  human?: HumanNotes
  nextStep?: string
  /** Append one pass record (duration, model, prompt version) for provenance. */
  pass?: PassRecord
  /** Advance the reading state after saving (enforces the gate). */
  advanceTo?: ReadingState
}

export interface ClaimFile {
  schema: 1
  claims: VerifiedClaim[]
  stats?: BinderStats
  promptVersion?: string
  savedAt: string
}

export interface SavedNotes {
  record: PaperRecord
  body: string
  claimsPath?: string
}

const HUMAN_FIELD_MAP: Array<{ key: keyof HumanNotes; gate: string }> = [
  { key: 'correctness', gate: 'correctness' },
  { key: 'clarity', gate: 'clarity' },
  { key: 'decision', gate: 'decision' },
  { key: 'sixQuestions', gate: 'six_questions' },
  { key: 'takeHome', gate: 'take_home' },
]

function citationLine(claim: VerifiedClaim): string {
  return `- [p${claim.page}] ${claim.text}\n  > ${claim.quote.replace(/\n/g, ' ')}`
}

export function renderNotesBody(input: {
  record: PaperRecord
  fiveC?: FiveCSnapshot
  human?: HumanNotes
  nextStep?: string
}): string {
  const lines: string[] = [`# ${input.record.title}`, '']
  if (input.fiveC !== undefined) {
    lines.push('## 速览卡（第一遍）', '', `### Category`, input.fiveC.category, '')
    lines.push('### Context')
    lines.push(
      ...(input.fiveC.context.length === 0
        ? ['（AI 未给出可回链的背景条目）']
        : input.fiveC.context.map(citationLine)),
    )
    lines.push('', '### Contributions')
    lines.push(
      ...(input.fiveC.contributions.length === 0
        ? ['（AI 未给出可回链的贡献条目）']
        : input.fiveC.contributions.map(citationLine)),
    )
    lines.push('')
  }
  lines.push('## 我的判断（人写，AI 不可代写）', '')
  lines.push(`### Correctness`, input.human?.correctness?.trim() || '（待填）', '')
  lines.push(`### Clarity`, input.human?.clarity?.trim() || '（待填）', '')
  lines.push(
    `### 读 / 不读`,
    input.human?.decision === undefined ? '（待填：read / skip / maybe）' : input.human.decision,
    '',
  )
  if (input.human?.sixQuestions !== undefined && input.human.sixQuestions.trim().length > 0) {
    lines.push('## 六问（人写）', '', input.human.sixQuestions.trim(), '')
  }
  if (input.human?.takeHome !== undefined && input.human.takeHome.trim().length > 0) {
    lines.push('## Take-home', '', input.human.takeHome.trim(), '')
  }
  lines.push('## 下一步', '', input.nextStep?.trim() || '（待定）', '')
  return `${lines.join('\n').trimEnd()}\n`
}

/** Merge human input into the gate field list; empty strings never count as filled. */
export function mergeHumanFields(current: string[], human: HumanNotes | undefined): string[] {
  const fields = new Set(current)
  if (human === undefined) return [...fields]
  for (const { key, gate } of HUMAN_FIELD_MAP) {
    const value = human[key]
    if (typeof value === 'string' && value.trim().length > 0) fields.add(gate)
  }
  return [...fields]
}

/**
 * Persist a reading session: rewrite `paper.md` body, write `claims.json`,
 * update gate fields/next step, and optionally advance the reading state.
 */
export async function saveReadingNotes(
  deps: { store: LibraryStore; now?: () => Date },
  input: SaveNotesInput,
): Promise<SavedNotes> {
  const record = await deps.store.get(input.id)
  if (record === undefined) throw appError('ERR_NOT_FOUND', `论文不存在：${input.id}`)

  const humanFields = mergeHumanFields(record.humanFields, input.human)
  const body = renderNotesBody({
    record,
    ...(input.fiveC === undefined ? {} : { fiveC: input.fiveC }),
    ...(input.human === undefined ? {} : { human: input.human }),
    ...(input.nextStep === undefined ? {} : { nextStep: input.nextStep }),
  })

  const updated = await deps.store.update(
    input.id,
    {
      humanFields,
      ...(input.nextStep === undefined ? {} : { nextStep: input.nextStep }),
      ...(input.pass === undefined ? {} : { passes: [...record.passes, input.pass] }),
    },
    humanFields,
  )
  await deps.store.saveBody(input.id, body)

  let claimsPath: string | undefined
  if (input.fiveC !== undefined) {
    const claims: ClaimFile = {
      schema: 1,
      claims: [...input.fiveC.context, ...input.fiveC.contributions],
      ...(input.fiveC.stats === undefined ? {} : { stats: input.fiveC.stats }),
      ...(input.fiveC.promptVersion === undefined
        ? {}
        : { promptVersion: input.fiveC.promptVersion }),
      savedAt: (deps.now?.() ?? new Date()).toISOString(),
    }
    const relative = paperClaimsPath(input.id)
    const absolute = deps.store.absolute(relative)
    await fs.mkdir(path.dirname(absolute), { recursive: true })
    await fs.writeFile(absolute, `${JSON.stringify(claims, null, 2)}\n`, 'utf8')
    claimsPath = relative
  }

  let finalRecord = updated
  if (input.advanceTo !== undefined) {
    finalRecord = await deps.store.advance(input.id, input.advanceTo)
  }
  return {
    record: finalRecord,
    body,
    ...(claimsPath === undefined ? {} : { claimsPath }),
  }
}
