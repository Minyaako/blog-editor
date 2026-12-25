import { COPY } from '../app/copy'
import './editor-drawer-shell.css'

export type DrawerCloseReason = 'cancel' | 'escape' | 'backdrop' | 'confirm' | 'destroy'

export interface EditorDrawerShellOptions {
  readonly id: string
  readonly title: string
  readonly background: readonly HTMLElement[]
  readonly canClose?: (reason: DrawerCloseReason) => boolean | Promise<boolean>
}

export interface EditorDrawerShellHandle {
  readonly dialog: HTMLDialogElement
  readonly content: HTMLElement
  open(trigger: HTMLElement): void
  close(reason: DrawerCloseReason): Promise<boolean>
  setTitle(title: string): void
  setBusy(busy: boolean): void
  destroy(): void
}

const NARROW_VIEWPORT_QUERY = '(max-width: 960px)'
const OPEN_GENERATION_TOKEN = Symbol.for('minyako.editor-drawer.open-generation')
const CLOSE_GENERATION_TOKEN = Symbol.for('minyako.editor-drawer.close-generation')

function createElement<K extends keyof HTMLElementTagNameMap>(
  tagName: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tagName)
  element.className = className
  return element
}

function isDisabledByFieldset(control: HTMLElement): boolean {
  let ancestor = control.parentElement
  while (ancestor) {
    if (ancestor.tagName === 'FIELDSET' && (ancestor as HTMLFieldSetElement).disabled) {
      const firstLegend = [...ancestor.children]
        .find((child): child is HTMLLegendElement => child.tagName === 'LEGEND')
      if (!firstLegend?.contains(control)) return true
    }
    ancestor = ancestor.parentElement
  }
  return false
}

function isEffectivelyVisible(control: HTMLElement, boundary: HTMLElement): boolean {
  let current: HTMLElement | null = control
  while (current) {
    if (current.hidden || current.inert || current.getAttribute('aria-hidden') === 'true') return false
    const style = current.ownerDocument.defaultView?.getComputedStyle(current)
    if (style?.display === 'none' || style?.visibility === 'hidden' || style?.visibility === 'collapse') {
      return false
    }
    if (current.tagName === 'DETAILS' && !(current as HTMLDetailsElement).open) {
      const summary = [...current.children]
        .find((child): child is HTMLElement => child instanceof HTMLElement && child.tagName === 'SUMMARY')
      if (!summary?.contains(control)) return false
    }
    if (current === boundary) break
    current = current.parentElement
  }
  return true
}

function tabbableControls(dialog: HTMLDialogElement): HTMLElement[] {
  return [...dialog.querySelectorAll('*')]
    .filter((element): element is HTMLElement => element instanceof HTMLElement)
    .filter((element) => element.tabIndex >= 0)
    .filter((element) => !element.matches(':disabled') && !isDisabledByFieldset(element))
    .filter((element) => isEffectivelyVisible(element, dialog))
}

function showModal(dialog: HTMLDialogElement): void {
  if (typeof dialog.showModal === 'function') dialog.showModal()
  else dialog.setAttribute('open', '')
}

function closeModal(dialog: HTMLDialogElement): void {
  if (!dialog.open) return
  if (typeof dialog.close === 'function') dialog.close()
  else {
    dialog.removeAttribute('open')
    dialog.dispatchEvent(new Event('close'))
  }
}

export function createEditorDrawerShell(
  options: EditorDrawerShellOptions,
): EditorDrawerShellHandle {
  const dialog = createElement('dialog', 'editor-drawer-shell')
  const panel = createElement('div', 'editor-drawer-shell__panel')
  const header = createElement('header', 'editor-drawer-shell__header')
  const heading = createElement('h2', 'editor-drawer-shell__title')
  const closeButton = createElement('button', 'editor-drawer-shell__close')
  const closeGlyph = createElement('span', 'editor-drawer-shell__close-glyph')
  const status = createElement('p', 'editor-drawer-shell__status')
  const content = createElement('div', 'editor-drawer-shell__content')
  const headingId = `${options.id}-title`
  const statusId = `${options.id}-status`

  dialog.id = options.id
  dialog.setAttribute('aria-labelledby', headingId)
  dialog.setAttribute('aria-describedby', statusId)
  dialog.setAttribute('aria-modal', 'true')
  dialog.tabIndex = -1
  panel.setAttribute('data-editor-drawer-panel', '')
  heading.id = headingId
  heading.textContent = options.title
  closeButton.type = 'button'
  closeButton.setAttribute('aria-label', COPY.resourceDrawer.close)
  closeButton.setAttribute('data-editor-drawer-close', '')
  closeGlyph.setAttribute('aria-hidden', 'true')
  closeGlyph.textContent = '×'
  closeButton.append(closeGlyph)
  status.id = statusId
  status.setAttribute('role', 'status')
  status.setAttribute('aria-live', 'polite')
  content.setAttribute('data-editor-drawer-content', '')
  header.append(heading, closeButton)
  panel.append(header, status, content)
  dialog.append(panel)
  document.body.append(dialog)

  const previousInert = new Map<HTMLElement, boolean>()
  const queuedNativeCloseGenerations: number[] = []
  const viewportQuery = window.matchMedia?.(NARROW_VIEWPORT_QUERY)
  let backgroundIsIsolated = false
  let returnFocus: HTMLElement | null = null
  let openGeneration = 0
  let finishedGeneration = 0
  let pendingClose: { readonly generation: number; readonly promise: Promise<boolean> } | null = null
  let destroyed = false

  const setNarrow = (matches: boolean) => {
    dialog.classList.toggle('editor-drawer-shell--narrow', matches)
  }
  const onViewportChange = (event: MediaQueryListEvent) => setNarrow(event.matches)
  setNarrow(viewportQuery?.matches ?? false)
  viewportQuery?.addEventListener?.('change', onViewportChange)

  const isolateBackground = () => {
    if (backgroundIsIsolated) return
    backgroundIsIsolated = true
    for (const target of options.background) {
      if (!previousInert.has(target)) previousInert.set(target, target.inert === true)
      target.inert = true
    }
  }

  const restoreBackground = () => {
    if (!backgroundIsIsolated) return
    for (const [target, inert] of previousInert) target.inert = inert
    previousInert.clear()
    backgroundIsIsolated = false
  }

  const restoreTriggerFocus = () => {
    const trigger = returnFocus
    returnFocus = null
    trigger?.focus({ preventScroll: true })
  }

  const finishClose = (generation: number) => {
    if (generation !== openGeneration || finishedGeneration === generation) return
    finishedGeneration = generation
    restoreBackground()
    content.setAttribute('aria-busy', 'false')
    status.textContent = ''
    restoreTriggerFocus()
  }

  const closeGeneration = (generation: number) => {
    queuedNativeCloseGenerations.push(generation)
    try {
      closeModal(dialog)
    } catch (error) {
      if (queuedNativeCloseGenerations.at(-1) === generation) queuedNativeCloseGenerations.pop()
      throw error
    }
  }

  const onNativeClose = (event: Event) => {
    const generation = queuedNativeCloseGenerations.shift() ?? openGeneration
    Reflect.set(event, CLOSE_GENERATION_TOKEN, generation)
    if (generation !== openGeneration || dialog.open) return
    finishClose(generation)
  }
  dialog.addEventListener('close', onNativeClose)

  const close = async (reason: DrawerCloseReason): Promise<boolean> => {
    if (!dialog.open && !backgroundIsIsolated) return true
    const generation = openGeneration
    if (pendingClose?.generation === generation) return pendingClose.promise
    const permission = options.canClose?.(reason) ?? true
    if (typeof permission === 'boolean') {
      if (!permission || destroyed || generation !== openGeneration || !dialog.open) return false
      closeGeneration(generation)
      finishClose(generation)
      return true
    }
    const attempt = {
      generation,
      promise: permission.then((allowed) => {
        if (!allowed || destroyed || generation !== openGeneration || !dialog.open) return false
        closeGeneration(generation)
        finishClose(generation)
        return true
      }),
    }
    pendingClose = attempt
    try {
      return await attempt.promise
    } finally {
      if (pendingClose === attempt) pendingClose = null
    }
  }

  const requestClose = (reason: DrawerCloseReason) => {
    void close(reason).catch(() => undefined)
  }

  const onCloseButtonClick = () => requestClose('cancel')
  const onBackdropClick = (event: MouseEvent) => {
    if (event.target === dialog) requestClose('backdrop')
  }
  const onCancel = (event: Event) => {
    event.preventDefault()
    requestClose('escape')
  }
  const onKeydown = (event: KeyboardEvent) => {
    if (!dialog.open) return
    if (event.key === 'Escape') {
      event.preventDefault()
      requestClose('escape')
      return
    }
    if (event.key !== 'Tab') return
    const controls = tabbableControls(dialog)
    const first = controls[0]
    const last = controls.at(-1)
    if (!first || !last) {
      event.preventDefault()
      dialog.focus({ preventScroll: true })
      return
    }
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  closeButton.addEventListener('click', onCloseButtonClick)
  dialog.addEventListener('click', onBackdropClick)
  dialog.addEventListener('cancel', onCancel)
  dialog.addEventListener('keydown', onKeydown)

  const handle: EditorDrawerShellHandle = {
    dialog,
    content,
    open(trigger) {
      if (destroyed) throw new Error('Cannot open a destroyed editor drawer shell.')
      openGeneration += 1
      Reflect.set(dialog, OPEN_GENERATION_TOKEN, openGeneration)
      returnFocus = trigger
      if (!dialog.open) {
        isolateBackground()
        try {
          showModal(dialog)
        } catch (error) {
          restoreBackground()
          returnFocus = null
          throw error
        }
      }
      closeButton.focus({ preventScroll: true })
    },
    close,
    setTitle(title) {
      heading.textContent = title
    },
    setBusy(busy) {
      content.setAttribute('aria-busy', String(busy))
      status.textContent = busy ? COPY.resourceDrawer.loading : ''
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      const wasOpen = dialog.open || backgroundIsIsolated
      if (dialog.open) closeGeneration(openGeneration)
      finishClose(openGeneration)
      closeButton.removeEventListener('click', onCloseButtonClick)
      dialog.removeEventListener('click', onBackdropClick)
      dialog.removeEventListener('cancel', onCancel)
      dialog.removeEventListener('keydown', onKeydown)
      dialog.removeEventListener('close', onNativeClose)
      viewportQuery?.removeEventListener?.('change', onViewportChange)
      dialog.remove()
      if (!wasOpen) returnFocus = null
    },
  }

  return handle
}
