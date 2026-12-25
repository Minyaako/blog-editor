import { parseMusicCover, type MusicCover } from '../contracts/music-library'
import { BRIDGE_UPLOAD_ORIGIN } from '../media/hosted-bridge-contract'
import type { UploadServiceSession } from '../media/upload-service-session'

const SOURCE_IMAGE_ID = /^img_[A-Za-z0-9_-]{24}$/
const ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/
const IDEMPOTENCY_BYTES = 16

export interface MusicCoverClientOptions {
  readonly session: UploadServiceSession
  readonly fetch?: typeof fetch
  readonly randomBytes?: (length: number) => Uint8Array
  /** Test-only transport seam. Production builds always use the fixed upload origin. */
  readonly uploadOrigin?: string
}

export class MusicCoverClientError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status?: number,
    readonly retryAfter?: number,
  ) {
    super(message)
    this.name = 'MusicCoverClientError'
  }
}

interface PendingDerivation {
  readonly sourceImageId: string
  readonly key: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function idempotencyKey(bytes: Uint8Array): string {
  if (bytes.length !== IDEMPOTENCY_BYTES) {
    throw new MusicCoverClientError('MUSIC_COVER_IDEMPOTENCY_INVALID', 'Unable to create a music cover request key.')
  }
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

function retryAfterSeconds(response: Response): number | undefined {
  const value = response.headers.get('Retry-After')
  if (value === null || !/^\d+$/u.test(value.trim())) return undefined
  const seconds = Number(value.trim())
  return Number.isSafeInteger(seconds) ? seconds : undefined
}

async function safeServerCode(response: Response): Promise<string | undefined> {
  let body: unknown
  try {
    body = await response.json()
  } catch {
    return undefined
  }
  const error = isRecord(body) && isRecord(body.error) ? body.error : null
  return typeof error?.code === 'string' && ERROR_CODE.test(error.code) ? error.code : undefined
}

function isTimeout(error: unknown): boolean {
  return isRecord(error) && (error.name === 'AbortError' || error.name === 'TimeoutError')
}

export class MusicCoverClient {
  readonly #session: UploadServiceSession
  readonly #fetch: typeof fetch
  readonly #randomBytes: (length: number) => Uint8Array
  readonly #uploadOrigin: string
  #pending: PendingDerivation | null = null

  constructor(options: MusicCoverClientOptions) {
    this.#session = options.session
    this.#fetch = options.fetch ?? globalThis.fetch.bind(globalThis)
    this.#randomBytes = options.randomBytes ?? (length => crypto.getRandomValues(new Uint8Array(length)))
    this.#uploadOrigin = import.meta.env.MODE === 'test' && options.uploadOrigin !== undefined
      ? new URL(options.uploadOrigin).origin
      : BRIDGE_UPLOAD_ORIGIN
  }

  async derive(sourceImageId: string): Promise<MusicCover> {
    if (!SOURCE_IMAGE_ID.test(sourceImageId)) {
      throw new MusicCoverClientError('MUSIC_COVER_SOURCE_INVALID', 'Music cover source image ID is invalid.')
    }

    const csrfToken = await this.#session.requireCsrf()
    const pending = this.#pending?.sourceImageId === sourceImageId
      ? this.#pending
      : { sourceImageId, key: idempotencyKey(this.#randomBytes(IDEMPOTENCY_BYTES)) }
    this.#pending = pending
    const requestUrl = new URL(`/v1/images/${encodeURIComponent(sourceImageId)}/music-cover`, this.#uploadOrigin).toString()

    let response: Response
    try {
      response = await this.#fetch(requestUrl, {
        method: 'POST',
        credentials: 'include',
        redirect: 'error',
        headers: {
          Accept: 'application/json',
          'X-CSRF-Token': csrfToken,
          'Idempotency-Key': pending.key,
        },
      })
    } catch (error) {
      throw new MusicCoverClientError(
        isTimeout(error) ? 'MUSIC_COVER_TIMEOUT' : 'MUSIC_COVER_UNAVAILABLE',
        isTimeout(error) ? 'Music cover generation timed out.' : 'Music cover service is unavailable.',
      )
    }

    if (response.redirected || (response.url !== '' && response.url !== requestUrl)) {
      throw new MusicCoverClientError('MUSIC_COVER_REDIRECTED', 'Music cover request redirected unexpectedly.', response.status)
    }

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) this.#session.invalidate()
      const retryAfter = response.status === 429 ? retryAfterSeconds(response) : undefined
      const serverCode = await safeServerCode(response)
      if (response.status < 500 && response.status !== 408) this.#clearPending(pending)
      throw new MusicCoverClientError(
        response.status === 401 || response.status === 403
          ? 'MUSIC_COVER_UNAUTHORIZED'
          : response.status === 408
            ? 'MUSIC_COVER_TIMEOUT'
            : response.status === 429
              ? 'MUSIC_COVER_RATE_LIMITED'
              : serverCode ?? 'MUSIC_COVER_FAILED',
        response.status === 401 || response.status === 403
          ? 'Music cover authorization has expired.'
          : response.status === 408
            ? 'Music cover generation timed out.'
            : response.status === 429
              ? 'Music cover generation is temporarily rate limited.'
              : 'Music cover could not be generated.',
        response.status,
        retryAfter,
      )
    }

    let body: unknown
    try {
      body = await response.json()
    } catch {
      this.#clearPending(pending)
      throw new MusicCoverClientError('MUSIC_COVER_RESPONSE_INVALID', 'Music cover response is invalid.', response.status)
    }
    if (!isRecord(body) || Object.keys(body).length !== 1 || !('cover' in body)) {
      this.#clearPending(pending)
      throw new MusicCoverClientError('MUSIC_COVER_RESPONSE_INVALID', 'Music cover response is invalid.', response.status)
    }

    let cover: MusicCover
    try {
      cover = parseMusicCover(body.cover)
    } catch {
      this.#clearPending(pending)
      throw new MusicCoverClientError('MUSIC_COVER_RESPONSE_INVALID', 'Music cover response is invalid.', response.status)
    }
    if (!SOURCE_IMAGE_ID.test(cover.sourceImageId) || cover.sourceImageId !== sourceImageId) {
      this.#clearPending(pending)
      throw new MusicCoverClientError('MUSIC_COVER_RESPONSE_INVALID', 'Music cover response is invalid.', response.status)
    }

    this.#clearPending(pending)
    return cover
  }

  #clearPending(pending: PendingDerivation): void {
    if (this.#pending === pending) this.#pending = null
  }
}
