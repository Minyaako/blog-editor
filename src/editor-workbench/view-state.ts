export type EditorSemanticView = 'compose' | 'metadata' | 'preview' | 'split'
export type EditorViewport = 'wide' | 'narrow'

export interface ResponsiveEditorViewState {
  readonly viewport: EditorViewport
  readonly current: EditorSemanticView
  readonly splitFallback: 'compose' | 'preview'
  readonly resumeSplit: boolean
}

export type EditorViewAction =
  | { readonly type: 'select'; readonly view: EditorSemanticView }
  | { readonly type: 'viewport'; readonly viewport: EditorViewport }
  | { readonly type: 'primary-focus'; readonly view: 'compose' | 'preview' }

const NARROW_SPLIT_ERROR = 'Split view is unavailable in a narrow viewport.'

function splitFallbackFor(view: EditorSemanticView): 'compose' | 'preview' {
  return view === 'preview' ? 'preview' : 'compose'
}

function rejectNarrowSplit(viewport: EditorViewport, view: EditorSemanticView): void {
  if (viewport === 'narrow' && view === 'split') {
    throw new Error(NARROW_SPLIT_ERROR)
  }
}

export function createResponsiveEditorViewState(
  viewport: EditorViewport,
  current: EditorSemanticView = 'compose',
): ResponsiveEditorViewState {
  rejectNarrowSplit(viewport, current)

  return {
    viewport,
    current,
    splitFallback: splitFallbackFor(current),
    resumeSplit: current === 'split',
  }
}

export function reduceEditorView(
  state: ResponsiveEditorViewState,
  action: EditorViewAction,
): ResponsiveEditorViewState {
  switch (action.type) {
    case 'viewport':
      if (action.viewport === 'narrow') {
        return {
          ...state,
          viewport: 'narrow',
          current: state.current === 'split' ? state.splitFallback : state.current,
          resumeSplit: state.current === 'split' || state.resumeSplit,
        }
      }

      return {
        ...state,
        viewport: 'wide',
        current: state.resumeSplit ? 'split' : state.current,
      }

    case 'select':
      rejectNarrowSplit(state.viewport, action.view)
      if (action.view === 'split') {
        return {
          ...state,
          current: 'split',
          resumeSplit: true,
        }
      }

      return {
        ...state,
        current: action.view,
        splitFallback: splitFallbackFor(action.view),
        resumeSplit: false,
      }

    case 'primary-focus':
      if (state.viewport === 'wide' && state.current === 'split') {
        return {
          ...state,
          splitFallback: action.view,
        }
      }

      return {
        ...state,
        current: action.view,
        splitFallback: action.view,
        resumeSplit: false,
      }
  }
}
