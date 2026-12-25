import type {
  EditorTextSelection,
  ToolbarInsertionResult,
} from '../pages/articles/editor/editor-toolbar'

export interface TextareaViewportSnapshot {
  readonly selection: EditorTextSelection
  readonly scrollTop: number
}

export function captureTextareaViewport(
  textarea: HTMLTextAreaElement,
): TextareaViewportSnapshot {
  return {
    selection: {
      start: textarea.selectionStart,
      end: textarea.selectionEnd,
      direction: textarea.selectionDirection,
    },
    scrollTop: textarea.scrollTop,
  }
}

export function applyTextareaTransaction(
  textarea: HTMLTextAreaElement,
  edit: (selection: EditorTextSelection) => ToolbarInsertionResult,
): ToolbarInsertionResult {
  const viewport = captureTextareaViewport(textarea)
  const result = edit(viewport.selection)

  textarea.value = result.value
  textarea.setSelectionRange(
    result.selection.start,
    result.selection.end,
    result.selection.direction ?? 'forward',
  )
  textarea.focus({ preventScroll: true })
  textarea.scrollTop = viewport.scrollTop

  return result
}
