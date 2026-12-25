import { COPY } from '../../../app/copy'
import type { EditorResourceCardHandle } from '../../../editor-resources/editor-resource-host'
import type { EditorMediaRegistryEntry } from '../../../media/contracts'
import type { MomentGalleryDraftItem } from './editor-snapshot'
import type { MomentTrackSummary } from './track-state'
import { mountMomentImageDropZone } from './image-drop-zone'

interface AttachmentSummaryBaseOptions {
  readonly readonly: boolean
  readonly disabled?: boolean
  readonly status?: string
  readonly error?: string
  readonly onOpen: () => void
  readonly onRemove: () => void
}

export interface TrackAttachmentSummaryOptions extends AttachmentSummaryBaseOptions {
  readonly kind: 'track'
  readonly track?: MomentTrackSummary
}

export interface GalleryAttachmentSummaryOptions extends AttachmentSummaryBaseOptions {
  readonly kind: 'gallery'
  readonly images: readonly MomentGalleryDraftItem[]
  readonly resolveMedia: (id: string) => EditorMediaRegistryEntry | undefined
  readonly onDropFile?: (file: File) => void
  readonly canDropFile?: () => boolean
}

export type AttachmentSummaryCardOptions = TrackAttachmentSummaryOptions | GalleryAttachmentSummaryOptions

function createElement<K extends keyof HTMLElementTagNameMap>(
  tagName: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tagName)
  element.className = className
  return element
}

function actionButton(label: string, quiet = false): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = label
  if (quiet) button.className = 'moment-attachment-card__quiet-action'
  return button
}

export function mountAttachmentSummaryCard(
  target: HTMLElement,
  options: AttachmentSummaryCardOptions,
): EditorResourceCardHandle {
  const element = createElement('section', 'moment-attachment-card')
  const heading = createElement('div', 'moment-attachment-card__heading')
  const title = document.createElement('h4')
  const status = createElement('p', 'moment-attachment-card__status')
  const alert = createElement('p', 'moment-attachment-card__alert')
  const content = createElement('div', 'moment-attachment-card__content')
  const actions = createElement('div', 'moment-attachment-card__actions')
  const openButton = actionButton(COPY.momentEditor.attachments.add, true)
  const removeButton = actionButton(COPY.momentEditor.attachments.remove, true)
  const listeners: Array<readonly [HTMLElement, string, EventListener]> = []
  const disabled = options.readonly || options.disabled === true

  element.dataset.attachmentSummary = options.kind
  title.textContent = options.kind === 'track'
    ? COPY.momentEditor.attachments.track
    : COPY.momentEditor.attachments.gallery
  heading.append(title)
  status.setAttribute('role', 'status')
  status.textContent = options.status ?? ''
  alert.setAttribute('role', 'alert')
  alert.textContent = options.error ?? ''
  alert.hidden = !options.error
  openButton.disabled = disabled
  removeButton.disabled = disabled
  openButton.title = options.readonly ? COPY.session.readonlyControl : ''
  removeButton.title = openButton.title

  const listen = (control: HTMLElement, type: string, listener: EventListener) => {
    control.addEventListener(type, listener)
    listeners.push([control, type, listener])
  }
  listen(openButton, 'click', options.onOpen)
  listen(removeButton, 'click', options.onRemove)

  if (options.kind === 'track') {
    if (!options.track) {
      const empty = createElement('p', 'moment-attachment-card__empty')
      empty.textContent = COPY.momentEditor.attachments.trackEmpty
      content.append(empty)
      actions.append(openButton)
    } else {
      const fixed = createElement('div', 'moment-attachment-card__track')
      if (options.track.coverUrl) {
        const cover = document.createElement('img')
        cover.src = options.track.coverUrl
        cover.alt = ''
        cover.width = 56
        cover.height = 56
        fixed.append(cover)
      } else {
        const cover = createElement('span', 'moment-attachment-card__cover-placeholder')
        cover.setAttribute('aria-hidden', 'true')
        cover.textContent = '♪'
        fixed.append(cover)
      }
      const copy = createElement('span', 'moment-attachment-card__copy')
      const trackTitle = document.createElement('strong')
      const artists = document.createElement('span')
      const id = document.createElement('code')
      trackTitle.textContent = options.track.title
      artists.textContent = options.track.artists.join('、')
      artists.hidden = options.track.artists.length === 0
      id.textContent = options.track.id
      copy.append(trackTitle, artists, id)
      fixed.append(copy)
      content.append(fixed)
      openButton.textContent = COPY.momentEditor.attachments.change
      actions.append(openButton, removeButton)
    }
  } else if (options.images.length === 0) {
    const empty = createElement('p', 'moment-attachment-card__empty')
    empty.textContent = COPY.momentEditor.attachments.galleryEmpty
    content.append(empty)
    actions.append(openButton)
  } else {
    const summary = createElement('div', 'moment-attachment-card__gallery')
    const thumbnails = createElement('div', 'moment-attachment-card__thumbnails')
    for (const item of options.images.slice(0, 3)) {
      const media = options.resolveMedia(item.media)
      if (media?.url) {
        const image = document.createElement('img')
        image.src = media.url
        image.alt = ''
        image.width = 56
        image.height = 56
        image.dataset.mediaId = item.media
        thumbnails.append(image)
      } else {
        const placeholder = createElement('span', 'moment-attachment-card__thumbnail-placeholder')
        placeholder.dataset.mediaId = item.media
        placeholder.textContent = item.media.slice(0, 2).toLocaleUpperCase()
        thumbnails.append(placeholder)
      }
    }
    const count = document.createElement('strong')
    count.textContent = COPY.momentEditor.attachments.galleryCount(options.images.length)
    summary.append(thumbnails, count)
    content.append(summary)
    openButton.textContent = COPY.momentEditor.attachments.edit
    actions.append(openButton, removeButton)
  }

  element.append(heading, content)
  if (status.textContent) element.append(status)
  if (!alert.hidden) element.append(alert)
  element.append(actions)
  target.append(element)
  const destroyDropZone = options.kind === 'gallery'
    ? mountMomentImageDropZone(element, {
      disabled: () => disabled || !options.onDropFile || options.canDropFile?.() === false,
      onFile: file => options.onDropFile?.(file),
    })
    : undefined

  return {
    element,
    hasPendingChanges: () => false,
    destroy() {
      destroyDropZone?.()
      for (const [control, type, listener] of listeners) control.removeEventListener(type, listener)
      element.remove()
    },
  }
}
