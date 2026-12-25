import type { MomentContentPath, MomentRecord } from '../../../contracts/moment'
import { COPY } from '../../../app/copy'
import { MOMENT_ID_PATTERN } from '../../../contracts/moment'
import { momentDraftKey, splitLocalDateTimeFraction, splitPublishedAt } from './editor-state'
import { cloneMomentEditorSnapshot, type MomentEditorSnapshot } from './editor-snapshot'

void COPY

const pendingNewMomentKey = 'minyako-editor.moment-draft:example-owner/example-blog:editor-preview:new'
const momentPathPattern = /^src\/content\/moments\/(\d{8}-\d{6}-[a-f0-9]{8})\.mdx$/
const originPrefix = 'example-owner/example-blog:editor-preview:'
const tagPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export interface LegacyStoredMomentDraft {
  readonly version: 1
  readonly record: MomentRecord
  readonly path: MomentContentPath
  readonly expectedParent: string
}

export interface StoredMomentDraftV2 {
  readonly version: 2
  readonly originKey: string
  readonly snapshot: MomentEditorSnapshot
  readonly baselineSource: string | null
  readonly savedAt: string
}

export interface MomentDraftLegacyView {
  readonly record: MomentRecord
  readonly path: MomentContentPath
  readonly expectedParent: string
}

export type LoadedMomentDraft = StoredMomentDraftV2 & MomentDraftLegacyView

export type StoredMomentDraft = LegacyStoredMomentDraft | LoadedMomentDraft
export type MomentDraftInput = LegacyStoredMomentDraft | StoredMomentDraftV2

interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

function storage(): StorageLike | undefined {
  try {
    const candidate = (globalThis as { localStorage?: StorageLike }).localStorage
    if (!candidate
      || typeof candidate.getItem !== 'function'
      || typeof candidate.setItem !== 'function'
      || typeof candidate.removeItem !== 'function') return undefined
    return candidate
  } catch {
    return undefined
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isSensitiveKey(key: string): boolean {
  const words = key.replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase())
  if (words.some((word) => word === 'token' || word === 'session' || /^oauth\d*$/.test(word)
    || word === 'authorization' || word === 'credential' || word === 'credentials'
    || word === 'cookie' || word === 'csrf' || word === 'secret' || word === 'password'
    || word === 'pat' || word === 'jwt' || word === 'passwd' || word === 'passphrase')) return true
  const normalized = words.join('')
  return normalized === 'apikey' || normalized === 'privatekey' || normalized === 'accesskey'
    || normalized === 'githubpat' || normalized.includes('authheader')
}

function hasSensitiveKeys(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasSensitiveKeys)
  if (!isRecord(value)) return false
  return Object.entries(value).some(([key, item]) => isSensitiveKey(key) || hasSensitiveKeys(item))
}

function isMomentPathForId(path: unknown, id: string): path is MomentContentPath {
  if (typeof path !== 'string') return false
  const match = momentPathPattern.exec(path)
  return match?.[1] === id
}

function isView(value: unknown): boolean {
  if (!isRecord(value)) return false
  return (value.viewport === 'wide' || value.viewport === 'narrow')
    && (value.current === 'compose' || value.current === 'metadata' || value.current === 'preview' || value.current === 'split')
    && (value.splitFallback === 'compose' || value.splitFallback === 'preview')
    && typeof value.resumeSplit === 'boolean'
    && !(value.viewport === 'narrow' && value.current === 'split')
}

function isSelection(value: unknown, bodyLength: number): boolean {
  if (!isRecord(value)) return false
  return Number.isInteger(value.start)
    && Number.isInteger(value.end)
    && (value.start as number) >= 0
    && (value.end as number) >= (value.start as number)
    && (value.end as number) <= bodyLength
    && (value.direction === undefined || value.direction === 'forward' || value.direction === 'backward' || value.direction === 'none')
}

function isGallery(value: unknown): boolean {
  return Array.isArray(value) && value.every((item) => isRecord(item)
    && typeof item.media === 'string'
    && typeof item.alt === 'string'
    && typeof item.caption === 'string')
}

function isSnapshot(value: unknown): value is MomentEditorSnapshot {
  if (!isRecord(value) || !isRecord(value.fields) || !isRecord(value.ui)) return false
  const fields = value.fields
  const ui = value.ui
  if (typeof fields.id !== 'string' || !MOMENT_ID_PATTERN.test(fields.id)) return false
  return isMomentPathForId(value.path, fields.id)
    && (value.expectedParent === null || typeof value.expectedParent === 'string' && value.expectedParent.trim() !== '')
    && typeof value.persisted === 'boolean'
    && typeof fields.title === 'string'
    && typeof fields.publishedAtLocal === 'string'
    && typeof fields.publishedAtFraction === 'string'
    && typeof fields.publishedAtZone === 'string'
    && Array.isArray(fields.tags) && fields.tags.every((tag) => typeof tag === 'string')
    && typeof fields.pinned === 'boolean'
    && typeof fields.contentWarning === 'string'
    && typeof fields.body === 'string'
    && (fields.trackId === undefined || typeof fields.trackId === 'string')
    && isGallery(fields.gallery)
    && isView(ui.view)
    && isSelection(ui.selection, fields.body.length)
    && Number.isFinite(ui.bodyScrollTop) && (ui.bodyScrollTop as number) >= 0
    && Array.isArray(ui.openAttachments)
    && ui.openAttachments.every((attachment) => attachment === 'track' || attachment === 'gallery')
}

function isMomentRecord(value: unknown): value is MomentRecord {
  if (!isRecord(value)
    || typeof value.id !== 'string' || !MOMENT_ID_PATTERN.test(value.id)
    || typeof value.publishedAt !== 'string'
    || !Array.isArray(value.tags) || !value.tags.every((tag) => typeof tag === 'string' && tagPattern.test(tag))
    || typeof value.pinned !== 'boolean'
    || typeof value.body !== 'string' || value.body.trim() === ''
    || (value.title !== undefined && typeof value.title !== 'string')
    || (value.contentWarning !== undefined && typeof value.contentWarning !== 'string')
    || (value.track !== undefined && (typeof value.track !== 'string' || value.track.trim() === ''))
    || (value.images !== undefined && (!Array.isArray(value.images) || !value.images.every((item) => isRecord(item)
      && typeof item.media === 'string' && item.media.trim() !== ''
      && typeof item.alt === 'string' && item.alt.trim() !== ''
      && (item.caption === undefined || typeof item.caption === 'string' && item.caption.trim() !== ''))))) return false
  try {
    const split = splitPublishedAt(value.publishedAt)
    splitLocalDateTimeFraction(split.localValue)
    return true
  } catch {
    return false
  }
}

function rawRecordFromSnapshot(snapshot: MomentEditorSnapshot): MomentRecord {
  const fraction = snapshot.fields.publishedAtFraction === '' ? '' : `.${snapshot.fields.publishedAtFraction}`
  return {
    id: snapshot.fields.id,
    ...(snapshot.fields.title !== '' ? { title: snapshot.fields.title } : {}),
    publishedAt: `${snapshot.fields.publishedAtLocal}${fraction}${snapshot.fields.publishedAtZone}`,
    tags: [...snapshot.fields.tags],
    pinned: snapshot.fields.pinned,
    ...(snapshot.fields.contentWarning !== '' ? { contentWarning: snapshot.fields.contentWarning } : {}),
    images: snapshot.fields.gallery.map((item) => ({
      media: item.media,
      alt: item.alt,
      ...(item.caption !== '' ? { caption: item.caption } : {}),
    })),
    ...(snapshot.fields.trackId !== undefined ? { track: snapshot.fields.trackId } : {}),
    body: snapshot.fields.body,
  }
}

function clonePayload(payload: StoredMomentDraftV2): StoredMomentDraftV2 {
  return {
    version: 2,
    originKey: payload.originKey,
    snapshot: cloneMomentEditorSnapshot(payload.snapshot),
    baselineSource: payload.baselineSource,
    savedAt: payload.savedAt,
  }
}

function withLegacyAccessors(payload: StoredMomentDraftV2): LoadedMomentDraft {
  const draft = clonePayload(payload) as StoredMomentDraftV2 & Partial<MomentDraftLegacyView>
  Object.defineProperties(draft, {
    record: { enumerable: false, get: () => rawRecordFromSnapshot(draft.snapshot) },
    path: { enumerable: false, get: () => draft.snapshot.path },
    expectedParent: { enumerable: false, get: () => draft.snapshot.expectedParent ?? '' },
  })
  return draft as LoadedMomentDraft
}

function isStoredPayload(value: unknown): value is StoredMomentDraftV2 {
  if (!isRecord(value) || value.version !== 2 || typeof value.originKey !== 'string'
    || !isSnapshot(value.snapshot)
    || value.originKey !== `${originPrefix}${value.snapshot.fields.id}`
    || (value.baselineSource !== null && typeof value.baselineSource !== 'string')
    || typeof value.savedAt !== 'string' || value.savedAt.trim() === '') return false
  return !hasSensitiveKeys(value)
}

function defaultUi(): MomentEditorSnapshot['ui'] {
  return {
    view: { viewport: 'wide', current: 'compose', splitFallback: 'compose', resumeSplit: false },
    selection: { start: 0, end: 0, direction: 'none' },
    bodyScrollTop: 0,
    openAttachments: [],
  }
}

function migrateLegacyDraft(value: unknown, persisted = true): StoredMomentDraftV2 | undefined {
  if (!isRecord(value) || value.version !== 1 || !isMomentRecord(value.record)
    || !isMomentPathForId(value.path, value.record.id)
    || typeof value.expectedParent !== 'string' || value.expectedParent.trim() === ''
    || hasSensitiveKeys(value)) return undefined
  const publishedAt = splitPublishedAt(value.record.publishedAt)
  const local = splitLocalDateTimeFraction(publishedAt.localValue)
  return {
    version: 2,
    originKey: `${originPrefix}${value.record.id}`,
    snapshot: {
      path: value.path,
      expectedParent: value.expectedParent,
      persisted,
      fields: {
        id: value.record.id,
        title: value.record.title ?? '',
        publishedAtLocal: local.localValue,
        publishedAtFraction: local.fractionDigits,
        publishedAtZone: publishedAt.zone,
        tags: [...value.record.tags],
        pinned: value.record.pinned,
        contentWarning: value.record.contentWarning ?? '',
        body: value.record.body,
        ...(value.record.track !== undefined ? { trackId: value.record.track } : {}),
        gallery: (value.record.images ?? []).map((item) => ({
          media: item.media,
          alt: item.alt,
          caption: item.caption ?? '',
        })),
      },
      ui: defaultUi(),
    },
    baselineSource: null,
    savedAt: new Date(0).toISOString(),
  }
}

function payloadFromDraft(draft: MomentDraftInput, pendingId: string | null): StoredMomentDraftV2 | undefined {
  if (draft.version === 1) return migrateLegacyDraft(draft, pendingId !== draft.record.id)
  const candidate: unknown = draft
  return isStoredPayload(candidate) ? clonePayload(candidate) : undefined
}

export function saveMomentDraft(draft: MomentDraftInput): void {
  if (hasSensitiveKeys(draft)) return
  const store = storage()
  if (!store) return
  try {
    const payload = payloadFromDraft(draft, store.getItem(pendingNewMomentKey))
    if (!payload) return
    store.setItem(momentDraftKey(payload.snapshot.fields.id), JSON.stringify(payload))
  } catch {
    // Local recovery is best-effort and must never block editing.
  }
}

export function loadMomentDraft(id: string): LoadedMomentDraft | undefined {
  if (!MOMENT_ID_PATTERN.test(id)) return undefined
  const store = storage()
  if (!store) return undefined
  try {
    const source = store.getItem(momentDraftKey(id))
    if (!source) return undefined
    const parsed: unknown = JSON.parse(source)
    const payload = isStoredPayload(parsed) ? parsed : migrateLegacyDraft(parsed, store.getItem(pendingNewMomentKey) !== id)
    if (!payload || payload.snapshot.fields.id !== id) return undefined
    return withLegacyAccessors(payload)
  } catch {
    return undefined
  }
}

export function clearMomentDraft(id: string): void {
  if (!MOMENT_ID_PATTERN.test(id)) return
  const store = storage()
  if (!store) return
  try {
    store.removeItem(momentDraftKey(id))
  } catch {
    // Best-effort cleanup only.
  }
}

export function savePendingNewMomentId(id: string): void {
  if (!MOMENT_ID_PATTERN.test(id)) return
  const store = storage()
  if (!store) return
  try {
    store.setItem(pendingNewMomentKey, id)
  } catch {
    // Best-effort local recovery only.
  }
}

export function loadPendingNewMomentId(): string | undefined {
  const store = storage()
  if (!store) return undefined
  try {
    const id = store.getItem(pendingNewMomentKey)
    return typeof id === 'string' && MOMENT_ID_PATTERN.test(id) ? id : undefined
  } catch {
    return undefined
  }
}

export function clearPendingNewMomentId(id?: string): void {
  const store = storage()
  if (!store) return
  try {
    if (id !== undefined && store.getItem(pendingNewMomentKey) !== id) return
    store.removeItem(pendingNewMomentKey)
  } catch {
    // Best-effort cleanup only.
  }
}
