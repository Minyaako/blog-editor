import type { MusicFilePair } from './file-pairing'
import type { MusicImportState } from './music-import-controller'
import { MusicOperationCoordinator, MusicOperationError, type MusicOperationLease } from './music-operation-coordinator'

export interface MusicImportFlowController {
  readonly state: MusicImportState
  readonly operationCoordinator?: MusicOperationCoordinator
  cancelImport?(): void
  importPairs(pairs: readonly MusicFilePair[], lease?: MusicOperationLease): Promise<MusicImportState>
  retryRow(index: number, lease?: MusicOperationLease): Promise<MusicImportState>
  save(lease?: MusicOperationLease): Promise<{ commit: string }>
}

export interface MusicImportPageFlowState {
  selectedPairs: readonly MusicFilePair[]
  pendingManifestSave: boolean
}

export type MusicImportPageAction =
  | { kind: 'import'; state: MusicImportState; commit?: string; failures: number }
  | { kind: 'save'; state: MusicImportState; commit: string }

export class MusicImportPageFlow {
  private selectedPairs: MusicFilePair[] = []
  private pendingManifestSave = false
  private readonly coordinator: MusicOperationCoordinator
  private inputRevision = 0
  private activeLease: MusicOperationLease | null = null

  constructor(private readonly controller: MusicImportFlowController, coordinator?: MusicOperationCoordinator) {
    this.coordinator = coordinator ?? controller.operationCoordinator ?? new MusicOperationCoordinator()
  }

  get state(): MusicImportPageFlowState {
    return { selectedPairs: [...this.selectedPairs], pendingManifestSave: this.pendingManifestSave }
  }

  setSelectedPairs(pairs: readonly MusicFilePair[]): void {
    this.inputRevision += 1
    const lease = this.activeLease
    this.activeLease = null
    lease?.finish()
    this.controller.cancelImport?.()
    this.selectedPairs = [...pairs]
    this.pendingManifestSave = false
  }

  private isCurrent(revision: number, lease: MusicOperationLease): boolean {
    return revision === this.inputRevision && lease.isCurrent()
  }

  private assertCurrent(revision: number, lease: MusicOperationLease): void {
    if (!this.isCurrent(revision, lease)) {
      throw new MusicOperationError('MUSIC_OPERATION_STALE', 'The batch music input is no longer current.')
    }
  }

  private keepFailedPairs(): void {
    const selected = new Set(this.selectedPairs)
    const rows = this.controller.state.rows
    if (rows.some(({ pair }) => selected.has(pair))) this.selectedPairs = rows.filter(({ pair, status }) => selected.has(pair) && status === 'error').map(({ pair }) => pair)
  }

  private async saveManifest(revision: number, lease: MusicOperationLease): Promise<MusicImportPageAction> {
    try {
      const result = await this.controller.save(lease)
      this.assertCurrent(revision, lease)
      this.pendingManifestSave = false
      return { kind: 'save', state: this.controller.state, commit: result.commit }
    } catch (error) {
      this.assertCurrent(revision, lease)
      this.pendingManifestSave = true
      throw error
    }
  }

  async save(): Promise<MusicImportPageAction> {
    const revision = this.inputRevision
    const lease = this.coordinator.acquire('batch')
    this.activeLease = lease
    try {
      if (this.pendingManifestSave || this.selectedPairs.length === 0) return await this.saveManifest(revision, lease)

      const state = await this.controller.importPairs(this.selectedPairs, lease)
      this.assertCurrent(revision, lease)
      const failedRows = state.rows.filter(({ status }) => status === 'error')
      this.selectedPairs = failedRows.map(({ pair }) => pair)
      this.pendingManifestSave = false
      return { kind: 'import', state, commit: state.commit, failures: failedRows.length }
    } catch (error) {
      this.assertCurrent(revision, lease)
      this.keepFailedPairs()
      this.pendingManifestSave = true
      throw error
    } finally {
      if (this.activeLease === lease) this.activeLease = null
      lease.finish()
    }
  }

  async retryRow(index: number): Promise<MusicImportPageAction> {
    const revision = this.inputRevision
    const lease = this.coordinator.acquire('batch')
    this.activeLease = lease
    try {
      const state = await this.controller.retryRow(index, lease)
      this.assertCurrent(revision, lease)
      const failedRows = state.rows.filter(({ status }) => status === 'error')
      this.selectedPairs = failedRows.map(({ pair }) => pair)
      this.pendingManifestSave = false
      return { kind: 'import', state, commit: state.commit, failures: failedRows.length }
    } catch (error) {
      this.assertCurrent(revision, lease)
      this.keepFailedPairs()
      this.pendingManifestSave = this.controller.state.saveError !== undefined
      throw error
    } finally {
      if (this.activeLease === lease) this.activeLease = null
      lease.finish()
    }
  }
}
