import type { LoadedMoment } from '../../../content/moment-repository'
import type { BlogRepositoryReader } from '../../../content/blog-repository-client'
import { COPY } from '../../../app/copy'
import {
  generateMomentId,
  MOMENT_ID_PATTERN,
  momentPathFor,
  parseMomentDocument,
  type MomentContentPath,
  type MomentRecord,
} from '../../../contracts/moment'
import {
  loadMomentDraft,
  loadPendingNewMomentId,
  saveMomentDraft,
  savePendingNewMomentId,
  type StoredMomentDraftV2,
} from './editor-drafts'
import { splitLocalDateTimeFraction, splitPublishedAt } from './editor-state'
import { cloneMomentEditorSnapshot, type MomentEditorSnapshot } from './editor-snapshot'

void COPY

export interface MomentBootstrapRepository {
  captureCreateBase(): Promise<string>
  load(path: MomentContentPath, ref?: string): Promise<LoadedMoment>
  readonly reader?: Pick<BlogRepositoryReader, 'readText'> & Partial<Pick<BlogRepositoryReader, 'listPaths'>>
}

export type MomentBootstrapState =
  | { readonly kind: 'ready'; readonly remote: LoadedMoment; readonly snapshot: MomentEditorSnapshot; readonly draft?: StoredMomentDraftV2; readonly restored: boolean; readonly reassignedId?: boolean }
  | { readonly kind: 'diverged'; readonly remote: LoadedMoment; readonly draft: StoredMomentDraftV2 }
  | { readonly kind: 'offline'; readonly snapshot: MomentEditorSnapshot; readonly draft: StoredMomentDraftV2; readonly expectedParent: null }
  | { readonly kind: 'unavailable'; readonly error: unknown }

export type MomentEditorBootstrapState = MomentBootstrapState

const momentPathPattern = /^src\/content\/moments\/(\d{8}-\d{6}-[a-f0-9]{8})\.mdx$/
const originPrefix = 'example-owner/example-blog:editor-preview:'

function defaultLocalValueFromId(id: string): string {
  return `${id.slice(0, 4)}-${id.slice(4, 6)}-${id.slice(6, 8)}T${id.slice(9, 11)}:${id.slice(11, 13)}:${id.slice(13, 15)}`
}

function defaultUi(): MomentEditorSnapshot['ui'] {
  return {
    view: { viewport: 'wide', current: 'compose', splitFallback: 'compose', resumeSplit: false },
    selection: { start: 0, end: 0, direction: 'none' },
    bodyScrollTop: 0,
    openAttachments: [],
  }
}

function snapshotFromRecord(loaded: LoadedMoment, persisted: boolean): MomentEditorSnapshot {
  const publishedAt = splitPublishedAt(loaded.record.publishedAt)
  const local = splitLocalDateTimeFraction(publishedAt.localValue)
  return {
    path: loaded.path,
    expectedParent: loaded.expectedParent,
    persisted,
    fields: {
      id: loaded.record.id,
      title: loaded.record.title ?? '',
      publishedAtLocal: local.localValue,
      publishedAtFraction: local.fractionDigits,
      publishedAtZone: publishedAt.zone,
      tags: [...loaded.record.tags],
      pinned: loaded.record.pinned,
      contentWarning: loaded.record.contentWarning ?? '',
      body: loaded.record.body,
      ...(loaded.record.track !== undefined ? { trackId: loaded.record.track } : {}),
      gallery: (loaded.record.images ?? []).map((item) => ({
        media: item.media,
        alt: item.alt,
        caption: item.caption ?? '',
      })),
    },
    ui: defaultUi(),
  }
}

function newSnapshot(id: string): MomentEditorSnapshot {
  return {
    path: momentPathFor(id),
    expectedParent: null,
    persisted: false,
    fields: {
      id,
      title: '',
      publishedAtLocal: defaultLocalValueFromId(id),
      publishedAtFraction: '',
      publishedAtZone: '+08:00',
      tags: [],
      pinned: false,
      contentWarning: '',
      body: '',
      gallery: [],
    },
    ui: defaultUi(),
  }
}

function rawRecord(snapshot: MomentEditorSnapshot): MomentRecord {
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

function createDraft(
  snapshot: MomentEditorSnapshot,
  baselineSource: string | null,
  savedAt: string,
): StoredMomentDraftV2 {
  return {
    version: 2,
    originKey: `${originPrefix}${snapshot.fields.id}`,
    snapshot: cloneMomentEditorSnapshot(snapshot),
    baselineSource,
    savedAt,
  }
}

function randomMomentBytes(): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(4))
}

function pathId(path: MomentContentPath): string {
  const match = momentPathPattern.exec(path)
  if (!match || !MOMENT_ID_PATTERN.test(match[1])) throw new TypeError('Moment path must be src/content/moments/{id}.mdx.')
  return match[1]
}

export function bootstrapMomentEditor(
  requestedPath: MomentContentPath | null,
  repository: MomentBootstrapRepository,
  now = new Date(),
  generatedBytes?: Uint8Array,
  currentDraft?: StoredMomentDraftV2,
): { readonly initial: Promise<MomentBootstrapState>; retry(): Promise<MomentBootstrapState> } {
  if (currentDraft && requestedPath !== null && currentDraft.snapshot.path !== requestedPath) {
    throw new TypeError('Current moment draft must match the requested path.')
  }
  const existingId = requestedPath === null ? undefined : pathId(requestedPath)
  const pendingId = requestedPath === null ? currentDraft?.snapshot.fields.id ?? loadPendingNewMomentId() : undefined
  const id = existingId ?? pendingId ?? generateMomentId(now, generatedBytes ?? randomMomentBytes())
  if (requestedPath === null && pendingId === undefined) savePendingNewMomentId(id)
  // In-memory edits remain authoritative even if browser storage is unavailable.
  let retainedDraft: StoredMomentDraftV2 | undefined = currentDraft
    ? createDraft(currentDraft.snapshot, currentDraft.baselineSource, currentDraft.savedAt)
    : loadMomentDraft(id)
  let initialNewSnapshot = requestedPath === null && !retainedDraft ? newSnapshot(id) : undefined
  let reassignedId = false
  const savedAt = now.toISOString()
  const persisted = requestedPath !== null
  if (retainedDraft && retainedDraft.snapshot.persisted !== persisted) {
    retainedDraft = createDraft(
      { ...cloneMomentEditorSnapshot(retainedDraft.snapshot), persisted },
      retainedDraft.baselineSource,
      retainedDraft.savedAt,
    )
    saveMomentDraft(retainedDraft)
  }

  const validateRemote = async (): Promise<MomentBootstrapState> => {
    let head: string
    let remote: LoadedMoment
    let remoteSource: string | null | undefined
    try {
      head = await repository.captureCreateBase()
      if (head.trim() === '') throw new TypeError('Captured moment parent must be a non-empty SHA.')
      if (requestedPath !== null) {
        if (repository.reader) {
          remoteSource = await repository.reader.readText(requestedPath, head)
          remote = {
            path: requestedPath,
            expectedParent: head,
            record: parseMomentDocument(requestedPath, remoteSource),
          }
        } else {
          remote = await repository.load(requestedPath, head)
          remoteSource = undefined
        }
        if (remote.path !== requestedPath || remote.expectedParent !== head) {
          throw new Error('Moment repository returned data from a different immutable parent.')
        }
      } else {
        let base = retainedDraft?.snapshot ?? initialNewSnapshot as MomentEditorSnapshot
        // A stale pending marker (or another tab's successful create) must not
        // strand a new draft behind an immutable, already-used identity.
        if (repository.reader?.listPaths) {
          const occupied = new Set(await repository.reader.listPaths('src/content/moments/', head))
          if (occupied.has(base.path)) {
            let freshId = base.fields.id
            for (let attempt = 0; attempt < 5 && occupied.has(momentPathFor(freshId)); attempt++) {
              freshId = generateMomentId(now, attempt === 0 && generatedBytes ? generatedBytes : randomMomentBytes())
            }
            if (occupied.has(momentPathFor(freshId))) throw new Error('Could not allocate an unused moment ID.')
            base = { ...cloneMomentEditorSnapshot(base), path: momentPathFor(freshId), persisted: false,
              fields: { ...base.fields, id: freshId } }
            if (retainedDraft) {
              retainedDraft = createDraft(base, null, retainedDraft.savedAt)
              saveMomentDraft(retainedDraft)
            } else initialNewSnapshot = base
            savePendingNewMomentId(freshId)
            reassignedId = true
          }
        }
        const validated = { ...cloneMomentEditorSnapshot(base), expectedParent: head, persisted: false }
        remote = { path: validated.path, expectedParent: head, record: rawRecord(validated) }
        remoteSource = null
      }
    } catch (error) {
      if (!retainedDraft && initialNewSnapshot) {
        retainedDraft = createDraft(initialNewSnapshot, null, savedAt)
        saveMomentDraft(retainedDraft)
      }
      if (retainedDraft) {
        if (retainedDraft.snapshot.expectedParent !== null) {
          retainedDraft = createDraft(
            { ...cloneMomentEditorSnapshot(retainedDraft.snapshot), expectedParent: null },
            retainedDraft.baselineSource,
            retainedDraft.savedAt,
          )
          saveMomentDraft(retainedDraft)
        }
        return {
          kind: 'offline',
          snapshot: cloneMomentEditorSnapshot(retainedDraft.snapshot),
          draft: retainedDraft,
          expectedParent: null,
        }
      }
      return { kind: 'unavailable', error }
    }

    if (requestedPath !== null && remoteSource === undefined) {
      if (retainedDraft) return { kind: 'diverged', remote, draft: retainedDraft }
      return { kind: 'unavailable', error: new Error(COPY.articleEditor.remoteValidationRequired) }
    }

    if (!retainedDraft) {
      const snapshot = requestedPath === null
        ? { ...cloneMomentEditorSnapshot(initialNewSnapshot as MomentEditorSnapshot), expectedParent: head }
        : snapshotFromRecord(remote, true)
      return { kind: 'ready', remote, snapshot, restored: false, reassignedId }
    }

    if (requestedPath === null || retainedDraft.snapshot.expectedParent === head) {
      if (requestedPath === null && retainedDraft.snapshot.expectedParent !== head) {
        retainedDraft = createDraft(
          { ...cloneMomentEditorSnapshot(retainedDraft.snapshot), expectedParent: head, persisted: false },
          retainedDraft.baselineSource,
          retainedDraft.savedAt,
        )
        saveMomentDraft(retainedDraft)
      }
      return {
        kind: 'ready',
        remote,
        snapshot: cloneMomentEditorSnapshot(retainedDraft.snapshot),
        draft: retainedDraft,
        restored: true,
        reassignedId,
      }
    }

    if (retainedDraft.baselineSource !== null && retainedDraft.baselineSource === remoteSource) {
      retainedDraft = createDraft(
        { ...cloneMomentEditorSnapshot(retainedDraft.snapshot), expectedParent: head },
        remoteSource,
        retainedDraft.savedAt,
      )
      saveMomentDraft(retainedDraft)
      return {
        kind: 'ready',
        remote,
        snapshot: cloneMomentEditorSnapshot(retainedDraft.snapshot),
        draft: retainedDraft,
        restored: true,
      }
    }

    return { kind: 'diverged', remote, draft: retainedDraft }
  }

  const initial = validateRemote()
  let validationQueue = initial.then(() => undefined, () => undefined)
  const retry = (): Promise<MomentBootstrapState> => {
    const result = validationQueue.then(validateRemote)
    validationQueue = result.then(() => undefined, () => undefined)
    return result
  }
  return { initial, retry }
}
