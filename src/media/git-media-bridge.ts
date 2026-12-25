import { readMediaRegistry } from './registry-reader'
import { isHostedMedia, type HostedLockAsset, type MediaRegistryEntry, type RegisteredMedia } from './contracts'
import { appendHostedMedia, type AppendHostedMediaInput } from './registry-writer'
import type { BridgeCompletedMessage } from './hosted-bridge-contract'
import type { PrepareInput, PreparedMediaChange } from './prepare-client'
import type { PreparedSourceMedia, SourcePrepareInput } from './source-prepare-client'
import type { ResourceCommit } from '../editor-resources/contracts'
import { BranchMovedError, type GitDataClientApi, type TreeEntry } from '../github/git-data-client'

export class MediaImportError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'MediaImportError'
    this.code = code
  }
}

export interface MediaImportInput {
  file: File | Blob
  id: string
  objectBase: string
  sourceRef: string
  rights: string
}

export interface MediaPreparation {
  prepareImportedWebp(input: PrepareInput): Promise<PreparedMediaChange>
}

export interface SourceMediaImportInput {
  file: File
  id: string
  rights: string
  sourceUrl?: string
}

export interface SourceMediaPreparation {
  prepareSourceImage(input: SourcePrepareInput): Promise<PreparedSourceMedia>
}

export interface HostedRegistrationInput {
  logicalId: string
  providerImage: BridgeCompletedMessage['image']
  name?: string
  alt?: string
  rights?: string
  sourceUrl?: string
}

export interface GitMediaBridgeOptions {
  git: GitDataClientApi
  prepare: MediaPreparation
  prepareSource?: SourceMediaPreparation
}

function sameMedia(a: RegisteredMedia, b: RegisteredMedia): boolean {
  return a.id === b.id
    && a.file === b.file
    && a.sha256 === b.sha256
    && a.contentType === b.contentType
    && a.width === b.width
    && a.height === b.height
    && a.url === b.url
    && a.sourceRef === b.sourceRef
    && a.rights === b.rights
}

function sameRegistryEntry(a: MediaRegistryEntry, b: MediaRegistryEntry): boolean {
  if (isHostedMedia(a) || isHostedMedia(b)) {
    return isHostedMedia(a) && isHostedMedia(b)
      && a.id === b.id
      && a.provider === b.provider
      && a.providerId === b.providerId
      && a.sha256 === b.sha256
      && a.bytes === b.bytes
      && a.contentType === b.contentType
      && a.width === b.width
      && a.height === b.height
      && a.frames === b.frames
      && a.url === b.url
      && a.createdAt === b.createdAt
  }
  return sameMedia(a, b)
}

function assertPrepared(prepared: PreparedMediaChange, id: string): void {
  if (prepared.media.id !== id || !/^media\/assets\/[a-z0-9][a-z0-9._-]*\.webp$/.test(prepared.media.file)) throw new MediaImportError('PREPARED_PATH_INVALID', 'Prepared media file is outside media/assets/.')
  if (prepared.media.contentType !== 'image/webp') throw new MediaImportError('PREPARED_TYPE_INVALID', 'Prepared media must be image/webp.')
  if (prepared.asset.type !== 'image/webp') throw new MediaImportError('PREPARED_TYPE_INVALID', 'Prepared asset must be image/webp.')
}

function assertRegistryTransition(current: readonly MediaRegistryEntry[], prepared: readonly MediaRegistryEntry[], media: RegisteredMedia): void {
  const preparedEntry = prepared.find((candidate) => candidate.id === media.id)
  const existingEntry = current.find((candidate) => candidate.id === media.id)
  const expectedLength = current.length + (existingEntry ? 0 : 1)
  const preservesCurrentEntries = current.every((entry) => {
    if (entry.id === media.id) return true
    const candidate = prepared.find((preparedEntry) => preparedEntry.id === entry.id)
    return candidate !== undefined && sameRegistryEntry(candidate, entry)
  })
  if (!preparedEntry || isHostedMedia(preparedEntry) || !sameMedia(preparedEntry, media) || prepared.length !== expectedLength || !preservesCurrentEntries) {
    throw new MediaImportError('PREPARED_REGISTRY_INVALID', 'Prepared manifest and lock must preserve the parent registry and register exactly the prepared media.')
  }
}

function toAppendInput(input: HostedRegistrationInput): AppendHostedMediaInput {
  const image = input.providerImage
  if (image.namespace !== 'blog' || image.kind !== 'webp' || image.contentType !== 'image/webp' || image.frames !== 1) {
    throw new MediaImportError('HOSTED_IMAGE_INVALID', 'Hosted provider image must be a static blog WebP.')
  }
  const manifest: AppendHostedMediaInput['manifest'] = { providerId: image.providerId }
  if (typeof input.name === 'string' && input.name.length > 0) manifest.name = input.name
  if (typeof input.alt === 'string' && input.alt.length > 0) manifest.alt = input.alt
  if (typeof input.rights === 'string' && input.rights.length > 0) manifest.rights = input.rights
  if (typeof input.sourceUrl === 'string' && input.sourceUrl.length > 0) manifest.sourceUrl = input.sourceUrl
  return {
    logicalId: input.logicalId,
    manifest,
    lock: {
      providerId: image.providerId,
      sha256: image.sha256,
      bytes: image.bytes,
      contentType: 'image/webp',
      width: image.width,
      height: image.height,
      frames: 1,
      url: image.url,
      createdAt: image.createdAt,
    },
  }
}

export class GitMediaBridge {
  private readonly git: GitDataClientApi
  private readonly prepare: MediaPreparation
  private readonly prepareSource?: SourceMediaPreparation
  constructor(options: GitMediaBridgeOptions) {
    this.git = options.git
    this.prepare = options.prepare
    this.prepareSource = options.prepareSource
  }

  async importWebp(input: MediaImportInput): Promise<RegisteredMedia> {
    return this.importPrepared(input.id, (manifestText, lockText) => this.prepare.prepareImportedWebp({
      ...input,
      manifestText,
      lockText,
    }))
  }

  async importSourceImage(input: SourceMediaImportInput): Promise<RegisteredMedia> {
    if (!this.prepareSource) throw new MediaImportError('SOURCE_PREPARE_UNAVAILABLE', 'Source-image preparation is unavailable.')
    return this.importPrepared(input.id, (manifestText, lockText) => this.prepareSource!.prepareSourceImage({
      ...input,
      manifestText,
      lockText,
    }))
  }

  async registerHosted(input: HostedRegistrationInput): Promise<HostedLockAsset> {
    const expectedParent = await this.git.getBranchHead('editor-preview')
    return (await this.registerHostedAt(input, expectedParent)).value
  }

  async registerHostedAt(
    input: HostedRegistrationInput,
    expectedParent: string,
  ): Promise<ResourceCommit<HostedLockAsset>> {
    const [manifestText, lockText] = await Promise.all([
      this.git.readText('media/media.yaml', expectedParent),
      this.git.readText('media/media.lock.json', expectedParent),
    ])
    const appended = appendHostedMedia(manifestText, lockText, toAppendInput(input))
    // An exact replay of an already-registered hosted entry is idempotent and
    // confirms the existing registration without creating a new commit.
    if (appended.manifestText === manifestText && appended.lockText === lockText) {
      return {
        previousHead: expectedParent,
        commit: expectedParent,
        value: await this.confirmHosted(appended.media, expectedParent),
      }
    }
    const parentCommit = await this.git.getCommit(expectedParent)
    // Hosted registration writes only the two registry documents; it must
    // never create an asset blob or a media/assets tree entry.
    const [nextManifestSha, nextLockSha] = await Promise.all([
      this.git.createBlob(appended.manifestText),
      this.git.createBlob(appended.lockText),
    ])
    const entries: TreeEntry[] = [
      { path: 'media/media.yaml', mode: '100644', type: 'blob', sha: nextManifestSha },
      { path: 'media/media.lock.json', mode: '100644', type: 'blob', sha: nextLockSha },
    ]
    const tree = await this.git.createTree(parentCommit.treeSha, entries)
    const commit = await this.git.createCommit(`media: register hosted ${input.logicalId}`, tree, expectedParent)
    await this.git.updateBranchRef(expectedParent, commit)
    return {
      previousHead: expectedParent,
      commit,
      value: await this.confirmHosted(appended.media, commit),
    }
  }

  private async confirmHosted(expected: HostedLockAsset, commit: string): Promise<HostedLockAsset> {
    const registry = await readMediaRegistry({ getBranchHead: async () => commit, readText: (path, ref) => this.git.readText(path, ref) })
    const entry = registry.entries.find((candidate) => candidate.id === expected.id)
    if (!entry || !isHostedMedia(entry) || !sameRegistryEntry(entry, expected)) {
      throw new MediaImportError('MEDIA_CONFIRMATION_FAILED', 'The exact hosted media registration was not visible after commit.')
    }
    return entry
  }

  private async importPrepared(id: string, prepare: (manifestText: string, lockText: string) => Promise<PreparedMediaChange>): Promise<RegisteredMedia> {
    const parent = await this.git.getBranchHead('editor-preview')
    const existingReader = {
      getBranchHead: async () => parent,
      readText: (path: 'media/media.yaml' | 'media/media.lock.json', ref: string) => this.git.readText(path, ref),
    }
    const current = await readMediaRegistry(existingReader)
    const prepared = await prepare(
      await this.git.readText('media/media.yaml', parent),
      await this.git.readText('media/media.lock.json', parent),
    )
    assertPrepared(prepared, id)
    const preparedRegistry = await readMediaRegistry({
      getBranchHead: async () => parent,
      readText: async (path) => path === 'media/media.yaml' ? prepared.manifestText : prepared.lockText,
    })
    assertRegistryTransition(current.entries, preparedRegistry.entries, prepared.media)
    const afterPrepare = await this.git.getBranchHead('editor-preview')
    if (afterPrepare !== parent) throw new BranchMovedError()
    const old = current.entries.find((entry) => entry.id === id)
    if (old) {
      if (!isHostedMedia(old) && sameMedia(old, prepared.media)) {
        const confirmed = await this.confirm(prepared.media)
        return confirmed
      }
      throw new MediaImportError('MEDIA_ID_CONFLICT', 'Media id already exists with different content.')
    }
    const parentCommit = await this.git.getCommit(parent)
    const [assetSha, manifestSha, lockSha] = await Promise.all([
      this.git.createBlob(prepared.asset),
      this.git.createBlob(prepared.manifestText),
      this.git.createBlob(prepared.lockText),
    ])
    const entries: TreeEntry[] = [
      { path: prepared.media.file as `media/assets/${string}.webp`, mode: '100644', type: 'blob', sha: assetSha },
      { path: 'media/media.yaml', mode: '100644', type: 'blob', sha: manifestSha },
      { path: 'media/media.lock.json', mode: '100644', type: 'blob', sha: lockSha },
    ]
    const tree = await this.git.createTree(parentCommit.treeSha, entries)
    const commit = await this.git.createCommit(`media: register ${prepared.media.id}`, tree, parent)
    await this.git.updateBranchRef(parent, commit)
    return this.confirm(prepared.media)
  }

  private async confirm(expected: RegisteredMedia): Promise<RegisteredMedia> {
    const tip = await this.git.getBranchHead('editor-preview')
    const registry = await readMediaRegistry({ getBranchHead: async () => tip, readText: (path, ref) => this.git.readText(path, ref) })
    const entry = registry.entries.find((candidate) => candidate.id === expected.id)
    if (!entry || isHostedMedia(entry) || !sameMedia(entry, expected)) throw new MediaImportError('MEDIA_CONFIRMATION_FAILED', 'The exact media registration was not visible after commit.')
    return entry
  }
}
