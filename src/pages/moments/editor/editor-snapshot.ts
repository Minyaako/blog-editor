import type { MomentContentPath, MomentRecord } from '../../../contracts/moment'
import { COPY } from '../../../app/copy'
import { momentPathFor, normalizeMoment } from '../../../contracts/moment'
import { ContractValidationError } from '../../../contracts/error'
import { acceptResourceCommit, type ResourceCommit } from '../../../editor-resources/contracts'
import { reduceEditorView, type EditorViewAction, type ResponsiveEditorViewState } from '../../../editor-workbench/view-state'
import type { EditorTextSelection } from '../../articles/editor/editor-toolbar'
import {
  composeLocalDateTimeFraction,
  composePublishedAt,
  momentFormIssues,
  momentRemoteValidationIssue,
  type MomentFormIssue,
} from './editor-state'

void COPY

export interface MomentGalleryDraftItem {
  readonly media: string
  readonly alt: string
  readonly caption: string
}

export interface MomentEditorSnapshot {
  readonly path: MomentContentPath
  readonly expectedParent: string | null
  readonly persisted: boolean
  readonly fields: {
    readonly id: string
    readonly title: string
    readonly publishedAtLocal: string
    readonly publishedAtFraction: string
    readonly publishedAtZone: string
    readonly tags: readonly string[]
    readonly pinned: boolean
    readonly contentWarning: string
    readonly body: string
    readonly trackId?: string
    readonly gallery: readonly MomentGalleryDraftItem[]
  }
  readonly ui: {
    readonly view: ResponsiveEditorViewState
    readonly selection: EditorTextSelection
    readonly bodyScrollTop: number
    readonly openAttachments: readonly ('track' | 'gallery')[]
  }
}

export type MomentGalleryDraftAction =
  | { readonly type: 'add'; readonly item: MomentGalleryDraftItem }
  | { readonly type: 'update'; readonly index: number; readonly patch: Partial<Pick<MomentGalleryDraftItem, 'alt' | 'caption'>> }
  | { readonly type: 'move'; readonly from: number; readonly to: number }
  | { readonly type: 'remove'; readonly index: number }

type MomentStringField = 'title' | 'publishedAtLocal' | 'publishedAtFraction' | 'publishedAtZone' | 'contentWarning' | 'body'

export type MomentEditorAction =
  | { readonly type: 'field'; readonly field: MomentStringField; readonly value: string }
  | { readonly type: 'field'; readonly field: 'pinned'; readonly value: boolean }
  | { readonly type: 'tags'; readonly tags: readonly string[] }
  | { readonly type: 'track'; readonly trackId?: string }
  | { readonly type: 'gallery'; readonly action: MomentGalleryDraftAction }
  | { readonly type: 'view'; readonly action: EditorViewAction }
  | { readonly type: 'selection'; readonly selection: EditorTextSelection }
  | { readonly type: 'scroll'; readonly bodyScrollTop: number }
  | { readonly type: 'attachments'; readonly openAttachments: readonly ('track' | 'gallery')[] }
  | { readonly type: 'resource-commit'; readonly receipt: ResourceCommit<unknown> }
  | { readonly type: 'remote-validated'; readonly expectedParent: string }

export interface MomentSnapshotRecordResult {
  readonly record: MomentRecord | undefined
  readonly issues: readonly MomentFormIssue[]
}

function cloneGalleryItem(item: MomentGalleryDraftItem): MomentGalleryDraftItem {
  return { media: item.media, alt: item.alt, caption: item.caption }
}

export function cloneMomentEditorSnapshot(snapshot: MomentEditorSnapshot): MomentEditorSnapshot {
  return {
    path: snapshot.path,
    expectedParent: snapshot.expectedParent,
    persisted: snapshot.persisted,
    fields: {
      id: snapshot.fields.id,
      title: snapshot.fields.title,
      publishedAtLocal: snapshot.fields.publishedAtLocal,
      publishedAtFraction: snapshot.fields.publishedAtFraction,
      publishedAtZone: snapshot.fields.publishedAtZone,
      tags: [...snapshot.fields.tags],
      pinned: snapshot.fields.pinned,
      contentWarning: snapshot.fields.contentWarning,
      body: snapshot.fields.body,
      ...(snapshot.fields.trackId !== undefined ? { trackId: snapshot.fields.trackId } : {}),
      gallery: snapshot.fields.gallery.map(cloneGalleryItem),
    },
    ui: {
      view: { ...snapshot.ui.view },
      selection: { ...snapshot.ui.selection },
      bodyScrollTop: snapshot.ui.bodyScrollTop,
      openAttachments: [...snapshot.ui.openAttachments],
    },
  }
}

function validIndex(index: number, length: number): boolean {
  return Number.isInteger(index) && index >= 0 && index < length
}

function reduceGallery(
  gallery: readonly MomentGalleryDraftItem[],
  action: MomentGalleryDraftAction,
): MomentGalleryDraftItem[] {
  const next = gallery.map(cloneGalleryItem)
  if (action.type === 'add') return [...next, cloneGalleryItem(action.item)]
  if (action.type === 'update') {
    if (!validIndex(action.index, next.length)) return next
    next[action.index] = { ...next[action.index], ...action.patch }
    return next
  }
  if (action.type === 'move') {
    if (!validIndex(action.from, next.length) || !validIndex(action.to, next.length) || action.from === action.to) return next
    const [item] = next.splice(action.from, 1)
    next.splice(action.to, 0, item)
    return next
  }
  if (validIndex(action.index, next.length)) next.splice(action.index, 1)
  return next
}

function remoteValidationError(): Error & MomentFormIssue {
  const validationIssue = momentRemoteValidationIssue()
  return Object.assign(new Error(validationIssue.message), validationIssue)
}

function requireFreshParent(expectedParent: string): void {
  if (expectedParent.trim() === '') throw remoteValidationError()
}

export function reduceMomentEditorSnapshot(
  snapshot: MomentEditorSnapshot,
  action: MomentEditorAction,
): MomentEditorSnapshot {
  const next = cloneMomentEditorSnapshot(snapshot)
  switch (action.type) {
    case 'field':
      if ((action as { readonly field: string }).field === 'id') {
        throw new TypeError('Moment identity cannot be edited independently of its path.')
      }
      return { ...next, fields: { ...next.fields, [action.field]: action.value } }
    case 'tags':
      return { ...next, fields: { ...next.fields, tags: [...action.tags] } }
    case 'track': {
      const fields = { ...next.fields }
      if (action.trackId === undefined) delete fields.trackId
      else fields.trackId = action.trackId
      return { ...next, fields }
    }
    case 'gallery':
      return { ...next, fields: { ...next.fields, gallery: reduceGallery(next.fields.gallery, action.action) } }
    case 'view':
      return { ...next, ui: { ...next.ui, view: reduceEditorView(next.ui.view, action.action) } }
    case 'selection':
      return { ...next, ui: { ...next.ui, selection: { ...action.selection } } }
    case 'scroll':
      return { ...next, ui: { ...next.ui, bodyScrollTop: action.bodyScrollTop } }
    case 'attachments':
      return { ...next, ui: { ...next.ui, openAttachments: [...action.openAttachments] } }
    case 'resource-commit': {
      if (next.expectedParent === null) throw remoteValidationError()
      const accepted = acceptResourceCommit(next.expectedParent, action.receipt)
      return { ...next, expectedParent: accepted.expectedParent }
    }
    case 'remote-validated':
      requireFreshParent(action.expectedParent)
      return { ...next, expectedParent: action.expectedParent }
  }
}

function galleryIssues(gallery: readonly MomentGalleryDraftItem[]): MomentFormIssue[] {
  const issues: MomentFormIssue[] = []
  for (const [index, item] of gallery.entries()) {
    if (item.media.trim() === '') {
      issues.push({ code: 'MOMENT_IMAGE_MEDIA_EMPTY', path: `images[${index}].media`, message: 'Moment gallery image media must be a non-empty string.' })
    }
    if (item.alt.trim() === '') {
      issues.push({ code: 'MOMENT_IMAGE_ALT_EMPTY', path: `images[${index}].alt`, message: 'Moment gallery image alt must be a non-empty string.' })
    }
    if (item.caption !== '' && item.caption.trim() === '') {
      issues.push({ code: 'MOMENT_IMAGE_CAPTION_EMPTY', path: `images[${index}].caption`, message: 'Moment gallery image caption must be a non-empty string when provided.' })
    }
  }
  return issues
}

function contractIssue(error: unknown): MomentFormIssue {
  if (error instanceof ContractValidationError) {
    const { code, path, message } = error
    return { code, path, message }
  }
  return { code: 'MOMENT_PUBLISHED_AT_INVALID', path: 'publishedAt', message: COPY.momentEditor.validationMessages.publishedAtInvalid }
}

export function momentRecordFromSnapshot(
  snapshot: MomentEditorSnapshot,
  registeredTagIds: ReadonlySet<string>,
): MomentSnapshotRecordResult {
  const issues: MomentFormIssue[] = []
  let publishedAt = `${snapshot.fields.publishedAtLocal}${snapshot.fields.publishedAtZone}`
  try {
    publishedAt = composePublishedAt(
      composeLocalDateTimeFraction(snapshot.fields.publishedAtLocal, snapshot.fields.publishedAtFraction),
      snapshot.fields.publishedAtZone,
    )
  } catch (error) {
    issues.push(contractIssue(error))
  }

  const candidate: MomentRecord = {
    id: snapshot.fields.id,
    title: snapshot.fields.title,
    publishedAt,
    tags: [...snapshot.fields.tags],
    pinned: snapshot.fields.pinned,
    contentWarning: snapshot.fields.contentWarning,
    images: snapshot.fields.gallery.map((item) => ({
      media: item.media,
      alt: item.alt,
      ...(item.caption !== '' ? { caption: item.caption } : {}),
    })),
    ...(snapshot.fields.trackId !== undefined ? { track: snapshot.fields.trackId } : {}),
    body: snapshot.fields.body,
  }

  try {
    if (momentPathFor(snapshot.fields.id) !== snapshot.path) {
      issues.push({
        code: 'MOMENT_PATH_MISMATCH',
        path: snapshot.path,
        message: 'Moment filename must match its id.',
      })
    }
  } catch (error) {
    issues.push(contractIssue(error))
  }
  if (snapshot.fields.trackId !== undefined && snapshot.fields.trackId.trim() === '') {
    issues.push({
      code: 'MOMENT_TRACK_INVALID',
      path: 'track',
      message: 'Moment track must be a non-empty string when provided.',
    })
  }
  issues.push(...momentFormIssues(candidate, registeredTagIds), ...galleryIssues(snapshot.fields.gallery))

  let record: MomentRecord | undefined
  try {
    record = normalizeMoment(candidate)
  } catch (error) {
    issues.push(contractIssue(error))
  }
  const uniqueIssues = issues.filter((candidateIssue, index) => issues.findIndex((existing) => (
    existing.code === candidateIssue.code && existing.path === candidateIssue.path
  )) === index)
  return uniqueIssues.length === 0 ? { record, issues: [] } : { record: undefined, issues: uniqueIssues }
}
