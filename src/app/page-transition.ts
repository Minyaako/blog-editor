export interface PageNavigationIntent {
  currentHref: string
  targetHref: string
  button: number
  target?: string | null
  download?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  altKey?: boolean
  reducedMotion?: boolean
}

export const PAGE_EXIT_DURATION_MS = 150

export function shouldAnimatePageNavigation(intent: PageNavigationIntent): boolean {
  if (intent.button !== 0 || intent.download || intent.reducedMotion) return false
  if (intent.ctrlKey || intent.metaKey || intent.shiftKey || intent.altKey) return false
  if (intent.target && intent.target !== '_self') return false
  const current = new URL(intent.currentHref)
  const target = new URL(intent.targetHref, current)
  if (target.origin !== current.origin) return false
  if (target.href === current.href) return false
  if (target.pathname === current.pathname && target.search === current.search && target.hash) return false
  return target.protocol === 'http:' || target.protocol === 'https:'
}

export function installPageTransitions(root: HTMLElement): void {
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  const clearTransitionState = () => delete document.documentElement.dataset.pageTransition
  window.addEventListener('pageshow', clearTransitionState)
  if (!(reducedMotion?.matches ?? false)) {
    document.documentElement.dataset.pageTransition = 'entering'
    window.setTimeout(clearTransitionState, 180)
  }

  root.addEventListener('click', (event) => {
    if (event.defaultPrevented) return
    const anchor = (event.target as Element | null)?.closest<HTMLAnchorElement>('a[href]')
    if (!anchor || !shouldAnimatePageNavigation({
      currentHref: window.location.href,
      targetHref: anchor.href,
      button: event.button,
      target: anchor.target,
      download: anchor.hasAttribute('download'),
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      reducedMotion: reducedMotion?.matches ?? false,
    })) return
    event.preventDefault()
    if (document.documentElement.dataset.pageTransition === 'leaving') return
    document.documentElement.dataset.pageTransition = 'leaving'
    window.setTimeout(() => window.location.assign(anchor.href), PAGE_EXIT_DURATION_MS)
  })
}
