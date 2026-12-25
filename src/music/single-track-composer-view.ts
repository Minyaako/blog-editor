import { COPY, mappedErrorMessage } from '../app/copy'
import type { MusicCover, MusicGroup } from '../contracts/music-library'
import type { HostedUploadClient } from '../media/hosted-upload-client'
import { extractEmbeddedArtwork, type EmbeddedArtwork } from './embedded-artwork'
import type { MusicCoverClient } from './music-cover-client'
import { SingleTrackComposer, type SingleTrackSaveResult } from './single-track-draft'

type ArtworkState = 'idle' | 'reading' | 'embedded' | 'missing' | 'suppressed' | 'failed'

export interface SingleTrackCoverRequest {
  readonly audio: File | null
  readonly currentCover: MusicCover | null
}

export interface SingleTrackComposerViewOptions {
  readonly target: HTMLElement
  readonly composer: SingleTrackComposer
  readonly hostedUpload: Pick<HostedUploadClient, 'upload'>
  readonly musicCover: Pick<MusicCoverClient, 'derive'>
  readonly groups?: readonly MusicGroup[]
  readonly expectedParent?: string
  readonly readOnly?: boolean
  readonly beforeSave?: () => string | null
  readonly onCommit?: (result: SingleTrackSaveResult) => void | Promise<void>
  readonly onStateChange?: () => void
  readonly onBusyChange?: (busy: boolean) => void
  readonly onChooseCover?: (request: SingleTrackCoverRequest) => Promise<MusicCover | null>
  readonly extractArtwork?: typeof extractEmbeddedArtwork
  readonly createObjectUrl?: (blob: Blob) => string
  readonly revokeObjectUrl?: (url: string) => void
  readonly confirmDiscard?: () => boolean
}

export interface SingleTrackComposerViewHandle {
  readonly element: HTMLElement
  readonly hasUnsavedChanges: boolean
  save(): Promise<SingleTrackSaveResult | null>
  discard(): void
  setCover(cover: MusicCover): void
  setGroups(groups: readonly MusicGroup[]): void
  setExternalBusy(busy: boolean): void
  setReadOnly(readOnly: boolean): void
  destroy(): void
}

function extension(file: File): string {
  const match = /\.([^.]+)$/u.exec(file.name.trim())
  return match?.[1]?.toLocaleLowerCase() ?? ''
}

function stem(file: File): string {
  return file.name.replace(/\.[^.]+$/u, '') || file.name
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KiB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`
}

function duration(seconds: number): string {
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`
}

function isFileDrag(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files')
}

export function mountSingleTrackComposerView(options: SingleTrackComposerViewOptions): SingleTrackComposerViewHandle {
  const section = document.createElement('section')
  section.className = 'music-library__section music-library__composer'
  section.dataset.musicSection = 'single'
  section.setAttribute('aria-labelledby', 'music-single-title')
  section.innerHTML = `
    <div class="music-library__section-heading music-library__composer-heading">
      <div><h3 id="music-single-title">${COPY.music.single}</h3><p>${COPY.music.singleDescription}</p></div>
    </div>
    <div class="music-library__dropzone" data-music-single-dropzone data-drag-active="false">
      <div class="music-library__dropzone-copy"><strong>${COPY.music.singleDropTitle}</strong><span>${COPY.music.singleDropHelp}</span></div>
      <div class="music-library__file-actions">
        <label class="music-library__file-trigger music-library__file-trigger--primary">${COPY.music.chooseAudio}<input id="music-single-mp3" class="visually-hidden" type="file" accept="audio/mpeg,.mp3" aria-label="${COPY.music.singleMp3}" required data-admin-write></label>
        <label class="music-library__file-trigger">${COPY.music.chooseLyrics}<input id="music-single-lyrics" class="visually-hidden" type="file" accept="text/plain,.lrc" aria-label="${COPY.music.singleLyrics}" data-admin-write></label>
      </div>
      <p class="music-library__drop-feedback" data-music-drop-feedback>${COPY.music.singleDropPrompt}</p>
    </div>
    <p id="music-single-status" class="music-library__status" role="status" aria-live="polite">${COPY.music.singleIdle}</p>
    <article id="music-single-summary" class="music-library__track-summary" hidden>
      <div class="music-library__summary-cover">
        <img id="music-single-cover-preview" alt="" hidden>
        <span class="music-library__cover-placeholder" aria-hidden="true">♪</span>
      </div>
      <div class="music-library__summary-body">
        <div class="music-library__summary-heading"><strong data-music-summary-title></strong><p data-music-summary-meta></p></div>
        <p class="music-library__cover-state" data-music-cover-state></p>
        <dl id="music-single-details" class="music-library__track-details" hidden></dl>
        <div class="music-library__composer-cover">
          <button id="music-single-cover" type="button" data-admin-write hidden>${COPY.music.singleCover}</button>
          <button id="music-single-cover-clear" class="music-library__quiet-button" type="button" data-admin-write hidden>${COPY.music.clearCover}</button>
        </div>
      </div>
    </article>
    <label class="music-library__group-select"><span>${COPY.music.groupColumn}</span><select id="music-single-group" data-admin-write></select></label>
    <div class="music-library__actions music-library__composer-actions"><button id="music-single-save" class="music-library__primary-action" type="button" data-admin-write>${COPY.music.singlePrimary}</button><button id="music-single-discard" class="music-library__quiet-button" type="button" data-admin-write>${COPY.music.discardSingle}</button></div>`
  options.target.replaceChildren(section)

  const composer = options.composer
  const audioInput = section.querySelector<HTMLInputElement>('#music-single-mp3')!
  const lyricsInput = section.querySelector<HTMLInputElement>('#music-single-lyrics')!
  const groupSelect = section.querySelector<HTMLSelectElement>('#music-single-group')!
  const coverButton = section.querySelector<HTMLButtonElement>('#music-single-cover')!
  const clearCoverButton = section.querySelector<HTMLButtonElement>('#music-single-cover-clear')!
  const saveButton = section.querySelector<HTMLButtonElement>('#music-single-save')!
  const discardButton = section.querySelector<HTMLButtonElement>('#music-single-discard')!
  const status = section.querySelector<HTMLElement>('#music-single-status')!
  const summary = section.querySelector<HTMLElement>('#music-single-summary')!
  const summaryTitle = section.querySelector<HTMLElement>('[data-music-summary-title]')!
  const summaryMeta = section.querySelector<HTMLElement>('[data-music-summary-meta]')!
  const details = section.querySelector<HTMLElement>('#music-single-details')!
  const preview = section.querySelector<HTMLImageElement>('#music-single-cover-preview')!
  const placeholder = section.querySelector<HTMLElement>('.music-library__cover-placeholder')!
  const coverState = section.querySelector<HTMLElement>('[data-music-cover-state]')!
  const dropzone = section.querySelector<HTMLElement>('[data-music-single-dropzone]')!
  const dropFeedback = section.querySelector<HTMLElement>('[data-music-drop-feedback]')!

  const extractArtwork = options.extractArtwork ?? extractEmbeddedArtwork
  const createObjectUrl = options.createObjectUrl ?? ((blob: Blob) => URL.createObjectURL(blob))
  const revokeObjectUrl = options.revokeObjectUrl ?? ((url: string) => URL.revokeObjectURL(url))
  let groups = [...(options.groups ?? [])]
  let readOnly = options.readOnly ?? false
  let externalBusy = false
  let actionBusy = false
  let artwork: EmbeddedArtwork | null = null
  let artworkFile: File | null = null
  let artworkUrl: string | null = null
  let artworkState: ArtworkState = 'idle'
  let coverSuppressed = false
  let uploadedSourceImageId: string | null = null
  let message: string | null = null
  let feedback: string = COPY.music.singleDropPrompt
  let selectionRevision = 0
  let expectedParentLoaded = false
  let dragDepth = 0
  let destroyed = false

  let pendingCommit: SingleTrackSaveResult | null = null
  const mutationBlocked = () => destroyed || actionBusy || externalBusy || readOnly || pendingCommit !== null
  const preparing = () => artworkState === 'reading'
  const notifyState = () => { if (!destroyed) options.onStateChange?.() }
  const clearArtworkUrl = () => {
    if (artworkUrl !== null) revokeObjectUrl(artworkUrl)
    artworkUrl = null
  }
  const clearArtwork = () => {
    clearArtworkUrl()
    artwork = null
    artworkFile = null
    uploadedSourceImageId = null
  }
  const setActionBusy = (busy: boolean) => {
    actionBusy = busy
    if (!destroyed) options.onBusyChange?.(busy)
    render()
  }
  const displayArtwork = (next: EmbeddedArtwork | null) => {
    clearArtworkUrl()
    artwork = next
    artworkFile = null
    if (next) artworkUrl = createObjectUrl(new Blob([next.bytes.slice().buffer as ArrayBuffer], { type: next.contentType }))
  }

  const artworkMessage = (): string => {
    if (composer.state.derivedCover) return COPY.music.coverReady
    if (artworkState === 'reading') return COPY.music.coverReading
    if (artworkState === 'embedded' && !coverSuppressed) return COPY.music.coverEmbedded
    if (artworkState === 'suppressed' || coverSuppressed) return COPY.music.coverNoneSelected
    if (artworkState === 'failed') return COPY.music.coverReadFailed
    return COPY.music.coverMissing
  }

  const stateMessage = (): string => {
    if (message !== null) return message
    const state = composer.state
    if (state.phase === 'uploading-track') return COPY.music.singleUploading(state.progress ?? 0)
    if (state.phase === 'processing-track') return COPY.music.singleProcessing
    if (state.phase === 'saving' || state.phase === 'ready-to-save') return COPY.music.singleSaving
    if (state.phase === 'error') return state.error ?? COPY.music.saveFailed
    return state.mp3 ? COPY.music.singleReady : COPY.music.singleIdle
  }

  const renderGroups = () => {
    const selected = groupSelect.value
    groupSelect.replaceChildren(...groups.map(group => {
      const option = document.createElement('option')
      option.value = group.id
      option.textContent = group.label
      return option
    }))
    if ([...groupSelect.options].some(option => option.value === selected)) groupSelect.value = selected
    else if ([...groupSelect.options].some(option => option.value === '0')) groupSelect.value = '0'
  }

  const renderDetails = () => {
    const uploaded = composer.state.uploadedTrack
    details.hidden = !uploaded
    details.replaceChildren()
    if (!uploaded) return
    const rows: Array<[string, string]> = [
      [COPY.music.title, uploaded.title],
      [COPY.music.artists, uploaded.artists.join('、')],
      [COPY.music.album, uploaded.album ?? '—'],
      [COPY.music.duration, duration(uploaded.duration)],
      [COPY.music.phase, COPY.music.phaseLabel(composer.state.phase)],
    ]
    for (const [label, value] of rows) {
      const term = document.createElement('dt')
      term.textContent = label
      const description = document.createElement('dd')
      description.textContent = value
      details.append(term, description)
    }
  }

  const renderSummary = () => {
    const { mp3: displayedFile, lyrics, uploadedTrack: uploaded } = composer.state
    summary.hidden = displayedFile === null && uploaded === null
    if (summary.hidden) return
    summaryTitle.textContent = uploaded?.title || (displayedFile ? stem(displayedFile) : COPY.music.unknownTrack)
    summaryMeta.textContent = uploaded
      ? `${uploaded.artists.join('、')} · ${duration(uploaded.duration)}`
      : displayedFile ? `${displayedFile.name} · ${formatBytes(displayedFile.size)}${lyrics ? ` · ${COPY.music.lyricsAttached}` : ''}` : ''

    const remoteCover = composer.state.derivedCover
    const localCover = !coverSuppressed ? artworkUrl : null
    const previewUrl = remoteCover?.url ?? localCover
    preview.hidden = !previewUrl
    placeholder.hidden = Boolean(previewUrl)
    if (previewUrl) {
      preview.src = previewUrl
      preview.alt = COPY.music.coverPreviewAlt(summaryTitle.textContent ?? COPY.music.unknownTrack)
    } else {
      preview.removeAttribute('src')
      preview.alt = ''
    }
    coverState.textContent = artworkMessage()
    clearCoverButton.hidden = !remoteCover && !localCover
    coverButton.hidden = options.onChooseCover === undefined
    renderDetails()
  }

  function render(): void {
    if (destroyed) return
    renderGroups()
    renderSummary()
    status.textContent = stateMessage()
    dropFeedback.textContent = feedback
    dropFeedback.dataset.notice = feedback === COPY.music.singleDropUnsupported || feedback === COPY.music.singleDropOne ? 'true' : 'false'
    const busy = actionBusy || externalBusy || pendingCommit !== null
    for (const element of [audioInput, lyricsInput, groupSelect, coverButton, saveButton, discardButton]) element.disabled = readOnly || busy
    clearCoverButton.disabled = readOnly || busy
    saveButton.disabled = readOnly || actionBusy || externalBusy || preparing() || (composer.state.mp3 === null && pendingCommit === null)
    coverButton.disabled = readOnly || busy || preparing()
    section.dataset.hasTrack = composer.state.mp3 === null ? 'false' : 'true'
    section.dataset.hasDraft = composer.hasUnsavedChanges || pendingCommit !== null ? 'true' : 'false'
    discardButton.disabled = readOnly || busy || !composer.hasUnsavedChanges
    saveButton.textContent = pendingCommit ? COPY.music.retryCommitSync : composer.state.phase === 'error' && composer.state.uploadedTrack ? COPY.music.retrySave : COPY.music.singlePrimary
    section.dataset.busy = actionBusy ? 'true' : 'false'
  }

  const setLyrics = (file: File | null) => {
    if (mutationBlocked()) return
    if (file && extension(file) !== 'lrc') {
      lyricsInput.value = ''
      feedback = COPY.music.singleDropUnsupported
      render()
      return
    }
    message = null
    feedback = file ? COPY.music.fileSelected(file.name) : COPY.music.singleDropPrompt
    composer.setFiles(composer.state.mp3, file)
    render()
    notifyState()
  }

  const readMp3Artwork = async (file: File, revision: number): Promise<void> => {
    try {
      const next = await extractArtwork(file)
      if (destroyed || revision !== selectionRevision || composer.state.mp3 !== file) return
      displayArtwork(next)
      artworkState = next ? 'embedded' : 'missing'
    } catch {
      if (destroyed || revision !== selectionRevision || composer.state.mp3 !== file) return
      displayArtwork(null)
      artworkState = 'failed'
    }
    render()
    notifyState()
  }

  const setAudio = async (file: File | null): Promise<void> => {
    if (mutationBlocked()) return
    const revision = ++selectionRevision
    clearArtwork()
    coverSuppressed = false
    message = null
    composer.clearCover()
    if (!file || extension(file) !== 'mp3') {
      audioInput.value = ''
      artworkState = 'idle'
      feedback = file ? COPY.music.singleDropUnsupported : COPY.music.singleDropPrompt
      composer.setFiles(null, composer.state.lyrics)
      return
    }
    feedback = COPY.music.fileSelected(file.name)
    artworkState = 'reading'
    composer.setFiles(file, composer.state.lyrics)
    await readMp3Artwork(file, revision)
  }

  const assignDroppedFile = (input: HTMLInputElement, file: File) => {
    try {
      const transfer = new DataTransfer()
      transfer.items.add(file)
      input.files = transfer.files
    } catch {
      // The selected-file summary remains the source of truth in browsers that
      // do not permit assigning a synthetic FileList.
    }
  }

  const onDragEnter = (event: DragEvent) => {
    if (!isFileDrag(event)) return
    event.preventDefault()
    if (mutationBlocked()) return
    dragDepth += 1
    dropzone.dataset.dragActive = 'true'
  }
  const onDragOver = (event: DragEvent) => {
    if (!isFileDrag(event)) return
    event.preventDefault()
    if (mutationBlocked()) {
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none'
      return
    }
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    dropzone.dataset.dragActive = 'true'
  }
  const onDragLeave = (event: DragEvent) => {
    if (!isFileDrag(event)) return
    dragDepth = Math.max(0, dragDepth - 1)
    if (dragDepth === 0) dropzone.dataset.dragActive = 'false'
  }
  const onDrop = (event: DragEvent) => {
    if (!isFileDrag(event)) return
    event.preventDefault()
    dragDepth = 0
    dropzone.dataset.dragActive = 'false'
    if (mutationBlocked()) return
    const dropped = [...(event.dataTransfer?.files ?? [])]
    if (dropped.length !== 1) {
      feedback = COPY.music.singleDropOne
      render()
      return
    }
    const file = dropped[0]!
    const kind = extension(file)
    if (kind === 'lrc') {
      assignDroppedFile(lyricsInput, file)
      setLyrics(file)
      return
    }
    if (kind === 'mp3') {
      assignDroppedFile(audioInput, file)
      void setAudio(file)
      return
    }
    feedback = COPY.music.singleDropUnsupported
    render()
  }

  const ensureExpectedParent = async () => {
    if (expectedParentLoaded || options.expectedParent === undefined) return
    await composer.load(options.expectedParent)
    expectedParentLoaded = true
  }

  const uploadEmbeddedCover = async (): Promise<void> => {
    if (!artwork || coverSuppressed || composer.state.derivedCover) return
    message = COPY.music.coverUploading(0)
    render()
    if (uploadedSourceImageId === null) {
      const sourceAudio = composer.state.mp3
      artworkFile ??= new File([artwork.bytes.slice().buffer as ArrayBuffer], `${sourceAudio ? stem(sourceAudio) : 'track'}-cover.${artwork.extension}`, { type: artwork.contentType })
      const uploaded = await options.hostedUpload.upload({ file: artworkFile, name: sourceAudio ? `${stem(sourceAudio)} cover` : undefined }, percent => {
        message = COPY.music.coverUploading(percent)
        render()
      })
      uploadedSourceImageId = uploaded.image.providerId
    }
    if (destroyed) throw new Error('Composer closed')
    message = COPY.music.coverDeriving
    render()
    const cover = await options.musicCover.derive(uploadedSourceImageId)
    if (destroyed) throw new Error('Composer closed')
    composer.setCover(cover)
  }

  const syncCommit = async (result: SingleTrackSaveResult): Promise<void> => {
    pendingCommit = result
    try {
      await options.onCommit?.(result)
      pendingCommit = null
      message = COPY.music.saved(result.commit)
    } catch {
      message = COPY.music.commitSyncFailed(result.commit)
    }
    render()
  }

  const save = async (): Promise<SingleTrackSaveResult | null> => {
    if (destroyed || actionBusy || externalBusy || readOnly || preparing()) return null
    if (pendingCommit) {
      const result = pendingCommit
      setActionBusy(true)
      try { await syncCommit(result); return result } finally { setActionBusy(false); notifyState() }
    }
    const blocked = options.beforeSave?.()
    if (blocked) {
      message = blocked
      render()
      return null
    }
    if (!composer.state.mp3) {
      message = COPY.music.singleNeedsAudio
      render()
      return null
    }
    setActionBusy(true)
    message = null
    try {
      await ensureExpectedParent()
      if (destroyed) return null
      await uploadEmbeddedCover()
      message = null
      const result = await composer.save(groupSelect.value || '0')
      selectionRevision += 1
      clearArtwork()
      artworkState = 'idle'
      coverSuppressed = false
      audioInput.value = ''
      lyricsInput.value = ''
      feedback = COPY.music.singleDropPrompt
      message = COPY.music.saved(result.commit)
      render()
      notifyState()
      await syncCommit(result)
      return result
    } catch (error) {
      message = mappedErrorMessage(error, composer.state.mp3 ? COPY.music.saveFailed : composer.state.error ?? COPY.music.saveFailed)
      render()
      return null
    } finally {
      setActionBusy(false)
      notifyState()
    }
  }

  const discard = () => {
    if (!composer.hasUnsavedChanges || mutationBlocked()) return
    const confirmed = options.confirmDiscard?.() ?? window.confirm(COPY.music.discardSingleConfirm)
    if (!confirmed) return
    selectionRevision += 1
    expectedParentLoaded = false
    clearArtwork()
    artworkState = 'idle'
    coverSuppressed = false
    message = null
    feedback = COPY.music.singleDropPrompt
    audioInput.value = ''
    lyricsInput.value = ''
    composer.discard()
    render()
    notifyState()
  }

  const requestCover = async () => {
    if (!options.onChooseCover || mutationBlocked() || preparing()) return
    const revision = selectionRevision
    setActionBusy(true)
    message = COPY.music.coverChoosing
    try {
      const selected = await options.onChooseCover({ audio: composer.state.mp3, currentCover: composer.state.derivedCover })
      if (!destroyed && revision === selectionRevision && selected) {
        coverSuppressed = false
        composer.setCover(selected)
        message = null
      }
    } catch (error) {
      message = mappedErrorMessage(error, COPY.errors.musicCoverSource)
    } finally {
      if (message === COPY.music.coverChoosing) message = null
      setActionBusy(false)
      notifyState()
      if (!destroyed) coverButton.focus({ preventScroll: true })
    }
  }

  audioInput.addEventListener('change', () => { void setAudio(audioInput.files?.[0] ?? null) })
  lyricsInput.addEventListener('change', () => { setLyrics(lyricsInput.files?.[0] ?? null) })
  groupSelect.addEventListener('change', () => { message = null; notifyState() })
  coverButton.addEventListener('click', () => { void requestCover() })
  clearCoverButton.addEventListener('click', () => {
    if (mutationBlocked()) return
    coverSuppressed = true
    artworkState = 'suppressed'
    clearArtworkUrl()
    uploadedSourceImageId = null
    composer.clearCover()
    message = null
    render()
    notifyState()
  })
  saveButton.addEventListener('click', () => { void save() })
  discardButton.addEventListener('click', discard)
  dropzone.addEventListener('dragenter', onDragEnter)
  dropzone.addEventListener('dragover', onDragOver)
  dropzone.addEventListener('dragleave', onDragLeave)
  dropzone.addEventListener('drop', onDrop)

  const unsubscribe = composer.subscribe(() => {
    render()
    notifyState()
  })
  render()

  return {
    element: section,
    get hasUnsavedChanges() { return pendingCommit !== null || composer.hasUnsavedChanges },
    save,
    discard,
    setCover(cover) {
      if (mutationBlocked()) return
      coverSuppressed = false
      composer.setCover(cover)
      message = null
      render()
      notifyState()
    },
    setGroups(nextGroups) { groups = [...nextGroups]; render() },
    setExternalBusy(busy) { externalBusy = busy; render() },
    setReadOnly(nextReadOnly) { readOnly = nextReadOnly; render() },
    destroy() {
      destroyed = true
      selectionRevision += 1
      clearArtwork()
      unsubscribe()
      dropzone.removeEventListener('dragenter', onDragEnter)
      dropzone.removeEventListener('dragover', onDragOver)
      dropzone.removeEventListener('dragleave', onDragLeave)
      dropzone.removeEventListener('drop', onDrop)
      section.remove()
    },
  }
}
