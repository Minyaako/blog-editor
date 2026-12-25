import type { MusicCover, MusicLibrary, MusicGroup, MusicTrack } from '../contracts/music-library'
import type { ResourceCommit } from '../editor-resources/contracts'
import type { MusicFilePair } from './file-pairing'
import { defaultMusicOperationCoordinator, MusicOperationCoordinator, MusicOperationError, type MusicOperationLease } from './music-operation-coordinator'
import type { TrackUploadProgress } from './track-upload-client'

export interface MusicImportRepository {
  load(ref?: string): Promise<{ expectedParent: string; library: MusicLibrary }>
  save(expectedParent: string, library: MusicLibrary): Promise<ResourceCommit<MusicLibrary>>
}

export interface MusicTrackUploadClient {
  upload(input: { audio: File; lyrics?: File | null }, onProgress?: (state: TrackUploadProgress) => void): Promise<MusicTrack>
}

export type MusicImportRowStatus = 'pending' | 'uploading' | 'processing' | 'waiting' | 'success' | 'error'

export interface MusicImportRowState {
  pair: MusicFilePair
  status: MusicImportRowStatus
  progress?: number
  retryAt?: number
  track?: MusicTrack
  error?: unknown
}

export interface MusicImportState {
  library: MusicLibrary
  rows: MusicImportRowState[]
  commit?: string
  saveError?: unknown
}

export interface MusicImportControllerOptions {
  repository: MusicImportRepository
  upload: MusicTrackUploadClient
  coordinator?: MusicOperationCoordinator
  now?: () => number
  sleep?: (milliseconds: number) => Promise<void>
  maxRateLimitRetries?: number
}

export class MusicImportError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'MusicImportError'
    this.code = code
  }
}

const NUMERIC_GROUP_ID = /^\d+$/u

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function compareNumericIds(left: string, right: string): number {
  const normalizedLeft = left.replace(/^0+(?=\d)/u, '')
  const normalizedRight = right.replace(/^0+(?=\d)/u, '')
  if (normalizedLeft.length !== normalizedRight.length) return normalizedLeft.length - normalizedRight.length
  return normalizedLeft.localeCompare(normalizedRight)
}

function discoveredGroups(library: MusicLibrary, pairs: readonly MusicFilePair[]): MusicGroup[] {
  const groups = [...library.groups]
  const known = new Set(groups.map(({ id }) => id))
  const missing = [...new Set(pairs.map(({ groupId }) => groupId).filter((id) => NUMERIC_GROUP_ID.test(id) && !known.has(id)))].sort(compareNumericIds)
  const nextOrder = groups.reduce((maximum, group) => Math.max(maximum, group.order), -1) + 1
  for (const [index, id] of missing.entries()) {
    groups.push({ id, label: id === '0' ? '隐藏' : `分组 ${id}`, listed: id !== '0', order: nextOrder + index })
  }
  return groups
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

function copyLibrary(library: MusicLibrary): MusicLibrary {
  return {
    version: 1,
    enabled: library.enabled,
    groups: library.groups.map((group) => ({ ...group })),
    tracks: library.tracks.map(copyTrack),
  }
}

function copyRow(row: MusicImportRowState): MusicImportRowState {
  return {
    ...row,
    pair: { ...row.pair },
    ...(row.track ? { track: copyTrack(row.track) } : {}),
  }
}

function copyState(state: MusicImportState): MusicImportState {
  return {
    ...state,
    library: copyLibrary(state.library),
    rows: state.rows.map(copyRow),
  }
}

function same(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

function rebaseCollection<T extends { id: string }>(kind: string, base: readonly T[], local: readonly T[], latest: readonly T[]): T[] {
  const baseById = new Map(base.map((value) => [value.id, value]))
  const localById = new Map(local.map((value) => [value.id, value]))
  const latestById = new Map(latest.map((value) => [value.id, value]))
  const resolved = new Map(latest.map((value) => [value.id, value]))

  for (const id of new Set([...baseById.keys(), ...localById.keys()])) {
    const before = baseById.get(id)
    const changed = localById.get(id)
    const remote = latestById.get(id)
    if (same(changed, before)) continue
    if (!before) {
      if (remote && !same(remote, changed)) throw new MusicImportError('MUSIC_LIBRARY_REBASE_CONFLICT', `${kind} ${id} was added differently on the latest library.`)
      if (changed) resolved.set(id, changed)
      continue
    }
    if (!changed) {
      if (remote && !same(remote, before)) throw new MusicImportError('MUSIC_LIBRARY_REBASE_CONFLICT', `${kind} ${id} changed on the latest library before local deletion.`)
      resolved.delete(id)
      continue
    }
    if (!remote || (!same(remote, before) && !same(remote, changed))) {
      throw new MusicImportError('MUSIC_LIBRARY_REBASE_CONFLICT', `${kind} ${id} changed on the latest library.`)
    }
    resolved.set(id, changed)
  }

  const ordered = latest.filter(({ id }) => resolved.has(id)).map(({ id }) => resolved.get(id)!)
  for (const value of local) {
    if (!latestById.has(value.id) && resolved.has(value.id)) ordered.push(resolved.get(value.id)!)
  }
  return ordered
}

function rebaseLibrary(base: MusicLibrary, local: MusicLibrary, latest: MusicLibrary): MusicLibrary {
  if (local.enabled !== base.enabled && latest.enabled !== base.enabled && latest.enabled !== local.enabled) {
    throw new MusicImportError('MUSIC_LIBRARY_REBASE_CONFLICT', 'Music library display setting changed on the latest library.')
  }
  return {
    version: 1,
    enabled: local.enabled === base.enabled ? latest.enabled : local.enabled,
    groups: rebaseCollection('group', base.groups, local.groups, latest.groups),
    tracks: rebaseCollection('track', base.tracks, local.tracks, latest.tracks),
  }
}

function retryDelayMilliseconds(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined
  const value = error as { status?: unknown; retryAfter?: unknown }
  if (value.status !== 429) return undefined
  if (typeof value.retryAfter === 'number' && Number.isSafeInteger(value.retryAfter) && value.retryAfter >= 0) return value.retryAfter * 1000
  if (typeof value.retryAfter === 'string' && /^\d+$/u.test(value.retryAfter.trim())) {
    const seconds = Number(value.retryAfter.trim())
    if (Number.isSafeInteger(seconds)) return seconds * 1000
  }
  return undefined
}

export class MusicImportController {
  private readonly repository: MusicImportRepository
  private readonly upload: MusicTrackUploadClient
  private readonly now: () => number
  private readonly sleep: (milliseconds: number) => Promise<void>
  private readonly maxRateLimitRetries: number
  readonly operationCoordinator: MusicOperationCoordinator
  private expectedParent: string | null = null
  private baseLibrary: MusicLibrary | null = null
  private reloadBeforeSave = false
  private inputRevision = 0
  private activeLease: MusicOperationLease | null = null
  private activeImportBaseLibrary: MusicLibrary | null = null
  private readonly listeners = new Set<(state: Readonly<MusicImportState>) => void>()
  private _state: MusicImportState = {
    library: { version: 1, enabled: false, groups: [], tracks: [] },
    rows: [],
  }

  constructor(options: MusicImportControllerOptions) {
    this.repository = options.repository
    this.upload = options.upload
    this.operationCoordinator = options.coordinator ?? defaultMusicOperationCoordinator
    this.now = options.now ?? Date.now
    this.sleep = options.sleep ?? defaultSleep
    this.maxRateLimitRetries = Math.max(0, options.maxRateLimitRetries ?? 3)
  }

  get state(): MusicImportState {
    return this._state
  }

  subscribe(listener: (state: Readonly<MusicImportState>) => void): () => void {
    this.listeners.add(listener)
    listener(copyState(this._state))
    return () => { this.listeners.delete(listener) }
  }

  private publish(state = this._state): void {
    this._state = state
    for (const listener of this.listeners) listener(copyState(this._state))
  }

  private updateRow(index: number, patch: Partial<MusicImportRowState>): void {
    const row = this._state.rows[index]
    if (!row) throw new MusicImportError('MUSIC_ROW_MISSING', 'Music import row is unavailable.')
    const next = { ...row, ...patch }
    for (const key of ['progress', 'retryAt', 'track', 'error'] as const) {
      if (next[key] === undefined) delete next[key]
    }
    this.publish({ ...this._state, rows: this._state.rows.map((candidate, rowIndex) => rowIndex === index ? next : candidate) })
  }

  private isCurrent(revision: number, lease: MusicOperationLease): boolean {
    return revision === this.inputRevision && lease.isCurrent()
  }

  private staleOperation(): MusicOperationError {
    return new MusicOperationError('MUSIC_OPERATION_STALE', 'The music operation input is no longer current.')
  }

  private assertCurrent(revision: number, lease: MusicOperationLease): void {
    if (!this.isCurrent(revision, lease)) throw this.staleOperation()
  }

  private beginOperation(kind: 'batch' | 'library', lease?: MusicOperationLease): { lease: MusicOperationLease; ownsLease: boolean } {
    const active = lease ?? this.operationCoordinator.acquire(kind)
    if (!active.isCurrent()) throw this.staleOperation()
    this.activeLease = active
    return { lease: active, ownsLease: lease === undefined }
  }

  private endOperation(lease: MusicOperationLease, ownsLease: boolean): void {
    if (this.activeLease === lease) this.activeLease = null
    if (ownsLease) lease.finish()
  }

  private async loadForOperation(revision: number, lease: MusicOperationLease): Promise<MusicLibrary> {
    const loaded = await this.repository.load()
    this.assertCurrent(revision, lease)
    this.expectedParent = loaded.expectedParent
    this.baseLibrary = copyLibrary(loaded.library)
    this.publish({ library: copyLibrary(loaded.library), rows: [] })
    return this._state.library
  }

  async load(): Promise<MusicLibrary> {
    const operation = this.beginOperation('library')
    const revision = ++this.inputRevision
    try {
      return await this.loadForOperation(revision, operation.lease)
    } finally {
      this.endOperation(operation.lease, operation.ownsLease)
    }
  }

  /** Keeps local controller state coherent with a commit written by another music composer. */
  acceptCommittedLibrary(result: ResourceCommit<MusicLibrary>): void {
    this.inputRevision += 1
    const lease = this.activeLease
    this.activeLease = null
    lease?.finish()
    this.expectedParent = result.commit
    this.baseLibrary = copyLibrary(result.value)
    this.reloadBeforeSave = false
    this.activeImportBaseLibrary = null
    this.publish({
      library: copyLibrary(result.value),
      rows: [],
      commit: result.commit,
      saveError: undefined,
    })
  }

  cancelImport(): void {
    this.inputRevision += 1
    const lease = this.activeLease
    this.activeLease = null
    lease?.finish()
    if (this.activeImportBaseLibrary) {
      this.publish({
        library: copyLibrary(this.activeImportBaseLibrary),
        rows: [],
        commit: undefined,
        saveError: undefined,
      })
      this.activeImportBaseLibrary = null
      return
    }
    if (this._state.rows.length > 0) this.publish({ ...this._state, rows: [] })
  }

  setTrackCover(trackId: string, cover: MusicCover | null): void {
    this.inputRevision += 1
    this.activeLease?.finish()
    this.activeLease = null
    if (!this._state.library.tracks.some(({ id }) => id === trackId)) throw new MusicImportError('MUSIC_TRACK_MISSING', 'Music track is unavailable.')
    const tracks = this._state.library.tracks.map((track) => {
      if (track.id !== trackId) return track
      if (cover) return { ...track, cover: { ...cover } }
      const { cover: _, ...withoutCover } = track
      return withoutCover
    })
    this.publish({ ...this._state, library: { ...this._state.library, tracks } })
  }

  private async rebaseLatestForRetry(revision: number, lease: MusicOperationLease): Promise<void> {
    if (!this.baseLibrary) throw new MusicImportError('MUSIC_LIBRARY_REBASE_CONFLICT', 'Music library base is unavailable for retry.')
    const loaded = await this.repository.load()
    this.assertCurrent(revision, lease)
    const library = rebaseLibrary(this.baseLibrary, this._state.library, copyLibrary(loaded.library))
    this.expectedParent = loaded.expectedParent
    this.publish({ ...this._state, library })
    this.reloadBeforeSave = false
  }

  private async ensureLoaded(revision: number, lease: MusicOperationLease): Promise<void> {
    if (this.expectedParent === null) await this.loadForOperation(revision, lease)
  }

  private addTrack(index: number, pair: MusicFilePair, track: MusicTrack): void {
    const existing = new Set(this._state.library.tracks.map(({ id }) => id))
    const tracks = existing.has(track.id) ? this._state.library.tracks : [...this._state.library.tracks, { ...track, groupId: pair.groupId }]
    const row = this._state.rows[index]
    if (!row) throw new MusicImportError('MUSIC_ROW_MISSING', 'Music import row is unavailable.')
    const nextRow: MusicImportRowState = { pair: row.pair, status: 'success', track }
    this.publish({
      ...this._state,
      library: { ...this._state.library, tracks },
      rows: this._state.rows.map((candidate, rowIndex) => rowIndex === index ? nextRow : candidate),
    })
  }

  private async waitForRetry(index: number, delay: number, revision: number, lease: MusicOperationLease, error: unknown): Promise<void> {
    const retryAt = this.now() + delay
    this.updateRow(index, { status: 'waiting', retryAt, error, progress: undefined, track: undefined })
    let remaining = Math.max(0, retryAt - this.now())
    while (remaining > 0) {
      const interval = Math.min(1000, remaining)
      await this.sleep(interval)
      this.assertCurrent(revision, lease)
      remaining = Math.max(0, retryAt - this.now())
      this.publish()
    }
  }

  private async uploadRow(index: number, revision: number, lease: MusicOperationLease): Promise<boolean> {
    const row = this._state.rows[index]
    if (!row) throw new MusicImportError('MUSIC_ROW_MISSING', 'Music import row is unavailable.')
    const pair = row.pair
    if (!pair.audio) {
      this.updateRow(index, {
        status: 'error',
        error: new MusicImportError('MUSIC_AUDIO_REQUIRED', 'Each music track requires an MP3 file.'),
        progress: undefined,
        retryAt: undefined,
        track: undefined,
      })
      return false
    }

    let rateLimitRetries = 0
    while (true) {
      this.assertCurrent(revision, lease)
      this.updateRow(index, { status: 'uploading', progress: 0, retryAt: undefined, error: undefined, track: undefined })
      try {
        const track = await this.upload.upload(
          { audio: pair.audio, lyrics: pair.lyrics ?? null },
          (progress) => {
            if (!this.isCurrent(revision, lease)) return
            if (progress.phase === 'uploading') this.updateRow(index, { status: 'uploading', progress: progress.percent, retryAt: undefined, error: undefined })
            else this.updateRow(index, { status: 'processing', retryAt: undefined, error: undefined })
          },
        )
        this.assertCurrent(revision, lease)
        this.addTrack(index, pair, track)
        return true
      } catch (error) {
        if (!this.isCurrent(revision, lease)) throw this.staleOperation()
        const delay = retryDelayMilliseconds(error)
        if (delay !== undefined && rateLimitRetries < this.maxRateLimitRetries) {
          rateLimitRetries += 1
          await this.waitForRetry(index, delay, revision, lease, error)
          continue
        }
        this.updateRow(index, { status: 'error', error, progress: undefined, retryAt: undefined, track: undefined })
        return false
      }
    }
  }

  private async saveWithOperation(revision: number, lease: MusicOperationLease): Promise<ResourceCommit<MusicLibrary>> {
    await this.ensureLoaded(revision, lease)
    this.assertCurrent(revision, lease)
    try {
      if (this.reloadBeforeSave) await this.rebaseLatestForRetry(revision, lease)
      this.assertCurrent(revision, lease)
      if (this.expectedParent === null) throw new MusicImportError('MUSIC_PARENT_MISSING', 'Music library parent commit is unavailable.')
      const result = await this.repository.save(this.expectedParent, this._state.library)
      this.assertCurrent(revision, lease)
      this.expectedParent = result.commit
      this.baseLibrary = copyLibrary(result.value)
      this.activeImportBaseLibrary = null
      const rows = this._state.rows.length > 0 && this._state.rows.every(({ status }) => status === 'success') ? [] : this._state.rows
      this.publish({ ...this._state, library: copyLibrary(result.value), rows, commit: result.commit, saveError: undefined })
      return result
    } catch (error) {
      if (!this.isCurrent(revision, lease)) throw this.staleOperation()
      this.reloadBeforeSave = true
      this.publish({ ...this._state, saveError: error })
      throw error
    }
  }

  async save(lease?: MusicOperationLease): Promise<ResourceCommit<MusicLibrary>> {
    const operation = this.beginOperation(lease ? 'batch' : 'library', lease)
    const revision = this.inputRevision
    try {
      return await this.saveWithOperation(revision, operation.lease)
    } finally {
      this.endOperation(operation.lease, operation.ownsLease)
    }
  }

  async importPairs(pairs: readonly MusicFilePair[], lease?: MusicOperationLease): Promise<MusicImportState> {
    const operation = this.beginOperation('batch', lease)
    const revision = ++this.inputRevision
    try {
      await this.ensureLoaded(revision, operation.lease)
      this.assertCurrent(revision, operation.lease)
      this.activeImportBaseLibrary = copyLibrary(this._state.library)
      this.publish({
        library: { ...this._state.library, groups: discoveredGroups(this._state.library, pairs) },
        rows: pairs.map((pair) => ({ pair, status: 'pending' })),
        commit: undefined,
        saveError: undefined,
      })

      for (const index of pairs.keys()) await this.uploadRow(index, revision, operation.lease)

      await this.saveWithOperation(revision, operation.lease)
      this.assertCurrent(revision, operation.lease)
      return this._state
    } finally {
      this.endOperation(operation.lease, operation.ownsLease)
    }
  }

  async retryRow(index: number, lease?: MusicOperationLease): Promise<MusicImportState> {
    const row = this._state.rows[index]
    if (!row || row.status !== 'error') throw new MusicImportError('MUSIC_ROW_NOT_RETRYABLE', 'Only a failed music row can be retried.')
    const operation = this.beginOperation('batch', lease)
    const revision = this.inputRevision
    const ownsImportBase = this.activeImportBaseLibrary === null
    if (ownsImportBase) this.activeImportBaseLibrary = copyLibrary(this._state.library)
    try {
      const uploaded = await this.uploadRow(index, revision, operation.lease)
      if (uploaded) await this.saveWithOperation(revision, operation.lease)
      else if (ownsImportBase && this.isCurrent(revision, operation.lease)) this.activeImportBaseLibrary = null
      this.assertCurrent(revision, operation.lease)
      return this._state
    } finally {
      this.endOperation(operation.lease, operation.ownsLease)
    }
  }
}
