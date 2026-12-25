import { GitHubApiError, type GitHubClientOptions, GitHubClient } from './github-client'
import type { GitHubSession } from '../auth/session'

export type AllowedReadPath = 'media/media.yaml' | 'media/media.lock.json'
export type AllowedTreePath = AllowedReadPath | `media/assets/${string}.webp`
export type MomentContentPath = `src/content/moments/${string}.mdx`
export type MusicLibraryContentPath = 'src/content/music/library.json'
export type ContentTreePath =
  | `src/content/posts/${'academic' | 'engineering' | 'life' | 'games'}/${string}.mdx`
  | MomentContentPath
  | `src/content/tags/${string}.json`
  | MusicLibraryContentPath

export interface TreeEntry {
  path: AllowedTreePath
  mode: '100644'
  type: 'blob'
  sha: string
}

export interface ContentTreeEntry {
  path: ContentTreePath
  mode: '100644'
  type: 'blob'
  sha: string | null
}
export class BranchMovedError extends Error {
  readonly code = 'BRANCH_MOVED'
  constructor(message = 'editor-preview moved; refresh and prepare again.') {
    super(message)
    this.name = 'BranchMovedError'
  }
}

export class GitDataError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'GitDataError'
    this.code = code
  }
}

export interface GitWritePermission {
  canWrite: boolean
  role: string
}

export class GitWritePermissionError extends Error {
  readonly code = 'GITHUB_WRITE_PERMISSION_CHECK_FAILED'
  readonly status?: number

  constructor(message = 'Unable to verify GitHub repository write permission.', status?: number) {
    super(message)
    this.name = 'GitWritePermissionError'
    this.status = status
  }
}

export interface GitDataClientOptions extends GitHubClientOptions {}

export interface GitDataClientApi {
  checkWritePermission(): Promise<GitWritePermission>
  getBranchHead(branch: 'editor-preview'): Promise<string>
  getCommit(commit: string): Promise<{ treeSha: string }>
  readText(path: AllowedReadPath, ref: string): Promise<string>
  createBlob(content: Blob | string): Promise<string>
  createTree(baseTree: string, entries: readonly TreeEntry[]): Promise<string>
  createCommit(message: string, tree: string, parent: string): Promise<string>
  updateBranchRef(expectedParent: string, commit: string): Promise<void>
}

export interface ContentGitDataClientApi {
  getBranchHead(branch: 'editor-preview'): Promise<string>
  getCommit(commit: string): Promise<{ treeSha: string }>
  createBlob(content: string): Promise<string>
  createContentTree(baseTree: string, entries: readonly ContentTreeEntry[]): Promise<string>
  createCommit(message: string, tree: string, parent: string): Promise<string>
  updateBranchRef(expectedParent: string, commit: string): Promise<void>
}

const branchRef = '/repos/{owner}/{repo}/git/ref/heads/editor-preview'
const branchRefs = '/repos/{owner}/{repo}/git/refs/heads/editor-preview'
const repoPrefix = '/repos/{owner}/{repo}'
const replaceRepo = (path: string, owner: string, repo: string) => path.replace('{owner}', encodeURIComponent(owner)).replace('{repo}', encodeURIComponent(repo))
const allowedAsset = /^media\/assets\/[a-z0-9][a-z0-9._-]*\.webp$/
const allowedPostContent = /^src\/content\/posts\/(?:academic|engineering|life|games)\/[^/\\]+\.mdx$/
const allowedMomentContent = /^src\/content\/moments\/\d{8}-\d{6}-[a-f0-9]{8}\.mdx$/
const allowedTagContent = /^src\/content\/tags\/[^/\\]+\.json$/
const allowedMusicLibrary = 'src/content/music/library.json'

export function isContentTreePath(path: string): path is ContentTreePath {
  return allowedPostContent.test(path) || allowedMomentContent.test(path) || allowedTagContent.test(path) || path === allowedMusicLibrary
}

function ensureSha(value: unknown, code: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new GitDataError(code, 'GitHub returned an empty SHA.')
  return value
}

function base64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunk) binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + chunk, bytes.length)))
  return btoa(binary)
}

export class GitDataClient implements GitDataClientApi {
  private readonly github: GitHubClient
  constructor(session: GitHubSession, options: GitDataClientOptions = {}) {
    this.github = new GitHubClient(session, options)
  }

  async checkWritePermission(): Promise<GitWritePermission> {
    try {
      const response = await this.github.request<{
        permissions?: { push?: boolean }
        role_name?: string
      }>(replaceRepo(repoPrefix, this.github.owner, this.github.repo))
      const role = typeof response.role_name === 'string' && response.role_name.trim() !== ''
        ? response.role_name.trim().toLowerCase()
        : 'unknown'
      return { canWrite: response.permissions?.push === true || ['admin', 'maintain', 'write', 'push'].includes(role), role }
    } catch (error) {
      if (error instanceof GitHubApiError) throw new GitWritePermissionError(undefined, error.status)
      throw new GitWritePermissionError()
    }
  }

  async getBranchHead(branch: 'editor-preview'): Promise<string> {
    const response = await this.github.request<{ object?: { sha?: string } }>(replaceRepo(branchRef, this.github.owner, this.github.repo), { cache: 'no-store' })
    return ensureSha(response.object?.sha, 'GITHUB_REF_INVALID')
  }

  async getCommit(commit: string): Promise<{ treeSha: string }> {
    const response = await this.github.request<{ tree?: { sha?: string } }>(replaceRepo(`${repoPrefix}/git/commits/${encodeURIComponent(commit)}`, this.github.owner, this.github.repo))
    return { treeSha: ensureSha(response.tree?.sha, 'GITHUB_COMMIT_INVALID') }
  }

  async readText(path: AllowedReadPath, ref: string): Promise<string> {
    if (path !== 'media/media.yaml' && path !== 'media/media.lock.json') throw new GitDataError('GITHUB_READ_PATH_INVALID', 'Only media registry files may be read.')
    const response = await this.github.request<{ content?: string; encoding?: string }>(replaceRepo(`${repoPrefix}/contents/${path}?ref=${encodeURIComponent(ref)}`, this.github.owner, this.github.repo))
    if (response.encoding !== 'base64' || typeof response.content !== 'string') throw new GitDataError('GITHUB_CONTENT_INVALID', 'GitHub content response is invalid.')
    try {
      const binary = atob(response.content.replace(/\s/g, ''))
      return new TextDecoder().decode(Uint8Array.from(binary, (character) => character.charCodeAt(0)))
    } catch { throw new GitDataError('GITHUB_CONTENT_INVALID', 'GitHub content is not valid base64.') }
  }

  async createBlob(content: Blob | string): Promise<string> {
    const body: { content: string; encoding: 'base64' | 'utf-8' } = typeof content === 'string'
      ? { content, encoding: 'utf-8' }
      : { content: base64(new Uint8Array(await content.arrayBuffer())), encoding: 'base64' }
    const response = await this.github.request<{ sha?: string }>(replaceRepo(`${repoPrefix}/git/blobs`, this.github.owner, this.github.repo), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    return ensureSha(response.sha, 'GITHUB_BLOB_INVALID')
  }

  async createTree(baseTree: string, entries: readonly TreeEntry[]): Promise<string> {
    for (const entry of entries) {
      if (entry.path !== 'media/media.yaml' && entry.path !== 'media/media.lock.json' && !allowedAsset.test(entry.path)) throw new GitDataError('GITHUB_TREE_PATH_INVALID', `Tree path is not allowlisted: ${entry.path}`)
      if (entry.mode !== '100644' || entry.type !== 'blob' || typeof entry.sha !== 'string' || entry.sha.trim() === '') throw new GitDataError('GITHUB_TREE_ENTRY_INVALID', 'Tree entry must be a regular blob.')
    }
    const response = await this.github.request<{ sha?: string }>(replaceRepo(`${repoPrefix}/git/trees`, this.github.owner, this.github.repo), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ base_tree: baseTree, tree: entries }) })
    return ensureSha(response.sha, 'GITHUB_TREE_INVALID')
  }

  async createContentTree(baseTree: string, entries: readonly ContentTreeEntry[]): Promise<string> {
    for (const entry of entries) {
      if (!isContentTreePath(entry.path)) throw new GitDataError('GITHUB_CONTENT_TREE_PATH_INVALID', `Content tree path is not allowlisted: ${entry.path}`)
      if (entry.mode !== '100644' || entry.type !== 'blob' || (entry.sha !== null && (typeof entry.sha !== 'string' || entry.sha.trim() === ''))) {
        throw new GitDataError('GITHUB_CONTENT_TREE_ENTRY_INVALID', 'Content tree entry must be a regular blob or deletion.')
      }
    }
    const response = await this.github.request<{ sha?: string }>(replaceRepo(`${repoPrefix}/git/trees`, this.github.owner, this.github.repo), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ base_tree: baseTree, tree: entries }) })
    return ensureSha(response.sha, 'GITHUB_TREE_INVALID')
  }

  async createCommit(message: string, tree: string, parent: string): Promise<string> {
    const response = await this.github.request<{ sha?: string }>(replaceRepo(`${repoPrefix}/git/commits`, this.github.owner, this.github.repo), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message, tree, parents: [parent] }) })
    return ensureSha(response.sha, 'GITHUB_COMMIT_INVALID')
  }

  async updateBranchRef(expectedParent: string, commit: string): Promise<void> {
    const current = await this.getBranchHead('editor-preview')
    if (current !== expectedParent) throw new BranchMovedError()
    try {
      await this.github.request(replaceRepo(branchRefs, this.github.owner, this.github.repo), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sha: commit, force: false }) })
    } catch (error) {
      if (error instanceof GitHubApiError && (error.status === 409 || error.status === 422 || error.code === 'GITHUB_CONFLICT')) throw new BranchMovedError()
      throw error
    }
  }
}
