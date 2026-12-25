import { adminSessionReady, mountAdminPage } from '../../../app/bootstrap'
import { COPY, mappedErrorMessage } from '../../../app/copy'
import { renderMarkdownToolbar, handleMarkdownToolbarClick } from '../../../editor-resources/markdown-toolbar'
import { BlogRepositoryClient } from '../../../content/blog-repository-client'
import { OwnedArticleRepository } from '../../../content/article-repository'
import { OwnedMomentRepository } from '../../../content/moment-repository'
import { OwnedTagRepository } from '../../../content/tag-repository'
import type { TagRecord } from '../../../contracts/tag'
import { SUBCATEGORY_KEYS, type DomainKey } from '../../../contracts/taxonomy'
import { acceptResourceCommit, ResourceHeadMismatchError, type ResourceCommit } from '../../../editor-resources/contracts'
import { createEditorDrawerShell } from '../../../editor-resources/editor-drawer-shell'
import { createEditorResourceHost } from '../../../editor-resources/editor-resource-host'
import {
  createResponsiveEditorViewState,
  reduceEditorView,
  type EditorSemanticView,
  type ResponsiveEditorViewState,
} from '../../../editor-workbench/view-state'
import { applyTextareaTransaction, captureTextareaViewport, type TextareaViewportSnapshot } from '../../../editor-workbench/textarea-transaction'
import { GitDataClient } from '../../../github/git-data-client'
import type { EditorMediaRegistryEntry, HostedLockAsset } from '../../../media/contracts'
import { GitMediaBridge } from '../../../media/git-media-bridge'
import { HostedUploadClient } from '../../../media/hosted-upload-client'
import type { MediaResourceValue } from '../../../editor-resources/media-resource-card'
import { applyLinkCardCover, captureLinkCardCoverTarget, isLinkCardCoverUrl, LINK_CARD_COVER_CHANGED, LINK_CARD_COVER_HELP, LINK_CARD_COVER_UNAVAILABLE } from '../../../editor-resources/link-card-cover'
import { HostedMediaStore } from '../../../media/pending-hosted-media'
import { PrepareClient } from '../../../media/prepare-client'
import { readEditorMediaRegistry } from '../../../media/registry-reader'
import { isSafePublicHttpsUrl } from '../../../media/contracts'
import {
  articlePreviewUrl,
  mountCommitStatusCard,
  type CommitStatusCardHandle,
} from '../../../publishing/commit-status-card'
import { COMPARE_URL } from '../../../publishing/status-service'
import {
  bootstrapArticleEditor,
  type ArticleBootstrapState,
} from './editor-bootstrap'
import {
  clearArticleDraft,
  loadArticleDraft,
  saveDraft,
  type StoredArticleDraft,
} from './editor-drafts'
import { renderSafeMdxPreview } from './editor-preview'
import { installInlineSpoilers } from '../../../content/inline-spoiler-interaction'
import { presentEditorIssue } from './editor-issue-presentation'
import {
  EditorSaveConflictError,
  applyDraftDecision,
  createDefaultEditorDocument,
  documentForSaveIntent,
  editorDraftKey,
  saveEditorDocument,
  serializeEditorDocument,
  type EditorSaveIntent,
  type LoadedEditorDocument,
} from './editor-save'
import { createEditorState, cloneDocument, type EditorDocument, type EditorState } from './editor-state'
import {
  applyMarkdownInsertion,
  applyMediaFigureInsertion,
  type MarkdownSyntax,
} from './editor-toolbar'
import {
  collectEditorReferenceIds,
  validateEditorDocument,
} from './editor-validation'
import { watchPreview } from './pages-status'
import './editor-page.css'

const VIEWPORT_QUERY = window.matchMedia('(max-width: 960px)')

type EditorDomain = DomainKey
type SaveTrackPhase = 'idle' | 'submitting' | 'building' | 'preview' | 'failed' | 'conflict'
type RemoteMode = 'validating' | 'ready' | 'diverged' | 'offline' | 'unavailable'

interface CoverMetadata {
  media: string
  alt: string
  credit: string
  sourceUrl?: string
}

interface ResourceCache<T extends { readonly id: string }> {
  parent: string
  entries: Map<string, T>
}

interface WorkbenchController {
  applyInitialBootstrap(result: ArticleBootstrapState): Promise<void>
  destroy(persistDraft: boolean): void
}

const rootElement = document.querySelector<HTMLElement>('#nc-root')
if (!rootElement) throw new Error('Article workbench requires a #nc-root boundary')
const root: HTMLElement = rootElement

function pathFor(domain: string, stableId: string): string {
  return `src/content/posts/${domain}/${stableId.trim() || 'new-article'}.mdx`
}

function collectionFor(domain: string): string {
  return `posts_${domain}`
}

function stableStringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    : []
}

function parseStringList(value: string): string[] {
  return value.split(/[,\n]/).map(item => item.trim()).filter(Boolean)
}

function warningFrom(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function coverFrom(value: unknown): CoverMetadata | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const candidate = value as Record<string, unknown>
  const media = typeof candidate.media === 'string' ? candidate.media : ''
  const alt = typeof candidate.alt === 'string' ? candidate.alt : ''
  const credit = typeof candidate.credit === 'string' ? candidate.credit : ''
  const sourceUrl = typeof candidate.sourceUrl === 'string' ? candidate.sourceUrl : undefined
  if (!media && !alt && !credit && !sourceUrl) return undefined
  return { media, alt, credit, ...(sourceUrl ? { sourceUrl } : {}) }
}

function asDomain(value: unknown): EditorDomain {
  return value === 'academic' || value === 'engineering' || value === 'life' || value === 'games'
    ? value
    : 'games'
}

function setPressed(button: HTMLButtonElement, pressed: boolean): void {
  button.setAttribute('aria-pressed', String(pressed))
}

function setTabSelected(button: HTMLButtonElement, selected: boolean): void {
  button.setAttribute('aria-selected', String(selected))
  button.tabIndex = selected ? 0 : -1
}

function initialUi(draft?: StoredArticleDraft): StoredArticleDraft['ui'] {
  return draft?.ui ?? {
    view: createResponsiveEditorViewState(VIEWPORT_QUERY.matches ? 'narrow' : 'wide', VIEWPORT_QUERY.matches ? 'compose' : 'split'),
    selection: { start: 0, end: 0, direction: 'none' },
    bodyScrollTop: 0,
    openGroups: ['metadata'],
  }
}

function showLoading(): void {
  root.className = 'article-editor-workbench-root'
  root.setAttribute('aria-label', COPY.articleEditor.workbench)
  root.innerHTML = `
    <section class="article-editor-workbench article-editor-workbench--loading content-editor" data-editor-loading>
      <div class="article-editor-workbench__hero">
        <p class="eyebrow">${COPY.articleEditor.workbench}</p>
        <h2>${COPY.articleEditor.workbench}</h2>
        <p class="article-editor-workbench__status" role="status">${COPY.articleEditor.loading}</p>
      </div>
    </section>
  `
}

function showUnavailable(message: string): void {
  root.className = 'article-editor-workbench-root'
  root.setAttribute('aria-label', COPY.articleEditor.workbench)
  root.innerHTML = `
    <section class="article-editor-workbench content-editor" data-editor-unavailable>
      <div class="article-editor-workbench__hero">
        <p class="eyebrow">${COPY.articleEditor.workbench}</p>
        <h2>${COPY.articleEditor.workbench}</h2>
        <p class="article-editor-workbench__alert" role="alert"></p>
      </div>
      <a class="article-editor-workbench__back" href="/articles/">${COPY.articleEditor.back}</a>
    </section>
  `
  root.querySelector<HTMLElement>('[role="alert"]')!.textContent = message
}

function mountWorkbench(options: {
  document: EditorDocument
  draft?: StoredArticleDraft
  readonlyMode: boolean
  readyText: string
  client: BlogRepositoryClient
  permissionClient: GitDataClient
  tagsRepository: OwnedTagRepository
  bootstrap: ReturnType<typeof bootstrapArticleEditor>
  requestedPath: string | null
}): WorkbenchController {
  let state: EditorState = createEditorState(options.document)
  let draftKey = editorDraftKey(options.requestedPath)
  let originalPath = options.requestedPath as LoadedEditorDocument['originalPath']
  let remoteDocument: EditorDocument | null = null
  let baselineSource: string | null = options.draft?.baselineSource ?? null
  let sessionHead: string | null = null
  let divergentDraft: StoredArticleDraft | undefined
  let undoDocument: EditorDocument | null = null
  let remoteMode: RemoteMode = 'validating'
  let saving = false
  let hasSavedRemotely = false
  let dialogIntent: EditorSaveIntent = 'preview'
  let conflictBlocked = false
  let hasUnsavedChanges = options.draft !== undefined
  let hasLocalDraft = options.draft !== undefined
  let trackPhase: SaveTrackPhase = 'idle'
  let draftTimer: number | undefined
  let commitStatusCard: CommitStatusCardHandle | undefined
  let statusTracksPreview = false
  let destroyed = false
  let previewDirty = true
  let workbenchGeneration = 0
  let resourceGeneration = 0
  let bootstrapGeneration = 1
  let bootstrapBusy = true
  let tagCacheGeneration = 0
  let mediaCacheGeneration = 0
  let tagCache: ResourceCache<TagRecord> | null = null
  let mediaCache: ResourceCache<EditorMediaRegistryEntry> | null = null
  const acceptedTagIds = new Set<string>()
  const acceptedMedia = new Map<string, EditorMediaRegistryEntry>()
  let baselineTagIds = new Set<string>()
  let baselineMediaIds = new Set<string>()
  let pendingMediaViewport: TextareaViewportSnapshot | null = null
  let resourceDocumentViewport: TextareaViewportSnapshot | null = null
  let resourceIrreversible = false
  const lifecycleController = new AbortController()
  const animationFrames = new Set<number>()
  const restoredUi = initialUi(options.draft)
  let viewState: ResponsiveEditorViewState = reduceEditorView(restoredUi.view, {
    type: 'viewport',
    viewport: VIEWPORT_QUERY.matches ? 'narrow' : 'wide',
  })

  root.className = 'article-editor-workbench-root'
  root.setAttribute('aria-label', COPY.articleEditor.workbench)
  root.innerHTML = `
    <section class="article-editor-workbench content-editor" data-view="compose" data-panel="compose">
      <div class="article-editor-workbench__hero">
        <div class="article-editor-workbench__remote-state">
          <p class="article-editor-workbench__status" id="article-editor-status" role="status" aria-live="polite">${COPY.articleEditor.loading}</p>
          <p class="article-editor-workbench__hint" id="article-editor-save-help">${COPY.articleEditor.saveHelp}</p>
          <p class="article-editor-workbench__remote-note" data-remote-note>${COPY.articleEditor.remoteValidationRequired}</p>
          <button type="button" class="article-editor-workbench__quiet-action" data-undo-restore hidden>${COPY.articleEditor.undoRestore}</button>
          <button type="button" class="article-editor-workbench__quiet-action" data-retry-remote hidden>${COPY.articleEditor.retryRemoteValidation}</button>
        </div>
      </div>
      <p class="article-editor-workbench__alert" id="article-editor-alert" role="alert" hidden></p>
      <ol class="article-editor-workbench__track" aria-label="${COPY.articleEditor.track.label}">
        <li data-track-state="local-draft">${COPY.articleEditor.track.localDraft}</li>
        <li data-track-state="unsaved">${COPY.articleEditor.track.unsaved}</li>
        <li data-track-state="submitting">${COPY.articleEditor.track.submitting}</li>
        <li data-track-state="building">${COPY.articleEditor.track.building}</li>
        <li data-track-state="preview">${COPY.articleEditor.track.preview}</li>
        <li data-track-state="failed">${COPY.articleEditor.track.failed}</li>
        <li data-track-state="conflict">${COPY.articleEditor.track.conflict}</li>
      </ol>
      <section class="article-editor-workbench__decision" data-draft-decision role="group" aria-label="${COPY.articleEditor.divergedDraft}" hidden>
        <p>${COPY.articleEditor.divergedDraft}</p>
        <div class="article-editor-workbench__decision-actions">
          <button type="button" data-draft-action="restore">${COPY.articleEditor.restoreDiverged}</button>
          <button type="button" data-draft-action="discard">${COPY.articleEditor.discardDiverged}</button>
          <button type="button" data-draft-action="reload">${COPY.articleEditor.reloadDiverged}</button>
        </div>
      </section>
      <header class="article-editor-workbench__bar" aria-label="${COPY.articleEditor.workbench}">
        <a class="article-editor-workbench__back" href="/articles/">${COPY.articleEditor.back}</a>
        <div class="article-editor-workbench__modes" aria-label="${COPY.articleEditor.tablist}">
          <button type="button" class="article-editor-workbench__mode" data-editor-view="compose">${COPY.articleEditor.compose}</button>
          <button type="button" class="article-editor-workbench__mode" data-editor-view="split">${COPY.articleEditor.split}</button>
          <button type="button" class="article-editor-workbench__mode" data-editor-view="preview">${COPY.articleEditor.preview}</button>
          <button type="button" class="article-editor-workbench__mode" data-editor-view="metadata">${COPY.articleEditor.metadata}</button>
        </div>
        <div class="article-editor-workbench__actions">
          <button type="button" class="article-editor-workbench__save" aria-describedby="article-editor-save-help" data-admin-write>${COPY.articleEditor.draft}</button>
          <button type="button" class="article-editor-workbench__publish" data-admin-write>${COPY.articleEditor.publishPreview}</button>
        </div>
        <span data-confirmed-commit hidden></span>
        <div class="article-editor-workbench__commit-status" data-commit-status-host hidden></div>
      </header>
      <nav class="article-editor-workbench__tabs" role="tablist" aria-label="${COPY.articleEditor.tablist}">
        <button id="article-editor-tab-metadata" type="button" role="tab" class="article-editor-workbench__tab" data-editor-panel="metadata" aria-controls="article-editor-panel-metadata">${COPY.articleEditor.metadata}</button>
        <button id="article-editor-tab-body" type="button" role="tab" class="article-editor-workbench__tab" data-editor-panel="compose" aria-controls="article-editor-panel-body">${COPY.articleEditor.body}</button>
        <button id="article-editor-tab-preview" type="button" role="tab" class="article-editor-workbench__tab" data-editor-panel="preview" aria-controls="article-editor-panel-preview">${COPY.articleEditor.previewPanel}</button>
      </nav>
      <details class="article-editor-workbench__validation" data-validation-summary hidden>
        <summary data-validation-heading></summary>
        <ul id="article-editor-validation-list" class="article-editor-workbench__issue-list"></ul>
      </details>
      <div class="article-editor-workbench__layout">
        <section id="article-editor-panel-metadata" class="article-editor-workbench__panel article-editor-workbench__panel--metadata" data-panel-kind="metadata" role="tabpanel" aria-labelledby="article-editor-tab-metadata">
          <h3>${COPY.articleEditor.metadata}</h3>
          <details class="article-editor-workbench__group" data-editor-group="metadata" open>
            <summary>${COPY.articleEditor.metadata}</summary>
            <div class="article-editor-workbench__group-body">
              <div class="article-editor-workbench__field"><label for="article-editor-title">${COPY.articleEditor.title}</label><input id="article-editor-title" type="text" data-admin-write /></div>
              <div class="article-editor-workbench__field"><label for="article-editor-summary">${COPY.articleEditor.summary}</label><textarea id="article-editor-summary" rows="3" data-admin-write></textarea></div>
              <div class="article-editor-workbench__field"><label for="article-editor-domain">${COPY.articleEditor.domain}</label><select id="article-editor-domain" data-admin-write><option value="academic">${COPY.articles.academic}</option><option value="engineering">${COPY.articles.engineering}</option><option value="life">${COPY.articles.life}</option><option value="games">${COPY.articles.games}</option></select></div>
              <div class="article-editor-workbench__field"><label for="article-editor-subcategory">${COPY.articleEditor.subcategory}</label><select id="article-editor-subcategory" data-admin-write></select></div>
              <div class="article-editor-workbench__field"><label for="article-editor-stable-id">${COPY.articleEditor.stableId}</label><input id="article-editor-stable-id" type="text" data-admin-write /></div>
            </div>
          </details>
          <details class="article-editor-workbench__group" data-editor-group="publishing">
            <summary>${COPY.articleEditor.publishTitle}</summary>
            <div class="article-editor-workbench__group-body">
              <div class="article-editor-workbench__field"><label for="article-editor-collections">${COPY.articleEditor.collections}</label><input id="article-editor-collections" type="text" data-admin-write /></div>
              <div class="article-editor-workbench__field"><label for="article-editor-authors">${COPY.articleEditor.authors}</label><input id="article-editor-authors" type="text" data-admin-write /></div>
              <div class="article-editor-workbench__field"><label for="article-editor-published-at">${COPY.articleEditor.publishedAt}</label><input id="article-editor-published-at" type="date" data-admin-write /></div>
              <div class="article-editor-workbench__checks"><span class="article-editor-workbench__publication-state" data-publication-state></span><label><input id="article-editor-featured" type="checkbox" data-admin-write /> ${COPY.articleEditor.featured}</label></div>
              <div class="article-editor-workbench__field"><label for="article-editor-warning-type">${COPY.articleEditor.contentWarningType}</label><select id="article-editor-warning-type" data-admin-write><option value="none">${COPY.articleEditor.warningTypes.none}</option><option value="spoiler">${COPY.articleEditor.warningTypes.spoiler}</option><option value="sensitive">${COPY.articleEditor.warningTypes.sensitive}</option></select></div>
              <div class="article-editor-workbench__field"><label for="article-editor-warning-message">${COPY.articleEditor.contentWarningMessage}</label><input id="article-editor-warning-message" type="text" data-admin-write /></div>
              <div class="article-editor-workbench__field"><label for="article-editor-warning-scope">${COPY.articleEditor.contentWarningScope}</label><select id="article-editor-warning-scope" data-admin-write><option value="none">${COPY.articleEditor.warningScopes.none}</option><option value="page">${COPY.articleEditor.warningScopes.page}</option><option value="blocks">${COPY.articleEditor.warningScopes.blocks}</option></select></div>
            </div>
          </details>
          <details class="article-editor-workbench__group" data-editor-group="resources">
            <summary>${COPY.articleEditor.tags} / ${COPY.articleEditor.cover}</summary>
            <div class="article-editor-workbench__group-body">
              <section class="article-editor-workbench__selector">
                <div class="article-editor-workbench__selector-bar"><h4>${COPY.articleEditor.tags}</h4><button type="button" class="article-editor-workbench__picker-button" id="article-editor-tags-button" data-admin-write>${COPY.articleEditor.tagsButton}</button></div>
                <p class="article-editor-workbench__resource-status" data-resource-status="tag" role="status"></p>
                <p class="article-editor-workbench__hint">${COPY.articleEditor.selectedTags}</p>
                <div id="article-editor-tag-summary" class="article-editor-workbench__selected-list"></div>
              </section>
              <section class="article-editor-workbench__selector">
                <div class="article-editor-workbench__selector-bar"><h4>${COPY.articleEditor.cover}</h4><button type="button" class="article-editor-workbench__picker-button" id="article-editor-cover-button" data-admin-write>${COPY.articleEditor.coverButton}</button></div>
                <p class="article-editor-workbench__resource-status" data-resource-status="media" role="status"></p>
                <p id="article-editor-cover-summary" class="article-editor-workbench__hint"></p>
                <div class="article-editor-workbench__field"><label for="article-editor-cover-alt">${COPY.articleEditor.coverAltLabel}</label><input id="article-editor-cover-alt" type="text" data-admin-write /></div>
                <div class="article-editor-workbench__field"><label for="article-editor-cover-credit">${COPY.articleEditor.coverCreditLabel}</label><input id="article-editor-cover-credit" type="text" data-admin-write /></div>
                <div class="article-editor-workbench__field"><label for="article-editor-cover-source-url">${COPY.articleEditor.coverSourceUrlLabel}</label><input id="article-editor-cover-source-url" type="url" data-admin-write /></div>
              </section>
            </div>
          </details>
          <p class="article-editor-workbench__path" id="article-editor-path"></p>
        </section>
        <section id="article-editor-panel-body" class="article-editor-workbench__panel article-editor-workbench__panel--body" data-panel-kind="compose" role="tabpanel" aria-labelledby="article-editor-tab-body">
          <h3>${COPY.articleEditor.body}</h3>
          ${renderMarkdownToolbar('article')}
          <div class="article-editor-workbench__field article-editor-workbench__field--body"><label for="article-editor-body">${COPY.articleEditor.body}</label><textarea id="article-editor-body" rows="24" data-admin-write></textarea></div>
        </section>
        <section id="article-editor-panel-preview" class="article-editor-workbench__panel article-editor-workbench__panel--preview" data-panel-kind="preview" role="tabpanel" aria-labelledby="article-editor-tab-preview">
          <h3>${COPY.articleEditor.previewPanel}</h3>
          <div role="region" aria-label="${COPY.articleEditor.previewPanel}" tabindex="0"><ul id="article-editor-preview-issues" class="article-editor-workbench__issue-list"></ul><div id="article-editor-preview" class="article-editor-workbench__preview"></div></div>
        </section>
      </div>
      <dialog id="article-editor-publish-dialog" class="article-editor-workbench__dialog" aria-labelledby="article-editor-publish-title" aria-describedby="article-editor-publish-warning">
        <div class="article-editor-workbench__dialog-head"><h3 id="article-editor-publish-title">${COPY.articleEditor.publishTitle}</h3></div>
        <p id="article-editor-publish-warning">${COPY.articleEditor.publishWarning}</p>
        <div class="article-editor-workbench__dialog-actions"><button type="button" data-publish-cancel>${COPY.articleEditor.publishCancel}</button><button type="button" class="article-editor-workbench__publish" data-publish-confirm>${COPY.articleEditor.publishConfirm}</button></div>
      </dialog>
    </section>
  `

  const workbench = root.querySelector<HTMLElement>('.article-editor-workbench')!
  const status = root.querySelector<HTMLElement>('#article-editor-status')!
  const remoteNote = root.querySelector<HTMLElement>('[data-remote-note]')!
  const undoRestore = root.querySelector<HTMLButtonElement>('[data-undo-restore]')!
  const retryRemote = root.querySelector<HTMLButtonElement>('[data-retry-remote]')!
  const reloadRemote = root.querySelector<HTMLButtonElement>('[data-draft-action="reload"]')!
  const alert = root.querySelector<HTMLElement>('#article-editor-alert')!
  const draftDecision = root.querySelector<HTMLElement>('[data-draft-decision]')!
  const pathLabel = root.querySelector<HTMLElement>('#article-editor-path')!
  const title = root.querySelector<HTMLInputElement>('#article-editor-title')!
  const summary = root.querySelector<HTMLTextAreaElement>('#article-editor-summary')!
  const domain = root.querySelector<HTMLSelectElement>('#article-editor-domain')!
  const subcategory = root.querySelector<HTMLSelectElement>('#article-editor-subcategory')!
  const stableId = root.querySelector<HTMLInputElement>('#article-editor-stable-id')!
  const collections = root.querySelector<HTMLInputElement>('#article-editor-collections')!
  const authors = root.querySelector<HTMLInputElement>('#article-editor-authors')!
  const publishedAt = root.querySelector<HTMLInputElement>('#article-editor-published-at')!
  const publicationState = root.querySelector<HTMLElement>('[data-publication-state]')!
  const featured = root.querySelector<HTMLInputElement>('#article-editor-featured')!
  const warningType = root.querySelector<HTMLSelectElement>('#article-editor-warning-type')!
  const warningMessage = root.querySelector<HTMLInputElement>('#article-editor-warning-message')!
  const warningScope = root.querySelector<HTMLSelectElement>('#article-editor-warning-scope')!
  const tagButton = root.querySelector<HTMLButtonElement>('#article-editor-tags-button')!
  const tagSummary = root.querySelector<HTMLElement>('#article-editor-tag-summary')!
  const tagStatus = root.querySelector<HTMLElement>('[data-resource-status="tag"]')!
  const coverButton = root.querySelector<HTMLButtonElement>('#article-editor-cover-button')!
  const coverSummary = root.querySelector<HTMLElement>('#article-editor-cover-summary')!
  const mediaStatus = root.querySelector<HTMLElement>('[data-resource-status="media"]')!
  const coverAlt = root.querySelector<HTMLInputElement>('#article-editor-cover-alt')!
  const coverCredit = root.querySelector<HTMLInputElement>('#article-editor-cover-credit')!
  const coverSourceUrl = root.querySelector<HTMLInputElement>('#article-editor-cover-source-url')!
  const validationList = root.querySelector<HTMLElement>('#article-editor-validation-list')!
  const validationSummary = root.querySelector<HTMLDetailsElement>('[data-validation-summary]')!
  const validationHeading = root.querySelector<HTMLElement>('[data-validation-heading]')!
  const body = root.querySelector<HTMLTextAreaElement>('#article-editor-body')!
  const preview = root.querySelector<HTMLElement>('#article-editor-preview')!
  const disposeSpoilers = installInlineSpoilers(preview)
  const previewRegion = root.querySelector<HTMLElement>('#article-editor-panel-preview [role="region"]')!
  const previewIssues = root.querySelector<HTMLElement>('#article-editor-preview-issues')!
  const markdownButtons = [...root.querySelectorAll<HTMLButtonElement>('[data-markdown-syntax]')]
  const figureButton = root.querySelector<HTMLButtonElement>('#article-editor-figure-button')!
  const linkCardCoverButton = root.querySelector<HTMLButtonElement>('#article-editor-link-card-cover-button')!
  const toolbar = root.querySelector<HTMLElement>('.article-editor-workbench__toolbar')!
  const viewButtons = [...root.querySelectorAll<HTMLButtonElement>('[data-editor-view]')]
  const tabs = [...root.querySelectorAll<HTMLButtonElement>('[data-editor-panel]')]
  const panels = [...root.querySelectorAll<HTMLElement>('[data-panel-kind]')]
  const groups = [...root.querySelectorAll<HTMLDetailsElement>('[data-editor-group]')]
  const saveButton = root.querySelector<HTMLButtonElement>('.article-editor-workbench__save')!
  const publishButton = root.querySelector<HTMLButtonElement>('.article-editor-workbench__publish')!
  const confirmedCommit = root.querySelector<HTMLElement>('[data-confirmed-commit]')!
  const commitStatusHost = root.querySelector<HTMLElement>('[data-commit-status-host]')!
  const publishDialog = root.querySelector<HTMLDialogElement>('#article-editor-publish-dialog')!
  const dialogTitle = publishDialog.querySelector<HTMLElement>('#article-editor-publish-title')!
  const dialogWarning = publishDialog.querySelector<HTMLElement>('#article-editor-publish-warning')!
  const publishConfirm = root.querySelector<HTMLButtonElement>('[data-publish-confirm]')!
  const publishCancel = root.querySelector<HTMLButtonElement>('[data-publish-cancel]')!
  const directWriteControls: Array<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement> = [
    title, summary, domain, subcategory, stableId, collections, authors, publishedAt, featured,
    warningType, warningMessage, warningScope, coverAlt, coverCredit, coverSourceUrl, body, ...markdownButtons,
  ]

  const bridge = new GitMediaBridge({ git: options.permissionClient, prepare: new PrepareClient() })
  const upload = new HostedUploadClient()
  const pendingStore = new HostedMediaStore({ storage: window.localStorage })
  const shell = createEditorDrawerShell({
    id: 'article-editor-resource-drawer',
    title: COPY.articleEditor.tagsButton,
    background: [workbench],
    canClose: (reason) => {
      const requiresConfirmation = reason !== 'confirm'
        && reason !== 'destroy'
        && (resourceIrreversible || reason !== 'cancel')
      const allowed = !requiresConfirmation || window.confirm(COPY.articleEditor.resourceCloseConfirm)
      if (allowed) {
        resourceGeneration += 1
        resourceIrreversible = false
        const viewport = resourceDocumentViewport
        resourceDocumentViewport = null
        if (viewport) scheduleAnimationFrame(() => {
          body.setSelectionRange(
            viewport.selection.start,
            viewport.selection.end,
            viewport.selection.direction ?? 'none',
          )
          body.scrollTop = viewport.scrollTop
        })
      }
      return allowed
    },
  })
  const resourceHost = createEditorResourceHost(shell)

  function isCurrentWorkbench(generation: number): boolean {
    return !destroyed && generation === workbenchGeneration
  }

  function isCurrentResource(workbench: number, resource: number, parent: string): boolean {
    return isCurrentWorkbench(workbench)
      && resource === resourceGeneration
      && sessionHead === parent
  }

  function scheduleAnimationFrame(callback: () => void): void {
    const frame = window.requestAnimationFrame(() => {
      animationFrames.delete(frame)
      if (!destroyed) callback()
    })
    animationFrames.add(frame)
  }

  function clearDraftTimer(): void {
    if (draftTimer === undefined) return
    window.clearTimeout(draftTimer)
    draftTimer = undefined
  }

  function listen<EventValue extends Event>(
    target: EventTarget,
    type: string,
    listener: (event: EventValue) => void,
  ): void {
    target.addEventListener(type, listener as EventListener, { signal: lifecycleController.signal })
  }

  function renderSubcategoryOptions(nextDomain: EditorDomain, requestedValue?: string): void {
    const domainOptions = SUBCATEGORY_KEYS[nextDomain]
    subcategory.replaceChildren(...domainOptions.map(value => {
      const option = document.createElement('option')
      option.value = value
      option.textContent = COPY.articleEditor.subcategoryLabels[value]
      return option
    }))
    subcategory.value = (domainOptions as readonly string[]).includes(requestedValue ?? '')
      ? requestedValue!
      : domainOptions[0]
  }

  function renderPublicationState(): void {
    publicationState.textContent = originalPath === undefined
      ? COPY.articleEditor.localOnly
      : (remoteDocument ?? state.snapshot()).frontmatter.draft === false
        ? COPY.articleEditor.currentPreview
        : COPY.articleEditor.currentDraft
  }

  function populateFields(): void {
    const snapshot = state.snapshot()
    title.value = String(snapshot.frontmatter.title ?? '')
    summary.value = String(snapshot.frontmatter.description ?? '')
    domain.value = String(snapshot.frontmatter.domain ?? 'games')
    renderSubcategoryOptions(asDomain(domain.value), String(snapshot.frontmatter.subcategory ?? ''))
    stableId.value = String(snapshot.frontmatter.id ?? '')
    collections.value = stableStringList(snapshot.frontmatter.collections).join(', ')
    authors.value = stableStringList(snapshot.frontmatter.authors).join(', ')
    publishedAt.value = String(snapshot.frontmatter.publishedAt ?? '').slice(0, 10)
    featured.checked = snapshot.frontmatter.featured === true
    const warning = warningFrom(snapshot.frontmatter.contentWarning)
    warningType.value = ['none', 'spoiler', 'sensitive'].includes(String(warning.type)) ? String(warning.type) : 'none'
    warningMessage.value = typeof warning.message === 'string' ? warning.message : ''
    warningScope.value = ['none', 'page', 'blocks'].includes(String(warning.scope)) ? String(warning.scope) : 'none'
    body.value = snapshot.body
    renderPublicationState()
  }

  function snapshotTags(): string[] {
    return stableStringList(state.snapshot().frontmatter.tags)
  }

  function snapshotCover(): CoverMetadata | undefined {
    return coverFrom(state.snapshot().frontmatter.cover)
  }

  function updateCover(next: CoverMetadata): void {
    state.update({ frontmatter: { cover: next } })
  }

  function ensureCover(entry?: EditorMediaRegistryEntry): CoverMetadata {
    const current = snapshotCover()
    const media = entry?.id ?? current?.media ?? ''
    const entryAlt = entry && 'alt' in entry && typeof entry.alt === 'string' ? entry.alt : undefined
    const entryName = entry && 'name' in entry && typeof entry.name === 'string' ? entry.name : undefined
    const entryRights = entry && 'rights' in entry && typeof entry.rights === 'string' ? entry.rights : undefined
    const entrySource = entry && 'sourceUrl' in entry && typeof entry.sourceUrl === 'string' ? entry.sourceUrl : undefined
    const alt = current?.alt || entryAlt || entryName || media
    const credit = current?.credit || entryRights || COPY.articleEditor.coverCredit
    const sourceUrl = current?.sourceUrl || (entrySource && isSafePublicHttpsUrl(entrySource) ? entrySource : undefined)
    return { media, alt, credit, ...(sourceUrl ? { sourceUrl } : {}) }
  }

  function openGroupIds(): string[] {
    return groups.filter(group => group.open).map(group => group.dataset.editorGroup ?? '').filter(Boolean)
  }

  function draftUiSnapshot(): StoredArticleDraft['ui'] {
    const viewport = captureTextareaViewport(body)
    return {
      view: { ...viewState },
      selection: { ...viewport.selection },
      bodyScrollTop: viewport.scrollTop,
      openGroups: openGroupIds(),
    }
  }

  function persistLocalDraft(): void {
    saveDraft(draftKey, state.snapshot(), {
      expectedParent: sessionHead,
      baselineSource,
      ui: draftUiSnapshot(),
    })
    hasLocalDraft = true
    renderTrack()
  }

  function scheduleDraft(documentChanged = true): void {
    if (destroyed) return
    if (documentChanged) {
      hasUnsavedChanges = true
      clearCommitStatus()
    }
    clearDraftTimer()
    draftTimer = window.setTimeout(() => {
      draftTimer = undefined
      if (destroyed) return
      persistLocalDraft()
    }, 250)
    renderSaveState()
    renderTrack()
  }

  function flushPendingDraft(): void {
    const hadPendingDraft = draftTimer !== undefined
    clearDraftTimer()
    if (hadPendingDraft || hasUnsavedChanges || hasLocalDraft) persistLocalDraft()
  }

  function destroyWorkbench(persistDraft: boolean): void {
    if (destroyed) return
    disposeSpoilers()
    if (persistDraft) flushPendingDraft()
    else clearDraftTimer()
    destroyed = true
    workbenchGeneration += 1
    resourceGeneration += 1
    bootstrapGeneration += 1
    tagCacheGeneration += 1
    mediaCacheGeneration += 1
    commitStatusCard?.abort()
    commitStatusCard = undefined
    for (const frame of animationFrames) window.cancelAnimationFrame(frame)
    animationFrames.clear()
    lifecycleController.abort()
    resourceHost.destroy()
  }

  function renderTrack(): void {
    const active = new Set<string>()
    if (hasLocalDraft) active.add('local-draft')
    if (hasUnsavedChanges) active.add('unsaved')
    if (trackPhase !== 'idle') active.add(trackPhase)
    for (const item of workbench.querySelectorAll<HTMLElement>('[data-track-state]')) {
      item.dataset.active = String(active.has(item.dataset.trackState ?? ''))
    }
  }

  function validatedTagIds(): Set<string> {
    const ids = new Set(baselineTagIds)
    for (const id of acceptedTagIds) ids.add(id)
    if (tagCache?.parent === sessionHead) for (const id of tagCache.entries.keys()) ids.add(id)
    return ids
  }

  function validatedMediaIds(): Set<string> {
    const ids = new Set(baselineMediaIds)
    for (const id of acceptedMedia.keys()) ids.add(id)
    if (mediaCache?.parent === sessionHead) for (const id of mediaCache.entries.keys()) ids.add(id)
    return ids
  }

  function currentValidation() {
    return validateEditorDocument(state.snapshot(), {
      tagIds: validatedTagIds(),
      mediaIds: validatedMediaIds(),
    })
  }

  function editingBlocked(): boolean {
    return options.readonlyMode || divergentDraft !== undefined || saving || conflictBlocked
  }

  function renderSaveState(): void {
    const blocked = editingBlocked()
    for (const control of directWriteControls) {
      const identityLocked = originalPath !== undefined && control === stableId
      control.disabled = blocked || identityLocked
    }
    const remoteWriteBlocked = blocked || sessionHead === null
    tagButton.disabled = remoteWriteBlocked
    coverButton.disabled = remoteWriteBlocked
    figureButton.disabled = remoteWriteBlocked
    linkCardCoverButton.disabled = remoteWriteBlocked
    const validation = currentValidation()
    saveButton.disabled = remoteWriteBlocked || !validation.ok
    publishButton.disabled = saveButton.disabled
    saveButton.textContent = saving ? COPY.common.verifying : COPY.articleEditor.draft
    saveButton.title = options.readonlyMode
      ? COPY.session.readonlyControl
      : sessionHead === null
        ? COPY.articleEditor.remoteValidationRequired
        : ''
    publishButton.title = saveButton.title
  }

  function renderRemoteState(): void {
    workbench.dataset.remoteMode = remoteMode
    remoteNote.hidden = sessionHead !== null
    remoteNote.textContent = remoteMode === 'unavailable'
      ? COPY.articleEditor.remoteUnavailableRequired
      : COPY.articleEditor.remoteValidationRequired
    retryRemote.hidden = remoteMode !== 'offline' && remoteMode !== 'unavailable'
    retryRemote.disabled = bootstrapBusy
    reloadRemote.disabled = bootstrapBusy
    undoRestore.hidden = undoDocument === null
    draftDecision.hidden = divergentDraft === undefined
    renderSaveState()
  }

  function renderVisibility(): void {
    workbench.dataset.view = viewState.current
    workbench.dataset.panel = viewState.current
    for (const button of viewButtons) setPressed(button, button.dataset.editorView === viewState.current)
    for (const button of tabs) setTabSelected(button, button.dataset.editorPanel === viewState.current)
    for (const panel of panels) {
      const kind = panel.dataset.panelKind as 'metadata' | 'compose' | 'preview'
      panel.hidden = viewState.current === 'split' ? kind === 'metadata' : kind !== viewState.current
    }
    if (previewDirty && (viewState.current === 'preview' || viewState.current === 'split')) renderPreview()
  }

  function renderPath(): void {
    pathLabel.textContent = state.snapshot().path
  }

  function renderTagSummary(): void {
    tagSummary.replaceChildren()
    const selected = snapshotTags()
    if (selected.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'article-editor-workbench__hint'
      empty.textContent = COPY.articleEditor.noTagsSelected
      tagSummary.append(empty)
      return
    }
    for (const id of selected) {
      const pill = document.createElement('span')
      pill.className = 'article-editor-workbench__pill'
      pill.textContent = id
      tagSummary.append(pill)
    }
  }

  function renderCoverSummary(): void {
    const cover = snapshotCover()
    coverSummary.textContent = cover?.media
      ? COPY.articleEditor.selectedCover(cover.media)
      : COPY.articleEditor.noMediaResults
    coverAlt.value = cover?.alt ?? ''
    coverCredit.value = cover?.credit ?? ''
    coverSourceUrl.value = cover?.sourceUrl ?? ''
  }

  function currentMediaMap(): ReadonlyMap<string, EditorMediaRegistryEntry> {
    const entries = new Map<string, EditorMediaRegistryEntry>()
    if (mediaCache?.parent === sessionHead) {
      for (const [id, entry] of mediaCache.entries) entries.set(id, entry)
    }
    for (const [id, entry] of acceptedMedia) entries.set(id, entry)
    return entries
  }

  function renderPreview(): void {
    previewDirty = true
    if (viewState.current !== 'preview' && viewState.current !== 'split') return
    const snapshot = state.snapshot()
    const rendered = renderSafeMdxPreview(snapshot.body, snapshot.frontmatter, currentMediaMap())
    preview.innerHTML = rendered.html
    previewIssues.replaceChildren(...rendered.issues.map(issue => {
      const item = document.createElement('li')
      item.textContent = issue.message
      return item
    }))
    previewDirty = false
  }

  function renderValidation(): void {
    const validation = currentValidation()
    validationList.replaceChildren()
    for (const control of root.querySelectorAll<HTMLElement>('[data-validation-field]')) {
      control.removeAttribute('aria-invalid')
      control.removeAttribute('aria-describedby')
      delete control.dataset.validationField
    }
    for (const hint of root.querySelectorAll('[data-field-error]')) hint.remove()
    validationSummary.hidden = validation.ok
    if (!validation.ok) {
      validationHeading.textContent = COPY.articleEditor.validationNeedsAttention(validation.issues.length)
      validationList.append(...validation.issues.map(issue => {
        const presentation = presentEditorIssue(issue)
        const item = document.createElement('li')
        const control = presentation.target ? root.querySelector<HTMLElement>(`#${presentation.target}`) : null
        if (control) {
          const link = document.createElement('button')
          link.type = 'button'
          link.className = 'article-editor-workbench__issue-link'
          link.textContent = presentation.message
          link.addEventListener('click', () => {
            if (control === body) selectView('compose')
            else selectView('metadata')
            const group = control.closest('details')
            if (group) group.open = true
            if ('disabled' in control && control.disabled) {
              // Immutable repository identity still needs a reachable explanation.
              const hint = root.querySelector<HTMLElement>(`#${control.id}-error`)
              hint?.focus()
            } else control.focus()
            control.scrollIntoView({ block: 'center' })
          })
          item.append(link)
          if (!control.hasAttribute('data-validation-field')) {
            const hint = document.createElement('p')
            hint.id = `${control.id}-error`
            hint.dataset.fieldError = ''
            hint.className = 'article-editor-workbench__field-error'
            hint.tabIndex = -1
            hint.textContent = presentation.message
            control.insertAdjacentElement('afterend', hint)
            control.dataset.validationField = ''
            control.setAttribute('aria-invalid', 'true')
            control.setAttribute('aria-describedby', hint.id)
          }
        } else item.textContent = presentation.message
        return item
      }))
    }
    renderSaveState()
  }

  function renderDocument(): void {
    populateFields()
    renderPath()
    renderTagSummary()
    renderCoverSummary()
    renderPreview()
    renderValidation()
  }

  function setBaseline(document: EditorDocument): void {
    const references = collectEditorReferenceIds(document)
    baselineTagIds = new Set(references.tagIds)
    baselineMediaIds = new Set(references.mediaIds)
  }

  function showError(error: unknown, fallback: string = COPY.common.unavailable): void {
    alert.hidden = false
    alert.textContent = mappedErrorMessage(error, fallback)
  }

  function clearError(): void {
    alert.hidden = true
    alert.textContent = ''
  }

  function updateDocumentIdentity(nextDomain = asDomain(domain.value), nextStableId = stableId.value.trim()): void {
    const stableIdentity = originalPath === undefined
      ? nextStableId
      : String(state.snapshot().frontmatter.id ?? nextStableId)
    state.update({
      path: pathFor(nextDomain, stableIdentity),
      collection: collectionFor(nextDomain),
      frontmatter: {
        domain: nextDomain,
        ...(originalPath === undefined ? { id: stableIdentity, translationKey: stableIdentity } : {}),
      },
    })
  }

  function promoteCaches(previousHead: string, nextHead: string): void {
    if (tagCache?.parent === previousHead) tagCache.parent = nextHead
    if (mediaCache?.parent === previousHead) mediaCache.parent = nextHead
  }

  async function loadTagCache(parent: string): Promise<void> {
    const workbench = workbenchGeneration
    const generation = ++tagCacheGeneration
    tagStatus.textContent = COPY.tags.loading
    try {
      const tags = await options.tagsRepository.list(parent)
      if (!isCurrentWorkbench(workbench) || generation !== tagCacheGeneration || sessionHead !== parent) return
      tagCache = { parent, entries: new Map(tags.map(tag => [tag.id, { ...tag, aliases: [...tag.aliases] }])) }
      tagStatus.textContent = COPY.articleEditor.tagCacheReady(tags.length)
    } catch {
      if (isCurrentWorkbench(workbench) && generation === tagCacheGeneration && sessionHead === parent) {
        tagStatus.textContent = COPY.articleEditor.tagCacheUnavailable
      }
    } finally {
      if (isCurrentWorkbench(workbench) && generation === tagCacheGeneration) renderValidation()
    }
  }

  async function loadMediaCache(parent: string): Promise<void> {
    const workbench = workbenchGeneration
    const generation = ++mediaCacheGeneration
    mediaStatus.textContent = COPY.resourceCards.media.loading
    try {
      const registry = await readEditorMediaRegistry({
        getBranchHead: async () => parent,
        readText: (path, ref) => options.permissionClient.readText(path, ref),
      })
      if (!isCurrentWorkbench(workbench) || generation !== mediaCacheGeneration || sessionHead !== parent) return
      mediaCache = { parent, entries: new Map(registry.entries.map(entry => [entry.id, entry])) }
      mediaStatus.textContent = COPY.articleEditor.mediaCacheReady(registry.entries.length)
      renderPreview()
    } catch {
      if (isCurrentWorkbench(workbench) && generation === mediaCacheGeneration && sessionHead === parent) {
        mediaStatus.textContent = COPY.articleEditor.mediaCacheUnavailable
      }
    } finally {
      if (isCurrentWorkbench(workbench) && generation === mediaCacheGeneration) renderValidation()
    }
  }

  function beginResourceLoads(parent: string): void {
    void loadTagCache(parent)
    void loadMediaCache(parent)
  }

  function markResourceConflict(error: ResourceHeadMismatchError): never {
    conflictBlocked = true
    trackPhase = 'conflict'
    resourceIrreversible = false
    renderTrack()
    showError(error, COPY.articleEditor.conflict)
    status.textContent = COPY.articleEditor.conflict
    renderSaveState()
    void resourceHost.close('destroy')
    throw error
  }

  function acceptTagReceipt(receipt: ResourceCommit<TagRecord>): void {
    if (sessionHead === null) throw new Error(COPY.articleEditor.remoteValidationRequired)
    const previousHead = sessionHead
    let accepted: ReturnType<typeof acceptResourceCommit<TagRecord>>
    try {
      accepted = acceptResourceCommit(previousHead, receipt)
    } catch (error) {
      if (error instanceof ResourceHeadMismatchError) return markResourceConflict(error)
      throw error
    }
    sessionHead = accepted.expectedParent
    promoteCaches(previousHead, sessionHead)
    acceptedTagIds.add(accepted.value.id)
    if (tagCache?.parent === sessionHead) tagCache.entries.set(accepted.value.id, accepted.value)
    resourceIrreversible = true
    persistLocalDraft()
    renderTagSummary()
    renderValidation()
    renderRemoteState()
    beginResourceLoads(sessionHead)
  }

  function acceptMediaReceipt(receipt: ResourceCommit<HostedLockAsset>): void {
    if (sessionHead === null) throw new Error(COPY.articleEditor.remoteValidationRequired)
    const previousHead = sessionHead
    let accepted: ReturnType<typeof acceptResourceCommit<HostedLockAsset>>
    try {
      accepted = acceptResourceCommit(previousHead, receipt)
    } catch (error) {
      if (error instanceof ResourceHeadMismatchError) return markResourceConflict(error)
      throw error
    }
    sessionHead = accepted.expectedParent
    promoteCaches(previousHead, sessionHead)
    acceptedMedia.set(accepted.value.id, accepted.value)
    if (mediaCache?.parent === sessionHead) mediaCache.entries.set(accepted.value.id, accepted.value)
    resourceIrreversible = true
    persistLocalDraft()
    renderPreview()
    renderValidation()
    renderRemoteState()
    beginResourceLoads(sessionHead)
  }

  function applyTagSelection(tagIds: readonly string[]): void {
    state.update({ frontmatter: { tags: [...tagIds] } })
    resourceIrreversible = false
    scheduleDraft()
    renderTagSummary()
    renderValidation()
  }

  function applyMediaSelection(value: MediaResourceValue): void {
    acceptedMedia.set(value.entry.id, value.entry)
    if (value.purpose === 'article-cover') {
      updateCover(ensureCover(value.entry))
      resourceIrreversible = false
      scheduleDraft()
      renderCoverSummary()
      renderPreview()
      renderValidation()
      return
    }
    if (value.purpose !== 'article-figure') return
    if (pendingMediaViewport) {
      body.setSelectionRange(
        pendingMediaViewport.selection.start,
        pendingMediaViewport.selection.end,
        pendingMediaViewport.selection.direction ?? 'forward',
      )
      body.scrollTop = pendingMediaViewport.scrollTop
    }
    const insertion = applyTextareaTransaction(body, selection => applyMediaFigureInsertion(
      body.value,
      selection,
      value.figure,
    ))
    state.update({ body: insertion.value })
    pendingMediaViewport = null
    resourceDocumentViewport = captureTextareaViewport(body)
    resourceIrreversible = false
    scheduleDraft()
    renderPreview()
    renderValidation()
    scheduleAnimationFrame(() => {
      body.focus({ preventScroll: true })
      body.setSelectionRange(insertion.selection.start, insertion.selection.end, insertion.selection.direction)
    })
  }

  async function openTagResource(): Promise<void> {
    if (sessionHead === null || tagButton.disabled) return
    const workbench = workbenchGeneration
    const generation = ++resourceGeneration
    let parent = sessionHead
    resourceIrreversible = false
    resourceDocumentViewport = captureTextareaViewport(body)
    void loadTagCache(parent)
    await resourceHost.open({
      key: 'article-tags',
      trigger: tagButton,
      title: COPY.articleEditor.tagsButton,
      load: () => import('../../../editor-resources/tag-resource-card'),
      props: {
        repository: options.tagsRepository,
        expectedParent: parent,
        selected: snapshotTags(),
        readonly: options.readonlyMode,
      },
      onResult: result => {
        if (!isCurrentResource(workbench, generation, parent)) return
        if (result.kind === 'mutation') {
          const receipt = result.receipt as ResourceCommit<TagRecord>
          acceptTagReceipt(receipt)
          parent = receipt.commit
        } else {
          applyTagSelection(result.value as readonly string[])
        }
      },
    })
  }

  async function openMediaResource(purpose: 'article-cover' | 'article-figure' | 'link-card-cover'): Promise<void> {
    const trigger = purpose === 'article-cover' ? coverButton : purpose === 'link-card-cover' ? linkCardCoverButton : figureButton
    if (sessionHead === null || trigger.disabled) return
    const cardTarget = purpose === 'link-card-cover' ? captureLinkCardCoverTarget(body.value, captureTextareaViewport(body).selection) : null
    if (purpose === 'link-card-cover' && !cardTarget) {
      showError(null, LINK_CARD_COVER_HELP)
      return
    }
    const workbench = workbenchGeneration
    const generation = ++resourceGeneration
    let parent = sessionHead
    resourceIrreversible = false
    resourceDocumentViewport = captureTextareaViewport(body)
    if (purpose === 'article-figure') pendingMediaViewport = captureTextareaViewport(body)
    void loadMediaCache(parent)
    await resourceHost.open({
      key: 'article-media',
      trigger,
      title: purpose === 'article-cover' ? COPY.articleEditor.coverButton : purpose === 'link-card-cover' ? COPY.articleEditor.toolbar.linkCardCover : COPY.articleEditor.figureButton,
      load: () => import('../../../editor-resources/media-resource-card'),
      props: {
        purpose,
        expectedParent: parent,
        readonly: options.readonlyMode,
        selectedIds: purpose === 'article-cover' ? [snapshotCover()?.media ?? ''].filter(Boolean) : [],
        registryReader: {
          getBranchHead: async () => parent,
          readText: (path, ref) => options.permissionClient.readText(path, ref),
        },
        bridge,
        upload,
        pendingStore,
      },
      onResult: result => {
        if (!isCurrentResource(workbench, generation, parent)) return
        if (result.kind === 'mutation') {
          const receipt = result.receipt as ResourceCommit<HostedLockAsset>
          acceptMediaReceipt(receipt)
          parent = receipt.commit
        } else {
          const value = result.value as MediaResourceValue
          if (value.purpose === 'link-card-cover' && cardTarget) {
            if (!isLinkCardCoverUrl(value.entry.url)) {
              showError(null, LINK_CARD_COVER_UNAVAILABLE)
              return
            }
            const replacement = applyLinkCardCover(cardTarget, body.value, captureTextareaViewport(body).selection, value.entry.url)
            if (!replacement) {
              resourceDocumentViewport = captureTextareaViewport(body)
              showError(null, LINK_CARD_COVER_CHANGED)
              return
            }
            const insertion = applyTextareaTransaction(body, () => replacement)
            state.update({ body: insertion.value })
            resourceDocumentViewport = captureTextareaViewport(body)
            resourceIrreversible = false
            alert.hidden = true
            scheduleDraft()
            renderPreview()
            renderValidation()
          } else applyMediaSelection(value)
        }
      },
    })
  }

  function applyBodyInsertion(kind: MarkdownSyntax): void {
    const insertion = applyTextareaTransaction(body, selection => applyMarkdownInsertion(body.value, selection, kind))
    state.update({ body: insertion.value })
    scheduleDraft()
    renderPreview()
    renderValidation()
  }

  function selectView(next: EditorSemanticView): void {
    viewState = reduceEditorView(viewState, { type: 'select', view: next })
    renderVisibility()
    scheduleDraft(false)
  }

  function restoreBodyViewport(ui: StoredArticleDraft['ui']): void {
    scheduleAnimationFrame(() => {
      const length = body.value.length
      body.setSelectionRange(
        Math.min(ui.selection.start, length),
        Math.min(ui.selection.end, length),
        ui.selection.direction ?? 'none',
      )
      body.scrollTop = ui.bodyScrollTop
    })
  }

  function applyOpenGroups(openGroups: readonly string[]): void {
    const requested = new Set(openGroups)
    for (const group of groups) group.open = requested.has(group.dataset.editorGroup ?? '')
  }

  function chooseDivergedDraft(decision: 'restore' | 'discard'): void {
    if (!divergentDraft || !remoteDocument) return
    clearDraftTimer()
    state = createEditorState(applyDraftDecision(remoteDocument, divergentDraft.document, decision, {
      allowPathChange: true,
      draftKey,
    }))
    divergentDraft = undefined
    hasLocalDraft = decision === 'restore'
    hasUnsavedChanges = decision === 'restore'
    if (decision === 'restore') persistLocalDraft()
    renderDocument()
    renderRemoteState()
    renderTrack()
  }

  async function retryBootstrap(): Promise<void> {
    if (destroyed) return
    const generation = ++bootstrapGeneration
    bootstrapBusy = true
    status.textContent = COPY.articleEditor.retryingRemoteValidation
    renderRemoteState()
    try {
      const result = await options.bootstrap.retry()
      await applyBootstrapResult(result, generation)
    } finally {
      if (!destroyed && generation === bootstrapGeneration) {
        bootstrapBusy = false
        renderRemoteState()
      }
    }
  }

  function clearCommitStatus(): void {
    statusTracksPreview = false
    commitStatusCard?.abort()
    commitStatusHost.hidden = true
  }

  function showCommitStatus(commit: string, contentUrl: string | undefined, trackPreview: boolean): void {
    statusTracksPreview = trackPreview
    commitStatusHost.hidden = false
    if (commitStatusCard) {
      commitStatusCard.update(commit, contentUrl)
      return
    }
    commitStatusCard = mountCommitStatusCard(commitStatusHost, {
      commit,
      contentUrl,
      compareUrl: COMPARE_URL,
      watch: watchPreview,
      onState(previewState) {
        if (!statusTracksPreview || sessionHead !== previewState.confirmedCommit) return
        if (previewState.status === 'success') trackPhase = 'preview'
        else if (previewState.status === 'failure') trackPhase = 'failed'
        else trackPhase = 'building'
        renderTrack()
      },
    })
  }

  function requestSave(intent: EditorSaveIntent): void {
    if (intent === 'draft' && hasSavedRemotely) {
      void saveWithIntent(intent)
      return
    }
    dialogIntent = intent
    const draft = intent === 'draft'
    dialogTitle.textContent = draft ? COPY.articleEditor.draftTitle : COPY.articleEditor.publishTitle
    dialogWarning.textContent = draft ? COPY.articleEditor.draftWarning : COPY.articleEditor.publishWarning
    publishConfirm.textContent = draft ? COPY.articleEditor.draftConfirm : COPY.articleEditor.publishConfirm
    publishDialog.showModal()
  }

  async function saveWithIntent(intent: EditorSaveIntent): Promise<void> {
    const trigger = intent === 'draft' ? saveButton : publishButton
    if (trigger.disabled || conflictBlocked || sessionHead === null) return
    const workbench = workbenchGeneration
    flushPendingDraft()
    const recoveryDocument = state.snapshot()
    const document = documentForSaveIntent(recoveryDocument, intent)
    persistLocalDraft()
    clearCommitStatus()
    saving = true
    trackPhase = 'submitting'
    renderTrack()
    renderSaveState()
    status.textContent = COPY.common.verifying
    const saveParent = sessionHead
    try {
      const result = await saveEditorDocument(document, {
        repository: options.client,
        validatedTagIds: validatedTagIds(),
        validatedMediaIds: validatedMediaIds(),
        loadedHead: saveParent,
        originalPath,
        draftKey,
      })
      if (!isCurrentWorkbench(workbench) || sessionHead !== saveParent) return
      hasSavedRemotely = true
      promoteCaches(saveParent, result.commit)
      sessionHead = result.commit
      state = createEditorState(document)
      remoteDocument = cloneDocument(document)
      baselineSource = serializeEditorDocument(document)
      setBaseline(document)
      acceptedTagIds.clear()
      acceptedMedia.clear()
      originalPath = document.path as NonNullable<LoadedEditorDocument['originalPath']>
      draftKey = editorDraftKey(originalPath)
      const editorUrl = new URL(window.location.href)
      editorUrl.searchParams.set('path', originalPath)
      window.history.replaceState(window.history.state, '', editorUrl)
      hasLocalDraft = false
      hasUnsavedChanges = false
      undoDocument = null
      trackPhase = intent === 'preview' ? 'building' : 'idle'
      confirmedCommit.hidden = false
      confirmedCommit.textContent = result.commit
      const stableIdValue = String(document.frontmatter.id)
      showCommitStatus(
        result.commit,
        intent === 'preview' ? articlePreviewUrl(stableIdValue) : undefined,
        intent === 'preview',
      )
      clearError()
      status.textContent = intent === 'preview'
        ? COPY.articleEditor.savedPreview(result.commit)
        : COPY.articleEditor.savedDraft(result.commit)
      renderPublicationState()
      renderTrack()
      renderRemoteState()
      beginResourceLoads(sessionHead)
    } catch (error) {
      if (!isCurrentWorkbench(workbench) || sessionHead !== saveParent) return
      if (error instanceof EditorSaveConflictError) {
        conflictBlocked = true
        trackPhase = 'conflict'
        alert.textContent = COPY.articleEditor.conflict
      } else {
        trackPhase = 'failed'
        alert.textContent = mappedErrorMessage(error, COPY.common.unavailable)
      }
      alert.hidden = false
      status.textContent = alert.textContent
      renderTrack()
    } finally {
      if (!destroyed) {
        saving = false
        renderSaveState()
      }
    }
  }

  listen(title, 'input', () => { state.update({ frontmatter: { title: title.value } }); scheduleDraft(); renderPreview(); renderValidation() })
  listen(summary, 'input', () => { state.update({ frontmatter: { description: summary.value } }); scheduleDraft(); renderPreview(); renderValidation() })
  listen(domain, 'change', () => {
    const nextDomain = asDomain(domain.value)
    renderSubcategoryOptions(nextDomain)
    updateDocumentIdentity(nextDomain, stableId.value.trim())
    state.update({ frontmatter: { subcategory: subcategory.value } })
    scheduleDraft(); renderPath(); renderValidation()
  })
  listen(subcategory, 'change', () => { state.update({ frontmatter: { subcategory: subcategory.value } }); scheduleDraft(); renderValidation() })
  listen(stableId, 'input', () => { updateDocumentIdentity(asDomain(domain.value), stableId.value.trim()); scheduleDraft(); renderPath(); renderValidation() })
  listen(collections, 'input', () => { state.update({ frontmatter: { collections: parseStringList(collections.value) } }); scheduleDraft(); renderValidation() })
  listen(authors, 'input', () => { state.update({ frontmatter: { authors: parseStringList(authors.value) } }); scheduleDraft(); renderValidation() })
  listen(publishedAt, 'input', () => { state.update({ frontmatter: { publishedAt: publishedAt.value } }); scheduleDraft(); renderValidation() })
  listen(featured, 'change', () => { state.update({ frontmatter: { featured: featured.checked } }); scheduleDraft(); renderValidation() })
  listen(warningType, 'change', () => { state.update({ frontmatter: { contentWarning: { type: warningType.value } } }); scheduleDraft(); renderValidation() })
  listen(warningMessage, 'input', () => { state.update({ frontmatter: { contentWarning: { message: warningMessage.value } } }); scheduleDraft(); renderValidation() })
  listen(warningScope, 'change', () => { state.update({ frontmatter: { contentWarning: { scope: warningScope.value } } }); scheduleDraft(); renderValidation() })
  listen(coverAlt, 'input', () => { updateCover({ ...ensureCover(), alt: coverAlt.value }); scheduleDraft(); renderValidation() })
  listen(coverCredit, 'input', () => { updateCover({ ...ensureCover(), credit: coverCredit.value }); scheduleDraft(); renderValidation() })
  listen(coverSourceUrl, 'input', () => {
    const cover = ensureCover()
    const sourceUrl = coverSourceUrl.value.trim()
    updateCover({ ...cover, sourceUrl: sourceUrl || undefined })
    scheduleDraft(); renderValidation()
  })
  listen(body, 'input', () => { state.update({ body: body.value }); scheduleDraft(); renderPreview(); renderValidation() })
  listen(body, 'focus', () => {
    viewState = reduceEditorView(viewState, { type: 'primary-focus', view: 'compose' })
  })
  listen(previewRegion, 'focus', () => {
    viewState = reduceEditorView(viewState, { type: 'primary-focus', view: 'preview' })
  })
  listen<KeyboardEvent>(body, 'keydown', event => {
    if (!(event.ctrlKey || event.metaKey)) return
    const shortcut = event.key.toLocaleLowerCase('en-US')
    const syntax = shortcut === 'b' ? 'bold' : shortcut === 'i' ? 'italic' : shortcut === 'k' ? 'link' : undefined
    if (!syntax) return
    event.preventDefault()
    applyBodyInsertion(syntax)
  })
  listen(toolbar, 'click', event => handleMarkdownToolbarClick(event, applyBodyInsertion))
  for (const button of viewButtons) listen(button, 'click', () => selectView(button.dataset.editorView as EditorSemanticView))
  for (const button of tabs) {
    listen(button, 'click', () => selectView(button.dataset.editorPanel as EditorSemanticView))
    listen<KeyboardEvent>(button, 'keydown', event => {
      let nextIndex: number | undefined
      const currentIndex = tabs.indexOf(button)
      if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % tabs.length
      if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + tabs.length) % tabs.length
      if (event.key === 'Home') nextIndex = 0
      if (event.key === 'End') nextIndex = tabs.length - 1
      if (nextIndex === undefined) return
      event.preventDefault()
      const next = tabs[nextIndex]
      selectView(next.dataset.editorPanel as EditorSemanticView)
      next.focus()
    })
  }
  for (const group of groups) listen(group, 'toggle', () => scheduleDraft(false))
  listen(tagButton, 'click', () => { void openTagResource() })
  listen(coverButton, 'click', () => { void openMediaResource('article-cover') })
  listen(figureButton, 'click', () => { void openMediaResource('article-figure') })
  listen(linkCardCoverButton, 'click', () => { void openMediaResource('link-card-cover') })
  listen(undoRestore, 'click', () => {
    if (!undoDocument) return
    clearDraftTimer()
    state = createEditorState(undoDocument)
    undoDocument = null
    clearArticleDraft(draftKey)
    hasLocalDraft = false
    hasUnsavedChanges = false
    renderDocument()
    renderRemoteState()
    renderTrack()
  })
  listen(retryRemote, 'click', () => { void retryBootstrap() })
  listen(root.querySelector<HTMLButtonElement>('[data-draft-action="restore"]')!, 'click', () => chooseDivergedDraft('restore'))
  listen(root.querySelector<HTMLButtonElement>('[data-draft-action="discard"]')!, 'click', () => chooseDivergedDraft('discard'))
  listen(reloadRemote, 'click', () => { void retryBootstrap() })
  listen(saveButton, 'click', () => requestSave('draft'))
  listen(publishButton, 'click', () => requestSave('preview'))
  listen(publishCancel, 'click', () => publishDialog.close())
  listen(publishConfirm, 'click', () => {
    if (!publishDialog.open) return
    publishDialog.close()
    void saveWithIntent(dialogIntent)
  })
  listen<MediaQueryListEvent>(VIEWPORT_QUERY, 'change', event => {
    viewState = reduceEditorView(viewState, { type: 'viewport', viewport: event.matches ? 'narrow' : 'wide' })
    renderVisibility()
    scheduleDraft(false)
  })

  applyOpenGroups(restoredUi.openGroups)
  renderDocument()
  renderVisibility()
  renderTrack()
  renderRemoteState()
  restoreBodyViewport(restoredUi)

  async function invalidateRemoteSession(generation: number): Promise<boolean> {
    if (destroyed || generation !== bootstrapGeneration) return false
    workbenchGeneration += 1
    resourceGeneration += 1
    tagCacheGeneration += 1
    mediaCacheGeneration += 1
    clearCommitStatus()
    pendingMediaViewport = null
    resourceIrreversible = false
    acceptedTagIds.clear()
    acceptedMedia.clear()
    await resourceHost.close('destroy')
    return !destroyed && generation === bootstrapGeneration
  }

  async function applyBootstrapResult(result: ArticleBootstrapState, generation: number): Promise<void> {
    if (!await invalidateRemoteSession(generation)) return

    if (result.kind === 'unavailable') {
      if (remoteMode === 'validating' && !hasLocalDraft && !hasUnsavedChanges && options.requestedPath !== null) {
        destroyWorkbench(false)
        showUnavailable(mappedErrorMessage(result.error, COPY.errors.articlesLoad))
        return
      }
      sessionHead = null
      remoteMode = 'unavailable'
      status.textContent = COPY.articleEditor.unavailableDraft
      renderRemoteState()
      return
    }

    if (result.kind === 'offline') {
      sessionHead = null
      remoteMode = 'offline'
      status.textContent = COPY.articleEditor.offlineDraft
      renderRemoteState()
      return
    }

    remoteDocument = cloneDocument(result.remote.document)
    originalPath = result.remote.originalPath
    draftKey = result.remote.draftKey
    baselineSource = result.remote.baselineSource ?? result.draft?.baselineSource ?? null
    sessionHead = result.remote.head
    setBaseline(result.remote.document)
    renderPublicationState()
    conflictBlocked = false
    undoDocument = null
    clearError()

    if (result.kind === 'diverged') {
      divergentDraft = result.draft
      remoteMode = 'diverged'
      status.textContent = COPY.articleEditor.divergedDraft
      renderRemoteState()
      renderValidation()
      beginResourceLoads(sessionHead)
      return
    }

    divergentDraft = undefined
    remoteMode = 'ready'
    if (result.restored) {
      undoDocument = cloneDocument(result.remote.document)
      status.textContent = COPY.articleEditor.restoredDraft
      persistLocalDraft()
    } else {
      status.textContent = options.readyText
    }
    renderRemoteState()
    renderValidation()
    renderPreview()
    beginResourceLoads(sessionHead)
  }

  const initialBootstrapGeneration = bootstrapGeneration
  const controller: WorkbenchController = {
    async applyInitialBootstrap(result): Promise<void> {
      try {
        await applyBootstrapResult(result, initialBootstrapGeneration)
      } finally {
        if (!destroyed && initialBootstrapGeneration === bootstrapGeneration) {
          bootstrapBusy = false
          renderRemoteState()
        }
      }
    },
    destroy: destroyWorkbench,
  }

  return controller
}

const session = await adminSessionReady
if (session && (session.kind === 'writable' || session.kind === 'readonly')) {
  const readonlyMode = session.kind === 'readonly'
  const shellStatus = readonlyMode
    ? COPY.session.readonlyCompact(session.role)
    : COPY.session.writableCompact(session.role)
  const requestedPath = new URLSearchParams(window.location.search).get('path')
  const client = new BlogRepositoryClient(session.session)
  const permissionClient = new GitDataClient(session.session)
  const permission = () => permissionClient.checkWritePermission()
  const articles = new OwnedArticleRepository(client, client, permission)
  const moments = new OwnedMomentRepository(client, client, permission)
  const tagsRepository = new OwnedTagRepository(client, client, articles, moments, permission)

  let originKey: string | undefined
  try {
    originKey = editorDraftKey(requestedPath)
  } catch {
    showUnavailable(requestedPath ? COPY.articleEditor.error(requestedPath) : COPY.errors.articlesLoad)
    mountAdminPage({ active: 'articles', title: COPY.articleEditor.workbench, content: root, statusText: shellStatus })
  }

  if (originKey !== undefined) {
  const retainedDraft = loadArticleDraft(originKey)
  const optimisticDocument = retainedDraft?.document
    ?? (requestedPath === null ? createDefaultEditorDocument(new Date()) : undefined)
  const bootstrap = bootstrapArticleEditor(requestedPath, client)
  showLoading()
  mountAdminPage({ active: 'articles', title: COPY.articleEditor.workbench, content: root, statusText: shellStatus })

  let controller: WorkbenchController | undefined
  let pageActive = true
  window.addEventListener('pagehide', () => {
    pageActive = false
    controller?.destroy(true)
  }, { once: true })
  if (optimisticDocument) {
    controller = mountWorkbench({
      document: optimisticDocument,
      draft: retainedDraft,
      readonlyMode,
      readyText: requestedPath ? COPY.articleEditor.readyLoaded(requestedPath) : COPY.articleEditor.readyNew,
      client,
      permissionClient,
      tagsRepository,
      bootstrap,
      requestedPath,
    })
  }

  void bootstrap.initial.then(async result => {
    if (!pageActive) return
    if (!controller) {
      if (result.kind === 'unavailable') {
        showUnavailable(mappedErrorMessage(result.error, COPY.errors.articlesLoad))
        return
      }
      const document = result.kind === 'diverged' ? result.remote.document : result.document
      controller = mountWorkbench({
        document,
        ...(result.kind === 'ready' && result.draft ? { draft: result.draft } : {}),
        readonlyMode,
        readyText: requestedPath ? COPY.articleEditor.readyLoaded(requestedPath) : COPY.articleEditor.readyNew,
        client,
        permissionClient,
        tagsRepository,
        bootstrap,
        requestedPath,
      })
    }
    await controller.applyInitialBootstrap(result)
  })
  }
}
