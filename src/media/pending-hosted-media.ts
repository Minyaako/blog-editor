import type { BridgeCompletedImage } from './hosted-bridge-contract'

/**
 * Bounded editor-origin localStorage for the hosted-media bridge.
 *
 * Two collections are persisted under the editor origin only:
 *  - active bridge requests (`minyako-media.active-requests`): the one-time
 *    30-minute request records issued before opening the upload popup;
 *  - pending hosted media (`minyako-media.pending`): up to ten non-secret
 *    completed image records retained for 24 hours for recovery.
 *
 * Neither collection ever stores `sourceUrl`, image bytes, credentials,
 * CSRF tokens, OAuth state, or any upload-service server path. Every read
 * re-validates shape and prunes expired records, so tampered or stale data
 * is treated as absent.
 */

export const ACTIVE_REQUEST_TTL_MS = 30 * 60 * 1000
export const PENDING_TTL_MS = 24 * 60 * 60 * 1000
export const PENDING_MAX_RECORDS = 10

export interface ActiveBridgeRequest {
  requestId: string
  issuedAt: string
  expiresAt: string
  status: 'active' | 'consumed'
}

export interface PendingHostedMedia {
  requestId: string
  receivedAt: string
  expiresAt: string
  image: BridgeCompletedImage
}

export interface HostedMediaStoreOptions {
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  now?: () => number
}

const ACTIVE_KEY = 'minyako-media.active-requests'
const PENDING_KEY = 'minyako-media.pending'
const REQUEST_ID = /^[a-f0-9]{32}$/

function toIso(milliseconds: number): string {
  return new Date(milliseconds).toISOString()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function parseJson(source: string | null): unknown {
  if (source === null) return null
  try {
    return JSON.parse(source)
  } catch {
    return null
  }
}

function validImage(value: unknown): value is BridgeCompletedImage {
  if (!isRecord(value)) return false
  return typeof value.providerId === 'string'
    && typeof value.sha256 === 'string'
    && typeof value.url === 'string'
    && typeof value.width === 'number'
    && typeof value.height === 'number'
    && typeof value.bytes === 'number'
}

export class HostedMediaStore {
  private readonly storage: HostedMediaStoreOptions['storage']
  private readonly now: () => number

  constructor(options: HostedMediaStoreOptions) {
    this.storage = options.storage
    this.now = options.now ?? Date.now
  }

  /** Persists a fresh active request before the popup is opened. */
  recordRequest(requestId: string): ActiveBridgeRequest {
    if (!REQUEST_ID.test(requestId)) throw new Error('Hosted bridge request id is invalid.')
    const issuedAt = this.now()
    const record: ActiveBridgeRequest = {
      requestId,
      issuedAt: toIso(issuedAt),
      expiresAt: toIso(issuedAt + ACTIVE_REQUEST_TTL_MS),
      status: 'active',
    }
    const requests = this.readRequests()
    requests[requestId] = record
    this.writeRequests(requests)
    return record
  }

  /** Returns the stored request record, or null when absent or expired. */
  getRequest(requestId: string): ActiveBridgeRequest | null {
    const record = this.readRequests()[requestId]
    if (!record) return null
    if (new Date(record.expiresAt).getTime() <= this.now()) return null
    return record
  }

  /** Atomically transitions an active request to consumed; returns true on success. */
  consumeRequest(requestId: string): boolean {
    const requests = this.readRequests()
    const record = requests[requestId]
    if (!record || record.status !== 'active') return false
    if (new Date(record.expiresAt).getTime() <= this.now()) {
      delete requests[requestId]
      this.writeRequests(requests)
      return false
    }
    requests[requestId] = { ...record, status: 'consumed' }
    this.writeRequests(requests)
    return true
  }

  /** Persists a completed image for recovery, pruning expired/old records. */
  savePending(image: BridgeCompletedImage, requestId: string): PendingHostedMedia {
    const receivedAt = this.now()
    const record: PendingHostedMedia = {
      requestId,
      receivedAt: toIso(receivedAt),
      expiresAt: toIso(receivedAt + PENDING_TTL_MS),
      image,
    }
    const pending = this.readPending()
    const withoutDuplicate = pending.filter((candidate) => candidate.requestId !== requestId)
    this.writePending([record, ...withoutDuplicate].slice(0, PENDING_MAX_RECORDS))
    return record
  }

  /** Lists unexpired pending records, newest first. */
  listPending(): PendingHostedMedia[] {
    return this.readPending().filter((record) => new Date(record.expiresAt).getTime() > this.now())
  }

  /** Consumes a pending record exactly once, removing it before returning. */
  consumePending(requestId: string): PendingHostedMedia | null {
    const pending = this.readPending()
    const index = pending.findIndex((record) => record.requestId === requestId)
    if (index < 0) return null
    if (new Date(pending[index]!.expiresAt).getTime() <= this.now()) {
      this.writePending(pending.filter((record) => record.requestId !== requestId))
      return null
    }
    const [record] = pending.splice(index, 1)
    this.writePending(pending)
    return record ?? null
  }

  private readRequests(): Record<string, ActiveBridgeRequest> {
    const parsed = parseJson(this.storage.getItem(ACTIVE_KEY))
    if (!isRecord(parsed)) return {}
    const requests: Record<string, ActiveBridgeRequest> = {}
    for (const [requestId, value] of Object.entries(parsed)) {
      if (!REQUEST_ID.test(requestId) || !isRecord(value)) continue
      if (typeof value.issuedAt !== 'string' || typeof value.expiresAt !== 'string') continue
      if (value.status !== 'active' && value.status !== 'consumed') continue
      requests[requestId] = { requestId, issuedAt: value.issuedAt, expiresAt: value.expiresAt, status: value.status }
    }
    return requests
  }

  private writeRequests(requests: Record<string, ActiveBridgeRequest>): void {
    this.storage.setItem(ACTIVE_KEY, JSON.stringify(requests))
  }

  private readPending(): PendingHostedMedia[] {
    const parsed = parseJson(this.storage.getItem(PENDING_KEY))
    if (!Array.isArray(parsed)) return []
    const pending: PendingHostedMedia[] = []
    for (const value of parsed.slice(0, PENDING_MAX_RECORDS)) {
      if (!isRecord(value)) continue
      if (typeof value.requestId !== 'string' || !REQUEST_ID.test(value.requestId)) continue
      if (typeof value.receivedAt !== 'string' || typeof value.expiresAt !== 'string') continue
      if (!validImage(value.image)) continue
      pending.push({
        requestId: value.requestId,
        receivedAt: value.receivedAt,
        expiresAt: value.expiresAt,
        image: value.image as BridgeCompletedImage,
      })
    }
    return pending
  }

  private writePending(pending: PendingHostedMedia[]): void {
    this.storage.setItem(PENDING_KEY, JSON.stringify(pending.slice(0, PENDING_MAX_RECORDS)))
  }
}
