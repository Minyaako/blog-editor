import { isMap, isSeq, parse, parseDocument } from 'yaml'
import {
  MediaRegistryError,
  validateHostedLockAsset,
  validateHostedManifestAsset,
  validateManifestEntry,
  validateRegisteredMedia,
  validateRegistryVersion,
  type HostedLockAsset,
  type HostedManifestAsset,
  type MediaManifestEntry,
  type RegisteredMedia,
} from './contracts'

export interface AppendHostedMediaInput {
  logicalId: string
  manifest: Omit<HostedManifestAsset, 'id' | 'mode' | 'provider'>
  lock: Omit<HostedLockAsset, 'id' | 'mode' | 'provider'>
}

type ManifestAsset = MediaManifestEntry | HostedManifestAsset
type LockAsset = RegisteredMedia | HostedLockAsset

interface ParsedRegistry<T> {
  root: Record<string, unknown>
  version: 1 | 2
  rawAssets: Array<Record<string, unknown>>
  assets: T[]
}

export function appendHostedMedia(
  manifestText: string,
  lockText: string,
  input: AppendHostedMediaInput,
): { manifestText: string; lockText: string; media: HostedLockAsset } {
  assertNoIdentityOverrides(input.manifest, 'manifest')
  assertNoIdentityOverrides(input.lock, 'lock')
  const manifestEntry = validateHostedManifestAsset({
    ...input.manifest,
    id: input.logicalId,
    mode: 'hosted',
    provider: 'minyako-image',
  }, 0)
  const lockEntry = validateHostedLockAsset({
    ...input.lock,
    id: input.logicalId,
    mode: 'hosted',
    provider: 'minyako-image',
  }, 0)
  if (
    manifestEntry.id !== input.logicalId
    || lockEntry.id !== input.logicalId
    || manifestEntry.mode !== 'hosted'
    || lockEntry.mode !== 'hosted'
    || manifestEntry.provider !== 'minyako-image'
    || lockEntry.provider !== 'minyako-image'
  ) {
    throw new MediaRegistryError('MEDIA_ENTRY_MISMATCH', 'logicalId', 'Hosted manifest and lock identities differ from logicalId.')
  }
  if (manifestEntry.providerId !== lockEntry.providerId) {
    throw new MediaRegistryError('MEDIA_ENTRY_MISMATCH', 'providerId', 'Hosted manifest and lock provider IDs differ.')
  }

  const manifest = parseManifestRegistry(manifestText)
  const lock = parseLockRegistry(lockText)
  validateExistingRegistry(manifest, lock)

  const existingManifest = manifest.assets.find((asset) => asset.id === input.logicalId)
  const existingLock = lock.assets.find((asset) => asset.id === input.logicalId)
  if (existingManifest || existingLock) {
    if (
      existingManifest && isHostedManifest(existingManifest)
      && existingLock && isHostedLock(existingLock)
      && sameHostedManifest(existingManifest, manifestEntry)
      && sameHostedLock(existingLock, lockEntry)
    ) {
      return { manifestText, lockText, media: existingLock }
    }
    throw new MediaRegistryError('MEDIA_LOGICAL_ID_CONFLICT', 'logicalId', 'Logical media id conflicts with an existing registration.')
  }

  for (const asset of manifest.assets) {
    if (isHostedManifest(asset) && asset.providerId === manifestEntry.providerId) {
      throw new MediaRegistryError('MEDIA_PROVIDER_ID_CONFLICT', 'manifest.providerId', 'Hosted provider id belongs to another logical media id.')
    }
  }
  for (const asset of lock.assets) {
    if (isHostedLock(asset) && asset.providerId === lockEntry.providerId) {
      throw new MediaRegistryError('MEDIA_PROVIDER_ID_CONFLICT', 'lock.providerId', 'Hosted provider id belongs to another logical media id.')
    }
    if (asset.sha256 === lockEntry.sha256) {
      throw new MediaRegistryError('MEDIA_SHA256_CONFLICT', 'lock.sha256', 'SHA-256 belongs to another logical media id.')
    }
    if (asset.url === lockEntry.url) {
      throw new MediaRegistryError('MEDIA_URL_CONFLICT', 'lock.url', 'Immutable URL belongs to another logical media id.')
    }
  }

  const document = parseDocument(manifestText, { keepSourceTokens: true })
  if (document.errors.length > 0 || !isMap(document.contents)) {
    throw new MediaRegistryError('MEDIA_DOCUMENT_INVALID', 'media/media.yaml', 'Media manifest is not a valid YAML mapping.')
  }
  const sequence = document.get('assets', true)
  if (!isSeq(sequence)) {
    throw new MediaRegistryError('MEDIA_ASSETS_INVALID', 'media/media.yaml.assets', 'Media manifest assets must be a list.')
  }
  document.set('version', 2)
  sequence.add(manifestEntry)

  const nextLock = {
    ...lock.root,
    version: 2,
    publisherVersion: '0.2.0',
    assets: [...lock.rawAssets, lockEntry],
  }
  return {
    manifestText: document.toString(),
    lockText: `${JSON.stringify(nextLock, null, 2)}\n`,
    media: lockEntry,
  }
}

function assertNoIdentityOverrides(value: unknown, side: 'manifest' | 'lock'): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new MediaRegistryError('MEDIA_ENTRY_INVALID', side, `Hosted ${side} input must be an object.`)
  }
  for (const field of ['id', 'mode', 'provider'] as const) {
    if (Object.prototype.hasOwnProperty.call(value, field)) {
      throw new MediaRegistryError(
        'MEDIA_IDENTITY_OVERRIDE',
        `${side}.${field}`,
        `Hosted ${side} identity field ${field} is reserved.`,
      )
    }
  }
}

function parseManifestRegistry(text: string): ParsedRegistry<ManifestAsset> {
  let value: unknown
  try { value = parse(text) } catch {
    throw new MediaRegistryError('MEDIA_DOCUMENT_INVALID', 'media/media.yaml', 'Media manifest is not valid YAML.')
  }
  const { root, version, rawAssets } = registryRoot(value, 'media/media.yaml')
  const assets = rawAssets.map((asset, index) => {
    rejectUnknownMode(asset, index)
    if (asset.mode === 'hosted') {
      if (version !== 2) throw new MediaRegistryError('MEDIA_VERSION_UNSUPPORTED', `assets[${index}].mode`, 'Hosted media requires registry version 2.')
      return validateHostedManifestAsset(asset, index)
    }
    return validateManifestEntry(asset, index)
  })
  return { root, version, rawAssets, assets }
}

function parseLockRegistry(text: string): ParsedRegistry<LockAsset> {
  let value: unknown
  try { value = JSON.parse(text) } catch {
    throw new MediaRegistryError('MEDIA_DOCUMENT_INVALID', 'media/media.lock.json', 'Media lock is not valid JSON.')
  }
  const { root, version, rawAssets } = registryRoot(value, 'media/media.lock.json')
  const assets = rawAssets.map((asset, index) => {
    rejectUnknownMode(asset, index)
    if (asset.mode === 'hosted') {
      if (version !== 2) throw new MediaRegistryError('MEDIA_VERSION_UNSUPPORTED', `assets[${index}].mode`, 'Hosted media requires registry version 2.')
      return validateHostedLockAsset(asset, index)
    }
    return validateRegisteredMedia(asset, index)
  })
  return { root, version, rawAssets, assets }
}

function registryRoot(value: unknown, path: string): {
  root: Record<string, unknown>
  version: 1 | 2
  rawAssets: Array<Record<string, unknown>>
} {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new MediaRegistryError('MEDIA_DOCUMENT_INVALID', path, 'Media registry document must be an object.')
  }
  const root = value as Record<string, unknown>
  validateRegistryVersion(root.version, `${path}.version`)
  if (!Array.isArray(root.assets)) {
    throw new MediaRegistryError('MEDIA_ASSETS_INVALID', `${path}.assets`, 'Media registry assets must be a list.')
  }
  const rawAssets = root.assets.map((asset, index) => {
    if (!asset || typeof asset !== 'object' || Array.isArray(asset)) {
      throw new MediaRegistryError('MEDIA_ENTRY_INVALID', `assets[${index}]`, 'Media entry must be an object.')
    }
    return asset as Record<string, unknown>
  })
  return { root, version: root.version, rawAssets }
}

function rejectUnknownMode(asset: Record<string, unknown>, index: number): void {
  if ('mode' in asset && asset.mode !== 'hosted') {
    throw new MediaRegistryError('MEDIA_MODE_INVALID', `assets[${index}].mode`, 'Media mode is unsupported.')
  }
}

function validateExistingRegistry(
  manifest: ParsedRegistry<ManifestAsset>,
  lock: ParsedRegistry<LockAsset>,
): void {
  if (manifest.version !== lock.version || manifest.assets.length !== lock.assets.length) {
    throw new MediaRegistryError('MEDIA_ENTRY_MISMATCH', 'assets', 'Manifest and lock mismatch.')
  }
  const manifestIds = new Set<string>()
  const lockIds = new Set<string>()
  const providers = new Map<string, string>()
  const hashes = new Map<string, string>()
  const urls = new Map<string, string>()
  const lockedById = new Map(lock.assets.map((asset) => [asset.id, asset]))

  for (const asset of manifest.assets) {
    if (manifestIds.has(asset.id)) throw new MediaRegistryError('MEDIA_ID_DUPLICATE', 'assets.id', 'Logical media id is duplicated.')
    manifestIds.add(asset.id)
    const paired = lockedById.get(asset.id)
    if (!paired) throw new MediaRegistryError('MEDIA_ENTRY_MISMATCH', `assets.${asset.id}`, 'Manifest and lock mismatch.')
    if (isHostedManifest(asset)) {
      if (!isHostedLock(paired) || paired.providerId !== asset.providerId) {
        throw new MediaRegistryError('MEDIA_ENTRY_MISMATCH', `assets.${asset.id}`, 'Hosted manifest and lock mismatch.')
      }
      registerUnique(providers, asset.providerId, asset.id, 'MEDIA_PROVIDER_ID_CONFLICT', 'providerId')
    } else if (isHostedLock(paired) || paired.file !== asset.file) {
      throw new MediaRegistryError('MEDIA_ENTRY_MISMATCH', `assets.${asset.id}`, 'Legacy manifest and lock mismatch.')
    }
  }
  for (const asset of lock.assets) {
    if (lockIds.has(asset.id)) throw new MediaRegistryError('MEDIA_ID_DUPLICATE', 'assets.id', 'Logical media id is duplicated.')
    lockIds.add(asset.id)
    registerUnique(hashes, asset.sha256, asset.id, 'MEDIA_SHA256_CONFLICT', 'sha256')
    registerUnique(urls, asset.url, asset.id, 'MEDIA_URL_CONFLICT', 'url')
    if (isHostedLock(asset)) {
      registerUnique(providers, asset.providerId, asset.id, 'MEDIA_PROVIDER_ID_CONFLICT', 'providerId')
    }
  }
}

function registerUnique(
  values: Map<string, string>,
  value: string,
  id: string,
  code: string,
  path: string,
): void {
  const existing = values.get(value)
  if (existing && existing !== id) {
    throw new MediaRegistryError(code, path, `${path} conflicts across logical media ids.`)
  }
  values.set(value, id)
}

function isHostedManifest(asset: ManifestAsset): asset is HostedManifestAsset {
  return 'mode' in asset && asset.mode === 'hosted'
}

function isHostedLock(asset: LockAsset): asset is HostedLockAsset {
  return 'mode' in asset && asset.mode === 'hosted'
}

function sameHostedManifest(left: HostedManifestAsset, right: HostedManifestAsset): boolean {
  return left.id === right.id
    && left.providerId === right.providerId
    && left.name === right.name
    && left.alt === right.alt
    && left.rights === right.rights
    && left.sourceUrl === right.sourceUrl
}

function sameHostedLock(left: HostedLockAsset, right: HostedLockAsset): boolean {
  return left.id === right.id
    && left.providerId === right.providerId
    && left.sha256 === right.sha256
    && left.bytes === right.bytes
    && left.contentType === right.contentType
    && left.width === right.width
    && left.height === right.height
    && left.frames === right.frames
    && left.url === right.url
    && left.createdAt === right.createdAt
}
