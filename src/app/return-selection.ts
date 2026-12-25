export interface ReturnSelection {
  kind: 'tag' | 'cover' | 'media-figure'
  id: string
  returnUrl: string
  createdAt: number
}

export interface ReturnSelectionValidationContext {
  origin?: string
  now?: number
}

type ReturnSelectionStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

const storageKey = 'minyako-admin.return-selection'
const expiryMilliseconds = 5 * 60 * 1000
const safeIdPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const knownKinds = new Set<ReturnSelection['kind']>(['tag', 'cover', 'media-figure'])
const allowedFields = new Set(['kind', 'id', 'returnUrl', 'createdAt'])

function runtimeOrigin(context: ReturnSelectionValidationContext): string {
  return context.origin ?? window.location.origin
}

function runtimeNow(context: ReturnSelectionValidationContext): number {
  return context.now ?? Date.now()
}

function validateSelection(value: unknown, context: ReturnSelectionValidationContext): ReturnSelection {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Return selection must be an object.')
  const record = value as Record<string, unknown>
  if (Object.keys(record).some((field) => !allowedFields.has(field))) throw new Error('Return selection contains forbidden fields.')
  if (typeof record.kind !== 'string' || !knownKinds.has(record.kind as ReturnSelection['kind'])) throw new Error('Return selection kind is invalid.')
  if (typeof record.id !== 'string' || !safeIdPattern.test(record.id)) throw new Error('Return selection id is invalid.')
  if (typeof record.createdAt !== 'number' || !Number.isFinite(record.createdAt) || !Number.isInteger(record.createdAt)) throw new Error('Return selection timestamp is invalid.')
  const age = runtimeNow(context) - record.createdAt
  if (age < 0 || age >= expiryMilliseconds) throw new Error('Return selection has expired.')
  if (typeof record.returnUrl !== 'string' || record.returnUrl.trim() === '') throw new Error('Return selection URL is invalid.')
  const origin = new URL(runtimeOrigin(context)).origin
  const returnUrl = new URL(record.returnUrl, origin)
  if (returnUrl.origin !== origin || !['http:', 'https:'].includes(returnUrl.protocol) || returnUrl.username || returnUrl.password) {
    throw new Error('Return selection URL must use the current origin.')
  }
  return {
    kind: record.kind as ReturnSelection['kind'],
    id: record.id,
    returnUrl: `${returnUrl.pathname}${returnUrl.search}${returnUrl.hash}`,
    createdAt: record.createdAt,
  }
}

export function saveReturnSelection(
  selection: ReturnSelection,
  storage: ReturnSelectionStorage = window.localStorage,
  context: ReturnSelectionValidationContext = {},
): void {
  storage.setItem(storageKey, JSON.stringify(validateSelection(selection, context)))
}

export function consumeReturnSelection(
  storage: ReturnSelectionStorage = window.localStorage,
  context: ReturnSelectionValidationContext = {},
): ReturnSelection | null {
  const source = storage.getItem(storageKey)
  if (source === null) return null
  storage.removeItem(storageKey)
  try {
    return validateSelection(JSON.parse(source), context)
  } catch {
    return null
  }
}
