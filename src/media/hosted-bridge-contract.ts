import canonicalize from 'canonicalize'
import { parseMusicCover, type MusicCover } from '../contracts/music-library'

/**
 * Exact validation for the upload-origin bridge protocol and its full-page
 * fallback fragment. The upload service (`https://upload.example.invalid/bridge`)
 * returns only non-secret image metadata to `https://editor.example.invalid`
 * through a fixed-target postMessage handoff or an RFC 8785 canonical JSON
 * fragment (`#bridge=v1.<unpadded base64url>`). Every field, key, and byte
 * here is treated as untrusted input.
 */

export const BRIDGE_UPLOAD_ORIGIN = 'https://upload.example.invalid' as const
export const BRIDGE_EDITOR_ORIGIN = 'https://editor.example.invalid' as const
export const BRIDGE_FRAGMENT_PREFIX = '#bridge=v1.' as const
export const BRIDGE_FRAGMENT_BYTE_LIMIT = 8192

export type BridgeReadyMessage = {
  type: 'minyako.media-upload.ready'
  version: 1
  requestId: string
}

export type BridgeCancelledMessage = {
  type: 'minyako.media-upload.cancelled'
  version: 1
  requestId: string
}

export type BridgeErrorMessage = {
  type: 'minyako.media-upload.error'
  version: 1
  requestId: string
  error: {
    code: string
    serviceRequestId?: string
  }
}

export interface BridgeCompletedImage {
  providerId: string
  namespace: 'blog'
  name: string | null
  alt: string | null
  rights: string | null
  kind: 'webp'
  contentType: 'image/webp'
  sha256: string
  width: number
  height: number
  frames: 1
  bytes: number
  url: string
  createdAt: string
}

export interface BridgeCompletedMessage {
  type: 'minyako.media-upload.completed'
  version: 1
  requestId: string
  image: BridgeCompletedImage
}

export interface MusicCoverCompletedMessage {
  type: 'minyako.music-cover.completed'
  version: 1
  requestId: string
  cover: MusicCover
}

export type BridgeMessage = BridgeReadyMessage | BridgeCancelledMessage | BridgeErrorMessage | BridgeCompletedMessage | MusicCoverCompletedMessage

const REQUEST_ID = /^[a-f0-9]{32}$/
const PROVIDER_ID = /^img_[A-Za-z0-9_-]{24}$/
const SHA256 = /^[a-f0-9]{64}$/
const ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/
const SERVICE_REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/

const MESSAGE_TYPES = new Set<string>([
  'minyako.media-upload.ready',
  'minyako.media-upload.completed',
  'minyako.media-upload.cancelled',
  'minyako.media-upload.error',
  'minyako.music-cover.completed',
])

const IMAGE_KEYS = [
  'providerId', 'namespace', 'name', 'alt', 'rights', 'kind',
  'contentType', 'sha256', 'width', 'height', 'frames', 'bytes', 'url', 'createdAt',
] as const

export class BridgeContractError extends Error {
  readonly code: string
  readonly path: string
  constructor(code: string, path: string, message: string) {
    super(message)
    this.name = 'BridgeContractError'
    this.code = code
    this.path = path
  }
}

function fail(code: string, path: string, message: string): never {
  throw new BridgeContractError(code, path, message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function assertExactKeys(value: Record<string, unknown>, allowed: readonly string[], path: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fail('BRIDGE_EXTRA_FIELD', `${path}.${key}`, `Unexpected field ${key}.`)
  }
}

function assertRequestId(value: unknown, path: string): string {
  if (typeof value !== 'string' || !REQUEST_ID.test(value)) {
    fail('BRIDGE_REQUEST_ID_INVALID', path, 'Bridge request ID must be 32 lowercase hexadecimal characters.')
  }
  return value
}

function canonicalInstant(value: string): boolean {
  const date = new Date(value)
  return !Number.isNaN(date.getTime()) && date.toISOString() === value
}

function assertPositiveInteger(value: unknown, path: string): void {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    fail('BRIDGE_NUMBER_INVALID', path, 'Field must be a positive safe integer.')
  }
}

function assertNonNegativeInteger(value: unknown, path: string): void {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    fail('BRIDGE_NUMBER_INVALID', path, 'Field must be a non-negative safe integer.')
  }
}

function validateImage(value: unknown): BridgeCompletedImage {
  if (!isRecord(value)) fail('BRIDGE_IMAGE_INVALID', 'image', 'Completed image must be an object.')
  const image = value
  assertExactKeys(image, IMAGE_KEYS, 'image')
  if (typeof image.providerId !== 'string' || !PROVIDER_ID.test(image.providerId)) {
    fail('BRIDGE_IMAGE_PROVIDER_ID_INVALID', 'image.providerId', 'Hosted provider id is invalid.')
  }
  if (image.namespace !== 'blog') {
    fail('BRIDGE_IMAGE_NAMESPACE_INVALID', 'image.namespace', 'Only the blog namespace is accepted.')
  }
  for (const field of ['name', 'alt', 'rights'] as const) {
    if (image[field] !== null && typeof image[field] !== 'string') {
      fail('BRIDGE_IMAGE_FIELD_INVALID', `image.${field}`, `${field} must be a string or null.`)
    }
  }
  if (image.kind !== 'webp') {
    fail('BRIDGE_IMAGE_KIND_INVALID', 'image.kind', 'Only static WebP media is accepted.')
  }
  if (image.contentType !== 'image/webp') {
    fail('BRIDGE_IMAGE_CONTENT_TYPE_INVALID', 'image.contentType', 'Only image/webp is accepted.')
  }
  if (typeof image.sha256 !== 'string' || !SHA256.test(image.sha256)) {
    fail('BRIDGE_IMAGE_SHA256_INVALID', 'image.sha256', 'sha256 must be lowercase hexadecimal SHA-256.')
  }
  assertPositiveInteger(image.width, 'image.width')
  assertPositiveInteger(image.height, 'image.height')
  if (image.frames !== 1) {
    fail('BRIDGE_IMAGE_FRAMES_INVALID', 'image.frames', 'Hosted WebP must contain one frame.')
  }
  assertNonNegativeInteger(image.bytes, 'image.bytes')
  const expectedUrl = `https://media.example.invalid/blog/${(image.sha256 as string).slice(0, 2)}/${image.sha256}.webp`
  if (image.url !== expectedUrl) {
    fail('BRIDGE_IMAGE_URL_INVALID', 'image.url', 'Hosted URL does not match its SHA-256.')
  }
  if (typeof image.createdAt !== 'string' || !canonicalInstant(image.createdAt)) {
    fail('BRIDGE_IMAGE_CREATED_AT_INVALID', 'image.createdAt', 'createdAt must be a canonical UTC instant.')
  }
  return {
    providerId: image.providerId as string,
    namespace: 'blog',
    name: image.name as string | null,
    alt: image.alt as string | null,
    rights: image.rights as string | null,
    kind: 'webp',
    contentType: 'image/webp',
    sha256: image.sha256 as string,
    width: image.width as number,
    height: image.height as number,
    frames: 1,
    bytes: image.bytes as number,
    url: image.url as string,
    createdAt: image.createdAt as string,
  }
}

function validateSimpleMessage(value: Record<string, unknown>, type: BridgeReadyMessage['type'] | BridgeCancelledMessage['type']): BridgeReadyMessage | BridgeCancelledMessage {
  assertExactKeys(value, ['type', 'version', 'requestId'], type)
  if (value.version !== 1) fail('BRIDGE_VERSION_INVALID', 'version', 'Only bridge version 1 is supported.')
  const requestId = assertRequestId(value.requestId, 'requestId')
  return { type, version: 1, requestId }
}

function validateErrorMessage(value: Record<string, unknown>): BridgeErrorMessage {
  assertExactKeys(value, ['type', 'version', 'requestId', 'error'], 'minyako.media-upload.error')
  if (value.version !== 1) fail('BRIDGE_VERSION_INVALID', 'version', 'Only bridge version 1 is supported.')
  const requestId = assertRequestId(value.requestId, 'requestId')
  if (!isRecord(value.error)) fail('BRIDGE_ERROR_INVALID', 'error', 'Bridge error must be an object.')
  assertExactKeys(value.error, ['code', 'serviceRequestId'], 'error')
  if (typeof value.error.code !== 'string' || !ERROR_CODE.test(value.error.code)) {
    fail('BRIDGE_ERROR_CODE_INVALID', 'error.code', 'Bridge error code is invalid.')
  }
  if (value.error.serviceRequestId !== undefined) {
    if (typeof value.error.serviceRequestId !== 'string' || !SERVICE_REQUEST_ID.test(value.error.serviceRequestId)) {
      fail('BRIDGE_ERROR_REQUEST_ID_INVALID', 'error.serviceRequestId', 'Bridge service request id is invalid.')
    }
  }
  const error: BridgeErrorMessage['error'] = { code: value.error.code }
  if (typeof value.error.serviceRequestId === 'string') error.serviceRequestId = value.error.serviceRequestId
  return { type: 'minyako.media-upload.error', version: 1, requestId, error }
}

function validateCompletedMessage(value: unknown): BridgeCompletedMessage {
  if (!isRecord(value)) fail('BRIDGE_MESSAGE_INVALID', 'message', 'Completed bridge message must be an object.')
  assertExactKeys(value, ['type', 'version', 'requestId', 'image'], 'minyako.media-upload.completed')
  if (value.version !== 1) fail('BRIDGE_VERSION_INVALID', 'version', 'Only bridge version 1 is supported.')
  const requestId = assertRequestId(value.requestId, 'requestId')
  const image = validateImage(value.image)
  return { type: 'minyako.media-upload.completed', version: 1, requestId, image }
}

function validateMusicCoverCompletedMessage(value: unknown): MusicCoverCompletedMessage {
  if (!isRecord(value)) fail('BRIDGE_MESSAGE_INVALID', 'message', 'Music cover bridge message must be an object.')
  assertExactKeys(value, ['type', 'version', 'requestId', 'cover'], 'minyako.music-cover.completed')
  if (value.version !== 1) fail('BRIDGE_VERSION_INVALID', 'version', 'Only bridge version 1 is supported.')
  const requestId = assertRequestId(value.requestId, 'requestId')
  try {
    return { type: 'minyako.music-cover.completed', version: 1, requestId, cover: parseMusicCover(value.cover) }
  } catch {
    fail('BRIDGE_MUSIC_COVER_INVALID', 'cover', 'Music cover must use the immutable hosted-image shape.')
  }
}

/** Validates an untrusted postMessage payload as a version-1 bridge message. */
export function validateBridgeMessage(value: unknown, expectedRequestId?: string): BridgeMessage {
  if (!isRecord(value)) fail('BRIDGE_MESSAGE_INVALID', 'message', 'Bridge message must be an object.')
  if (typeof value.type !== 'string' || !MESSAGE_TYPES.has(value.type)) {
    fail('BRIDGE_TYPE_INVALID', 'message.type', 'Bridge message type is unsupported.')
  }
  let message: BridgeMessage
  switch (value.type) {
    case 'minyako.media-upload.ready':
    case 'minyako.media-upload.cancelled':
      message = validateSimpleMessage(value, value.type)
      break
    case 'minyako.media-upload.error':
      message = validateErrorMessage(value)
      break
    case 'minyako.media-upload.completed':
      message = validateCompletedMessage(value)
      break
    case 'minyako.music-cover.completed':
      message = validateMusicCoverCompletedMessage(value)
      break
    default:
      fail('BRIDGE_TYPE_INVALID', 'message.type', 'Bridge message type is unsupported.')
  }
  if (expectedRequestId !== undefined && message.requestId !== expectedRequestId) {
    fail('BRIDGE_REQUEST_ID_MISMATCH', 'message.requestId', 'Bridge message request ID does not match the active request.')
  }
  return message
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + chunk, bytes.length)))
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function base64UrlDecode(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) throw new Error('Invalid base64url payload.')
  let base64 = value.replace(/-/g, '+').replace(/_/g, '/')
  base64 += '='.repeat((4 - (base64.length % 4)) % 4)
  const binary = atob(base64)
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

/** Encodes a validated completed message as `#bridge=v1.<RFC 8785 canonical JSON, unpadded base64url>`. */
export function encodeBridgeFragment(message: BridgeCompletedMessage): string {
  const validated = validateCompletedMessage(message)
  const canonical = canonicalize(validated)
  if (canonical === undefined) fail('BRIDGE_FRAGMENT_ENCODE', '#bridge', 'Bridge message is not canonicalizable.')
  const fragment = `${BRIDGE_FRAGMENT_PREFIX}${base64UrlEncode(new TextEncoder().encode(canonical))}`
  if (utf8ByteLength(fragment) > BRIDGE_FRAGMENT_BYTE_LIMIT) {
    fail('BRIDGE_FRAGMENT_TOO_LARGE', '#bridge', 'Bridge fallback fragment exceeds 8 KiB.')
  }
  return fragment
}

/**
 * Decodes and validates the full-page fallback fragment. Enforces the exact
 * prefix, the 8 KiB cap, unpadded base64url, RFC 8785 re-encoding equality,
 * and every completed-message field. Returns only a completed message.
 */
export function decodeBridgeFragment(fragment: string): BridgeCompletedMessage {
  if (typeof fragment !== 'string' || !fragment.startsWith(BRIDGE_FRAGMENT_PREFIX)) {
    fail('BRIDGE_FRAGMENT_INVALID', '#bridge', 'Bridge fallback fragment is malformed.')
  }
  if (utf8ByteLength(fragment) > BRIDGE_FRAGMENT_BYTE_LIMIT) {
    fail('BRIDGE_FRAGMENT_TOO_LARGE', '#bridge', 'Bridge fallback fragment exceeds 8 KiB.')
  }
  const payload = fragment.slice(BRIDGE_FRAGMENT_PREFIX.length)
  if (!payload) fail('BRIDGE_FRAGMENT_INVALID', '#bridge', 'Bridge fallback fragment has no payload.')
  let canonicalText: string
  try {
    canonicalText = new TextDecoder().decode(base64UrlDecode(payload))
  } catch {
    fail('BRIDGE_FRAGMENT_DECODE', '#bridge', 'Bridge fallback payload is not unpadded base64url.')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(canonicalText)
  } catch {
    fail('BRIDGE_FRAGMENT_JSON', '#bridge', 'Bridge fallback payload is not valid JSON.')
  }
  const recanonicalized = canonicalize(parsed)
  if (recanonicalized === undefined || recanonicalized !== canonicalText) {
    fail('BRIDGE_FRAGMENT_NONCANONICAL', '#bridge', 'Bridge fallback payload is not RFC 8785 canonical JSON.')
  }
  const message = validateBridgeMessage(parsed)
  if (message.type !== 'minyako.media-upload.completed') {
    fail('BRIDGE_FRAGMENT_TYPE', '#bridge', 'Bridge fallback must carry a completed message.')
  }
  return message
}
