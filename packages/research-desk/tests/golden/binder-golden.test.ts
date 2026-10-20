import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { bindClaims, type PageSource } from '../../src/host/evidence/binder'
import { parsePdf } from '../../src/host/ingest/parse'

const fixtures = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures')
const keshavPath = path.join(fixtures, 'keshav-2007-how-to-read-a-paper.pdf')
const hasKeshav = fs.existsSync(keshavPath)

/**
 * Golden set for FR-EVID-02: 20 genuine quotes from a real paper plus 5 fabricated
 * ones and 3 wrong-page claims. Precision/coverage thresholds come from the SRS.
 */
describe.skipIf(!hasKeshav)('binder golden set (20 genuine + 5 fabricated)', () => {
  it(
    'binds every genuine quote and drops every fabricated one',
    async () => {
      const parsed = await parsePdf(new Uint8Array(fs.readFileSync(keshavPath)))
      const pages: PageSource[] = parsed.pages.map((page) => ({
        page: page.page,
        text: page.text,
        blocks: page.blocks,
      }))

      // Pick 20 quotes spread across pages and blocks (real sentences only).
      const genuine: Array<{ text: string; quote: string; page: number }> = []
      for (const page of parsed.pages) {
        for (const block of page.blocks) {
          const sentences = block.text.split(/(?<=[.!?])\s+/)
          for (const sentence of sentences) {
            const quote = sentence.trim()
            if (quote.length < 40 || quote.length > 220) continue
            if (genuine.length >= 20) break
            if (genuine.some((item) => item.page === page.page && item.quote.startsWith(quote.slice(0, 20)))) continue
            genuine.push({ text: `断言 ${genuine.length + 1}`, quote, page: page.page })
          }
          if (genuine.length >= 20) break
        }
        if (genuine.length >= 20) break
      }
      expect(genuine.length).toBe(20)

      const fabricated = [
        { text: 'f1', quote: 'This sentence was invented by a language model for testing purposes.' },
        { text: 'f2', quote: 'The proposed quantum module improves accuracy by exactly 12.5 percent.' },
        { text: 'f3', quote: 'We trained on one hundred thousand privately collected samples.' },
        { text: 'f4', quote: 'Ablation shows the attention block is entirely unnecessary.' },
        { text: 'f5', quote: 'The dataset was released under the MIT license by the National Bureau of Statistics.' },
      ]

      // 3 claims with a wrong page number (content exists on another page).
      const mismatched = genuine.slice(0, 3).map((item, index) => ({
        text: `m${index}`,
        quote: item.quote,
        page: item.page === 1 ? 2 : 1,
      }))

      const result = bindClaims(pages, [...genuine, ...fabricated, ...mismatched])
      const byId = new Map(result.claims.map((claim) => [claim.id, claim]))
      const genuineVerified = genuine.filter((_, index) => byId.has(`c-${index + 1}`)).length
      const fabricatedVerified = fabricated.filter((_, index) =>
        byId.has(`c-${genuine.length + index + 1}`),
      ).length
      const mismatchedFlagged = mismatched.filter(
        (_, index) => byId.get(`c-${genuine.length + fabricated.length + index + 1}`)?.pageMismatch,
      ).length

      const precision = result.stats.total === 0 ? 0 : result.stats.verified / result.stats.total
      const coverage = genuineVerified / genuine.length

      expect(fabricatedVerified).toBe(0)
      expect(genuineVerified).toBe(20)
      expect(coverage).toBeGreaterThanOrEqual(0.8)
      expect(result.stats.dropped).toBe(5)
      expect(mismatchedFlagged).toBe(3)
      expect(precision).toBeGreaterThan(0.8)
    },
    120_000,
  )
})
