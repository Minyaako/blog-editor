import { MediaRegistryError, validateRegisteredMedia, type RegisteredMedia } from './contracts'
import type { PreparedMediaChange } from './prepare-client'

export const SOURCE_PREPARE_ENDPOINT = '/api/media/prepare-source' as const
export const SOURCE_PREPARE_MAX_BYTES = 20 * 1024 * 1024
export const SOURCE_PREPARE_INPUT_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const

type SourceInputType = typeof SOURCE_PREPARE_INPUT_TYPES[number]

export interface SourcePrepareInput {
  file: File
  id: string
  rights: string
  sourceUrl?: string
  manifestText: string
  lockText: string
}

export interface SourcePrepareCapability {
  version: 1
  inputTypes: readonly SourceInputType[]
  maxBytes: number
}

export interface PreparedSourceMedia extends PreparedMediaChange {
  media: RegisteredMedia & { sourceRef: `shared://minyako/blog/${string}` }
}

export interface SourcePrepareClientOptions {
  fetchImpl?: typeof fetch
}

export class SourcePrepareError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'SourcePrepareError'
    this.code = code
  }
}

const MEDIA_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

function fail(code: string, message: string): never {
  throw new SourcePrepareError(code, message)
}

function isExactInputTypeSet(value: unknown): value is SourceInputType[] {
  if (!Array.isArray(value) || value.length !== SOURCE_PREPARE_INPUT_TYPES.length) return false
  return SOURCE_PREPARE_INPUT_TYPES.every((type) => value.filter((candidate) => candidate === type).length === 1)
}

function parseCapability(value: unknown): SourcePrepareCapability {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return fail('SOURCE_CAPABILITY_UNSUPPORTED', 'Source-image prepare capability version 1 is unavailable.')
  }
  const capability = value as Record<string, unknown>
  const keys = Object.keys(capability).sort()
  if (keys.join(',') !== 'inputTypes,maxBytes,version'
    || capability.version !== 1
    || capability.maxBytes !== SOURCE_PREPARE_MAX_BYTES
    || !isExactInputTypeSet(capability.inputTypes)) {
    return fail('SOURCE_CAPABILITY_UNSUPPORTED', 'Source-image prepare capability version 1 is unavailable.')
  }
  return { version: 1, inputTypes: capability.inputTypes, maxBytes: SOURCE_PREPARE_MAX_BYTES }
}

function fourCc(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3])
}

function readUint32Le(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]
    + bytes[offset + 1] * 0x100
    + bytes[offset + 2] * 0x10000
    + bytes[offset + 3] * 0x1000000) >>> 0
}

function isSingleFrameWebp(bytes: Uint8Array): boolean {
  if (bytes.length < 26 || fourCc(bytes, 0) !== 'RIFF' || fourCc(bytes, 8) !== 'WEBP') return false
  if (readUint32Le(bytes, 4) !== bytes.length - 8) return false

  let offset = 12
  let hasExtendedHeader = false
  let imageChunks = 0
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) return false
    const type = fourCc(bytes, offset)
    const size = readUint32Le(bytes, offset + 4)
    const dataOffset = offset + 8
    const dataEnd = dataOffset + size
    const chunkEnd = dataEnd + (size % 2)
    if (dataEnd < dataOffset || chunkEnd > bytes.length) return false
    if (size % 2 === 1 && bytes[dataEnd] !== 0) return false

    if (type === 'VP8X') {
      if (hasExtendedHeader || offset !== 12 || size !== 10) return false
      const flags = bytes[dataOffset]
      if ((flags & 0xc1) !== 0 || (flags & 0x02) !== 0
        || bytes[dataOffset + 1] !== 0 || bytes[dataOffset + 2] !== 0 || bytes[dataOffset + 3] !== 0) return false
      hasExtendedHeader = true
    } else if (type === 'VP8 ') {
      if (size < 10
        || bytes[dataOffset + 3] !== 0x9d || bytes[dataOffset + 4] !== 0x01 || bytes[dataOffset + 5] !== 0x2a
        || ((bytes[dataOffset + 6] | (bytes[dataOffset + 7] << 8)) & 0x3fff) === 0
        || ((bytes[dataOffset + 8] | (bytes[dataOffset + 9] << 8)) & 0x3fff) === 0) return false
      imageChunks += 1
    } else if (type === 'VP8L') {
      if (size < 5 || bytes[dataOffset] !== 0x2f || (bytes[dataOffset + 4] & 0xe0) !== 0) return false
      imageChunks += 1
    } else if (type === 'ANIM' || type === 'ANMF') {
      return false
    }
    if (imageChunks > 1) return false
    offset = chunkEnd
  }
  return imageChunks === 1
}

function hasJsonContentType(response: Response): boolean {
  return response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() === 'application/json'
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  try {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
  } catch {
    return fail('SOURCE_PREPARE_RESPONSE_INVALID', 'Prepared asset SHA-256 could not be verified.')
  }
}

async function decodeWebpWithBrowser(asset: Blob): Promise<ImageBitmap> {
  if (typeof globalThis.createImageBitmap !== 'function') {
    return fail('SOURCE_PREPARE_RESPONSE_INVALID', 'Prepared asset cannot be decoded in this browser.')
  }
  return globalThis.createImageBitmap(asset)
}

async function validateDecodedWebp(asset: Blob, media: RegisteredMedia): Promise<void> {
  let decoded: ImageBitmap | undefined
  try {
    decoded = await decodeWebpWithBrowser(asset)
    if (!decoded
      || typeof decoded.close !== 'function'
      || !Number.isSafeInteger(decoded.width)
      || !Number.isSafeInteger(decoded.height)
      || decoded.width <= 0
      || decoded.height <= 0
      || decoded.width !== media.width
      || decoded.height !== media.height) {
      fail('SOURCE_PREPARE_RESPONSE_INVALID', 'Prepared asset decoded dimensions do not match its media metadata.')
    }
  } catch (error) {
    if (error instanceof SourcePrepareError) throw error
    fail('SOURCE_PREPARE_RESPONSE_INVALID', 'Prepared asset cannot be decoded as WebP.')
  } finally {
    try {
      decoded?.close()
    } catch {
      // Decoding has already completed; cleanup errors must not expose browser details.
    }
  }
}

function decodeAsset(value: unknown): Blob {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return fail('SOURCE_PREPARE_RESPONSE_INVALID', 'Source prepare response is missing its WebP asset.')
  }
  const asset = value as Record<string, unknown>
  if (asset.contentType !== 'image/webp' || typeof asset.base64 !== 'string') {
    return fail('SOURCE_PREPARE_RESPONSE_INVALID', 'Source prepare response contains an invalid WebP asset.')
  }
  try {
    const binary = atob(asset.base64)
    return new Blob([Uint8Array.from(binary, (character) => character.charCodeAt(0))], { type: 'image/webp' })
  } catch {
    return fail('SOURCE_PREPARE_RESPONSE_INVALID', 'Source prepare response contains invalid base64.')
  }
}

function parsePreparedResponse(value: unknown): PreparedSourceMedia {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return fail('SOURCE_PREPARE_RESPONSE_INVALID', 'Source prepare response must be an object.')
  }
  const response = value as Record<string, unknown>
  const keys = Object.keys(response).sort()
  if (keys.join(',') !== 'asset,lockText,manifestText,media' || typeof response.manifestText !== 'string' || typeof response.lockText !== 'string') {
    return fail('SOURCE_PREPARE_RESPONSE_INVALID', 'Source prepare response fields are invalid.')
  }
  let media: RegisteredMedia
  try {
    media = validateRegisteredMedia(response.media, 0)
  } catch (error) {
    if (error instanceof MediaRegistryError && error.code === 'MEDIA_SOURCE_REF_INVALID') {
      return fail('SOURCE_PREPARE_SOURCE_REF_INVALID', 'Prepared sourceRef is outside the shared blog namespace.')
    }
    return fail('SOURCE_PREPARE_RESPONSE_INVALID', 'Source prepare response contains invalid media metadata.')
  }
  const asset = decodeAsset(response.asset)
  return {
    media: media as RegisteredMedia & { sourceRef: `shared://minyako/blog/${string}` },
    asset,
    manifestText: response.manifestText,
    lockText: response.lockText,
  }
}

function validateInput(input: SourcePrepareInput): void {
  if (!(input.file instanceof File)) fail('SOURCE_FILE_INVALID', 'A source image file is required.')
  if (!SOURCE_PREPARE_INPUT_TYPES.includes(input.file.type as SourceInputType)) {
    fail('SOURCE_FILE_TYPE_INVALID', 'Only PNG, JPEG, and WebP source images are accepted.')
  }
  if (input.file.size > SOURCE_PREPARE_MAX_BYTES) fail('SOURCE_FILE_TOO_LARGE', 'Source images must be 20 MiB or smaller.')
  if (!MEDIA_ID.test(input.id)) fail('SOURCE_MEDIA_ID_INVALID', 'Media id must be a lowercase stable slug.')
  if (typeof input.rights !== 'string') fail('SOURCE_RIGHTS_INVALID', 'Rights must be a string.')
  if (input.sourceUrl !== undefined && typeof input.sourceUrl !== 'string') fail('SOURCE_URL_INVALID', 'Source URL must be a string when provided.')
  if (typeof input.manifestText !== 'string' || typeof input.lockText !== 'string') fail('SOURCE_REGISTRY_TEXT_INVALID', 'Current manifest and lock text are required.')
}

export class SourcePrepareClient {
  private readonly fetchImpl: typeof fetch

  constructor(options: SourcePrepareClientOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis)
  }

  async checkCapability(): Promise<SourcePrepareCapability> {
    let response: Response
    try {
      response = await this.fetchImpl(SOURCE_PREPARE_ENDPOINT, {
        method: 'GET',
        credentials: 'same-origin',
        redirect: 'error',
        headers: { Accept: 'application/json' },
      })
    } catch {
      return fail('SOURCE_PREPARE_UNAVAILABLE', 'Source-image preparation service is unavailable.')
    }
    if (response.redirected) fail('SOURCE_PREPARE_REDIRECT', 'Source-image prepare redirects are forbidden.')
    if (!response.ok) fail('SOURCE_PREPARE_UNAVAILABLE', 'Source-image preparation service is unavailable.')
    if (!hasJsonContentType(response)) fail('SOURCE_CAPABILITY_UNSUPPORTED', 'Source-image prepare capability version 1 is unavailable.')
    let parsed: unknown
    try {
      parsed = await response.json()
    } catch {
      return fail('SOURCE_CAPABILITY_UNSUPPORTED', 'Source-image prepare capability version 1 is unavailable.')
    }
    return parseCapability(parsed)
  }

  async prepareSourceImage(input: SourcePrepareInput): Promise<PreparedSourceMedia> {
    validateInput(input)
    const form = new FormData()
    form.append('file', input.file, input.file.name)
    form.append('id', input.id)
    form.append('rights', input.rights)
    if (input.sourceUrl) form.append('sourceUrl', input.sourceUrl)
    form.append('manifestText', input.manifestText)
    form.append('lockText', input.lockText)
    let response: Response
    try {
      response = await this.fetchImpl(SOURCE_PREPARE_ENDPOINT, {
        method: 'POST',
        credentials: 'same-origin',
        redirect: 'error',
        headers: { Accept: 'application/json' },
        body: form,
      })
    } catch {
      return fail('SOURCE_PREPARE_UNAVAILABLE', 'Source-image preparation service is unavailable.')
    }
    if (response.redirected) fail('SOURCE_PREPARE_REDIRECT', 'Source-image prepare redirects are forbidden.')
    if (!response.ok) {
      const code = response.status === 503 ? 'SOURCE_PREPARE_UNAVAILABLE' : 'SOURCE_PREPARE_REJECTED'
      fail(code, code === 'SOURCE_PREPARE_UNAVAILABLE' ? 'Source-image preparation service is unavailable.' : `Source-image preparation failed (${response.status}).`)
    }
    if (!hasJsonContentType(response)) fail('SOURCE_PREPARE_RESPONSE_INVALID', 'Source prepare response must use application/json.')
    let parsed: unknown
    try {
      parsed = await response.json()
    } catch {
      return fail('SOURCE_PREPARE_RESPONSE_INVALID', 'Source prepare response is not valid JSON.')
    }
    const prepared = parsePreparedResponse(parsed)
    const bytes = new Uint8Array(await prepared.asset.arrayBuffer())
    if (prepared.asset.size > SOURCE_PREPARE_MAX_BYTES || prepared.asset.type !== 'image/webp' || !isSingleFrameWebp(bytes)) {
      fail('SOURCE_PREPARE_RESPONSE_INVALID', 'Prepared asset must be a single-frame WebP no larger than 20 MiB.')
    }
    if (await sha256Hex(bytes) !== prepared.media.sha256) {
      fail('SOURCE_PREPARE_RESPONSE_INVALID', 'Prepared asset SHA-256 does not match its media metadata.')
    }
    await validateDecodedWebp(prepared.asset, prepared.media)
    return prepared
  }
}
