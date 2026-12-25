import { COPY, mappedErrorMessage } from '../app/copy'
import type { MomentGalleryImage } from '../contracts/moment'
import type { ResourceCommit } from './contracts'
import type { EditorResourceCardHandle, EditorResourceModule } from './editor-resource-host'
import type { GitMediaBridge, HostedRegistrationInput } from '../media/git-media-bridge'
import type { HostedLibraryImage, HostedUploadClient } from '../media/hosted-upload-client'
import { validateBridgeMessage, type BridgeCompletedImage } from '../media/hosted-bridge-contract'
import { isSafePublicHttpsUrl, type EditorMediaRegistryEntry, type HostedLockAsset } from '../media/contracts'
import { HostedMediaStore } from '../media/pending-hosted-media'
import { readEditorMediaRegistry, type ContentsReader } from '../media/registry-reader'
import type { MediaFigureData } from '../media/media-figure'
import { searchEditorMedia } from '../pages/articles/editor/editor-toolbar'
import { MEDIA_PICKER_COPY } from './media-picker-copy'
import './resource-cards.css'

export type OrdinaryMediaResourcePurpose = 'article-cover' | 'article-figure' | 'moment-gallery' | 'link-card-cover'
export type MediaResourcePurpose = OrdinaryMediaResourcePurpose | 'music-cover-source'

interface MediaResourceValueByPurpose {
  readonly 'link-card-cover': { readonly purpose: 'link-card-cover'; readonly entry: EditorMediaRegistryEntry }
  readonly 'article-cover': { readonly purpose: 'article-cover'; readonly entry: EditorMediaRegistryEntry }
  readonly 'article-figure': { readonly purpose: 'article-figure'; readonly entry: EditorMediaRegistryEntry; readonly figure: MediaFigureData }
  readonly 'moment-gallery': { readonly purpose: 'moment-gallery'; readonly entry: EditorMediaRegistryEntry; readonly image: MomentGalleryImage }
  readonly 'music-cover-source': { readonly purpose: 'music-cover-source'; readonly sourceImageId: string; readonly previewUrl: string }
}

export type MediaResourceValue<
  Purpose extends MediaResourcePurpose = OrdinaryMediaResourcePurpose,
> = MediaResourceValueByPurpose[Purpose]

interface MediaResourceCardCommonOptions<
  Purpose extends MediaResourcePurpose = OrdinaryMediaResourcePurpose,
> {
  readonly purpose: Purpose
  readonly readonly: boolean
  readonly selectedIds: readonly string[]
  readonly signal: AbortSignal
  readonly onConfirm: (value: MediaResourceValue<Purpose>) => void | Promise<void>
  readonly onCancel: () => void
}

export interface OrdinaryMediaResourceCardOptions<
  Purpose extends OrdinaryMediaResourcePurpose = OrdinaryMediaResourcePurpose,
> extends MediaResourceCardCommonOptions<Purpose> {
  readonly expectedParent: string
  readonly registryReader: ContentsReader
  readonly bridge: Pick<GitMediaBridge, 'registerHostedAt'>
  readonly upload: Pick<HostedUploadClient, 'checkSession' | 'openAuthorization' | 'upload'>
  readonly pendingStore: HostedMediaStore
  readonly onCommit: (receipt: ResourceCommit<HostedLockAsset>) => void | Promise<void>
  readonly initialFile?: File
  readonly onBusyChange?: (busy: boolean) => void
  readonly canWrite?: (expectedParent: string) => boolean
}

export interface MusicCoverSourceCardOptions extends MediaResourceCardCommonOptions<'music-cover-source'> {
  readonly upload: Pick<HostedUploadClient, 'listAllImages' | 'upload'>
  readonly onBusyChange?: (busy: boolean) => void
}

export type MediaResourceCardOptions<
  Purpose extends MediaResourcePurpose = OrdinaryMediaResourcePurpose,
> = Purpose extends 'music-cover-source'
  ? MusicCoverSourceCardOptions
  : Purpose extends OrdinaryMediaResourcePurpose
    ? OrdinaryMediaResourceCardOptions<Purpose>
    : never

export type MediaResourceCardHostProps<
  Purpose extends MediaResourcePurpose = OrdinaryMediaResourcePurpose,
> = Purpose extends MediaResourcePurpose
  ? Omit<MediaResourceCardOptions<Purpose>, 'signal' | 'onCommit' | 'onConfirm' | 'onCancel'>
  : never

interface PendingRegistration {
  readonly requestId: string
  readonly image: BridgeCompletedImage
  readonly input: Omit<HostedRegistrationInput, 'providerImage'>
}

interface UploadRegistrationFields {
  readonly file: File
  readonly input: Omit<HostedRegistrationInput, 'providerImage'>
}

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

const IMAGE_EXTENSION_CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
}

function acceptedImageFile(input: HTMLInputElement, file: File): boolean {
  const accepted = new Set(input.accept.split(',').map(value => value.trim().toLowerCase()).filter(Boolean))
  const type = file.type.trim().toLowerCase()
  const extension = file.name.slice(file.name.lastIndexOf('.')).toLowerCase()
  const extensionType = IMAGE_EXTENSION_CONTENT_TYPES[extension]
  return accepted.has(type) || (extensionType !== undefined && accepted.has(extensionType))
}

function assignDroppedFile(input: HTMLInputElement, file: File): boolean {
  try {
    const transfer = new DataTransfer()
    transfer.items.add(file)
    input.files = transfer.files
    return input.files.length === 1
  } catch {
    try {
      Object.defineProperty(input, 'files', { configurable: true, value: [file] })
      return input.files?.[0] === file
    } catch {
      return false
    }
  }
}

function mountImageDropZone(field: HTMLLabelElement, input: HTMLInputElement, isDisabled = () => input.disabled): () => void {
  const feedback = createElement('p', 'editor-resource-card__hint')
  feedback.id = `${input.id}-drop-status`
  feedback.hidden = true
  feedback.setAttribute('role', 'status')
  feedback.setAttribute('aria-live', 'polite')
  input.setAttribute('aria-describedby', [input.getAttribute('aria-describedby'), feedback.id].filter(Boolean).join(' '))
  field.classList.add('editor-resource-card__dropzone')
  field.append(feedback)

  const setFeedback = (message: string) => {
    feedback.textContent = message
    feedback.hidden = message.length === 0
  }
  const onChange = () => {
    const file = input.files?.[0]
    setFeedback(file && acceptedImageFile(input, file) ? file.name : file ? COPY.media.hostedFileHelp : '')
  }
  const hasFiles = (event: DragEvent) => (
    event.dataTransfer !== null
    && (event.dataTransfer.files.length > 0 || Array.from(event.dataTransfer.types).includes('Files'))
  )
  const setDragActive = (active: boolean) => { field.dataset.dragActive = String(active) }
  let dragDepth = 0
  const onDragEnter = (event: DragEvent) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    if (isDisabled()) return
    dragDepth += 1
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    setDragActive(true)
  }
  const onDragOver = (event: DragEvent) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    if (isDisabled()) return
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    setDragActive(true)
  }
  const onDragLeave = (event: DragEvent) => {
    if (!hasFiles(event)) return
    dragDepth = Math.max(0, dragDepth - 1)
    if (dragDepth === 0) setDragActive(false)
  }
  const onDrop = (event: DragEvent) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    dragDepth = 0
    setDragActive(false)
    if (isDisabled()) return
    const files = event.dataTransfer ? Array.from(event.dataTransfer.files) : []
    if (files.length !== 1) {
      setFeedback('请一次拖入一张图片；这次没有导入任何文件。')
      return
    }
    const file = files.length === 1 ? files[0] : undefined
    if (!file || !acceptedImageFile(input, file)) {
      setFeedback(COPY.media.hostedFileHelp)
      return
    }
    if (!assignDroppedFile(input, file)) {
      setFeedback(COPY.resourceCards.media.uploadFailed)
      return
    }
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }

  input.addEventListener('change', onChange)
  field.addEventListener('dragenter', onDragEnter)
  field.addEventListener('dragover', onDragOver)
  field.addEventListener('dragleave', onDragLeave)
  field.addEventListener('drop', onDrop)
  return () => {
    input.removeEventListener('change', onChange)
    field.removeEventListener('dragenter', onDragEnter)
    field.removeEventListener('dragover', onDragOver)
    field.removeEventListener('dragleave', onDragLeave)
    field.removeEventListener('drop', onDrop)
  }
}

function entryAlt(entry: EditorMediaRegistryEntry): string {
  return 'alt' in entry && typeof entry.alt === 'string' && entry.alt.trim() ? entry.alt : entry.id
}

function resourceValue(
  purpose: OrdinaryMediaResourcePurpose,
  entry: EditorMediaRegistryEntry,
): MediaResourceValue {
  if (purpose === 'article-cover' || purpose === 'link-card-cover') return { purpose, entry }
  if (purpose === 'article-figure') {
    return { purpose, entry, figure: { media: entry.id, alt: entryAlt(entry), layout: 'normal' } }
  }
  return { purpose, entry, image: { media: entry.id, alt: entryAlt(entry) } }
}

const MUSIC_COVER_SOURCE_PAGE_SIZE = 24

function searchHostedSources(sources: readonly HostedLibraryImage[], query: string): HostedLibraryImage[] {
  const normalized = query.trim().toLocaleLowerCase()
  if (!normalized) return [...sources]
  return sources.filter(({ image }) => [image.providerId, image.name, image.alt, image.url]
    .some(value => value?.toLocaleLowerCase().includes(normalized)))
}

function mountMusicCoverSourceCard(
  target: HTMLElement,
  options: MusicCoverSourceCardOptions,
): EditorResourceCardHandle {
  const cardId = `media-resource-card-${++nextCardId}`
  const element = createElement('section', 'editor-resource-card editor-resource-card--media editor-resource-card--cover-source')
  const toolbar = createElement('div', 'editor-resource-card__toolbar')
  const search = document.createElement('input')
  const status = createElement('p', 'editor-resource-card__status')
  const alert = createElement('p', 'editor-resource-card__alert')
  const selector = createElement('fieldset', 'editor-resource-card__selector')
  const selectorLegend = createElement('legend', 'editor-resource-card__legend')
  const list = createElement('div', 'editor-resource-card__list')
  const pagination = createElement('div', 'editor-resource-card__actions')
  const previousPage = document.createElement('button')
  const nextPage = document.createElement('button')
  const readonlyNotice = createElement('p', 'editor-resource-card__readonly')
  const form = createElement('form', 'editor-resource-card__create')
  const uploadFields = createElement('fieldset', 'editor-resource-card__create-fields')
  const uploadLegend = createElement('legend', 'editor-resource-card__legend')
  const fileInput = document.createElement('input')
  const nameInput = document.createElement('input')
  const altInput = document.createElement('input')
  const sourceUrlInput = document.createElement('input')
  const progress = document.createElement('progress')
  const uploadButton = document.createElement('button')
  const actions = createElement('div', 'editor-resource-card__actions')
  const cancelButton = document.createElement('button')
  const confirmButton = document.createElement('button')
  const statusId = `${cardId}-status`

  element.setAttribute('aria-label', COPY.resourceCards.media.label)
  element.setAttribute('aria-describedby', statusId)
  search.type = 'search'
  search.name = 'media-search'
  search.autocomplete = 'off'
  search.placeholder = COPY.resourceCards.media.searchPlaceholder
  toolbar.append(labeledField(COPY.resourceCards.media.search, search))
  status.id = statusId
  status.setAttribute('role', 'status')
  status.setAttribute('aria-live', 'polite')
  status.setAttribute('aria-atomic', 'true')
  status.textContent = COPY.media.hostedChecking
  alert.setAttribute('role', 'alert')
  alert.setAttribute('aria-atomic', 'true')
  selectorLegend.textContent = COPY.resourceCards.media.list
  previousPage.type = 'button'
  previousPage.dataset.mediaPagePrevious = ''
  previousPage.textContent = '‹'
  previousPage.setAttribute('aria-label', `${COPY.resourceCards.media.list} ‹`)
  nextPage.type = 'button'
  nextPage.dataset.mediaPageNext = ''
  nextPage.textContent = '›'
  nextPage.setAttribute('aria-label', `${COPY.resourceCards.media.list} ›`)
  pagination.append(previousPage, nextPage)
  selector.append(selectorLegend, list, pagination)
  readonlyNotice.textContent = COPY.resourceCards.media.readonly
  readonlyNotice.hidden = !options.readonly

  form.dataset.mediaUploadForm = ''
  uploadLegend.textContent = COPY.media.uploadSource
  fileInput.type = 'file'
  fileInput.id = `${cardId}-file`
  fileInput.name = 'file'
  fileInput.accept = 'image/png,image/jpeg,image/webp,image/gif'
  fileInput.required = true
  nameInput.type = 'text'
  nameInput.name = 'name'
  altInput.type = 'text'
  altInput.name = 'alt'
  sourceUrlInput.type = 'url'
  sourceUrlInput.name = 'sourceUrl'
  sourceUrlInput.inputMode = 'url'
  progress.dataset.mediaUploadProgress = ''
  progress.max = 100
  progress.value = 0
  uploadButton.type = 'submit'
  uploadButton.textContent = COPY.media.hostedUpload
  const fileField = labeledField(COPY.resourceCards.media.file, fileInput)
  const destroyDropZone = mountImageDropZone(fileField, fileInput)
  uploadFields.append(
    uploadLegend,
    fileField,
    labeledField(COPY.resourceCards.media.name, nameInput),
    labeledField(COPY.resourceCards.media.alt, altInput),
    labeledField(COPY.resourceCards.media.sourceUrl, sourceUrlInput),
    progress,
    uploadButton,
  )
  form.append(uploadFields)
  cancelButton.type = 'button'
  cancelButton.dataset.resourceAction = 'cancel'
  cancelButton.textContent = COPY.common.cancel
  confirmButton.type = 'button'
  confirmButton.dataset.resourceAction = 'confirm'
  confirmButton.dataset.resourcePrimary = ''
  confirmButton.textContent = COPY.resourceCards.media.confirm
  actions.append(cancelButton, confirmButton)
  const uploadDisclosure = document.createElement('details')
  uploadDisclosure.className = 'editor-resource-card__upload-disclosure'
  const uploadSummary = document.createElement('summary')
  uploadSummary.textContent = COPY.media.uploadSource
  uploadDisclosure.append(uploadSummary, form)
  element.append(toolbar, status, alert, selector, readonlyNotice, uploadDisclosure, actions)
  target.append(element)

  let sources: HostedLibraryImage[] = []
  let selectedId: string | undefined
  let query = ''
  let page = 0
  let loading = true
  let uploading = false
  let confirming = false
  let destroyed = false

  const isActive = () => !destroyed && !options.signal.aborted
  const setError = (message: string) => { if (isActive()) alert.textContent = message }
  const clearError = () => { if (isActive()) alert.textContent = '' }
  const uploadControls = [fileInput, nameInput, altInput, sourceUrlInput, uploadButton]
  const updateAvailability = () => {
    options.onBusyChange?.(uploading || confirming)
    const writeDisabled = options.readonly || loading || uploading || confirming || !isActive()
    for (const control of uploadControls) control.disabled = writeDisabled
    confirmButton.disabled = loading || uploading || confirming || !isActive()
    search.disabled = loading || uploading || confirming || !isActive()
    const pageCount = Math.ceil(searchHostedSources(sources, query).length / MUSIC_COVER_SOURCE_PAGE_SIZE)
    previousPage.disabled = page === 0 || search.disabled
    nextPage.disabled = page >= pageCount - 1 || search.disabled
    for (const control of list.querySelectorAll<HTMLInputElement>('input[data-media-id]')) {
      const archived = control.dataset.mediaArchived === 'true'
      control.disabled = archived || search.disabled || options.selectedIds.includes(control.value)
    }
  }
  const renderSources = () => {
    if (!isActive()) return
    list.replaceChildren()
    const visible = searchHostedSources(sources, query)
    const pageCount = Math.max(1, Math.ceil(visible.length / MUSIC_COVER_SOURCE_PAGE_SIZE))
    page = Math.min(page, pageCount - 1)
    const pageSources = visible.slice(
      page * MUSIC_COVER_SOURCE_PAGE_SIZE,
      (page + 1) * MUSIC_COVER_SOURCE_PAGE_SIZE,
    )
    if (pageSources.length === 0) {
      const empty = createElement('p', 'editor-resource-card__empty')
      empty.textContent = COPY.resourceCards.media.empty
      list.append(empty)
    } else {
      for (const source of pageSources) {
        const { image, archivedAt } = source
        const option = createElement('label', 'editor-resource-card__option editor-resource-card__music-option')
        const radio = document.createElement('input')
        const copy = createElement('span', 'editor-resource-card__option-copy')
        const thumbnail = document.createElement('img')
        const heading = createElement('span', 'editor-resource-card__option-heading')
        const title = document.createElement('strong')
        const id = document.createElement('code')
        const meta = createElement('span', 'editor-resource-card__meta')
        radio.type = 'radio'
        radio.name = `${cardId}-media`
        radio.value = image.providerId
        radio.dataset.mediaId = image.providerId
        radio.dataset.sourceImageId = image.providerId
        radio.dataset.mediaArchived = archivedAt === null ? 'false' : 'true'
        radio.checked = selectedId === image.providerId
        thumbnail.className = 'editor-resource-card__music-cover'
        thumbnail.src = image.url
        thumbnail.alt = ''
        thumbnail.loading = 'lazy'
        thumbnail.decoding = 'async'
        const select = () => {
          if (loading || uploading || confirming || !isActive() || radio.disabled) return
          if (radio.checked && archivedAt === null) selectedId = image.providerId
          clearError()
          status.textContent = COPY.resourceCards.media.selected(image.providerId)
        }
        radio.addEventListener('click', select)
        radio.addEventListener('change', select)
        title.textContent = image.name || image.providerId
        id.textContent = image.providerId
        heading.append(title, id)
        const archivedLabel = COPY.media.pendingArchived.split(' · ')[0] ?? COPY.media.pendingArchived
        meta.textContent = `${image.width} × ${image.height}${archivedAt === null ? '' : ` · ${archivedLabel}`}`
        copy.append(thumbnail, heading, meta)
        option.append(radio, copy)
        list.append(option)
      }
    }
    pagination.hidden = visible.length <= MUSIC_COVER_SOURCE_PAGE_SIZE
    previousPage.disabled = page === 0 || loading || !isActive()
    nextPage.disabled = page >= pageCount - 1 || loading || !isActive()
    updateAvailability()
  }
  const onSearch = () => {
    if (loading || uploading || confirming || !isActive()) return
    query = search.value
    page = 0
    renderSources()
  }
  const onPreviousPage = () => {
    if (page === 0 || loading || uploading || confirming || !isActive()) return
    page -= 1
    renderSources()
  }
  const onNextPage = () => {
    if (loading || uploading || confirming || !isActive() || nextPage.disabled) return
    page += 1
    renderSources()
  }
  const onSubmit = async (event: SubmitEvent) => {
    event.preventDefault()
    if (options.readonly || loading || uploading || confirming || !isActive()) return
    clearError()
    const file = fileInput.files?.[0]
    const name = nameInput.value.trim()
    const alt = altInput.value.trim()
    const sourceUrl = sourceUrlInput.value.trim()
    if (!file) {
      setError(COPY.resourceCards.media.fileRequired)
      return
    }
    if (sourceUrl && !isSafePublicHttpsUrl(sourceUrl)) {
      setError(COPY.resourceCards.media.sourceUrlInvalid)
      return
    }
    uploading = true
    progress.value = 0
    status.textContent = COPY.resourceCards.media.uploading
    updateAvailability()
    try {
      const result = await options.upload.upload({
        file,
        ...(name ? { name } : {}),
        ...(alt ? { alt } : {}),
        ...(sourceUrl ? { sourceUrl } : {}),
      }, percent => { if (isActive()) progress.value = percent })
      const message = validateBridgeMessage({
        type: 'minyako.media-upload.completed', version: 1, requestId: result.requestId, image: result.image,
      }, result.requestId)
      if (message.type !== 'minyako.media-upload.completed') throw new Error(COPY.resourceCards.media.uploadInvalid)
      if (!isActive()) return
      sources = [
        { image: message.image, archivedAt: null },
        ...sources.filter(source => source.image.providerId !== message.image.providerId),
      ]
      selectedId = message.image.providerId
      query = ''
      search.value = ''
      page = 0
      form.reset()
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
      progress.value = 100
      renderSources()
      status.textContent = COPY.resourceCards.media.selected(message.image.providerId)
    } catch (error) {
      setError(mappedErrorMessage(error, COPY.resourceCards.media.uploadFailed))
      if (isActive()) status.textContent = COPY.resourceCards.media.uploadReady
    } finally {
      uploading = false
      if (isActive()) updateAvailability()
    }
  }
  const onConfirm = async () => {
    if (confirming || loading || uploading || !isActive()) return
    confirming = true
    clearError()
    updateAvailability()
    try {
      const source = sources.find(candidate => (
        candidate.image.providerId === selectedId && candidate.archivedAt === null
      ))
      if (!source) throw new Error(COPY.resourceCards.media.selectionRequired)
      await options.onConfirm({
        purpose: 'music-cover-source',
        sourceImageId: source.image.providerId,
        previewUrl: source.image.url,
      })
    } catch (error) {
      setError(mappedErrorMessage(error, COPY.resourceCards.media.confirmError))
    } finally {
      confirming = false
      updateAvailability()
    }
  }
  const onCancel = () => {
    try { options.onCancel() } catch (error) { setError(mappedErrorMessage(error, COPY.resourceCards.media.confirmError)) }
  }
  const onAbort = () => { status.textContent = ''; updateAvailability() }

  search.addEventListener('input', onSearch)
  previousPage.addEventListener('click', onPreviousPage)
  nextPage.addEventListener('click', onNextPage)
  form.addEventListener('submit', onSubmit)
  confirmButton.addEventListener('click', onConfirm)
  cancelButton.addEventListener('click', onCancel)
  options.signal.addEventListener('abort', onAbort, { once: true })
  updateAvailability()
  void (async () => {
    try {
      if (!options.upload.listAllImages) throw new Error(COPY.errors.mediaLoad)
      const loaded = await options.upload.listAllImages()
      if (!isActive()) return
      sources = [...loaded]
      renderSources()
      status.textContent = COPY.resourceCards.media.loaded(sources.length, options.readonly)
    } catch (error) {
      setError(mappedErrorMessage(error, COPY.errors.mediaLoad))
      if (isActive()) status.textContent = ''
    } finally {
      loading = false
      if (isActive()) {
        renderSources()
        updateAvailability()
      }
    }
  })()

  return {
    element,
    hasPendingChanges: () => uploading || confirming || selectedId !== undefined,
    destroy() {
      if (destroyed) return
      destroyed = true
      options.signal.removeEventListener('abort', onAbort)
      search.removeEventListener('input', onSearch)
      previousPage.removeEventListener('click', onPreviousPage)
      nextPage.removeEventListener('click', onNextPage)
      form.removeEventListener('submit', onSubmit)
      confirmButton.removeEventListener('click', onConfirm)
      cancelButton.removeEventListener('click', onCancel)
      destroyDropZone()
      element.remove()
    },
  }
}

function registrationInput(
  id: string,
  name: string,
  alt: string,
  rights: string,
  sourceUrl: string,
): Omit<HostedRegistrationInput, 'providerImage'> {
  return {
    logicalId: id,
    ...(name ? { name } : {}),
    ...(alt ? { alt } : {}),
    ...(rights ? { rights } : {}),
    ...(sourceUrl ? { sourceUrl } : {}),
  }
}

const ORDINARY_MEDIA_PAGE_SIZE = 24

function mediaThumbnail(entry: { readonly url?: string; readonly width?: number; readonly height?: number }): HTMLElement {
  const frame = createElement('span', 'editor-resource-card__media-thumbnail')
  const fallback = createElement('span', 'editor-resource-card__thumbnail-fallback')
  fallback.textContent = MEDIA_PICKER_COPY.unavailable
  frame.append(fallback)
  if (entry.url && isSafePublicHttpsUrl(entry.url)) {
    const image = document.createElement('img')
    image.alt = ''
    image.loading = 'lazy'
    image.decoding = 'async'
    image.referrerPolicy = 'no-referrer'
    if (entry.width !== undefined) image.width = entry.width
    if (entry.height !== undefined) image.height = entry.height
    image.src = entry.url
    fallback.hidden = true
    image.addEventListener('error', () => {
      image.remove()
      fallback.hidden = false
    }, { once: true })
    frame.append(image)
  }
  return frame
}

function mountOrdinaryMediaResourceCard(
  target: HTMLElement,
  options: OrdinaryMediaResourceCardOptions,
): EditorResourceCardHandle {
  const purpose = options.purpose

  const cardId = `media-resource-card-${++nextCardId}`
  const element = createElement('section', 'editor-resource-card editor-resource-card--media editor-resource-card--visual-media')
  const toolbar = createElement('div', 'editor-resource-card__toolbar')
  const search = document.createElement('input')
  const status = createElement('p', 'editor-resource-card__status')
  const alert = createElement('p', 'editor-resource-card__alert')
  const selector = createElement('fieldset', 'editor-resource-card__selector')
  const selectorLegend = createElement('legend', 'editor-resource-card__legend')
  const list = createElement('div', 'editor-resource-card__list')
  const preview = createElement('div', 'editor-resource-card__media-preview')
  const pagination = createElement('nav', 'editor-resource-card__media-pagination')
  const pageStatus = createElement('span', 'editor-resource-card__meta')
  const previousPage = document.createElement('button')
  const nextPage = document.createElement('button')
  const readonlyNotice = createElement('p', 'editor-resource-card__readonly')
  const form = createElement('form', 'editor-resource-card__create')
  const uploadFields = createElement('fieldset', 'editor-resource-card__create-fields')
  const uploadLegend = createElement('legend', 'editor-resource-card__legend')
  const fileInput = document.createElement('input')
  const idInput = document.createElement('input')
  const nameInput = document.createElement('input')
  const altInput = document.createElement('input')
  const rightsInput = document.createElement('input')
  const sourceUrlInput = document.createElement('input')
  const progress = document.createElement('progress')
  const authorizeButton = document.createElement('button')
  const uploadButton = document.createElement('button')
  const retryButton = document.createElement('button')
  const actions = createElement('div', 'editor-resource-card__actions')
  const cancelButton = document.createElement('button')
  const confirmButton = document.createElement('button')
  const statusId = `${cardId}-status`

  element.setAttribute('aria-label', COPY.resourceCards.media.label)
  element.setAttribute('aria-describedby', statusId)
  search.type = 'search'
  search.name = 'media-search'
  search.autocomplete = 'off'
  search.placeholder = COPY.resourceCards.media.searchPlaceholder
  toolbar.append(labeledField(COPY.resourceCards.media.search, search))
  status.id = statusId
  status.setAttribute('role', 'status')
  status.setAttribute('aria-live', 'polite')
  status.setAttribute('aria-atomic', 'true')
  status.textContent = COPY.resourceCards.media.loading
  alert.setAttribute('role', 'alert')
  alert.setAttribute('aria-atomic', 'true')
  selectorLegend.textContent = COPY.resourceCards.media.list
  pagination.setAttribute('aria-label', COPY.resourceCards.media.list)
  previousPage.type = 'button'
  previousPage.dataset.mediaPagePrevious = ''
  previousPage.textContent = MEDIA_PICKER_COPY.previous
  nextPage.type = 'button'
  nextPage.dataset.mediaPageNext = ''
  nextPage.textContent = MEDIA_PICKER_COPY.next
  pageStatus.setAttribute('role', 'status')
  pageStatus.setAttribute('aria-live', 'polite')
  pagination.append(previousPage, pageStatus, nextPage)
  preview.dataset.mediaSelectionPreview = ''
  preview.hidden = true
  selector.append(selectorLegend, list, pagination, preview)
  readonlyNotice.textContent = COPY.resourceCards.media.readonly
  readonlyNotice.hidden = !options.readonly

  form.dataset.mediaUploadForm = ''
  uploadLegend.textContent = COPY.resourceCards.media.uploadHeading
  fileInput.type = 'file'
  fileInput.id = `${cardId}-file`
  fileInput.name = 'file'
  fileInput.accept = 'image/png,image/jpeg,image/webp,image/gif'
  idInput.type = 'text'
  idInput.name = 'id'
  idInput.required = true
  idInput.autocomplete = 'off'
  nameInput.type = 'text'
  nameInput.name = 'name'
  altInput.type = 'text'
  altInput.name = 'alt'
  rightsInput.type = 'text'
  rightsInput.name = 'rights'
  sourceUrlInput.type = 'url'
  sourceUrlInput.name = 'sourceUrl'
  sourceUrlInput.inputMode = 'url'
  progress.dataset.mediaUploadProgress = ''
  progress.max = 100
  progress.value = 0
  authorizeButton.type = 'button'
  authorizeButton.textContent = COPY.resourceCards.media.authorize
  uploadButton.type = 'submit'
  uploadButton.textContent = COPY.resourceCards.media.upload
  retryButton.type = 'button'
  retryButton.dataset.mediaRetryRegister = ''
  retryButton.hidden = true
  retryButton.textContent = COPY.resourceCards.media.retryRegister
  const fileField = labeledField(COPY.resourceCards.media.file, fileInput)
  const destroyDropZone = mountImageDropZone(fileField, fileInput, () => fileInput.disabled || options.canWrite?.(currentParent) === false)
  uploadFields.append(
    uploadLegend,
    fileField,
    labeledField(COPY.resourceCards.media.id, idInput),
    labeledField(COPY.resourceCards.media.name, nameInput),
    labeledField(COPY.resourceCards.media.alt, altInput),
    labeledField(COPY.resourceCards.media.rights, rightsInput),
    labeledField(COPY.resourceCards.media.sourceUrl, sourceUrlInput),
    progress,
    authorizeButton,
    uploadButton,
    retryButton,
  )
  form.append(uploadFields)
  cancelButton.type = 'button'
  cancelButton.dataset.resourceAction = 'cancel'
  cancelButton.textContent = COPY.common.cancel
  confirmButton.type = 'button'
  confirmButton.dataset.resourceAction = 'confirm'
  confirmButton.dataset.resourcePrimary = ''
  confirmButton.textContent = COPY.resourceCards.media.confirm
  actions.append(cancelButton, confirmButton)
  element.append(toolbar, status, alert, selector, readonlyNotice, form, actions)
  target.append(element)

  let currentParent = options.expectedParent
  let media: EditorMediaRegistryEntry[] = []
  let selectedId: string | undefined
  let query = ''
  let page = 0
  let pending: PendingRegistration | null = null
  let loading = true
  let uploading = false
  let registering = false
  let confirming = false
  let destroyed = false

  const isActive = () => !destroyed && !options.signal.aborted
  const setError = (message: string) => { if (isActive()) alert.textContent = message }
  const clearError = () => { if (isActive()) alert.textContent = '' }
  const uploadControls = [fileInput, idInput, nameInput, altInput, rightsInput, sourceUrlInput, authorizeButton, uploadButton, retryButton]
  const parentActive = () => options.canWrite?.(currentParent) !== false
  const updateAvailability = () => {
    const busy = uploading || registering || confirming
    options.onBusyChange?.(busy)
    const writeDisabled = options.readonly || loading || busy || !isActive() || !parentActive()
    for (const control of uploadControls) control.disabled = writeDisabled
    retryButton.disabled = writeDisabled || pending === null
    confirmButton.disabled = loading || busy || !isActive() || !parentActive()
    cancelButton.disabled = busy
    search.disabled = !isActive()
    const pageCount = Math.ceil(searchEditorMedia(media, query).length / ORDINARY_MEDIA_PAGE_SIZE)
    previousPage.disabled = loading || !isActive() || page === 0
    nextPage.disabled = loading || !isActive() || page >= pageCount - 1
    for (const control of list.querySelectorAll<HTMLInputElement>('input[data-media-id]')) {
      control.disabled = !isActive() || options.selectedIds.includes(control.value)
    }
  }
  const renderPreview = () => {
    preview.replaceChildren()
    const entry = media.find(candidate => candidate.id === (selectedId ?? options.selectedIds[0]))
    preview.hidden = !entry
    if (!entry) return
    const copy = createElement('div', 'editor-resource-card__option-copy')
    const label = createElement('span', 'editor-resource-card__meta')
    label.textContent = selectedId ? MEDIA_PICKER_COPY.selected : MEDIA_PICKER_COPY.current
    const title = document.createElement('strong')
    title.textContent = 'name' in entry && entry.name ? entry.name : entry.id
    const dimensions = createElement('span', 'editor-resource-card__meta')
    dimensions.textContent = `${entry.width} × ${entry.height}`
    copy.append(label, title, dimensions)
    preview.append(mediaThumbnail(entry), copy)
  }
  const renderMedia = () => {
    if (!isActive()) return
    list.replaceChildren()
    const visible = searchEditorMedia(media, query)
    const pageCount = Math.max(1, Math.ceil(visible.length / ORDINARY_MEDIA_PAGE_SIZE))
    page = Math.min(page, pageCount - 1)
    const pageEntries = visible.slice(page * ORDINARY_MEDIA_PAGE_SIZE, (page + 1) * ORDINARY_MEDIA_PAGE_SIZE)
    if (visible.length === 0) {
      const empty = createElement('p', 'editor-resource-card__empty')
      empty.textContent = COPY.resourceCards.media.empty
      list.append(empty)
    } else {
      for (const entry of pageEntries) {
        const option = createElement('label', 'editor-resource-card__option editor-resource-card__source-option')
        const radio = document.createElement('input')
        const copy = createElement('span', 'editor-resource-card__option-copy')
        const heading = createElement('span', 'editor-resource-card__option-heading')
        const title = document.createElement('strong')
        const id = document.createElement('code')
        const meta = createElement('span', 'editor-resource-card__meta')
        radio.type = 'radio'
        radio.name = `${cardId}-media`
        radio.value = entry.id
        radio.dataset.mediaId = entry.id
        radio.checked = selectedId === entry.id
        const select = () => {
          if (!isActive() || radio.disabled) return
          if (radio.checked) selectedId = entry.id
          clearError()
          status.textContent = COPY.resourceCards.media.selected(entry.id)
          renderPreview()
        }
        radio.addEventListener('click', select)
        radio.addEventListener('change', select)
        title.textContent = 'name' in entry && entry.name ? entry.name : entry.id
        id.textContent = entry.id
        heading.append(title, id)
        meta.textContent = `${entry.width} × ${entry.height}${options.selectedIds.includes(entry.id) ? ` · ${MEDIA_PICKER_COPY.used}` : ''}`
        copy.append(mediaThumbnail(entry), heading, meta)
        option.append(radio, copy)
        list.append(option)
      }
    }
    pageStatus.textContent = MEDIA_PICKER_COPY.page(page + 1, pageCount, visible.length)
    pagination.hidden = visible.length <= ORDINARY_MEDIA_PAGE_SIZE
    list.scrollTop = 0
    renderPreview()
    updateAvailability()
  }
  const readRegistry = async () => readEditorMediaRegistry({
    getBranchHead: async () => currentParent,
    readText: (path, ref) => options.registryReader.readText(path, ref),
  })
  const prepareRegistration = (): UploadRegistrationFields | null => {
    const file = fileInput.files?.[0]
    const id = idInput.value.trim()
    const name = nameInput.value.trim()
    const alt = altInput.value.trim()
    const rights = rightsInput.value.trim()
    const sourceUrl = sourceUrlInput.value.trim()
    if (!file) {
      setError(COPY.resourceCards.media.fileRequired)
      return null
    }
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) {
      setError(COPY.resourceCards.media.idInvalid)
      return null
    }
    if (sourceUrl && !isSafePublicHttpsUrl(sourceUrl)) {
      setError(COPY.resourceCards.media.sourceUrlInvalid)
      return null
    }
    return {
      file,
      input: registrationInput(id, name, alt, rights, sourceUrl),
    }
  }
  const register = async (candidate: PendingRegistration) => {
    if (options.readonly || registering || !isActive() || !parentActive()) {
      updateAvailability()
      return
    }
    registering = true
    clearError()
    status.textContent = COPY.resourceCards.media.registering
    updateAvailability()
    let receipt: ResourceCommit<HostedLockAsset>
    try {
      receipt = await options.bridge.registerHostedAt({ ...candidate.input, providerImage: candidate.image }, currentParent)
    } catch (error) {
      registering = false
      pending = candidate
      retryButton.hidden = false
      setError(mappedErrorMessage(error, COPY.errors.hostedRegister))
      if (isActive()) status.textContent = COPY.resourceCards.media.retryReady
      updateAvailability()
      return
    }
    if (!isActive() || !parentActive()) {
      registering = false
      pending = candidate
      updateAvailability()
      return
    }
    if (isActive()) status.textContent = COPY.resourceCards.media.accepting
    try {
      await options.onCommit(receipt)
    } catch (error) {
      registering = false
      pending = candidate
      retryButton.hidden = false
      setError(mappedErrorMessage(error, COPY.resourceCards.media.commitRejected))
      if (isActive()) status.textContent = COPY.resourceCards.media.retryReady
      updateAvailability()
      return
    }
    registering = false
    if (!isActive()) return
    currentParent = receipt.commit
    const accepted: EditorMediaRegistryEntry = receipt.value
    media = [...media.filter(entry => entry.id !== accepted.id), accepted]
      .sort((left, right) => left.id.localeCompare(right.id))
    options.pendingStore.consumePending(candidate.requestId)
    pending = null
    retryButton.hidden = true
    form.reset()
    fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    progress.value = 0
    query = ''
    search.value = ''
    page = Math.floor(media.findIndex(entry => entry.id === accepted.id) / ORDINARY_MEDIA_PAGE_SIZE)
    renderMedia()
    status.textContent = COPY.resourceCards.media.registered(accepted.id)
    updateAvailability()
  }
  const onSubmit = async (event: SubmitEvent) => {
    event.preventDefault()
    if (options.readonly || loading || uploading || registering || confirming || !isActive() || !parentActive()) {
      updateAvailability()
      return
    }
    clearError()
    const formValues = prepareRegistration()
    if (!formValues) return
    uploading = true
    progress.value = 0
    status.textContent = COPY.resourceCards.media.uploading
    updateAvailability()
    try {
      const session = await options.upload.checkSession()
      if (!isActive() || !parentActive()) {
        uploading = false
        updateAvailability()
        return
      }
      if (!session.authenticated) {
        uploading = false
        setError(COPY.resourceCards.media.authorizationRequired)
        status.textContent = COPY.resourceCards.media.uploadReady
        updateAvailability()
        return
      }
      const result = await options.upload.upload({
        file: formValues.file,
        name: formValues.input.name,
        alt: formValues.input.alt,
        rights: formValues.input.rights,
        sourceUrl: formValues.input.sourceUrl,
      }, percent => { if (isActive()) progress.value = percent })
      const message = validateBridgeMessage({
        type: 'minyako.media-upload.completed', version: 1, requestId: result.requestId, image: result.image,
      }, result.requestId)
      if (message.type !== 'minyako.media-upload.completed') throw new Error(COPY.resourceCards.media.uploadInvalid)
      const saved = options.pendingStore.savePending(message.image, result.requestId)
      pending = { requestId: saved.requestId, image: saved.image, input: formValues.input }
      uploading = false
      await register(pending)
    } catch (error) {
      uploading = false
      setError(mappedErrorMessage(error, COPY.resourceCards.media.uploadFailed))
      if (isActive()) status.textContent = COPY.resourceCards.media.uploadReady
      updateAvailability()
    }
  }
  const onSearch = () => { query = search.value; page = 0; renderMedia() }
  const onPreviousPage = () => {
    if (previousPage.disabled) return
    page -= 1
    renderMedia()
  }
  const onNextPage = () => {
    if (nextPage.disabled) return
    page += 1
    renderMedia()
  }
  const onAuthorize = () => {
    if (options.readonly || loading || uploading || registering || confirming || !isActive() || !parentActive()) return
    if (!options.upload.openAuthorization()) setError(COPY.resourceCards.media.authorizationBlocked)
  }
  const onConfirm = async () => {
    if (confirming || uploading || registering || loading || !isActive() || !parentActive()) return
    confirming = true
    clearError()
    updateAvailability()
    try {
      const entry = media.find(candidate => candidate.id === selectedId)
      if (!entry) throw new Error(COPY.resourceCards.media.selectionRequired)
      await options.onConfirm(resourceValue(purpose, entry))
    } catch (error) {
      setError(mappedErrorMessage(error, COPY.resourceCards.media.confirmError))
    } finally {
      confirming = false
      updateAvailability()
    }
  }
  const onCancel = () => {
    if (uploading || registering || confirming) return
    try { options.onCancel() } catch (error) { setError(mappedErrorMessage(error, COPY.resourceCards.media.confirmError)) }
  }
  const onAbort = () => { status.textContent = ''; updateAvailability() }

  search.addEventListener('input', onSearch)
  previousPage.addEventListener('click', onPreviousPage)
  nextPage.addEventListener('click', onNextPage)
  form.addEventListener('submit', onSubmit)
  authorizeButton.addEventListener('click', onAuthorize)
  retryButton.addEventListener('click', () => { if (pending) void register(pending) })
  confirmButton.addEventListener('click', onConfirm)
  cancelButton.addEventListener('click', onCancel)
  options.signal.addEventListener('abort', onAbort, { once: true })
  if (options.initialFile && !options.readonly && parentActive() && acceptedImageFile(fileInput, options.initialFile)) {
    assignDroppedFile(fileInput, options.initialFile)
    fileInput.dispatchEvent(new Event('change', { bubbles: true }))
  }
  updateAvailability()
  void (async () => {
    try {
      const registry = await readRegistry()
      if (!isActive()) return
      media = [...registry.entries]
      renderMedia()
      status.textContent = COPY.resourceCards.media.loaded(media.length, options.readonly)
    } catch (error) {
      setError(mappedErrorMessage(error, COPY.errors.mediaLoad))
      if (isActive()) status.textContent = ''
    } finally {
      loading = false
      if (isActive()) updateAvailability()
      if (isActive() && options.initialFile && !fileInput.disabled) fileInput.focus()
    }
  })()

  return {
    element,
    hasPendingChanges: () => uploading || registering || confirming || selectedId !== undefined || pending !== null || (fileInput.files?.length ?? 0) > 0,
    destroy() {
      if (destroyed) return
      destroyed = true
      options.signal.removeEventListener('abort', onAbort)
      search.removeEventListener('input', onSearch)
      previousPage.removeEventListener('click', onPreviousPage)
      nextPage.removeEventListener('click', onNextPage)
      form.removeEventListener('submit', onSubmit)
      authorizeButton.removeEventListener('click', onAuthorize)
      confirmButton.removeEventListener('click', onConfirm)
      cancelButton.removeEventListener('click', onCancel)
      destroyDropZone()
      element.remove()
    },
  }
}

export function mountMediaResourceCard<Purpose extends MediaResourcePurpose>(
  target: HTMLElement,
  options: MediaResourceCardOptions<Purpose>,
): EditorResourceCardHandle {
  if (options.purpose === 'music-cover-source') {
    return mountMusicCoverSourceCard(target, options as MusicCoverSourceCardOptions)
  }
  return mountOrdinaryMediaResourceCard(
    target,
    options as unknown as OrdinaryMediaResourceCardOptions,
  )
}

export const mountResourceCard: EditorResourceModule<MediaResourceCardHostProps<MediaResourcePurpose>>['mountResourceCard'] = (
  target,
  props,
  session,
) => {
  const onCancel = () => { void session.close('cancel').catch(() => undefined) }
  if (props.purpose === 'music-cover-source') {
    return mountMediaResourceCard(target, {
      ...props,
      signal: session.signal,
      onConfirm: async (value: MediaResourceValue<'music-cover-source'>) => {
        await session.onResult({ kind: 'selection', value })
        await session.close('confirm')
      },
      onCancel,
    })
  }
  return mountMediaResourceCard(target, {
    ...props,
    signal: session.signal,
    onCommit: receipt => session.onResult({ kind: 'mutation', receipt }),
    onConfirm: async (value: MediaResourceValue) => {
      await session.onResult({ kind: 'selection', value })
      await session.close('confirm')
    },
    onCancel,
  })
}
