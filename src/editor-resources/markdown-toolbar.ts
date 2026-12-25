import { COPY } from '../app/copy'
import type { MarkdownSyntax } from '../pages/articles/editor/editor-toolbar'
import './markdown-toolbar.css'

// Both editors render from this exhaustive list and use the same insertion engine.
const formats: Record<MarkdownSyntax, { label: string; common?: boolean }> = {
  'heading-2': { label: COPY.articleEditor.toolbar.heading2, common: true },
  'heading-3': { label: COPY.articleEditor.toolbar.heading3 },
  bold: { label: COPY.articleEditor.toolbar.bold, common: true },
  italic: { label: COPY.articleEditor.toolbar.italic, common: true },
  strike: { label: COPY.articleEditor.toolbar.strike },
  spoiler: { label: COPY.articleEditor.toolbar.spoiler },
  'unordered-list': { label: COPY.articleEditor.toolbar.unorderedList, common: true },
  'ordered-list': { label: COPY.articleEditor.toolbar.orderedList },
  quote: { label: COPY.articleEditor.toolbar.quote },
  link: { label: COPY.articleEditor.toolbar.link, common: true },
  code: { label: COPY.articleEditor.toolbar.code },
  'code-block': { label: COPY.articleEditor.toolbar.codeBlock },
  formula: { label: COPY.articleEditor.toolbar.formula },
  'link-card': { label: COPY.articleEditor.toolbar.linkCard },
  divider: { label: COPY.articleEditor.toolbar.divider },
}

export function renderMarkdownToolbar(kind: 'article' | 'moment'): string {
  const prefix = `${kind}-editor`
  const helpId = `${prefix}-link-card-help`
  const buttons = (common: boolean) => Object.entries(formats)
    .filter(([, format]) => Boolean(format.common) === common)
    .map(([syntax, format]) => `<button type="button" data-markdown-syntax="${syntax}"${syntax === 'link-card' ? ` aria-describedby="${helpId}"` : ''} data-admin-write>${format.label}</button>`).join('')
  const mediaId = kind === 'article' ? 'article-editor-figure-button' : 'moment-editor-media-button'
  return `<div class="${prefix}-workbench__toolbar editor-markdown-toolbar" role="toolbar" aria-label="${COPY.articleEditor.toolbarLabel}">
    ${buttons(true)}
    <button type="button" id="${mediaId}" data-admin-write>${COPY.articleEditor.toolbar.media}</button>
    <details class="${prefix}-workbench__more-formats editor-markdown-toolbar__more">
      <summary>更多格式</summary>
      <div class="editor-markdown-toolbar__more-controls">${buttons(false)}<button type="button" id="${prefix}-link-card-cover-button" aria-describedby="${helpId}" data-admin-write>${COPY.articleEditor.toolbar.linkCardCover}</button></div>
    </details>
  </div>
  <p class="editor-markdown-toolbar__help" id="${helpId}">${COPY.articleEditor.toolbar.linkCardHelp}</p>`
}

export function handleMarkdownToolbarClick(event: Event, onFormat: (syntax: MarkdownSyntax) => void): void {
  const toolbar = event.currentTarget
  const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('button[data-markdown-syntax]') : null
  if (!(toolbar instanceof HTMLElement) || !button || !toolbar.contains(button) || button.disabled) return
  const syntax = button.dataset.markdownSyntax
  if (!syntax || !Object.hasOwn(formats, syntax)) return
  onFormat(syntax as MarkdownSyntax)
  const more = toolbar.querySelector<HTMLDetailsElement>('details')
  if (more) more.open = false
}
