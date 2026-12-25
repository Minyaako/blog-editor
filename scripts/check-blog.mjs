import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { createServer } from 'vite'

if (!process.argv[2]) throw Error('Usage: pnpm check:blog ../blog-style')
const blog = resolve(process.argv[2])
const read = file => readFileSync(resolve(blog, file), 'utf8')
const files = (dir, suffix) => readdirSync(resolve(blog, dir), { recursive: true })
  .filter(file => file.endsWith(suffix)).map(file => dir + '/' + file.replaceAll('\\', '/'))

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' })
try {
  const load = name => vite.ssrLoadModule('/src/' + name + '.ts')
  const { validateEditorDocument } = await load('pages/articles/editor/editor-validation')
  const { parseFrontmatterDocument } = await load('content/frontmatter')
  const { parseMomentDocument } = await load('contracts/moment')
  const { parseMusicLibrary } = await load('contracts/music-library')
  const library = parseMusicLibrary(JSON.parse(read('src/content/music/library.json')))
  const tracks = new Set(library.tracks.map(t => t.id))
  const tags = new Set(files('src/content/tags', '.json').map(file => JSON.parse(read(file)).id))
  const media = new Set([...JSON.parse(read('media/media.lock.json')).assets, ...JSON.parse(read('media/samples.json'))].map(a => a.id))
  for (const path of files('src/content/posts', '.mdx')) {
    const { data, body } = parseFrontmatterDocument(read(path))
    const result = validateEditorDocument({ frontmatter: data, path, body, collection: 'posts_' + data.domain }, tags, media)
    if (!result.ok) throw Error(path + ' ' + JSON.stringify(result.issues))
    console.log('OK', path)
  }
  for (const path of files('src/content/moments', '.mdx')) {
    const m = parseMomentDocument(path, read(path))
    if (m.tags.some(id => !tags.has(id)) || m.images?.some(i => !media.has(i.media)) || (m.track && !tracks.has(m.track))) throw Error('Unresolved reference in ' + path)
    console.log('OK', path)
  }
} finally { await vite.close() }
