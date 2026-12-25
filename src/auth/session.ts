// Authentication stays in a server-side session, carried by an HttpOnly cookie.
export const githubSession = { backendName: 'github' } as const
export type GitHubSession = typeof githubSession
