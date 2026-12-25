import type { GitHubSession } from '../auth/session'
import {
  GitDataClient,
  type ContentGitDataClientApi,
  type ContentTreeEntry,
  type ContentTreePath,
  isContentTreePath,
} from '../github/git-data-client'
import { GitHubApiError, GitHubClient, type GitHubClientOptions, type GitHubRequestClient } from '../github/github-client'

export type BlogContentPath = ContentTreePath
/** Listable prefixes intentionally exclude the exact music manifest path. */
export type BlogListPrefix = 'src/content/posts/' | 'src/content/moments/' | 'src/content/tags/'

export type CommitChange =
  | { kind: 'write'; path: BlogContentPath; content: string }
  | { kind: 'delete'; path: BlogContentPath }

export interface BlogRepositoryReader {
  getBranchHead(): Promise<string>
  listPaths(prefix: BlogListPrefix, ref: string): Promise<readonly BlogContentPath[]>
  readText(path: BlogContentPath, ref: string): Promise<string>
}

export interface BlogRepositoryWriter {
  readonly reader: BlogRepositoryReader
  commitChanges(input: {
    expectedParent: string
    message: string
    changes: readonly CommitChange[]
  }): Promise<{ commit: string }>
}

export class BlogRepositoryError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'BlogRepositoryError'
    this.code = code
  }
}

export interface BlogRepositoryClientOptions extends GitHubClientOptions {}

type ContentsEntry = { type?: string; path?: string }

const repoPrefix = '/repos/{owner}/{repo}'
const postDomains = ['academic', 'engineering', 'life', 'games'] as const

function replaceRepo(path: string, owner: string, repo: string): string {
  return path.replace('{owner}', encodeURIComponent(owner)).replace('{repo}', encodeURIComponent(repo))
}

function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/')
}

function assertContentPath(path: string): asserts path is BlogContentPath {
  if (!isContentTreePath(path)) {
    throw new BlogRepositoryError('BLOG_CONTENT_PATH_INVALID', `Blog content path is not allowlisted: ${path}`)
  }
}

function decodeContent(response: { content?: string; encoding?: string }): string {
  if (response.encoding !== 'base64' || typeof response.content !== 'string') {
    throw new BlogRepositoryError('BLOG_CONTENT_INVALID', 'GitHub content response is invalid.')
  }
  try {
    const binary = atob(response.content.replace(/\s/g, ''))
    return new TextDecoder().decode(Uint8Array.from(binary, (character) => character.charCodeAt(0)))
  } catch {
    throw new BlogRepositoryError('BLOG_CONTENT_INVALID', 'GitHub content is not valid base64.')
  }
}

export class BlogRepositoryClient implements BlogRepositoryReader, BlogRepositoryWriter {
  readonly reader: BlogRepositoryReader = this
  private readonly github: GitHubRequestClient & { owner: string; repo: string }
  private readonly git: ContentGitDataClientApi

  constructor(session: GitHubSession, options: BlogRepositoryClientOptions = {}) {
    this.github = new GitHubClient(session, options)
    this.git = new GitDataClient(session, options)
  }

  async getBranchHead(): Promise<string> {
    return this.git.getBranchHead('editor-preview')
  }

  async listPaths(prefix: BlogListPrefix, ref: string): Promise<readonly BlogContentPath[]> {
    const directories = prefix === 'src/content/posts/'
      ? postDomains.map((domain) => `src/content/posts/${domain}`)
      : prefix === 'src/content/moments/'
        ? ['src/content/moments']
      : prefix === 'src/content/tags/'
        ? ['src/content/tags']
        : null
    if (directories === null) throw new BlogRepositoryError('BLOG_CONTENT_PREFIX_INVALID', 'Only blog post, moment, and tag directories may be listed.')

    const responses = await Promise.all(directories.map(async (directory) => {
      try {
        return await this.github.request<ContentsEntry[]>(
          replaceRepo(`${repoPrefix}/contents/${encodePath(directory)}?ref=${encodeURIComponent(ref)}`, this.github.owner, this.github.repo),
        )
      } catch (error) {
        if (error instanceof GitHubApiError && error.status === 404) return []
        throw error
      }
    }))
    const paths: BlogContentPath[] = []
    for (const response of responses) {
      if (!Array.isArray(response)) throw new BlogRepositoryError('BLOG_CONTENT_LIST_INVALID', 'GitHub directory response is invalid.')
      for (const entry of response) {
        if (entry.type === 'file' && typeof entry.path === 'string' && entry.path.startsWith(prefix) && isContentTreePath(entry.path)) paths.push(entry.path)
      }
    }
    return [...new Set(paths)].sort()
  }

  async readText(path: BlogContentPath, ref: string): Promise<string> {
    assertContentPath(path)
    const response = await this.github.request<{ content?: string; encoding?: string }>(
      replaceRepo(`${repoPrefix}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`, this.github.owner, this.github.repo),
    )
    return decodeContent(response)
  }

  async commitChanges(input: {
    expectedParent: string
    message: string
    changes: readonly CommitChange[]
  }): Promise<{ commit: string }> {
    for (const change of input.changes) assertContentPath(change.path)

    const parent = await this.git.getCommit(input.expectedParent)
    const entries: ContentTreeEntry[] = []
    for (const change of input.changes) {
      entries.push(change.kind === 'write'
        ? { path: change.path, mode: '100644', type: 'blob', sha: await this.git.createBlob(change.content) }
        : { path: change.path, mode: '100644', type: 'blob', sha: null })
    }
    const tree = await this.git.createContentTree(parent.treeSha, entries)
    const commit = await this.git.createCommit(input.message, tree, input.expectedParent)
    await this.git.updateBranchRef(input.expectedParent, commit)
    return { commit }
  }
}
