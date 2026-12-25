import type { MusicCover, MusicLibrary, MusicTrack } from '../contracts/music-library'
import type { ResourceCommit } from '../editor-resources/contracts'
import type { MusicImportRepository, MusicTrackUploadClient } from './music-import-controller'
import { defaultMusicOperationCoordinator, MusicOperationCoordinator, MusicOperationError, type MusicOperationLease } from './music-operation-coordinator'

export interface SingleTrackDraft {
  mp3: File | null
  lyrics: File | null
  derivedCover: MusicCover | null
  uploadedTrack: MusicTrack | null
  phase: 'editing' | 'deriving-cover' | 'uploading-track' | 'processing-track' | 'ready-to-save' | 'saving' | 'error'
  progress?: number
  error: string | null
}

export interface SingleTrackComposerOptions {
  repository: MusicImportRepository
  upload: MusicTrackUploadClient
  coordinator?: MusicOperationCoordinator
}

export interface SingleTrackSaveResult extends ResourceCommit<MusicLibrary> {
  readonly track: MusicTrack
}

export interface SingleTrackMetadata {
  readonly title?: string | null
  readonly artists?: readonly string[]
  readonly album?: string | null
}

function copyLibrary(library: MusicLibrary): MusicLibrary {
  return {
    version: 1,
    enabled: library.enabled,
    groups: library.groups.map((group) => ({ ...group })),
    tracks: library.tracks.map((track) => ({
      ...track, artists: [...track.artists], audio: { ...track.audio }, lyrics: track.lyrics === null ? null : { ...track.lyrics },
      ...(track.cover ? { cover: { ...track.cover } } : {}),
    })),
  }
}

export class SingleTrackComposer {
  private readonly repository: MusicImportRepository
  private readonly upload: MusicTrackUploadClient
  readonly operationCoordinator: MusicOperationCoordinator
  private expectedParent: string | null = null
  private pinnedParent: string | null = null
  private library: MusicLibrary | null = null
  private reloadBeforeSave = false
  private dirty = false
  private inputRevision = 0
  private activeLease: MusicOperationLease | null = null
  private readonly listeners = new Set<(state: Readonly<SingleTrackDraft>) => void>()
  private _state: SingleTrackDraft = emptyDraft()

  constructor(options: SingleTrackComposerOptions) {
    this.repository = options.repository
    this.upload = options.upload
    this.operationCoordinator = options.coordinator ?? defaultMusicOperationCoordinator
  }

  get state(): SingleTrackDraft { return this._state }

  get hasUnsavedChanges(): boolean { return this.dirty }

  subscribe(listener: (state: Readonly<SingleTrackDraft>) => void): () => void {
    this.listeners.add(listener)
    listener(copyDraft(this._state))
    return () => { this.listeners.delete(listener) }
  }

  private publish(state: SingleTrackDraft): void {
    this._state = state
    for (const listener of this.listeners) listener(copyDraft(this._state))
  }

  private isCurrent(revision: number, lease: MusicOperationLease): boolean {
    return revision === this.inputRevision && lease.isCurrent()
  }

  private staleOperation(): MusicOperationError {
    return new MusicOperationError('MUSIC_OPERATION_STALE', 'The single-track input is no longer current.')
  }

  private assertCurrent(revision: number, lease: MusicOperationLease): void {
    if (!this.isCurrent(revision, lease)) throw this.staleOperation()
  }

  private invalidateInput(): void {
    this.inputRevision += 1
    const lease = this.activeLease
    this.activeLease = null
    lease?.finish()
  }

  private async loadForOperation(revision: number, lease: MusicOperationLease, ref?: string): Promise<MusicLibrary> {
    const loaded = await this.repository.load(ref)
    this.assertCurrent(revision, lease)
    this.expectedParent = loaded.expectedParent
    this.library = copyLibrary(loaded.library)
    return this.library
  }

  async load(expectedParent?: string): Promise<MusicLibrary> {
    const lease = this.operationCoordinator.acquire('library')
    const revision = this.inputRevision
    this.activeLease = lease
    this.pinnedParent = expectedParent ?? null
    try {
      return await this.loadForOperation(revision, lease, expectedParent)
    } finally {
      if (this.activeLease === lease) this.activeLease = null
      lease.finish()
    }
  }

  setFiles(mp3: File | null, lyrics: File | null): void {
    const replacedUploadInput = this._state.mp3 !== mp3 || this._state.lyrics !== lyrics
    if (replacedUploadInput) this.invalidateInput()
    if (replacedUploadInput) this.dirty = true
    this.publish({
      mp3,
      lyrics,
      derivedCover: this._state.derivedCover,
      uploadedTrack: replacedUploadInput ? null : this._state.uploadedTrack,
      phase: 'editing',
      error: null,
    })
  }

  setCover(cover: MusicCover): void {
    this.invalidateInput()
    this.dirty = true
    const { progress: _, ...state } = this._state
    this.publish({ ...state, derivedCover: { ...cover }, phase: this._state.uploadedTrack ? 'ready-to-save' : 'editing', error: null })
  }

  clearCover(): void {
    if (this._state.derivedCover) {
      this.invalidateInput()
      this.dirty = true
    }
    const { progress: _, ...state } = this._state
    this.publish({ ...state, derivedCover: null, phase: this._state.uploadedTrack ? 'ready-to-save' : 'editing', error: null })
  }

  /** Drops only this local composer. Completed remote objects remain immutable. */
  discard(): void {
    this.invalidateInput()
    this.expectedParent = null
    this.pinnedParent = null
    this.library = null
    this.reloadBeforeSave = false
    this.dirty = false
    this.publish(emptyDraft())
  }

  private async ensureLoaded(revision: number, lease: MusicOperationLease): Promise<void> {
    if (!this.library || this.expectedParent === null) await this.loadForOperation(revision, lease, this.pinnedParent ?? undefined)
  }

  async save(groupId = '0', metadata?: SingleTrackMetadata): Promise<SingleTrackSaveResult> {
    if (!this._state.mp3) {
      const error = 'MP3 文件不能为空。'
      this.publish({ ...this._state, phase: 'error', error })
      throw new Error(error)
    }
    const audio = this._state.mp3
    const revision = this.inputRevision
    const lease = this.operationCoordinator.acquire('single')
    this.activeLease = lease
    try {
      await this.ensureLoaded(revision, lease)
      this.assertCurrent(revision, lease)
      let uploadedTrack = this._state.uploadedTrack
      if (!uploadedTrack) {
        this.publish({ ...this._state, phase: 'uploading-track', progress: 0, error: null })
        uploadedTrack = await this.upload.upload(
          { audio, lyrics: this._state.lyrics },
          (progress) => {
            if (!this.isCurrent(revision, lease)) return
            if (progress.phase === 'uploading') this.publish({ ...this._state, phase: 'uploading-track', progress: progress.percent, error: null })
            else this.publish({ ...this._state, phase: 'processing-track', error: null })
          },
        )
        this.assertCurrent(revision, lease)
        this.publish({ ...this._state, uploadedTrack, phase: 'ready-to-save', error: null })
      }
      if (this.reloadBeforeSave) {
        await this.loadForOperation(revision, lease, this.pinnedParent ?? undefined)
        this.assertCurrent(revision, lease)
        this.reloadBeforeSave = false
      }
      if (!this.library || this.expectedParent === null) throw new Error('Music library is unavailable.')
      const title = metadata?.title?.trim()
      const artists = metadata?.artists?.map(artist => artist.trim()).filter(Boolean)
      const album = metadata?.album?.trim()
      const track: MusicTrack = {
        ...uploadedTrack, groupId,
        ...(title ? { title } : {}),
        ...(artists?.length ? { artists } : {}),
        ...(album ? { album } : {}),
        ...(this._state.derivedCover ? { cover: { ...this._state.derivedCover } } : {}),
      }
      const tracks = this.library.tracks.filter(({ id }) => id !== track.id)
      const library = { ...this.library, tracks: [...tracks, track] }
      this.publish({ ...this._state, phase: 'saving', error: null })
      let result: ResourceCommit<MusicLibrary>
      try {
        result = await this.repository.save(this.expectedParent, library)
        this.assertCurrent(revision, lease)
      } catch (error) {
        if (!this.isCurrent(revision, lease)) throw this.staleOperation()
        this.library = library
        this.reloadBeforeSave = this.pinnedParent === null
        throw error
      }
      this.expectedParent = result.commit
      if (this.pinnedParent !== null) this.pinnedParent = result.commit
      this.library = copyLibrary(result.value)
      this.reloadBeforeSave = false
      this.dirty = false
      this.publish(emptyDraft())
      return { ...result, track: copyTrack(track) }
    } catch (error) {
      if (!this.isCurrent(revision, lease)) throw this.staleOperation()
      const message = error instanceof Error ? error.message : '保存失败。'
      this.publish({ ...this._state, phase: 'error', error: message })
      throw error
    } finally {
      if (this.activeLease === lease) this.activeLease = null
      lease.finish()
    }
  }
}

function copyDraft(state: SingleTrackDraft): SingleTrackDraft {
  return {
    ...state,
    derivedCover: state.derivedCover ? { ...state.derivedCover } : null,
    uploadedTrack: state.uploadedTrack ? {
      ...state.uploadedTrack,
      artists: [...state.uploadedTrack.artists],
      audio: { ...state.uploadedTrack.audio },
      lyrics: state.uploadedTrack.lyrics === null ? null : { ...state.uploadedTrack.lyrics },
      ...(state.uploadedTrack.cover ? { cover: { ...state.uploadedTrack.cover } } : {}),
    } : null,
  }
}

function copyTrack(track: MusicTrack): MusicTrack {
  return {
    ...track,
    artists: [...track.artists],
    audio: { ...track.audio },
    lyrics: track.lyrics === null ? null : { ...track.lyrics },
    ...(track.cover ? { cover: { ...track.cover } } : {}),
  }
}

function emptyDraft(): SingleTrackDraft {
  return { mp3: null, lyrics: null, derivedCover: null, uploadedTrack: null, phase: 'editing', error: null }
}
