import { iconMarkup } from './icon'
import { ADMIN_ROUTES, type AdminSection } from './routes'
import { applyTheme, readTheme, type ThemePreference } from './theme'
import { COPY } from './copy'
import { installPageTransitions } from './page-transition'

export interface AdminShellOptions {
  active: AdminSection
  title: string
  content: HTMLElement
  statusText?: string
}

export interface AdminShellHandle {
  root: HTMLElement
  content: HTMLElement
  openNavigation(): void
  closeNavigation(): void
}

const themeStorageKey = 'minyako-admin-theme'

function createElement<K extends keyof HTMLElementTagNameMap>(
  tagName: K,
  className?: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tagName)
  if (className) element.className = className
  return element
}

function applyStoredTheme(): ThemePreference {
  const preference = readTheme(window.localStorage)
  applyTheme(document, preference)
  return preference
}

export function renderAdminShell(options: AdminShellOptions): AdminShellHandle {
  const selectedTheme = applyStoredTheme()
  const root = createElement('div', 'admin-shell')
  const skipLink = createElement('a', 'admin-shell-skip-link')
  const menuButton = createElement('button', 'admin-shell-menu-button')
  const sidebar = createElement('aside', 'admin-shell-sidebar')
  const navigation = createElement('nav', 'admin-shell-navigation')
  const main = createElement('main', 'admin-shell-main')
  const topbar = createElement('header', 'admin-shell-topbar')
  const title = createElement('h1', 'admin-shell-title')
  const status = createElement('p', 'admin-shell-status')
  const contentSlot = createElement('div', 'admin-shell-content')
  const backdrop = createElement('button', 'admin-shell-backdrop')

  skipLink.href = '#admin-main'
  skipLink.textContent = COPY.navigation.skip

  menuButton.type = 'button'
  menuButton.setAttribute('aria-controls', 'admin-navigation')
  menuButton.setAttribute('aria-expanded', 'false')
  menuButton.setAttribute('aria-label', COPY.navigation.open)
  menuButton.innerHTML = `${iconMarkup('menu')}<span>${COPY.navigation.menu}</span>`

  sidebar.setAttribute('data-admin-sidebar', '')
  navigation.id = 'admin-navigation'
  navigation.setAttribute('aria-label', COPY.navigation.label)
  const navigationList = createElement('ul', 'admin-shell-navigation-list')
  for (const route of ADMIN_ROUTES) {
    const item = createElement('li')
    const link = createElement('a', 'admin-shell-navigation-link')
    link.href = route.path
    link.innerHTML = `${iconMarkup(route.icon)}<span>${route.label}</span>`
    if (route.section === options.active) link.setAttribute('aria-current', 'page')
    item.append(link)
    navigationList.append(item)
  }
  navigation.append(navigationList)
  sidebar.append(navigation)

  main.id = 'admin-main'
  main.tabIndex = -1
  title.textContent = options.title
  status.setAttribute('role', 'status')
  status.setAttribute('aria-live', 'polite')
  status.textContent = options.statusText ?? COPY.session.loading

  const themeLabel = createElement('label', 'admin-shell-theme-control')
  const themeSelect = createElement('select')
  themeLabel.textContent = COPY.theme.label
  themeSelect.setAttribute('aria-label', COPY.theme.label)
  for (const [value, label] of [['light', COPY.theme.light], ['dark', COPY.theme.dark], ['system', COPY.theme.system]] as const) {
    const option = createElement('option')
    option.value = value
    option.textContent = label
    option.selected = value === selectedTheme
    themeSelect.append(option)
  }
  themeSelect.addEventListener('change', () => {
    const preference = themeSelect.value as ThemePreference
    window.localStorage.setItem(themeStorageKey, preference)
    applyTheme(document, preference)
  })
  themeLabel.append(themeSelect)
  topbar.append(title, status, themeLabel)
  contentSlot.append(options.content)
  main.append(topbar, contentSlot)

  backdrop.type = 'button'
  backdrop.tabIndex = -1
  backdrop.setAttribute('aria-label', COPY.navigation.close)
  root.append(skipLink, menuButton, sidebar, main, backdrop)

  const setNavigationOpen = (isOpen: boolean) => {
    root.dataset.navigationOpen = String(isOpen)
    menuButton.setAttribute('aria-expanded', String(isOpen))
    menuButton.setAttribute('aria-label', isOpen ? COPY.navigation.close : COPY.navigation.open)
    main.inert = isOpen
  }
  const closeNavigation = () => {
    setNavigationOpen(false)
    menuButton.focus()
  }
  const openNavigation = () => {
    setNavigationOpen(true)
    navigation.querySelector<HTMLAnchorElement>('a')?.focus()
  }

  menuButton.addEventListener('click', () => {
    if (root.dataset.navigationOpen === 'true') closeNavigation()
    else openNavigation()
  })
  backdrop.addEventListener('click', closeNavigation)
  navigation.addEventListener('click', closeNavigation)
  root.addEventListener('keydown', (event) => {
    if (root.dataset.navigationOpen !== 'true') return
    if (event.key === 'Escape') {
      event.preventDefault()
      closeNavigation()
      return
    }
    if (event.key !== 'Tab') return
    const controls = [...navigation.querySelectorAll<HTMLElement>('a[href], button:not([disabled])')]
    const first = controls[0]
    const last = controls.at(-1)
    if (!first || !last) return
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  })

  installPageTransitions(root)

  return { root, content: options.content, openNavigation, closeNavigation }
}
