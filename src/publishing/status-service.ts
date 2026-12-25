import type { GitHubRequestClient } from '../github/github-client'

export const PREVIEW_URL = 'https://preview.example.invalid' as const
export const COMPARE_URL = 'https://github.com/example-owner/example-blog/compare/main...editor-preview' as const

const comparePath = '/repos/example-owner/example-blog/compare/main...editor-preview'
const previewWorkflowPath = '.github/workflows/pages-preview.yml'
const actionsPath = '/repos/example-owner/example-blog/actions/workflows/pages-preview.yml/runs?branch=editor-preview&per_page=1'
const queuedStatuses = ['queued', 'requested', 'waiting', 'pending'] as const
const failedConclusions = ['failure', 'cancelled', 'timed_out', 'action_required', 'startup_failure'] as const

export type PagesStatus = 'queued' | 'in_progress' | 'success' | 'failure' | 'unknown'

export interface PublishingStatus {
  previewHead: string
  aheadBy: number
  behindBy: number
  pages: PagesStatus
  previewUrl: typeof PREVIEW_URL
  compareUrl: typeof COMPARE_URL
}

export interface PublishingStatusReader {
  load(): Promise<PublishingStatus>
}

interface WorkflowRun {
  path?: unknown
  head_sha?: unknown
  status?: unknown
  conclusion?: unknown
}

function verifiedCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function isPreviewWorkflowPath(value: unknown): boolean {
  if (typeof value !== 'string') return false
  if (value === previewWorkflowPath) return true

  const prefix = `${previewWorkflowPath}@`
  if (!value.startsWith(prefix)) return false

  const match = /^refs\/(?:heads|tags)\/(.+)$/.exec(value.slice(prefix.length))
  if (!match) return false

  const refName = match[1]
  if (!/^[A-Za-z0-9._/-]+$/.test(refName)
    || refName.includes('..')
    || refName.includes('//')) return false

  return refName.split('/').every((component) => component !== ''
    && component !== '.'
    && component !== '..'
    && !component.startsWith('.')
    && !component.endsWith('.')
    && !component.endsWith('.lock'))
}

function isAllowlisted(value: unknown, allowlist: readonly string[]): boolean {
  return typeof value === 'string' && allowlist.includes(value)
}

function pagesStatus(value: unknown, previewHead: string | null): PagesStatus {
  const response = record(value)
  if (!response || !Array.isArray(response.workflow_runs) || response.workflow_runs.length === 0) return 'unknown'
  const run = record(response.workflow_runs[0]) as WorkflowRun | null
  if (!run
    || previewHead === null
    || !isPreviewWorkflowPath(run.path)
    || run.head_sha !== previewHead) return 'unknown'
  if (isAllowlisted(run.status, queuedStatuses)) return 'queued'
  if (run.status === 'in_progress') return 'in_progress'
  if (run.status !== 'completed') return 'unknown'
  if (run.conclusion === 'success') return 'success'
  if (isAllowlisted(run.conclusion, failedConclusions)) return 'failure'
  return 'unknown'
}

/** Read-only view of the preview branch comparison and its latest workflow. */
export class PublishingStatusService implements PublishingStatusReader {
  readonly github: GitHubRequestClient

  constructor(github: GitHubRequestClient) {
    this.github = github
  }

  async load(): Promise<PublishingStatus> {
    const [compareResult, actionsResult, refResult] = await Promise.allSettled([
      this.github.request<unknown>(comparePath, { method: 'GET' }),
      this.github.request<unknown>(actionsPath, { method: 'GET' }),
      this.github.request<unknown>('/repos/example-owner/example-blog/git/ref/heads/editor-preview'),
    ])

    let verifiedPreviewHead: string | null = null
    let aheadBy = 0
    let behindBy = 0
    if (compareResult.status === 'fulfilled') {
      const compare = record(compareResult.value)
      const head = refResult.status === 'fulfilled' ? record(record(refResult.value)?.object) : null
      const sha = head?.sha
      const ahead = verifiedCount(compare?.ahead_by)
      const behind = verifiedCount(compare?.behind_by)
      if (typeof sha === 'string' && sha.trim() !== '' && ahead !== null && behind !== null) {
        verifiedPreviewHead = sha
        aheadBy = ahead
        behindBy = behind
      }
    }

    return {
      previewHead: verifiedPreviewHead ?? 'unknown',
      aheadBy,
      behindBy,
      pages: actionsResult.status === 'fulfilled'
        ? pagesStatus(actionsResult.value, verifiedPreviewHead)
        : 'unknown',
      previewUrl: PREVIEW_URL,
      compareUrl: COMPARE_URL,
    }
  }
}
