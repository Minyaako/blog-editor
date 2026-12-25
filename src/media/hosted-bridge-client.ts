import {
  BRIDGE_UPLOAD_ORIGIN,
  decodeBridgeFragment,
  validateBridgeMessage,
  type BridgeCompletedMessage,
  type BridgeMessage,
} from './hosted-bridge-contract'
import { HostedMediaStore, type PendingHostedMedia } from './pending-hosted-media'
import type { MusicCover } from '../contracts/music-library'

/**
 * Editor-side lifecycle for the upload-origin popup bridge and its full-page
 * fallback. Security boundaries live here:
 *  - 128 bits of browser randomness become a 32-character request ID;
 *  - the active request is persisted before `window.open`;
 *  - only the exact upload origin and the exact popup window reference are
 *    accepted for postMessage handoffs;
 *  - `popup.closed` is never treated as cancellation, and a request is never
 *    consumed just because the window proxy disappeared;
 *  - the fallback fragment is single-consumed under a per-request Web Lock.
 */

export const BRIDGE_LOCK_PREFIX = 'minyako-media-bridge:'
export const BRIDGE_CHANNEL = 'minyako-media-bridge'
export const BRIDGE_REQUEST_BYTES = 16

export type BridgeMessageOutcome =
  | { kind: 'ignored' }
  | { kind: 'ready'; requestId: string }
  | { kind: 'completed'; pending: PendingHostedMedia }
  | { kind: 'cancelled'; requestId: string }
  | { kind: 'error'; requestId: string; code: string }
  | { kind: 'music-cover-completed'; requestId: string; cover: MusicCover }

export interface HostedBridgeClientOptions {
  store: HostedMediaStore
  openPopup?: (url: string) => Window | null
  now?: () => number
  randomBytes?: (length: number) => Uint8Array
  uploadOrigin?: string
}

export interface FragmentRecoveryLocks {
  request<T>(name: string, callback: () => Promise<T>): Promise<T>
}

export interface FragmentRecoveryDeps {
  locks: FragmentRecoveryLocks
  clearFragment: () => void
  notify: (requestId: string) => void
}

export function generateBridgeRequestId(randomBytes: Uint8Array): string {
  if (randomBytes.length !== BRIDGE_REQUEST_BYTES) {
    throw new Error('Bridge request id requires 16 random bytes.')
  }
  return Array.from(randomBytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function bridgeUrlFor(requestId: string, intent: 'image' | 'music-cover' = 'image'): string {
  const url = new URL(`/bridge?version=1&requestId=${requestId}`, BRIDGE_UPLOAD_ORIGIN)
  if (intent === 'music-cover') url.hash = 'intent=music-cover'
  return url.toString()
}

export class HostedBridgeClient {
  private readonly store: HostedMediaStore
  private readonly openPopup: (url: string) => Window | null
  private readonly randomBytes: (length: number) => Uint8Array
  private readonly uploadOrigin: string
  private activePopupRequest: { requestId: string; popup: Window | null; intent: 'image' | 'music-cover' } | null = null

  constructor(options: HostedBridgeClientOptions) {
    this.store = options.store
    this.openPopup = options.openPopup ?? ((url) => window.open(url, 'minyako-media-bridge', 'popup,width=480,height=760'))
    this.randomBytes = options.randomBytes ?? ((length) => crypto.getRandomValues(new Uint8Array(length)))
    this.uploadOrigin = options.uploadOrigin ?? BRIDGE_UPLOAD_ORIGIN
  }

  generateRequestId(): string {
    return generateBridgeRequestId(this.randomBytes(BRIDGE_REQUEST_BYTES))
  }

  /** Persists the active request before opening the fixed bridge URL. */
  start(intent: 'image' | 'music-cover' = 'image'): { requestId: string; popup: Window | null } {
    const requestId = this.generateRequestId()
    this.store.recordRequest(requestId)
    const popup = this.openPopup(bridgeUrlFor(requestId, intent))
    this.activePopupRequest = { requestId, popup, intent }
    return { requestId, popup }
  }

  /**
   * Validates a postMessage handoff. Returns `ignored` for anything that is
   * not the exact upload origin, the exact popup window reference, an allowed
   * message shape, and an unexpired, unconsumed active request.
   */
  handleMessage(data: unknown, source: unknown, origin: string, popup: Window | null): BridgeMessageOutcome {
    if (origin !== this.uploadOrigin) return { kind: 'ignored' }
    const activePopupRequest = this.activePopupRequest
    if (!activePopupRequest || !popup || popup !== activePopupRequest.popup || source !== activePopupRequest.popup) return { kind: 'ignored' }
    let message: BridgeMessage
    try {
      message = validateBridgeMessage(data)
    } catch {
      return { kind: 'ignored' }
    }
    if (message.requestId !== activePopupRequest.requestId) return { kind: 'ignored' }
    const record = this.store.getRequest(message.requestId)
    if (!record || record.status !== 'active') return { kind: 'ignored' }
    switch (message.type) {
      case 'minyako.media-upload.ready':
        return { kind: 'ready', requestId: message.requestId }
      case 'minyako.media-upload.completed': {
        if (activePopupRequest.intent !== 'image') return { kind: 'ignored' }
        this.store.consumeRequest(message.requestId)
        const pending = this.store.savePending(message.image, message.requestId)
        this.activePopupRequest = null
        return { kind: 'completed', pending }
      }
      case 'minyako.music-cover.completed':
        if (activePopupRequest.intent !== 'music-cover') return { kind: 'ignored' }
        this.store.consumeRequest(message.requestId)
        this.activePopupRequest = null
        return { kind: 'music-cover-completed', requestId: message.requestId, cover: message.cover }
      case 'minyako.media-upload.cancelled':
        this.store.consumeRequest(message.requestId)
        this.activePopupRequest = null
        return { kind: 'cancelled', requestId: message.requestId }
      case 'minyako.media-upload.error':
        this.store.consumeRequest(message.requestId)
        this.activePopupRequest = null
        return { kind: 'error', requestId: message.requestId, code: message.error.code }
    }
  }

  /**
   * Recovers a full-page fallback fragment. The fragment is copied into memory
   * and removed from the URL immediately, then single-consumed under the
   * per-request Web Lock so only one tab registers the completed image.
   */
  async recoverFragment(fragment: string, deps: FragmentRecoveryDeps): Promise<PendingHostedMedia | null> {
    let message: BridgeCompletedMessage
    try {
      message = decodeBridgeFragment(fragment)
    } catch {
      deps.clearFragment()
      return null
    }
    deps.clearFragment()
    const requestId = message.requestId
    const result = await deps.locks.request(`${BRIDGE_LOCK_PREFIX}${requestId}`, async () => {
      const active = this.store.getRequest(requestId)
      if (!active || active.status !== 'active') return null
      this.store.consumeRequest(requestId)
      return this.store.savePending(message.image, requestId)
    })
    if (result) deps.notify(requestId)
    return result ?? null
  }
}
