import type { EditorTextSelection, ToolbarInsertionResult } from '../pages/articles/editor/editor-toolbar'
import { COPY } from '../app/copy'
import { parseMdxSyntax, type SafeMdxNode } from '../content/mdx-safety'

const limits = { title: 240, description: 420, image: 2048, author: 100 }
type Field = keyof typeof limits
interface CardRange { start: number; end: number; image?: { start: number; end: number }; close?: number; normalizedUrl?: string }
export interface LinkCardCoverTarget {
  readonly body: string
  readonly selection: EditorTextSelection
  readonly range: CardRange
}

export const LINK_CARD_COVER_HELP = COPY.articleEditor.toolbar.linkCardCoverHelp
export const LINK_CARD_COVER_CHANGED = COPY.articleEditor.toolbar.linkCardCoverChanged
export const LINK_CARD_COVER_UNAVAILABLE = COPY.articleEditor.toolbar.linkCardCoverUnavailable

function supportedUrl(value: string): boolean {
  if (value.length > 2048 || /[\s\\<>"`{}]/u.test(value)) return false
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) return false
    const host = url.hostname.toLowerCase()
    const path = url.pathname.replace(/\/$/u, '')
    if (host === 'github.com') {
      const match = /^\/([a-z\d](?:[a-z\d-]{0,38}))\/([a-z\d_.-]{1,100})$/iu.exec(path)
      const repo = match?.[2].replace(/\.git$/iu, '')
      return Boolean(repo && repo !== '.' && repo !== '..')
    }
    if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be'].includes(host)) {
      const id = host === 'youtu.be' ? path.slice(1) : path === '/watch' ? url.searchParams.get('v') : /^\/shorts\/([\w-]{11})$/u.exec(path)?.[1]
      return typeof id === 'string' && /^[\w-]{11}$/u.test(id)
    }
    if (['bilibili.com', 'www.bilibili.com', 'm.bilibili.com'].includes(host)) return /^\/video\/(BV[a-z\d]{10}|av[1-9]\d{0,18})$/iu.test(path)
    if (host === 'zhuanlan.zhihu.com') return /^\/p\/[1-9]\d{0,19}$/u.test(path)
    return ['www.zhihu.com', 'zhihu.com'].includes(host) && /^\/question\/[1-9]\d{0,19}\/answer\/[1-9]\d{0,19}$/u.test(path)
  } catch { return false }
}

// Matches the blog override image contract without fetching the image or its source.
export function isLinkCardCoverUrl(value: string): boolean {
  if (value.length > limits.image || !/^https:\/\//iu.test(value) || /[\\\u0000-\u001f\u007f]/u.test(value)) return false
  try {
    const url = new URL(value)
    const host = url.hostname.toLowerCase().replace(/\.$/u, '')
    return !url.username && !url.password && !/^https:\/\/([^/?#]*:)/iu.test(value)
      && host.includes('.') && !/^[\d.]+$/u.test(host)
      && !['localhost', 'local', 'internal', 'test', 'invalid', 'example'].some(suffix => host === suffix || host.endsWith(`.${suffix}`))
  } catch { return false }
}

function validImage(value: string): boolean {
  if (value === '') return true
  if (!value.startsWith('/')) return isLinkCardCoverUrl(value)
  if (value.startsWith('//') || /[\\\u0000-\u001f\u007f]/u.test(value)) return false
  return value.split(/[?#]/u, 1)[0].split('/').every(segment => {
    try {
      const decoded = decodeURIComponent(segment)
      return decoded !== '.' && decoded !== '..' && !/[\\/\u0000-\u001f\u007f]/u.test(decoded)
    } catch { return false }
  })
}

function scanMetadata(source: string, open: number): Pick<CardRange, 'image' | 'close'> | null {
  const seen = new Set<string>()
  let image: CardRange['image']
  let i = open + 1
  const space = () => { while (source[i] === ' ' || source[i] === '\t') i += 1 }
  while (true) {
    space()
    if (source[i] === ']' && i === source.length - 1) return seen.size ? { image, close: i } : null
    const match = /^[A-Za-z][A-Za-z0-9_-]*/u.exec(source.slice(i))
    if (!match || !Object.hasOwn(limits, match[0]) || seen.has(match[0])) return null
    const key = match[0] as Field
    seen.add(key)
    i += key.length
    space()
    if (source[i++] !== '=') return null
    space()
    const quote = source[i]
    if (quote !== '"' && quote !== "'") return null
    const start = i++
    let value = ''
    while (i < source.length && source[i] !== quote) {
      let character = source[i++]
      if (character === '\\') {
        character = source[i++]
        if (!["'", '"', '\\'].includes(character)) return null
      }
      if (/[\u0000-\u001f\u007f]/u.test(character)) return null
      value += character
    }
    if (source[i++] !== quote || value.length > limits[key] || (key === 'title' && !value.trim()) || (key === 'image' && !validImage(value))) return null
    if (key === 'image') image = { start, end: i }
    const end = i
    space()
    if (source[i] === ']' && i === source.length - 1) return { image, close: i }
    if (source[i] === ',') { i += 1; space(); if (source[i] === ']') return null }
    else if (i === end) return null
  }
}

function scanCard(source: string): Pick<CardRange, 'image' | 'close'> | null {
  if (new TextEncoder().encode(source).byteLength > 8192 || /[\r\n]/u.test(source)) return null
  for (let open = 0; open < source.length; open += 1) {
    if (source[open] !== '[' || !supportedUrl(source.slice(0, open).replace(/[ \t]+$/u, ''))) continue
    const metadata = scanMetadata(source, open)
    if (metadata) return metadata
  }
  if (/\[[ \t]*[A-Za-z][A-Za-z0-9_-]*\s*=/u.test(source)) return null
  return supportedUrl(source) ? {} : null
}

export function captureLinkCardCoverTarget(body: string, selection: EditorTextSelection): LinkCardCoverTarget | null {
  const start = Math.min(selection.start, selection.end)
  const end = Math.max(selection.start, selection.end)
  if (start < 0 || end > body.length) return null
  let children: readonly SafeMdxNode[]
  try { children = parseMdxSyntax(body).children ?? [] } catch { return null }
  // Only root paragraphs become link cards; list/quote/JSX children and code are excluded.
  for (const node of children) {
    if (node.type !== 'paragraph') continue
    const position = node.position as { start?: { offset?: number }; end?: { offset?: number } } | undefined
    const paragraphStart = position?.start?.offset
    const paragraphEnd = position?.end?.offset
    if (paragraphStart === undefined || paragraphEnd === undefined || start < paragraphStart || end > paragraphEnd) continue
    const lineStart = body.lastIndexOf('\n', paragraphStart - 1) + 1
    if (/^(?: {4}|\t)/u.test(body.slice(lineStart, paragraphStart))) return null
    const source = body.slice(paragraphStart, paragraphEnd).replace(/[ \t]+$/u, '')
    const contentEnd = paragraphStart + source.length
    const parsed = scanCard(source)
    if (parsed) return { body, selection: { ...selection }, range: { start: paragraphStart, end: contentEnd, ...parsed } }
    const content = node.children?.filter(child => child.type !== 'text' || child.value?.trim())
    const link = content?.length === 1 ? content[0] : undefined
    const label = link?.children?.length === 1 ? link.children[0] : undefined
    if (link?.type === 'link' && label?.type === 'text' && label.value === link.url && link.url && supportedUrl(link.url)) {
      return { body, selection: { ...selection }, range: { start: paragraphStart, end: contentEnd, normalizedUrl: link.url } }
    }
    return null
  }
  return null
}

export function applyLinkCardCover(
  target: LinkCardCoverTarget, body: string, selection: EditorTextSelection, url: string,
): ToolbarInsertionResult | null {
  if (target.body !== body || target.selection.start !== selection.start || target.selection.end !== selection.end || !isLinkCardCoverUrl(url)) return null
  const quoted = `"${url.replace(/\\/gu, '\\\\').replace(/"/gu, '\\"')}"`
  const { range } = target
  if (range.normalizedUrl) {
    const insertion = `${range.normalizedUrl} [image=${quoted}]`
    const imageStart = range.start + range.normalizedUrl.length + ' [image="'.length
    return {
      value: body.slice(0, range.start) + insertion + body.slice(range.end),
      selection: { start: imageStart, end: imageStart + quoted.length - 2, direction: 'forward' },
    }
  }
  const start = range.start + (range.image?.start ?? range.close ?? range.end - range.start)
  const end = range.image ? range.start + range.image.end : start
  const insertion = range.image ? quoted : range.close !== undefined ? ` image=${quoted}` : ` [image=${quoted}]`
  const value = body.slice(0, start) + insertion + body.slice(end)
  const imageStart = start + insertion.indexOf('"') + 1
  return { value, selection: { start: imageStart, end: imageStart + quoted.length - 2, direction: 'forward' } }
}
