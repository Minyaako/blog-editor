import { BRIDGE_UPLOAD_ORIGIN, validateBridgeMessage, type BridgeCompletedImage } from './hosted-bridge-contract'
import { UploadServiceSessionClient, type UploadServiceSession } from './upload-service-session'

const REQUEST_BYTES = 16
const UPLOAD_TIMEOUT_MS = 120_000

export interface HostedUploadInput {
  file: File
  name?: string
  alt?: string
  rights?: string
  sourceUrl?: string
}

export interface HostedUploadResult {
  requestId: string
  image: BridgeCompletedImage
}

export interface HostedLibraryImage {
  image: BridgeCompletedImage
  archivedAt: string | null
}

export interface HostedUploadClientOptions {
  fetch?: typeof fetch
  createXhr?: () => XMLHttpRequest
  openPopup?: (url: string) => Window | null
  randomBytes?: (length: number) => Uint8Array
  session?: UploadServiceSession
  /** Test-only transport seam. Production builds always use the fixed upload origin. */
  uploadOrigin?: string
}

export class HostedUploadError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'HostedUploadError'
    this.code = code
  }
}

function requestId(bytes: Uint8Array): string {
  if (bytes.length !== REQUEST_BYTES) throw new HostedUploadError('UPLOAD_RANDOM_INVALID', '上传请求随机数长度无效。')
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function normalizedFields(input: HostedUploadInput): string {
  return JSON.stringify({
    name: input.name?.trim() ?? '',
    alt: input.alt?.trim() ?? '',
    rights: input.rights?.trim() ?? '',
    sourceUrl: input.sourceUrl?.trim() ?? '',
  })
}

function responseImage(value: unknown, id: string): BridgeCompletedImage {
  const body = object(value)
  const image = object(body?.image)
  if (!image) throw new HostedUploadError('UPLOAD_RESPONSE_INVALID', '图床返回了无效的图片记录。')
  const message = validateBridgeMessage({
    type: 'minyako.media-upload.completed',
    version: 1,
    requestId: id,
    image: {
      providerId: image.id,
      namespace: image.namespace,
      name: image.name,
      alt: image.alt,
      rights: image.rights,
      kind: image.kind,
      contentType: image.contentType,
      sha256: image.sha256,
      width: image.width,
      height: image.height,
      frames: image.frames,
      bytes: image.bytes,
      url: image.url,
      createdAt: image.createdAt,
    },
  }, id)
  if (message.type !== 'minyako.media-upload.completed') throw new HostedUploadError('UPLOAD_RESPONSE_INVALID', '图床返回了无效的图片记录。')
  return message.image
}

function libraryImage(value: unknown): HostedLibraryImage {
  const record = object(value)
  if (!record || (record.archivedAt !== null && typeof record.archivedAt !== 'string')) {
    throw new HostedUploadError('UPLOAD_RESPONSE_INVALID', '图床返回了无效的图片记录。')
  }
  return {
    image: responseImage({ image: record }, '0'.repeat(32)),
    archivedAt: record.archivedAt,
  }
}

export class HostedUploadClient {
  private readonly fetcher: typeof fetch
  private readonly createXhr: () => XMLHttpRequest
  private readonly randomBytes: (length: number) => Uint8Array
  private readonly uploadOrigin: string
  private readonly session: UploadServiceSession
  private pendingUpload: { file: File; fields: string; requestId: string } | null = null

  constructor(options: HostedUploadClientOptions = {}) {
    this.fetcher = options.fetch ?? globalThis.fetch.bind(globalThis)
    this.createXhr = options.createXhr ?? (() => new XMLHttpRequest())
    this.randomBytes = options.randomBytes ?? (length => crypto.getRandomValues(new Uint8Array(length)))
    this.uploadOrigin = import.meta.env.MODE === 'test' && options.uploadOrigin !== undefined
      ? new URL(options.uploadOrigin).origin
      : BRIDGE_UPLOAD_ORIGIN
    this.session = options.session ?? new UploadServiceSessionClient({
      fetch: options.fetch,
      openPopup: options.openPopup,
      uploadOrigin: options.uploadOrigin,
    })
  }

  async checkSession(): Promise<{ authenticated: boolean }> {
    return this.session.check()
  }

  openAuthorization(): Window | null {
    return this.session.openAuthorization()
  }

  async listAllImages(): Promise<HostedLibraryImage[]> {
    const images: HostedLibraryImage[] = []
    const seenCursors = new Set<string>()
    let cursor: string | null = null
    do {
      const url = new URL('/v1/images', this.uploadOrigin)
      url.searchParams.set('namespace', 'blog')
      url.searchParams.set('limit', '100')
      url.searchParams.set('includeArchived', 'true')
      if (cursor !== null) url.searchParams.set('cursor', cursor)
      const response = await this.fetcher(url.toString(), {
        credentials: 'include',
        headers: { Accept: 'application/json' },
        redirect: 'error',
      })
      if (response.status === 401 || response.status === 403) {
        this.session.invalidate()
        throw new HostedUploadError('UPLOAD_UNAUTHORIZED', '请先授权图床。')
      }
      if (!response.ok || response.redirected) throw new HostedUploadError('UPLOAD_LIST_FAILED', '无法读取图床媒体库。')
      const body = object(await response.json())
      if (!body || !Array.isArray(body.images) || (body.nextCursor !== null && typeof body.nextCursor !== 'string')) {
        throw new HostedUploadError('UPLOAD_RESPONSE_INVALID', '图床返回了无效的媒体列表。')
      }
      images.push(...body.images.map(libraryImage))
      cursor = body.nextCursor
      if (cursor !== null && (cursor.length === 0 || seenCursors.has(cursor))) {
        throw new HostedUploadError('UPLOAD_RESPONSE_INVALID', '图床返回了无效的分页游标。')
      }
      if (cursor !== null) seenCursors.add(cursor)
    } while (cursor !== null)
    return images
  }

  async upload(input: HostedUploadInput, onProgress: (percent: number) => void = () => {}): Promise<HostedUploadResult> {
    const csrfToken = await this.session.requireCsrf()
    const fields = normalizedFields(input)
    const id = this.pendingUpload?.file === input.file && this.pendingUpload.fields === fields
      ? this.pendingUpload.requestId
      : requestId(this.randomBytes(REQUEST_BYTES))
    this.pendingUpload = { file: input.file, fields, requestId: id }
    const body = new FormData()
    body.append('file', input.file)
    body.append('namespace', 'blog')
    for (const [name, value] of Object.entries({ name: input.name, alt: input.alt, rights: input.rights, sourceUrl: input.sourceUrl })) {
      const normalized = value?.trim()
      if (normalized) body.append(name, normalized)
    }

    return new Promise((resolve, reject) => {
      const xhr = this.createXhr()
      xhr.open('POST', new URL('/v1/images', this.uploadOrigin).toString())
      xhr.withCredentials = true
      xhr.timeout = UPLOAD_TIMEOUT_MS
      xhr.setRequestHeader('Accept', 'application/json')
      xhr.setRequestHeader('X-CSRF-Token', csrfToken)
      xhr.setRequestHeader('Idempotency-Key', id)
      xhr.upload.onprogress = event => {
        if (event.lengthComputable && event.total > 0) onProgress(Math.round(event.loaded / event.total * 100))
      }
      xhr.onerror = () => reject(new HostedUploadError('UPLOAD_NETWORK_ERROR', '上传连接中断，请重试。'))
      xhr.onabort = () => reject(new HostedUploadError('UPLOAD_ABORTED', '上传已取消。'))
      xhr.ontimeout = () => reject(new HostedUploadError('UPLOAD_TIMEOUT', '上传等待超时，请使用同一文件重试。'))
      xhr.onload = () => {
        if (xhr.status === 401 || xhr.status === 403) {
          this.session.invalidate()
          reject(new HostedUploadError('UPLOAD_UNAUTHORIZED', '图床授权已失效，请重新授权。'))
          return
        }
        let parsed: unknown
        try { parsed = JSON.parse(xhr.responseText) } catch {
          reject(new HostedUploadError('UPLOAD_RESPONSE_INVALID', '图床返回了无法解析的响应。'))
          return
        }
        if (xhr.status < 200 || xhr.status >= 300) {
          const error = object(object(parsed)?.error)
          reject(new HostedUploadError(typeof error?.code === 'string' ? error.code : 'UPLOAD_FAILED', typeof error?.message === 'string' ? error.message : '上传失败，请重试。'))
          return
        }
        try {
          const image = responseImage(parsed, id)
          this.pendingUpload = null
          resolve({ requestId: id, image })
        } catch (error) {
          reject(error)
        }
      }
      xhr.send(body)
    })
  }
}
