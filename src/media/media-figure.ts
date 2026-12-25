import {
  isHostedMedia,
  validateHostedLockAsset,
  validateHostedManifestAsset,
  validateRegisteredMedia,
  type EditorMediaRegistryEntry,
} from './contracts'

export interface MediaFigureData {
  media: string
  alt: string
  caption?: string
  credit?: string
  sourceUrl?: string
  layout: 'normal' | 'wide'
}

const REQUIRED = ['media', 'alt'] as const
const OPTIONAL = ['caption', 'credit', 'sourceUrl'] as const
const ATTRIBUTES = [...REQUIRED, ...OPTIONAL, 'layout'] as const
const ENTITY_MAP: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
}

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (character) => {
    const entity = Object.entries(ENTITY_MAP).find(([, decoded]) => decoded === character)?.[0]
    return entity ? `&${entity};` : character
  })

const decodeHtml = (value: string): string =>
  value.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => ENTITY_MAP[name] ?? _)

function assertNonEmpty(name: string, value: unknown): asserts value is string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new TypeError(`MediaFigure ${name} must be a non-empty string`)
  }
}

const assertSourceUrl = (value: string): void => {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new TypeError('MediaFigure sourceUrl must be a valid absolute HTTPS URL')
  }
  if (url.protocol !== 'https:' || !url.hostname) {
    throw new TypeError('MediaFigure sourceUrl must be a valid absolute HTTPS URL')
  }
}

const normalizeData = (input: MediaFigureData): MediaFigureData => {
  if (!input || typeof input !== 'object') throw new TypeError('MediaFigure data is required')
  assertNonEmpty('media', input.media)
  assertNonEmpty('alt', input.alt)
  const layout = input.layout ?? 'normal'
  if (layout !== 'normal' && layout !== 'wide') {
    throw new TypeError('MediaFigure layout must be normal or wide')
  }
  const normalized: MediaFigureData = { media: input.media, alt: input.alt, layout }
  for (const key of OPTIONAL) {
    const value = input[key]
    if (value !== undefined && typeof value !== 'string') {
      throw new TypeError(`MediaFigure ${key} must be a string`)
    }
    if (typeof value === 'string' && value.length > 0) normalized[key] = value
  }
  if (normalized.sourceUrl) assertSourceUrl(normalized.sourceUrl)
  return normalized
}

export function serializeMediaFigure(input: MediaFigureData): string {
  const data = normalizeData(input)
  const attributes = [`media="${escapeHtml(data.media)}"`, `alt="${escapeHtml(data.alt)}"`]
  for (const key of OPTIONAL) {
    const value = data[key]
    if (value) attributes.push(`${key}="${escapeHtml(value)}"`)
  }
  attributes.push(`layout="${data.layout}"`)
  return `<MediaFigure ${attributes.join(' ')} />`
}

/** Parse only the canonical self-closing MediaFigure form emitted by the serializer. */
export function parseMediaFigure(block: string): MediaFigureData | null {
  if (typeof block !== 'string' || !block.startsWith('<MediaFigure')) return null
  const attributes = new Map<string, string>()
  let cursor = '<MediaFigure'.length
  while (cursor < block.length) {
    const tail = block.slice(cursor)
    if (/^\s*\/>$/.test(tail)) break
    const match = tail.match(/^\s+([A-Za-z][A-Za-z0-9:_-]*)\s*=\s*(["'])([\s\S]*?)\2/)
    if (!match) return null
    const [, name, , rawValue] = match
    if (!ATTRIBUTES.includes(name as (typeof ATTRIBUTES)[number]) || attributes.has(name)) return null
    attributes.set(name, decodeHtml(rawValue))
    cursor += match[0].length
  }
  if (!/^\s*\/>$/.test(block.slice(cursor))) return null
  const media = attributes.get('media')
  const alt = attributes.get('alt')
  if (!media || media.trim().length === 0 || !alt || alt.trim().length === 0) return null
  const layout = attributes.get('layout') ?? 'normal'
  if (layout !== 'normal' && layout !== 'wide') return null
  const sourceUrl = attributes.get('sourceUrl')
  if (sourceUrl) {
    try {
      assertSourceUrl(sourceUrl)
    } catch {
      return null
    }
  }
  const data: MediaFigureData = { media, alt, layout }
  for (const key of OPTIONAL) {
    const value = attributes.get(key)
    if (value) data[key] = value
  }
  return data
}

const NORMAL_PREVIEW_ENTRY_KEYS = new Set([
  'id', 'file', 'sha256', 'contentType', 'width', 'height', 'url', 'sourceRef', 'rights',
])
const HOSTED_PREVIEW_ENTRY_KEYS = new Set([
  'id', 'mode', 'provider', 'providerId', 'sha256', 'bytes', 'contentType', 'width', 'height',
  'frames', 'url', 'createdAt', 'name', 'alt', 'rights', 'sourceUrl',
])

function hasOnlyKeys(entry: EditorMediaRegistryEntry, allowed: ReadonlySet<string>): boolean {
  return Object.keys(entry).every((key) => allowed.has(key))
}

function isValidatedPreviewEntry(entry: EditorMediaRegistryEntry, media: string): boolean {
  if (entry.id !== media) return false
  try {
    if (isHostedMedia(entry)) {
      if (!hasOnlyKeys(entry, HOSTED_PREVIEW_ENTRY_KEYS)) return false
      validateHostedLockAsset(entry, 0)
      validateHostedManifestAsset(entry, 0)
      return true
    }
    if (!hasOnlyKeys(entry, NORMAL_PREVIEW_ENTRY_KEYS)) return false
    validateRegisteredMedia(entry, 0)
    return true
  } catch {
    return false
  }
}

export function renderMediaFigurePreview(
  input: MediaFigureData,
  entry?: EditorMediaRegistryEntry,
): string {
  const data = normalizeData(input)
  if (entry) {
    if (!isValidatedPreviewEntry(entry, data.media)) {
      throw new TypeError('MediaFigure preview requires a validated registry entry')
    }
    const caption = data.caption ? `<figcaption>${escapeHtml(data.caption)}</figcaption>` : ''
    return `<figure class="editor-preview__media-figure" data-layout="${data.layout}"><img src="${escapeHtml(entry.url)}" alt="${escapeHtml(data.alt)}" width="${entry.width}" height="${entry.height}" loading="lazy" decoding="async">${caption}</figure>`
  }
  const caption = data.caption ? `<span class="media-figure-placeholder__caption">${escapeHtml(data.caption)}</span>` : ''
  return `<div class="media-figure-placeholder" data-layout="${data.layout}"><span class="media-figure-placeholder__label">MediaFigure</span><span class="media-figure-placeholder__media">${escapeHtml(data.media)}</span><span class="media-figure-placeholder__alt">${escapeHtml(data.alt)}</span>${caption}</div>`
}

export { escapeHtml }
