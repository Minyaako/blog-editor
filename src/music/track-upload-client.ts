import { parseMusicLibrary, type MusicTrack } from '../contracts/music-library'
import { UploadServiceSessionClient, type UploadServiceSession } from '../media/upload-service-session'

export const TRACK_UPLOAD_ORIGIN = 'https://upload.example.invalid' as const

export interface TrackUploadInput {
  audio: File
  lyrics?: File | null
}

export type TrackUploadProgress =
  | { readonly phase: 'uploading'; readonly loaded: number; readonly total: number; readonly percent: number }
  | { readonly phase: 'processing' }

export interface TrackUploadClientOptions {
  fetchImpl?: typeof fetch
  createXhr?: () => XMLHttpRequest
  randomBytes?: (length: number) => Uint8Array
  session?: UploadServiceSession
}

export class TrackUploadError extends Error {
  readonly code: string
  readonly status?: number
  readonly retryAfter?: number

  constructor(code: string, message: string, status?: number, retryAfter?: number) {
    super(message)
    this.name = 'TrackUploadError'
    this.code = code
    this.status = status
    this.retryAfter = retryAfter
  }
}

function randomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length))
}

function idempotencyKey(bytes: Uint8Array): string {
  if (bytes.length !== 16) throw new TrackUploadError('TRACK_IDEMPOTENCY_INVALID', 'Unable to create an idempotency key.')
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function retryAfterSecondsFromXhr(xhr: XMLHttpRequest): number | undefined {
  const value = xhr.getResponseHeader('Retry-After')
  if (value === null || !/^\d+$/u.test(value.trim())) return undefined
  const seconds = Number(value.trim())
  return Number.isSafeInteger(seconds) ? seconds : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function trackFromResponse(value: unknown): MusicTrack {
  if (!isRecord(value) || !('track' in value)) throw new TrackUploadError('TRACK_RESPONSE_INVALID', 'Track upload response is invalid.')
  const raw = value.track
  if (!isRecord(raw) || 'groupId' in raw) throw new TrackUploadError('TRACK_RESPONSE_INVALID', 'Track upload response is invalid.')
  try {
    const parsed = parseMusicLibrary({
      version: 1,
      enabled: false,
      groups: [{ id: '0', label: '隐藏', listed: false, order: 0 }],
      tracks: [{ ...raw, groupId: '0' }],
    })
    return parsed.tracks[0]!
  } catch {
    throw new TrackUploadError('TRACK_RESPONSE_INVALID', 'Track upload response is invalid.')
  }
}

interface PendingUpload {
  audio: Blob
  lyrics: Blob | null
  key: string
}

export class TrackUploadClient {
  private readonly createXhr: () => XMLHttpRequest
  private readonly randomBytes: (length: number) => Uint8Array
  private readonly session: UploadServiceSession
  private pendingUpload: PendingUpload | null = null

  constructor(options: TrackUploadClientOptions = {}) {
    this.createXhr = options.createXhr ?? (() => new XMLHttpRequest())
    this.randomBytes = options.randomBytes ?? randomBytes
    this.session = options.session ?? new UploadServiceSessionClient({ fetch: options.fetchImpl })
  }

  private uploadTrack(form: FormData, csrfToken: string, key: string, onProgress?: (state: TrackUploadProgress) => void): Promise<MusicTrack> {
    // XHR is required here for byte progress, but browsers expose no
    // `redirect: 'error'`/`manual` control for XHR. A responseURL mismatch can
    // therefore only detect a redirect after the user agent may have replayed
    // the body; it is not redirect prevention. The security boundary is this
    // fixed, non-caller-controlled HTTPS target plus the deployment contract
    // that upload.example.invalid serves it without redirects and remains the only
    // upload origin allowed by the editor's CSP.
    const uploadUrl = `${TRACK_UPLOAD_ORIGIN}/v1/tracks`
    return new Promise((resolve, reject) => {
      const xhr = this.createXhr()
      xhr.open('POST', uploadUrl, true)
      xhr.withCredentials = true
      xhr.responseType = 'text'
      xhr.setRequestHeader('Accept', 'application/json')
      xhr.setRequestHeader('X-CSRF-Token', csrfToken)
      xhr.setRequestHeader('Idempotency-Key', key)
      xhr.upload.onprogress = (event) => {
        if (!event.lengthComputable || event.total <= 0) return
        const loaded = Math.min(event.total, Math.max(0, event.loaded))
        onProgress?.({ phase: 'uploading', loaded, total: event.total, percent: Math.round((loaded / event.total) * 100) })
      }
      xhr.upload.onload = () => { onProgress?.({ phase: 'processing' }) }
      xhr.onerror = () => { reject(new TrackUploadError('TRACK_UPLOAD_UNAVAILABLE', 'Music upload service is unavailable.')) }
      xhr.onabort = () => { reject(new TrackUploadError('TRACK_UPLOAD_ABORTED', 'Music track upload was interrupted.')) }
      xhr.onload = () => {
        // Defense-in-depth detection only; see the no-redirect boundary above.
        if (xhr.responseURL && xhr.responseURL !== uploadUrl) {
          reject(new TrackUploadError('TRACK_UPLOAD_REDIRECTED', 'Music track upload redirected unexpectedly.', xhr.status))
          return
        }
        if (xhr.status < 200 || xhr.status >= 300) {
          if (xhr.status === 401 || xhr.status === 403) this.session.invalidate()
          reject(new TrackUploadError(
            xhr.status === 429 ? 'TRACK_RATE_LIMITED' : xhr.status === 401 || xhr.status === 403 ? 'TRACK_SESSION_UNAUTHORIZED' : 'TRACK_UPLOAD_FAILED',
            xhr.status === 429 ? 'Music upload is temporarily rate limited.' : 'Music track upload failed.',
            xhr.status,
            retryAfterSecondsFromXhr(xhr),
          ))
          return
        }
        let body: unknown
        try {
          body = JSON.parse(xhr.responseText)
        } catch {
          body = undefined
        }
        try {
          resolve(trackFromResponse(body))
        } catch (error) {
          reject(error)
        }
      }
      xhr.send(form)
    })
  }

  async upload(input: TrackUploadInput, onProgress?: (state: TrackUploadProgress) => void): Promise<MusicTrack> {
    if (!(input.audio instanceof Blob) || input.audio.size <= 0) throw new TrackUploadError('TRACK_AUDIO_INVALID', 'An MP3 file is required.')
    if (input.lyrics !== undefined && input.lyrics !== null && (!(input.lyrics instanceof Blob) || input.lyrics.size <= 0)) throw new TrackUploadError('TRACK_LYRICS_INVALID', 'Lyrics must be a non-empty LRC file.')
    const csrfToken = await this.session.requireCsrf()
    const lyrics = input.lyrics ?? null
    const pending = this.pendingUpload?.audio === input.audio && this.pendingUpload.lyrics === lyrics
      ? this.pendingUpload
      : { audio: input.audio, lyrics, key: idempotencyKey(this.randomBytes(16)) }
    this.pendingUpload = pending
    const form = new FormData()
    form.append('audio', input.audio, input.audio.name)
    if (lyrics !== null) form.append('lyrics', lyrics, lyrics.name)
    form.append('namespace', 'blog')

    const track = await this.uploadTrack(form, csrfToken, pending.key, onProgress)
    if (this.pendingUpload?.audio === pending.audio && this.pendingUpload.lyrics === pending.lyrics && this.pendingUpload.key === pending.key) this.pendingUpload = null
    return track
  }
}
