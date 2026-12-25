import './blog.css'

const domains = new Map([
  ['academic', '学术'],
  ['engineering', '技术'],
  ['life', '生活'],
  ['games', '游戏'],
])

const icons = {
  book: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
  academic: 'M1 9l11-5 11 5-11 5z M5 11v6q7 5 14 0v-6 M22 10v6',
  engineering: 'M7 6l-6 6 6 6 M17 6l6 6-6 6 M14 3l-4 18',
  life: 'M2 16h20 M5 20h14 M6 16a6 6 0 0 1 12 0 M12 3v3 M3 7l2 2 M21 7l-2 2',
  games: 'M8 6h8q4 0 5 5l1 6q0 5-4 2l-3-3H9l-3 3q-4 3-4-2l1-6q1-5 5-5z M6 11h4 M8 9v4 M16 12h.2 M18 10h.2',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0 M15 15l6 6',
  music: 'M9 17V6l11-3v12 M9 17a3 2.5 0 1 1-6 0 3 2.5 0 1 1 6 0 M20 15a3 2.5 0 1 1-6 0 3 2.5 0 1 1 6 0',
  back: 'M20 12H4l6-6 M4 12l6 6',
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const path = document.createElementNS(svg.namespaceURI, 'path')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  svg.classList.add('gb-icon')
  path.setAttribute('d', icons[name])
  svg.append(path)
  return svg
}

function dateOf(entry) {
  return new Date(entry.updated).toLocaleDateString('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).replaceAll('/', '.')
}

function titleOf(entry) {
  return entry.title.trim() || (entry.kind === 'moment' ? '一则动态' : '无标题文章')
}

function segment(value = '') {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function mountBlog(root, ctx, parts) {
  const { state, el, url, renderBody } = ctx
  const site = state.siteTitle.trim() || '个人博客'
  const author = state.author.trim() || '佚名'
  const page = parts[1] || ''
  const key = segment(parts[2])
  const published = (items, kind) => items.filter(item => item.published === true)
    .map(item => ({ ...item, kind }))
  const entries = [...published(state.posts, 'post'), ...published(state.moments, 'moment')]
    .sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated))
  const posts = entries.filter(item => item.kind === 'post')
  const moments = entries.filter(item => item.kind === 'moment')
  const media = new Map(state.media.map(item => [item.id, item]))
  const tags = new Map()
  for (const item of entries) {
    for (const tag of new Set(item.tags)) tags.set(tag, (tags.get(tag) || 0) + 1)
  }
  const linked = new Set(entries.map(item => item.track).filter(Boolean))
  const tracks = new Map()
  if (state.showPlayer) {
    for (const track of state.tracks) if (linked.has(track.id)) tracks.set(track.id, track)
  }

  function link(label, route = '', className = '') {
    const a = el('a', className, label)
    a.href = route ? '#blog/' + route : '#blog'
    return a
  }

  function button(label, action) {
    const control = el('button', 'gb-control', label)
    control.type = 'button'
    control.addEventListener('click', action)
    return control
  }

  function entryLink(entry, label = titleOf(entry), className) {
    return link(label, entry.kind + '/' + encodeURIComponent(entry.id), className)
  }

  function tagLinks(entry) {
    const row = el('div', 'gb-tags')
    for (const tag of entry.tags) row.append(link('#' + tag, 'tag/' + state.tags.indexOf(tag)))
    return row
  }

  function meta(entry) {
    const row = el('div', 'gb-meta')
    const time = el('time', '', dateOf(entry))
    time.dateTime = entry.updated
    if (domains.has(entry.domain)) row.append(link(domains.get(entry.domain), 'domain/' + entry.domain))
    row.append(time)
    if (tracks.has(entry.track)) {
      const note = icon('music')
      const label = el('span', 'gb-note')
      label.setAttribute('aria-label', '附有音乐')
      label.append(note)
      row.append(label)
    }
    return row
  }

  function image(id, className = '') {
    const asset = media.get(id)
    const src = asset && url(id)
    if (!src) return null
    const img = el('img', className)
    img.alt = asset.alt || asset.name || ''
    img.loading = 'lazy'
    img.src = src
    img.addEventListener('error', () => img.replaceWith(el('span', 'gb-muted', '图片暂不可用')))
    return img
  }

  function heading(parent, label, caption, route) {
    const row = el('div', 'gb-heading')
    const captioned = el('div')
    captioned.append(el('span', 'gb-kicker', caption), el(route ? 'h2' : 'h1', 'gb-title', label))
    row.append(captioned)
    if (route) row.append(link('查看全部 →', route, 'gb-more'))
    parent.append(row)
  }

  function empty(parent, label) {
    parent.append(el('p', 'gb-empty', label))
  }

  function header() {
    const bar = el('header', 'gb-header')
    const brand = link('', '', 'gb-brand')
    brand.append(icon('book'), el('span', '', site))
    const nav = el('nav', 'gb-nav')
    nav.setAttribute('aria-label', '博客导航')
    const section = { post: 'posts', moment: 'moments', domain: 'archive', tag: 'tags' }[page] ?? page
    for (const [route, label] of [['', '首页'], ['posts', '文章'], ['moments', '动态'],
      ['archive', '归档'], ['tags', '标签'], ['search', '搜索']]) {
      const a = link(label, route)
      if (route === section) a.setAttribute('aria-current', 'page')
      if (route === 'search') a.prepend(icon('search'))
      nav.append(a)
    }
    const back = el('a', 'gb-editor', '返回编辑器')
    back.href = '#home'
    back.prepend(icon('back'))
    bar.append(brand, nav, back)
    return bar
  }

  function home() {
    const banner = el('img', 'gb-landscape')
    banner.src = './landscape.svg'
    banner.alt = ''
    const profile = el('section', 'gb-profile')
    const seal = el('span', 'gb-seal', Array.from(author)[0])
    seal.setAttribute('aria-hidden', 'true')
    const identity = el('div', 'gb-identity')
    identity.append(el('h1', 'gb-title', author))
    if (entries.length) identity.append(el('p', 'gb-muted', '最近更新 · ' + dateOf(entries[0])))
    const stats = el('div', 'gb-stats')
    for (const [label, route, count] of [['文章', 'posts', posts.length], ['动态', 'moments', moments.length],
      ['标签', 'tags', tags.size]]) {
      const a = link(label, route)
      a.prepend(el('strong', '', String(count)))
      stats.append(a)
    }
    if (tracks.size) {
      const music = link('音乐', 'music')
      music.prepend(icon('music'))
      stats.append(music)
    }
    profile.append(seal, identity, stats)
    const grid = el('nav', 'gb-domains')
    grid.setAttribute('aria-label', '内容领域')
    for (const [id, label] of domains) {
      const a = link('', 'domain/' + id)
      const copy = el('span')
      copy.append(el('strong', '', label), el('span', 'gb-kicker', id))
      a.append(icon(id), copy, el('span', 'gb-arrow', '↗'))
      grid.append(a)
    }
    main.append(banner, profile, grid)
    heading(main, '最新文章', 'Latest posts', 'posts')
    postList(posts.slice(0, 3))
    heading(main, '最新动态', 'Recent moments', 'moments')
    momentList(moments.slice(0, 2))
  }

  function postList(items) {
    if (!items.length) return empty(main, '还没有公开的文章。')
    const list = el('div', 'gb-posts')
    items.forEach((item, i) => {
      const card = el('article', i === 0 ? 'gb-lead' : 'gb-row')
      const copy = el('div', 'gb-copy')
      const title = el(page ? 'h2' : 'h3', 'gb-title')
      title.append(entryLink(item))
      copy.append(meta(item), title)
      if (item.tags.length) copy.append(tagLinks(item))
      if (!i) copy.append(entryLink(item, '阅读全文 →', 'gb-more'))
      card.append(copy)
      const cover = image(item.cover || item.gallery[0])
      if (cover) {
        const coverLink = entryLink(item, '', 'gb-cover')
        coverLink.setAttribute('aria-label', '阅读' + titleOf(item))
        if (!page && cover.getAttribute('src') === './landscape.svg') coverLink.classList.add('gb-cottage')
        coverLink.append(cover)
        card.append(coverLink)
      }
      list.append(card)
    })
    main.append(list)
  }

  function momentList(items) {
    if (!items.length) return empty(main, '还没有公开的动态。')
    const list = el('div', 'gb-stream')
    for (const item of items) {
      const card = el('article', 'gb-moment')
      const title = el(page ? 'h2' : 'h3', 'gb-title')
      title.append(entryLink(item))
      card.append(meta(item), title)
      content(card, item)
      const foot = el('div', 'gb-tail')
      foot.append(tagLinks(item), entryLink(item, '查看动态 →', 'gb-more'))
      card.append(foot)
      list.append(card)
    }
    main.append(list)
  }

  async function content(parent, item) {
    const body = el('div', 'gb-body prose')
    const grid = el('div', 'gb-gallery')
    parent.append(body, grid)
    if (tracks.has(item.track)) player(parent, tracks.get(item.track))
    try {
      await renderBody(body, item.body)
    } catch {
      body.replaceChildren(el('p', 'gb-muted', '正文暂时无法显示。'))
    }
    const inline = new Set([...body.querySelectorAll('img')].map(img => img.src))
    const ids = new Set([item.cover, ...item.gallery])
    const photos = []
    for (const id of ids) {
      const img = image(id)
      if (img && !inline.has(img.src)) photos.push(img)
    }
    if (!photos.length) return grid.remove()
    photos.forEach((img, index) => {
      const tile = button('', () => viewPhoto(photos, index))
      tile.setAttribute('aria-label', '放大查看 ' + (img.alt || '图片 ' + (index + 1)))
      tile.append(img)
      grid.append(tile)
    })
  }

  function viewPhoto(photos, index) {
    const dialog = el('dialog', 'gb-viewer')
    dialog.setAttribute('aria-label', '图片浏览')
    const photo = el('img')
    const caption = el('p')
    caption.setAttribute('aria-live', 'polite')
    const controls = el('div', 'gb-controls')
    function show(step) {
      index = (index + step + photos.length) % photos.length
      photo.src = photos[index].src
      photo.alt = photos[index].alt
      caption.textContent = (index + 1) + ' / ' + photos.length + '　' + photo.alt
    }
    if (photos.length > 1) {
      controls.append(button('上一张', () => show(-1)), button('下一张', () => show(1)))
      dialog.addEventListener('keydown', event => {
        if (event.key === 'ArrowLeft') show(-1)
        if (event.key === 'ArrowRight') show(1)
      })
    }
    controls.append(button('关闭', () => dialog.close()))
    dialog.append(photo, caption, controls)
    dialog.addEventListener('close', () => dialog.remove(), { once: true })
    dialog.addEventListener('click', event => {
      if (event.target === dialog) dialog.close()
    })
    show(0)
    shell.append(dialog)
    dialog.showModal()
  }

  function player(parent, track) {
    const box = el('section', 'gb-player')
    const title = track.title || '未命名音乐'
    const label = el('div', 'gb-track')
    label.append(image(track.cover) || icon('music'), el('strong', '', title), el('span', 'gb-muted', track.artist))
    const audio = el('audio')
    audio.controls = true
    audio.preload = 'none'
    audio.setAttribute('aria-label', '播放 ' + title)
    const unavailable = () => audio.replaceWith(el('p', 'gb-muted', '音频暂不可用。'))
    box.append(label, audio)
    const src = url(track.id)
    if (src) {
      audio.addEventListener('error', unavailable, { once: true })
      audio.src = src
    } else unavailable()
    if (track.lyrics.trim()) {
      const details = el('details')
      details.append(el('summary', '', '歌词'), el('p', '', track.lyrics))
      box.append(details)
    }
    parent.append(box)
  }

  function detail(item) {
    const article = el('article', 'gb-detail')
    const isPost = item.kind === 'post'
    article.append(link(isPost ? '← 全部文章' : '← 全部动态', isPost ? 'posts' : 'moments', 'gb-more'),
      el('h1', 'gb-title', titleOf(item)), meta(item))
    if (item.tags.length) article.append(tagLinks(item))
    content(article, item)
    const list = isPost ? posts : moments
    const next = list[list.indexOf(item) + 1]
    if (next) article.append(entryLink(next, '下一' + (isPost ? '篇' : '条') + ' · ' + titleOf(next) + ' →', 'gb-next'))
    main.append(article)
  }

  function tagIndex() {
    heading(main, '标签', 'Tags')
    const list = el('div', 'gb-index')
    for (const [tag, count] of [...tags].sort((a, b) => b[1] - a[1])) {
      const a = link('#' + tag, 'tag/' + state.tags.indexOf(tag))
      a.append(el('span', 'gb-muted', String(count)))
      list.append(a)
    }
    if (!tags.size) empty(list, '公开内容还没有标签。')
    main.append(list)
  }

  function archive(items, title, caption) {
    heading(main, title, caption)
    const form = el('div', 'gb-filters')
    const search = el('input')
    search.type = 'search'
    search.placeholder = '搜索标题、正文或标签'
    search.setAttribute('aria-label', search.placeholder)
    const type = el('select')
    type.setAttribute('aria-label', '内容类型')
    for (const [value, label] of [['', '全部类型'], ['post', '文章'], ['moment', '动态']]) {
      const option = el('option', '', label)
      option.value = value
      type.append(option)
    }
    const count = el('p', 'gb-muted')
    count.setAttribute('role', 'status')
    const list = el('div', 'gb-archive')
    function filter() {
      const query = search.value.trim().toLowerCase()
      const matches = items.filter(item => (!type.value || item.kind === type.value) &&
        (!query || [item.title, item.body, domains.get(item.domain), ...item.tags]
          .some(text => text?.toLowerCase().includes(query))))
      count.textContent = '共 ' + matches.length + ' 条'
      list.replaceChildren()
      let year
      for (const item of matches) {
        const date = dateOf(item)
        if (year !== date.slice(0, 4)) {
          year = date.slice(0, 4)
          list.append(el('h2', 'gb-title', year))
        }
        const row = entryLink(item, '', 'gb-result')
        const time = el('time', '', date.slice(5))
        time.dateTime = item.updated
        row.append(time, el('span', '', item.kind === 'post' ? '文章' : '动态'), el('strong', '', titleOf(item)))
        list.append(row)
      }
      if (!matches.length) empty(list, items.length ? '没有匹配的内容，试试其他关键词或类型。' : '这里还没有公开内容。')
    }
    search.addEventListener('input', filter)
    type.addEventListener('change', filter)
    form.append(search, type)
    main.append(form, count, list)
    filter()
    if (page === 'search') search.focus({ preventScroll: true })
  }

  const shell = el('div', 'gb')
  const main = el('main', 'gb-main')
  const footer = el('footer', 'gb-footer')
  footer.append(link(site), page ? link('返回首页 ↑') : button('回到顶部 ↑', () => shell.scrollIntoView()))
  shell.append(header(), main, footer)
  root.replaceChildren(shell)

  shell.addEventListener('play', event => {
    const audio = event.target
    if (audio.localName !== 'audio') return
    if (audio.paused) return
    for (const other of shell.querySelectorAll('audio')) if (other !== audio) other.pause()
    const observer = new MutationObserver(() => {
      if (!audio.isConnected) {
        audio.pause()
        observer.disconnect()
      }
    })
    observer.observe(document.body, { childList: true, subtree: true })
    audio.addEventListener('pause', () => observer.disconnect(), { once: true })
  }, true)

  if (!page) return home()
  if (page === 'posts') {
    heading(main, '全部文章', 'Posts')
    return postList(posts)
  }
  if (page === 'moments') {
    heading(main, '动态', 'Moments')
    return momentList(moments)
  }
  if (page === 'tags') return tagIndex()
  if (page === 'archive' || page === 'search') {
    return page === 'search' ? archive(entries, '搜索', 'Search') : archive(entries, '归档', 'Archive')
  }
  if (page === 'tag' && /^\d+$/.test(key)) {
    const tag = state.tags[Number(key)]
    if (tags.has(tag)) return archive(entries.filter(item => item.tags.includes(tag)), '#' + tag, 'Tag')
  }
  if (page === 'domain' && domains.has(key)) {
    return archive(entries.filter(item => item.domain === key), domains.get(key), key)
  }
  if (page === 'music' && tracks.size) {
    heading(main, '音乐', 'Music')
    for (const track of tracks.values()) player(main, track)
    return
  }
  const item = entries.find(entry => entry.kind === page && entry.id === key)
  if (item) return detail(item)
  heading(main, '没有找到公开内容', '404')
  main.append(link('← 返回博客首页', '', 'gb-more'))
}
