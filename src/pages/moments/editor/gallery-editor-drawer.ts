import { COPY, mappedErrorMessage } from '../../../app/copy'
import type { ResourceCommit } from '../../../editor-resources/contracts'
import {
  mountMediaResourceCard,
  type MediaResourceCardHostProps,
  type MediaResourceValue,
} from '../../../editor-resources/media-resource-card'
import type {
  EditorResourceCardHandle,
  EditorResourceModule,
} from '../../../editor-resources/editor-resource-host'
import type { EditorMediaRegistryEntry, HostedLockAsset } from '../../../media/contracts'
import type { MomentEditorAction, MomentEditorSnapshot } from './editor-snapshot'
import { mountMomentImageDropZone } from './image-drop-zone'

type GalleryMediaProps = Omit<
  MediaResourceCardHostProps,
  'purpose' | 'expectedParent' | 'readonly' | 'selectedIds'
>

export interface GalleryEditorDrawerOptions {
  readonly getSnapshot: () => MomentEditorSnapshot
  readonly dispatch: (action: MomentEditorAction) => void
  readonly resolveMedia: (id: string) => EditorMediaRegistryEntry | undefined
  readonly readonly: boolean
  readonly initialFile?: File
  readonly signal: AbortSignal
  readonly media: GalleryMediaProps
  readonly onCommit: (receipt: ResourceCommit<HostedLockAsset>) => void | Promise<void>
  readonly close: () => Promise<boolean>
  readonly registerSyncActiveInput?: (sync: (() => void) | null) => void
}

export type GalleryEditorDrawerHostProps = Omit<
  GalleryEditorDrawerOptions,
  'signal' | 'onCommit' | 'close'
>

export interface GalleryEditorDrawerHandle extends EditorResourceCardHandle {
  syncActiveInput(): void
}

function createElement<K extends keyof HTMLElementTagNameMap>(
  tagName: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tagName)
  element.className = className
  return element
}

function isGalleryField(value: string | undefined): value is 'alt' | 'caption' {
  return value === 'alt' || value === 'caption'
}

export function mountGalleryEditorDrawer(
  target: HTMLElement,
  options: GalleryEditorDrawerOptions,
): GalleryEditorDrawerHandle {
  const element = createElement('section', 'moment-gallery-drawer')
  const editorView = createElement('div', 'moment-gallery-drawer__view')
  const editorHeader = createElement('div', 'moment-gallery-drawer__header')
  const help = createElement('p', 'moment-gallery-drawer__help')
  const addButton = document.createElement('button')
  const list = createElement('div', 'moment-gallery-drawer__list')
  const actions = createElement('div', 'moment-gallery-drawer__footer')
  const doneButton = document.createElement('button')
  const mediaView = createElement('div', 'moment-gallery-drawer__media-view')
  const mediaBack = document.createElement('button')
  const mediaTarget = createElement('div', 'moment-gallery-drawer__media-target')
  const listeners: Array<readonly [HTMLElement, string, EventListener]> = []
  let mediaCard: EditorResourceCardHandle | null = null
  let mediaBusy = false
  let destroyed = false
  let skipRegisteredSync = false

  element.setAttribute('aria-label', COPY.momentEditor.gallery.editorTitle)
  editorView.dataset.galleryView = 'editor'
  mediaView.dataset.galleryView = 'media'
  mediaView.hidden = true
  help.textContent = COPY.momentEditor.gallery.help
  addButton.type = 'button'
  addButton.dataset.galleryAction = 'add'
  addButton.textContent = COPY.momentEditor.gallery.add
  addButton.disabled = options.readonly || options.getSnapshot().expectedParent === null
  doneButton.type = 'button'
  doneButton.dataset.galleryAction = 'done'
  doneButton.dataset.resourcePrimary = ''
  doneButton.textContent = COPY.momentEditor.gallery.done
  mediaBack.type = 'button'
  mediaBack.dataset.galleryAction = 'back'
  mediaBack.textContent = COPY.momentEditor.gallery.backToEditor
  editorHeader.append(help, addButton)
  actions.append(doneButton)
  editorView.append(editorHeader, list, actions)
  mediaView.append(mediaBack, mediaTarget)
  element.append(editorView, mediaView)
  target.append(element)

  const isActive = () => !destroyed && !options.signal.aborted
  const listen = (control: HTMLElement, type: string, listener: EventListener) => {
    control.addEventListener(type, listener)
    listeners.push([control, type, listener])
  }
  const dispatchGallery = (action: Extract<MomentEditorAction, { type: 'gallery' }>['action']) => {
    if (!isActive()) return
    options.dispatch({ type: 'gallery', action })
  }
  const validationMessage = (field: 'alt' | 'caption', value: string) => {
    if (field === 'alt' && value.trim() === '') return COPY.momentEditor.gallery.altRequired
    if (field === 'caption' && value !== '' && value.trim() === '') return COPY.momentEditor.gallery.captionInvalid
    return ''
  }
  const applyValidity = (input: HTMLInputElement, field: 'alt' | 'caption') => {
    const message = validationMessage(field, input.value)
    input.setCustomValidity(message)
    if (message) input.setAttribute('aria-invalid', 'true')
    else input.removeAttribute('aria-invalid')
    return message
  }
  const syncInput = (input: HTMLInputElement) => {
    const field = input.dataset.galleryField
    const index = Number(input.dataset.index)
    if (!isGalleryField(field) || !Number.isInteger(index)) return
    dispatchGallery({ type: 'update', index, patch: { [field]: input.value } })
    applyValidity(input, field)
  }
  const syncActiveInput = () => {
    if (!isActive()) return
    const active = document.activeElement
    if (!(active instanceof HTMLInputElement) || !element.contains(active)) return
    syncInput(active)
  }
  const registeredSync = () => {
    if (skipRegisteredSync) {
      skipRegisteredSync = false
      return
    }
    syncActiveInput()
  }
  options.registerSyncActiveInput?.(registeredSync)

  const render = () => {
    if (!isActive()) return
    addButton.disabled = options.readonly || options.getSnapshot().expectedParent === null
    list.replaceChildren()
    const gallery = options.getSnapshot().fields.gallery
    if (gallery.length === 0) {
      const empty = createElement('p', 'moment-gallery-drawer__empty')
      empty.textContent = COPY.momentEditor.gallery.empty
      list.append(empty)
      return
    }
    for (const [index, item] of gallery.entries()) {
      const card = createElement('article', 'moment-gallery-drawer__item')
      const media = options.resolveMedia(item.media)
      const thumbnail = document.createElement('img')
      const content = createElement('div', 'moment-gallery-drawer__item-content')
      const heading = createElement('div', 'moment-gallery-drawer__item-heading')
      const label = document.createElement('strong')
      const remove = document.createElement('button')
      const fields = createElement('div', 'moment-gallery-drawer__fields')
      const controls = createElement('div', 'moment-gallery-drawer__item-actions')
      const moveUp = document.createElement('button')
      const moveDown = document.createElement('button')
      card.dataset.galleryItem = String(index)
      card.dataset.mediaId = item.media
      thumbnail.src = media?.url ?? ''
      thumbnail.alt = ''
      thumbnail.width = 96
      thumbnail.height = 72
      label.textContent = `${COPY.momentEditor.gallery.item} ${index + 1}`
      remove.type = 'button'
      remove.dataset.galleryAction = 'remove'
      remove.dataset.index = String(index)
      remove.textContent = COPY.momentEditor.gallery.remove
      remove.setAttribute('aria-label', COPY.momentEditor.gallery.removeLabel(index + 1))
      remove.disabled = options.readonly
      heading.append(label, remove)

      for (const field of ['alt', 'caption'] as const) {
        const fieldLabel = document.createElement('label')
        const input = document.createElement('input')
        const error = createElement('span', 'moment-gallery-drawer__field-error')
        const errorId = `moment-gallery-${field}-${index}-error`
        fieldLabel.append(document.createTextNode(field === 'alt' ? COPY.momentEditor.gallery.alt : COPY.momentEditor.gallery.caption))
        input.type = 'text'
        input.value = item[field]
        input.dataset.galleryField = field
        input.dataset.index = String(index)
        input.disabled = options.readonly
        input.setAttribute('aria-describedby', errorId)
        error.id = errorId
        error.textContent = applyValidity(input, field)
        const onInput = () => {
          dispatchGallery({ type: 'update', index, patch: { [field]: input.value } })
          error.textContent = applyValidity(input, field)
        }
        listen(input, 'input', onInput)
        fieldLabel.append(input, error)
        fields.append(fieldLabel)
      }

      moveUp.type = 'button'
      moveUp.dataset.galleryAction = 'move-up'
      moveUp.dataset.index = String(index)
      moveUp.textContent = COPY.momentEditor.gallery.moveUp
      moveUp.setAttribute('aria-label', COPY.momentEditor.gallery.moveUpLabel(index + 1))
      moveUp.disabled = options.readonly || index === 0
      moveDown.type = 'button'
      moveDown.dataset.galleryAction = 'move-down'
      moveDown.dataset.index = String(index)
      moveDown.textContent = COPY.momentEditor.gallery.moveDown
      moveDown.setAttribute('aria-label', COPY.momentEditor.gallery.moveDownLabel(index + 1))
      moveDown.disabled = options.readonly || index === gallery.length - 1
      listen(remove, 'click', () => { dispatchGallery({ type: 'remove', index }); render() })
      listen(moveUp, 'click', () => { dispatchGallery({ type: 'move', from: index, to: index - 1 }); render() })
      listen(moveDown, 'click', () => { dispatchGallery({ type: 'move', from: index, to: index + 1 }); render() })
      controls.append(moveUp, moveDown)
      content.append(heading, fields, controls)
      card.append(thumbnail, content)
      list.append(card)
    }
  }

  const showEditor = (accepted = false) => {
    if ((mediaBusy && !accepted) || !isActive()) return
    mediaCard?.destroy()
    mediaCard = null
    mediaBusy = false
    mediaTarget.replaceChildren()
    mediaView.hidden = true
    editorView.hidden = false
    render()
    addButton.focus({ preventScroll: true })
  }
  const showMedia = (initialFile?: File) => {
    const snapshot = options.getSnapshot()
    if (!isActive() || mediaCard || snapshot.expectedParent === null || options.readonly) return
    syncActiveInput()
    editorView.hidden = true
    mediaView.hidden = false
    mediaCard = mountMediaResourceCard(mediaTarget, {
      ...options.media,
      purpose: 'moment-gallery',
      expectedParent: snapshot.expectedParent,
      readonly: options.readonly,
      selectedIds: snapshot.fields.gallery.map(item => item.media),
      signal: options.signal,
      ...(initialFile ? { initialFile } : {}),
      canWrite: parent => isActive() && options.getSnapshot().expectedParent === parent,
      onBusyChange: busy => {
        mediaBusy = busy
        mediaBack.disabled = busy || !isActive()
      },
      onCommit: options.onCommit,
      onConfirm: async (value: MediaResourceValue) => {
        if (value.purpose !== 'moment-gallery' || !isActive()) return
        dispatchGallery({ type: 'add', item: { media: value.image.media, alt: value.image.alt, caption: value.image.caption ?? '' } })
        showEditor(true)
      },
      onCancel: showEditor,
    })
    if (!initialFile) mediaBack.focus({ preventScroll: true })
  }
  const requestClose = async () => {
    syncActiveInput()
    skipRegisteredSync = true
    try {
      await options.close()
    } catch (error) {
      skipRegisteredSync = false
      if (isActive()) {
        const alert = createElement('p', 'moment-gallery-drawer__alert')
        alert.setAttribute('role', 'alert')
        alert.textContent = mappedErrorMessage(error, COPY.common.unavailable)
        element.prepend(alert)
      }
    }
  }
  const onAbort = () => {
    addButton.disabled = true
    doneButton.disabled = true
  }

  const destroyDropZone = mountMomentImageDropZone(element, {
    disabled: () => !isActive() || options.readonly || options.getSnapshot().expectedParent === null || mediaCard !== null,
    onFile: showMedia,
  })
  listen(addButton, 'click', () => showMedia())
  listen(mediaBack, 'click', () => showEditor())
  listen(doneButton, 'click', () => { void requestClose() })
  listen(element, 'focusout', (event) => {
    if (event.target instanceof HTMLInputElement && element.contains(event.target)) syncInput(event.target)
  })
  options.signal.addEventListener('abort', onAbort, { once: true })
  render()
  if (options.initialFile) showMedia(options.initialFile)

  return {
    element,
    syncActiveInput,
    hasPendingChanges: () => mediaCard?.hasPendingChanges() ?? false,
    destroy() {
      if (destroyed) return
      destroyed = true
      options.registerSyncActiveInput?.(null)
      options.signal.removeEventListener('abort', onAbort)
      for (const [control, type, listener] of listeners) control.removeEventListener(type, listener)
      mediaCard?.destroy()
      mediaCard = null
      destroyDropZone()
      element.remove()
    },
  }
}

export const mountResourceCard: EditorResourceModule<GalleryEditorDrawerHostProps>['mountResourceCard'] = (
  target,
  props,
  session,
) => mountGalleryEditorDrawer(target, {
  ...props,
  signal: session.signal,
  onCommit: receipt => session.onResult({ kind: 'mutation', receipt }),
  close: () => session.close('confirm'),
})
