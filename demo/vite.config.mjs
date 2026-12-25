import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const icons = createRequire(import.meta.url)('@iconify-json/lucide/icons.json').icons
const names = ['layout-dashboard','file-pen-line','message-square-text','tags','images','music','settings','arrow-up-right','arrow-right','plus','chevron-right','pen-line','file-text','book-open','arrow-left','image','feather']
const selected = Object.fromEntries(names.map(name => [name,icons[name].body]))

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: '/editor-demo/',
  plugins: [{
    name: 'demo-icons',
    resolveId(id) { if (id === 'virtual:demo-icons') return '\0demo-icons' },
    load(id) { if (id === '\0demo-icons') return 'export const icons = ' + JSON.stringify(selected) },
  }],
  build: { outDir: '../artifacts/editor-demo', emptyOutDir: true, target: 'es2022' },
})
