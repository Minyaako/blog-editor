import type { EditorMediaRegistryEntry } from '../media/contracts'
import { parseMediaFigure, renderMediaFigurePreview } from '../media/media-figure'
import type { SafeMdxNode, SafeMdxRoot } from './mdx-safety'
import { splitInlineSpoilers } from './inline-spoiler'
import katex from 'katex'

export type SafePreviewMediaIndex = ReadonlyMap<string, EditorMediaRegistryEntry>

export interface SafeMdxPreviewIssue {
  readonly code: string
  readonly path: string
  readonly message: string
}

interface SourcePosition {
  readonly start?: { readonly offset?: number }
  readonly end?: { readonly offset?: number }
}

interface SourceRange {
  readonly start: number
  readonly end: number
}

type PositionIndex = WeakMap<SafeMdxNode, SourceRange | null>

const ENTITY_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

const INTERNAL_HOST_SUFFIXES = [
  '.localhost', '.local', '.internal', '.test', '.example', '.invalid',
  '.lan', '.home', '.corp', '.intranet', '.private',
] as const
const IPV4_LITERAL = /^\d{1,3}(?:\.\d{1,3}){3}$/
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const PUBLIC_TLD = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/
const HOME_ARPA = 'home.arpa'

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (character) => ENTITY_MAP[character] ?? character)

function isStrictPreviewLink(value: string): boolean {
  try {
    const url = new URL(value)
    const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
    const labels = hostname.split('.')
    return url.protocol === 'https:'
      && !url.username
      && !url.password
      && !url.search
      && !url.hash
      && hostname.length <= 253
      && labels.length >= 2
      && !IPV4_LITERAL.test(hostname)
      && !hostname.includes(':')
      && labels.every((label) => DNS_LABEL.test(label))
      && PUBLIC_TLD.test(labels.at(-1) ?? '')
      && hostname !== HOME_ARPA
      && !hostname.endsWith(`.${HOME_ARPA}`)
      && !INTERNAL_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))
  } catch {
    return false
  }
}

function sourceRange(source: string, node: SafeMdxNode): SourceRange | null {
  const position = node.position as SourcePosition | undefined
  const start = position?.start?.offset
  const end = position?.end?.offset
  return Number.isSafeInteger(start)
    && Number.isSafeInteger(end)
    && (start as number) >= 0
    && ((end as number) > (start as number) || (node.type === 'tableCell' && end === start))
    && (end as number) <= source.length
    ? { start: start as number, end: end as number }
    : null
}

function buildPositionIndex(source: string, root: SafeMdxRoot): PositionIndex {
  const positions: PositionIndex = new WeakMap()
  const rootRange = { start: 0, end: source.length }
  positions.set(root, rootRange)

  const visitChildren = (node: SafeMdxNode, parentRange: SourceRange | null): void => {
    let priorEnd = parentRange?.start ?? 0
    for (const child of node.children ?? []) {
      const range = sourceRange(source, child)
      const valid = range !== null
        && parentRange !== null
        && range.start >= parentRange.start
        && range.end <= parentRange.end
        && range.start >= priorEnd
      positions.set(child, valid ? range : null)
      if (range) priorEnd = Math.max(priorEnd, range.end)
      visitChildren(child, valid ? range : null)
    }
  }

  visitChildren(root, rootRange)
  return positions
}

function positionedSource(source: string, node: SafeMdxNode, positions: PositionIndex): string | undefined {
  const range = positions.get(node)
  return range ? source.slice(range.start, range.end) : undefined
}

function addIssue(
  issues: SafeMdxPreviewIssue[],
  code: string,
  path: string,
  message: string,
): void {
  issues.push({ code, path, message })
}

function renderText(value: string, path: string, issues: SafeMdxPreviewIssue[]): string {
  if (/\[[^\]\n]+\]\([^\)\n]*(?:$|\n)/.test(value)) {
    addIssue(issues, 'LINK_MALFORMED', path, 'Malformed Markdown link was preserved as text.')
  }

  return escapeHtml(value)
}

function renderMath(value: string, displayMode: boolean, path: string, issues: SafeMdxPreviewIssue[]): string {
  const tag = displayMode ? 'div' : 'span'
  const className = `editor-preview__math${displayMode ? ' editor-preview__math--display' : ''}`
  try {
    if (value.length > 8192) throw new Error('Formula exceeds preview limit')
    const html = katex.renderToString(value, {
      displayMode,
      trust: false,
      strict: 'error',
      throwOnError: true,
      maxExpand: 100,
      maxSize: 20,
      output: 'htmlAndMathml',
    })
    return `<${tag} class="${className}">${html}</${tag}>`
  } catch {
    addIssue(issues, 'MATH_PREVIEW_UNAVAILABLE', path, '公式暂时无法排版，已安全显示原文；不影响保存。')
    return `<${tag} class="${className} editor-preview__math--source">${escapeHtml(value)}</${tag}>`
  }
}

function renderUnsupported(
  source: string,
  node: SafeMdxNode,
  path: string,
  positions: PositionIndex,
  issues: SafeMdxPreviewIssue[],
  code: string,
  message: string,
): string {
  addIssue(issues, code, path, message)
  const visible = positionedSource(source, node, positions) ?? node.value ?? `<${node.name ?? node.type}>`
  return `<span class="editor-preview__unsupported" data-node-type="${escapeHtml(node.type)}">${escapeHtml(visible)}</span>`
}

function renderInvalidPosition(node: SafeMdxNode, path: string, issues: SafeMdxPreviewIssue[]): string {
  addIssue(issues, 'AST_POSITION_INVALID', path, 'Invalid AST position was preserved as a safe fallback.')
  const visible = node.value ?? `<${node.name ?? node.type}>`
  return `<span class="editor-preview__unsupported" data-node-type="${escapeHtml(node.type)}">${escapeHtml(visible)}</span>`
}

function renderMediaFigure(
  source: string,
  node: SafeMdxNode,
  path: string,
  media: SafePreviewMediaIndex,
  positions: PositionIndex,
  issues: SafeMdxPreviewIssue[],
): string {
  const canonicalSource = positionedSource(source, node, positions)
  const data = canonicalSource ? parseMediaFigure(canonicalSource) : null
  if (!data) {
    return renderUnsupported(
      source,
      node,
      path,
      positions,
      issues,
      'malformed-media-figure',
      'Malformed MediaFigure source was preserved as text.',
    )
  }

  const entry = media.get(data.media)
  if (!entry) {
    addIssue(issues, 'MEDIA_REFERENCE_UNKNOWN', path, 'Referenced media is not present in the editor registry.')
    return `<div class="editor-preview__missing-media"><strong>Missing media</strong><span>${escapeHtml(data.media)}</span><span>${escapeHtml(data.alt)}</span></div>`
  }

  try {
    return renderMediaFigurePreview(data, entry)
  } catch {
    addIssue(issues, 'MEDIA_REGISTRY_ENTRY_INVALID', path, 'Referenced media did not pass editor registry validation.')
    return `<div class="editor-preview__missing-media"><strong>Invalid media</strong><span>${escapeHtml(data.media)}</span><span>${escapeHtml(data.alt)}</span></div>`
  }
}

function renderNode(
  source: string,
  node: SafeMdxNode,
  path: string,
  media: SafePreviewMediaIndex,
  positions: PositionIndex,
  issues: SafeMdxPreviewIssue[],
  allowSpoilers = true,
): string {
  if (node.type !== 'root' && positions.get(node) === null) {
    return renderInvalidPosition(node, path, issues)
  }
  const children = () => (node.children ?? [])
    .map((child, index) => renderNode(source, child, `${path}.children[${index}]`, media, positions, issues, allowSpoilers && !['link', 'linkReference', 'table'].includes(node.type)))
    .join('')

  switch (node.type) {
    case 'root':
      return (node.children ?? [])
        .map((child, index) => renderNode(source, child, `body.children[${index}]`, media, positions, issues))
        .join('\n')
    case 'heading': {
      const depth = node.depth
      if (!Number.isInteger(depth) || (depth as number) < 1 || (depth as number) > 6) {
        return renderUnsupported(source, node, path, positions, issues, 'NODE_UNSUPPORTED', 'Unsupported heading depth was preserved as text.')
      }
      return `<h${depth}>${children()}</h${depth}>`
    }
    case 'paragraph':
      return `<p>${children()}</p>`
    case 'table': {
      const rows = node.children ?? []
      const columns = rows[0]?.children?.length ?? 0
      if (!columns || rows.some(row => row.type !== 'tableRow' || !positions.get(row)
        || row.children?.some(cell => cell.type !== 'tableCell' || !positions.get(cell)))) {
        return renderUnsupported(source, node, path, positions, issues, 'NODE_UNSUPPORTED', 'Malformed table was preserved as text.')
      }
      const renderedRows = rows.map((row, rowIndex) => {
        const tag = rowIndex === 0 ? 'th' : 'td'
        const cells = Array.from({ length: columns }, (_, column) => {
          const cell = row.children?.[column]
          const alignment = node.align?.[column]
          const alignClass = alignment && ['left', 'center', 'right'].includes(alignment)
            ? ` class="editor-preview__cell--${alignment}"` : ''
          const content = cell ? renderNode(source, cell, `${path}.children[${rowIndex}].children[${column}]`, media, positions, issues, false) : ''
          return `<${tag}${rowIndex === 0 ? ' scope="col"' : ''}${alignClass}>${content}</${tag}>`
        }).join('')
        return `<tr>${cells}</tr>`
      })
      return `<div class="editor-preview__table-scroll" role="region" aria-label="表格，可横向滚动" tabindex="0"><table class="editor-preview__table"><thead>${renderedRows[0]}</thead><tbody>${renderedRows.slice(1).join('')}</tbody></table></div>`
    }
    case 'tableCell':
      return children()
    case 'text': {
      // Source equality prevents escaped or entity-encoded pipes becoming controls.
      if (allowSpoilers && positionedSource(source, node, positions) === node.value) {
        const value = node.value ?? ''
        return splitInlineSpoilers(value).map(part => part.type === 'text' ? renderText(part.value, path, issues)
          : `<button type="button" class="inline-spoiler" data-inline-spoiler aria-expanded="false" aria-label="显示隐藏文字"><span data-spoiler-content aria-hidden="true">${escapeHtml(part.value)}</span></button>`).join('')
      }
      return renderText(node.value ?? '', path, issues)
    }
    case 'strong':
      return `<strong>${children()}</strong>`
    case 'emphasis':
      return `<em>${children()}</em>`
    case 'delete':
      return `<del>${children()}</del>`
    case 'list': {
      const tag = node.ordered ? 'ol' : 'ul'
      const start = node.ordered && Number.isSafeInteger(node.start) && (node.start as number) > 1
        ? ` start="${node.start}"`
        : ''
      return `<${tag}${start}>${children()}</${tag}>`
    }
    case 'listItem':
      return `<li>${children()}</li>`
    case 'blockquote':
      return `<blockquote>${children()}</blockquote>`
    case 'thematicBreak':
      return '<hr>'
    case 'link': {
      const href = node.url ?? ''
      if (!isStrictPreviewLink(href)) {
        addIssue(issues, 'LINK_URL_UNSAFE', path, 'Only public HTTPS links can be rendered in preview.')
        return escapeHtml(positionedSource(source, node, positions) ?? href)
      }
      return `<a href="${escapeHtml(href)}" target="_blank" rel="noreferrer">${children()}</a>`
    }
    case 'inlineCode':
      return `<code>${escapeHtml(node.value ?? '')}</code>`
    case 'inlineMath':
    case 'math':
      return renderMath(node.value ?? '', node.type === 'math', path, issues)
    case 'code':
      return `<pre class="editor-preview__code"><code>${escapeHtml(node.value ?? '')}</code></pre>`
    case 'break':
      return '<br>'
    case 'mdxJsxFlowElement':
    case 'mdxJsxTextElement':
      return node.name === 'MediaFigure'
        ? renderMediaFigure(source, node, path, media, positions, issues)
        : renderUnsupported(source, node, path, positions, issues, 'JSX_UNSUPPORTED', 'Unsupported JSX was preserved as text.')
    default:
      return renderUnsupported(source, node, path, positions, issues, 'NODE_UNSUPPORTED', 'Unsupported AST node was preserved as text.')
  }
}

export function renderSafeMdxAst(
  source: string,
  root: SafeMdxRoot,
  media: SafePreviewMediaIndex,
): { html: string; issues: SafeMdxPreviewIssue[] } {
  const issues: SafeMdxPreviewIssue[] = []
  const positions = buildPositionIndex(source, root)
  return {
    html: renderNode(source, root, 'body', media, positions, issues),
    issues,
  }
}
