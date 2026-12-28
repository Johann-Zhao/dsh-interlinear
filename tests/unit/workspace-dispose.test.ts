import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createGateway } from '../../src/host/index'
import { noteFilePath, pdfFilePath, vaultPaths } from '../../src/host/vault/config'
import { renderNote } from '../../src/host/vault/note'
import {
  createWorkspace,
  disposeWorkspaceSnapshot,
  invalidateWorkspaceSnapshot,
  type WorkspaceService,
} from '../../src/host/vault/workspace'
import { buildFixturePaper } from '../helpers/generated-paper'

const roots: string[] = []
const disposers: Array<() => void> = []

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
  invalidateWorkspaceSnapshot()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function seed(id = 'p1'): { root: string; vault: string; index: string; note: string } {
  const root = mkdtempSync(path.join(os.tmpdir(), 'rd-workspace-dispose-'))
  roots.push(root)
  const vault = path.join(root, 'vault')
  mkdirSync(vault, { recursive: true })
  const note = noteFilePath(vault, id)
  mkdirSync(path.dirname(note), { recursive: true })
  writeFileSync(note, renderNote({ id, title: 'Dispose Paper', authors: ['Ada'] }), 'utf8')
  return {
    root,
    vault,
    note,
    index: path.join(vaultPaths(vault).cacheDir, 'workspace-index-v1.json'),
  }
}

function excerpt(index = 1) {
  return {
    question: `Dispose question ${index}?`,
    answer: `Dispose answer ${index} for durable note write.`,
    savedAt: '2026-12-27',
  }
}

function trackedWorkspace(vault: string): WorkspaceService {
  const service = createWorkspace({ vaultRoot: () => vault, source: () => 'setting' })
  disposers.push(() => service.dispose())
  return service
}

describe('explicit workspace/gateway dispose', () => {
  it('control: an active workspace flushes its debounced index after saveAiExcerpt', async () => {
    const { vault, index, note } = seed()
    const service = trackedWorkspace(vault)
    expect(service.query({}).totalAll).toBe(1)
    expect(service.saveAiExcerpt('p1', excerpt()).created).toBe(true)
    rmSync(index, { force: true })
    expect(existsSync(index)).toBe(false)
    await wait(220)
    expect(existsSync(index)).toBe(true)
    expect(readFileSync(note, 'utf8')).toContain('Dispose answer 1')
  })

  it('workspace.dispose cancels pending index timer, clears warm cache, is idempotent, and rejects new calls without writes', async () => {
    const { vault, index, note } = seed()
    const service = createWorkspace({ vaultRoot: () => vault, source: () => 'setting' })
    disposers.push(() => service.dispose())
    expect(service.query({}).totalAll).toBe(1)
    expect(service.saveAiExcerpt('p1', excerpt()).created).toBe(true)
    rmSync(index, { force: true })
    const savedNote = readFileSync(note, 'utf8')

    service.dispose()
    service.dispose()
    disposeWorkspaceSnapshot(vault)
    disposeWorkspaceSnapshot(vault)
    await wait(220)

    expect(existsSync(index)).toBe(false)
    const files = readdirSync(path.dirname(index))
    expect(files.some((name) => name.includes('workspace-index'))).toBe(false)
    expect(readFileSync(note, 'utf8')).toBe(savedNote)
    expect(() => service.query({})).toThrow('工作区已释放')
    expect(() => service.saveAiExcerpt('p1', excerpt(2))).toThrow('工作区已释放')
    expect(readFileSync(note, 'utf8')).toBe(savedNote)
    await wait(120)
    expect(existsSync(index)).toBe(false)
  })

  it('gateway.dispose cancels pending cache write after saveAiExcerpt, is idempotent, and rejects public API without writes', async () => {
    const { root, vault, index, note } = seed()
    const gateway = createGateway(
      { get: () => undefined, inject: () => undefined },
      { dataRoot: path.join(root, 'data'), vaultPath: vault, model: 'offline-test' },
    )
    disposers.push(() => gateway.dispose())
    expect(gateway.workspace.query({}).totalAll).toBe(1)
    expect(gateway.workspace.saveAiExcerpt('p1', excerpt()).created).toBe(true)
    rmSync(index, { force: true })
    const savedNote = readFileSync(note, 'utf8')

    gateway.dispose()
    gateway.dispose()
    await wait(220)

    expect(existsSync(index)).toBe(false)
    expect(readdirSync(path.dirname(index)).some((name) => name.includes('workspace-index'))).toBe(
      false,
    )
    expect(readFileSync(note, 'utf8')).toBe(savedNote)
    expect(() => gateway.workspace.query({})).toThrow('工作区已释放')
    expect(() => gateway.workspace.saveAiExcerpt('p1', excerpt(2))).toThrow('工作区已释放')
    expect(() => gateway.list()).toThrow('工作台已关闭')
    expect(() => gateway.get('p1')).toThrow('工作台已关闭')
    expect(() => gateway.vault.scan()).toThrow('工作台已关闭')
    expect(() => gateway.vault.set(vault)).toThrow('工作台已关闭')
    expect(() => gateway.translate({ text: 'fault' })).toThrow('工作台已关闭')
    expect(readFileSync(note, 'utf8')).toBe(savedNote)
    await wait(120)
    expect(existsSync(index)).toBe(false)
  })

  it('dispose aborts an in-flight workspace batch before its next write and leaves no late timer', async () => {
    const { root, vault, index } = seed()
    const second = noteFilePath(vault, 'p2')
    mkdirSync(path.dirname(second), { recursive: true })
    writeFileSync(
      second,
      renderNote({ id: 'p2', title: 'Second Dispose Paper', authors: ['Ada'] }),
      'utf8',
    )
    const gateway = createGateway(
      { get: () => undefined, inject: () => undefined },
      { dataRoot: path.join(root, 'data'), vaultPath: vault, model: 'offline-test' },
    )
    disposers.push(() => gateway.dispose())
    const page = gateway.workspace.query({})
    expect(page.totalAll).toBe(2)
    const scope = page.selectionScope
    expect(scope).toBeDefined()
    const firstBefore = readFileSync(noteFilePath(vault, 'p1'), 'utf8')
    const secondBefore = readFileSync(second, 'utf8')
    rmSync(index, { force: true })
    const pending = gateway.workspace.updatePropertiesBatch({
      selection: {
        token: scope?.token ?? '',
        criteriaHash: scope?.criteriaHash ?? '',
        ids: ['p1', 'p2'],
      },
      delta: [{ op: 'add-tag', value: 'after-dispose' }],
    })
    gateway.dispose()
    const result = await pending
    expect(result.aborted).toBe('scope-changed')
    expect(result.items.every((item) => item.status === 'skipped')).toBe(true)
    expect(readFileSync(noteFilePath(vault, 'p1'), 'utf8')).toBe(firstBefore)
    expect(readFileSync(second, 'utf8')).toBe(secondBefore)
    await wait(220)
    expect(existsSync(index)).toBe(false)
  })

  it('dispose cancels pending timers for every vault root previously used by the workspace', async () => {
    const first = seed('a1')
    const secondRoot = path.join(roots[0] as string, 'second')
    const secondVault = path.join(secondRoot, 'vault')
    mkdirSync(secondVault, { recursive: true })
    const secondNote = noteFilePath(secondVault, 'b1')
    mkdirSync(path.dirname(secondNote), { recursive: true })
    writeFileSync(
      secondNote,
      renderNote({ id: 'b1', title: 'Other Root', authors: ['Ada'] }),
      'utf8',
    )
    let active = first.vault
    const service = createWorkspace({ vaultRoot: () => active, source: () => 'setting' })
    disposers.push(() => service.dispose())
    expect(service.query({}).totalAll).toBe(1)
    expect(service.saveAiExcerpt('a1', excerpt()).created).toBe(true)
    rmSync(first.index, { force: true })
    active = secondVault
    expect(service.query({}).totalAll).toBe(1)
    service.dispose()
    await wait(220)
    expect(existsSync(first.index)).toBe(false)
  })

  it('gateway.dispose aborts an active chat stream and drops its job handle', async () => {
    const { root, vault, note } = seed()
    writeFileSync(
      note,
      renderNote({
        id: 'p1',
        title: 'Dispose Paper',
        authors: ['Ada'],
        pdfPath: 'Research/Papers/p1/p1.pdf',
      }),
      'utf8',
    )
    const pdf = pdfFilePath(vault, 'p1')
    mkdirSync(path.dirname(pdf), { recursive: true })
    writeFileSync(pdf, buildFixturePaper())
    let streamSignal: AbortSignal | undefined
    const gateway = createGateway(
      {
        get(name) {
          if (name !== 'llm') return undefined
          return {
            stream(request: Record<string, unknown>) {
              streamSignal = request.signal as AbortSignal
              return (async function* () {
                await new Promise<void>((resolve) => {
                  if (streamSignal?.aborted === true) resolve()
                  else streamSignal?.addEventListener('abort', () => resolve(), { once: true })
                })
                yield { type: 'finish', reason: { kind: 'stop' } }
              })()
            },
          }
        },
        inject: () => undefined,
      },
      { dataRoot: path.join(root, 'data'), vaultPath: vault, model: 'offline-test' },
    )
    disposers.push(() => gateway.dispose())
    const { jobId } = await gateway.startChat('p1', { question: 'What is this?', mode: 'explain' })
    expect(streamSignal).toBeDefined()
    expect(streamSignal?.aborted).toBe(false)
    gateway.dispose()
    expect(streamSignal?.aborted).toBe(true)
    expect(() => gateway.pollChat(jobId)).toThrow('工作台已关闭')
  })
})
