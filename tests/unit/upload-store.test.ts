import { randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_UPLOAD_STALE_MS, UploadStore } from '../../src/host/vault/upload'

const DAY_MS = 24 * 60 * 60 * 1000

let root: string

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'rd-upload-stale-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function uploadPath(dir: string, uploadId: string, fileName = 'paper.pdf'): string {
  return path.join(dir, `${uploadId}-${fileName}`)
}

describe('UploadStore stale temp cleanup', () => {
  it('sweeps only stale UUID upload temp files at construction and is idempotent', () => {
    const dir = path.join(root, 'uploads')
    mkdirSync(dir, { recursive: true })
    const base = Date.now()
    const old = new Date(base - 2 * DAY_MS)
    const fresh = new Date(base - 60 * 60 * 1000)

    const staleFile = uploadPath(dir, randomUUID(), 'old_paper.pdf')
    const freshFile = uploadPath(dir, randomUUID(), 'fresh_paper.pdf')
    const otherNames = [
      'notes.pdf',
      `${randomUUID()}-notes.txt`,
      `${randomUUID()}-paper.pdf.bak`,
      'not-a-uuid-paper.pdf',
      `${randomUUID()}_paper.pdf`,
    ]
    writeFileSync(staleFile, '%PDF-1.4 stale')
    writeFileSync(freshFile, '%PDF-1.4 fresh')
    utimesSync(staleFile, old, old)
    utimesSync(freshFile, fresh, fresh)
    for (const name of otherNames) {
      const file = path.join(dir, name)
      writeFileSync(file, 'keep me')
      utimesSync(file, old, old)
    }
    const matchingDirectory = path.join(dir, `${randomUUID()}-folder.pdf`)
    mkdirSync(matchingDirectory)
    writeFileSync(path.join(matchingDirectory, 'sentinel.txt'), 'keep')

    const store = new UploadStore(dir, { now: () => base, staleAfterMs: DAY_MS })
    expect(existsSync(staleFile)).toBe(false)
    expect(existsSync(freshFile)).toBe(true)
    for (const name of otherNames) {
      expect(existsSync(path.join(dir, name))).toBe(true)
    }
    expect(existsSync(path.join(matchingDirectory, 'sentinel.txt'))).toBe(true)
    expect(store.activeCount).toBe(0)

    // A second sweep and a reconstructed store are safe no-ops for survivors.
    expect(store.cleanupStale()).toBe(0)
    const reconstructed = new UploadStore(dir, { now: () => base, staleAfterMs: DAY_MS })
    expect(reconstructed.cleanupStale()).toBe(0)
    expect(existsSync(freshFile)).toBe(true)
    expect(existsSync(staleFile)).toBe(false)
  })

  it('uses a 24-hour default threshold', () => {
    expect(DEFAULT_UPLOAD_STALE_MS).toBe(DAY_MS)
    const dir = path.join(root, 'uploads')
    mkdirSync(dir, { recursive: true })
    const base = Date.now()
    const staleFile = uploadPath(dir, randomUUID())
    const freshFile = uploadPath(dir, randomUUID())
    writeFileSync(staleFile, 'old')
    writeFileSync(freshFile, 'fresh')
    utimesSync(staleFile, new Date(base - DAY_MS - 60_000), new Date(base - DAY_MS - 60_000))
    utimesSync(
      freshFile,
      new Date(base - DAY_MS + 60 * 60 * 1000),
      new Date(base - DAY_MS + 60 * 60 * 1000),
    )

    const store = new UploadStore(dir, { now: () => base })
    expect(existsSync(staleFile)).toBe(false)
    expect(existsSync(freshFile)).toBe(true)
    expect(store.cleanupStale()).toBe(0)
  })

  it('keeps an active session protected, then sweeps its idle temp file and session', () => {
    const dir = path.join(root, 'uploads')
    const base = Date.now()
    let clock = base
    const store = new UploadStore(dir, { now: () => clock, staleAfterMs: DAY_MS })

    const active = store.start('active.pdf', 1)
    const activeFile = uploadPath(dir, active.uploadId, 'active.pdf')
    // Backdate the file: recent start/append activity still marks it active.
    const old = new Date(base - 2 * DAY_MS)
    utimesSync(activeFile, old, old)
    clock = base + 1000
    expect(store.cleanupStale()).toBe(0)
    expect(existsSync(activeFile)).toBe(true)
    expect(store.activeCount).toBe(1)

    // start() sweeps too, but must not delete the active session or its file.
    clock = base + 2000
    const second = store.start('second.pdf', 1)
    const secondFile = uploadPath(dir, second.uploadId, 'second.pdf')
    expect(existsSync(activeFile)).toBe(true)
    expect(existsSync(secondFile)).toBe(true)
    expect(store.activeCount).toBe(2)

    // Beyond the threshold both old sessions are idle, so the next start()
    // removes their files and clears them from activeCount.
    clock = base + DAY_MS + 10_000
    const third = store.start('third.pdf', 1)
    const thirdFile = uploadPath(dir, third.uploadId, 'third.pdf')
    expect(existsSync(activeFile)).toBe(false)
    expect(existsSync(secondFile)).toBe(false)
    expect(existsSync(thirdFile)).toBe(true)
    expect(store.activeCount).toBe(1)

    // The newly started upload is active even if its file appears old to the
    // injected clock; an immediate sweep keeps it and reports nothing removed.
    expect(store.cleanupStale()).toBe(0)
    expect(existsSync(thirdFile)).toBe(true)
    expect(store.activeCount).toBe(1)
    store.abort(third.uploadId)
  })

  it('keeps finish and abort behavior unchanged', () => {
    const dir = path.join(root, 'uploads')
    const store = new UploadStore(dir, { now: () => Date.now(), staleAfterMs: DAY_MS })
    const aborted = store.start('abort.pdf', 3)
    const abortedFile = uploadPath(dir, aborted.uploadId, 'abort.pdf')
    store.append(aborted.uploadId, 0, Buffer.from('abc').toString('base64'))
    expect(existsSync(abortedFile)).toBe(true)
    store.abort(aborted.uploadId)
    expect(existsSync(abortedFile)).toBe(false)
    expect(store.activeCount).toBe(0)
    expect(() => store.abort('missing-upload')).not.toThrow()

    const completed = store.start('completed.pdf', 3)
    const completedFile = uploadPath(dir, completed.uploadId, 'completed.pdf')
    store.append(completed.uploadId, 0, Buffer.from('xyz').toString('base64'))
    const finished = store.finish(completed.uploadId)
    expect(finished).toEqual({ path: completedFile, name: 'completed.pdf' })
    // finish hands ownership to the caller (ingest), so the file remains.
    expect(existsSync(finished.path)).toBe(true)
    expect(store.activeCount).toBe(0)
  })

  it('creates a missing directory, stays idempotent, and recovers if it disappears', () => {
    const dir = path.join(root, 'nested', 'uploads')
    const store = new UploadStore(dir, { now: () => Date.now(), staleAfterMs: DAY_MS })
    expect(existsSync(dir)).toBe(true)
    expect(store.cleanupStale()).toBe(0)
    expect(store.cleanupStale()).toBe(0)

    rmSync(dir, { recursive: true, force: true })
    expect(() => store.cleanupStale()).not.toThrow()
    expect(store.cleanupStale()).toBe(0)

    const recovered = store.start('recovered.pdf', 1)
    const recoveredFile = uploadPath(dir, recovered.uploadId, 'recovered.pdf')
    expect(existsSync(recoveredFile)).toBe(true)
    expect(store.activeCount).toBe(1)
    store.abort(recovered.uploadId)
    expect(existsSync(recoveredFile)).toBe(false)
  })

  it('does not delete or follow symlinks, directories, or unrelated names', () => {
    const dir = path.join(root, 'uploads')
    const outside = path.join(root, 'outside')
    mkdirSync(dir, { recursive: true })
    mkdirSync(outside)
    const base = Date.now()
    const old = new Date(base - 2 * DAY_MS)

    // A stale-looking temp-named file outside the store directory, plus a
    // sentinel beside it, must remain untouched.
    const outsideTemp = uploadPath(outside, randomUUID(), 'outside.pdf')
    const outsideSentinel = path.join(outside, 'sentinel.txt')
    writeFileSync(outsideTemp, 'outside stale temp')
    writeFileSync(outsideSentinel, 'outside sentinel')
    utimesSync(outsideTemp, old, old)

    const matchingDirectory = path.join(dir, `${randomUUID()}-folder.pdf`)
    mkdirSync(matchingDirectory)
    writeFileSync(path.join(matchingDirectory, 'sentinel.txt'), 'keep')

    const symlinkId = randomUUID()
    const symlinkPath = uploadPath(dir, symlinkId, 'link.pdf')
    let symlinkCreated = false
    try {
      symlinkSync(outsideTemp, symlinkPath, 'file')
      symlinkCreated = true
    } catch {
      // Creating symlinks may require privileges on some Windows hosts.
    }

    const store = new UploadStore(dir, { now: () => base, staleAfterMs: DAY_MS })
    expect(existsSync(outsideTemp)).toBe(true)
    expect(existsSync(outsideSentinel)).toBe(true)
    expect(existsSync(path.join(matchingDirectory, 'sentinel.txt'))).toBe(true)
    if (symlinkCreated) {
      expect(lstatSync(symlinkPath).isSymbolicLink()).toBe(true)
      expect(existsSync(outsideTemp)).toBe(true)
    }
    expect(store.cleanupStale()).toBe(0)
    expect(store.activeCount).toBe(0)
  })
})
