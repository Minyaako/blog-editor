import { ContractValidationError } from '../contracts/error'

export const MEDIA_REGISTRY_VERSION = 2 as const
export const MEDIA_URL_ROOT = 'https://media.example.invalid/blog/'

export interface MediaManifestEntry {
  id: string
  file: string
}

export interface HostedManifestAsset {
  id: string
  mode: 'hosted'
  provider: 'minyako-image'
  providerId: string
  name?: string
  alt?: string
  rights?: string
  sourceUrl?: string
}

export interface RegisteredMedia extends MediaManifestEntry {
  sha256: string
  contentType: 'image/webp'
  width: number
  height: number
  url: string
  sourceRef: string
  rights?: string
}

export interface HostedLockAsset {
  id: string
  mode: 'hosted'
  provider: 'minyako-image'
  providerId: string
  sha256: string
  bytes: number
  contentType: 'image/webp'
  width: number
  height: number
  frames: 1
  url: string
  createdAt: string
}

export type MediaRegistryEntry = RegisteredMedia | HostedLockAsset

export interface HostedRegisteredMedia extends HostedLockAsset {
  name?: string
  alt?: string
  rights?: string
  sourceUrl?: string
}

export type EditorMediaRegistryEntry = RegisteredMedia | HostedRegisteredMedia

export interface MediaRegistry {
  version: 1 | typeof MEDIA_REGISTRY_VERSION
  tip: string
  entries: readonly MediaRegistryEntry[]
}

export interface EditorMediaRegistry {
  version: 1 | typeof MEDIA_REGISTRY_VERSION
  tip: string
  entries: readonly EditorMediaRegistryEntry[]
}

export function isHostedMedia(entry: MediaRegistryEntry): entry is HostedLockAsset {
  return 'mode' in entry && entry.mode === 'hosted'
}

export class MediaRegistryError extends ContractValidationError {
  constructor(code: string, path: string, message: string) {
    super(code, path, message)
    this.name = 'MediaRegistryError'
  }
}

const MEDIA_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const MEDIA_FILE = /^(?:media\/)?(?:[a-z0-9][a-z0-9._-]*\/)*[a-z0-9][a-z0-9._-]*\.webp$/
const SHA256 = /^[a-f0-9]{64}$/
const PROVIDER_ID = /^img_[A-Za-z0-9_-]{24}$/
const SHARED_SOURCE_REF = /^shared:\/\/minyako\/blog\/[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*$/
const REPOSITORY_FIELDS = ['file', 'objectKey', 'sourceRef'] as const

const fieldPath = (index: number, field: string): string => `assets[${index}].${field}`

function fail(code: string, path: string, message: string): never {
  throw new MediaRegistryError(code, path, message)
}

function objectEntry(value: unknown, index: number, kind: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return fail('MEDIA_ENTRY_INVALID', `assets[${index}]`, `${kind} media entry must be an object.`)
  }
  return value as Record<string, unknown>
}

function validateId(entry: Record<string, unknown>, index: number): string {
  if (typeof entry.id !== 'string' || !MEDIA_ID.test(entry.id)) {
    return fail('MEDIA_ID_INVALID', fieldPath(index, 'id'), 'Media id must be a lowercase stable slug.')
  }
  return entry.id
}

export function validateManifestEntry(value: unknown, index: number): MediaManifestEntry {
  const entry = objectEntry(value, index, 'Manifest')
  const id = validateId(entry, index)
  if (typeof entry.file !== 'string' || !MEDIA_FILE.test(entry.file) || entry.file.includes('..')) {
    return fail('MEDIA_FILE_INVALID', fieldPath(index, 'file'), 'Media file must be a normalized relative WebP path.')
  }
  return { id, file: entry.file }
}

export function validateHostedManifestAsset(value: unknown, index: number): HostedManifestAsset {
  const entry = objectEntry(value, index, 'Hosted manifest')
  const id = validateId(entry, index)
  assertHostedIdentity(entry, index)
  assertNoRepositoryFields(entry, index)
  for (const field of ['name', 'alt', 'rights'] as const) {
    if (entry[field] !== undefined && typeof entry[field] !== 'string') {
      fail('MEDIA_HOSTED_METADATA_INVALID', fieldPath(index, field), `${field} must be a string when provided.`)
    }
  }
  if (entry.sourceUrl !== undefined) validateSourceUrl(entry.sourceUrl, index)
  return {
    id,
    mode: 'hosted',
    provider: 'minyako-image',
    providerId: entry.providerId as string,
    ...(typeof entry.name === 'string' ? { name: entry.name } : {}),
    ...(typeof entry.alt === 'string' ? { alt: entry.alt } : {}),
    ...(typeof entry.rights === 'string' ? { rights: entry.rights } : {}),
    ...(typeof entry.sourceUrl === 'string' ? { sourceUrl: entry.sourceUrl } : {}),
  }
}

export function validateRegisteredMedia(value: unknown, index: number): RegisteredMedia {
  const entry = objectEntry(value, index, 'Locked')
  const manifest = validateManifestEntry(entry, index)
  validateCommonLock(entry, index)
  if (typeof entry.sourceRef !== 'string' || !SHARED_SOURCE_REF.test(entry.sourceRef)) {
    return fail('MEDIA_SOURCE_REF_INVALID', fieldPath(index, 'sourceRef'), 'sourceRef must use a safe shared://minyako/blog/ path.')
  }
  if (entry.rights !== undefined && typeof entry.rights !== 'string') {
    return fail('MEDIA_RIGHTS_INVALID', fieldPath(index, 'rights'), 'rights must be a string when provided.')
  }
  return {
    ...manifest,
    sha256: entry.sha256 as string,
    contentType: 'image/webp',
    width: entry.width as number,
    height: entry.height as number,
    url: entry.url as string,
    sourceRef: entry.sourceRef,
    ...(typeof entry.rights === 'string' && entry.rights.length > 0 ? { rights: entry.rights } : {}),
  }
}

export function validateHostedLockAsset(value: unknown, index: number): HostedLockAsset {
  const entry = objectEntry(value, index, 'Hosted lock')
  const id = validateId(entry, index)
  assertHostedIdentity(entry, index)
  assertNoRepositoryFields(entry, index)
  validateCommonLock(entry, index)
  if (typeof entry.bytes !== 'number' || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0) {
    fail('MEDIA_BYTES_INVALID', fieldPath(index, 'bytes'), 'bytes must be a non-negative safe integer.')
  }
  if (entry.frames !== 1) fail('MEDIA_FRAMES_INVALID', fieldPath(index, 'frames'), 'Hosted WebP must contain one frame.')
  if (typeof entry.createdAt !== 'string' || !canonicalInstant(entry.createdAt)) {
    fail('MEDIA_CREATED_AT_INVALID', fieldPath(index, 'createdAt'), 'createdAt must be a canonical UTC instant.')
  }
  const expectedUrl = `https://media.example.invalid/blog/${(entry.sha256 as string).slice(0, 2)}/${entry.sha256}.webp`
  if (entry.url !== expectedUrl) {
    fail('MEDIA_HOSTED_URL_INVALID', fieldPath(index, 'url'), 'Hosted URL does not match SHA-256.')
  }
  return {
    id,
    mode: 'hosted',
    provider: 'minyako-image',
    providerId: entry.providerId as string,
    sha256: entry.sha256 as string,
    bytes: entry.bytes,
    contentType: 'image/webp',
    width: entry.width as number,
    height: entry.height as number,
    frames: 1,
    url: entry.url as string,
    createdAt: entry.createdAt,
  }
}

function validateCommonLock(entry: Record<string, unknown>, index: number): void {
  if (entry.contentType !== 'image/webp') {
    fail('MEDIA_CONTENT_TYPE_INVALID', fieldPath(index, 'contentType'), 'Only image/webp is supported.')
  }
  if (typeof entry.sha256 !== 'string' || !SHA256.test(entry.sha256)) {
    fail('MEDIA_SHA256_INVALID', fieldPath(index, 'sha256'), 'sha256 must be lowercase hexadecimal SHA-256.')
  }
  for (const field of ['width', 'height'] as const) {
    if (typeof entry[field] !== 'number' || !Number.isSafeInteger(entry[field]) || (entry[field] as number) <= 0) {
      fail('MEDIA_DIMENSION_INVALID', fieldPath(index, field), `${field} must be a positive integer.`)
    }
  }
  if (typeof entry.url !== 'string' || !entry.url.startsWith(MEDIA_URL_ROOT)) {
    fail('MEDIA_URL_INVALID', fieldPath(index, 'url'), `url must be rooted at ${MEDIA_URL_ROOT}.`)
  }
  try {
    const url = new URL(entry.url as string)
    if (
      url.protocol !== 'https:'
      || url.origin !== 'https://media.example.invalid'
      || !url.pathname.startsWith('/blog/')
      || url.search
      || url.hash
      || url.username
      || url.password
    ) throw new Error('invalid root')
  } catch {
    fail('MEDIA_URL_INVALID', fieldPath(index, 'url'), `url must be rooted at ${MEDIA_URL_ROOT}.`)
  }
}

function assertHostedIdentity(entry: Record<string, unknown>, index: number): void {
  if (entry.mode !== 'hosted') fail('MEDIA_MODE_INVALID', fieldPath(index, 'mode'), 'Hosted media must declare mode hosted.')
  if (entry.provider !== 'minyako-image') {
    fail('MEDIA_PROVIDER_INVALID', fieldPath(index, 'provider'), 'Hosted media provider must be minyako-image.')
  }
  if (typeof entry.providerId !== 'string' || !PROVIDER_ID.test(entry.providerId)) {
    fail('MEDIA_PROVIDER_ID_INVALID', fieldPath(index, 'providerId'), 'Hosted provider id is invalid.')
  }
}

function assertNoRepositoryFields(entry: Record<string, unknown>, index: number): void {
  for (const field of REPOSITORY_FIELDS) {
    if (field in entry) {
      fail('MEDIA_HOSTED_REPOSITORY_FIELD', fieldPath(index, field), `Hosted media cannot contain repository field ${field}.`)
    }
  }
}

function validateSourceUrl(value: unknown, index: number): void {
  if (typeof value !== 'string' || !isSafePublicHttpsUrl(value)) {
    fail('MEDIA_SOURCE_URL_INVALID', fieldPath(index, 'sourceUrl'), 'sourceUrl must be a safe public HTTPS URL.')
  }
}

const RESERVED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.test', '.example', '.invalid'] as const
const IPV4_LITERAL = /^\d{1,3}(?:\.\d{1,3}){3}$/

/**
 * Static citation-URL validator. HTTPS only, no user info, query, or fragment,
 * no IP-literal hosts, and no reserved/local hostname suffixes. It never
 * resolves DNS and never fetches the URL.
 */
export function isSafePublicHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value)
    const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
    return url.protocol === 'https:'
      && !url.username && !url.password && !url.search && !url.hash
      && !IPV4_LITERAL.test(hostname)
      && !hostname.includes(':')
      && hostname !== 'localhost'
      && !RESERVED_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))
  } catch {
    return false
  }
}

function canonicalInstant(value: string): boolean {
  const date = new Date(value)
  return !Number.isNaN(date.getTime()) && date.toISOString() === value
}

export function validateRegistryVersion(value: unknown, path = 'version'): asserts value is 1 | 2 {
  if (value !== 1 && value !== MEDIA_REGISTRY_VERSION) {
    fail('MEDIA_VERSION_UNSUPPORTED', path, 'Only media registry versions 1 and 2 are supported.')
  }
}
