/**
 * Shared, deliberately tiny contract for opt-in timing diagnostics.
 *
 * Both the Host log and the browser-side reporter may only emit random request
 * ids, short stage/status names and block/char counts. Paper ids, titles,
 * paths, selections, prompts and answers are never allow-listed.
 */
export type DiagnosticValue = string | number | boolean
export type DiagnosticFields = Record<string, DiagnosticValue>

/** The only event names a browser client may ask the Host to log. */
export const CLIENT_DIAGNOSTIC_EVENTS = new Set(['page-attempt', 'selection-attempt'])
export const MAX_CLIENT_DIAGNOSTIC_BATCH = 32

export const DIAGNOSTIC_NUMERIC_KEYS = new Set([
  'attempt',
  'batch',
  'blocks',
  'cachedBlocks',
  'chars',
  'citations',
  'durationMs',
  'elapsedMs',
  'failedBlocks',
  'missingBlocks',
  'page',
  'pageCount',
  'parsedPages',
  'rejectedBlocks',
  'translatedBlocks',
])

export const DIAGNOSTIC_BOOLEAN_KEYS = new Set(['cacheHit', 'created', 'usedExtended'])

const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const SLUG = /^[a-z][a-z0-9-]{0,39}$/
const ERROR_CODE = /^ERR_[A-Z0-9_]{1,47}$/
const SOURCE = /^[A-Za-z0-9._:-]{1,64}$/
const VERSION = /^[A-Za-z0-9._+-]{1,64}$/

const STRING_KEYS = new Set(['errorCode', 'requestId', 'source', 'stage', 'status', 'version'])

const MAX_DIAGNOSTIC_NUMBER = 2_000_000_000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Random per user-visible attempt; never derived from paper or content data. */
export function newDiagnosticRequestId(): string {
  const cryptoApi = globalThis.crypto
  if (cryptoApi !== undefined && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID()
  }
  const bytes = new Uint8Array(16)
  if (cryptoApi !== undefined && typeof cryptoApi.getRandomValues === 'function') {
    cryptoApi.getRandomValues(bytes)
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256)
    }
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function isDiagnosticRequestId(value: unknown): value is string {
  return typeof value === 'string' && REQUEST_ID.test(value)
}

export function sanitizeDiagnosticEvent(event: string): string {
  return event.replace(/[^a-z0-9-]/gi, '').slice(0, 64)
}

export function isClientDiagnosticEvent(event: string): boolean {
  return CLIENT_DIAGNOSTIC_EVENTS.has(event)
}

/**
 * Copy only allow-listed scalar fields, each validated for its own shape.
 * Unknown keys (including id/title/path/message/text) are dropped, never
 * stringified.
 */
export function sanitizeDiagnosticFields(data: Record<string, unknown>): DiagnosticFields {
  const clean: DiagnosticFields = {}
  for (const [key, value] of Object.entries(data)) {
    if (DIAGNOSTIC_BOOLEAN_KEYS.has(key)) {
      if (typeof value === 'boolean') clean[key] = value
      continue
    }
    if (DIAGNOSTIC_NUMERIC_KEYS.has(key)) {
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
        clean[key] = Math.min(MAX_DIAGNOSTIC_NUMBER, Math.round(value))
      }
      continue
    }
    if (!STRING_KEYS.has(key) || typeof value !== 'string') continue
    if (key === 'requestId') {
      if (isDiagnosticRequestId(value)) clean[key] = value
    } else if (key === 'stage' || key === 'status') {
      if (SLUG.test(value)) clean[key] = value
    } else if (key === 'errorCode') {
      if (ERROR_CODE.test(value)) clean[key] = value
    } else if (key === 'source') {
      if (SOURCE.test(value)) clean[key] = value
    } else if (key === 'version') {
      if (VERSION.test(value)) clean[key] = value
    }
  }
  return clean
}

/** Validate one browser event before it is forwarded to the Host sink. */
export function sanitizeClientDiagnosticEvent(
  raw: unknown,
): { event: string; data: DiagnosticFields } | undefined {
  if (!isRecord(raw)) return undefined
  const event = typeof raw.event === 'string' ? sanitizeDiagnosticEvent(raw.event) : ''
  if (!isClientDiagnosticEvent(event)) return undefined
  const { event: _ignored, ...rest } = raw
  const data = sanitizeDiagnosticFields(rest)
  if (!isDiagnosticRequestId(data.requestId) || typeof data.stage !== 'string') return undefined
  return { event, data }
}
