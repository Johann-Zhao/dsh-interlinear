import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createWorkspace } from '../../src/host/vault/workspace'

/**
 * Opt-in scale measurement. Run with RD_BENCHMARK=1; ordinary CI skips it so
 * machine-specific wall-clock numbers cannot make unrelated changes flaky.
 */
describe.skipIf(process.env.RD_BENCHMARK !== '1')('500-paper workspace benchmark', () => {
  let root = ''
  let vault = ''
  let service: ReturnType<typeof createWorkspace>
  const elapsed = (start: bigint): number => Number(process.hrtime.bigint() - start) / 1e6

  beforeAll(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'rd-workspace-500-'))
    vault = path.join(root, 'vault')
    mkdirSync(path.join(vault, 'Research', 'Projects'), { recursive: true })
    mkdirSync(path.join(vault, 'Research', '.research-desk'), { recursive: true })
    writeFileSync(path.join(vault, 'Research', 'Projects', '设备健康管理.md'), '# 设备健康管理\n')
    service = createWorkspace({ vaultRoot: () => vault, source: () => 'setting' })
    for (let index = 0; index < 500; index += 1) {
      const id = `paper-${String(index).padStart(3, '0')}`
      const dir = path.join(vault, 'Research', 'Papers', id)
      mkdirSync(dir, { recursive: true })
      const status = index % 3 === 0 ? '在读' : '待读'
      const year = index % 5 === 0 ? '' : `year: ${2010 + (index % 15)}\n`
      const tags = index % 4 === 0 ? 'deep-learning\n  - fault-diagnosis' : 'digital-twin'
      const projects =
        index % 10 === 0 ? 'rd_projects:\n  - "[[Research/Projects/设备健康管理]]"\n' : ''
      writeFileSync(
        path.join(dir, `${id}.md`),
        [
          '---',
          `id: ${id}`,
          `title: "Synthetic research paper ${id}"`,
          'authors:',
          '  - Ada Lovelace',
          year.trimEnd(),
          'tags:',
          `  - ${tags}`,
          projects.trimEnd(),
          `status: ${status}`,
          'added: 2026-12-19',
          'summary: none',
          '---',
          '',
          `# ${id}`,
          '',
          '## 摘要',
          '',
          index % 2 === 0 ? '手写摘要内容。' : '',
          '',
          '## 高亮',
          '',
          index % 3 === 0 ? `> synthetic quote（p.2） ^hl-legacy-${index}` : '',
          '',
        ]
          .filter((line, lineIndex, lines) => line !== '' || lines[lineIndex - 1] !== '')
          .join('\n'),
      )
    }
  })

  afterAll(() => rmSync(root, { recursive: true, force: true }))

  it('records cold/warm targets and keeps indexed filtering bounded', () => {
    const coldStart = process.hrtime.bigint()
    expect(service.query({}).totalAll).toBe(500)
    const cold = elapsed(coldStart)
    const warm: number[] = []
    for (let index = 0; index < 7; index += 1) {
      const start = process.hrtime.bigint()
      expect(service.query({}).items).toHaveLength(50)
      warm.push(elapsed(start))
    }
    const filter: number[] = []
    for (let index = 0; index < 7; index += 1) {
      const start = process.hrtime.bigint()
      const result = service.query({
        statuses: ['在读'],
        tags: ['digital-twin'],
        projects: ['Research/Projects/设备健康管理'],
        flags: ['needs-info'],
      })
      expect(result.totalAll).toBe(500)
      expect(result.totalMatched).toBeLessThanOrEqual(500)
      filter.push(elapsed(start))
    }
    const median = (values: number[]): number =>
      values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? Infinity
    const warmMedian = median(warm)
    const filterMedian = median(filter)
    console.log(
      `[workspace-benchmark] papers=500 cold=${cold.toFixed(1)}ms warmMedian=${warmMedian.toFixed(1)}ms filterMedian=${filterMedian.toFixed(1)}ms node=${process.version}`,
    )
    expect(cold).toBeGreaterThan(0)
    expect(warmMedian).toBeLessThan(500)
    expect(filterMedian).toBeLessThan(100)
  }, 120_000)
})
