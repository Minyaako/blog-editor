import type { BlogContentPath, BlogRepositoryReader } from '../../../content/blog-repository-client'
import { COPY } from '../../../app/copy'
import {
  createDefaultEditorDocument,
  editorDraftKey,
  parseLoadedEditorDocument,
  type LoadedEditorDocument,
} from './editor-save'
import {
  loadArticleDraft,
  loadArticleDraftIndex,
  saveArticleDraft,
  type StoredArticleDraft,
} from './editor-drafts'
import type { EditorDocument } from './editor-state'

void COPY

export type ArticleBootstrapState =
  | { kind: 'ready'; remote: LoadedEditorDocument; document: EditorDocument; draft?: StoredArticleDraft; restored: boolean }
  | { kind: 'diverged'; remote: LoadedEditorDocument; draft: StoredArticleDraft }
  | { kind: 'offline'; document: EditorDocument; draft: StoredArticleDraft; expectedParent: null }
  | { kind: 'unavailable'; error: unknown }

interface RemoteArticle {
  readonly remote: LoadedEditorDocument
  readonly source: string | null
}

function defaultDraft(originKey: string, document: EditorDocument, savedAt: Date): StoredArticleDraft {
  return {
    version: 2,
    originKey,
    document,
    expectedParent: null,
    baselineSource: null,
    savedAt: savedAt.toISOString(),
    ui: {
      view: { viewport: 'wide', current: 'compose', splitFallback: 'compose', resumeSplit: false },
      selection: { start: 0, end: 0, direction: 'none' },
      bodyScrollTop: 0,
      openGroups: [],
    },
  }
}

async function loadRemoteArticle(
  requestedPath: string | null,
  reader: BlogRepositoryReader,
  defaultDocument: EditorDocument | undefined,
): Promise<RemoteArticle> {
  if (requestedPath === null) {
    const [headResult] = await Promise.allSettled([reader.getBranchHead()])
    if (headResult.status === 'rejected') throw headResult.reason
    return {
      remote: { document: defaultDocument as EditorDocument, head: headResult.value, draftKey: editorDraftKey(null) },
      source: null,
    }
  }

  const [headResult] = await Promise.allSettled([reader.getBranchHead()])
  if (headResult.status === 'rejected') throw headResult.reason
  const [sourceResult] = await Promise.allSettled([
    reader.readText(requestedPath as BlogContentPath, headResult.value),
  ])
  if (sourceResult.status === 'rejected') throw sourceResult.reason
  return {
    remote: parseLoadedEditorDocument(requestedPath, sourceResult.value, headResult.value),
    source: sourceResult.value,
  }
}

export function bootstrapArticleEditor(
  requestedPath: string | null,
  reader: BlogRepositoryReader,
  now = new Date(),
): { initial: Promise<ArticleBootstrapState>; retry(): Promise<ArticleBootstrapState> } {
  const originKey = editorDraftKey(requestedPath)
  let retainedDraft = loadArticleDraft(originKey)
  void loadArticleDraftIndex()
  const newDocument = requestedPath === null ? createDefaultEditorDocument(now) : undefined

  const validateRemote = async (): Promise<ArticleBootstrapState> => {
    let remoteArticle: RemoteArticle
    try {
      remoteArticle = await loadRemoteArticle(requestedPath, reader, newDocument)
    } catch (error) {
      if (!retainedDraft && newDocument) {
        retainedDraft = defaultDraft(originKey, newDocument, now)
        saveArticleDraft(retainedDraft)
      }
      if (retainedDraft) {
        if (retainedDraft.expectedParent !== null) {
          retainedDraft = { ...retainedDraft, expectedParent: null }
          saveArticleDraft(retainedDraft)
        }
        return { kind: 'offline', document: retainedDraft.document, draft: retainedDraft, expectedParent: null }
      }
      return { kind: 'unavailable', error }
    }

    const { remote, source } = remoteArticle
    if (!retainedDraft) return { kind: 'ready', remote, document: remote.document, restored: false }

    if (requestedPath === null || retainedDraft.expectedParent === remote.head) {
      if (requestedPath === null && retainedDraft.expectedParent !== remote.head) {
        retainedDraft = { ...retainedDraft, expectedParent: remote.head }
        saveArticleDraft(retainedDraft)
      }
      return { kind: 'ready', remote, document: retainedDraft.document, draft: retainedDraft, restored: true }
    }

    if (retainedDraft.baselineSource !== null && retainedDraft.baselineSource === source) {
      retainedDraft = { ...retainedDraft, expectedParent: remote.head, baselineSource: source }
      saveArticleDraft(retainedDraft)
      return { kind: 'ready', remote, document: retainedDraft.document, draft: retainedDraft, restored: true }
    }

    return { kind: 'diverged', remote, draft: retainedDraft }
  }

  return { initial: validateRemote(), retry: validateRemote }
}
