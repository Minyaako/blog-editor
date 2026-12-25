import { adminSessionReady, mountAdminPage } from '../../../app/bootstrap'
import { COPY, mappedErrorMessage } from '../../../app/copy'
import { renderMarkdownToolbar, handleMarkdownToolbarClick } from '../../../editor-resources/markdown-toolbar'
import { OwnedArticleRepository } from '../../../content/article-repository'
import { BlogRepositoryClient } from '../../../content/blog-repository-client'
import {
  MomentRepositoryError,
  OwnedMomentRepository,
  type LoadedMoment,
} from '../../../content/moment-repository'
import { MusicLibraryRepository } from '../../../content/music-library-repository'
import { OwnedTagRepository } from '../../../content/tag-repository'
import type { MusicLibrary } from '../../../contracts/music-library'
import {
  generateMomentId,
  momentBodyMediaIds,
  momentPathFor,
  serializeMomentDocument,
  type MomentContentPath,
  type MomentRecord,
} from '../../../contracts/moment'
import type { TagRecord } from '../../../contracts/tag'
import { ResourceHeadMismatchError, type ResourceCommit } from '../../../editor-resources/contracts'
import { createEditorDrawerShell } from '../../../editor-resources/editor-drawer-shell'
import {
  createEditorResourceHost,
  type EditorResourceCardHandle,
} from '../../../editor-resources/editor-resource-host'
import type { MediaResourceValue } from '../../../editor-resources/media-resource-card'
import { applyLinkCardCover, captureLinkCardCoverTarget, isLinkCardCoverUrl, LINK_CARD_COVER_CHANGED, LINK_CARD_COVER_HELP, LINK_CARD_COVER_UNAVAILABLE } from '../../../editor-resources/link-card-cover'
import type { EditorSemanticView } from '../../../editor-workbench/view-state'
import { applyTextareaTransaction, captureTextareaViewport, type TextareaViewportSnapshot } from '../../../editor-workbench/textarea-transaction'
import { GitDataClient } from '../../../github/git-data-client'
import { isSafePublicHttpsUrl, type EditorMediaRegistryEntry, type HostedLockAsset } from '../../../media/contracts'
import { GitMediaBridge } from '../../../media/git-media-bridge'
import { HostedUploadClient } from '../../../media/hosted-upload-client'
import { UploadServiceSessionClient } from '../../../media/upload-service-session'
import { TrackUploadClient } from '../../../music/track-upload-client'
import { MusicCoverClient } from '../../../music/music-cover-client'
import { HostedMediaStore } from '../../../media/pending-hosted-media'
import { PrepareClient } from '../../../media/prepare-client'
import { readEditorMediaRegistry } from '../../../media/registry-reader'
import { mountCommitStatusCard, type CommitStatusCardHandle } from '../../../publishing/commit-status-card'
import { COMPARE_URL } from '../../../publishing/status-service'
import { renderSafeMdxPreview } from '../../articles/editor/editor-preview'
import { installInlineSpoilers } from '../../../content/inline-spoiler-interaction'
import { watchPreview } from '../../articles/editor/pages-status'
import {
  applyMarkdownInsertion,
  applyMediaFigureInsertion,
  type MarkdownSyntax,
} from '../../articles/editor/editor-toolbar'
import { mountAttachmentSummaryCard } from './attachment-summary-card'
import {
  bootstrapMomentEditor,
  type MomentBootstrapState,
} from './editor-bootstrap'
import {
  clearMomentDraft,
  clearPendingNewMomentId,
  saveMomentDraft,
  savePendingNewMomentId,
  type StoredMomentDraftV2,
} from './editor-drafts'
import {
  cloneMomentEditorSnapshot,
  momentRecordFromSnapshot,
  reduceMomentEditorSnapshot,
  type MomentEditorAction,
  type MomentEditorSnapshot,
} from './editor-snapshot'
import {
  momentPreviewUrl,
  splitLocalDateTimeFraction,
  splitPublishedAt,
  type MomentFormIssue,
} from './editor-state'
import { galleryReferenceIssues } from './gallery-state'
import { momentTrackReferenceIssue, momentTrackSummary } from './track-state'
import './editor-page.css'

type SaveTrackPhase = 'idle' | 'submitting' | 'building' | 'preview' | 'failed' | 'conflict'
type RemoteMode = 'ready' | 'diverged' | 'offline' | 'unavailable'

interface ResourceCache<T extends { readonly id: string }> {
  parent: string
  entries: Map<string, T>
}

interface WorkbenchController {
  retryBootstrap(): Promise<void>
  destroy(persistDraft: boolean): void
}

const VIEWPORT_QUERY = window.matchMedia('(max-width: 960px)')
const rootElement = document.querySelector<HTMLElement>('#nc-root')
if (!rootElement) throw new Error('Moment workbench requires a #nc-root boundary')
const root: HTMLElement = rootElement

function isMomentPath(value: string | null): value is MomentContentPath {
  return typeof value === 'string' && /^src\/content\/moments\/\d{8}-\d{6}-[a-f0-9]{8}\.mdx$/.test(value)
}

function snapshotFromLoaded(
  loaded: LoadedMoment,
  ui: MomentEditorSnapshot['ui'],
): MomentEditorSnapshot {
  const publishedAt = splitPublishedAt(loaded.record.publishedAt)
  const local = splitLocalDateTimeFraction(publishedAt.localValue)
  return {
    path: loaded.path,
    expectedParent: loaded.expectedParent,
    persisted: true,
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
      gallery: (loaded.record.images ?? []).map(item => ({
        media: item.media,
        alt: item.alt,
        caption: item.caption ?? '',
      })),
    },
    ui: {
      view: { ...ui.view },
      selection: { ...ui.selection },
      bodyScrollTop: ui.bodyScrollTop,
      openAttachments: [...ui.openAttachments],
    },
  }
}

function setTabSelected(button: HTMLButtonElement, selected: boolean): void {
  button.setAttribute('aria-selected', String(selected))
  button.tabIndex = selected ? 0 : -1
}

function showLoading(): void {
  root.className = 'moment-editor-root'
  root.setAttribute('aria-label', COPY.momentEditor.workbench)
  root.innerHTML = `
    <section class="moment-editor-workbench moment-editor-workbench--loading content-editor" data-editor-loading>
      <div class="moment-editor-workbench__hero">
        <p class="eyebrow">${COPY.momentEditor.workbench}</p>
        <h2>${COPY.momentEditor.workbench}</h2>
        <p class="moment-editor-workbench__status" role="status">${COPY.momentEditor.loading}</p>
      </div>
    </section>
  `
}

function showUnavailable(message: string): void {
  root.className = 'moment-editor-root'
  root.setAttribute('aria-label', COPY.momentEditor.workbench)
  root.innerHTML = `
    <section class="moment-editor-workbench content-editor" data-editor-unavailable>
      <div class="moment-editor-workbench__hero">
        <p class="eyebrow">${COPY.momentEditor.workbench}</p>
        <h2>${COPY.momentEditor.workbench}</h2>
        <p class="moment-editor-workbench__alert" role="alert"></p>
      </div>
      <a class="moment-editor-workbench__back" href="/moments/">${COPY.momentEditor.back}</a>
    </section>
  `
  root.querySelector<HTMLElement>('[role="alert"]')!.textContent = message
}

function initialSnapshot(state: Exclude<MomentBootstrapState, { kind: 'unavailable' }>): MomentEditorSnapshot {
  if (state.kind === 'ready' || state.kind === 'offline') return cloneMomentEditorSnapshot(state.snapshot)
  return cloneMomentEditorSnapshot(state.draft.snapshot)
}

function mountWorkbench(options: {
  state: Exclude<MomentBootstrapState, { kind: 'unavailable' }>
  baselineSource: string | null
  readonlyMode: boolean
  requestedPath: MomentContentPath | null
  client: BlogRepositoryClient
  permissionClient: GitDataClient
  momentsRepository: OwnedMomentRepository
  tagsRepository: OwnedTagRepository
  musicRepository: MusicLibraryRepository
  bootstrap: ReturnType<typeof bootstrapMomentEditor>
}): WorkbenchController {
  let snapshot = initialSnapshot(options.state)
  snapshot = reduceMomentEditorSnapshot(snapshot, {
    type: 'view',
    action: { type: 'viewport', viewport: VIEWPORT_QUERY.matches ? 'narrow' : 'wide' },
  })
  let immutableLoaded = options.state.kind === 'ready' || options.state.kind === 'diverged'
    ? options.state.remote
    : undefined
  let baselineSource = options.baselineSource
  let remoteMode: RemoteMode = options.state.kind
  let recoveryDraft = options.requestedPath !== null && options.state.kind === 'ready' && options.state.restored
    ? options.state.draft
    : undefined
  let divergentDraft = options.state.kind === 'diverged' ? options.state.draft : undefined
  let saving = false
  let conflictBlocked = false
  let hasLocalDraft = options.state.kind === 'offline' || options.state.kind === 'diverged' || options.state.kind === 'ready' && options.state.restored
  let hasUnsavedChanges = hasLocalDraft
  let trackPhase: SaveTrackPhase = 'idle'
  let draftTimer: number | undefined
  let commitStatusCard: CommitStatusCardHandle | undefined
  let destroyed = false
  let workbenchGeneration = 0
  let resourceGeneration = 0
  let bootstrapGeneration = 0
  let bootstrapBusy = false
  let tagCacheGeneration = 0
  let mediaCacheGeneration = 0
  let tagCache: ResourceCache<TagRecord> | null = null
  let mediaCache: ResourceCache<EditorMediaRegistryEntry> | null = null
  let musicCache: ResourceCache<MusicLibrary['tracks'][number]> | null = null
  let musicUnavailable = false
  let tagStatusText = ''
  let mediaStatusText = ''
  const acceptedTagIds = new Set<string>()
  const acceptedMedia = new Map<string, EditorMediaRegistryEntry>()
  let baselineTagIds = new Set<string>()
  let baselineMediaIds = new Set<string>()
  let baselineTrackIds = new Set<string>()
  let pendingMediaViewport: TextareaViewportSnapshot | null = null
  let resourceDocumentViewport: TextareaViewportSnapshot | null = null
  let resourceReturnsToBody = false
  let resourceIrreversible = false
  let musicResourceBusy = false
  let musicResourcePending = false
  let activeGallerySync: (() => void) | null = null
  let activeAttachment: 'track' | 'gallery' | null = null
  let trackSummaryHandle: EditorResourceCardHandle | null = null
  let gallerySummaryHandle: EditorResourceCardHandle | null = null
  const lifecycleController = new AbortController()
  const animationFrames = new Set<number>()
  const readyText = options.requestedPath
    ? COPY.momentEditor.readyLoaded(options.requestedPath)
    : COPY.momentEditor.readyNew

  root.className = 'moment-editor-root'
  root.setAttribute('aria-label', COPY.momentEditor.workbench)
  root.innerHTML = `
    <section class="moment-editor-workbench content-editor" data-view="compose" data-remote-mode="${remoteMode}">
      <div class="moment-editor-workbench__hero">
        <div>
          <p class="eyebrow">${COPY.momentEditor.workbench}</p>
          <h2>${COPY.momentEditor.workbench}</h2>
        </div>
        <div class="moment-editor-workbench__remote-state">
          <p id="moment-editor-status" class="moment-editor-workbench__status" role="status" aria-live="polite"></p>
          <p class="moment-editor-workbench__remote-note" data-remote-note></p>
          <button type="button" class="moment-editor-workbench__quiet-action" data-retry-remote>${COPY.articleEditor.retryRemoteValidation}</button>
        </div>
      </div>
      <p id="moment-editor-alert" class="moment-editor-workbench__alert" role="alert" hidden></p>
      <ol class="moment-editor-workbench__track" aria-label="${COPY.momentEditor.track.label}">
        <li data-track-state="local-draft">${COPY.momentEditor.track.localDraft}</li>
        <li data-track-state="unsaved">${COPY.momentEditor.track.unsaved}</li>
        <li data-track-state="submitting">${COPY.momentEditor.track.submitting}</li>
        <li data-track-state="building">${COPY.momentEditor.track.building}</li>
        <li data-track-state="preview">${COPY.momentEditor.track.preview}</li>
        <li data-track-state="failed">${COPY.momentEditor.track.failed}</li>
        <li data-track-state="conflict">${COPY.momentEditor.track.conflict}</li>
      </ol>
      <section id="moment-editor-draft-decision" class="moment-editor-workbench__decision" role="group" aria-label="${COPY.momentEditor.draftDecision}" hidden>
        <p>${COPY.momentEditor.draftDecision}</p>
        <div class="moment-editor-workbench__decision-actions">
          <button type="button" data-draft-action="restore">${COPY.momentEditor.restoreDraft}</button>
          <button type="button" data-draft-action="discard">${COPY.momentEditor.discardDraft}</button>
        </div>
      </section>
      <header class="moment-editor-workbench__bar" aria-label="${COPY.momentEditor.workbench}">
        <a class="moment-editor-workbench__back" href="/moments/">${COPY.momentEditor.back}</a>
        <div class="moment-editor-workbench__modes" aria-label="${COPY.momentEditor.tablist}">
          <button type="button" class="moment-editor-workbench__mode" data-editor-view="compose">${COPY.momentEditor.compose}</button>
          <button type="button" class="moment-editor-workbench__mode" data-editor-view="split">${COPY.momentEditor.split}</button>
          <button type="button" class="moment-editor-workbench__mode" data-editor-view="preview">${COPY.momentEditor.preview}</button>
        </div>
        <div class="moment-editor-workbench__actions">
          <button type="button" id="moment-editor-draft" class="moment-editor-workbench__save">${COPY.momentEditor.draft}</button>
          <button type="button" id="moment-editor-publish" class="moment-editor-workbench__publish">${COPY.momentEditor.publishPreview}</button>
        </div>
        <span id="moment-editor-confirmed-commit" hidden></span>
        <div id="moment-editor-commit-status" class="moment-editor-workbench__commit-status" hidden></div>
      </header>
      <nav class="moment-editor-workbench__tabs">
        <button id="moment-editor-tab-metadata" type="button" class="moment-editor-workbench__tab" data-editor-panel="metadata">${COPY.momentEditor.metadata}</button>
        <button id="moment-editor-tab-body" type="button" class="moment-editor-workbench__tab" data-editor-panel="compose">${COPY.momentEditor.body}</button>
        <button id="moment-editor-tab-preview" type="button" class="moment-editor-workbench__tab" data-editor-panel="preview">${COPY.momentEditor.previewPanel}</button>
      </nav>
      <div class="moment-editor-workbench__layout">
        <section id="moment-editor-panel-metadata" class="moment-editor-workbench__panel moment-editor-workbench__panel--metadata" data-panel-kind="metadata">
          <h3>${COPY.momentEditor.metadata}</h3>
          <div class="moment-editor-workbench__field"><label for="moment-editor-id">${COPY.momentEditor.id}</label><input id="moment-editor-id" type="text" disabled /><button type="button" id="moment-editor-regenerate-id">${COPY.momentEditor.regenerateId}</button><small>${COPY.momentEditor.regenerateIdHelp}</small></div>
          <div class="moment-editor-workbench__field"><label for="moment-editor-title">${COPY.momentEditor.title}</label><input id="moment-editor-title" type="text" data-admin-write /></div>
          <div class="moment-editor-workbench__field"><label for="moment-editor-published-at">${COPY.momentEditor.publishedAt}</label><input id="moment-editor-published-at" type="datetime-local" step="1" data-admin-write /></div>
          <div class="moment-editor-workbench__field"><label for="moment-editor-published-at-fraction">${COPY.momentEditor.publishedAtFraction}</label><input id="moment-editor-published-at-fraction" type="text" inputmode="numeric" data-admin-write /></div>
          <div class="moment-editor-workbench__field"><label for="moment-editor-zone">${COPY.momentEditor.zone}</label><input id="moment-editor-zone" type="text" data-admin-write /></div>
          <section class="moment-editor-workbench__selector">
            <div class="moment-editor-workbench__selector-bar"><h4>${COPY.momentEditor.tags}</h4><button type="button" id="moment-editor-tags-button">${COPY.momentEditor.tagsButton}</button></div>
            <p class="moment-editor-workbench__resource-status" data-resource-status="tag" role="status"></p>
            <div id="moment-editor-tag-summary" class="moment-editor-workbench__selected-list"></div>
          </section>
          <div class="moment-editor-workbench__checks"><label><input id="moment-editor-pinned" type="checkbox" data-admin-write /> ${COPY.momentEditor.pinned}</label></div>
          <div class="moment-editor-workbench__field"><label for="moment-editor-content-warning">${COPY.momentEditor.contentWarning}</label><input id="moment-editor-content-warning" type="text" data-admin-write /></div>
          <div class="moment-editor-workbench__validation"><h4>${COPY.momentEditor.validationHeading}</h4><ul id="moment-editor-validation-list" class="moment-editor-workbench__issues"></ul></div>
        </section>
        <section id="moment-editor-panel-body" class="moment-editor-workbench__panel moment-editor-workbench__panel--body" data-panel-kind="compose">
          <h3>${COPY.momentEditor.body}</h3>
          ${renderMarkdownToolbar('moment')}
          <div class="moment-editor-workbench__field moment-editor-workbench__field--body"><label for="moment-editor-body">${COPY.momentEditor.body}</label><textarea id="moment-editor-body" rows="24" data-admin-write placeholder="${COPY.momentEditor.bodyPlaceholder}"></textarea></div>
        </section>
        <section id="moment-editor-panel-preview" class="moment-editor-workbench__panel moment-editor-workbench__panel--preview" data-panel-kind="preview">
          <h3>${COPY.momentEditor.previewPanel}</h3>
          <div class="moment-editor-workbench__preview-region" role="region" aria-label="${COPY.momentEditor.previewPanel}" tabindex="0">
            <ul id="moment-editor-preview-issues" class="moment-editor-workbench__issues"></ul>
            <div id="moment-editor-preview" class="moment-editor-workbench__preview"></div>
          </div>
        </section>
      </div>
      <section class="moment-editor-workbench__attachments" aria-labelledby="moment-editor-attachments-title">
        <div class="moment-editor-workbench__attachments-heading">
          <h3 id="moment-editor-attachments-title">${COPY.momentEditor.attachments.title}</h3>
          <p class="moment-editor-workbench__hint">${COPY.momentEditor.gallery.help}</p>
        </div>
        <div class="moment-editor-workbench__attachment-grid">
          <div data-attachment-host="track"></div>
          <div data-attachment-host="gallery"></div>
        </div>
        <p class="moment-editor-workbench__resource-status" data-resource-status="media" role="status"></p>
      </section>
      <dialog id="moment-editor-publish-dialog" class="moment-editor-workbench__dialog" aria-labelledby="moment-editor-publish-title">
        <div class="moment-editor-workbench__dialog-head"><h3 id="moment-editor-publish-title">${COPY.momentEditor.publishTitle}</h3></div>
        <p>${COPY.momentEditor.publishWarning}</p>
        <div class="moment-editor-workbench__dialog-actions"><button type="button" data-publish-cancel>${COPY.momentEditor.publishCancel}</button><button type="button" class="moment-editor-workbench__publish" data-publish-confirm>${COPY.momentEditor.publishConfirm}</button></div>
      </dialog>
    </section>
  `

  const workbench = root.querySelector<HTMLElement>('.moment-editor-workbench')!
  const status = root.querySelector<HTMLElement>('#moment-editor-status')!
  const remoteNote = root.querySelector<HTMLElement>('[data-remote-note]')!
  const retryRemote = root.querySelector<HTMLButtonElement>('[data-retry-remote]')!
  const alert = root.querySelector<HTMLElement>('#moment-editor-alert')!
  const draftDecision = root.querySelector<HTMLElement>('#moment-editor-draft-decision')!
  const restoreDraftButton = root.querySelector<HTMLButtonElement>('[data-draft-action="restore"]')!
  const discardDraftButton = root.querySelector<HTMLButtonElement>('[data-draft-action="discard"]')!
  const idInput = root.querySelector<HTMLInputElement>('#moment-editor-id')!
  const regenerateIdButton = root.querySelector<HTMLButtonElement>('#moment-editor-regenerate-id')!
  const titleInput = root.querySelector<HTMLInputElement>('#moment-editor-title')!
  const publishedAtInput = root.querySelector<HTMLInputElement>('#moment-editor-published-at')!
  const publishedAtFractionInput = root.querySelector<HTMLInputElement>('#moment-editor-published-at-fraction')!
  const zoneInput = root.querySelector<HTMLInputElement>('#moment-editor-zone')!
  const pinnedInput = root.querySelector<HTMLInputElement>('#moment-editor-pinned')!
  const contentWarningInput = root.querySelector<HTMLInputElement>('#moment-editor-content-warning')!
  const tagButton = root.querySelector<HTMLButtonElement>('#moment-editor-tags-button')!
  const tagSummary = root.querySelector<HTMLElement>('#moment-editor-tag-summary')!
  const tagStatus = root.querySelector<HTMLElement>('[data-resource-status="tag"]')!
  const mediaStatus = root.querySelector<HTMLElement>('[data-resource-status="media"]')!
  const bodyInput = root.querySelector<HTMLTextAreaElement>('#moment-editor-body')!
  const mediaButton = root.querySelector<HTMLButtonElement>('#moment-editor-media-button')!
  const linkCardCoverButton = root.querySelector<HTMLButtonElement>('#moment-editor-link-card-cover-button')!
  const validationList = root.querySelector<HTMLElement>('#moment-editor-validation-list')!
  const preview = root.querySelector<HTMLElement>('#moment-editor-preview')!
  const disposeSpoilers = installInlineSpoilers(preview)
  const previewRegion = root.querySelector<HTMLElement>('.moment-editor-workbench__preview-region')!
  const previewIssues = root.querySelector<HTMLElement>('#moment-editor-preview-issues')!
  const attachments = root.querySelector<HTMLElement>('.moment-editor-workbench__attachments')!
  const trackHost = root.querySelector<HTMLElement>('[data-attachment-host="track"]')!
  const galleryHost = root.querySelector<HTMLElement>('[data-attachment-host="gallery"]')!
  const draftButton = root.querySelector<HTMLButtonElement>('#moment-editor-draft')!
  const publishButton = root.querySelector<HTMLButtonElement>('#moment-editor-publish')!
  const confirmedCommit = root.querySelector<HTMLElement>('#moment-editor-confirmed-commit')!
  const commitStatusHost = root.querySelector<HTMLElement>('#moment-editor-commit-status')!
  const publishDialog = root.querySelector<HTMLDialogElement>('#moment-editor-publish-dialog')!
  const publishConfirm = root.querySelector<HTMLButtonElement>('[data-publish-confirm]')!
  const publishCancel = root.querySelector<HTMLButtonElement>('[data-publish-cancel]')!
  const tabs = [...root.querySelectorAll<HTMLButtonElement>('[data-editor-panel]')]
  const viewButtons = [...root.querySelectorAll<HTMLButtonElement>('[data-editor-view]')]
  const panels = [...root.querySelectorAll<HTMLElement>('[data-panel-kind]')]
  const markdownButtons = [...root.querySelectorAll<HTMLButtonElement>('[data-markdown-syntax]')]
  const tabsNav = root.querySelector<HTMLElement>('.moment-editor-workbench__tabs')!
  const directWriteControls: Array<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement> = [
    titleInput, publishedAtInput, publishedAtFractionInput, zoneInput, pinnedInput,
    contentWarningInput, bodyInput, mediaButton, linkCardCoverButton, ...markdownButtons,
  ]

  const bridge = new GitMediaBridge({ git: options.permissionClient, prepare: new PrepareClient() })
  const uploadSession = new UploadServiceSessionClient()
  const upload = new HostedUploadClient({ session: uploadSession })
  const trackUpload = new TrackUploadClient({ session: uploadSession })
  const musicCover = new MusicCoverClient({ session: uploadSession })
  const pendingStore = new HostedMediaStore({ storage: window.localStorage })
  const shell = createEditorDrawerShell({
    id: 'moment-editor-resource-drawer',
    title: COPY.momentEditor.tagsButton,
    background: [workbench],
    canClose: (reason) => {
      if (musicResourceBusy && reason !== 'destroy') return false
      activeGallerySync?.()
      const requiresConfirmation = (resourceIrreversible || musicResourcePending) && reason !== 'confirm' && reason !== 'destroy'
      const allowed = !requiresConfirmation || window.confirm(COPY.articleEditor.resourceCloseConfirm)
      if (allowed) {
        const returningAttachment = activeAttachment
        activeAttachment = null
        snapshot = reduceMomentEditorSnapshot(snapshot, { type: 'attachments', openAttachments: [] })
        resourceGeneration += 1
        resourceIrreversible = false
        activeGallerySync = null
        const viewport = resourceDocumentViewport
        const focusBody = resourceReturnsToBody
        resourceDocumentViewport = null
        resourceReturnsToBody = false
        if (viewport) scheduleAnimationFrame(() => {
          if (focusBody) bodyInput.focus({ preventScroll: true })
          bodyInput.setSelectionRange(viewport.selection.start, viewport.selection.end, viewport.selection.direction ?? 'none')
          bodyInput.scrollTop = viewport.scrollTop
        })
        if (returningAttachment) scheduleAnimationFrame(() => {
          renderAttachmentSummaries()
          const host = returningAttachment === 'track' ? trackHost : galleryHost
          host.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })
        })
      }
      return allowed
    },
  })
  const resourceHost = createEditorResourceHost(shell)

  function setBaseline(record: MomentRecord): void {
    baselineTagIds = new Set(record.tags)
    baselineMediaIds = new Set((record.images ?? []).map(item => item.media))
    for (const id of momentBodyMediaIds(record.body) ?? []) baselineMediaIds.add(id)
    baselineTrackIds = new Set(record.track ? [record.track] : [])
  }

  function clearBaseline(): void {
    baselineTagIds = new Set()
    baselineMediaIds = new Set()
    baselineTrackIds = new Set()
  }

  if (immutableLoaded && snapshot.persisted) setBaseline(immutableLoaded.record)

  function isCurrentWorkbench(generation: number): boolean {
    return !destroyed && generation === workbenchGeneration
  }

  function isCurrentResource(workbenchId: number, resourceId: number, parent: string): boolean {
    return isCurrentWorkbench(workbenchId)
      && resourceId === resourceGeneration
      && snapshot.expectedParent === parent
  }

  function scheduleAnimationFrame(callback: () => void): void {
    const frame = window.requestAnimationFrame(() => {
      animationFrames.delete(frame)
      if (!destroyed) callback()
    })
    animationFrames.add(frame)
  }

  function listen<EventValue extends Event>(
    target: EventTarget,
    type: string,
    listener: (event: EventValue) => void,
  ): void {
    target.addEventListener(type, listener as EventListener, { signal: lifecycleController.signal })
  }

  function clearDraftTimer(): void {
    if (draftTimer === undefined) return
    window.clearTimeout(draftTimer)
    draftTimer = undefined
  }

  function draftPayload(): StoredMomentDraftV2 {
    return {
      version: 2,
      originKey: `example-owner/example-blog:editor-preview:${snapshot.fields.id}`,
      snapshot: cloneMomentEditorSnapshot(snapshot),
      baselineSource,
      savedAt: new Date().toISOString(),
    }
  }

  function persistLocalDraft(): void {
    saveMomentDraft(draftPayload())
    if (snapshot.persisted) clearPendingNewMomentId(snapshot.fields.id)
    else savePendingNewMomentId(snapshot.fields.id)
    hasLocalDraft = true
    renderTrack()
  }

  function scheduleDraft(documentChanged = true): void {
    if (destroyed) return
    if (documentChanged) {
      resetCommitStatus()
      hasUnsavedChanges = true
    }
    clearDraftTimer()
    draftTimer = window.setTimeout(() => {
      draftTimer = undefined
      if (!destroyed) persistLocalDraft()
    }, 250)
    renderTrack()
    renderSaveState()
  }

  function flushPendingDraft(): void {
    const hadPending = draftTimer !== undefined
    clearDraftTimer()
    captureBodyUi()
    if (hadPending || hasUnsavedChanges || hasLocalDraft) persistLocalDraft()
  }

  function destroyWorkbench(persistDraft: boolean): void {
    if (destroyed) return
    disposeSpoilers()
    activeGallerySync?.()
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
    trackSummaryHandle?.destroy()
    trackSummaryHandle = null
    gallerySummaryHandle?.destroy()
    gallerySummaryHandle = null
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

  function renderRemoteState(): void {
    workbench.dataset.remoteMode = remoteMode
    const remoteUnavailable = snapshot.expectedParent === null
    remoteNote.hidden = !remoteUnavailable
    remoteNote.textContent = remoteMode === 'offline'
      ? COPY.articleEditor.offlineDraft
      : COPY.articleEditor.remoteUnavailableRequired
    retryRemote.hidden = !remoteUnavailable
    retryRemote.disabled = bootstrapBusy
    draftDecision.hidden = recoveryDraft === undefined && divergentDraft === undefined
    renderSaveState()
  }

  function editingBlocked(): boolean {
    return options.readonlyMode || saving || bootstrapBusy || conflictBlocked || recoveryDraft !== undefined || divergentDraft !== undefined
  }

  function renderSaveState(): void {
    const blocked = editingBlocked()
    regenerateIdButton.hidden = snapshot.persisted
    regenerateIdButton.disabled = blocked || snapshot.persisted
    for (const control of directWriteControls) {
      control.disabled = blocked
      control.title = options.readonlyMode ? COPY.session.readonlyControl : ''
    }
    const remoteBlocked = blocked || snapshot.expectedParent === null
    tagButton.disabled = remoteBlocked
    linkCardCoverButton.disabled = remoteBlocked
    draftButton.disabled = blocked
    publishButton.disabled = remoteBlocked
    draftButton.title = options.readonlyMode ? COPY.session.readonlyControl : ''
    publishButton.title = options.readonlyMode
      ? COPY.session.readonlyControl
      : snapshot.expectedParent === null
        ? COPY.articleEditor.remoteValidationRequired
        : ''
  }

  function applyTabSemantics(): void {
    const narrow = snapshot.ui.view.viewport === 'narrow'
    if (narrow) {
      tabsNav.setAttribute('role', 'tablist')
      tabsNav.setAttribute('aria-label', COPY.momentEditor.tablist)
    } else {
      tabsNav.removeAttribute('role')
      tabsNav.removeAttribute('aria-label')
    }
    for (const tab of tabs) {
      const panel = tab.dataset.editorPanel
      if (narrow && panel) {
        tab.setAttribute('role', 'tab')
        tab.setAttribute('aria-controls', panel === 'compose' ? 'moment-editor-panel-body' : `moment-editor-panel-${panel}`)
        setTabSelected(tab, panel === snapshot.ui.view.current)
      } else {
        tab.removeAttribute('role')
        tab.removeAttribute('aria-controls')
        tab.removeAttribute('aria-selected')
        tab.tabIndex = -1
      }
    }
    for (const panel of panels) {
      if (narrow) {
        panel.setAttribute('role', 'tabpanel')
        const kind = panel.dataset.panelKind
        panel.setAttribute('aria-labelledby', kind === 'compose' ? 'moment-editor-tab-body' : `moment-editor-tab-${kind}`)
      } else {
        panel.removeAttribute('role')
        panel.removeAttribute('aria-labelledby')
      }
    }
  }

  function renderVisibility(): void {
    const view = snapshot.ui.view
    workbench.dataset.view = view.current
    for (const button of viewButtons) button.setAttribute('aria-pressed', String(button.dataset.editorView === view.current))
    applyTabSemantics()
    for (const panel of panels) {
      const kind = panel.dataset.panelKind as 'metadata' | 'compose' | 'preview'
      panel.hidden = view.viewport === 'narrow'
        ? kind !== view.current
        : view.current === 'split'
          ? false
          : view.current === 'compose'
            ? kind === 'preview'
            : kind !== view.current
    }
    attachments.hidden = view.viewport === 'narrow'
      ? view.current !== 'metadata'
      : view.current === 'preview'
  }

  function registeredTagIds(): Set<string> {
    const ids = new Set(baselineTagIds)
    for (const id of acceptedTagIds) ids.add(id)
    if (tagCache?.parent === snapshot.expectedParent) for (const id of tagCache.entries.keys()) ids.add(id)
    return ids
  }

  function registeredMediaIds(): Set<string> {
    const ids = new Set(baselineMediaIds)
    for (const id of acceptedMedia.keys()) ids.add(id)
    if (mediaCache?.parent === snapshot.expectedParent) for (const id of mediaCache.entries.keys()) ids.add(id)
    return ids
  }

  function registeredTrackIds(): Set<string> {
    const ids = new Set(baselineTrackIds)
    if (musicCache?.parent === snapshot.expectedParent) for (const id of musicCache.entries.keys()) ids.add(id)
    return ids
  }

  function currentMediaMap(): ReadonlyMap<string, EditorMediaRegistryEntry> {
    const entries = new Map<string, EditorMediaRegistryEntry>()
    if (mediaCache?.parent === snapshot.expectedParent) {
      for (const [id, entry] of mediaCache.entries) entries.set(id, entry)
    }
    for (const [id, entry] of acceptedMedia) entries.set(id, entry)
    return entries
  }

  function currentValidation(): { readonly record?: MomentRecord; readonly issues: readonly MomentFormIssue[] } {
    const base = momentRecordFromSnapshot(snapshot, registeredTagIds())
    const mediaIds = registeredMediaIds()
    const issues = [
      ...base.issues,
      ...galleryReferenceIssues(snapshot.fields.gallery, mediaIds),
    ]
    if (base.record) {
      const figures = momentBodyMediaIds(base.record.body)
      if (figures === null) {
        issues.push({ code: 'MDX_UNSAFE', path: 'body', message: COPY.momentEditor.validationMessages.unsafeMdx })
      } else {
        for (const id of figures) {
          if (mediaIds.has(id)) continue
          issues.push({ code: 'MOMENT_MEDIA_UNKNOWN', path: 'body', message: COPY.momentEditor.validationMessages.figureUnknown(id) })
          break
        }
      }
    }
    const trackIssue = momentTrackReferenceIssue(snapshot.fields.trackId, registeredTrackIds())
    if (trackIssue) issues.push(trackIssue)
    const unique = issues.filter((candidate, index) => issues.findIndex(existing => (
      existing.code === candidate.code && existing.path === candidate.path
    )) === index)
    return unique.length === 0 ? { record: base.record, issues: [] } : { issues: unique }
  }

  function renderTagSummary(): void {
    tagSummary.replaceChildren()
    if (snapshot.fields.tags.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'moment-editor-workbench__hint'
      empty.textContent = COPY.momentEditor.noTagsSelected
      tagSummary.append(empty)
      return
    }
    for (const id of snapshot.fields.tags) {
      const pill = document.createElement('span')
      pill.className = 'moment-editor-workbench__pill'
      pill.textContent = id
      tagSummary.append(pill)
    }
  }

  function renderAttachmentSummaries(): void {
    trackSummaryHandle?.destroy()
    trackSummaryHandle = null
    gallerySummaryHandle?.destroy()
    gallerySummaryHandle = null
    trackHost.replaceChildren()
    galleryHost.replaceChildren()
    const library = musicCache?.parent === snapshot.expectedParent
      ? { version: 1 as const, enabled: true, groups: [], tracks: [...musicCache.entries.values()] }
      : undefined
    trackSummaryHandle = mountAttachmentSummaryCard(trackHost, {
      kind: 'track',
      readonly: options.readonlyMode,
      disabled: editingBlocked() || snapshot.expectedParent === null || musicUnavailable,
      ...(snapshot.fields.trackId ? { track: momentTrackSummary(snapshot.fields.trackId, library) } : {}),
      ...(musicUnavailable ? { error: COPY.momentEditor.attachments.musicUnavailable } : {}),
      onOpen: () => { void openMusicResource() },
      onRemove: () => {
        snapshot = reduceMomentEditorSnapshot(snapshot, { type: 'track' })
        scheduleDraft()
        renderAttachmentSummaries()
        renderValidation()
      },
    })
    gallerySummaryHandle = mountAttachmentSummaryCard(galleryHost, {
      kind: 'gallery',
      readonly: options.readonlyMode,
      disabled: editingBlocked(),
      canDropFile: () => !editingBlocked() && snapshot.expectedParent !== null,
      images: snapshot.fields.gallery,
      resolveMedia: id => currentMediaMap().get(id),
      onOpen: () => { void openGalleryResource() },
      onDropFile: file => { void openGalleryResource(file) },
      onRemove: () => {
        for (let index = snapshot.fields.gallery.length - 1; index >= 0; index -= 1) {
          snapshot = reduceMomentEditorSnapshot(snapshot, { type: 'gallery', action: { type: 'remove', index } })
        }
        scheduleDraft()
        renderAttachmentSummaries()
        renderValidation()
      },
    })
  }

  function renderPreview(): void {
    const rendered = renderSafeMdxPreview(snapshot.fields.body, {}, currentMediaMap())
    preview.innerHTML = rendered.html
    previewIssues.replaceChildren(...rendered.issues.map(issue => {
      const item = document.createElement('li')
      item.textContent = issue.message
      return item
    }))
  }

  function renderValidation(issues = currentValidation().issues): void {
    validationList.replaceChildren(...issues.map(issue => {
      const item = document.createElement('li')
      item.textContent = issue.message
      return item
    }))
  }

  function populateFields(): void {
    idInput.value = snapshot.fields.id
    titleInput.value = snapshot.fields.title
    publishedAtInput.value = snapshot.fields.publishedAtLocal
    publishedAtFractionInput.value = snapshot.fields.publishedAtFraction
    zoneInput.value = snapshot.fields.publishedAtZone
    pinnedInput.checked = snapshot.fields.pinned
    contentWarningInput.value = snapshot.fields.contentWarning
    bodyInput.value = snapshot.fields.body
    renderTagSummary()
    renderAttachmentSummaries()
    renderPreview()
    renderValidation()
  }

  function showError(error: unknown, fallback: string = COPY.common.unavailable): void {
    alert.hidden = false
    alert.textContent = mappedErrorMessage(error, fallback)
  }

  function clearError(): void {
    alert.hidden = true
    alert.textContent = ''
  }

  function captureBodyUi(): void {
    const viewport = captureTextareaViewport(bodyInput)
    snapshot = reduceMomentEditorSnapshot(snapshot, { type: 'selection', selection: viewport.selection })
    snapshot = reduceMomentEditorSnapshot(snapshot, { type: 'scroll', bodyScrollTop: viewport.scrollTop })
  }

  function restoreBodyUi(): void {
    scheduleAnimationFrame(() => {
      const length = bodyInput.value.length
      bodyInput.setSelectionRange(
        Math.min(snapshot.ui.selection.start, length),
        Math.min(snapshot.ui.selection.end, length),
        snapshot.ui.selection.direction ?? 'none',
      )
      bodyInput.scrollTop = snapshot.ui.bodyScrollTop
    })
  }

  function resetCommitStatus(): void {
    commitStatusCard?.abort()
    commitStatusHost.hidden = true
    if (trackPhase === 'building' || trackPhase === 'preview' || trackPhase === 'failed') trackPhase = 'idle'
  }

  function showCommitStatus(commit: string, contentUrl: string): void {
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
        if (snapshot.expectedParent !== previewState.confirmedCommit) return
        if (previewState.status === 'success') trackPhase = 'preview'
        else if (previewState.status === 'failure') trackPhase = 'failed'
        else trackPhase = 'building'
        renderTrack()
      },
    })
  }

  function promoteCaches(previousHead: string, nextHead: string): void {
    if (tagCache?.parent === previousHead) tagCache.parent = nextHead
    if (mediaCache?.parent === previousHead) mediaCache.parent = nextHead
    if (musicCache?.parent === previousHead) musicCache.parent = nextHead
  }

  async function loadTagCache(parent: string): Promise<void> {
    const workbenchId = workbenchGeneration
    const generation = ++tagCacheGeneration
    tagStatusText = COPY.tags.loading
    tagStatus.textContent = tagStatusText
    try {
      const tags = await options.tagsRepository.list(parent)
      if (!isCurrentWorkbench(workbenchId) || generation !== tagCacheGeneration || snapshot.expectedParent !== parent) return
      tagCache = { parent, entries: new Map(tags.map(tag => [tag.id, { ...tag, aliases: [...tag.aliases] }])) }
      tagStatusText = COPY.articleEditor.tagCacheReady(tags.length)
    } catch {
      if (isCurrentWorkbench(workbenchId) && generation === tagCacheGeneration && snapshot.expectedParent === parent) {
        tagStatusText = COPY.articleEditor.tagCacheUnavailable
      }
    } finally {
      if (isCurrentWorkbench(workbenchId) && generation === tagCacheGeneration) {
        tagStatus.textContent = tagStatusText
        renderValidation()
      }
    }
  }

  async function loadMediaCache(parent: string): Promise<void> {
    const workbenchId = workbenchGeneration
    const generation = ++mediaCacheGeneration
    mediaStatusText = COPY.resourceCards.media.loading
    mediaStatus.textContent = mediaStatusText
    try {
      const registry = await readEditorMediaRegistry({
        getBranchHead: async () => parent,
        readText: (path, ref) => options.permissionClient.readText(path, ref),
      })
      if (!isCurrentWorkbench(workbenchId) || generation !== mediaCacheGeneration || snapshot.expectedParent !== parent) return
      mediaCache = { parent, entries: new Map(registry.entries.map(entry => [entry.id, entry])) }
      mediaStatusText = COPY.articleEditor.mediaCacheReady(registry.entries.length)
      renderPreview()
      if (activeAttachment === null) renderAttachmentSummaries()
    } catch {
      if (isCurrentWorkbench(workbenchId) && generation === mediaCacheGeneration && snapshot.expectedParent === parent) {
        mediaStatusText = COPY.articleEditor.mediaCacheUnavailable
      }
    } finally {
      if (isCurrentWorkbench(workbenchId) && generation === mediaCacheGeneration) {
        mediaStatus.textContent = mediaStatusText
        renderValidation()
      }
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
    showError(error, COPY.moments.conflict)
    status.textContent = COPY.moments.conflict
    renderSaveState()
    void resourceHost.close('destroy')
    throw error
  }

  function acceptTagReceipt(receipt: ResourceCommit<TagRecord>): void {
    const previousHead = snapshot.expectedParent
    if (previousHead === null) throw new Error(COPY.articleEditor.remoteValidationRequired)
    try {
      snapshot = reduceMomentEditorSnapshot(snapshot, { type: 'resource-commit', receipt })
    } catch (error) {
      if (error instanceof ResourceHeadMismatchError) return markResourceConflict(error)
      throw error
    }
    promoteCaches(previousHead, receipt.commit)
    acceptedTagIds.add(receipt.value.id)
    if (tagCache?.parent === receipt.commit) tagCache.entries.set(receipt.value.id, receipt.value)
    resourceIrreversible = true
    persistLocalDraft()
    renderTagSummary()
    renderValidation()
    renderRemoteState()
    beginResourceLoads(receipt.commit)
  }

  function acceptMediaReceipt(receipt: ResourceCommit<HostedLockAsset>): void {
    const previousHead = snapshot.expectedParent
    if (previousHead === null) throw new Error(COPY.articleEditor.remoteValidationRequired)
    try {
      snapshot = reduceMomentEditorSnapshot(snapshot, { type: 'resource-commit', receipt })
    } catch (error) {
      if (error instanceof ResourceHeadMismatchError) return markResourceConflict(error)
      throw error
    }
    promoteCaches(previousHead, receipt.commit)
    acceptedMedia.set(receipt.value.id, receipt.value)
    if (mediaCache?.parent === receipt.commit) mediaCache.entries.set(receipt.value.id, receipt.value)
    resourceIrreversible = true
    persistLocalDraft()
    renderPreview()
    if (activeAttachment === null) renderAttachmentSummaries()
    renderValidation()
    renderRemoteState()
    beginResourceLoads(receipt.commit)
  }

  function applyTagSelection(tagIds: readonly string[]): void {
    const trustedTagIds = registeredTagIds()
    if (tagIds.some(id => !trustedTagIds.has(id))) {
      throw new Error(COPY.momentEditor.validationMessages.tagUnknown)
    }
    snapshot = reduceMomentEditorSnapshot(snapshot, { type: 'tags', tags: tagIds })
    resourceIrreversible = false
    scheduleDraft()
    renderTagSummary()
    renderValidation()
  }

  function applyMediaSelection(value: MediaResourceValue): void {
    acceptedMedia.set(value.entry.id, value.entry)
    if (value.purpose !== 'article-figure') return
    if (pendingMediaViewport) {
      bodyInput.setSelectionRange(
        pendingMediaViewport.selection.start,
        pendingMediaViewport.selection.end,
        pendingMediaViewport.selection.direction ?? 'forward',
      )
      bodyInput.scrollTop = pendingMediaViewport.scrollTop
    }
    const insertion = applyTextareaTransaction(bodyInput, selection => applyMediaFigureInsertion(
      bodyInput.value,
      selection,
      {
        ...value.figure,
        ...('rights' in value.entry && value.entry.rights ? { credit: value.entry.rights } : {}),
        ...('sourceUrl' in value.entry && value.entry.sourceUrl && isSafePublicHttpsUrl(value.entry.sourceUrl)
          ? { sourceUrl: value.entry.sourceUrl }
          : {}),
      },
    ))
    snapshot = reduceMomentEditorSnapshot(snapshot, { type: 'field', field: 'body', value: insertion.value })
    captureBodyUi()
    pendingMediaViewport = null
    resourceDocumentViewport = captureTextareaViewport(bodyInput)
    resourceReturnsToBody = true
    resourceIrreversible = false
    scheduleDraft()
    renderPreview()
    renderValidation()
  }

  function galleryDispatch(action: MomentEditorAction): void {
    snapshot = reduceMomentEditorSnapshot(snapshot, action)
    scheduleDraft()
    renderValidation()
  }

  async function openTagResource(): Promise<void> {
    if (snapshot.expectedParent === null || tagButton.disabled) return
    const workbenchId = workbenchGeneration
    const generation = ++resourceGeneration
    let parent = snapshot.expectedParent
    resourceIrreversible = false
    resourceDocumentViewport = captureTextareaViewport(bodyInput)
    resourceReturnsToBody = false
    await resourceHost.open({
      key: 'moment-tags',
      trigger: tagButton,
      title: COPY.momentEditor.tagsButton,
      load: () => import('../../../editor-resources/tag-resource-card'),
      props: {
        repository: options.tagsRepository,
        expectedParent: parent,
        selected: snapshot.fields.tags,
        readonly: options.readonlyMode,
      },
      onResult: result => {
        if (!isCurrentResource(workbenchId, generation, parent)) return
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

  async function openMediaResource(purpose: 'article-figure' | 'link-card-cover' = 'article-figure'): Promise<void> {
    const trigger = purpose === 'link-card-cover' ? linkCardCoverButton : mediaButton
    if (snapshot.expectedParent === null || trigger.disabled) return
    const cardTarget = purpose === 'link-card-cover' ? captureLinkCardCoverTarget(bodyInput.value, captureTextareaViewport(bodyInput).selection) : null
    if (purpose === 'link-card-cover' && !cardTarget) {
      showError(null, LINK_CARD_COVER_HELP)
      return
    }
    const workbenchId = workbenchGeneration
    const generation = ++resourceGeneration
    let parent = snapshot.expectedParent
    resourceIrreversible = false
    pendingMediaViewport = captureTextareaViewport(bodyInput)
    resourceDocumentViewport = pendingMediaViewport
    resourceReturnsToBody = false
    await resourceHost.open({
      key: 'moment-media',
      trigger,
      title: purpose === 'link-card-cover' ? COPY.articleEditor.toolbar.linkCardCover : COPY.momentEditor.figureButton,
      load: () => import('../../../editor-resources/media-resource-card'),
      props: {
        purpose,
        expectedParent: parent,
        readonly: options.readonlyMode,
        selectedIds: [],
        registryReader: {
          getBranchHead: async () => parent,
          readText: (path, ref) => options.permissionClient.readText(path, ref),
        },
        bridge,
        upload,
        pendingStore,
      },
      onResult: result => {
        if (!isCurrentResource(workbenchId, generation, parent)) return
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
            const replacement = applyLinkCardCover(cardTarget, bodyInput.value, captureTextareaViewport(bodyInput).selection, value.entry.url)
            if (!replacement) {
              resourceDocumentViewport = captureTextareaViewport(bodyInput)
              showError(null, LINK_CARD_COVER_CHANGED)
              return
            }
            const insertion = applyTextareaTransaction(bodyInput, () => replacement)
            snapshot = reduceMomentEditorSnapshot(snapshot, { type: 'field', field: 'body', value: insertion.value })
            captureBodyUi()
            pendingMediaViewport = null
            resourceDocumentViewport = captureTextareaViewport(bodyInput)
            resourceReturnsToBody = true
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

  async function openMusicResource(): Promise<void> {
    if (snapshot.expectedParent === null || musicUnavailable || editingBlocked()) return
    const workbenchId = workbenchGeneration
    const generation = ++resourceGeneration
    let parent = snapshot.expectedParent
    resourceIrreversible = false
    activeAttachment = 'track'
    snapshot = reduceMomentEditorSnapshot(snapshot, { type: 'attachments', openAttachments: ['track'] })
    scheduleDraft(false)
    resourceDocumentViewport = captureTextareaViewport(bodyInput)
    resourceReturnsToBody = false
    const repository = {
      load: async (expectedParent?: string) => {
        try {
          const loaded = await options.musicRepository.load(expectedParent)
          if (loaded.expectedParent === parent && isCurrentResource(workbenchId, generation, parent)) {
            musicCache = { parent, entries: new Map(loaded.library.tracks.map(track => [track.id, track])) }
            musicUnavailable = false
            renderValidation()
          }
          return loaded
        } catch (error) {
          if (isCurrentResource(workbenchId, generation, parent)) {
            musicUnavailable = true
            renderValidation()
          }
          throw error
        }
      },
    }
    await resourceHost.open({
      key: 'moment-music',
      trigger: trackHost.querySelector('button') ?? trackHost,
      title: COPY.momentEditor.attachments.musicPickerTitle,
      load: () => import('../../../editor-resources/music-resource-card'),
      props: {
        repository,
        expectedParent: parent,
        selectedTrackId: snapshot.fields.trackId,
        readonly: options.readonlyMode,
        allowCreate: !options.readonlyMode,
        create: {
          repository: options.musicRepository,
          trackUpload,
          hostedUpload: upload,
          musicCover,
        },
        onBusyChange: (busy: boolean) => { musicResourceBusy = busy },
        onPendingChange: (pending: boolean) => { musicResourcePending = pending },
      },
      onResult: result => {
        if (!isCurrentResource(workbenchId, generation, parent)) {
          throw new Error(COPY.articleEditor.remoteValidationRequired)
        }
        if (result.kind === 'mutation') {
          const receipt = result.receipt as ResourceCommit<MusicLibrary>
          snapshot = reduceMomentEditorSnapshot(snapshot, { type: 'resource-commit', receipt })
          parent = receipt.commit
          musicCache = { parent, entries: new Map(receipt.value.tracks.map(track => [track.id, track])) }
          musicUnavailable = false
          resourceIrreversible = true
          persistLocalDraft()
          renderValidation()
          renderRemoteState()
          beginResourceLoads(parent)
          return
        }
        const trackId = result.value as string | undefined
        snapshot = reduceMomentEditorSnapshot(snapshot, { type: 'track', ...(trackId ? { trackId } : {}) })
        resourceIrreversible = false
        scheduleDraft()
        renderValidation()
      },
    })
  }

  async function openGalleryResource(initialFile?: File): Promise<void> {
    if (editingBlocked() || (initialFile && snapshot.expectedParent === null)) return
    const trigger = galleryHost.querySelector<HTMLElement>('button') ?? galleryHost
    const workbenchId = workbenchGeneration
    const generation = ++resourceGeneration
    let parent = snapshot.expectedParent
    resourceIrreversible = false
    activeAttachment = 'gallery'
    resourceDocumentViewport = captureTextareaViewport(bodyInput)
    resourceReturnsToBody = false
    snapshot = reduceMomentEditorSnapshot(snapshot, { type: 'attachments', openAttachments: ['gallery'] })
    scheduleDraft(false)
    await resourceHost.open({
      key: 'moment-gallery-editor',
      trigger,
      title: COPY.momentEditor.gallery.editorTitle,
      load: () => import('./gallery-editor-drawer'),
      props: {
        ...(initialFile ? { initialFile } : {}),
        getSnapshot: () => snapshot,
        dispatch: galleryDispatch,
        resolveMedia: id => currentMediaMap().get(id),
        readonly: options.readonlyMode,
        media: {
          registryReader: {
            getBranchHead: async () => parent ?? '',
            readText: (path, ref) => options.permissionClient.readText(path, ref),
          },
          bridge,
          upload,
          pendingStore,
        },
        registerSyncActiveInput: sync => { activeGallerySync = sync },
      },
      onResult: result => {
        if (parent === null || !isCurrentResource(workbenchId, generation, parent)) return
        if (result.kind !== 'mutation') return
        const receipt = result.receipt as ResourceCommit<HostedLockAsset>
        acceptMediaReceipt(receipt)
        parent = receipt.commit
      },
    })
  }

  function applyBodyInsertion(kind: MarkdownSyntax): void {
    const insertion = applyTextareaTransaction(bodyInput, selection => applyMarkdownInsertion(bodyInput.value, selection, kind))
    snapshot = reduceMomentEditorSnapshot(snapshot, { type: 'field', field: 'body', value: insertion.value })
    captureBodyUi()
    scheduleDraft()
    renderPreview()
    renderValidation()
  }

  function selectView(view: EditorSemanticView): void {
    snapshot = reduceMomentEditorSnapshot(snapshot, { type: 'view', action: { type: 'select', view } })
    renderVisibility()
    scheduleDraft(false)
  }

  function focusIssue(path: string): void {
    if (path === 'body') {
      selectView('compose')
      bodyInput.focus({ preventScroll: true })
      return
    }
    if (path.startsWith('images[')) {
      selectView('metadata')
      void openGalleryResource().then(() => scheduleAnimationFrame(() => {
        const match = /^images\[(\d+)\]\.(alt|caption|media)$/.exec(path)
        const index = match?.[1] ?? '0'
        const field = match?.[2] === 'caption' ? 'caption' : 'alt'
        shell.content.querySelector<HTMLInputElement>(`[data-gallery-field="${field}"][data-index="${index}"]`)?.focus()
      }))
      return
    }
    selectView('metadata')
    if (path.startsWith('tags[')) tagButton.focus({ preventScroll: true })
    else if (path === 'track') trackHost.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })
    else if (path === 'publishedAt') publishedAtInput.focus({ preventScroll: true })
    else if (path === 'contentWarning') contentWarningInput.focus({ preventScroll: true })
    else titleInput.focus({ preventScroll: true })
  }

  function saveLocalDraft(): void {
    if (draftButton.disabled) return
    clearDraftTimer()
    captureBodyUi()
    persistLocalDraft()
    clearError()
    status.textContent = COPY.momentEditor.draftSaved
    renderSaveState()
  }

  async function publishMoment(): Promise<void> {
    if (publishButton.disabled || snapshot.expectedParent === null || conflictBlocked) return
    flushPendingDraft()
    const validation = currentValidation()
    renderValidation(validation.issues)
    if (!validation.record || validation.issues.length > 0) {
      alert.hidden = false
      alert.textContent = validation.issues[0]?.message ?? COPY.common.unavailable
      focusIssue(validation.issues[0]?.path ?? 'body')
      return
    }
    clearError()
    const workbenchId = workbenchGeneration
    const saveParent = snapshot.expectedParent
    const record = validation.record
    persistLocalDraft()
    resetCommitStatus()
    saving = true
    trackPhase = 'submitting'
    renderTrack()
    renderSaveState()
    status.textContent = COPY.common.verifying
    try {
      const result = snapshot.persisted
        ? await options.momentsRepository.update({
          path: snapshot.path,
          expectedParent: saveParent,
          record: immutableLoaded?.record ?? record,
        }, record)
        : await options.momentsRepository.create(record, saveParent)
      if (!isCurrentWorkbench(workbenchId) || snapshot.expectedParent !== saveParent) return
      promoteCaches(saveParent, result.commit)
      snapshot = reduceMomentEditorSnapshot(snapshot, { type: 'remote-validated', expectedParent: result.commit })
      snapshot = { ...snapshot, persisted: true }
      immutableLoaded = { path: snapshot.path, expectedParent: result.commit, record }
      baselineSource = serializeMomentDocument(record)
      setBaseline(record)
      acceptedTagIds.clear()
      acceptedMedia.clear()
      hasLocalDraft = false
      hasUnsavedChanges = false
      conflictBlocked = false
      clearMomentDraft(record.id)
      clearPendingNewMomentId(record.id)
      const nextUrl = new URL(window.location.href)
      nextUrl.searchParams.set('path', snapshot.path)
      window.history.replaceState(window.history.state, '', nextUrl)
      confirmedCommit.hidden = false
      confirmedCommit.textContent = result.commit
      trackPhase = 'building'
      showCommitStatus(result.commit, momentPreviewUrl(record.id))
      renderTrack()
      status.textContent = COPY.momentEditor.saveSuccess(result.commit)
      renderRemoteState()
      beginResourceLoads(result.commit)
    } catch (error) {
      if (!isCurrentWorkbench(workbenchId) || snapshot.expectedParent !== saveParent) return
      trackPhase = error instanceof MomentRepositoryError && error.code === 'MOMENT_WRITE_CONFLICT' ? 'conflict' : 'failed'
      conflictBlocked = trackPhase === 'conflict'
      showError(error, COPY.common.unavailable)
      status.textContent = alert.textContent
      renderTrack()
    } finally {
      if (!destroyed) {
        saving = false
        renderSaveState()
      }
    }
  }

  function applyRecoveryDecision(decision: 'restore' | 'discard'): void {
    const local = recoveryDraft ?? divergentDraft
    if (!local) return
    clearDraftTimer()
    if (decision === 'restore') {
      snapshot = cloneMomentEditorSnapshot(local.snapshot)
      hasLocalDraft = true
      hasUnsavedChanges = true
    } else if (immutableLoaded) {
      snapshot = snapshotFromLoaded(immutableLoaded, snapshot.ui)
      clearMomentDraft(snapshot.fields.id)
      hasLocalDraft = false
      hasUnsavedChanges = false
    }
    recoveryDraft = undefined
    divergentDraft = undefined
    populateFields()
    renderVisibility()
    renderRemoteState()
    renderTrack()
    restoreBodyUi()
  }

  async function invalidateRemoteSession(generation: number): Promise<boolean> {
    if (destroyed || generation !== bootstrapGeneration) return false
    workbenchGeneration += 1
    resourceGeneration += 1
    tagCacheGeneration += 1
    mediaCacheGeneration += 1
    resetCommitStatus()
    pendingMediaViewport = null
    resourceIrreversible = false
    activeGallerySync = null
    activeAttachment = null
    resourceReturnsToBody = false
    acceptedTagIds.clear()
    acceptedMedia.clear()
    await resourceHost.close('destroy')
    return !destroyed && generation === bootstrapGeneration
  }

  async function applyBootstrapResult(result: MomentBootstrapState, generation: number): Promise<void> {
    if (!await invalidateRemoteSession(generation)) return
    if (result.kind === 'unavailable') {
      remoteMode = 'unavailable'
      snapshot = { ...cloneMomentEditorSnapshot(snapshot), expectedParent: null }
      status.textContent = COPY.articleEditor.unavailableDraft
      renderRemoteState()
      return
    }
    if (result.kind === 'offline') {
      remoteMode = 'offline'
      snapshot = { ...cloneMomentEditorSnapshot(snapshot), expectedParent: null }
      status.textContent = COPY.articleEditor.offlineDraft
      renderRemoteState()
      return
    }
    immutableLoaded = result.remote
    if (snapshot.persisted || options.requestedPath !== null) setBaseline(result.remote.record)
    else clearBaseline()
    conflictBlocked = false
    clearError()
    if (result.kind === 'diverged') {
      divergentDraft = result.draft
      recoveryDraft = undefined
      remoteMode = 'diverged'
      status.textContent = COPY.articleEditor.divergedDraft
      renderRemoteState()
      return
    }
    remoteMode = 'ready'
    if (snapshot.expectedParent === null && result.restored && snapshot.fields.id === result.snapshot.fields.id) {
      snapshot = reduceMomentEditorSnapshot(snapshot, { type: 'remote-validated', expectedParent: result.remote.expectedParent })
      baselineSource = result.draft?.baselineSource ?? baselineSource
    } else {
      snapshot = cloneMomentEditorSnapshot(result.snapshot)
    }
    recoveryDraft = undefined
    divergentDraft = undefined
    status.textContent = result.reassignedId ? COPY.momentEditor.idReassigned : result.restored ? COPY.articleEditor.restoredDraft : readyText
    populateFields()
    renderVisibility()
    renderRemoteState()
    renderTrack()
    restoreBodyUi()
    if (snapshot.expectedParent) beginResourceLoads(snapshot.expectedParent)
  }

  async function retryBootstrap(): Promise<void> {
    if (destroyed) return
    flushPendingDraft()
    const generation = ++bootstrapGeneration
    bootstrapBusy = true
    status.textContent = COPY.articleEditor.retryingRemoteValidation
    renderRemoteState()
    try {
      // Revalidate the current identity and latest edits, not the original
      // new-page bootstrap closure after a create or a local ID replacement.
      await applyBootstrapResult(await bootstrapMomentEditor(
        snapshot.persisted ? snapshot.path : null, options.momentsRepository,
        undefined, undefined, draftPayload(),
      ).initial, generation)
    } finally {
      if (!destroyed && generation === bootstrapGeneration) {
        bootstrapBusy = false
        renderRemoteState()
      }
    }
  }

  listen(titleInput, 'input', () => {
    snapshot = reduceMomentEditorSnapshot(snapshot, { type: 'field', field: 'title', value: titleInput.value })
    scheduleDraft(); renderValidation()
  })
  listen(publishedAtInput, 'input', () => {
    const value = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(publishedAtInput.value) ? `${publishedAtInput.value}:00` : publishedAtInput.value
    snapshot = reduceMomentEditorSnapshot(snapshot, { type: 'field', field: 'publishedAtLocal', value })
    scheduleDraft(); renderValidation()
  })
  listen(publishedAtFractionInput, 'input', () => {
    snapshot = reduceMomentEditorSnapshot(snapshot, { type: 'field', field: 'publishedAtFraction', value: publishedAtFractionInput.value })
    scheduleDraft(); renderValidation()
  })
  listen(zoneInput, 'input', () => {
    snapshot = reduceMomentEditorSnapshot(snapshot, { type: 'field', field: 'publishedAtZone', value: zoneInput.value })
    scheduleDraft(); renderValidation()
  })
  listen(pinnedInput, 'change', () => {
    snapshot = reduceMomentEditorSnapshot(snapshot, { type: 'field', field: 'pinned', value: pinnedInput.checked })
    scheduleDraft(); renderValidation()
  })
  listen(contentWarningInput, 'input', () => {
    snapshot = reduceMomentEditorSnapshot(snapshot, { type: 'field', field: 'contentWarning', value: contentWarningInput.value })
    scheduleDraft(); renderValidation()
  })
  listen(bodyInput, 'input', () => {
    snapshot = reduceMomentEditorSnapshot(snapshot, { type: 'field', field: 'body', value: bodyInput.value })
    captureBodyUi()
    scheduleDraft(); renderPreview(); renderValidation()
  })
  listen(bodyInput, 'focus', () => {
    snapshot = reduceMomentEditorSnapshot(snapshot, { type: 'view', action: { type: 'primary-focus', view: 'compose' } })
  })
  listen(previewRegion, 'focus', () => {
    snapshot = reduceMomentEditorSnapshot(snapshot, { type: 'view', action: { type: 'primary-focus', view: 'preview' } })
  })
  listen<KeyboardEvent>(bodyInput, 'keydown', event => {
    if (!(event.ctrlKey || event.metaKey)) return
    const shortcut = event.key.toLocaleLowerCase('en-US')
    const syntax = shortcut === 'b' ? 'bold' : shortcut === 'i' ? 'italic' : shortcut === 'k' ? 'link' : undefined
    if (!syntax) return
    event.preventDefault()
    applyBodyInsertion(syntax)
  })
  listen(root.querySelector<HTMLElement>('.editor-markdown-toolbar')!, 'click', event => handleMarkdownToolbarClick(event, applyBodyInsertion))
  for (const button of viewButtons) listen(button, 'click', () => selectView(button.dataset.editorView as EditorSemanticView))
  for (const tab of tabs) {
    listen(tab, 'click', () => selectView(tab.dataset.editorPanel as EditorSemanticView))
    listen<KeyboardEvent>(tab, 'keydown', event => {
      const currentIndex = tabs.indexOf(tab)
      let nextIndex: number | undefined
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
  listen(tagButton, 'click', () => { void openTagResource() })
  listen(mediaButton, 'click', () => { void openMediaResource() })
  listen(linkCardCoverButton, 'click', () => { void openMediaResource('link-card-cover') })
  listen(draftButton, 'click', saveLocalDraft)
  listen(publishButton, 'click', () => publishDialog.showModal())
  listen(publishCancel, 'click', () => publishDialog.close())
  listen(publishConfirm, 'click', () => { publishDialog.close(); void publishMoment() })
  listen(restoreDraftButton, 'click', () => applyRecoveryDecision('restore'))
  listen(discardDraftButton, 'click', () => applyRecoveryDecision('discard'))
  listen(retryRemote, 'click', () => { void retryBootstrap() })
  listen(regenerateIdButton, 'click', () => {
    if (regenerateIdButton.disabled || snapshot.persisted) return
    clearDraftTimer()
    captureBodyUi()
    persistLocalDraft()
    const id = generateMomentId(new Date(), crypto.getRandomValues(new Uint8Array(4)))
    snapshot = { ...cloneMomentEditorSnapshot(snapshot), path: momentPathFor(id), expectedParent: null,
      fields: { ...snapshot.fields, id } }
    baselineSource = null
    persistLocalDraft()
    populateFields()
    void retryBootstrap().then(() => {
      if (!destroyed && remoteMode === 'ready') status.textContent = COPY.momentEditor.idReassigned
    })
  })
  listen<MediaQueryListEvent>(VIEWPORT_QUERY, 'change', event => {
    snapshot = reduceMomentEditorSnapshot(snapshot, { type: 'view', action: { type: 'viewport', viewport: event.matches ? 'narrow' : 'wide' } })
    renderVisibility()
    scheduleDraft(false)
  })

  populateFields()
  renderVisibility()
  renderTrack()
  renderRemoteState()
  restoreBodyUi()
  status.textContent = remoteMode === 'ready'
    ? options.state.kind === 'ready' && options.state.reassignedId ? COPY.momentEditor.idReassigned
      : options.state.kind === 'ready' && options.state.restored ? COPY.articleEditor.restoredDraft : readyText
    : remoteMode === 'diverged' ? COPY.articleEditor.divergedDraft : COPY.articleEditor.offlineDraft
  if (snapshot.expectedParent) beginResourceLoads(snapshot.expectedParent)

  return { retryBootstrap, destroy: destroyWorkbench }
}

const session = await adminSessionReady
if (session && (session.kind === 'writable' || session.kind === 'readonly')) {
  const readonlyMode = session.kind === 'readonly'
  const shellStatus = readonlyMode
    ? COPY.session.readonlyCompact(session.role)
    : COPY.session.writableCompact(session.role)
  const requestedValue = new URLSearchParams(window.location.search).get('path')

  if (requestedValue !== null && !isMomentPath(requestedValue)) {
    showUnavailable(COPY.errors.momentsLoad)
    mountAdminPage({ active: 'moments', title: COPY.momentEditor.workbench, content: root, statusText: shellStatus })
  } else {
    const requestedPath = requestedValue as MomentContentPath | null
    const client = new BlogRepositoryClient(session.session)
    const permissionClient = new GitDataClient(session.session)
    const permission = () => permissionClient.checkWritePermission()
    const momentsRepository = new OwnedMomentRepository(client, client, permission)
    const articlesRepository = new OwnedArticleRepository(client, client, permission)
    const tagsRepository = new OwnedTagRepository(client, client, articlesRepository, momentsRepository, permission)
    const musicRepository = new MusicLibraryRepository(client, client)
    const bootstrap = bootstrapMomentEditor(requestedPath, momentsRepository)
    let pageActive = true
    let controller: WorkbenchController | undefined

    showLoading()
    mountAdminPage({ active: 'moments', title: COPY.momentEditor.workbench, content: root, statusText: shellStatus })
    window.addEventListener('pagehide', () => {
      pageActive = false
      controller?.destroy(true)
    }, { once: true })

    const state = await bootstrap.initial
    if (pageActive) {
      if (state.kind === 'unavailable') {
        showUnavailable(COPY.errors.momentsLoad)
      } else {
        let baselineSource = state.kind === 'ready' || state.kind === 'diverged'
          ? state.kind === 'ready' ? state.draft?.baselineSource ?? null : state.draft.baselineSource
          : state.draft.baselineSource
        if (baselineSource === null && requestedPath !== null && (state.kind === 'ready' || state.kind === 'diverged')) {
          try {
            baselineSource = await momentsRepository.reader.readText(state.remote.path, state.remote.expectedParent)
          } catch {
            baselineSource = null
          }
        }
        if (pageActive) {
          controller = mountWorkbench({
            state,
            baselineSource,
            readonlyMode,
            requestedPath,
            client,
            permissionClient,
            momentsRepository,
            tagsRepository,
            musicRepository,
            bootstrap,
          })
        }
      }
    }
  }
}
