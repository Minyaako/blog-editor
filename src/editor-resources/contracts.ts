export interface ResourceCommit<T> {
  readonly previousHead: string
  readonly commit: string
  readonly value: T
}

export type EditorResourceResult<T> =
  | { readonly kind: 'selection'; readonly value: T }
  | { readonly kind: 'mutation'; readonly receipt: ResourceCommit<T> }

export class ResourceHeadMismatchError extends Error {
  readonly code = 'EDITOR_RESOURCE_HEAD_MISMATCH' as const

  constructor(readonly expectedParent: string, readonly previousHead: string) {
    super('The resource change was created from a different editor-preview head.')
    this.name = 'ResourceHeadMismatchError'
  }
}

function requireNonEmptySha(value: string, name: string): void {
  if (value.trim() === '') throw new TypeError(`${name} must be a non-empty SHA.`)
}

export function acceptResourceCommit<T>(
  expectedParent: string,
  receipt: ResourceCommit<T>,
): { expectedParent: string; value: T } {
  requireNonEmptySha(expectedParent, 'expectedParent')
  requireNonEmptySha(receipt.previousHead, 'previousHead')
  requireNonEmptySha(receipt.commit, 'commit')
  if (receipt.previousHead !== expectedParent) {
    throw new ResourceHeadMismatchError(expectedParent, receipt.previousHead)
  }
  return { expectedParent: receipt.commit, value: receipt.value }
}

export function applyEditorResourceResult<T>(
  expectedParent: string,
  result: EditorResourceResult<T>,
): { expectedParent: string; value: T } {
  if (result.kind === 'mutation') return acceptResourceCommit(expectedParent, result.receipt)
  requireNonEmptySha(expectedParent, 'expectedParent')
  return { expectedParent, value: result.value }
}
