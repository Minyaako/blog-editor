import { COPY } from '../app/copy'
import type { EditorResourceResult } from './contracts'
import type { DrawerCloseReason, EditorDrawerShellHandle } from './editor-drawer-shell'

const OPEN_GENERATION_TOKEN = Symbol.for('minyako.editor-drawer.open-generation')
const CLOSE_GENERATION_TOKEN = Symbol.for('minyako.editor-drawer.close-generation')

export interface EditorResourceCardHandle {
  readonly element: HTMLElement
  hasPendingChanges(): boolean
  destroy(): void
}

export interface EditorResourceModule<TProps> {
  mountResourceCard(
    target: HTMLElement,
    props: TProps,
    session: {
      readonly signal: AbortSignal
      readonly onResult: (result: EditorResourceResult<unknown>) => void | Promise<void>
      readonly close: (reason: 'cancel' | 'confirm') => Promise<boolean>
    },
  ): EditorResourceCardHandle
}

export interface EditorResourceOpenRequest<TProps> {
  readonly key: string
  readonly trigger: HTMLElement
  readonly title: string
  readonly load: () => Promise<EditorResourceModule<TProps>>
  readonly props: TProps
  readonly onResult: (result: EditorResourceResult<unknown>) => void | Promise<void>
}

export interface EditorResourceHost {
  open<TProps>(request: EditorResourceOpenRequest<TProps>): Promise<void>
  close(reason: DrawerCloseReason): Promise<boolean>
  destroy(): void
}

export interface EditorResourceCache<T> {
  read(load: () => Promise<T>): Promise<T>
  replace(value: T): void
  invalidate(): void
}

class LazyEditorResourceCache<T> implements EditorResourceCache<T> {
  private value: Promise<T> | undefined

  read(load: () => Promise<T>): Promise<T> {
    this.value ??= Promise.resolve().then(load)
    return this.value
  }

  replace(value: T): void {
    this.value = Promise.resolve(value)
  }

  invalidate(): void {
    this.value = undefined
  }
}

interface ActiveResourceSession {
  readonly id: number
  readonly controller: AbortController
  drawerGeneration: number
  closedByShell: boolean
  card: EditorResourceCardHandle | null
}

export function createEditorResourceHost(
  shell: EditorDrawerShellHandle,
): EditorResourceHost {
  const modules = new Map<string, EditorResourceCache<unknown>>()
  let active: ActiveResourceSession | null = null
  let nextSessionId = 0
  let destroyed = false

  const readModule = <TProps>(request: EditorResourceOpenRequest<TProps>) => {
    let cache = modules.get(request.key)
    if (!cache) {
      cache = new LazyEditorResourceCache<unknown>()
      modules.set(request.key, cache)
    }
    return cache.read(request.load as () => Promise<unknown>) as Promise<EditorResourceModule<TProps>>
  }

  const isActive = (session: ActiveResourceSession) => (
    !destroyed && active?.id === session.id && !session.controller.signal.aborted
  )

  const clearSession = (session: ActiveResourceSession | null = active) => {
    if (!session) return
    const wasActive = active?.id === session.id
    if (wasActive) active = null
    session.controller.abort()
    const card = session.card
    session.card = null
    try {
      card?.destroy()
    } finally {
      if (wasActive) {
        shell.content.replaceChildren()
        shell.setBusy(false)
      }
    }
  }

  const onDialogClose = (event: Event) => {
    if (shell.dialog.open) return
    const session = active
    if (!session) return
    const generation = Reflect.get(event, CLOSE_GENERATION_TOKEN)
    if (typeof generation === 'number' && generation !== session.drawerGeneration) return
    session.closedByShell = true
    clearSession(session)
  }
  shell.dialog.addEventListener('close', onDialogClose)

  const closeSession = async (
    session: ActiveResourceSession,
    reason: DrawerCloseReason,
  ): Promise<boolean> => {
    if (!isActive(session)) return false
    const drawerGeneration = session.drawerGeneration
    const closed = await shell.close(reason)
    if (!closed) return false
    if (session.closedByShell) return true
    if (!isActive(session) || session.drawerGeneration !== drawerGeneration) return false
    clearSession(session)
    return true
  }

  const close = async (reason: DrawerCloseReason): Promise<boolean> => {
    const session = active
    if (!session) return shell.close(reason)
    return closeSession(session, reason)
  }

  const host: EditorResourceHost = {
    async open<TProps>(request: EditorResourceOpenRequest<TProps>): Promise<void> {
      if (destroyed) throw new Error('Cannot open a destroyed editor resource host.')
      clearSession()
      const session: ActiveResourceSession = {
        id: ++nextSessionId,
        controller: new AbortController(),
        drawerGeneration: 0,
        closedByShell: false,
        card: null,
      }
      active = session
      shell.setTitle(request.title)
      shell.content.replaceChildren()
      shell.setBusy(true)
      shell.open(request.trigger)
      const drawerGeneration = Reflect.get(shell.dialog, OPEN_GENERATION_TOKEN)
      if (typeof drawerGeneration === 'number') session.drawerGeneration = drawerGeneration
      try {
        const module = await readModule(request)
        if (!isActive(session)) return
        shell.content.replaceChildren()
        const card = module.mountResourceCard(shell.content, request.props, {
          signal: session.controller.signal,
          onResult: request.onResult,
          close: (reason) => closeSession(session, reason),
        })
        if (!shell.content.contains(card.element)) shell.content.append(card.element)
        session.card = card
      } catch {
        if (!isActive(session)) return
        const alert = document.createElement('p')
        alert.className = 'editor-resource-host__alert'
        alert.setAttribute('role', 'alert')
        alert.textContent = COPY.resourceDrawer.loadError(request.title)
        shell.content.replaceChildren(alert)
      } finally {
        if (isActive(session)) shell.setBusy(false)
      }
    },
    close,
    destroy() {
      if (destroyed) return
      destroyed = true
      shell.dialog.removeEventListener('close', onDialogClose)
      clearSession()
      modules.clear()
      shell.destroy()
    },
  }

  return host
}
