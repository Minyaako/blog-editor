import { COPY } from '../app/copy'
import { COMPARE_URL, PREVIEW_URL } from './status-service'
import type { PreviewState, watchPreview } from '../pages/articles/editor/pages-status'
import './commit-status-card.css'

export interface CommitStatusCardOptions {
  readonly commit: string
  readonly contentUrl?: string
  readonly watch: typeof watchPreview
  readonly compareUrl: string
  readonly onState?: (state: PreviewState) => void
}

export interface CommitStatusCardHandle {
  abort(): void
  update(commit: string, contentUrl?: string): void
}

const previewStatusText = (status: 'queued' | 'building' | 'success' | 'failure' | 'unknown'): string => {
  if (status === 'queued') return COPY.pages.queued
  if (status === 'building') return COPY.pages.inProgress
  if (status === 'success') return COPY.pages.success
  if (status === 'failure') return COPY.pages.failure
  return COPY.pages.unknown
}

export function articlePreviewUrl(stableId: string, baseUrl: string = PREVIEW_URL): string {
  return new URL(`/posts/${encodeURIComponent(stableId)}/`, baseUrl).toString()
}

/**
 * Mount a read-only status view for one accepted preview-branch commit.
 * Publication remains an explicit external compare/PR action.
 */
export function mountCommitStatusCard(
  target: HTMLElement,
  options: CommitStatusCardOptions,
): CommitStatusCardHandle {
  target.innerHTML = `<section class="commit-status-card" aria-label="${COPY.commitStatus.label}">
    <p class="commit-status-card__commit"><span>${COPY.commitStatus.commit}</span> <code data-commit-sha></code></p>
    <p class="commit-status-card__state" role="status" aria-live="polite" data-commit-status>${COPY.common.verifying}</p>
    <div class="commit-status-card__actions">
      <a data-commit-content-link target="_blank" rel="noreferrer" hidden>${COPY.commitStatus.openContent}</a>
      <a data-commit-compare-link target="_blank" rel="noreferrer">${COPY.commitStatus.openCompare}</a>
    </div>
  </section>`

  const commitElement = target.querySelector<HTMLElement>('[data-commit-sha]')!
  const statusElement = target.querySelector<HTMLElement>('[data-commit-status]')!
  const contentLink = target.querySelector<HTMLAnchorElement>('[data-commit-content-link]')!
  const compareLink = target.querySelector<HTMLAnchorElement>('[data-commit-compare-link]')!
  compareLink.href = options.compareUrl || COMPARE_URL

  let controller: AbortController | null = null
  let generation = 0

  const stop = (hideContent: boolean): void => {
    generation += 1
    controller?.abort()
    controller = null
    if (hideContent) contentLink.hidden = true
  }

  const update = (commit: string, contentUrl?: string): void => {
    stop(true)
    const currentGeneration = generation
    const currentController = new AbortController()
    controller = currentController
    commitElement.textContent = commit
    statusElement.textContent = COPY.common.verifying
    if (contentUrl) contentLink.href = contentUrl
    else contentLink.removeAttribute('href')

    void (async () => {
      try {
        for await (const state of options.watch(commit, currentController.signal)) {
          if (currentController.signal.aborted || generation !== currentGeneration || state.confirmedCommit !== commit) return
          statusElement.textContent = previewStatusText(state.status)
          contentLink.hidden = state.status !== 'success' || !contentUrl || !__HAS_PREVIEW_DEPLOYMENT__
          options.onState?.(state)
        }
      } catch {
        if (!currentController.signal.aborted && generation === currentGeneration) {
          statusElement.textContent = COPY.pages.unknown
          contentLink.hidden = true
        }
      }
    })()
  }

  update(options.commit, options.contentUrl)
  return {
    abort: () => stop(true),
    update,
  }
}
