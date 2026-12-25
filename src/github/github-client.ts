import type { GitHubSession } from '../auth/session'

export const GITHUB_API_ORIGIN = '/api/github'

export class GitHubApiError extends Error {
  readonly code: string
  readonly status?: number
  readonly operation?: string
  constructor(code: string, message: string, status?: number, operation?: string) {
    super(message)
    this.name = 'GitHubApiError'
    this.code = code
    this.status = status
    this.operation = operation
  }
}

export interface GitHubClientOptions {
  owner?: string
  repo?: string
  fetchImpl?: typeof fetch
}

export interface GitHubRequestClient {
  request<T>(path: string, init?: RequestInit): Promise<T>
}

export class GitHubClient implements GitHubRequestClient {
  readonly owner: string
  readonly repo: string
  private readonly fetchImpl: typeof fetch

  constructor(_session: GitHubSession, options: GitHubClientOptions = {}) {
    this.owner = options.owner ?? 'example-owner/example-blog'.split('/')[0]
    this.repo = options.repo ?? 'example-owner/example-blog'.split('/')[1]
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis)
  }

  async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    if (!path.startsWith('/')) throw new GitHubApiError('GITHUB_PATH_INVALID', 'GitHub API path must be absolute.')
    const url = `${GITHUB_API_ORIGIN}${path}`
    const operation = `${String(init.method ?? 'GET').toUpperCase()} ${new URL(path, location.origin).pathname}`
    const headers = new Headers(init.headers)
    headers.set('X-Editor-Request', '1')
    headers.set('Accept', 'application/vnd.github+json')
    headers.set('X-GitHub-Api-Version', '2022-11-28')
    let response: Response
    try {
      response = await this.fetchImpl(url, { ...init, headers })
    } catch {
      throw new GitHubApiError('GITHUB_UNAVAILABLE', 'GitHub API is unavailable.', undefined, operation)
    }
    if (!response.ok) throw new GitHubApiError(response.status === 409 || response.status === 422 ? 'GITHUB_CONFLICT' : 'GITHUB_REQUEST_FAILED', `GitHub API request failed (${response.status}).`, response.status, operation)
    if (response.status === 204) return undefined as T
    try { return await response.json() as T } catch { throw new GitHubApiError('GITHUB_RESPONSE_INVALID', 'GitHub API response is not valid JSON.', response.status) }
  }
}
