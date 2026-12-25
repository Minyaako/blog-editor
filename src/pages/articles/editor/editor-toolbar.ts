import { COPY } from '../../../app/copy'
import { normalizeTagLookup, type TagRecord } from '../../../contracts/tag'
import { serializeMediaFigure, type MediaFigureData } from '../../../media/media-figure'

export interface EditorTextSelection {
  start: number
  end: number
  direction?: 'forward' | 'backward' | 'none'
}

export interface ToolbarInsertionResult {
  value: string
  selection: EditorTextSelection
}

export type MarkdownSyntax =
  | 'heading-2'
  | 'heading-3'
  | 'bold'
  | 'italic'
  | 'strike'
  | 'spoiler'
  | 'unordered-list'
  | 'ordered-list'
  | 'quote'
  | 'link'
  | 'code'
  | 'code-block'
  | 'formula'
  | 'link-card'
  | 'divider'

export interface EditorMediaSearchEntry {
  id: string
  url?: string
  width?: number
  height?: number
  file?: string
  sourceRef?: string
  sourceUrl?: string
  providerId?: string
  name?: string
  alt?: string
  rights?: string
}

const LINK_PLACEHOLDER = 'https://example.com'
const LINK_CARD_DEFAULT_URL = 'https://github.com/withastro/astro'
const LINK_CARD_TITLE_PLACEHOLDER = COPY.articleEditor.toolbar.linkCardTitlePlaceholder
const LINK_CARD_TEMPLATE = `${LINK_CARD_DEFAULT_URL} [title="${LINK_CARD_TITLE_PLACEHOLDER}" description="${COPY.articleEditor.toolbar.linkCardDescriptionPlaceholder}" author="${COPY.articleEditor.toolbar.linkCardAuthorPlaceholder}"]`

function isStandaloneHttpUrl(value: string): boolean {
  if (!/^https?:\/\//iu.test(value) || /[\s<>"[\]{}\\`\u0000-\u001f\u007f]/u.test(value)) return false
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

function normalizeSelection(body: string, selection: EditorTextSelection): EditorTextSelection {
  const length = body.length
  const start = clamp(Math.min(selection.start, selection.end), 0, length)
  const end = clamp(Math.max(selection.start, selection.end), 0, length)
  return { start, end, direction: selection.direction ?? 'forward' }
}

function replaceRange(
  body: string,
  selection: EditorTextSelection,
  inserted: string,
  nextSelection: Pick<EditorTextSelection, 'start' | 'end'>,
): ToolbarInsertionResult {
  const range = normalizeSelection(body, selection)
  const value = `${body.slice(0, range.start)}${inserted}${body.slice(range.end)}`
  return {
    value,
    selection: {
      start: clamp(nextSelection.start, 0, value.length),
      end: clamp(nextSelection.end, 0, value.length),
      direction: 'forward',
    },
  }
}

function wrapSelectedText(
  body: string,
  selection: EditorTextSelection,
  left: string,
  right: string,
  emptyText: string,
): ToolbarInsertionResult {
  const range = normalizeSelection(body, selection)
  const content = body.slice(range.start, range.end) || emptyText
  const inserted = `${left}${content}${right}`
  const innerStart = range.start + left.length
  return replaceRange(body, range, inserted, {
    start: innerStart,
    end: innerStart + content.length,
  })
}

function prefixSelectedLines(
  body: string,
  selection: EditorTextSelection,
  prefix: (lineIndex: number) => string,
  emptyText: string,
): ToolbarInsertionResult {
  const range = normalizeSelection(body, selection)
  const content = body.slice(range.start, range.end) || emptyText
  const inserted = content.split('\n').map((line, index) => `${prefix(index)}${line}`).join('\n')
  return replaceRange(body, range, inserted, {
    start: range.start,
    end: range.start + inserted.length,
  })
}

export function applyMarkdownInsertion(
  body: string,
  selection: EditorTextSelection,
  syntax: MarkdownSyntax,
): ToolbarInsertionResult {
  switch (syntax) {
    case 'heading-2':
      return prefixSelectedLines(body, selection, () => '## ', COPY.articleEditor.toolbar.heading2)
    case 'heading-3':
      return prefixSelectedLines(body, selection, () => '### ', COPY.articleEditor.toolbar.heading3)
    case 'bold':
      return wrapSelectedText(body, selection, '**', '**', COPY.articleEditor.toolbar.bold)
    case 'italic':
      return wrapSelectedText(body, selection, '*', '*', COPY.articleEditor.toolbar.italic)
    case 'strike':
      return wrapSelectedText(body, selection, '~~', '~~', COPY.articleEditor.toolbar.strike)
    case 'spoiler': {
      const range = normalizeSelection(body, selection)
      const selected = body.slice(range.start, range.end)
      if (!selected.includes('\n')) return wrapSelectedText(body, range, '||', '||', COPY.articleEditor.toolbar.spoiler)
      // Spoilers are inline: retain blank lines and wrap non-empty lines separately.
      const inserted = selected.split('\n').map(line => line.replace(/^(\s*)(\S(?:.*\S)?)(\s*)$/, '$1||$2||$3')).join('\n')
      return replaceRange(body, range, inserted, { start: range.start, end: range.start + inserted.length })
    }
    case 'unordered-list':
      return prefixSelectedLines(body, selection, () => '- ', COPY.articleEditor.toolbar.listText)
    case 'ordered-list':
      return prefixSelectedLines(body, selection, (index) => `${index + 1}. `, COPY.articleEditor.toolbar.listText)
    case 'quote':
      return prefixSelectedLines(body, selection, () => '> ', COPY.articleEditor.toolbar.quoteText)
    case 'link': {
      const range = normalizeSelection(body, selection)
      const label = body.slice(range.start, range.end) || COPY.articleEditor.toolbar.linkText
      const inserted = `[${label}](${LINK_PLACEHOLDER})`
      return replaceRange(body, range, inserted, {
        start: range.start + label.length + 3,
        end: range.start + inserted.length - 1,
      })
    }
    case 'code':
      return wrapSelectedText(body, selection, '`', '`', COPY.articleEditor.toolbar.codeText)
    case 'code-block': {
      const range = normalizeSelection(body, selection)
      const content = body.slice(range.start, range.end) || COPY.articleEditor.toolbar.codeText
      return insertBlock(body, range, `\`\`\`\n${content}\n\`\`\``)
    }
    case 'formula':
      return wrapSelectedText(body, selection, '$', '$', COPY.articleEditor.toolbar.formulaText)
    case 'link-card':
      return applyLinkCardInsertion(body, selection)
    case 'divider':
      return insertBlock(body, selection, '---')
  }
}

export function insertMarkdown(
  body: string,
  selection: EditorTextSelection,
  syntax: MarkdownSyntax,
): string {
  return applyMarkdownInsertion(body, selection, syntax).value
}

function blockPaddingBefore(body: string, offset: number): string {
  if (offset <= 0) return ''
  if (body.slice(Math.max(0, offset - 2), offset) === '\n\n') return ''
  if (body[offset - 1] === '\n') return '\n'
  return '\n\n'
}

function blockPaddingAfter(body: string, offset: number): string {
  if (offset >= body.length) return ''
  if (body.slice(offset, offset + 2) === '\n\n') return ''
  if (body[offset] === '\n') return '\n'
  return '\n\n'
}

function insertBlock(
  body: string,
  selection: EditorTextSelection,
  block: string,
  selectedBlockRange?: Pick<EditorTextSelection, 'start' | 'end'>,
): ToolbarInsertionResult {
  const range = normalizeSelection(body, selection)
  const before = blockPaddingBefore(body, range.start)
  const inserted = `${before}${block}${blockPaddingAfter(body, range.end)}`
  const nextSelection = selectedBlockRange
    ? {
      start: range.start + before.length + selectedBlockRange.start,
      end: range.start + before.length + selectedBlockRange.end,
    }
    : {
      start: range.start + inserted.length,
      end: range.start + inserted.length,
    }
  return replaceRange(body, range, inserted, {
    start: nextSelection.start,
    end: nextSelection.end,
  })
}

export function applyLinkCardInsertion(
  body: string,
  selection: EditorTextSelection,
): ToolbarInsertionResult {
  const range = normalizeSelection(body, selection)
  const selected = body.slice(range.start, range.end).trim()
  const url = isStandaloneHttpUrl(selected) ? selected : LINK_CARD_DEFAULT_URL
  const block = `${url} ${LINK_CARD_TEMPLATE.slice(LINK_CARD_DEFAULT_URL.length + 1)}`
  const titleStart = url.length + ' [title="'.length
  return insertBlock(body, range, block, {
    start: titleStart,
    end: titleStart + LINK_CARD_TITLE_PLACEHOLDER.length,
  })
}

export function insertLinkCard(
  body: string,
  selection: EditorTextSelection,
): string {
  return applyLinkCardInsertion(body, selection).value
}

export function applyMediaFigureInsertion(
  body: string,
  selection: EditorTextSelection,
  media: MediaFigureData,
): ToolbarInsertionResult {
  const block = serializeMediaFigure(media)
  return insertBlock(body, selection, block)
}

export function insertMediaFigure(
  body: string,
  selection: EditorTextSelection,
  media: MediaFigureData,
): string {
  return applyMediaFigureInsertion(body, selection, media).value
}

export function searchOwnedTags(tags: readonly TagRecord[], query: string): TagRecord[] {
  const normalized = normalizeTagLookup(query)
  if (!normalized) return [...tags]
  return tags.filter((tag) => [
    tag.id,
    tag.label,
    ...tag.aliases,
    tag.description,
  ].some((field) => normalizeTagLookup(field).includes(normalized)))
}

function normalizedMediaFields(entry: EditorMediaSearchEntry): string[] {
  return [
    entry.id,
    entry.name,
    entry.file,
    entry.sourceRef,
    entry.sourceUrl,
    entry.providerId,
    entry.alt,
    entry.rights,
  ].flatMap((value) => typeof value === 'string' && value.trim() ? [value.toLocaleLowerCase('en-US')] : [])
}

export function searchEditorMedia(entries: readonly EditorMediaSearchEntry[], query: string): EditorMediaSearchEntry[] {
  const normalized = query.trim().toLocaleLowerCase('en-US')
  if (!normalized) return [...entries]
  return entries.filter((entry) => normalizedMediaFields(entry).some((field) => field.includes(normalized)))
}

export function toggleTagSelection(tagIds: readonly string[], id: string): string[] {
  return tagIds.includes(id)
    ? tagIds.filter((candidate) => candidate !== id)
    : [...tagIds, id]
}
