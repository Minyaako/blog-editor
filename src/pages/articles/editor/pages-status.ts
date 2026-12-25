import { COPY } from '../../../app/copy'
import { githubSession } from '../../../auth/session'
import { GitHubClient } from '../../../github/github-client'
import {
  PREVIEW_URL,
  PublishingStatusService,
  type PublishingStatusReader,
  type PublishingStatus,
} from '../../../publishing/status-service'

void COPY

export type PreviewStateStatus = 'queued' | 'building' | 'success' | 'failure' | 'unknown'

export interface PreviewState {
  status: PreviewStateStatus
  confirmedCommit: string
  previewUrl: typeof PREVIEW_URL
}

export interface WatchPreviewOptions {
  service?: PublishingStatusReader
  intervalMs?: number
  maxPolls?: number
}

function defaultService(): PublishingStatusReader {
  const session = githubSession
  return new PublishingStatusService(new GitHubClient(session))
}

function mappedStatus(status: PublishingStatus['pages']): PreviewStateStatus {
  return status === 'in_progress' ? 'building' : status
}

function waitForNextPoll(milliseconds: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false)
  return new Promise((resolve) => {
    let settled = false
    const finish = (value: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      signal.removeEventListener('abort', abort)
      resolve(value)
    }
    const abort = () => finish(false)
    const timeout = setTimeout(() => finish(true), Math.max(0, milliseconds))
    signal.addEventListener('abort', abort, { once: true })
  })
}

export async function* watchPreview(
  commit: string,
  signal: AbortSignal,
  options: WatchPreviewOptions = {},
): AsyncGenerator<PreviewState> {
  const service = options.service ?? defaultService()
  const intervalMs = options.intervalMs ?? 2_500
  const maxPolls = Math.max(1, Math.min(options.maxPolls ?? 24, 60))

  for (let poll = 0; poll < maxPolls && !signal.aborted; poll += 1) {
    let status: PreviewStateStatus = 'unknown'
    try {
      const publishing = await service.load()
      if (publishing.previewHead === commit) status = mappedStatus(publishing.pages)
    } catch {
      status = 'unknown'
    }

    if (signal.aborted) return
    yield { status, confirmedCommit: commit, previewUrl: PREVIEW_URL }
    if (status === 'success' || status === 'failure') return
    if (poll + 1 < maxPolls && !await waitForNextPoll(intervalMs, signal)) return
  }
}
