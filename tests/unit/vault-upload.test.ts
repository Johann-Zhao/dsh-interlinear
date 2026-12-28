import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { UploadStore } from '../../src/host/vault/upload'

let root: string
let store: UploadStore

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'rd-upload-'))
  store = new UploadStore(path.join(root, 'uploads'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('UploadStore', () => {
  it('assembles chunks in order and returns the final path', async () => {
    const payload = Buffer.from('%PDF-1.4 fake body with some bytes', 'utf8')
    const half = Math.ceil(payload.length / 2)
    const { uploadId, chunkSize } = store.start('paper.pdf', payload.length)
    expect(chunkSize).toBeGreaterThan(0)

    const first = store.append(uploadId, 0, payload.subarray(0, half).toString('base64'))
    expect(first.received).toBe(half)
    store.append(uploadId, half, payload.subarray(half).toString('base64'))

    const finished = store.finish(uploadId)
    expect(finished.name).toBe('paper.pdf')
    expect((await readFile(finished.path)).equals(payload)).toBe(true)
    expect(store.activeCount).toBe(0)
  })

  it('rejects out-of-order chunks, oversize chunks and incomplete finish', () => {
    const { uploadId } = store.start('x.pdf', 10)
    expect(() => store.append(uploadId, 4, Buffer.from('abcd').toString('base64'))).toThrow()
    expect(() => store.append(uploadId, 0, Buffer.from('abcdefghijk').toString('base64'))).toThrow()
    store.append(uploadId, 0, Buffer.from('abcdefghij').toString('base64'))
    expect(store.finish(uploadId).name).toBe('x.pdf')

    const second = store.start('y.pdf', 10)
    expect(() => store.finish(second.uploadId)).toThrow()
    store.abort(second.uploadId)
    expect(store.activeCount).toBe(0)
  })

  it('validates declared sizes and unknown sessions', () => {
    expect(() => store.start('a.pdf', 0)).toThrow()
    expect(() => store.start('a.pdf', 500 * 1024 * 1024)).toThrow()
    expect(() => store.append('missing', 0, 'AAAA')).toThrow()
    expect(() => store.finish('missing')).toThrow()
  })

  it('sanitizes names and always ends with .pdf', () => {
    const { uploadId } = store.start('my paper?.pdf', 1)
    store.append(uploadId, 0, Buffer.from('x').toString('base64'))
    const finished = store.finish(uploadId)
    expect(finished.name.endsWith('.pdf')).toBe(true)
    expect(finished.name).not.toContain('?')
  })
})
