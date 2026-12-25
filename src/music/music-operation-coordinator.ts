export type MusicOperationKind = 'single' | 'batch' | 'library'

export interface MusicOperationLease {
  readonly id: number
  readonly kind: MusicOperationKind
  isCurrent(): boolean
  finish(): void
}

export class MusicOperationError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'MusicOperationError'
    this.code = code
  }
}

export class MusicOperationCoordinator {
  private nextId = 1
  private activeLease: MusicOperationLease | null = null
  private readonly listeners = new Set<(active: MusicOperationLease | null) => void>()

  acquire(kind: MusicOperationKind): MusicOperationLease {
    if (this.activeLease) {
      throw new MusicOperationError('MUSIC_OPERATION_BUSY', 'Another music operation is already active.')
    }

    const lease: MusicOperationLease = {
      id: this.nextId,
      kind,
      isCurrent: () => this.activeLease === lease,
      finish: () => {
        if (this.activeLease !== lease) return
        this.activeLease = null
        this.publish()
      },
    }
    this.nextId += 1
    this.activeLease = lease
    this.publish()
    return lease
  }

  subscribe(listener: (active: MusicOperationLease | null) => void): () => void {
    this.listeners.add(listener)
    listener(this.activeLease)
    return () => { this.listeners.delete(listener) }
  }

  private publish(): void {
    for (const listener of this.listeners) listener(this.activeLease)
  }
}

export const defaultMusicOperationCoordinator = new MusicOperationCoordinator()
