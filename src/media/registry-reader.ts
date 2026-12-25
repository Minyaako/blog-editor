import { parse as parseYaml } from 'yaml'
import {
  type EditorMediaRegistry,
  type EditorMediaRegistryEntry,
  MediaRegistryError,
  validateHostedLockAsset,
  validateHostedManifestAsset,
  validateManifestEntry,
  validateRegisteredMedia,
  validateRegistryVersion,
  type HostedLockAsset,
  type HostedManifestAsset,
  type MediaManifestEntry,
  type MediaRegistry,
  type RegisteredMedia,
} from './contracts'

export type MediaRegistryPath = 'media/media.yaml' | 'media/media.lock.json'

export interface ContentsReader {
  getBranchHead(branch: 'editor-preview'): Promise<string>
  readText(path: MediaRegistryPath, ref: string): Promise<string>
}

interface RegistryDocument {
  version: 1 | 2
  assets: unknown[]
}

interface ParsedRegistryPair {
  version: 1 | 2
  tip: string
  manifest: ManifestAsset[]
  lock: LockAsset[]
}

type ManifestAsset = MediaManifestEntry | HostedManifestAsset
type LockAsset = RegisteredMedia | HostedLockAsset

function parseDocument(text: string, path: MediaRegistryPath): RegistryDocument {
  let parsed: unknown
  try {
    parsed = path.endsWith('.yaml') ? parseYaml(text) : JSON.parse(text)
  } catch {
    throw new MediaRegistryError('MEDIA_DOCUMENT_INVALID', path, 'Media registry document is not valid YAML/JSON.')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new MediaRegistryError('MEDIA_DOCUMENT_INVALID', path, 'Media registry document must be an object.')
  }
  const document = parsed as Record<string, unknown>
  validateRegistryVersion(document.version, `${path}.version`)
  if (!Array.isArray(document.assets)) {
    throw new MediaRegistryError('MEDIA_ASSETS_INVALID', `${path}.assets`, 'Media registry assets must be a list.')
  }
  return { version: document.version, assets: document.assets }
}

function hostedCandidate(value: unknown): boolean {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && (value as Record<string, unknown>).mode === 'hosted')
}

function rejectUnknownMode(value: unknown, index: number): void {
  if (
    value && typeof value === 'object' && !Array.isArray(value)
    && 'mode' in value && (value as Record<string, unknown>).mode !== 'hosted'
  ) {
    throw new MediaRegistryError('MEDIA_MODE_INVALID', `assets[${index}].mode`, 'Media mode is unsupported.')
  }
}

function parseManifestAssets(document: RegistryDocument): ManifestAsset[] {
  return document.assets.map((entry, index) => {
    rejectUnknownMode(entry, index)
    if (hostedCandidate(entry)) {
      if (document.version !== 2) {
        throw new MediaRegistryError('MEDIA_VERSION_UNSUPPORTED', `assets[${index}].mode`, 'Hosted media requires registry version 2.')
      }
      return validateHostedManifestAsset(entry, index)
    }
    return validateManifestEntry(entry, index)
  })
}

function parseLockAssets(document: RegistryDocument): LockAsset[] {
  return document.assets.map((entry, index) => {
    rejectUnknownMode(entry, index)
    if (hostedCandidate(entry)) {
      if (document.version !== 2) {
        throw new MediaRegistryError('MEDIA_VERSION_UNSUPPORTED', `assets[${index}].mode`, 'Hosted media requires registry version 2.')
      }
      return validateHostedLockAsset(entry, index)
    }
    return validateRegisteredMedia(entry, index)
  })
}

function isHostedManifest(entry: ManifestAsset): entry is HostedManifestAsset {
  return 'mode' in entry && entry.mode === 'hosted'
}

function isHostedLock(entry: LockAsset): entry is HostedLockAsset {
  return 'mode' in entry && entry.mode === 'hosted'
}

function ensureUnique(manifest: readonly ManifestAsset[], lock: readonly LockAsset[]): void {
  const manifestIds = new Set<string>()
  const lockIds = new Set<string>()
  const files = new Set<string>()
  const providers = new Map<string, string>()
  const hashes = new Map<string, string>()
  const urls = new Map<string, string>()

  manifest.forEach((entry, index) => {
    if (manifestIds.has(entry.id)) {
      throw new MediaRegistryError('MEDIA_ID_DUPLICATE', `assets[${index}].id`, 'Media id is duplicated.')
    }
    manifestIds.add(entry.id)
    if (isHostedManifest(entry)) {
      const prior = providers.get(entry.providerId)
      if (prior && prior !== entry.id) {
        throw new MediaRegistryError('MEDIA_PROVIDER_ID_DUPLICATE', `assets[${index}].providerId`, 'Hosted provider id is duplicated.')
      }
      providers.set(entry.providerId, entry.id)
    } else {
      if (files.has(entry.file)) {
        throw new MediaRegistryError('MEDIA_FILE_DUPLICATE', `assets[${index}].file`, 'Media file is duplicated.')
      }
      files.add(entry.file)
    }
  })

  lock.forEach((entry, index) => {
    if (lockIds.has(entry.id)) {
      throw new MediaRegistryError('MEDIA_ID_DUPLICATE', `assets[${index}].id`, 'Media id is duplicated.')
    }
    lockIds.add(entry.id)
    const priorHash = hashes.get(entry.sha256)
    if (priorHash && priorHash !== entry.id) {
      throw new MediaRegistryError('MEDIA_SHA256_DUPLICATE', `assets[${index}].sha256`, 'SHA-256 conflicts across logical media.')
    }
    hashes.set(entry.sha256, entry.id)
    const priorUrl = urls.get(entry.url)
    if (priorUrl && priorUrl !== entry.id) {
      throw new MediaRegistryError('MEDIA_URL_DUPLICATE', `assets[${index}].url`, 'Immutable URL conflicts across logical media.')
    }
    urls.set(entry.url, entry.id)
    if (isHostedLock(entry)) {
      const prior = providers.get(entry.providerId)
      if (prior && prior !== entry.id) {
        throw new MediaRegistryError('MEDIA_PROVIDER_ID_DUPLICATE', `assets[${index}].providerId`, 'Hosted provider id conflicts across logical media.')
      }
      providers.set(entry.providerId, entry.id)
    }
  })
}

function validatePair(manifest: readonly ManifestAsset[], lock: readonly LockAsset[]): void {
  ensureUnique(manifest, lock)
  if (manifest.length !== lock.length) {
    throw new MediaRegistryError('MEDIA_ENTRY_MISMATCH', 'assets', 'Manifest and lock entries must be one-to-one.')
  }
  const lockedById = new Map(lock.map((entry) => [entry.id, entry]))
  for (const item of manifest) {
    const locked = lockedById.get(item.id)
    if (!locked) {
      throw new MediaRegistryError('MEDIA_ENTRY_MISMATCH', `assets.${item.id}`, 'Manifest and lock entries differ.')
    }
    if (isHostedManifest(item)) {
      if (!isHostedLock(locked) || locked.providerId !== item.providerId) {
        throw new MediaRegistryError('MEDIA_ENTRY_MISMATCH', `assets.${item.id}`, 'Hosted manifest and lock identities differ.')
      }
    } else if (isHostedLock(locked) || locked.file !== item.file) {
      throw new MediaRegistryError('MEDIA_ENTRY_MISMATCH', `assets.${item.id}`, 'Manifest and lock id/file entries differ.')
    }
  }
}

async function readParsedRegistry(reader: ContentsReader): Promise<ParsedRegistryPair> {
  const tip = await reader.getBranchHead('editor-preview')
  if (typeof tip !== 'string' || tip.trim() === '') {
    throw new MediaRegistryError('MEDIA_TIP_INVALID', 'editor-preview', 'Branch tip must be a non-empty SHA.')
  }
  const [manifestText, lockText] = await Promise.all([
    reader.readText('media/media.yaml', tip),
    reader.readText('media/media.lock.json', tip),
  ])
  const manifestDocument = parseDocument(manifestText, 'media/media.yaml')
  const lockDocument = parseDocument(lockText, 'media/media.lock.json')
  if (manifestDocument.version !== lockDocument.version) {
    throw new MediaRegistryError('MEDIA_ENTRY_MISMATCH', 'version', 'Manifest and lock versions differ.')
  }
  const manifest = parseManifestAssets(manifestDocument)
  const lock = parseLockAssets(lockDocument)
  validatePair(manifest, lock)
  return {
    version: manifestDocument.version,
    tip,
    manifest,
    lock,
  }
}

function mergeEditorEntry(
  manifestEntry: ManifestAsset,
  lockEntry: LockAsset,
): EditorMediaRegistryEntry {
  if (isHostedManifest(manifestEntry)) {
    if (!isHostedLock(lockEntry) || lockEntry.providerId !== manifestEntry.providerId) {
      throw new MediaRegistryError('MEDIA_ENTRY_MISMATCH', `assets.${manifestEntry.id}`, 'Hosted manifest and lock identities differ.')
    }
    return {
      ...lockEntry,
      ...(typeof manifestEntry.name === 'string' ? { name: manifestEntry.name } : {}),
      ...(typeof manifestEntry.alt === 'string' ? { alt: manifestEntry.alt } : {}),
      ...(typeof manifestEntry.rights === 'string' ? { rights: manifestEntry.rights } : {}),
      ...(typeof manifestEntry.sourceUrl === 'string' ? { sourceUrl: manifestEntry.sourceUrl } : {}),
    }
  }
  if (isHostedLock(lockEntry) || lockEntry.file !== manifestEntry.file) {
    throw new MediaRegistryError('MEDIA_ENTRY_MISMATCH', `assets.${manifestEntry.id}`, 'Manifest and lock id/file entries differ.')
  }
  return lockEntry
}

export async function readMediaRegistry(reader: ContentsReader): Promise<MediaRegistry> {
  const parsed = await readParsedRegistry(reader)
  return {
    version: parsed.version,
    tip: parsed.tip,
    entries: parsed.lock,
  }
}

export async function readEditorMediaRegistry(reader: ContentsReader): Promise<EditorMediaRegistry> {
  const parsed = await readParsedRegistry(reader)
  const manifestById = new Map(parsed.manifest.map((entry) => [entry.id, entry] as const))
  return {
    version: parsed.version,
    tip: parsed.tip,
    entries: parsed.lock.map((entry) => {
      const manifestEntry = manifestById.get(entry.id)
      if (!manifestEntry) {
        throw new MediaRegistryError('MEDIA_ENTRY_MISMATCH', `assets.${entry.id}`, 'Manifest and lock entries differ.')
      }
      return mergeEditorEntry(manifestEntry, entry)
    }),
  }
}

export { MediaRegistryError }
