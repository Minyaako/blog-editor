import { githubSession as session, type GitHubSession } from './session'
import { GitDataClient } from '../github/git-data-client'

export type AdminSessionState =
  | { kind: 'anonymous' }
  | { kind: 'expired'; message: string }
  | { kind: 'readonly'; session: GitHubSession; role: string }
  | { kind: 'writable'; session: GitHubSession; role: string }

export async function requireAdminSession(): Promise<AdminSessionState> {
  try {
    const permission = await new GitDataClient(session).checkWritePermission()
    return permission.canWrite
      ? { kind: 'writable', session, role: permission.role }
      : { kind: 'readonly', session, role: permission.role }
  } catch {
    return { kind: 'expired', message: '无法验证 GitHub 写入权限，请重新登录。' }
  }
}
