/**
 * Build the bundled offline English→Chinese dictionary from ECDICT (MIT).
 *
 *   node scripts/build-dict.mjs [path-to-ecdict.csv]
 *
 * Default input: %TEMP%/ecdict.csv (download once from
 * https://github.com/skywind3000/ECDICT). Output: resources/dict.json, a compact
 * array of [word, translation] pairs used by the Host lookup layer for instant
 * single-word translation without any model call.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const outFile = path.resolve(here, '../resources/dict.json')
const input = process.argv[2] ?? path.join(os.tmpdir(), 'ecdict.csv')

const MAX_WORDS = 40_000
const MAX_RANK = 80_000
const EXAM_TAGS = new Set(['zk', 'gk', 'cet4', 'cet6', 'ky', 'toefl', 'ielts', 'gre'])

/** Minimal RFC 4180 CSV parser (quotes, doubled quotes, embedded commas/newlines). */
function parseCsv(text) {
  const rows = []
  let row = []
  let field = ''
  let inQuotes = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
      continue
    }
    if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(field)
      field = ''
    } else if (ch === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else if (ch !== '\r') {
      field += ch
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

function cleanTranslation(text) {
  const lines = text
    .replace(/\\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('['))
    .slice(0, 3)
  const joined = lines.join('；').replace(/\s+/g, ' ')
  return joined.length > 90 ? `${joined.slice(0, 88)}…` : joined
}

if (!fs.existsSync(input)) {
  console.error(`[dict] input not found: ${input}`)
  process.exit(1)
}

const started = Date.now()
const rows = parseCsv(fs.readFileSync(input, 'utf8'))
const header = rows.shift()
const idx = {
  word: header.indexOf('word'),
  phonetic: header.indexOf('phonetic'),
  translation: header.indexOf('translation'),
  tag: header.indexOf('tag'),
  bnc: header.indexOf('bnc'),
  frq: header.indexOf('frq'),
}
if (idx.word < 0 || idx.translation < 0) {
  console.error('[dict] unexpected CSV header', header.slice(0, 8))
  process.exit(1)
}

const candidates = []
for (const row of rows) {
  const word = (row[idx.word] ?? '').trim()
  if (!/^[a-zA-Z][a-zA-Z'-]{1,40}$/.test(word)) continue
  const translation = cleanTranslation(row[idx.translation] ?? '')
  if (translation.length === 0) continue
  const tag = (row[idx.tag] ?? '').trim()
  const tags = tag.length === 0 ? [] : tag.split(/\s+/)
  const bnc = Number(row[idx.bnc] ?? 0) || 0
  const frq = Number(row[idx.frq] ?? 0) || 0
  const rank = frq > 0 && bnc > 0 ? Math.min(frq, bnc) : frq > 0 ? frq : bnc
  const hasExamTag = tags.some((t) => EXAM_TAGS.has(t))
  if (rank === 0 && !hasExamTag) continue
  if (rank > MAX_RANK && !hasExamTag) continue
  candidates.push({ word, translation, rank: rank === 0 ? MAX_RANK + 1 : rank, hasExamTag })
}

// Deduplicate (CSV has a few repeated words), prefer the lowest rank.
const byWord = new Map()
for (const item of candidates) {
  const existing = byWord.get(item.word.toLowerCase())
  if (existing === undefined || item.rank < existing.rank) {
    byWord.set(item.word.toLowerCase(), item)
  }
}
const sorted = [...byWord.values()].sort((a, b) => a.rank - b.rank).slice(0, MAX_WORDS)
const pairs = sorted.map((item) => [item.word, item.translation])

fs.mkdirSync(path.dirname(outFile), { recursive: true })
fs.writeFileSync(outFile, JSON.stringify(pairs), 'utf8')
const bytes = fs.statSync(outFile).size
console.log(
  `[dict] rows=${rows.length} kept=${pairs.length} size=${(bytes / 1024 / 1024).toFixed(2)}MB ` +
    `elapsed=${Date.now() - started}ms -> ${outFile}`,
)
for (const probe of ['paper', 'fault', 'diagnosis', 'maintenance', 'researchers']) {
  const hit = sorted.find((item) => item.word.toLowerCase() === probe)
  console.log(`[dict] ${probe} => ${hit === undefined ? '(missing)' : hit.translation}`)
}
