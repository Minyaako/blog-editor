import { COPY } from '../../../app/copy'
import '../../../styles/inline-spoiler.css'
import 'katex/dist/katex.min.css'
import '../../../styles/math-preview.css'
import '../../../styles/table-preview.css'
import { renderSafeMdxAst, type SafePreviewMediaIndex } from '../../../content/safe-mdx-preview'
import { parseSafeMdxForPreview } from '../../../content/mdx-safety'
import type { ValidationIssue } from './editor-validation'

const ENTITY_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ENTITY_MAP[character] ?? character)
}

function issue(code: string, path: string, message: string): ValidationIssue {
  return { code, path, message }
}

function previewIssueMessage(code: string): string {
  return COPY.articleEditor.previewIssues[code as keyof typeof COPY.articleEditor.previewIssues]
    ?? COPY.articleEditor.previewIssues.default
}

function sourcePreview(body: string): string {
  return `<pre class="article-editor-workbench__preview article-editor-workbench__preview--source editor-preview__source">${escapeHtml(body)}</pre>`
}

export function renderSafeMdxPreview(
  body: string,
  metadata: Record<string, unknown>,
  mediaIndex: SafePreviewMediaIndex = new Map(),
): { html: string; issues: ValidationIssue[] } {
  void metadata
  const source = typeof body === 'string' ? body : ''
  const parsed = parseSafeMdxForPreview(source)
  if (parsed.mode === 'raw-only') {
    const issues = [
      issue('MDX_UNSAFE', 'body', COPY.articleEditor.previewIssues.MDX_UNSAFE),
      ...parsed.reasons.map((reason) => issue(reason.code, 'body', previewIssueMessage(reason.code))),
    ]
    return { html: sourcePreview(source), issues }
  }
  const rendered = renderSafeMdxAst(source, parsed.root, mediaIndex)
  return {
    html: rendered.html || `<p class="article-editor-workbench__preview-empty">${COPY.articleEditor.previewEmpty}</p>`,
    issues: rendered.issues.map((previewIssue) => ({ ...previewIssue })),
  }
}
