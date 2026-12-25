import lucide from '@iconify-json/lucide/icons.json'

interface IconDefinition {
  body: string
  height?: number
  width?: number
}

interface IconCollection {
  height?: number
  icons: Record<string, IconDefinition>
  width?: number
}

const iconCollection = lucide as IconCollection

/**
 * The sole lookup boundary for icons owned by the admin interface. Icon bodies
 * come from the pinned local Iconify package and are never fetched at runtime.
 */
export function iconMarkup(name: string): string {
  const icon = iconCollection.icons[name]
  if (!icon) return ''

  const width = icon.width ?? iconCollection.width ?? 24
  const height = icon.height ?? iconCollection.height ?? 24
  return `<svg aria-hidden="true" focusable="false" viewBox="0 0 ${width} ${height}">${icon.body}</svg>`
}
