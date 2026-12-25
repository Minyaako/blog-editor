import { adminSessionReady, mountAdminPage } from '../../app/bootstrap'
import { COPY, mappedErrorMessage } from '../../app/copy'
import { BlogRepositoryClient } from '../../content/blog-repository-client'
import { MusicLibraryRepository } from '../../content/music-library-repository'
import { MusicImportController } from '../../music/music-import-controller'
import { MusicImportPageFlow } from '../../music/music-import-page-flow'
import { pairMusicFiles } from '../../music/file-pairing'
import { TrackUploadClient } from '../../music/track-upload-client'
import { SingleTrackComposer } from '../../music/single-track-draft'
import { mountSingleTrackComposerView, type SingleTrackComposerViewHandle } from '../../music/single-track-composer-view'
import { MusicCoverClient } from '../../music/music-cover-client'
import { chooseMusicCover } from '../../music/music-cover-source-dialog'
import { HostedUploadClient } from '../../media/hosted-upload-client'
import { UploadServiceSessionClient } from '../../media/upload-service-session'
import type { MusicGroup, MusicLibrary } from '../../contracts/music-library'
import { mountCommitStatusCard, type CommitStatusCardHandle } from '../../publishing/commit-status-card'
import { COMPARE_URL, PREVIEW_URL } from '../../publishing/status-service'
import { watchPreview } from '../articles/editor/pages-status'
import './styles.css'

const root = document.querySelector<HTMLElement>('#nc-root')
if (!root) throw new Error('Music library requires a #nc-root boundary')

const session = await adminSessionReady
if (session?.kind === 'writable' || session?.kind === 'readonly') {
  const client = new BlogRepositoryClient(session.session)
  const repository = new MusicLibraryRepository(client, client)
  const uploadSession = new UploadServiceSessionClient()
  const upload = new TrackUploadClient({ session: uploadSession })
  const hostedUpload = new HostedUploadClient({ session: uploadSession })
  const musicCover = new MusicCoverClient({ session: uploadSession })
  const controller = new MusicImportController({ repository, upload })
  const singleComposer = new SingleTrackComposer({ repository, upload })
  const readonly = session.kind === 'readonly'

  root.innerHTML = `<section class="music-library" aria-labelledby="music-library-title">
    <div class="music-library__intro">
      <div><h2 id="music-library-title" class="sr-only">${COPY.music.heading}</h2><p>${COPY.music.description}</p></div>
    </div>
    <div class="music-library__commit-status" data-music-commit-status hidden></div>
    <div data-single-track-composer></div>
    <details class="music-library__section music-library__section--secondary" data-music-section="batch" data-music-batch-dropzone data-drag-active="false">
      <summary class="music-library__section-heading"><div><h3 id="music-batch-title">${COPY.music.batchSection}</h3><span>${COPY.music.batchDescription}</span></div><span id="music-pairing-count"></span></summary>
      <div class="music-library__details-body">
        <p id="music-batch-status" class="music-library__status" role="status" aria-live="polite">${COPY.music.batchIdle}</p>
        <label class="music-library__file-label">${COPY.music.batch}${COPY.music.batchDropHint}<input id="music-files" type="file" accept="audio/mpeg,.mp3,text/plain,.lrc" multiple data-admin-write></label>
        <div id="music-pairing" class="music-library__pairing"></div>
        <div class="music-library__actions"><button id="music-batch-save" type="button" data-admin-write>${COPY.music.batchPrimary}</button><button id="music-batch-discard" class="music-library__quiet-button" type="button" data-admin-write>${COPY.music.discardBatch}</button></div>
      </div>
    </details>
    <details class="music-library__section music-library__section--quiet" data-music-section="library" open>
      <summary class="music-library__section-heading"><div><h3 id="music-library-section-title">${COPY.music.librarySection}</h3><span>${COPY.music.libraryDescription}</span></div></summary>
      <div class="music-library__details-body">
        <p id="music-status" class="music-library__status" role="status" aria-live="polite">${COPY.music.loading}</p>
        <div class="music-library__toolbar"><label class="music-library__switch"><input id="music-enabled" type="checkbox" data-admin-write><span>${COPY.music.display}</span></label></div>
        <div class="music-library__subsection" aria-labelledby="music-groups-title">
          <div class="music-library__section-heading"><h4 id="music-groups-title">${COPY.music.group}</h4><span>${COPY.music.groupHelp}</span></div>
          <div id="music-groups" class="music-library__groups"></div>
        </div>
        <div class="music-library__subsection" aria-labelledby="music-tracks-title">
          <div class="music-library__section-heading"><h4 id="music-tracks-title">${COPY.music.tracks}</h4><label>${COPY.music.search} <input id="music-search" type="search" placeholder="${COPY.music.searchPlaceholder}"></label></div>
          <div class="music-library__table-wrap"><table><thead><tr><th><span class="sr-only">${COPY.music.clearCover}</span></th><th>${COPY.music.title}</th><th>${COPY.music.artists}</th><th>${COPY.music.groupColumn}</th><th><span class="sr-only">${COPY.music.action}</span></th></tr></thead><tbody id="music-tracks"></tbody></table></div>
        </div>
        <div class="music-library__actions"><button id="music-save" type="button" data-admin-write>${COPY.music.saveLibrary}</button></div>
      </div>
    </details>
  </section>`
  mountAdminPage({ active: 'music', title: COPY.music.pageTitle, content: root })

  const enabled = root.querySelector<HTMLInputElement>('#music-enabled')!
  const files = root.querySelector<HTMLInputElement>('#music-files')!
  const singleHost = root.querySelector<HTMLElement>('[data-single-track-composer]')!
  const batchSection = root.querySelector<HTMLDetailsElement>('[data-music-section="batch"]')!
  const batchStatus = root.querySelector<HTMLElement>('#music-batch-status')!
  const batchSave = root.querySelector<HTMLButtonElement>('#music-batch-save')!
  const batchDiscard = root.querySelector<HTMLButtonElement>('#music-batch-discard')!
  const status = root.querySelector<HTMLElement>('#music-status')!
  const pairing = root.querySelector<HTMLElement>('#music-pairing')!
  const pairingCount = root.querySelector<HTMLElement>('#music-pairing-count')!
  const groups = root.querySelector<HTMLElement>('#music-groups')!
  const search = root.querySelector<HTMLInputElement>('#music-search')!
  const tracks = root.querySelector<HTMLElement>('#music-tracks')!
  const save = root.querySelector<HTMLButtonElement>('#music-save')!
  const commitStatusHost = root.querySelector<HTMLElement>('[data-music-commit-status]')!
  const importFlow = new MusicImportPageFlow(controller)
  let libraryDirty = false
  let activeOperation: 'single' | 'batch' | 'library' | null = null
  let singleViewBusy = false
  let singleView: SingleTrackComposerViewHandle | null = null
  let batchMessage: string | null = null
  const draftGroupIds = new Set<string>()
  let coverSelectionRevision = 0
  let choosingTrackCover = false
  let commitStatusCard: CommitStatusCardHandle | undefined
  const musicPreviewUrl = new URL('/', PREVIEW_URL).toString()

  const groupById = (library: MusicLibrary) => new Map(library.groups.map((group) => [group.id, group]))
  const hasBatchChanges = () => libraryDirty || importFlow.state.selectedPairs.length > 0 || importFlow.state.pendingManifestSave
  const singleHasUnsavedChanges = () => singleView?.hasUnsavedChanges ?? singleComposer.hasUnsavedChanges
  const pageBusy = () => activeOperation !== null || singleViewBusy || choosingTrackCover
  const retrySeconds = (retryAt: number) => Math.max(0, Math.ceil((retryAt - Date.now()) / 1000))
  const invalidateCoverSelection = () => { coverSelectionRevision += 1 }
  const removeDraftGroups = () => {
    if (draftGroupIds.size === 0) return
    controller.state.library.groups = controller.state.library.groups.filter(({ id }) => !draftGroupIds.has(id))
    draftGroupIds.clear()
  }
  const addDiscoveredGroups = (discovered: readonly MusicGroup[]) => {
    const known = new Set(controller.state.library.groups.map(({ id }) => id))
    let nextOrder = controller.state.library.groups.reduce((maximum, group) => Math.max(maximum, group.order), -1) + 1
    for (const group of discovered) {
      if (known.has(group.id)) continue
      controller.state.library.groups.push({ ...group, order: nextOrder })
      draftGroupIds.add(group.id)
      nextOrder += 1
      known.add(group.id)
    }
  }
  const renderPairing = () => {
    const selectedPairs = importFlow.state.selectedPairs
    const rows = controller.state.rows.length > 0
      ? controller.state.rows
      : selectedPairs.map((pair) => ({ pair, status: 'pending' as const }))
    pairing.replaceChildren()
    pairingCount.textContent = rows.length === 0 ? COPY.music.noFiles : COPY.music.pairCount(rows.length)
    if (rows.length === 0) return
    for (const [index, row] of rows.entries()) {
      const { pair } = row
      const item = document.createElement('article')
      item.className = 'music-library__pair'
      const title = document.createElement('strong')
      title.textContent = COPY.music.pairTitle(pair.groupId, pair.stem)
      const details = document.createElement('span')
      const outcome = row.status === 'uploading'
        ? `${COPY.music.uploading} ${row.progress ?? 0}%`
        : row.status === 'processing'
          ? COPY.music.phaseLabel('processing-track')
          : row.status === 'waiting' && row.retryAt !== undefined
            ? COPY.music.retryCountdown(retrySeconds(row.retryAt))
            : row.status === 'error'
              ? COPY.music.failedReason(mappedErrorMessage(row.error, COPY.errors.musicUpload))
              : row.status === 'success' ? COPY.music.uploaded : COPY.music.pending
      details.textContent = COPY.music.pairState(pair.audio ? COPY.music.audio : COPY.music.missingAudio, pair.lyrics ? COPY.music.lyrics : COPY.music.noLyrics, outcome)
      item.append(title, details)
      if (row.status === 'error') {
        const retry = document.createElement('button')
        retry.type = 'button'
        retry.textContent = COPY.music.retryRow
        retry.setAttribute('aria-label', COPY.music.retryRowLabel(pair.stem))
        retry.disabled = readonly || pageBusy()
        retry.addEventListener('click', () => { void retryBatchRow(index) })
        item.append(retry)
      }
      pairing.append(item)
    }
  }

  const renderGroups = () => {
    groups.replaceChildren()
    for (const group of controller.state.library.groups) {
      const row = document.createElement('div')
      row.className = 'music-library__group'
      const id = document.createElement('code')
      id.textContent = group.id
      const label = document.createElement('input')
      label.type = 'text'
      label.value = group.label
      label.setAttribute('aria-label', COPY.music.groupName(group.id))
      label.disabled = readonly || pageBusy() || group.id === '0'
      label.addEventListener('input', () => { clearCommitStatus(); invalidateCoverSelection(); group.label = label.value; if (!draftGroupIds.has(group.id)) libraryDirty = true; syncBeforeUnload() })
      const order = document.createElement('input')
      order.type = 'number'
      order.min = '0'
      order.step = '1'
      order.value = String(group.order)
      order.setAttribute('aria-label', COPY.music.groupOrder(group.id))
      order.disabled = readonly || pageBusy() || group.id === '0'
      order.addEventListener('change', () => {
        const value = Number(order.value)
        if (Number.isSafeInteger(value) && value >= 0) { clearCommitStatus(); invalidateCoverSelection(); group.order = value; if (!draftGroupIds.has(group.id)) libraryDirty = true; syncBeforeUnload() }
        else order.value = String(group.order)
      })
      const listedLabel = document.createElement('label')
      const listed = document.createElement('input')
      listed.type = 'checkbox'
      listed.checked = group.listed
      listed.disabled = readonly || pageBusy() || group.id === '0'
      listed.addEventListener('change', () => { clearCommitStatus(); invalidateCoverSelection(); group.listed = listed.checked; if (!draftGroupIds.has(group.id)) libraryDirty = true; syncBeforeUnload() })
      listedLabel.append(listed, document.createTextNode(COPY.music.listed))
      row.append(id, label, order, listedLabel)
      groups.append(row)
    }
    if (controller.state.library.groups.length === 0) groups.textContent = COPY.music.noGroups
  }

  const renderTracks = () => {
    tracks.replaceChildren()
    const query = search.value.trim().toLocaleLowerCase()
    const groupMap = groupById(controller.state.library)
    const visible = controller.state.library.tracks.filter((track) => {
      if (!query) return true
      return [track.title, ...track.artists, track.groupId].join(' ').toLocaleLowerCase().includes(query)
    })
    for (const track of visible) {
      const row = document.createElement('tr')
      const cover = document.createElement('td')
      if (track.cover) {
        const image = document.createElement('img')
        image.className = 'music-library__track-cover'
        image.src = track.cover.url
        image.alt = track.title
        cover.append(image)
      }
      const title = document.createElement('td')
      title.textContent = track.title
      const artists = document.createElement('td')
      artists.textContent = track.artists.join('、')
      const group = document.createElement('td')
      group.textContent = groupMap.get(track.groupId)?.label ?? COPY.music.groupFallback(track.groupId)
      const action = document.createElement('td')
      const changeCover = document.createElement('button')
      changeCover.type = 'button'
      changeCover.textContent = COPY.music.singleCover
      changeCover.disabled = readonly || pageBusy()
      changeCover.dataset.adminWrite = ''
      changeCover.setAttribute('aria-label', COPY.music.changeCover(track.title))
      changeCover.addEventListener('click', () => { void startCoverSelection(track.id, changeCover) })
      const clearCover = document.createElement('button')
      clearCover.type = 'button'
      clearCover.textContent = COPY.music.clearCover
      clearCover.disabled = readonly || pageBusy() || !track.cover
      clearCover.dataset.adminWrite = ''
      clearCover.setAttribute('aria-label', COPY.music.clearTrackCover(track.title))
      clearCover.addEventListener('click', () => {
        clearCommitStatus()
        controller.setTrackCover(track.id, null)
        libraryDirty = true
        syncBeforeUnload()
        renderTracks()
      })
      const remove = document.createElement('button')
      remove.type = 'button'
      remove.textContent = COPY.music.removeReference
      remove.disabled = readonly || pageBusy()
      remove.dataset.adminWrite = ''
      remove.setAttribute('aria-label', COPY.music.removeReferenceLabel(track.title))
      remove.addEventListener('click', () => {
        clearCommitStatus()
        invalidateCoverSelection()
        controller.state.library.tracks = controller.state.library.tracks.filter(({ id }) => id !== track.id)
        libraryDirty = true
        syncBeforeUnload()
        renderTracks()
        status.textContent = COPY.music.removed
      })
      action.append(changeCover, clearCover, remove)
      row.append(cover, title, artists, group, action)
      tracks.append(row)
    }
    if (visible.length === 0) {
      const empty = document.createElement('tr')
      const cell = document.createElement('td')
      cell.colSpan = 5
      cell.textContent = COPY.music.noTracks
      empty.append(cell)
      tracks.append(empty)
    }
  }

  const render = () => {
    enabled.checked = controller.state.library.enabled
    enabled.disabled = readonly || pageBusy()
    enabled.onchange = () => { clearCommitStatus(); invalidateCoverSelection(); controller.state.library.enabled = enabled.checked; libraryDirty = true; syncBeforeUnload() }
    renderPairing()
    renderGroups()
    renderTracks()
    singleView?.setGroups(controller.state.library.groups)
    singleView?.setReadOnly(readonly)
    singleView?.setExternalBusy(activeOperation !== null || choosingTrackCover)
    batchSave.textContent = importFlow.state.pendingManifestSave ? COPY.music.retryManifest : COPY.music.batchPrimary

    const activeRow = controller.state.rows.find((row) => row.status === 'uploading' || row.status === 'processing' || row.status === 'waiting')
    const failedRows = controller.state.rows.filter((row) => row.status === 'error')
    batchStatus.textContent = batchMessage ?? (activeRow?.status === 'uploading'
      ? COPY.music.batchUploading(activeRow.pair.stem, activeRow.progress ?? 0)
      : activeRow?.status === 'processing'
        ? COPY.music.batchProcessing(activeRow.pair.stem)
        : activeRow?.status === 'waiting' && activeRow.retryAt !== undefined
          ? COPY.music.batchWaiting(activeRow.pair.stem, retrySeconds(activeRow.retryAt))
          : failedRows.length > 0
            ? COPY.music.batchFailed(failedRows.length)
            : importFlow.state.selectedPairs.length > 0
              ? COPY.music.batchQueued(importFlow.state.selectedPairs.length)
              : COPY.music.batchIdle)

    const busy = pageBusy()
    files.disabled = readonly || busy
    batchSave.disabled = readonly || busy || (importFlow.state.selectedPairs.length === 0 && !importFlow.state.pendingManifestSave)
    batchDiscard.disabled = readonly || busy || (importFlow.state.selectedPairs.length === 0 && !importFlow.state.pendingManifestSave)
    save.disabled = readonly || busy || importFlow.state.selectedPairs.length > 0 || importFlow.state.pendingManifestSave
  }

  const beforeUnload = (event: BeforeUnloadEvent) => {
    event.preventDefault()
    event.returnValue = ''
  }
  let beforeUnloadAttached = false
  const syncBeforeUnload = () => {
    const shouldAttach = singleHasUnsavedChanges() || hasBatchChanges()
    if (shouldAttach === beforeUnloadAttached) return
    beforeUnloadAttached = shouldAttach
    if (shouldAttach) window.addEventListener('beforeunload', beforeUnload)
    else window.removeEventListener('beforeunload', beforeUnload)
  }

  const clearCommitStatus = () => {
    commitStatusCard?.abort()
    commitStatusHost.hidden = true
  }
  const showCommitStatus = (commit: string) => {
    if (!commit) return
    commitStatusHost.hidden = false
    if (commitStatusCard) {
      commitStatusCard.update(commit, musicPreviewUrl)
      return
    }
    commitStatusCard = mountCommitStatusCard(commitStatusHost, {
      commit,
      contentUrl: musicPreviewUrl,
      compareUrl: COMPARE_URL,
      watch: watchPreview,
    })
  }
  const refreshSingleComposerAfterCommit = async (): Promise<void> => {
    try {
      await singleComposer.load()
    } catch (refreshError) {
      status.textContent = mappedErrorMessage(refreshError, COPY.errors.musicLoad)
    }
  }

  const startCoverSelection = async (trackId: string, trigger: HTMLElement) => {
    if (readonly || pageBusy()) return
    const revision = ++coverSelectionRevision
    choosingTrackCover = true
    render()
    try {
      const cover = await chooseMusicCover({ trigger, upload: hostedUpload, musicCover })
      if (!cover || revision !== coverSelectionRevision) return
      clearCommitStatus()
      controller.setTrackCover(trackId, cover)
      libraryDirty = true
      status.textContent = COPY.music.fileReady
      syncBeforeUnload()
    } catch (error) {
      status.textContent = mappedErrorMessage(error, COPY.errors.musicCoverSource)
    } finally {
      choosingTrackCover = false
      render()
      tracks.querySelector<HTMLButtonElement>(`button[aria-label="${CSS.escape(trigger.getAttribute('aria-label') ?? '')}"]`)?.focus()
    }
  }

  singleView = mountSingleTrackComposerView({
    target: singleHost,
    composer: singleComposer,
    hostedUpload,
    musicCover,
    onChooseCover: () => chooseMusicCover({
      trigger: singleHost.querySelector<HTMLButtonElement>('#music-single-cover')!,
      upload: hostedUpload,
      musicCover,
    }),
    groups: controller.state.library.groups,
    readOnly: readonly,
    beforeSave: () => hasBatchChanges() ? COPY.music.singleBlockedByBatch : null,
    onBusyChange: busy => {
      singleViewBusy = busy
      render()
    },
    onStateChange: () => {
      if (singleHasUnsavedChanges()) clearCommitStatus()
      invalidateCoverSelection()
      render()
      syncBeforeUnload()
    },
    onCommit: async result => {
      libraryDirty = false
      controller.acceptCommittedLibrary(result)
      showCommitStatus(result.commit)
      render()
      syncBeforeUnload()
      try {
        await controller.load()
      } catch (refreshError) {
        status.textContent = mappedErrorMessage(refreshError, COPY.errors.musicLoad)
      }
      render()
    },
  })

  files.addEventListener('change', () => {
    if (files.disabled) return
    clearCommitStatus()
    invalidateCoverSelection()
    const parsed = pairMusicFiles(files.files ?? [])
    batchMessage = null
    importFlow.setSelectedPairs(parsed.pairs)
    removeDraftGroups()
    addDiscoveredGroups(parsed.groups)
    if (importFlow.state.selectedPairs.length > 0) batchSection.open = true
    render()
    batchMessage = importFlow.state.selectedPairs.length > 0 ? COPY.music.batchQueued(importFlow.state.selectedPairs.length) : COPY.music.fileEmpty
    render()
    syncBeforeUnload()
  })
  let batchDragDepth = 0
  const batchFileDrag = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files')
  batchSection.addEventListener('dragenter', event => {
    if (!batchFileDrag(event)) return
    event.preventDefault()
    if (files.disabled) return
    batchDragDepth += 1
    batchSection.dataset.dragActive = 'true'
  })
  batchSection.addEventListener('dragover', event => {
    if (!batchFileDrag(event)) return
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = files.disabled ? 'none' : 'copy'
  })
  batchSection.addEventListener('dragleave', event => {
    if (!batchFileDrag(event)) return
    batchDragDepth = Math.max(0, batchDragDepth - 1)
    if (batchDragDepth === 0) batchSection.dataset.dragActive = 'false'
  })
  batchSection.addEventListener('drop', event => {
    if (!batchFileDrag(event)) return
    event.preventDefault()
    batchDragDepth = 0
    batchSection.dataset.dragActive = 'false'
    if (files.disabled) return
    const dropped = Array.from(event.dataTransfer?.files ?? [])
    batchSection.open = true
    if (!dropped.length || dropped.some(file => !/\.(mp3|lrc)$/i.test(file.name))) {
      batchMessage = COPY.music.batchDropTypeError
      render()
      return
    }
    try {
      const transfer = new DataTransfer()
      dropped.forEach(file => transfer.items.add(file))
      files.files = transfer.files
      files.dispatchEvent(new Event('change', { bubbles: true }))
    } catch {
      batchMessage = COPY.music.batchDropUnavailable
      render()
    }
  })
  batchDiscard.addEventListener('click', () => {
    if (!window.confirm(COPY.music.discardBatchConfirm)) return
    clearCommitStatus()
    invalidateCoverSelection()
    importFlow.setSelectedPairs([])
    removeDraftGroups()
    files.value = ''
    batchMessage = null
    batchSection.open = false
    render()
    syncBeforeUnload()
  })
  search.addEventListener('input', renderTracks)
  const runBatchAction = async (action: () => ReturnType<MusicImportPageFlow['save']>) => {
    if (singleHasUnsavedChanges()) {
      batchMessage = COPY.music.batchBlockedBySingle
      render()
      return
    }
    clearCommitStatus()
    batchMessage = null
    render()
    try {
      const result = await action()
      if (result.kind === 'import') {
        if (result.failures === 0) files.value = ''
        batchMessage = result.failures === 0 ? COPY.music.saved(result.commit ?? '') : COPY.music.partialSaved(result.commit ?? '')
      } else {
        batchMessage = COPY.music.saved(result.commit)
      }
      const { commit } = result
      if (commit) showCommitStatus(commit)
      if (importFlow.state.selectedPairs.length === 0 && !importFlow.state.pendingManifestSave) files.value = ''
      if (importFlow.state.selectedPairs.length === 0 && !importFlow.state.pendingManifestSave) batchSection.open = false
      draftGroupIds.clear()
      libraryDirty = false
      await refreshSingleComposerAfterCommit()
    } catch (error) {
      batchMessage = mappedErrorMessage(error, COPY.music.saveFailed)
    } finally { render(); syncBeforeUnload() }
  }
  const retryBatchRow = async (index: number) => { await runBatchAction(() => importFlow.retryRow(index)) }
  batchSave.addEventListener('click', () => { void runBatchAction(() => importFlow.save()) })
  save.addEventListener('click', async () => {
    if (singleHasUnsavedChanges()) {
      status.textContent = COPY.music.batchBlockedBySingle
      return
    }
    clearCommitStatus()
    status.textContent = COPY.music.saving
    try {
      const result = await controller.save()
      libraryDirty = false
      status.textContent = COPY.music.saved(result.commit)
      showCommitStatus(result.commit)
      await refreshSingleComposerAfterCommit()
    } catch (error) {
      status.textContent = mappedErrorMessage(error, COPY.music.saveFailed)
    } finally { render(); syncBeforeUnload() }
  })

  controller.subscribe(() => { invalidateCoverSelection(); render(); syncBeforeUnload() })
  controller.operationCoordinator.subscribe((lease) => {
    if (lease) invalidateCoverSelection()
    activeOperation = lease?.kind ?? null
    render()
  })
  window.addEventListener('pagehide', event => {
    if (event.persisted) return
    commitStatusCard?.abort()
    singleView?.destroy()
  })

  try {
    await controller.load()
    render()
    status.textContent = readonly ? COPY.music.readonlyLoaded : COPY.music.loaded(controller.state.library.tracks.length)
  } catch (error) {
    status.textContent = mappedErrorMessage(error, COPY.errors.musicLoad)
  }
}
