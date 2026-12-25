import { stringify as stringifyYaml } from 'yaml'
import { COPY } from '../../../app/copy'
import type {
  BlogContentPath,
  BlogRepositoryReader,
  BlogRepositoryWriter,
} from '../../../content/blog-repository-client'
import { parseFrontmatterDocument } from '../../../content/frontmatter'
import { DOMAIN_KEYS, type DomainKey } from '../../../contracts/taxonomy'
import { BranchMovedError } from '../../../github/git-data-client'
import { clearDraft, loadDraft } from './editor-drafts'
import type { EditorDocument } from './editor-state'
import { cloneDocument } from './editor-state'
import { validateEditorDocument } from './editor-validation'

void COPY

const ARTICLE_PATH_PATTERN = /^src\/content\/posts\/(academic|engineering|life|games)\/([a-z0-9]+(?:-[a-z0-9]+)*)\.mdx$/
const DRAFT_SCOPE = 'example-owner/example-blog:editor-preview:'

export class EditorLoadError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'EditorLoadError'
    this.code = code
  }
}

export class EditorSaveError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'EditorSaveError'
    this.code = code
  }
}

export class EditorSaveConflictError extends EditorSaveError {
  constructor() {
    super('EDITOR_SAVE_CONFLICT', 'editor-preview moved while saving the article.')
    this.name = 'EditorSaveConflictError'
  }
}

export interface LoadedEditorDocument {
  document: EditorDocument
  head: string
  draftKey: string
  baselineSource?: string | null
  originalPath?: BlogContentPath
}

export interface EditorSaveSession {
  repository: BlogRepositoryWriter
  validatedTagIds: Iterable<string | { readonly id: string }>
  validatedMediaIds: Iterable<string | { readonly id: string }>
  loadedHead: string | null
  draftKey: string
  originalPath?: BlogContentPath
}

export type DraftDecision = 'restore' | 'discard'
export type EditorSaveIntent = 'draft' | 'preview'

function collectionFor(domain: DomainKey): string {
  return `posts_${domain}`
}

export function createDefaultEditorDocument(now: Date): EditorDocument {
  const stableId = 'new-article'
  const domain = 'games'
  return {
    path: `src/content/posts/${domain}/${stableId}.mdx`,
    collection: collectionFor(domain),
    frontmatter: {
      id: stableId,
      title: COPY.articleEditor.newTitle,
      description: COPY.articleEditor.newSummary,
      domain,
      subcategory: 'reviews',
      tags: [],
      collections: [],
      authors: [__BLOG_AUTHOR__],
      publishedAt: now.toISOString().slice(0, 10),
      draft: true,
      featured: false,
      lang: 'zh-CN',
      translationKey: stableId,
      license: 'CC-BY-4.0',
      contentWarning: { type: 'none', message: '', scope: 'none' },
    },
    body: COPY.articleEditor.newBody,
  }
}

function articleIdentity(path: string): { path: BlogContentPath; domain: DomainKey; stableId: string } {
  const match = ARTICLE_PATH_PATTERN.exec(path)
  if (!match) throw new EditorLoadError('EDITOR_ARTICLE_PATH_INVALID', `Article path is not allowlisted: ${path}`)
  return { path: path as BlogContentPath, domain: match[1] as DomainKey, stableId: match[2] }
}

export async function loadEditorDocument(
  requestedPath: string | null,
  reader: BlogRepositoryReader,
  now = new Date(),
): Promise<LoadedEditorDocument> {
  if (requestedPath === null) {
    const head = await reader.getBranchHead()
    return {
      document: createDefaultEditorDocument(now),
      head,
      draftKey: `${DRAFT_SCOPE}new-article`,
      baselineSource: null,
    }
  }

  // Validate before touching the repository. Invalid query parameters must not
  // become an oracle for arbitrary repository paths.
  const identity = articleIdentity(requestedPath)
  const head = await reader.getBranchHead()
  const source = await reader.readText(identity.path, head)
  return parseLoadedEditorDocument(identity.path, source, head)
}

export function parseLoadedEditorDocument(path: string, source: string, head: string): LoadedEditorDocument {
  const identity = articleIdentity(path)
  const parsed = parseFrontmatterDocument(source)
  return {
    head,
    draftKey: editorDraftKey(identity.path),
    baselineSource: source,
    originalPath: identity.path,
    document: {
      path: identity.path,
      collection: collectionFor(identity.domain),
      frontmatter: parsed.data,
      body: parsed.body,
    },
  }
}

export function editorDraftKey(path: string | null): string {
  if (path === null) return `${DRAFT_SCOPE}new-article`
  articleIdentity(path)
  return `${DRAFT_SCOPE}${path}`
}

function sameDocument(left: EditorDocument, right: EditorDocument): boolean {
  return left.path === right.path
    && left.collection === right.collection
    && serializeEditorDocument(left) === serializeEditorDocument(right)
}

export function findDivergentDraft(
  remote: EditorDocument,
  draftKey = editorDraftKey(remote.path),
  options: { allowPathChange?: boolean } = {},
): EditorDocument | undefined {
  const draft = loadDraft(draftKey)
  if (!draft || (!options.allowPathChange && draft.path !== remote.path) || sameDocument(remote, draft)) return undefined
  return draft
}

export function applyDraftDecision(
  remote: EditorDocument,
  draft: EditorDocument,
  decision: DraftDecision,
  options: { allowPathChange?: boolean; draftKey?: string } = {},
): EditorDocument {
  if (!options.allowPathChange && remote.path !== draft.path) {
    throw new EditorLoadError('EDITOR_DRAFT_PATH_MISMATCH', 'Draft path does not match the repository document.')
  }
  if (decision === 'discard') {
    clearDraft(options.draftKey ?? editorDraftKey(remote.path))
    return cloneDocument(remote)
  }
  return cloneDocument(draft)
}

export function serializeEditorDocument(document: EditorDocument): string {
  articleIdentity(document.path)
  const yaml = stringifyYaml(document.frontmatter, { lineWidth: 0 })
  return `---\n${yaml}---\n${document.body}`
}

export function documentForSaveIntent(document: EditorDocument, intent: EditorSaveIntent): EditorDocument {
  const next = cloneDocument(document)
  next.frontmatter.draft = intent === 'draft'
  return next
}

async function assertUniqueArticleId(
  reader: BlogRepositoryReader,
  stableId: string,
  ref: string,
  originalPath?: BlogContentPath,
): Promise<void> {
  await Promise.all(DOMAIN_KEYS.map(async domain => {
    const path = `src/content/posts/${domain}/${stableId}.mdx` as const
    if (path === originalPath) return
    try {
      await reader.readText(path, ref)
    } catch (error) {
      if ((error as { status?: unknown } | null)?.status === 404) return
      throw error
    }
    throw new EditorSaveError('EDITOR_ARTICLE_ID_DUPLICATE', COPY.articleEditor.duplicateId)
  }))
}

async function assertPathRemoved(reader: BlogRepositoryReader, path: BlogContentPath, ref: string): Promise<void> {
  try {
    await reader.readText(path, ref)
    throw new EditorSaveError('EDITOR_SAVE_CONFIRMATION_FAILED', 'The previous article path still exists after the move.')
  } catch (error) {
    if (error instanceof EditorSaveError) throw error
    if ((error as { status?: unknown } | null)?.status !== 404) throw error
  }
}

export async function saveEditorDocument(
  document: EditorDocument,
  session: EditorSaveSession,
): Promise<{ commit: string }> {
  const identity = articleIdentity(document.path)
  if (!session || !session.repository || session.validatedTagIds === undefined || session.validatedMediaIds === undefined
    || typeof session.draftKey !== 'string' || session.draftKey.length === 0) {
    throw new EditorSaveError('EDITOR_SAVE_VALIDATED_IDS_REQUIRED', 'Validated tag and media ID sets are required before saving.')
  }
  if (typeof session.loadedHead !== 'string' || session.loadedHead.trim().length === 0) {
    throw new EditorSaveError('EDITOR_SAVE_REMOTE_VALIDATION_REQUIRED', COPY.articleEditor.remoteValidationRequired)
  }
  const originalIdentity = session.originalPath === undefined ? undefined : articleIdentity(session.originalPath)
  const moved = originalIdentity !== undefined && identity.path !== originalIdentity.path
  if (moved && identity.stableId !== originalIdentity.stableId) {
    throw new EditorSaveError('EDITOR_ARTICLE_IDENTITY_LOCKED', 'Existing article stable IDs cannot be renamed in the editor.')
  }
  const validation = validateEditorDocument(document, {
    tagIds: session.validatedTagIds,
    mediaIds: session.validatedMediaIds,
  })
  if (!validation.ok) {
    throw new EditorSaveError('EDITOR_SAVE_VALIDATION_FAILED', validation.issues[0]?.message ?? 'Article validation failed.')
  }

  const currentHead = await session.repository.reader.getBranchHead()
  if (currentHead !== session.loadedHead) throw new EditorSaveConflictError()

  await assertUniqueArticleId(session.repository.reader, identity.stableId, currentHead, session.originalPath)

  const content = serializeEditorDocument(document)
  let result: { commit: string }
  try {
    result = await session.repository.commitChanges({
      expectedParent: session.loadedHead,
      message: moved
        ? `content: move ${String(document.frontmatter.title)} to ${identity.domain} and save on preview`
        : `content: save ${String(document.frontmatter.title)} on preview`,
      changes: [
        { kind: 'write', path: document.path as BlogContentPath, content },
        ...(moved ? [{ kind: 'delete' as const, path: originalIdentity.path }] : []),
      ],
    })
  } catch (error) {
    if (error instanceof BranchMovedError) throw new EditorSaveConflictError()
    throw error
  }

  const confirmed = await session.repository.reader.readText(document.path as BlogContentPath, result.commit)
  if (confirmed !== content) {
    throw new EditorSaveError('EDITOR_SAVE_CONFIRMATION_FAILED', 'Committed article text did not exactly match the requested document.')
  }
  if (moved) await assertPathRemoved(session.repository.reader, originalIdentity.path, result.commit)
  clearDraft(session.draftKey)
  return result
}
