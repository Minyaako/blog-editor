import type { RegisteredMedia } from './contracts'

export interface PrepareInput {
  file: File | Blob
  id: string
  objectBase: string
  sourceRef: string
  rights: string
  manifestText: string
  lockText: string
}

export interface PreparedMediaChange {
  media: RegisteredMedia
  asset: Blob
  manifestText: string
  lockText: string
}

export class PrepareError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'PrepareError'
    this.code = code
  }
}

export interface PrepareClientOptions {
  endpoint?: string
  healthEndpoint?: string
  fetchImpl?: typeof fetch
}

const SOURCE_REF = /^shared:\/\/minyako\/blog\/[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*$/
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const MAX_BYTES = 20 * 1024 * 1024

function fail(code: string, message: string): never {
  throw new PrepareError(code, message)
}

function toBytes(value: ArrayBuffer | Uint8Array): Uint8Array {
  return value instanceof Uint8Array ? value : new Uint8Array(value)
}

async function bytesOf(file: File | Blob): Promise<Uint8Array> {
  return toBytes(await file.arrayBuffer())
}

function isWebp(bytes: Uint8Array): boolean {
  if (bytes.length < 16) return false
  return String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF'
    && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP'
}

function hasAnimation(bytes: Uint8Array): boolean {
  let offset = 12
  while (offset + 8 <= bytes.length) {
    const type = String.fromCharCode(...bytes.slice(offset, offset + 4))
    const size = bytes[offset + 4] | (bytes[offset + 5] << 8) | (bytes[offset + 6] << 16) | (bytes[offset + 7] << 24)
    if (type === 'VP8X' && offset + 8 < bytes.length && (bytes[offset + 8] & 0x02) !== 0) return true
    if (type === 'ANIM' || type === 'ANMF') return true
    if (size < 0 || offset + 8 + size > bytes.length) break
    offset += 8 + size + (size % 2)
  }
  return false
}

function decodeAsset(value: unknown): Blob {
  if (value instanceof Blob) return value
  let encoded: string | undefined
  let contentType = 'image/webp'
  if (typeof value === 'string') encoded = value
  if (value && typeof value === 'object') {
    const object = value as Record<string, unknown>
    if (typeof object.base64 === 'string') encoded = object.base64
    if (typeof object.data === 'string') encoded = object.data
    if (typeof object.content === 'string') encoded = object.content
    if (typeof object.contentType === 'string') contentType = object.contentType
  }
  if (!encoded) fail('PREPARE_ASSET_MISSING', 'Prepare response did not include a WebP asset.')
  try {
    const binary = atob(encoded)
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0))
    return new Blob([bytes], { type: contentType })
  } catch {
    fail('PREPARE_ASSET_INVALID', 'Prepare response asset is not valid base64.')
  }
}

function validateInput(input: PrepareInput, bytes: Uint8Array): void {
  if (!ID.test(input.id)) fail('PREPARE_ID_INVALID', 'Media id must be a lowercase stable slug.')
  if (!SOURCE_REF.test(input.sourceRef)) fail('PREPARE_SOURCE_REF_INVALID', 'sourceRef must use shared://minyako/blog/.')
  if (typeof input.objectBase !== 'string' || input.objectBase.trim() === '') fail('PREPARE_OBJECT_BASE_INVALID', 'objectBase is required.')
  if (typeof input.rights !== 'string') fail('PREPARE_RIGHTS_INVALID', 'rights must be a string.')
  if (bytes.byteLength > MAX_BYTES) fail('PREPARE_FILE_TOO_LARGE', 'WebP files must be 20 MiB or smaller.')
  if (!(input.file.type === '' || input.file.type === 'image/webp')) fail('PREPARE_NOT_WEBP', 'Only image/webp files are accepted.')
  if (!isWebp(bytes)) fail('PREPARE_NOT_WEBP', 'The selected file is not a WebP image.')
  if (hasAnimation(bytes)) fail('PREPARE_ANIMATED_WEBP', 'Animated or multi-frame WebP files are not accepted.')
}

function parseResponse(value: unknown): PreparedMediaChange {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('PREPARE_RESPONSE_INVALID', 'Prepare response must be an object.')
  const response = value as Record<string, unknown>
  if (!response.media || typeof response.media !== 'object' || typeof response.manifestText !== 'string' || typeof response.lockText !== 'string') {
    fail('PREPARE_RESPONSE_INVALID', 'Prepare response is missing media or registry text.')
  }
  const asset = decodeAsset(response.asset ?? response.assetBase64)
  const media = response.media as RegisteredMedia
  if (media.contentType !== 'image/webp' || typeof media.id !== 'string' || typeof media.file !== 'string' || typeof media.sha256 !== 'string') {
    fail('PREPARE_MEDIA_INVALID', 'Prepared media metadata is invalid.')
  }
  return { media, asset, manifestText: response.manifestText, lockText: response.lockText }
}

export class PrepareClient {
  readonly endpoint: string
  readonly healthEndpoint: string
  private readonly fetchImpl: typeof fetch
  constructor(options: PrepareClientOptions = {}) {
    this.endpoint = options.endpoint ?? '/api/media/prepare-imported'
    this.healthEndpoint = options.healthEndpoint ?? this.endpoint
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis)
  }

  async checkHealth(): Promise<boolean> {
    try {
      const response = await this.fetchImpl(this.healthEndpoint, { method: 'GET', headers: { Accept: 'application/json' } })
      return response.ok
    } catch {
      return false
    }
  }

  async prepareImportedWebp(input: PrepareInput): Promise<PreparedMediaChange> {
    const bytes = await bytesOf(input.file)
    validateInput(input, bytes)
    const form = new FormData()
    form.append('file', input.file, input.file instanceof File ? input.file.name : 'upload.webp')
    form.append('id', input.id)
    form.append('objectBase', input.objectBase)
    form.append('sourceRef', input.sourceRef)
    form.append('rights', input.rights)
    form.append('manifestText', input.manifestText)
    form.append('lockText', input.lockText)
    let response: Response
    try {
      response = await this.fetchImpl(this.endpoint, { method: 'POST', body: form, headers: { Accept: 'application/json' } })
    } catch {
      fail('PREPARE_UNAVAILABLE', 'Media preparation service is unavailable.')
    }
    if (!response.ok) fail(response.status === 503 ? 'PREPARE_UNAVAILABLE' : 'PREPARE_REJECTED', `Media preparation failed (${response.status}).`)
    let parsed: unknown
    try { parsed = await response.json() } catch { fail('PREPARE_RESPONSE_INVALID', 'Prepare response is not valid JSON.') }
    const prepared = parseResponse(parsed)
    const preparedBytes = await prepared.asset.arrayBuffer()
    if (prepared.asset.type !== 'image/webp' || !isWebp(new Uint8Array(preparedBytes)) || hasAnimation(new Uint8Array(preparedBytes)) || prepared.asset.size > MAX_BYTES) {
      fail('PREPARE_ASSET_INVALID', 'Prepare response asset is not a single-frame WebP under 20 MiB.')
    }
    if (!SOURCE_REF.test(prepared.media.sourceRef)) fail('PREPARE_SOURCE_REF_INVALID', 'Prepared sourceRef is outside the shared blog namespace.')
    return prepared
  }
}
