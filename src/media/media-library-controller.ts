import { saveReturnSelection, type ReturnSelection } from '../app/return-selection'
import type { ResourceCommit } from '../editor-resources/contracts'
import type { GitWritePermission } from '../github/git-data-client'
import type { HostedLockAsset, MediaRegistry, MediaRegistryEntry, RegisteredMedia } from './contracts'
import type { GitMediaBridge, HostedRegistrationInput, MediaImportInput, SourceMediaImportInput } from './git-media-bridge'
import type { SourcePrepareCapability } from './source-prepare-client'
import { searchMedia } from './media-search'
import { readMediaRegistry, type ContentsReader } from './registry-reader'

export type MediaSelectionKind = Extract<ReturnSelection['kind'], 'cover' | 'media-figure'>
export type MediaImportStatus = 'idle' | 'importing' | 'registering' | 'success' | 'error'
export type MediaCapabilityStatus = 'checking' | 'ready' | 'error'

export interface MediaLibraryState {
  loading: boolean
  registry: MediaRegistry | null
  registryError?: unknown
  writable: boolean
  role: string
  permissionStatus: MediaCapabilityStatus
  prepareHealthy: boolean
  prepareStatus: MediaCapabilityStatus
  canImport: boolean
  sourcePrepareStatus: MediaCapabilityStatus
  sourceCapability?: SourcePrepareCapability
  canUploadSource: boolean
  importStatus: MediaImportStatus
  imported?: RegisteredMedia
  importError?: unknown
  hostedStatus: MediaImportStatus
  registeredHosted?: HostedLockAsset
  hostedError?: unknown
}

interface ReturnSelectionStorage extends Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {}

export interface MediaLibrarySelectionOptions {
  storage: ReturnSelectionStorage
  origin: string
  now?: () => number
  navigate: (returnUrl: string) => void
}

export interface MediaLibraryControllerOptions {
  registryReader: ContentsReader
  bridge: Pick<GitMediaBridge, 'importWebp'> & Partial<Pick<GitMediaBridge, 'importSourceImage' | 'registerHosted' | 'registerHostedAt'>>
  checkWritePermission: () => Promise<GitWritePermission>
  checkPrepareHealth: () => Promise<boolean>
  checkSourceCapability?: () => Promise<SourcePrepareCapability>
  selection?: MediaLibrarySelectionOptions
}

export class MediaLibraryControllerError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'MediaLibraryControllerError'
    this.code = code
  }
}

const initialState = (): MediaLibraryState => ({
  loading: false,
  registry: null,
  writable: false,
  role: 'unknown',
  permissionStatus: 'checking',
  prepareHealthy: false,
  prepareStatus: 'checking',
  canImport: false,
  sourcePrepareStatus: 'checking',
  canUploadSource: false,
  importStatus: 'idle',
  hostedStatus: 'idle',
})

export class MediaLibraryController {
  private readonly options: MediaLibraryControllerOptions
  private currentState: MediaLibraryState = initialState()
  private readonly listeners = new Set<(state: Readonly<MediaLibraryState>) => void>()

  constructor(options: MediaLibraryControllerOptions) {
    this.options = options
  }

  get state(): Readonly<MediaLibraryState> {
    return this.currentState
  }

  subscribe(listener: (state: Readonly<MediaLibraryState>) => void): () => void {
    this.listeners.add(listener)
    listener(this.currentState)
    return () => { this.listeners.delete(listener) }
  }

  private publish(patch: Partial<MediaLibraryState>): void {
    const next = { ...this.currentState, ...patch }
    next.canImport = next.permissionStatus === 'ready'
      && next.prepareStatus === 'ready'
      && next.writable
      && next.prepareHealthy
    next.canUploadSource = next.permissionStatus === 'ready'
      && next.sourcePrepareStatus === 'ready'
      && next.writable
      && next.sourceCapability?.version === 1
    this.currentState = next
    for (const listener of this.listeners) listener(this.currentState)
  }

  private checkCapabilities(): void {
    void this.options.checkWritePermission().then(
      (permission) => this.publish({
        writable: permission.canWrite,
        role: permission.role,
        permissionStatus: 'ready',
      }),
      () => this.publish({ writable: false, role: 'unknown', permissionStatus: 'error' }),
    )
    void this.options.checkPrepareHealth().then(
      (healthy) => this.publish({ prepareHealthy: healthy, prepareStatus: 'ready' }),
      () => this.publish({ prepareHealthy: false, prepareStatus: 'error' }),
    )
    const checkSourceCapability = this.options.checkSourceCapability
    if (!checkSourceCapability) {
      this.publish({ sourcePrepareStatus: 'error', sourceCapability: undefined })
      return
    }
    void checkSourceCapability().then(
      (sourceCapability) => this.publish({ sourceCapability, sourcePrepareStatus: 'ready' }),
      () => this.publish({ sourceCapability: undefined, sourcePrepareStatus: 'error' }),
    )
  }

  async load(): Promise<Readonly<MediaLibraryState>> {
    this.publish({
      loading: true,
      registryError: undefined,
      writable: false,
      role: 'unknown',
      permissionStatus: 'checking',
      prepareHealthy: false,
      prepareStatus: 'checking',
      sourceCapability: undefined,
      sourcePrepareStatus: 'checking',
    })
    this.checkCapabilities()
    try {
      const registry = await readMediaRegistry(this.options.registryReader)
      this.publish({ loading: false, registry, registryError: undefined })
    } catch (error) {
      this.publish({ loading: false, registry: null, registryError: error })
      throw error
    }
    return this.currentState
  }

  search(query: string): MediaRegistryEntry[] {
    return this.currentState.registry ? searchMedia(this.currentState.registry, query) : []
  }

  select(id: string, kind: MediaSelectionKind, returnUrl: string): ReturnSelection {
    const entry = this.currentState.registry?.entries.find((candidate) => candidate.id === id)
    if (!entry) {
      throw new MediaLibraryControllerError('MEDIA_SELECTION_UNKNOWN', 'Only a registered media ID can be selected.')
    }
    const selectionOptions = this.options.selection
    if (!selectionOptions) {
      throw new MediaLibraryControllerError('MEDIA_SELECTION_INACTIVE', 'The media library is not in selection mode.')
    }
    const selection: ReturnSelection = {
      kind,
      id: entry.id,
      returnUrl,
      createdAt: selectionOptions.now?.() ?? Date.now(),
    }
    saveReturnSelection(selection, selectionOptions.storage, {
      origin: selectionOptions.origin,
      now: selection.createdAt,
    })
    selectionOptions.navigate(selection.returnUrl)
    return selection
  }

  async importReviewedWebp(input: MediaImportInput): Promise<RegisteredMedia> {
    const loadedRegistry = this.currentState.registry
    if (!loadedRegistry) {
      throw new MediaLibraryControllerError('MEDIA_REGISTRY_NOT_LOADED', 'Load the media registry before importing.')
    }
    if (!this.currentState.writable) {
      throw new MediaLibraryControllerError('MEDIA_IMPORT_READONLY', 'GitHub repository access is read-only; media import is disabled.')
    }
    if (!this.currentState.prepareHealthy) {
      throw new MediaLibraryControllerError('MEDIA_PREPARE_UNAVAILABLE', 'Media preparation service is unavailable; media import is disabled.')
    }
    if (loadedRegistry.entries.some((entry) => entry.id === input.id)) {
      throw new MediaLibraryControllerError('MEDIA_ID_DUPLICATE', 'Media ID is already registered.')
    }

    return this.runImport(() => this.options.bridge.importWebp(input))
  }

  async uploadSourceImage(input: SourceMediaImportInput): Promise<RegisteredMedia> {
    const loadedRegistry = this.currentState.registry
    if (!loadedRegistry) {
      throw new MediaLibraryControllerError('MEDIA_REGISTRY_NOT_LOADED', 'Load the media registry before uploading.')
    }
    if (!this.currentState.writable) {
      throw new MediaLibraryControllerError('MEDIA_IMPORT_READONLY', 'GitHub repository access is read-only; source upload is disabled.')
    }
    if (!this.currentState.canUploadSource || !this.options.bridge.importSourceImage) {
      throw new MediaLibraryControllerError('MEDIA_SOURCE_PREPARE_UNAVAILABLE', 'Source-image preparation capability version 1 is unavailable.')
    }
    if (loadedRegistry.entries.some((entry) => entry.id === input.id)) {
      throw new MediaLibraryControllerError('MEDIA_ID_DUPLICATE', 'Media ID is already registered.')
    }
    return this.runImport(() => this.options.bridge.importSourceImage!(input))
  }

  async registerHosted(input: HostedRegistrationInput): Promise<HostedLockAsset> {
    const loadedRegistry = this.currentState.registry
    if (!loadedRegistry) {
      throw new MediaLibraryControllerError('MEDIA_REGISTRY_NOT_LOADED', 'Load the media registry before registering hosted media.')
    }
    if (!this.currentState.writable) {
      throw new MediaLibraryControllerError('MEDIA_IMPORT_READONLY', 'GitHub repository access is read-only; hosted registration is disabled.')
    }
    if (!this.options.bridge.registerHosted) {
      throw new MediaLibraryControllerError('MEDIA_HOSTED_UNAVAILABLE', 'Hosted registration is unavailable.')
    }
    return this.runHostedRegistration(
      () => this.options.bridge.registerHosted!(input),
      (registered) => ({ registered }),
    )
  }

  async registerHostedAt(
    input: HostedRegistrationInput,
    expectedParent: string,
  ): Promise<ResourceCommit<HostedLockAsset>> {
    const loadedRegistry = this.currentState.registry
    if (!loadedRegistry) {
      throw new MediaLibraryControllerError('MEDIA_REGISTRY_NOT_LOADED', 'Load the media registry before registering hosted media.')
    }
    if (!this.currentState.writable) {
      throw new MediaLibraryControllerError('MEDIA_IMPORT_READONLY', 'GitHub repository access is read-only; hosted registration is disabled.')
    }
    if (!this.options.bridge.registerHostedAt) {
      throw new MediaLibraryControllerError('MEDIA_HOSTED_UNAVAILABLE', 'Hosted registration is unavailable.')
    }
    return this.runHostedRegistration(
      () => this.options.bridge.registerHostedAt!(input, expectedParent),
      (receipt) => ({ registered: receipt.value, tip: receipt.commit }),
    )
  }

  private async runHostedRegistration<Result>(
    operation: () => Promise<Result>,
    committed: (result: Result) => { registered: HostedLockAsset; tip?: string },
  ): Promise<Result> {
    const loadedRegistry = this.currentState.registry!
    this.publish({
      hostedStatus: 'registering',
      registeredHosted: undefined,
      hostedError: undefined,
    })
    try {
      const result = await operation()
      const { registered, tip } = committed(result)
      const hasEntry = loadedRegistry.entries.some((entry) => entry.id === registered.id)
      const entries = hasEntry
        ? loadedRegistry.entries.map((entry) => entry.id === registered.id ? registered : entry)
        : [...loadedRegistry.entries, registered]
      this.publish({
        registry: {
          ...loadedRegistry,
          ...(tip ? { tip } : {}),
          entries,
        },
        hostedStatus: 'success',
        registeredHosted: registered,
      })
      return result
    } catch (error) {
      this.publish({
        hostedStatus: 'error',
        hostedError: error,
      })
      throw error
    }
  }

  private async runImport(operation: () => Promise<RegisteredMedia>): Promise<RegisteredMedia> {
    const loadedRegistry = this.currentState.registry!
    this.publish({
      importStatus: 'importing',
      imported: undefined,
      importError: undefined,
    })
    try {
      // GitMediaBridge resolves only after its compare-and-swap commit is visible
      // in the validated registry. Do not expose success before that boundary.
      const imported = await operation()
      this.publish({
        registry: {
          ...loadedRegistry,
          entries: [...loadedRegistry.entries, imported],
        },
        importStatus: 'success',
        imported,
      })
      return imported
    } catch (error) {
      this.publish({
        importStatus: 'error',
        importError: error,
      })
      throw error
    }
  }
}
