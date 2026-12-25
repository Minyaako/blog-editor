import { COPY } from './copy'

export type AdminSection = 'dashboard' | 'articles' | 'moments' | 'tags' | 'media' | 'music' | 'settings'

export interface AdminRoute {
  section: AdminSection
  path: string
  label: string
  icon: string
}

export const ADMIN_ROUTES: readonly AdminRoute[] = [
  { section: 'dashboard', path: '/', label: COPY.navigation.routes.dashboard, icon: 'layout-dashboard' },
  { section: 'articles', path: '/articles/', label: COPY.navigation.routes.articles, icon: 'file-pen-line' },
  { section: 'moments', path: '/moments/', label: COPY.navigation.routes.moments, icon: 'message-square-text' },
  { section: 'tags', path: '/tags/', label: COPY.navigation.routes.tags, icon: 'tags' },
  { section: 'media', path: '/media/', label: COPY.navigation.routes.media, icon: 'images' },
  { section: 'music', path: '/music/', label: COPY.navigation.routes.music, icon: 'music-2' },
  { section: 'settings', path: '/settings/', label: COPY.navigation.routes.settings, icon: 'settings' },
] as const

export function routeFor(pathname: string): AdminRoute {
  const normalizedPath = pathname.startsWith('/') ? pathname : `/${pathname}`
  return ADMIN_ROUTES.find((route) => route.path !== '/' && normalizedPath.startsWith(route.path))
    ?? ADMIN_ROUTES[0]
}
