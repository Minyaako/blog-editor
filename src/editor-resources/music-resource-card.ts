import { COPY, mappedErrorMessage } from '../app/copy'
import type { MusicCover, MusicGroup, MusicTrack } from '../contracts/music-library'
import type { MusicLibraryRepository } from '../content/music-library-repository'
import type { HostedUploadClient } from '../media/hosted-upload-client'
import type { MusicCoverClient } from '../music/music-cover-client'
import type { MusicImportRepository, MusicTrackUploadClient } from '../music/music-import-controller'
import type { SingleTrackComposerViewHandle } from '../music/single-track-composer-view'
import type { SingleTrackSaveResult } from '../music/single-track-draft'
import { acceptResourceCommit } from './contracts'
import type { EditorResourceCardHandle, EditorResourceModule } from './editor-resource-host'
import './resource-cards.css'

export interface MusicResourceCardOptions {
  readonly repository: Pick<MusicLibraryRepository, 'load'>
  readonly expectedParent: string
  readonly selectedTrackId?: string
  readonly readonly: boolean
  readonly allowCreate?: boolean
  readonly create?: {
    readonly repository: Pick<MusicImportRepository, 'save'>
    readonly trackUpload: MusicTrackUploadClient
    readonly hostedUpload: Pick<HostedUploadClient, 'upload' | 'listAllImages'>
    readonly musicCover: Pick<MusicCoverClient, 'derive'>
  }
  readonly onCommit?: (receipt: SingleTrackSaveResult) => void | Promise<void>
  readonly onBusyChange?: (busy: boolean) => void
  readonly onPendingChange?: (pending: boolean) => void
  readonly signal: AbortSignal
  readonly onConfirm: (trackId: string | undefined) => void | Promise<void>
  readonly onCancel: () => void
}

export type MusicResourceCardHostProps = Omit<
  MusicResourceCardOptions,
  'signal' | 'onConfirm' | 'onCancel' | 'onCommit'
>

let nextCardId = 0

function createElement<K extends keyof HTMLElementTagNameMap>(
  tagName: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tagName)
  element.className = className
  return element
}

function labeledField(text: string, control: HTMLInputElement): HTMLLabelElement {
  const label = createElement('label', 'editor-resource-card__field')
  const name = document.createElement('span')
  name.textContent = text
  label.append(name, control)
  return label
}

function matchesTrack(track: MusicTrack, query: string): boolean {
  const normalized = query.trim().toLocaleLowerCase('en-US')
  if (!normalized) return false
  return [track.id, track.title, track.album, ...track.artists]
    .some(value => typeof value === 'string' && value.toLocaleLowerCase('en-US').includes(normalized))
}

export function mountMusicResourceCard(
  target: HTMLElement,
  options: MusicResourceCardOptions,
): EditorResourceCardHandle {
  const cardId = `music-resource-card-${++nextCardId}`
  const element = createElement('section', 'editor-resource-card editor-resource-card--music')
  const toolbar = createElement('div', 'editor-resource-card__toolbar')
  const search = document.createElement('input')
  const browse = document.createElement('button')
  const status = createElement('p', 'editor-resource-card__status')
  const alert = createElement('p', 'editor-resource-card__alert')
  const selector = createElement('fieldset', 'editor-resource-card__selector')
  const selectorLegend = createElement('legend', 'editor-resource-card__legend')
  const list = createElement('div', 'editor-resource-card__list')
  const readonlyNotice = createElement('p', 'editor-resource-card__readonly')
  const actions = createElement('div', 'editor-resource-card__actions')
  const cancelButton = document.createElement('button')
  const confirmButton = document.createElement('button')
  const createButton = document.createElement('button')
  const createPanel = createElement('div', 'editor-resource-card__music-composer')
  const createToolbar = createElement('div', 'editor-resource-card__music-create-toolbar')
  const backButton = document.createElement('button')
  const composerTarget = createElement('div', 'music-library')
  const coverTarget = createElement('div', 'editor-resource-card__music-cover-source')
  const statusId = `${cardId}-status`

  element.setAttribute('aria-label', COPY.resourceCards.music.label)
  element.setAttribute('aria-describedby', statusId)
  search.type = 'search'
  search.autocomplete = 'off'
  search.placeholder = COPY.resourceCards.music.searchPlaceholder
  browse.type = 'button'
  browse.dataset.musicBrowse = ''
  browse.textContent = COPY.resourceCards.music.browse
  toolbar.append(labeledField(COPY.resourceCards.music.search, search), browse)
  status.id = statusId
  status.setAttribute('role', 'status')
  status.setAttribute('aria-live', 'polite')
  status.textContent = COPY.resourceCards.music.loading
  alert.setAttribute('role', 'alert')
  selectorLegend.textContent = COPY.resourceCards.music.list
  selector.append(selectorLegend, list)
  readonlyNotice.textContent = COPY.resourceCards.music.readonly
  readonlyNotice.hidden = !options.readonly
  cancelButton.type = 'button'
  cancelButton.dataset.resourceAction = 'cancel'
  cancelButton.textContent = COPY.common.cancel
  confirmButton.type = 'button'
  confirmButton.dataset.resourceAction = 'confirm'
  confirmButton.dataset.resourcePrimary = ''
  confirmButton.textContent = COPY.resourceCards.music.confirm
  actions.append(cancelButton, confirmButton)
  createButton.type = 'button'
  createButton.dataset.musicCreate = ''
  createButton.textContent = '上传新曲目'
  createButton.hidden = !options.allowCreate || options.readonly || !options.create || !options.onCommit
  toolbar.append(createButton)
  backButton.type = 'button'
  backButton.textContent = '返回曲库'
  createToolbar.append(backButton)
  createPanel.append(createToolbar, composerTarget, coverTarget)
  createPanel.hidden = true
  coverTarget.hidden = true
  element.append(toolbar, status, alert, selector, readonlyNotice, createPanel, actions)
  target.append(element)

  let tracks: MusicTrack[] = []
  let query = ''
  let browsing = false
  let selectedTrackId = options.selectedTrackId
  let loading = true
  let confirming = false
  let destroyed = false
  let parent = options.expectedParent
  let groups: MusicGroup[] = []
  let creating = false
  let createBusy = false
  let composerView: SingleTrackComposerViewHandle | null = null
  let coverCard: EditorResourceCardHandle | null = null
  let settleCover: ((cover: MusicCover | null) => void) | null = null
  const isActive = () => !destroyed && !options.signal.aborted
  const setError = (message: string) => { if (isActive()) alert.textContent = message }
  const clearError = () => { if (isActive()) alert.textContent = '' }
  const updateAvailability = () => {
    search.disabled = !isActive()
    browse.disabled = loading || !isActive()
    createButton.disabled = loading || confirming || createBusy || !isActive()
    backButton.disabled = createBusy || !isActive()
    cancelButton.disabled = createBusy
    confirmButton.disabled = loading || confirming || creating || createBusy || !isActive()
    for (const input of list.querySelectorAll<HTMLInputElement>('input[data-music-track-id]')) input.disabled = !isActive()
  }
  const setCreating = (value: boolean) => {
    creating = value
    createPanel.hidden = !value
    toolbar.hidden = value
    selector.hidden = value
    actions.hidden = value
    updateAvailability()
  }
  const onCreate = async () => {
    if (createButton.hidden || createBusy || loading || !isActive() || !options.create || !options.onCommit) return
    const deps = options.create
    createBusy = true
    options.onBusyChange?.(true)
    updateAvailability()
    try {
      const [{ SingleTrackComposer }, { mountSingleTrackComposerView }] = await Promise.all([
        import('../music/single-track-draft'), import('../music/single-track-composer-view'), import('../pages/music/styles.css'),
      ])
      if (!isActive()) return
      composerView?.destroy()
      composerView = null
      const composer = new SingleTrackComposer({
        repository: { load: ref => options.repository.load(ref), save: (ref, library) => deps.repository.save(ref, library) },
        upload: deps.trackUpload,
      })
      composerView = mountSingleTrackComposerView({
        target: composerTarget, composer, groups, expectedParent: parent,
        hostedUpload: deps.hostedUpload, musicCover: deps.musicCover,
        onBusyChange: busy => { createBusy = busy; options.onBusyChange?.(busy); updateAvailability() },
        onStateChange: () => options.onPendingChange?.(composerView?.hasUnsavedChanges ?? false),
        onChooseCover: async () => {
          const { mountMediaResourceCard } = await import('./media-resource-card')
          if (!isActive()) return null
          composerTarget.hidden = true
          createToolbar.hidden = true
          coverTarget.hidden = false
          return new Promise<MusicCover | null>(resolve => {
            settleCover = value => {
              settleCover = null
              coverCard?.destroy()
              coverCard = null
              coverTarget.hidden = true
              composerTarget.hidden = false
              createToolbar.hidden = false
              resolve(value)
            }
            coverCard = mountMediaResourceCard(coverTarget, {
              purpose: 'music-cover-source', readonly: false, selectedIds: [], signal: options.signal,
              upload: deps.hostedUpload,
              onConfirm: async value => {
                const cover = await deps.musicCover.derive(value.sourceImageId)
                if (isActive()) settleCover?.(cover)
              },
              onCancel: () => settleCover?.(null),
            })
          })
        },
        onCommit: async receipt => {
          if (!isActive()) throw new Error('歌曲已保存，但当前编辑会话已失效。')
          acceptResourceCommit(parent, receipt)
          await options.onCommit!(receipt)
          if (!isActive()) throw new Error('歌曲已保存，但当前编辑会话已失效。')
          parent = receipt.commit
          tracks = [...receipt.value.tracks]
          groups = [...receipt.value.groups]
          selectedTrackId = receipt.track.id
          query = receipt.track.id
          search.value = query
          browsing = false
          setCreating(false)
          renderTracks()
          status.textContent = COPY.resourceCards.music.loaded(tracks.length, false)
          confirmButton.focus({ preventScroll: true })
        },
      })
      setCreating(true)
      composerView.element.querySelector<HTMLInputElement>('input[type="file"]')?.focus({ preventScroll: true })
    } catch (error) {
      setError(mappedErrorMessage(error, COPY.errors.musicLoad))
    } finally {
      createBusy = false
      options.onBusyChange?.(false)
      updateAvailability()
    }
  }
  const onBack = () => {
    if (createBusy || !isActive()) return
    if (composerView?.hasUnsavedChanges) {
      composerView.discard()
      if (composerView.hasUnsavedChanges) return
    }
    setCreating(false)
    createButton.focus({ preventScroll: true })
  }
  const visibleTracks = () => query.trim()
    ? tracks.filter(track => matchesTrack(track, query))
    : browsing ? tracks.slice(0, 20) : []
  const renderTracks = () => {
    if (!isActive()) return
    list.replaceChildren()
    const visible = visibleTracks()
    if (visible.length === 0) {
      const empty = createElement('p', 'editor-resource-card__empty')
      empty.textContent = query.trim() ? COPY.resourceCards.music.empty : COPY.resourceCards.music.idle
      list.append(empty)
    } else {
      for (const track of visible) {
        const option = createElement('label', 'editor-resource-card__option editor-resource-card__music-option')
        const radio = document.createElement('input')
        const copy = createElement('span', 'editor-resource-card__option-copy')
        const heading = createElement('span', 'editor-resource-card__option-heading')
        const title = document.createElement('strong')
        const id = document.createElement('code')
        const artists = createElement('span', 'editor-resource-card__meta')
        radio.type = 'radio'
        radio.name = `${cardId}-track`
        radio.value = track.id
        radio.dataset.musicTrackId = track.id
        radio.checked = selectedTrackId === track.id
        const select = () => { if (radio.checked) selectedTrackId = track.id }
        radio.addEventListener('click', select)
        radio.addEventListener('change', select)
        title.textContent = track.title
        id.textContent = track.id
        heading.append(title, id)
        artists.textContent = track.artists.join('、')
        if (track.cover) {
          const cover = document.createElement('img')
          cover.className = 'editor-resource-card__music-cover'
          cover.alt = ''
          cover.src = track.cover.url
          copy.append(cover)
        }
        copy.append(heading, artists)
        option.append(radio, copy)
        list.append(option)
      }
    }
    updateAvailability()
  }
  const onSearch = () => { query = search.value; browsing = false; renderTracks() }
  const onBrowse = () => { query = ''; search.value = ''; browsing = true; renderTracks() }
  const onConfirm = async () => {
    if (loading || confirming || creating || createBusy || !isActive()) return
    confirming = true
    clearError()
    updateAvailability()
    try {
      await options.onConfirm(selectedTrackId)
    } catch (error) {
      setError(mappedErrorMessage(error, COPY.resourceCards.music.confirmError))
    } finally {
      confirming = false
      updateAvailability()
    }
  }
  const onCancel = () => {
    try { options.onCancel() } catch (error) { setError(mappedErrorMessage(error, COPY.resourceCards.music.confirmError)) }
  }
  const onAbort = () => { settleCover?.(null); composerView?.setReadOnly(true); status.textContent = ''; updateAvailability() }

  search.addEventListener('input', onSearch)
  browse.addEventListener('click', onBrowse)
  createButton.addEventListener('click', onCreate)
  backButton.addEventListener('click', onBack)
  confirmButton.addEventListener('click', onConfirm)
  cancelButton.addEventListener('click', onCancel)
  options.signal.addEventListener('abort', onAbort, { once: true })
  updateAvailability()
  void (async () => {
    try {
      const loaded = await options.repository.load(options.expectedParent)
      if (!isActive()) return
      tracks = [...loaded.library.tracks]
      groups = [...loaded.library.groups]
      renderTracks()
      status.textContent = COPY.resourceCards.music.loaded(tracks.length, options.readonly)
    } catch (error) {
      setError(mappedErrorMessage(error, COPY.errors.musicLoad))
      if (isActive()) status.textContent = ''
    } finally {
      loading = false
      if (isActive()) updateAvailability()
    }
  })()

  return {
    element,
    hasPendingChanges: () => confirming || createBusy || !!composerView?.hasUnsavedChanges || selectedTrackId !== options.selectedTrackId,
    destroy() {
      if (destroyed) return
      destroyed = true
      settleCover?.(null)
      composerView?.destroy()
      options.onBusyChange?.(false)
      options.onPendingChange?.(false)
      options.signal.removeEventListener('abort', onAbort)
      search.removeEventListener('input', onSearch)
      browse.removeEventListener('click', onBrowse)
      createButton.removeEventListener('click', onCreate)
      backButton.removeEventListener('click', onBack)
      confirmButton.removeEventListener('click', onConfirm)
      cancelButton.removeEventListener('click', onCancel)
      element.remove()
    },
  }
}

export const mountResourceCard: EditorResourceModule<MusicResourceCardHostProps>['mountResourceCard'] = (
  target,
  props,
  session,
) => mountMusicResourceCard(target, {
  ...props,
  signal: session.signal,
  onCommit: async receipt => { await session.onResult({ kind: 'mutation', receipt }) },
  onConfirm: async trackId => {
    await session.onResult({ kind: 'selection', value: trackId })
    await session.close('confirm')
  },
  onCancel: () => { void session.close('cancel').catch(() => undefined) },
})
