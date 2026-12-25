import type { MediaLibraryController, MediaSelectionKind } from '../media/media-library-controller'
import { isHostedMedia, isSafePublicHttpsUrl, type MediaRegistryEntry } from '../media/contracts'
import { importState, initialImportState, type ImportState } from '../media/import-state'
import { HostedMediaStore, type PendingHostedMedia } from '../media/pending-hosted-media'
import { HostedBridgeClient } from '../media/hosted-bridge-client'
import { HostedUploadClient, type HostedLibraryImage, type HostedUploadInput, type HostedUploadResult } from '../media/hosted-upload-client'
import './styles.css'
import { COPY, mappedErrorMessage } from '../app/copy'

export interface MediaLibrarySelectionMode {
  kind: MediaSelectionKind
  returnUrl: string
}

export interface MediaImportPageOptions {
  root: HTMLElement
  controller: MediaLibraryController
  selection?: MediaLibrarySelectionMode
  uploadClient?: Pick<HostedUploadClient, 'checkSession' | 'openAuthorization' | 'upload'> & Partial<Pick<HostedUploadClient, 'listAllImages'>>
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] as string)

const HOSTED_OPERATOR_URL = 'https://upload.example.invalid/'

function editorReturnUrl(selection?: MediaLibrarySelectionMode): string {
  if (!selection) return '/articles/editor/'
  try {
    const candidate = new URL(selection.returnUrl, window.location.origin)
    if (candidate.origin !== window.location.origin) return '/articles/editor/'
    if (candidate.pathname !== '/articles/editor/') return '/articles/editor/'
    return `${candidate.pathname}${candidate.search}`
  } catch {
    return '/articles/editor/'
  }
}

function mediaCard(entry: MediaRegistryEntry, selection?: MediaLibrarySelectionMode): string {
  const rights = (!isHostedMedia(entry) && entry.rights?.trim()) || COPY.media.missingRights
  const provenance = isHostedMedia(entry)
    ? `<div><dt>provider</dt><dd><code>${escapeHtml(entry.provider)} · ${escapeHtml(entry.providerId)}</code></dd></div>`
    : `<div><dt>sourceRef</dt><dd><code>${escapeHtml(entry.sourceRef)}</code></dd></div>`
  const action = selection
    ? `<button type="button" class="primary media-card__select" data-select-id="${escapeHtml(entry.id)}" aria-label="${escapeHtml(COPY.media.selectLabel(entry.id))}">${COPY.media.select}</button>`
    : `<button type="button" class="copy-id" data-copy-id="${escapeHtml(entry.id)}">${COPY.media.copy}</button>`
  return `<article class="media-library-card" data-media-id="${escapeHtml(entry.id)}">
    <img class="media-library-card__thumbnail" src="${escapeHtml(entry.url)}" alt="${escapeHtml(COPY.media.alt(entry.id))}" loading="lazy" decoding="async">
    <div class="media-library-card__body">
      <div class="media-library-card__heading"><h3><code>${escapeHtml(entry.id)}</code></h3><span>${entry.width}×${entry.height}</span></div>
      <dl>
        <div><dt>${COPY.media.rightsTerm}</dt><dd>${escapeHtml(rights)}</dd></div>
        ${provenance}
        <div><dt>${COPY.media.publicUrl}</dt><dd><a href="${escapeHtml(entry.url)}" target="_blank" rel="noreferrer">${escapeHtml(entry.url)}</a></dd></div>
      </dl>
      ${action}
    </div>
  </article>`
}

interface RegistrableHostedMedia {
  requestId: string
  image: PendingHostedMedia['image']
  archivedAt: string | null
  storedLocally: boolean
}

function pendingCard(pending: RegistrableHostedMedia, sourceUrl = ''): string {
  const image = pending.image
  const requestId = pending.requestId
  return `<article class="pending-card" data-pending-id="${escapeHtml(requestId)}" data-provider-id="${escapeHtml(image.providerId)}">
    <img class="pending-card__thumb" src="${escapeHtml(image.url)}" alt="${escapeHtml(image.name ?? image.providerId)}" loading="lazy" decoding="async">
    <div class="pending-card__body">
      ${pending.archivedAt ? `<p class="status" data-kind="warning">${COPY.media.pendingArchived}</p>` : ''}
      <dl class="pending-card__meta">
        <div><dt>${COPY.media.pendingProvider}</dt><dd><code>${escapeHtml(image.providerId)}</code></dd></div>
        <div><dt>${COPY.media.pendingDimensions}</dt><dd>${image.width}×${image.height}</dd></div>
        <div><dt>${COPY.media.pendingBytes}</dt><dd>${image.bytes}</dd></div>
      </dl>
      <form class="media-form pending-form">
        <div class="field"><label for="pending-id-${escapeHtml(requestId)}">${COPY.media.pendingLogicalId}</label><input id="pending-id-${escapeHtml(requestId)}" name="logicalId" pattern="[a-z0-9]+(?:-[a-z0-9]+)*" required></div>
        <div class="field"><label for="pending-name-${escapeHtml(requestId)}">${COPY.media.pendingName}</label><input id="pending-name-${escapeHtml(requestId)}" name="name" value="${escapeHtml(image.name ?? '')}"></div>
        <div class="field"><label for="pending-alt-${escapeHtml(requestId)}">${COPY.media.pendingAlt}</label><input id="pending-alt-${escapeHtml(requestId)}" name="alt" value="${escapeHtml(image.alt ?? '')}"></div>
        <div class="field"><label for="pending-rights-${escapeHtml(requestId)}">${COPY.media.pendingRights}</label><input id="pending-rights-${escapeHtml(requestId)}" name="rights" value="${escapeHtml(image.rights ?? '')}"></div>
        <div class="field"><label for="pending-source-${escapeHtml(requestId)}">${COPY.media.pendingSourceUrl}</label><input id="pending-source-${escapeHtml(requestId)}" name="sourceUrl" type="url" inputmode="url" value="${escapeHtml(sourceUrl)}"><small>${COPY.media.pendingSourceHint}</small></div>
        <button class="primary" type="submit">${COPY.media.pendingRegister}</button>
        <p class="status" role="status" aria-live="polite"></p>
      </form>
    </div>
  </article>`
}

export async function renderMediaImportPage(options: MediaImportPageOptions): Promise<void> {
  const { root, controller, selection } = options
  const returnUrl = editorReturnUrl(selection)
  let state: ImportState = initialImportState
  const store = new HostedMediaStore({ storage: window.localStorage })
  let activePopup: Window | null = null
  let bridgeClient: HostedBridgeClient | null = null
  let uploadClient: (Pick<HostedUploadClient, 'checkSession' | 'openAuthorization' | 'upload'> & Partial<Pick<HostedUploadClient, 'listAllImages'>>) | null = options.uploadClient ?? null
  try {
    bridgeClient = new HostedBridgeClient({
      store,
      openPopup: (url) => window.open(url, 'minyako-media-bridge', 'popup,width=480,height=760'),
    })
  } catch {
    bridgeClient = null
  }
  if (!uploadClient) {
    try { uploadClient = new HostedUploadClient() } catch { uploadClient = null }
  }
  root.innerHTML = `<section class="media-library media-shell" aria-labelledby="media-library-title">
    <div class="media-library__intro">
      <div><p class="eyebrow">editor-preview</p><h2 id="media-library-title">${COPY.media.title}</h2><p>${COPY.media.description}</p></div>
      <a id="header-editor-link" href="${escapeHtml(returnUrl)}"${selection ? '' : ' hidden'}>${COPY.media.back}</a>
    </div>
    ${selection ? `<p class="selection-banner" role="status">${COPY.media.selection(selection.kind === 'cover' ? COPY.media.cover : COPY.media.figure)}</p>` : ''}
    <section class="media-card media-library__hosted" aria-labelledby="hosted-upload-title">
      <div class="media-library__toolbar">
        <div><h2 id="hosted-upload-title">${COPY.media.uploadToHost}</h2><p class="hint">${COPY.media.hostedSectionHint}</p></div>
        <div class="hosted-actions">
          <button type="button" class="copy-id" id="hosted-history-refresh" disabled>${COPY.media.hostedHistoryRefresh}</button>
          <a class="copy-id hosted-manage-link" href="${HOSTED_OPERATOR_URL}" target="_blank" rel="noreferrer">${COPY.media.hostedManage}</a>
        </div>
      </div>
      <form class="media-form hosted-inline-form" id="hosted-inline-form">
        <div class="hosted-dropzone field"><label for="hosted-file">${COPY.media.hostedFile}</label><input id="hosted-file" name="file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" required><small>${COPY.media.hostedFileHelp}</small></div>
        <div class="hosted-inline-grid">
          <div class="field"><label for="hosted-name">${COPY.media.pendingName}</label><input id="hosted-name" name="name" maxlength="200"></div>
          <div class="field"><label for="hosted-alt">${COPY.media.pendingAlt}</label><input id="hosted-alt" name="alt" maxlength="2000"></div>
          <div class="field"><label for="hosted-rights">${COPY.media.pendingRights}</label><input id="hosted-rights" name="rights" maxlength="2000" value="${COPY.media.rightsDefault}"></div>
          <div class="field"><label for="hosted-source">${COPY.media.pendingSourceUrl}</label><input id="hosted-source" name="sourceUrl" type="url" maxlength="2048" inputmode="url"></div>
        </div>
        <div class="hosted-submit-row"><button type="button" class="copy-id" id="hosted-auth-button">${COPY.media.hostedAuthorize}</button><button type="submit" class="primary" id="hosted-upload-button" disabled>${COPY.media.hostedUpload}</button></div>
        <progress id="hosted-upload-progress" max="100" value="0" aria-label="${COPY.media.progress}">0%</progress>
      </form>
      <p class="status" id="hosted-status" role="status" aria-live="polite">${COPY.media.hostedChecking}</p>
      <div class="pending-list" id="hosted-pending" hidden></div>
      <details class="hosted-fallback"><summary>${COPY.media.hostedFallback}</summary><p class="hint">${COPY.media.hostedManageHint}</p><button type="button" class="copy-id" id="hosted-bridge-button">${COPY.media.hostedOpen}</button></details>
    </section>
    <section class="media-card media-library__registry" aria-labelledby="registry-title">
      <div class="media-library__toolbar"><div><h2 id="registry-title">${COPY.media.registered}</h2><p class="hint" id="tip-status" role="status" aria-live="polite">${COPY.media.registryLoading}</p></div><label>${COPY.media.search} <input class="registry-search" id="registry-search" type="search" placeholder="${COPY.media.searchPlaceholder}"></label></div>
      <div class="registry-list" id="registry-list"></div>
    </section>
    <details class="media-card media-library__legacy" id="legacy-tools" open>
      <summary>${COPY.media.legacyTools}</summary>
      <p class="hint">${COPY.media.legacyToolsSummary}</p>
      <section class="media-library__source" aria-labelledby="source-upload-title">
        <h2 id="source-upload-title">${COPY.media.uploadSource}</h2>
        <p class="status" id="source-capability" role="status" aria-live="polite">${COPY.media.sourceChecking}</p>
        <form class="media-form" id="source-form">
          <div class="field"><label for="source-file">${COPY.media.sourceFile}</label><input id="source-file" name="file" type="file" accept="image/png,image/jpeg,image/webp" required><small>${COPY.media.sourceHelp}</small></div>
          <div class="field"><label for="source-media-id">${COPY.media.sourceId}</label><input id="source-media-id" name="id" pattern="[a-z0-9]+(?:-[a-z0-9]+)*" required></div>
          <div class="field"><label for="source-rights">${COPY.media.sourceRights}</label><input id="source-rights" name="rights" value="${COPY.media.rightsDefault}"></div>
          <div class="field"><label for="source-url">${COPY.media.sourceUrl}</label><input id="source-url" name="sourceUrl" type="url" inputmode="url"></div>
          <button class="primary" type="submit">${COPY.media.uploadSource}</button>
          <p class="status" id="source-upload-status" role="status" aria-live="polite"></p>
        </form>
      </section>
      <section class="media-library__import" aria-labelledby="import-title">
        <h2 id="import-title">${COPY.media.importReviewed}</h2>
        <p class="status" id="prepare-health" role="status" aria-live="polite">${COPY.media.prepareChecking}</p>
        <div class="track" aria-label="${COPY.media.progress}"><span data-step="review">${COPY.media.review}</span><span data-step="prepare">prepare</span><span data-step="commit">${COPY.media.commit}</span><span data-step="confirm">${COPY.media.confirm}</span></div>
        <form class="media-form" id="media-form">
          <div class="field"><label for="media-file">${COPY.media.webpFile}</label><input id="media-file" name="file" type="file" accept="image/webp" required><small>${COPY.media.webpHelp}</small></div>
          <div class="field"><label for="media-id">${COPY.media.mediaId}</label><input id="media-id" name="id" pattern="[a-z0-9]+(?:-[a-z0-9]+)*" required></div>
          <div class="field"><label for="object-base">${COPY.media.objectBase}</label><input id="object-base" name="objectBase" value="https://media.example.invalid/blog/" required></div>
          <div class="field"><label for="source-ref">${COPY.media.sourceRef}</label><input id="source-ref" name="sourceRef" placeholder="shared://minyako/blog/..." pattern="shared://minyako/blog/.+" required></div>
          <div class="field"><label for="rights">${COPY.media.rights}</label><input id="rights" name="rights" value="${COPY.media.rightsDefault}" required></div>
          <button class="primary" type="submit">${COPY.media.import}</button>
          <p class="status" id="import-status" role="status" aria-live="polite"></p>
          <div class="success-actions" id="success-actions" hidden><button type="button" class="copy-id" id="copy-imported-id">${COPY.media.copyId}</button><a class="copy-id" href="${escapeHtml(returnUrl)}">${COPY.media.backEditor}</a></div>
        </form>
      </section>
    </details>
  </section>`

  const status = root.querySelector<HTMLParagraphElement>('#import-status')!
  const actions = root.querySelector<HTMLDivElement>('#success-actions')!
  const submitButton = root.querySelector<HTMLButtonElement>('#media-form button[type="submit"]')!
  const sourceSubmitButton = root.querySelector<HTMLButtonElement>('#source-form button[type="submit"]')!
  const healthStatus = root.querySelector<HTMLParagraphElement>('#prepare-health')!
  const sourceCapabilityStatus = root.querySelector<HTMLParagraphElement>('#source-capability')!
  const sourceUploadStatus = root.querySelector<HTMLParagraphElement>('#source-upload-status')!
  const copyImportedId = root.querySelector<HTMLButtonElement>('#copy-imported-id')!
  const headerEditorLink = root.querySelector<HTMLAnchorElement>('#header-editor-link')!
  const registryList = root.querySelector<HTMLDivElement>('#registry-list')!
  const hostedStatus = root.querySelector<HTMLParagraphElement>('#hosted-status')!
  const hostedPending = root.querySelector<HTMLDivElement>('#hosted-pending')!
  const hostedForm = root.querySelector<HTMLFormElement>('#hosted-inline-form')!
  const hostedAuthButton = root.querySelector<HTMLButtonElement>('#hosted-auth-button')!
  const hostedHistoryRefresh = root.querySelector<HTMLButtonElement>('#hosted-history-refresh')!
  const hostedUploadButton = root.querySelector<HTMLButtonElement>('#hosted-upload-button')!
  const hostedProgress = root.querySelector<HTMLProgressElement>('#hosted-upload-progress')!
  const pendingSourceUrls = new Map<string, string>()
  let hostedHistory: HostedLibraryImage[] = []
  const updateStatus = (next: ImportState, kind = '') => {
    state = next
    status.textContent = next.message
    status.dataset.kind = kind
    root.querySelectorAll<HTMLElement>('.track span').forEach((step) => {
      step.dataset.active = String(step.dataset.step === (next.phase === 'preparing' ? 'prepare' : next.phase === 'committing' ? 'commit' : next.phase === 'confirming' || next.phase === 'success' ? 'confirm' : 'review'))
    })
  }
  void state

  const renderRegistry = (query = '') => {
    const entries = controller.search(query)
    registryList.innerHTML = entries.length
      ? entries.map((entry) => mediaCard(entry, selection)).join('')
      : `<p class="hint">${COPY.media.empty}</p>`
    registryList.querySelectorAll<HTMLButtonElement>('[data-copy-id]').forEach((button) => {
      button.addEventListener('click', () => void navigator.clipboard?.writeText(button.dataset.copyId ?? ''))
    })
    registryList.querySelectorAll<HTMLButtonElement>('[data-select-id]').forEach((button) => {
      button.addEventListener('click', () => {
        if (!selection) return
        try {
          controller.select(button.dataset.selectId ?? '', selection.kind, selection.returnUrl)
        } catch (error) {
          updateStatus(importState('error', mappedErrorMessage(error, COPY.errors.mediaSelect)), 'error')
        }
      })
    })
  }

  const renderPending = () => {
    const registeredProviderIds = new Set((controller.state.registry?.entries ?? [])
      .filter(isHostedMedia)
      .map((entry) => entry.providerId))
    const historyByProvider = new Map(hostedHistory.map((entry) => [entry.image.providerId, entry]))
    const storedRecords: RegistrableHostedMedia[] = store.listPending()
      .filter((pending) => !registeredProviderIds.has(pending.image.providerId))
      .map((pending) => ({
        requestId: pending.requestId,
        image: pending.image,
        archivedAt: historyByProvider.get(pending.image.providerId)?.archivedAt ?? null,
        storedLocally: true,
      }))
    const storedProviderIds = new Set(storedRecords.map((pending) => pending.image.providerId))
    const historyRecords: RegistrableHostedMedia[] = hostedHistory
      .filter(({ image }) => !registeredProviderIds.has(image.providerId) && !storedProviderIds.has(image.providerId))
      .map(({ image, archivedAt }) => ({
        requestId: `history-${image.providerId}`,
        image,
        archivedAt,
        storedLocally: false,
      }))
    const pendingRecords = [...storedRecords, ...historyRecords]
    hostedPending.hidden = pendingRecords.length === 0
    hostedPending.innerHTML = pendingRecords.length
      ? pendingRecords.map((pending) => pendingCard(pending, pendingSourceUrls.get(pending.requestId))).join('')
      : `<p class="hint">${COPY.media.pendingEmpty}</p>`
    hostedPending.querySelectorAll<HTMLElement>('.pending-form').forEach((form) => {
      form.addEventListener('submit', (event) => {
        event.preventDefault()
        const card = form.closest<HTMLElement>('[data-pending-id]')
        const requestId = card?.dataset.pendingId
        const pending = pendingRecords.find((record) => record.requestId === requestId)
        const formStatus = form.querySelector<HTMLParagraphElement>('.status')
        if (!pending || !formStatus) return
        const read = (name: string) => String((form.querySelector<HTMLInputElement>(`[name="${name}"]`)?.value ?? '')).trim()
        const logicalId = read('logicalId')
        const sourceUrl = read('sourceUrl')
        if (!logicalId) return
        if (sourceUrl && !isSafePublicHttpsUrl(sourceUrl)) {
          formStatus.textContent = COPY.media.hostedSourceUrlInvalid
          formStatus.dataset.kind = 'error'
          return
        }
        formStatus.textContent = COPY.media.pendingRegistering
        formStatus.dataset.kind = ''
        void controller.registerHosted({
          logicalId,
          providerImage: pending.image,
          name: read('name') || undefined,
          alt: read('alt') || undefined,
          rights: read('rights') || undefined,
          sourceUrl: sourceUrl || undefined,
        }).then(() => {
          if (pending.storedLocally) store.consumePending(pending.requestId)
          pendingSourceUrls.delete(pending.requestId)
          formStatus.textContent = COPY.media.registeredSuccess(logicalId)
          formStatus.dataset.kind = 'success'
          renderPending()
          renderRegistry(root.querySelector<HTMLInputElement>('#registry-search')!.value)
        }).catch((error) => {
          formStatus.textContent = mappedErrorMessage(error, COPY.errors.hostedRegister)
          formStatus.dataset.kind = 'error'
        })
      })
    })
    hostedPending.querySelectorAll<HTMLButtonElement>('.pending-form button[type="submit"]').forEach((button) => {
      button.disabled = !controller.state.writable || controller.state.hostedStatus === 'registering'
    })
  }

  // Cross-tab recovery: when a fragment-returning tab single-consumes a
  // request and saves pending media, refresh this tab so the new card shows
  // up without a manual reload.
  try {
    const bridgeChannel = new BroadcastChannel('minyako-media-bridge')
    bridgeChannel.onmessage = () => renderPending()
  } catch {
    // BroadcastChannel unavailable; the storage listener below still covers it.
  }
  window.addEventListener('storage', (event) => {
    if (event.storageArea === window.localStorage && (event.key === null || event.key.startsWith('minyako-media.'))) {
      renderPending()
    }
  })

  const renderControllerState = () => {
    const controllerState = controller.state
    submitButton.disabled = !controllerState.canImport
    sourceSubmitButton.disabled = !controllerState.canUploadSource
    actions.hidden = controllerState.importStatus !== 'success'
    hostedPending.querySelectorAll<HTMLButtonElement>('.pending-form button[type="submit"]').forEach((button) => {
      button.disabled = !controllerState.writable || controllerState.hostedStatus === 'registering'
    })
    if (controllerState.importStatus === 'success' && controllerState.imported) {
      headerEditorLink.hidden = false
      copyImportedId.onclick = () => void navigator.clipboard?.writeText(controllerState.imported!.id)
    }
    if (controllerState.permissionStatus === 'checking') {
      healthStatus.textContent = COPY.media.permissionChecking
      healthStatus.dataset.kind = ''
    } else if (!controllerState.writable) {
      healthStatus.textContent = COPY.media.readonlyImport
      healthStatus.dataset.kind = 'error'
    } else if (controllerState.prepareStatus === 'checking') {
      healthStatus.textContent = COPY.media.prepareChecking
      healthStatus.dataset.kind = ''
    } else if (!controllerState.prepareHealthy) {
      healthStatus.textContent = COPY.media.prepareUnavailable
      healthStatus.dataset.kind = 'error'
    } else {
      healthStatus.textContent = COPY.media.prepareReady
      healthStatus.dataset.kind = 'success'
    }
    if (controllerState.permissionStatus === 'checking') {
      sourceCapabilityStatus.textContent = COPY.media.permissionChecking
      sourceCapabilityStatus.dataset.kind = ''
    } else if (!controllerState.writable) {
      sourceCapabilityStatus.textContent = COPY.media.readonlySource
      sourceCapabilityStatus.dataset.kind = 'error'
    } else if (controllerState.sourcePrepareStatus === 'checking') {
      sourceCapabilityStatus.textContent = COPY.media.sourceChecking
      sourceCapabilityStatus.dataset.kind = ''
    } else if (!controllerState.canUploadSource) {
      sourceCapabilityStatus.textContent = COPY.media.sourceUnavailable
      sourceCapabilityStatus.dataset.kind = 'error'
    } else {
      sourceCapabilityStatus.textContent = COPY.media.sourceReady
      sourceCapabilityStatus.dataset.kind = 'success'
    }
  }

  let uploadAuthorized = false
  let authorizationActive = false
  let authorizationTimer: number | undefined
  let authorizationTimeoutTimer: number | undefined
  let authorizationPopup: Window | null = null
  const setUploadAuthorized = (authorized: boolean) => {
    uploadAuthorized = authorized
    hostedAuthButton.hidden = authorized
    hostedAuthButton.disabled = authorizationActive
    hostedUploadButton.disabled = !authorized
    hostedHistoryRefresh.disabled = !authorized
    hostedStatus.textContent = authorized ? COPY.media.hostedAuthorized : COPY.media.hostedAuthorizationRequired
    hostedStatus.dataset.kind = authorized ? 'success' : ''
  }

  const stopAuthorization = () => {
    if (authorizationTimer !== undefined) window.clearTimeout(authorizationTimer)
    if (authorizationTimeoutTimer !== undefined) window.clearTimeout(authorizationTimeoutTimer)
    authorizationTimer = undefined
    authorizationTimeoutTimer = undefined
    authorizationPopup = null
    authorizationActive = false
    hostedAuthButton.disabled = false
  }

  const restoreAuthorization = (message: string) => {
    stopAuthorization()
    setUploadAuthorized(false)
    hostedStatus.textContent = message
    hostedStatus.dataset.kind = 'error'
  }

  const inlineClient = uploadClient
  const refreshHostedHistory = async () => {
    if (!inlineClient?.listAllImages) return
    hostedHistoryRefresh.disabled = true
    try {
      hostedHistory = await inlineClient.listAllImages()
      renderPending()
      if (uploadAuthorized) {
        hostedStatus.textContent = COPY.media.hostedAuthorized
        hostedStatus.dataset.kind = 'success'
      }
    } catch {
      hostedStatus.textContent = COPY.media.hostedHistoryUnavailable
      hostedStatus.dataset.kind = 'error'
    } finally {
      hostedHistoryRefresh.disabled = !uploadAuthorized
    }
  }
  hostedHistoryRefresh.addEventListener('click', () => { void refreshHostedHistory() })
  let uploadSessionPromise: Promise<boolean> = Promise.resolve(false)
  if (inlineClient) {
    hostedAuthButton.disabled = true
    uploadSessionPromise = inlineClient.checkSession().then(session => {
      setUploadAuthorized(session.authenticated)
      if (session.authenticated) void refreshHostedHistory()
      return session.authenticated
    }).catch(() => {
      setUploadAuthorized(false)
      hostedStatus.textContent = COPY.media.hostedUnavailable
      hostedStatus.dataset.kind = 'error'
      return false
    })
  } else {
    hostedAuthButton.disabled = true
    hostedStatus.textContent = COPY.media.hostedUnavailable
    hostedStatus.dataset.kind = 'error'
  }

  hostedAuthButton.addEventListener('click', () => {
    if (!inlineClient || authorizationActive) return
    const popup = inlineClient.openAuthorization()
    if (!popup) {
      hostedStatus.textContent = COPY.media.hostedPopupBlocked
      hostedStatus.dataset.kind = 'error'
      return
    }
    authorizationActive = true
    authorizationPopup = popup
    hostedAuthButton.disabled = true
    hostedStatus.textContent = COPY.media.hostedAuthorizing
    hostedStatus.dataset.kind = ''
    authorizationTimeoutTimer = window.setTimeout(() => {
      if (authorizationActive) restoreAuthorization(COPY.media.hostedAuthorizationTimeout)
    }, 120_000)
    const schedulePoll = () => {
      authorizationTimer = window.setTimeout(() => {
        authorizationTimer = undefined
        if (!authorizationPopup || authorizationPopup.closed) {
          restoreAuthorization(COPY.media.hostedAuthorizationClosed)
          return
        }
        void inlineClient.checkSession().then(session => {
          if (!authorizationActive) return
          if (!session.authenticated) {
            schedulePoll()
            return
          }
          const completedPopup = authorizationPopup
          stopAuthorization()
          try { completedPopup?.close() } catch {}
          setUploadAuthorized(true)
          void refreshHostedHistory()
          hostedUploadButton.focus()
        }).catch(() => {
          if (authorizationActive) schedulePoll()
        })
      }, 1_000)
    }
    schedulePoll()
  })

  hostedForm.addEventListener('submit', event => {
    event.preventDefault()
    void (async () => {
      if (!inlineClient) {
        hostedStatus.textContent = COPY.media.hostedAuthorizationRequired
        hostedStatus.dataset.kind = 'error'
        return
      }
      await uploadSessionPromise
      if (!uploadAuthorized) {
        hostedStatus.textContent = COPY.media.hostedAuthorizationRequired
        hostedStatus.dataset.kind = 'error'
        return
      }
      const file = root.querySelector<HTMLInputElement>('#hosted-file')!.files?.[0]
      if (!file) {
        hostedStatus.textContent = COPY.media.hostedFileMissing
        hostedStatus.dataset.kind = 'error'
        return
      }
      const read = (id: string) => root.querySelector<HTMLInputElement>(id)!.value.trim()
      const input: HostedUploadInput = {
        file,
        name: read('#hosted-name'),
        alt: read('#hosted-alt'),
        rights: read('#hosted-rights'),
        sourceUrl: read('#hosted-source'),
      }
      hostedUploadButton.disabled = true
      hostedProgress.value = 0
      hostedStatus.textContent = COPY.media.hostedUploading
      hostedStatus.dataset.kind = ''
      try {
        const result: HostedUploadResult = await inlineClient.upload(input, percent => { hostedProgress.value = percent })
        store.savePending(result.image, result.requestId)
        if (input.sourceUrl) pendingSourceUrls.set(result.requestId, input.sourceUrl)
        hostedProgress.value = 100
        hostedStatus.textContent = COPY.media.hostedReceived
        hostedStatus.dataset.kind = 'success'
        hostedForm.reset()
        root.querySelector<HTMLInputElement>('#hosted-rights')!.value = COPY.media.rightsDefault
        renderPending()
      } catch (error) {
        const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : ''
        if (code === 'UPLOAD_UNAUTHORIZED' || code === 'UNAUTHORIZED' || code === 'FORBIDDEN') {
          uploadSessionPromise = Promise.resolve(false)
          restoreAuthorization(mappedErrorMessage(error, COPY.media.hostedAuthorizationRequired))
        } else {
          hostedStatus.textContent = mappedErrorMessage(error, COPY.media.hostedBridgeError)
          hostedStatus.dataset.kind = 'error'
        }
      } finally {
        hostedUploadButton.disabled = !uploadAuthorized
      }
    })()
  })

  const renderHostedStatus = (outcome: ReturnType<HostedBridgeClient['handleMessage']>) => {
    if (outcome.kind === 'ready') {
      hostedStatus.textContent = COPY.media.hostedReady
      hostedStatus.dataset.kind = 'success'
    } else if (outcome.kind === 'completed') {
      hostedStatus.textContent = COPY.media.hostedReceived
      hostedStatus.dataset.kind = 'success'
      renderPending()
    } else if (outcome.kind === 'cancelled') {
      hostedStatus.textContent = COPY.media.hostedCancelled
      hostedStatus.dataset.kind = ''
    } else if (outcome.kind === 'error') {
      hostedStatus.textContent = COPY.media.hostedBridgeError
      hostedStatus.dataset.kind = 'error'
    }
  }

  if (bridgeClient) {
    root.querySelector<HTMLButtonElement>('#hosted-bridge-button')!.addEventListener('click', () => {
      hostedStatus.textContent = COPY.media.hostedConnect
      hostedStatus.dataset.kind = ''
      try {
        const started = bridgeClient!.start()
        activePopup = started.popup
        hostedStatus.textContent = activePopup ? COPY.media.hostedReady : COPY.media.hostedPopupBlocked
        hostedStatus.dataset.kind = activePopup ? 'success' : 'error'
      } catch {
        hostedStatus.textContent = COPY.media.hostedPopupBlocked
        hostedStatus.dataset.kind = 'error'
      }
    })
    window.addEventListener('message', (event) => {
      const outcome = bridgeClient!.handleMessage(event.data, event.source, event.origin, activePopup)
      renderHostedStatus(outcome)
    })
    const poll = window.setInterval(() => {
      if (activePopup && activePopup.closed) {
        activePopup = null
        if (hostedStatus.dataset.kind !== 'error') {
          hostedStatus.textContent = COPY.media.hostedDisconnected
          hostedStatus.dataset.kind = ''
        }
      }
    }, 500)
    void poll
  }

  controller.subscribe(() => {
    renderControllerState()
    if (controller.state.registry) renderRegistry(root.querySelector<HTMLInputElement>('#registry-search')!.value)
  })
  try {
    await controller.load()
    root.querySelector('#tip-status')!.textContent = `editor-preview · ${controller.state.registry?.tip ?? ''}`
  } catch (error) {
    root.querySelector('#tip-status')!.textContent = mappedErrorMessage(error, COPY.errors.mediaLoad)
  }
  renderRegistry()
  renderPending()

  root.querySelector<HTMLInputElement>('#registry-search')!.addEventListener('input', (event) => renderRegistry((event.target as HTMLInputElement).value))
  root.querySelector<HTMLFormElement>('#source-form')!.addEventListener('submit', async (event) => {
    event.preventDefault()
    if (!controller.state.canUploadSource) {
      sourceUploadStatus.textContent = COPY.media.sourceDisabled
      sourceUploadStatus.dataset.kind = 'error'
      return
    }
    const form = new FormData(event.currentTarget as HTMLFormElement)
    const file = form.get('file')
    if (!(file instanceof File)) {
      sourceUploadStatus.textContent = COPY.media.sourceMissing
      sourceUploadStatus.dataset.kind = 'error'
      return
    }
    sourceUploadStatus.textContent = COPY.media.sourceUploading
    sourceUploadStatus.dataset.kind = ''
    try {
      const sourceUrl = String(form.get('sourceUrl') ?? '').trim()
      const entry = await controller.uploadSourceImage({
        file,
        id: String(form.get('id') ?? ''),
        rights: String(form.get('rights') ?? ''),
        ...(sourceUrl ? { sourceUrl } : {}),
      })
      sourceUploadStatus.textContent = COPY.media.registeredSuccess(entry.id)
      sourceUploadStatus.dataset.kind = 'success'
      renderRegistry(root.querySelector<HTMLInputElement>('#registry-search')!.value)
    } catch (error) {
      sourceUploadStatus.textContent = mappedErrorMessage(error, COPY.errors.sourceUpload)
      sourceUploadStatus.dataset.kind = 'error'
    }
  })
  root.querySelector<HTMLFormElement>('#media-form')!.addEventListener('submit', async (event) => {
    event.preventDefault()
    actions.hidden = true
    if (!controller.state.canImport) {
      return updateStatus(importState('error', COPY.media.importDisabled, { errorCode: 'MEDIA_IMPORT_NOT_ALLOWED' }), 'error')
    }
    const form = new FormData(event.currentTarget as HTMLFormElement)
    const file = form.get('file')
    if (!(file instanceof File)) return updateStatus(importState('error', COPY.media.webpMissing, { errorCode: 'FILE_MISSING' }), 'error')
    updateStatus(importState('preparing', COPY.media.preparing))
    try {
      const entry = await controller.importReviewedWebp({
        file,
        id: String(form.get('id') ?? ''),
        objectBase: String(form.get('objectBase') ?? ''),
        sourceRef: String(form.get('sourceRef') ?? ''),
        rights: String(form.get('rights') ?? ''),
      })
      updateStatus(importState('success', COPY.media.registeredSuccess(entry.id), { mediaId: entry.id }), 'success')
      renderRegistry(root.querySelector<HTMLInputElement>('#registry-search')!.value)
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? String((error as { code: string }).code) : undefined
      updateStatus(importState('error', mappedErrorMessage(error, COPY.errors.mediaImport), { errorCode: code }), 'error')
    }
  })

  // Full-page fallback recovery: only accepts a locally issued, unexpired,
  // unconsumed active request and single-consumes it under a Web Lock.
  const hash = window.location.hash
  if (bridgeClient && hash.startsWith('#bridge=v1.') && typeof navigator.locks !== 'undefined') {
    try {
      const recovered = await bridgeClient.recoverFragment(hash, {
        locks: navigator.locks,
        clearFragment: () => history.replaceState(null, '', `${window.location.pathname}${window.location.search}`),
        notify: (requestId) => {
          try {
            new BroadcastChannel('minyako-media-bridge').postMessage({ requestId })
          } catch {
            // Cross-tab notification is best-effort; storage events still fire.
          }
        },
      })
      if (recovered) {
        hostedStatus.textContent = COPY.media.hostedReceived
        hostedStatus.dataset.kind = 'success'
        renderPending()
      }
    } catch {
      // Malformed or non-canonical fragments are ignored and cleared.
    }
  }
}
