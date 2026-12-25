import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { allowed, github, previewWriter } from './github.mjs'

const ttl = 4 * 60 * 60
const cookie = '__Host-editor'
const assets = new Map([
  ['/login/', ['index.html', 'text/html']],
  ['/login/client.js', ['client.js', 'text/javascript']],
  ['/login/style.css', ['style.css', 'text/css']],
].map(([path, [name, type]]) => [path, [readFileSync(new URL(name, import.meta.url)), type]]))

async function json(req, limit) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') return null
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) return null
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()) } catch { return null }
}

export function access(env, fetcher = fetch, now = Date.now) {
  const { VITE_EDITOR_ORIGIN: editor, AUTH_ORIGIN: auth, DEMO_URL: demo, VITE_BLOG_REPO: repo, GITHUB_OWNER_ID: owner } = env
  for (const origin of [editor, auth]) {
    if (new URL(origin).origin !== origin || !origin.startsWith('https://')) throw Error('Expected HTTPS origin')
  }
  const target = new URL(demo)
  if (target.protocol !== 'https:' || target.origin === editor || target.username || target.password || target.search ||
      auth === editor || !/^[1-9]\d*$/.test(owner) || !/^[a-zA-Z0-9-]+\/[\w-][\w.-]*$/.test(repo)) throw Error('Invalid editor configuration')
  const sessions = new Map()
  const prefix = '/repos/' + repo
  setInterval(() => {
    for (const [key, item] of sessions) if (item.until <= now()) sessions.delete(key)
  }, 60000).unref()

  return async (req, res) => {
    const { url, method, headers } = req
    const id = headers.cookie?.match(/(?:^|;\s*)__Host-editor=([a-f0-9]{64})(?:;|$)/)?.[1]
    const session = sessions.get(id)
    const valid = session && session.until > now()
    const set = (value, age) => res.setHeader('Set-Cookie', cookie + '=' + value + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + age)
    const send = (status, data, type = 'application/json') => {
      res.writeHead(status, { 'Content-Type': type + '; charset=utf-8' })
      res.end(data == null ? undefined : Buffer.isBuffer(data) ? data : JSON.stringify(data))
    }
    const login = () => { res.setHeader('Location', '/login/'); send(303) }
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive')
    res.setHeader('Referrer-Policy', 'same-origin')
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups')
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
    try {
      const path = url.split('?')[0]
      if (method === 'GET' || method === 'HEAD') {
        if (path === '/session/check') return valid ? send(204) : login()
        if (path === '/login') return login()
        if (path === '/login/config') return send(200, { auth, demo, signedIn: Boolean(valid) })
        if (assets.has(path)) return send(200, ...assets.get(path))
      } else if (headers.origin !== editor) return send(403)
      if (path === '/session/logout' && method === 'POST') {
        sessions.delete(id)
        set('', 0)
        return login()
      }
      if (path === '/session/login' && method === 'POST') {
        sessions.delete(id)
        set('', 0)
        const token = (await json(req, 4096))?.token
        if (typeof token !== 'string' || !/^[\w.-]{16,1024}$/.test(token)) return send(400)
        const response = await github(fetcher, token, '/user')
        if (!response.ok) return send(response.status === 401 ? 401 : 503)
        const user = await response.json()
        if (!Number.isSafeInteger(user?.id) || user.id <= 0) return send(503)
        if (String(user.id) !== owner) return send(200, { guest: true })
        const key = randomBytes(32).toString('hex')
        if (sessions.size >= 64) sessions.delete(sessions.keys().next().value)
        sessions.set(key, { token, write: previewWriter(), until: now() + ttl * 1000 })
        set(key, ttl)
        return send(200, { owner: true })
      }
      if (!url.startsWith('/api/github/')) return send(404)
      if (!valid) return send(401)
      const endpoint = url.slice('/api/github'.length)
      if (!endpoint.startsWith(prefix)) return send(403)
      const data = method === 'GET' ? undefined : await json(req, 32 * 1024 * 1024)
      if (!allowed(method, endpoint.slice(prefix.length), data)) return send(403)
      const request = (path, verb, payload) => github(fetcher, session.token, prefix + path, verb, payload)
      const response = await session.write(request, endpoint.slice(prefix.length), method, data)
      if (response.status === 401) sessions.delete(id)
      if (!response.ok || response.status === 204) return send(response.status)
      return send(200, await response.json())
    } catch { return send(503) }
  }
}
