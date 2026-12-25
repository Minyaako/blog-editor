import './style.css'
import { applyTextareaTransaction } from '../src/editor-workbench/textarea-transaction.ts'
import { initialState, openStore } from './store.js'
import { mountBlog } from './blog.js'
import { mountLibrary, pickAsset } from './library.js'
import { renderSafeMdxPreview } from '../src/pages/articles/editor/editor-preview.ts'
import { applyMarkdownInsertion, applyMediaFigureInsertion } from '../src/pages/articles/editor/editor-toolbar.ts'
import { icons } from 'virtual:demo-icons'

const app = document.querySelector('#app')
const toast = document.querySelector('#notice')
let noticeTimer
function notice(message) {
  toast.textContent = message
  clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => { toast.textContent = '' }, 4500)
}
function el(tag, className = '', text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', '18')
  svg.setAttribute('height', '18')
  svg.setAttribute('aria-hidden', 'true')
  svg.innerHTML = icons[name]
  return svg
}
function link(label, hash, name, style) {
  const node = el('a', style, label)
  node.href = '#' + hash
  if (name) node.prepend(icon(name))
  return node
}
function button(label, action, style = '', name) {
  const node = el('button', style, label)
  node.type = 'button'
  if (name) node.prepend(icon(name))
  node.onclick = action
  return node
}
function input(label, value = '', onInput) {
  const node = el('input')
  node.placeholder = label
  node.setAttribute('aria-label', label)
  node.value = value
  node.oninput = () => onInput?.(node.value)
  return node
}
function field(label, control) {
  const node = el('label', 'field')
  node.append(el('span', '', label), control)
  return node
}
function select(label, choices, value, onChange) {
  const control = el('select')
  control.setAttribute('aria-label', label)
  for (const [key, text] of Object.entries(choices)) control.add(new Option(text, key))
  control.value = value
  control.onchange = () => onChange(control.value)
  return control
}
const domains = { academic: '学术', engineering: '技术', life: '生活', games: '游戏' }
const sections = [
  ['home','概览','layout-dashboard'], ['posts','文章','file-pen-line'], ['moments','动态','message-square-text'],
  ['tags','标签库','tags'], ['media','图片库','images'], ['music','音乐库','music'], ['settings','设置','settings'],
]
function repositories() {
  const group = el('div', 'repos')
  for (const [repo, href] of [
    ['blog-style', 'https://github.com/Minyaako/blog-style'],
    ['blog-editor', 'https://github.com/Minyaako/blog-editor'],
  ]) {
    const node = el('a', '', repo)
    node.href = href
    node.target = '_blank'
    node.rel = 'noopener noreferrer'
    node.append(icon('arrow-up-right'))
    group.append(node)
  }
  return group
}
const store = await openStore().catch(() => null)
if (!store) {
  app.textContent = '无法打开浏览器本地数据库。请允许此网站使用本地存储后刷新。'
  throw new Error('IndexedDB unavailable')
}
const { state } = store
const urls = new Map()
const resets = typeof BroadcastChannel === 'function' ? new BroadcastChannel('blog-editor-demo-reset') : null
if (resets) resets.onmessage = event => {
  if (event.data !== 'reset') return
  for (const objectUrl of urls.values()) URL.revokeObjectURL(objectUrl)
  failed = false
  pending = 0
  location.reload()
}
window.addEventListener('pageshow',event => { if (event.persisted) location.reload() })
function url(id) {
  const asset = [...state.media,...state.tracks].find(item => item.id === id)
  if (!asset) return ''
  if (!asset.file) return asset.src === './landscape.svg' ? asset.src : ''
  if (!urls.has(asset.file)) urls.set(asset.file, URL.createObjectURL(asset.file))
  return urls.get(asset.file)
}
function renderBody(container, body) {
  const template = el('template')
  let result
  try { result = renderSafeMdxPreview(body, {}) } catch { container.textContent = body; return }
  template.innerHTML = result.html
  for (const missing of template.content.querySelectorAll('.editor-preview__missing-media')) {
    const [id, alt] = missing.querySelectorAll('span')
    const src = url(id?.textContent)
    if (!src) { missing.textContent = '未找到图片 · ' + id?.textContent; continue }
    const image = el('img')
    image.alt = alt?.textContent ?? ''
    image.src = src
    missing.replaceWith(image)
  }
  for (const anchor of template.content.querySelectorAll('a')) {
    anchor.removeAttribute('href')
    anchor.title = '本地预览不访问外部链接'
  }
  container.classList.add('prose')
  container.replaceChildren(template.content)
  if (result.issues.some(issue => issue.code === 'MDX_UNSAFE')) container.prepend(el('p','muted','该内容含不支持的语法，已安全显示原文。'))
}
document.addEventListener('click', event => {
  const toggle = event.target.closest('[data-inline-spoiler]')
  if (!toggle) return
  const open = toggle.getAttribute('aria-expanded') !== 'true'
  toggle.setAttribute('aria-expanded', String(open))
  toggle.setAttribute('aria-label', open ? '收起隐藏文字' : '显示隐藏文字')
  toggle.querySelector('span').setAttribute('aria-hidden', String(!open))
})
let pending = 0
let failed = false
let saveLabel
async function save() {
  pending++
  if (saveLabel) saveLabel.textContent = '保存中…'
  try {
    await store.save()
    failed = false
    return true
  } catch (error) {
    failed = true
    notice(error.message)
    return false
  } finally {
    pending--
    if (saveLabel) saveLabel.textContent = failed ? '未保存 · 请检查存储' : pending ? '保存中…' : '已保存到本机'
  }
}
window.addEventListener('beforeunload', event => {
  if (pending || failed) { event.preventDefault(); event.returnValue = true }
})
function go(hash) {
  if (location.hash === '#' + hash) render()
  else location.hash = hash
}
const ctx = { state, go, save, renderBody, url, notice, el }
const nameFor = type => type === 'posts' ? '文章' : '动态'
function newEntry(type) {
  const id = crypto.randomUUID()
  state.drafts[id] = { id, type, title: '', body: '', domain: 'life', tags: [], cover: '', gallery: [], track: '', published: false, updated: new Date().toISOString() }
  void save()
  go(type + '/' + id)
}
function entries(type) {
  const drafts = Object.values(state.drafts).filter(item => item.type === type)
  return [...drafts, ...state[type].filter(item => !state.drafts[item.id])].sort((left,right) => right.updated.localeCompare(left.updated))
}
function listing(root, type, compact = false) {
  const name = nameFor(type)
  const bar = el('div','row')
  const list = el('div','entries')
  const search = input('搜索标题、正文或标签', '', refresh)
  const filter = select('状态', {all:'全部状态', draft:'草稿', live:'已发布'}, 'all', refresh)
  bar.append(el(compact ? 'h2' : 'h1','',compact ? '最近' + name : name))
  if (compact) bar.append(link('全部' + name, type, 'arrow-right','quiet'))
  else bar.append(button('新建' + name, () => newEntry(type), 'primary','plus'))
  root.append(bar)
  if (!compact) {
    const tools = el('div','tools')
    tools.append(search,filter)
    root.append(tools)
  }
  root.append(list)
  function refresh() {
    list.replaceChildren()
    const records = entries(type).filter(item =>
      [item.title,item.body,...item.tags].join(' ').toLowerCase().includes(search.value.toLowerCase().trim()) &&
      (filter.value === 'all' || (filter.value === 'draft') === Boolean(state.drafts[item.id])))
    for (const item of compact ? records.slice(0,3) : records) {
      const row = link('', type + '/' + item.id, null, 'entry')
      const copy = el('div')
      copy.append(el('strong','',item.title || item.body.slice(0,32) || '未命名' + name),
        el('small','muted',[domains[item.domain],...item.tags,new Date(item.updated).toLocaleDateString('zh-CN')].join('  ·  ')))
      row.append(copy,el('span','status',state.drafts[item.id] ? '草稿' : '已发布'),icon('chevron-right'))
      list.append(row)
    }
    if (!records.length) list.append(el('p','muted','暂时没有匹配的' + name))
  }
  refresh()
}
function home(root) {
  const hero = el('section','hero')
  const copy = el('div')
  copy.append(el('span','eyeline','BLOG EDITOR  /  本地体验'),el('h1','','写一篇，看看它的样子。'),
    el('p','','试着改写一篇文章，或从空白页开始。发布后，在自己的示例博客里查看效果。'))
  const actions = el('div','tools')
  actions.append(button('写文章',()=>newEntry('posts'),'primary','pen-line'),button('发动态',()=>newEntry('moments'),'','message-square-text'))
  copy.append(actions)
  hero.append(copy)
  const cards = el('div','home-grid')
  const recent = el('div')
  listing(recent,'posts',true)
  listing(recent,'moments',true)
  const guide = el('section','guide')
  guide.append(el('h2','','从草稿到博客'))
  for (const [index,[title,desc,hash]] of [
    ['试试分屏写作','标题、表格、公式和隐藏文字','posts/' + (entries('posts')[0]?.id || '')],
    ['给内容分类','新增标签，查看引用它的文章','tags'],
    ['插入一张图片','选择本机图片，设置封面或图集','media'],
    ['给动态配乐','导入 MP3 和歌词，自动读取内嵌封面','music'],
    ['预览本地博客','切换分区，浏览文章、动态与归档','blog'],
    ['定制你的空间','修改站名、作者、主题或重置','settings'],
  ].entries()) {
    const step = link('',hash)
    const detail = el('span')
    detail.append(el('strong','',title),el('small','muted',desc))
    step.append(el('b','',String(index+1).padStart(2,'0')),detail)
    guide.append(step)
  }
  cards.append(recent,guide)
  root.append(hero,cards)
}
function tagButtons(holder, chosen, change) {
  holder.replaceChildren()
  for (const tag of state.tags) {
    const control = button(tag, () => {
      if (chosen.includes(tag)) chosen.splice(chosen.indexOf(tag),1)
      else chosen.push(tag)
      tagButtons(holder,chosen,change)
      change()
    })
    control.setAttribute('aria-pressed',String(chosen.includes(tag)))
    holder.append(control)
  }
}
function addTagControl(done) {
  const group = el('div','tools')
  const name = input('新标签')
  name.maxLength = 30
  function create() {
    const value = name.value.trim()
    if (!value || state.tags.includes(value)) return notice('请输入一个不重复的标签名')
    state.tags.push(value)
    name.value = ''
    done(value)
  }
  name.onkeydown = event => { if (event.key === 'Enter' && !event.isComposing) create() }
  group.append(name,button('添加',create))
  return group
}
function tags(root) {
  root.append(el('h1','','标签库'),addTagControl(() => { void save(); render() }))
  const all = [...state.posts,...state.moments,...Object.values(state.drafts)]
  for (const tag of state.tags) {
    const refs = all.filter(item => item.tags.includes(tag))
    const block = el('details','tag-record')
    const title = el('summary','',tag + '　·　' + new Set(refs.map(item => item.id)).size + ' 条引用')
    block.append(title)
    for (const item of refs.filter((item,index) => refs.findIndex(other=>other.id === item.id) === index)) {
      block.append(link(item.title || '未命名', (item.type || (state.posts.includes(item) ? 'posts' : 'moments')) + '/' + item.id, 'file-text'))
    }
    const name = input('修改标签',tag)
    name.maxLength = 30
    const controls = el('div','tools')
    controls.append(name,button('重命名',async () => {
      const next = name.value.trim()
      if (!next || state.tags.includes(next)) return notice('请输入一个不重复的标签名')
      state.tags[state.tags.indexOf(tag)] = next
      for (const item of refs) item.tags[item.tags.indexOf(tag)] = next
      if (await save()) render()
    }),button('删除',async () => {
      if (refs.length) return notice('请先从文章、动态和草稿中移除此标签')
      state.tags.splice(state.tags.indexOf(tag),1)
      if (await save()) render()
    }))
    block.append(controls)
    root.append(block)
  }
}
function settings(root) {
  root.append(el('h1','','本机设置'))
  const form = el('div','settings')
  for (const [key,label] of [['siteTitle','博客名称'],['author','作者']]) {
    const control = input(label,state[key],value => { state[key] = value.trim() || '未命名'; void save() })
    control.maxLength = 48
    form.append(field(label,control))
  }
  form.append(field('音乐播放器',select('音乐播放器',{yes:'显示',no:'隐藏'},state.showPlayer ? 'yes' : 'no',value=>{
    state.showPlayer = value === 'yes'
    void save()
  })),field('外观',select('主题',{system:'跟随系统',light:'浅色',dark:'深色'},state.theme,value=>{
    state.theme = value
    applyTheme()
    void save()
  })),el('p','muted','内容只存储在此浏览器。清除站点数据、切换设备或退出隐私窗口都可能导致内容不可用。示例不连接 GitHub、图床或云端发布服务。'),repositories(),
    button('恢复初始示例',async () => {
      if (!confirm('这会移除本机示例中的全部修改、图片和音乐，继续吗？')) return
      const snapshot = structuredClone(state)
      Object.assign(state, initialState(), {revision: state.revision})
      if (await save()) {
        resets?.postMessage('reset')
        go('home')
      }
      else Object.assign(state,snapshot)
    },'danger'))
  root.append(form)
}

function edit(root,type,id) {
  const published = state[type].find(item => item.id === id)
  const saved = Object.hasOwn(state.drafts,id) && state.drafts[id].type === type ? state.drafts[id] : null
  if (!saved && !published) { go(type); return }
  const draft = structuredClone(saved || published)
  draft.type = type
  const post = type === 'posts'
  root.classList.toggle('moment',!post)
  const bar = el('div','row edit-bar')
  const publish = button('发布到示例博客', async () => {
    if ((!draft.title.trim() && post) || !draft.body.trim()) return notice(post ? '请填写标题和正文' : '请填写动态正文')
    publish.disabled = true
    const previous = state[type]
    state[type] = [{...structuredClone(draft), published:true, updated:new Date().toISOString()},...previous.filter(item=>item.id !== id)]
    delete state.drafts[id]
    if (await save()) {
      notice('已在本机发布，可返回编辑器继续修改')
      go('blog/' + (post ? 'post/' : 'moment/') + id)
    } else {
      state[type] = previous
      state.drafts[id] = draft
      publish.disabled = false
    }
  },'primary','book-open')
  bar.append(link('全部' + nameFor(type),type,'arrow-left'),el('span','muted',saved ? '已恢复本地草稿' : '修改会另存为草稿'),publish)
  const title = input(post ? '文章标题' : '动态标题（可选）',draft.title,value => { draft.title = value; changed() })
  title.className = 'title-input'
  const meta = el('div','tools')
  const tagList = el('div','pills')
  const tagPanel = el('details','fold')
  const summary = el('summary')
  function labelTags() { summary.textContent = '标签　' + (draft.tags.join(' · ') || '点击添加') }
  labelTags()
  const tagChange = () => { labelTags(); changed() }
  tagButtons(tagList,draft.tags,tagChange)
  tagPanel.append(summary,tagList,addTagControl(tag=>{
    draft.tags.push(tag)
    tagButtons(tagList,draft.tags,tagChange)
    tagChange()
  }))
  meta.append(select('文章分区',domains,draft.domain,value=>{ draft.domain = value; changed() }),tagPanel)
  const paper = el('section','paper')
  const toolbar = el('div','toolbar')
  const area = el('div','writing')
  const body = el('textarea')
  body.value = draft.body
  body.placeholder = post ? '从这里开始写 Markdown…' : '今天有什么想分享？'
  body.setAttribute('aria-label','正文')
  body.spellcheck = false
  const preview = el('article','preview')
  const stats = el('span','muted')
  const modes = el('div','pills')
  function setMode(mode) {
    area.dataset.view = mode
    for (const item of modes.children) item.setAttribute('aria-pressed',String(item.dataset.view === mode))
  }
  for (const [key,label] of [['write','编辑'],['split','分屏'],['preview','预览']]) {
    const toggle = button(label,()=>setMode(key))
    toggle.dataset.view = key
    modes.append(toggle)
  }
  setMode(matchMedia('(min-width: 900px)').matches ? 'split' : 'write')
  let previewTimer
  function refresh() {
    stats.textContent = draft.body.trim().length + ' 字'
    renderBody(preview,draft.body)
  }
  function changed() {
    draft.updated = new Date().toISOString()
    state.drafts[id] = draft
    void save()
    clearTimeout(previewTimer)
    previewTimer = setTimeout(refresh,120)
  }
  body.oninput = () => { draft.body = body.value; changed() }
  body.onscroll = () => {
    if (area.dataset.view === 'split') preview.scrollTop = (preview.scrollHeight - preview.clientHeight) * body.scrollTop / Math.max(1,body.scrollHeight-body.clientHeight)
  }
  function insert(apply) {
    if (area.dataset.view === 'preview') setMode('write')
    draft.body = applyTextareaTransaction(body,selection=>apply(body.value,selection)).value
    changed()
  }
  for (const [syntax,label] of Object.entries({
    'heading-2':'H2','heading-3':'H3',bold:'加粗',italic:'斜体',strike:'删除线',spoiler:'隐藏',
    'unordered-list':'列表','ordered-list':'编号',quote:'引用',link:'链接','link-card':'卡片',code:'代码',
    'code-block':'代码块',formula:'公式',divider:'分隔线',
  })) toolbar.append(button(label,()=>insert((text,selection)=>applyMarkdownInsertion(text,selection,syntax))))
  toolbar.append(button('图片',()=>pickAsset(ctx,'media',media=>{
    const image = state.media.find(item=>item.id === media)
    insert((text,selection)=>applyMediaFigureInsertion(text,selection,{media,alt:image.alt || image.name || '本机图片',layout:'wide'}))
  }),'','image'))
  const tools = el('div','row')
  tools.append(modes,stats)
  area.append(body,preview)
  paper.append(tools,toolbar,area)
  const extras = el('div','extras')
  function attachments() {
    extras.replaceChildren()
    const group = el('details','fold')
    group.open = true
    const heading = el('summary','',post ? '文章封面' : '图片集 · ' + draft.gallery.length + ' / 5')
    const images = el('div','tools')
    const ids = post ? (draft.cover ? [draft.cover] : []) : draft.gallery
    for (const assetId of ids) {
      const photo = el('img')
      photo.src = url(assetId)
      photo.alt = state.media.find(asset=>asset.id === assetId)?.alt || '本机图片'
      images.append(photo,button('移除',()=>{
        if (post) draft.cover = ''
        else draft.gallery = draft.gallery.filter(value=>value!==assetId)
        attachments()
        changed()
      }))
    }
    if (post || ids.length < 5) images.append(button(post && ids.length ? '更换封面' : '选择图片',()=>pickAsset(ctx,'media',assetId=>{
      if (post) draft.cover = assetId
      else if (!ids.includes(assetId)) draft.gallery.push(assetId)
      else return notice('这张图片已在图集中')
      attachments()
      changed()
    }),'','image'))
    group.append(heading,images)
    extras.append(group)
    if (!post) {
      const music = el('details','fold')
      const track = state.tracks.find(item=>item.id === draft.track)
      music.open = true
      music.append(el('summary','',track ? '分享音乐 · ' + track.title : '分享音乐'))
      const audioTools = el('div','tools')
      audioTools.append(button('选择音乐',()=>pickAsset(ctx,'music',assetId=>{
        draft.track = assetId
        attachments()
        changed()
      }),'','music'))
      if (track) audioTools.append(button('取消分享',()=>{ draft.track=''; attachments(); changed() }))
      music.append(audioTools)
      extras.append(music)
    }
  }
  attachments()
  const bottom = el('div','row')
  bottom.append(el('small','muted','自动保存草稿 · “发布”仅更新当前浏览器中的示例博客。'))
  bottom.append(button('删除' + nameFor(type), async () => {
    if (!confirm('删除本地示例中的这条内容和相关草稿？')) return
    const previous = state[type]
    state[type] = previous.filter(item => item.id !== id)
    delete state.drafts[id]
    if (await save()) go(type)
    else { state[type] = previous; state.drafts[id] = draft }
  },'danger'))
  root.append(bar,title,meta,paper,extras,bottom)
  refresh()
}
const systemDark = matchMedia('(prefers-color-scheme: dark)')
function applyTheme() {
  document.documentElement.dataset.theme = state.theme === 'system' ? (systemDark.matches ? 'dark' : 'light') : state.theme
}
systemDark.addEventListener('change',applyTheme)
function render() {
  for (const modal of document.querySelectorAll('dialog[open]')) modal.close()
  const parts = location.hash.slice(1).split('/')
  const page = sections.some(([key])=>key===parts[0]) || parts[0]==='blog' ? parts[0] : 'home'
  applyTheme()
  app.replaceChildren()
  const live = new Set([...state.media,...state.tracks].map(item => item.file))
  for (const [file,linkUrl] of urls) if (!live.has(file)) { URL.revokeObjectURL(linkUrl); urls.delete(file) }
  window.scrollTo(0,0)
  if (page === 'blog') {
    saveLabel = null
    document.title = '博客编辑器 · 示例博客'
    mountBlog(app,ctx,parts)
    return
  }
  document.title = sections.find(([key])=>key===page)[1] + ' · 博客编辑器本地体验'
  const shell = el('div','shell')
  const side = el('aside','sidebar')
  const brand = link('博客编辑器','home','feather','brand')
  const nav = el('nav')
  nav.setAttribute('aria-label','体验导航')
  for (const [key,label,name] of sections) {
    const item = link(label,key,name)
    if (key === page) item.setAttribute('aria-current','page')
    nav.append(item)
  }
  side.append(brand,nav,repositories())
  const workspace = el('div','workspace')
  const top = el('header','top')
  saveLabel = el('span','muted',failed ? '上次保存失败' : '仅此浏览器 · 不上传')
  const scope = el('div','tools')
  scope.append(el('strong','','体验版'),saveLabel)
  top.append(scope,link('查看示例博客','blog','book-open','blog-link'))
  const main = el('main','desk')
  workspace.append(top,main)
  shell.append(side,workspace)
  app.append(shell)
  if (page === 'home') home(main)
  if (page === 'posts' || page === 'moments') {
    if (parts[1]) edit(main,page,parts[1])
    else listing(main,page)
  }
  if (page === 'tags') tags(main)
  if (page === 'music' || page === 'media') mountLibrary(main,ctx,parts)
  if (page === 'settings') settings(main)
  const footer = el('footer','footnote')
  footer.append(el('span','','内容仅存于此浏览器，与公开博客共用站点存储。请勿录入敏感信息。'), repositories())
  main.append(footer)
}
window.addEventListener('hashchange',render)
render()
