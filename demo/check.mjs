import { chromium, expect } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const root = new URL('../artifacts/editor-demo/',import.meta.url)
const output = new URL('../artifacts/demo-check/',import.meta.url)
const live = process.argv.includes('--live')
if (live && !process.env.DEMO_BASE_URL) throw new Error('Set DEMO_BASE_URL to the HTTPS demo URL for --live')
const demo = new URL(process.env.DEMO_BASE_URL || 'https://demo.test/editor-demo/')
if (demo.protocol !== 'https:' || demo.username || demo.password || demo.search || demo.hash || demo.pathname.includes(';')) {
  throw new Error('DEMO_BASE_URL must be an HTTPS demo URL without credentials, query or fragment')
}
if (demo.pathname === '/') demo.pathname = '/editor-demo/'
if (!demo.pathname.endsWith('/')) demo.pathname += '/'
const base = demo.href
const policy = `default-src 'none'; script-src ${base}assets/; style-src ${base}assets/ 'unsafe-inline'; connect-src 'none'; img-src ${base}landscape.svg blob: data:; media-src blob:; font-src ${base}assets/ data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; object-src 'none'; worker-src 'none'`

function silentMp3(name, png) {
  const frame = Buffer.alloc(417)
  frame.set([0xff, 0xfb, 0x90, 0x00])
  const parts = []
  if (png) {
    const picture = Buffer.concat([Buffer.from('\0image/png\0\x03\0'), png])
    const header = Buffer.alloc(20)
    header.write('ID3', 0)
    header[3] = 3
    const size = 10 + picture.length
    header.set([size >> 21, (size >> 14) & 127, (size >> 7) & 127, size & 127], 6)
    header.write('APIC', 10)
    header.writeUInt32BE(picture.length, 14)
    parts.push(header, picture)
  }
  return { name, mimeType: 'audio/mpeg', buffer: Buffer.concat([...parts, frame, frame, frame]) }
}

await mkdir(output,{recursive:true})
const browser = await chromium.launch({args:['--disable-gpu']})
const issues = []
try {
  const context = await browser.newContext({ viewport: {width:1280,height:860} })
  const page = await context.newPage()
  page.setDefaultTimeout(12000)
  page.on('pageerror',error => issues.push(error.message))
  page.on('console',entry => { if (entry.type()==='error') issues.push(entry.text().slice(0,150)) })
  await context.route('**/*',async route => {
    const request = route.request()
    const pathname = request.url().slice(base.length)
    if (request.method() !== 'GET' || !request.url().startsWith(base) || !/^(assets\/[\w.-]+|landscape\.svg)?$/.test(pathname)) {
      issues.push('Unexpected request ' + request.method() + ' ' + request.url().slice(0,80))
      return route.abort()
    }
    if (live) return route.continue()
    return route.fulfill({path:fileURLToPath(new URL(pathname || 'index.html',root)),headers:{'Content-Security-Policy':policy}})
  })
  async function capture(name) {
    await page.evaluate(()=>document.fonts.ready)
    await page.screenshot({path:fileURLToPath(new URL(name+'.png',output))})
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize().width)
  }
  await page.goto(base)
  await page.locator('.hero').waitFor()
  await capture('home')
  await page.locator('a[href="#posts/lake"]').first().click()
  await expect(page.locator('.preview img')).toHaveCount(1)
  await capture('edit')
  await page.getByRole('textbox',{name:'正文',exact:true}).fill('新的草稿 **本机**\n\n$E=mc^2$')
  await expect(page.locator('.preview .katex')).toHaveCount(1)
  await expect(page.locator('.top .muted')).toHaveText('已保存到本机')
  await page.reload()
  await expect(page.locator('textarea')).toHaveValue(/新的草稿/)
  await page.goto(base+'#blog/post/lake')
  await expect(page.locator('.gb-detail')).toContainText('列车驶出')
  await page.goto(base+'#posts/lake')
  await page.getByText('发布到示例博客',{exact:true}).click()
  await expect(page.locator('.gb-detail')).toContainText('新的草稿')
  await page.goto(base+'#blog')
  await page.locator('.gb-landscape').waitFor()
  await capture('blog')
  await page.setViewportSize({width:390,height:844})
  for (const hash of ['home','posts/lake','blog','blog/archive','moments/dusk','music','media','tags','settings']) {
    await page.goto(base + '#' + hash)
    await page.waitForFunction(route=>location.hash==='#'+route,hash)
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
    await capture('phone-'+hash.replace('/','-'))
  }
  await page.goto(base+'#moments/dusk')
  await page.getByText('选择图片',{exact:true}).click()
  const dialog = page.getByRole('dialog')
  const pixels = Buffer.from(await page.evaluate(()=>document.createElement('canvas').toDataURL().split(',')[1]),'base64')
  await dialog.locator('input[type=file]').first().setInputFiles({name:'local.png',mimeType:'image/png',buffer:pixels})
  await expect(dialog.locator('.lib-message')).toContainText('已导入')
  await dialog.getByRole('button',{name:/选择「local/}).click()
  await expect(page.locator('.extras img')).toHaveCount(2)
  await expect(page.locator('.top .muted')).toHaveText('已保存到本机')
  await page.reload()
  await expect(page.locator('.extras img')).toHaveCount(2)
  await page.getByText('发布到示例博客',{exact:true}).click()
  await expect(page.locator('.gb-detail img')).toHaveCount(2)
  const stale = await context.newPage()
  await stale.goto(base+'#music')
  await stale.locator('.lib-empty').waitFor()
  await page.bringToFront()
  await page.goto(base+'#music')
  await page.locator('.lib-drop input[type=file]').setInputFiles([
    silentMp3('sample.mp3', pixels),
    silentMp3('sample.mp3', pixels.subarray(0, 8)),
    silentMp3('plain.mp3'),
    {name:'plain.lrc',mimeType:'text/plain',buffer:Buffer.from('[00:00.00]Silence')},
  ])
  await expect(page.locator('.lib-message')).toContainText('已导入 3 首，已保存 1 张内嵌封面')
  await expect(page.locator('.lib-message')).toContainText('已保留歌曲')
  await page.reload()
  const tracks = page.locator('.lib-track')
  await expect(tracks).toHaveCount(3)
  await expect(tracks.first().locator('img')).toHaveAttribute('src', /^blob:/)
  await expect(tracks.first().locator('img')).toHaveJSProperty('naturalWidth', 300)
  await expect(tracks.nth(1).locator('.lib-record')).toHaveCount(1)
  await expect(tracks.last()).toContainText('有歌词')
  await expect(tracks.last().locator('.lib-record')).toHaveCount(1)
  await page.goto(base+'#media')
  await page.getByRole('button',{name:'编辑「sample - 封面.png」'}).click()
  await expect(dialog.locator('.lib-note')).toContainText('歌曲《sample》')
  await expect(dialog.getByRole('button',{name:'删除',exact:true})).toBeDisabled()
  await dialog.getByRole('button',{name:'关闭'}).click()

  await stale.locator('.lib-drop input[type=file]').setInputFiles(silentMp3('rollback.mp3', pixels))
  await expect(stale.locator('.lib-message')).toContainText('已撤销')
  await stale.goto(base+'#media')
  await expect(stale.locator('.lib-image')).toHaveCount(2)
  await stale.goto(base+'#music')
  await expect(stale.locator('.lib-tracks .lib-empty')).toBeVisible()
  await stale.close()
  await page.reload()
  await expect(page.locator('.lib-image')).toHaveCount(3)
  await page.goto(base+'#blog/tags')
  await page.locator('a[href^="#blog/tag/"]').first().click()
  expect(page.url()).toMatch(/#blog\/tag\/\d+$/)
  const second = await context.newPage()
  await second.goto(base+'#blog/post/lake')
  await expect(second.locator('.gb-detail')).toContainText('新的草稿')
  await page.goto(base+'#settings')
  page.once('dialog',dialog=>dialog.accept())
  await page.getByText('恢复初始示例',{exact:true}).click()
  await page.locator('.hero').waitFor()
  await expect(second.locator('.gb-detail')).toContainText('列车驶出')
  await page.goto(base+'#blog/post/lake')
  await expect(page.locator('.gb-detail')).toContainText('列车驶出')
  expect(issues).toEqual([])
  console.log('PASS: responsive layout, local draft and publish, gallery persistence, MP3 artwork and rollback, reset, no unexpected requests')
} finally {
  if (issues.length) console.log(issues)
  await browser.close()
}
