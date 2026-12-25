import { COPY } from '../../../app/copy'
import type { ResponsiveEditorViewState } from '../../../editor-workbench/view-state'
import type { EditorTextSelection } from './editor-toolbar'
import type { EditorDocument } from './editor-state'

void COPY

const DRAFT_PREFIX = 'minyako-editor.draft:'
const ARTICLE_PATH_PATTERN = /^src\/content\/posts\/(academic|engineering|life|games)\/([a-z0-9]+(?:-[a-z0-9]+)*)\.mdx$/
const ARTICLE_DRAFT_ORIGIN_PREFIX = 'example-owner/example-blog:editor-preview:'
const NEW_ARTICLE_ORIGIN_SUFFIX = ':new-article'

export const ARTICLE_DRAFT_INDEX_KEY = 'minyako-editor.draft-index:v2'

export interface StoredArticleDraft {
  readonly version: 2
  readonly originKey: string
  readonly document: EditorDocument
  readonly expectedParent: string | null
  readonly baselineSource: string | null
  readonly savedAt: string
  readonly ui: {
    readonly view: ResponsiveEditorViewState
    readonly selection: EditorTextSelection
    readonly bodyScrollTop: number
    readonly openGroups: readonly string[]
  }
}

export interface ArticleDraftIndexEntry {
  readonly originKey: string
  readonly documentPath: string
  readonly title: string
  readonly savedAt: string
}

export interface SaveArticleDraftOptions {
  readonly expectedParent?: string | null
  readonly baselineSource?: string | null
  readonly savedAt?: Date | string
  readonly ui?: StoredArticleDraft['ui']
}

interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export function draftStorageKey(key: string): string {
  return `${DRAFT_PREFIX}${key}`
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

function isDocument(value: unknown): value is EditorDocument {
  if (!isRecord(value)) return false
  return typeof value.path === 'string'
    && typeof value.collection === 'string'
    && typeof value.body === 'string'
    && isRecord(value.frontmatter)
}

function isSensitiveKey(key: string): boolean {
  const words = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^a-zA-Z0-9]+/).filter(Boolean).map((word) => word.toLowerCase())
  if (words.some((word) => word === 'token' || word === 'session' || /^oauth\d*$/.test(word)
    || word === 'authorization' || word === 'credential' || word === 'credentials'
    || word === 'cookie' || word === 'csrf' || word === 'secret' || word === 'password')) return true
  const normalized = words.join('')
  return normalized === 'apikey' || normalized === 'privatekey' || normalized === 'accesskey'
}

function cloneValueWithoutSensitiveKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => cloneValueWithoutSensitiveKeys(item))
  if (!isRecord(value)) return value
  const output: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    if (!isSensitiveKey(key)) output[key] = cloneValueWithoutSensitiveKeys(item)
  }
  return output
}

function hasSensitiveKeys(value: unknown): boolean {
  if (Array.isArray(value)) return value.some((item) => hasSensitiveKeys(item))
  if (!isRecord(value)) return false
  return Object.entries(value).some(([key, item]) => isSensitiveKey(key) || hasSensitiveKeys(item))
}

function cloneDocumentForStorage(document: EditorDocument): EditorDocument {
  return {
    path: document.path,
    collection: document.collection,
    frontmatter: cloneValueWithoutSensitiveKeys(document.frontmatter) as Record<string, unknown>,
    body: document.body,
  }
}

function cloneDocument(document: EditorDocument): EditorDocument {
  return {
    path: document.path,
    collection: document.collection,
    frontmatter: cloneValueWithoutSensitiveKeys(document.frontmatter) as Record<string, unknown>,
    body: document.body,
  }
}

function defaultUi(): StoredArticleDraft['ui'] {
  return {
    view: { viewport: 'wide', current: 'compose', splitFallback: 'compose', resumeSplit: false },
    selection: { start: 0, end: 0, direction: 'none' },
    bodyScrollTop: 0,
    openGroups: [],
  }
}

function isView(value: unknown): value is ResponsiveEditorViewState {
  if (!isRecord(value)) return false
  return (value.viewport === 'wide' || value.viewport === 'narrow')
    && (value.current === 'compose' || value.current === 'metadata' || value.current === 'preview' || value.current === 'split')
    && (value.splitFallback === 'compose' || value.splitFallback === 'preview')
    && typeof value.resumeSplit === 'boolean'
}

function isSelection(value: unknown): value is EditorTextSelection {
  if (!isRecord(value)) return false
  return Number.isFinite(value.start)
    && Number.isFinite(value.end)
    && (value.direction === undefined || value.direction === 'forward' || value.direction === 'backward' || value.direction === 'none')
}

function isUi(value: unknown): value is StoredArticleDraft['ui'] {
  if (!isRecord(value)) return false
  return isView(value.view)
    && isSelection(value.selection)
    && Number.isFinite(value.bodyScrollTop)
    && Array.isArray(value.openGroups)
    && value.openGroups.every((group) => typeof group === 'string')
}

function isAllowedDocumentPath(originKey: string, path: string): boolean {
  if (!ARTICLE_PATH_PATTERN.test(path)) return false
  if (!originKey.startsWith(ARTICLE_DRAFT_ORIGIN_PREFIX)) return true
  if (originKey.endsWith(NEW_ARTICLE_ORIGIN_SUFFIX)) return true
  return originKey.slice(ARTICLE_DRAFT_ORIGIN_PREFIX.length) === path
}

function isStoredDraft(value: unknown): value is StoredArticleDraft {
  if (!isRecord(value) || value.version !== 2 || typeof value.originKey !== 'string' || value.originKey.length === 0
    || !isDocument(value.document) || !isAllowedDocumentPath(value.originKey, value.document.path)
    || (value.expectedParent !== null && (typeof value.expectedParent !== 'string' || value.expectedParent.length === 0))
    || (value.baselineSource !== null && typeof value.baselineSource !== 'string')
    || typeof value.savedAt !== 'string' || value.savedAt.length === 0 || !isUi(value.ui)) return false
  return !hasSensitiveKeys(value)
}

function cloneStoredDraft(draft: StoredArticleDraft): StoredArticleDraft {
  return {
    version: 2,
    originKey: draft.originKey,
    document: cloneDocument(draft.document),
    expectedParent: draft.expectedParent,
    baselineSource: draft.baselineSource,
    savedAt: draft.savedAt,
    ui: {
      view: { ...draft.ui.view },
      selection: { ...draft.ui.selection },
      bodyScrollTop: draft.ui.bodyScrollTop,
      openGroups: [...draft.ui.openGroups],
    },
  }
}

function migrateLegacyDraft(originKey: string, value: unknown): StoredArticleDraft | undefined {
  if (!isDocument(value) || !isAllowedDocumentPath(originKey, value.path) || hasSensitiveKeys(value)) return undefined
  return {
    version: 2,
    originKey,
    document: cloneDocument(value),
    expectedParent: null,
    baselineSource: null,
    savedAt: new Date(0).toISOString(),
    ui: defaultUi(),
  }
}

function indexEntry(draft: StoredArticleDraft): ArticleDraftIndexEntry | undefined {
  if (!ARTICLE_PATH_PATTERN.test(draft.document.path)) return undefined
  return {
    originKey: draft.originKey,
    documentPath: draft.document.path,
    title: typeof draft.document.frontmatter.title === 'string' ? draft.document.frontmatter.title : '',
    savedAt: draft.savedAt,
  }
}

function parseIndex(source: string | null): ArticleDraftIndexEntry[] {
  if (!source) return []
  try {
    const parsed: unknown = JSON.parse(source)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((entry): entry is ArticleDraftIndexEntry => isRecord(entry)
      && typeof entry.originKey === 'string' && entry.originKey.length > 0
      && typeof entry.documentPath === 'string' && ARTICLE_PATH_PATTERN.test(entry.documentPath)
      && typeof entry.title === 'string'
      && typeof entry.savedAt === 'string' && entry.savedAt.length > 0)
  } catch {
    return []
  }
}

export function loadArticleDraftIndex(): readonly ArticleDraftIndexEntry[] {
  const store = storage()
  if (!store) return []
  try {
    return parseIndex(store.getItem(ARTICLE_DRAFT_INDEX_KEY)).map((entry) => ({ ...entry }))
  } catch {
    return []
  }
}

export function saveArticleDraft(draft: StoredArticleDraft): void {
  const sanitized = {
    ...draft,
    document: cloneDocumentForStorage(draft.document),
  }
  if (!isStoredDraft(sanitized)) return
  const store = storage()
  if (!store) return
  const persisted = cloneStoredDraft(sanitized)
  try {
    store.setItem(draftStorageKey(persisted.originKey), JSON.stringify(persisted))
  } catch {
    return
  }

  try {
    const entry = indexEntry(persisted)
    const index = loadArticleDraftIndex().filter((candidate) => candidate.originKey !== persisted.originKey)
    if (entry) index.push(entry)
    store.setItem(ARTICLE_DRAFT_INDEX_KEY, JSON.stringify(index))
  } catch {
    // The recovery payload is already durable. A later save can repair its index.
  }
}

export function loadArticleDraft(originKey: string): StoredArticleDraft | undefined {
  if (typeof originKey !== 'string' || originKey.length === 0) return undefined
  const store = storage()
  if (!store) return undefined
  try {
    const source = store.getItem(draftStorageKey(originKey))
    if (!source) return undefined
    const parsed: unknown = JSON.parse(source)
    if (isStoredDraft(parsed) && parsed.originKey === originKey) return cloneStoredDraft(parsed)
    return migrateLegacyDraft(originKey, parsed)
  } catch {
    return undefined
  }
}

export function clearArticleDraft(originKey: string): void {
  if (typeof originKey !== 'string' || originKey.length === 0) return
  const store = storage()
  if (!store) return
  try {
    store.removeItem(draftStorageKey(originKey))
  } catch {
    return
  }

  try {
    const index = loadArticleDraftIndex().filter((entry) => entry.originKey !== originKey)
    store.setItem(ARTICLE_DRAFT_INDEX_KEY, JSON.stringify(index))
  } catch {
    // The payload is gone even if a stale index entry cannot be removed.
  }
}

export function saveDraft(
  key: string,
  document: EditorDocument,
  options: SaveArticleDraftOptions = {},
): void {
  const savedAt = options.savedAt instanceof Date
    ? options.savedAt.toISOString()
    : options.savedAt ?? new Date().toISOString()
  saveArticleDraft({
    version: 2,
    originKey: key,
    document,
    expectedParent: options.expectedParent ?? null,
    baselineSource: options.baselineSource ?? null,
    savedAt,
    ui: options.ui ?? defaultUi(),
  })
}

export function loadDraft(key: string): EditorDocument | undefined {
  const draft = loadArticleDraft(key)
  return draft ? cloneDocument(draft.document) : undefined
}

export function clearDraft(key: string): void {
  clearArticleDraft(key)
}
