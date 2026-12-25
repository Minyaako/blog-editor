import { defineConfig, loadEnv } from 'vite'

const entries = ['', 'articles/', 'articles/editor/', 'moments/', 'moments/editor/', 'music/', 'tags/', 'media/', 'settings/', 'health/']
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  const repo = env.VITE_BLOG_REPO || 'example-owner/example-blog'
  if (!/^[a-zA-Z0-9-]+\/[\w-][\w.-]*$/.test(repo)) throw Error('Invalid VITE_BLOG_REPO')
  const settings = new Map([['example-owner/example-blog', repo]])
  for (const name of ['editor', 'media', 'upload', 'preview']) {
    const key = 'VITE_' + name.toUpperCase() + '_ORIGIN'
    const fallback = 'https://' + name + '.example.invalid'
    const value = env[key] || fallback
    if (new URL(value).origin !== value || !/^https:\/\/[a-z0-9.-]+(:\d+)?$/.test(value)) throw Error('Invalid ' + key)
    settings.set(fallback, value)
  }
  // Keep the standalone demo and checked-in fixtures independent of deployment settings.
  return {
    envPrefix: 'VITE_PUBLIC_',
    define: { __HAS_PREVIEW_DEPLOYMENT__: env.VITE_PREVIEW_DEPLOYED === 'true', __BLOG_AUTHOR__: JSON.stringify(env.VITE_BLOG_AUTHOR || repo.split('/')[0]) },
    plugins: [{
      name: 'blog-style-settings',
      enforce: 'pre',
      transform(code, id) {
        if (!id.includes('/src/') || !id.endsWith('.ts') || id.includes('/node_modules/')) return
        for (const [placeholder, value] of settings) code = code.replaceAll(placeholder, value)
        return code
      },
    }],
    build: { target: 'es2022', rollupOptions: { input: entries.map(path => path + 'index.html') } },
  }
})
