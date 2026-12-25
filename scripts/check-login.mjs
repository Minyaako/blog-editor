import { chromium, expect } from '@playwright/test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { access } from '../server/access.mjs'

const editor = 'https://editor.example.invalid'
const auth = 'https://auth.example.invalid'
const demo = 'https://demo.example.invalid/editor-demo/#home'
let user = 12
const server = createServer(access({
  VITE_EDITOR_ORIGIN: editor, AUTH_ORIGIN: auth, DEMO_URL: demo,
  VITE_BLOG_REPO: 'owner/site', GITHUB_OWNER_ID: '42',
}, async () => Response.json({ id: user })))
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const browser = await chromium.launch({ channel: process.env.CI ? undefined : 'chrome' })
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  await page.context().route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin === auth) {
      return route.fulfill({ contentType: 'text/html', body: `<script>
        opener.postMessage("authorizing:github", "${editor}")
        window.onmessage = () => opener.postMessage('authorization:github:success:{"token":"fake-test-session-only"}', "${editor}")
      </script>` })
    }
    if (url.origin === new URL(demo).origin || (url.origin === editor && url.pathname === '/')) {
      return route.fulfill({ contentType: 'text/html', body: 'ok' })
    }
    if (url.origin !== editor) return route.abort()
    const response = await route.fetch({
      url: 'http://127.0.0.1:' + server.address().port + url.pathname,
      headers: await request.allHeaders(), maxRedirects: 0,
    })
    return route.fulfill({ response })
  })
  for (user of [12, 42]) {
    await page.goto(editor + '/login/')
    await expect(page.locator('#signin')).toBeEnabled()
    await page.screenshot({ path: 'artifacts/login.png' })
    await page.locator('#signin').click()
    await page.waitForURL(user === 42 ? editor + '/' : demo, { timeout: 6000 })
    if (user === 42) {
      expect(await page.evaluate(() => localStorage.length)).toBe(0)
      expect(await page.evaluate(() => document.cookie)).toBe('')
    }
  }
  await page.goto(editor + '/login/')
  const logout = page.waitForResponse(editor + '/session/logout', { timeout: 8000 })
  await page.locator('form button').click({ noWaitAfter: true, timeout: 5000 })
  expect((await logout).status()).toBe(303)
  await page.goto(editor + '/login/')
  await expect(page.locator('#signin')).toBeEnabled()
  await expect(page.locator('form')).toBeHidden()
  console.log('PASS owner, guest and logout')
} finally {
  await browser.close()
  server.close()
}
