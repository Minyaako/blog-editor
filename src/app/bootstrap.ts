import './styles/base.css'
import './styles/shell.css'
import { requireAdminSession, type AdminSessionState } from '../auth/admin-session'
import { routeFor, type AdminSection } from './routes'
import { renderAdminShell, type AdminShellHandle, type AdminShellOptions } from './shell'
import { COPY } from './copy'

export interface MountAdminPageOptions extends Omit<AdminShellOptions, 'active' | 'content' | 'title'> {
  active?: AdminSection
  content?: HTMLElement
  title?: string
}

let resolvedSessionStatus: string | undefined

export function mountAdminPage(options: MountAdminPageOptions = {}): AdminShellHandle {
  const content = options.content ?? document.querySelector<HTMLElement>('#nc-root')
  if (!content) throw new Error('Admin pages require a #nc-root content boundary')

  const currentRoute = routeFor(window.location.pathname)
  const shell = renderAdminShell({
    active: options.active ?? currentRoute.section,
    title: options.title ?? currentRoute.label,
    content,
    statusText: options.statusText ?? resolvedSessionStatus,
  })
  document.body.replaceChildren(shell.root)
  return shell
}

function protectedAdminPage(): boolean {
  return window.location.pathname !== '/login/' && window.location.pathname !== '/login'
}

export function isSveltiaOAuthCallback(search = window.location.search): boolean {
  const parameters = new URLSearchParams(search)
  const value = (key: string) => parameters.get(key)?.trim() ?? ''
  return (value('code') !== '' && value('state') !== '')
    || (value('error') !== '' && value('state') !== '')
}

export const adminSessionReady: Promise<AdminSessionState | null> = document.querySelector('#nc-root') && protectedAdminPage()
  ? requireAdminSession().then((state) => {
    resolvedSessionStatus = sessionStatus(state)
    return state
  })
  : Promise.resolve(null)

function sessionStatus(state: AdminSessionState): string | undefined {
  if (state.kind === 'readonly') return COPY.session.readonly(state.role)
  if (state.kind === 'writable') return COPY.session.writable(state.role)
  return undefined
}

function disableOwnedWrites(state: AdminSessionState): void {
  if (state.kind !== 'readonly') return
  document.documentElement.dataset.adminAccess = 'readonly'
  for (const control of document.querySelectorAll<HTMLElement>('[data-admin-write]')) {
    if (control instanceof HTMLButtonElement || control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement) control.disabled = true
    control.setAttribute('aria-disabled', 'true')
    control.setAttribute('title', COPY.session.readonlyControl)
  }
}

if (document.querySelector('#nc-root') && protectedAdminPage()) {
  void adminSessionReady.then((state) => {
    if (!state || state.kind === 'anonymous' || state.kind === 'expired') {
      if (isSveltiaOAuthCallback()) return
      window.location.replace('/login/')
      return
    }
    disableOwnedWrites(state)
    mountAdminPage({ statusText: sessionStatus(state) })
  })
}
