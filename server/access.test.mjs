import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { access } from './access.mjs'
import { allowed, previewWriter } from './github.mjs'

const env = {
  VITE_EDITOR_ORIGIN: 'https://editor.example.invalid', VITE_BLOG_REPO: 'author/blog',
  GITHUB_OWNER_ID: '33', AUTH_ORIGIN: 'https://auth.example.invalid',
  DEMO_URL: 'https://demo.example.invalid/editor-demo/#home',
}
const sha = 'a'.repeat(40)
test('only preview writes and known reads pass', () => {
  for (const path of ['/contents/media/media.yaml', '/contents/src/content/posts/life', '/contents/src/content/music/library.json']) {
    assert.ok(allowed('GET', path + '?ref=' + sha))
  }
  assert.ok(allowed('POST', '/git/trees', { base_tree: sha, tree: [{ path: 'src/content/posts/games/post.mdx', mode: '100644', type: 'blob', sha }] }))
  assert.ok(!allowed('POST', '/git/trees', { base_tree: sha, tree: [{ path: '.github/workflows/bad.yml', mode: '100644', type: 'blob', sha }] }))
  assert.ok(allowed('PATCH', '/git/refs/heads/editor-preview', { sha, force: false }))
  assert.ok(!allowed('PATCH', '/git/refs/heads/editor-preview', { sha, force: true }))
  assert.ok(!allowed('PATCH', '/git/refs/heads/main', { sha, force: false }))
  assert.ok(!allowed('GET', '/contents/src/content/posts/%2e%2e/foo?ref=' + sha))
})
test('owner session, guest separation, failure, expiry and logout', async t => {
  let clock = 0, user = 33, calls = 0
  const token = 'fixture'.repeat(4)
  const server = createServer(access(env, async (url, init) => {
    calls++
    assert.equal(init.headers.Authorization, 'Bearer ' + token)
    if (url === 'https://api.github.com/user') {
      if (user === null) throw Error()
      return Response.json({ id: user })
    }
    assert.equal(url, 'https://api.github.com/repos/author/blog')
    return Response.json({ permissions: { push: true } })
  }, () => clock))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port
  const api = '/api/github/repos/author/blog'
  let cookie = ''
  const request = (path, method = 'GET', origin = env.VITE_EDITOR_ORIGIN) => fetch(base + path, {
    method, redirect: 'manual', headers: { cookie, origin, 'Content-Type': 'application/json' },
    body: method === 'POST' ? JSON.stringify({ token }) : undefined,
  })
  assert.equal((await request('/session/check')).status, 303)
  assert.equal((await request(api)).status, 401)
  assert.equal((await request('/session/login', 'POST', env.AUTH_ORIGIN)).status, 403)
  assert.equal(calls, 0)
  const signIn = async () => {
    const response = await request('/session/login', 'POST')
    assert.deepEqual(await response.json(), { owner: true })
    const header = response.headers.get('set-cookie')
    assert.match(header, /Secure; HttpOnly; SameSite=Lax/)
    cookie = header.split(';')[0]
    assert.ok(!cookie.includes(token))
  }
  await signIn()
  assert.equal((await request('/session/check')).status, 204)
  assert.equal((await request(api)).status, 200)
  assert.equal((await request(api + '-private')).status, 403)
  assert.equal((await request(api + '/git/blobs', 'POST', env.AUTH_ORIGIN)).status, 403)
  user = 44
  assert.deepEqual(await (await request('/session/login', 'POST')).json(), { guest: true })
  assert.equal((await request(api)).status, 401)
  user = null
  assert.equal((await request('/session/login', 'POST')).status, 503)
  user = 33
  await signIn()
  clock += 14400000
  assert.equal((await request(api)).status, 401)
  await signIn()
  assert.equal((await request('/session/logout', 'POST')).status, 303)
  assert.equal((await request(api)).status, 401)
})
test('preview writes require a matching parent, tree and commit in this session', async () => {
  let head = sha
  const base = 'b'.repeat(40), tree = 'c'.repeat(40), commit = 'd'.repeat(40)
  const request = async path => Response.json({
    object: { sha: head }, tree: { sha: base }, sha: path === '/git/trees' ? tree : commit,
  })
  const write = previewWriter()
  const patch = () => write(request, '/git/refs/heads/editor-preview', 'PATCH', { sha: commit, force: false })
  const create = () => write(request, '/git/commits', 'POST', { parents: [head], tree })
  assert.equal((await patch()).status, 409)
  assert.equal((await create()).status, 409)
  assert.equal((await write(request, '/git/trees', 'POST', { base_tree: sha, tree: [] })).status, 409)
  assert.equal((await write(request, '/git/trees', 'POST', { base_tree: base, tree: [] })).status, 200)
  assert.equal((await create()).status, 200)
  assert.equal((await patch()).status, 200)
  head = 'e'.repeat(40)
  assert.equal((await patch()).status, 409)
})
