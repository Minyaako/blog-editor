import { BRIDGE_UPLOAD_ORIGIN } from './hosted-bridge-contract'

export interface UploadServiceSession {
  check(): Promise<{ authenticated: boolean }>
  requireCsrf(): Promise<string>
  invalidate(): void
  openAuthorization(): Window | null
}

export interface UploadServiceSessionOptions {
  readonly fetch?: typeof fetch
  readonly openPopup?: (url: string) => Window | null
  /** Test-only transport seam. Production builds always use the fixed upload origin. */
  readonly uploadOrigin?: string
}

export class UploadServiceSessionError extends Error {
  readonly code: string
  readonly status?: number

  constructor(code: string, message: string, status?: number) {
    super(message)
    this.name = 'UploadServiceSessionError'
    this.code = code
    this.status = status
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function resolvedUploadOrigin(testOrigin?: string): string {
  return import.meta.env.MODE === 'test' && testOrigin !== undefined
    ? new URL(testOrigin).origin
    : BRIDGE_UPLOAD_ORIGIN
}

function defaultOpenPopup(url: string): Window | null {
  if (typeof window === 'undefined') return null
  return window.open(url, 'minyako-media-auth', 'popup,width=520,height=720')
}

export class UploadServiceSessionClient implements UploadServiceSession {
  readonly #fetch: typeof fetch
  readonly #openPopup: (url: string) => Window | null
  readonly #uploadOrigin: string
  #csrfToken: string | null = null
  #revision = 0
  #inFlight: { revision: number; promise: Promise<{ authenticated: boolean }> } | null = null

  constructor(options: UploadServiceSessionOptions = {}) {
    this.#fetch = options.fetch ?? globalThis.fetch.bind(globalThis)
    this.#openPopup = options.openPopup ?? defaultOpenPopup
    this.#uploadOrigin = resolvedUploadOrigin(options.uploadOrigin)
  }

  async check(): Promise<{ authenticated: boolean }> {
    if (this.#csrfToken !== null) return { authenticated: true }

    const revision = this.#revision
    if (this.#inFlight?.revision === revision) return this.#inFlight.promise

    const promise = this.#checkRemote(revision)
    this.#inFlight = { revision, promise }
    try {
      return await promise
    } finally {
      if (this.#inFlight?.promise === promise) this.#inFlight = null
    }
  }

  async requireCsrf(): Promise<string> {
    if (this.#csrfToken !== null) return this.#csrfToken
    const result = await this.check()
    if (!result.authenticated || this.#csrfToken === null) {
      throw new UploadServiceSessionError('UPLOAD_SESSION_UNAUTHORIZED', 'Upload service authorization is required.', 401)
    }
    return this.#csrfToken
  }

  invalidate(): void {
    this.#revision += 1
    this.#csrfToken = null
  }

  openAuthorization(): Window | null {
    return this.#openPopup(new URL('/auth/github/start', this.#uploadOrigin).toString())
  }

  async #checkRemote(revision: number): Promise<{ authenticated: boolean }> {
    let response: Response
    try {
      response = await this.#fetch(new URL('/v1/me', this.#uploadOrigin).toString(), {
        credentials: 'include',
        headers: { Accept: 'application/json' },
        redirect: 'error',
      })
    } catch {
      throw new UploadServiceSessionError('UPLOAD_SESSION_UNAVAILABLE', 'Upload service is unavailable.')
    }

    if (response.redirected) {
      throw new UploadServiceSessionError('UPLOAD_SESSION_FAILED', 'Upload service session redirected unexpectedly.', response.status)
    }
    if (response.status === 401 || response.status === 403) {
      if (this.#revision === revision) this.#csrfToken = null
      return { authenticated: false }
    }
    if (!response.ok) {
      throw new UploadServiceSessionError('UPLOAD_SESSION_FAILED', 'Upload service session could not be verified.', response.status)
    }

    let body: unknown
    try {
      body = await response.json()
    } catch {
      throw new UploadServiceSessionError('UPLOAD_SESSION_INVALID', 'Upload service session response is invalid.')
    }
    if (
      !isRecord(body)
      || !Array.isArray(body.namespaces)
      || !body.namespaces.includes('blog')
      || typeof body.csrfToken !== 'string'
      || body.csrfToken.trim() === ''
    ) {
      throw new UploadServiceSessionError('UPLOAD_SESSION_INVALID', 'Upload service session response is invalid.')
    }

    if (this.#revision !== revision) return { authenticated: false }
    this.#csrfToken = body.csrfToken
    return { authenticated: true }
  }
}
