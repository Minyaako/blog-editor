const read = /^(?:|\/git\/ref\/heads\/editor-preview|\/git\/commits\/[a-f0-9]{40}|\/compare\/main\.\.\.editor-preview|\/actions\/workflows\/pages-preview\.yml\/runs\?branch=editor-preview&per_page=1|\/contents\/(?:media\/media\.(?:yaml|lock\.json)|src\/content\/(?:posts|tags|moments|music)(?:\/[^?\\#]+)?)\?ref=(?:editor-preview|[a-f0-9]{40}))$/
const file = /^(?:media\/(?:media\.yaml|media\.lock\.json|assets\/[\w.-]+\.webp)|src\/content\/(?:posts\/(?:academic|engineering|life|games)\/[^/\\]+\.mdx|moments\/[\da-f-]+\.mdx|tags\/[^/\\]+\.json|music\/library\.json))$/
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value)

export function allowed(method, path, data) {
  if (method === 'GET') return read.test(path) && !/%(?:2f|5c|2e|25)|\/\.{1,2}(?:\/|\?|$)/i.test(path)
  if (!data || typeof data !== 'object') return false
  if (method === 'PATCH') return path === '/git/refs/heads/editor-preview' && data.force === false && sha(data.sha)
  if (method !== 'POST') return false
  switch (path) {
    case '/git/blobs': return typeof data.content === 'string' && ['base64', 'utf-8'].includes(data.encoding)
    case '/git/commits': return sha(data.tree) && Array.isArray(data.parents) && data.parents.length === 1 && sha(data.parents[0])
    case '/git/trees': return sha(data.base_tree) && Array.isArray(data.tree) && data.tree.every(entry =>
      entry && entry.type === 'blob' && entry.mode === '100644' && typeof entry.path === 'string' &&
      file.test(entry.path) && (entry.sha === null || sha(entry.sha)) && !('content' in entry))
    default: return false
  }
}

export function github(fetcher, token, path, method = 'GET', data) {
  return fetcher('https://api.github.com' + path, {
    method, redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: {
      Authorization: 'Bearer ' + token, 'User-Agent': 'blog-style-editor',
      Accept: 'application/vnd.github+json', 'Content-Type': 'application/json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  })
}

// Each successful tree or commit may only advance the preview head it was based on.
export function previewWriter() {
  const trees = new Map()
  const commits = new Map()
  function remember(map, key, value) {
    if (!sha(key)) throw Error('Missing Git object')
    if (map.size >= 128) map.delete(map.keys().next().value)
    map.set(key, value)
  }
  return async (request, path, method, data) => {
    if (method === 'GET' || path === '/git/blobs') return request(path, method, data)
    const conflict = () => new Response(null, { status: 409 })
    const ref = await request('/git/ref/heads/editor-preview')
    if (!ref.ok) return ref
    const head = (await ref.json()).object?.sha
    if (!sha(head)) return conflict()
    if (method === 'PATCH') {
      if (commits.get(data.sha) !== head) return conflict()
      return request(path, method, { sha: data.sha, force: false })
    }
    if (path === '/git/trees') {
      const parent = await request('/git/commits/' + head)
      if (!parent.ok) return parent
      if ((await parent.json()).tree?.sha !== data.base_tree) return conflict()
    } else if (trees.get(data.tree) !== head || data.parents[0] !== head) return conflict()
    const response = await request(path, method, path === '/git/commits'
      ? { tree: data.tree, message: data.message, parents: [head] }
      : { base_tree: data.base_tree, tree: data.tree.map(({ path, mode, type, sha }) => ({ path, mode, type, sha })) })
    if (response.ok) remember(path === '/git/trees' ? trees : commits, (await response.clone().json()).sha, head)
    return response
  }
}
