import './library.css'
import { extractEmbeddedArtwork } from '../src/music/embedded-artwork.ts'

const MiB = 1024 * 1024
const lyricLimit = 256 * 1024
const imageTypes = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }
const extension = file => file.name.split('.').pop().toLowerCase()
const stem = file => file.name.replace(/\.[^.]+$/, '').trim()
const pairKey = file => stem(file).normalize().toLowerCase()
const size = file => file.size < MiB
  ? Math.ceil(file.size / 1024) + ' KB'
  : (file.size / MiB).toFixed(1) + ' MB'

function checkFile(file, limit, extensions) {
  if (!file.name.includes('.') || !extensions.includes(extension(file))) {
    throw new Error('格式不支持，请按上方说明选择文件')
  }
  if (!file.size) throw new Error('文件为空')
  if (file.size > limit) throw new Error('超过 ' + size({ size: limit }))
}

async function readImage(file) {
  checkFile(file, 10 * MiB, Object.keys(imageTypes))
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  const starts = (...signature) => signature.every((b, i) => bytes[i] === b)
  const mime = imageTypes[extension(file)]
  const matches = {
    'image/jpeg': starts(255, 216, 255),
    'image/png': starts(137, 80, 78, 71, 13, 10, 26, 10),
    'image/webp': starts(82, 73, 70, 70) && String.fromCharCode(...bytes.slice(8)) === 'WEBP',
  }
  if (!matches[mime]) throw new Error('内容与图片格式不符')
  const blob = file.slice(0, file.size, mime)
  const bitmap = await createImageBitmap(blob).catch(() => null)
  if (!bitmap) throw new Error('图片损坏或无法读取')
  const pixels = bitmap.width * bitmap.height
  bitmap.close()
  if (pixels > 32_000_000) throw new Error('请将图片缩小至 3200 万像素以内')
  return { id: crypto.randomUUID(), name: file.name, alt: '', file: blob }
}

function frameLength(bytes) {
  const [sync, flags, rates] = bytes
  const version = (flags >> 3) & 3
  if (sync !== 255 || (flags & 0xe6) !== 0xe2 || version === 1) return 0
  const bitrates = version === 3
    ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
    : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
  const bitrate = bitrates[rates >> 4]
  const hz = [44100, 48000, 32000][(rates >> 2) & 3] / [4, 0, 2, 1][version]
  if (!bitrate || !hz) return 0
  return Math.floor((version === 3 ? 144000 : 72000) * bitrate / hz) + ((rates >> 1) & 1)
}

async function readTrack(file) {
  checkFile(file, 30 * MiB, ['mp3'])
  const header = new Uint8Array(await file.slice(0, 10).arrayBuffer())
  let start = 0
  if (String.fromCharCode(...header.slice(0, 3)) === 'ID3') {
    start = 10 + header.slice(6).reduce((n, b) => n * 128 + b, 0)
    if (header[3] === 4 && (header[5] & 16)) start += 10
  }
  const bytes = new Uint8Array(await file.slice(start, start + 4096).arrayBuffer())
  const first = frameLength(bytes)
  const second = frameLength(bytes.subarray(first))
  if (!first || !second || first + second > bytes.length) {
    throw new Error('请使用可直接播放的 MP3 文件')
  }
  return {
    id: crypto.randomUUID(), title: stem(file) || file.name, artist: '', cover: '', lyrics: '',
    file: new File([file], file.name, { type: 'audio/mpeg' }),
  }
}

async function readLyrics(file) {
  checkFile(file, lyricLimit, ['lrc'])
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
  } catch {
    throw new Error('请使用 UTF-8 编码的 LRC 文件')
  }
  if (!text.trim() || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) {
    throw new Error('歌词为空或含有非文本内容')
  }
  return text.replace(/\r\n?/g, '\n')
}

async function readBatch(files, music) {
  const items = []
  const covers = []
  const errors = []
  const lyrics = new Map()
  if (music) {
    for (const file of files) {
      if (extension(file) !== 'lrc') continue
      const key = pairKey(file)
      if (lyrics.has(key)) errors.push(file.name + '：同名歌词重复')
      else lyrics.set(key, file)
    }
  }
  for (const file of files) {
    if (music && extension(file) === 'lrc') continue
    try {
      const item = music ? await readTrack(file) : await readImage(file)
      if (music) {
        try {
          const art = await extractEmbeddedArtwork(item.file)
          if (art) {
            const name = item.title + ' - 封面.' + art.extension
            const cover = await readImage(new File([art.bytes], name, { type: art.contentType }))
            item.cover = cover.id
            covers.push(cover)
          }
        } catch {
          errors.push(file.name + '：内嵌封面无法导入，已保留歌曲，可手动选择封面')
        }
      }
      const key = pairKey(file)
      const lrc = lyrics.get(key)
      if (lrc) {
        lyrics.delete(key)
        try {
          item.lyrics = await readLyrics(lrc)
        } catch (error) {
          errors.push(lrc.name + '：' + error.message + '，已保留歌曲')
        }
      }
      items.push(item)
    } catch (error) {
      errors.push(file.name + '：' + error.message)
    }
  }
  for (const file of lyrics.values()) {
    errors.push(file.name + '：请与同名 MP3 一起导入，或在歌曲编辑页添加')
  }
  return { items, covers, errors }
}

function references(state, music, id) {
  const names = []
  const groups = [
    ['文章', state.posts], ['动态', state.moments], ['草稿', Object.values(state.drafts || {})],
  ]
  for (const [type, entries] of groups) {
    for (const entry of entries) {
      const linked = music ? entry.track === id : entry.cover === id || entry.gallery?.includes(id)
      if (linked || entry.body?.includes(id)) names.push(type + '《' + (entry.title || '未命名') + '》')
    }
  }
  if (!music) {
    for (const track of state.tracks) {
      if (track.cover === id) names.push('歌曲《' + track.title + '》')
    }
  }
  return names
}

function button(ctx, text, action, className = '') {
  const node = ctx.el('button', className, text)
  node.type = 'button'
  node.addEventListener('click', action)
  return node
}

function dialog(ctx, title, wide = false) {
  const { el } = ctx
  const modal = el('dialog', 'lib-dialog' + (wide ? ' lib-wide' : ''))
  const head = el('div', 'lib-heading')
  const heading = el('h2', '', title)
  heading.id = 'lib-' + crypto.randomUUID()
  modal.setAttribute('aria-labelledby', heading.id)
  const close = button(ctx, '×', () => modal.close(), 'lib-close')
  close.setAttribute('aria-label', '关闭')
  head.append(heading, close)
  modal.append(head)
  modal.addEventListener('cancel', event => {
    if (modal.hasAttribute('aria-busy')) event.preventDefault()
  })
  modal.addEventListener('close', () => {
    modal.querySelectorAll('audio').forEach(audio => audio.pause())
    modal.remove()
  }, { once: true })
  document.body.append(modal)
  return modal
}

function setBusy(node, busy) {
  if (busy) node.setAttribute('aria-busy', 'true')
  else node.removeAttribute('aria-busy')
  node.inert = busy
}

async function persist(ctx, ...changes) {
  const undo = changes.map(([list, index, count, items]) => {
    const removed = list.splice(index, count, ...items)
    return () => list.splice(index, items.length, ...removed)
  })
  try {
    if (await ctx.save()) return true
  } catch {
  }
  for (const revert of undo.reverse()) revert()
  return false
}

const saveError = '保存失败，已撤销本次更改。请检查浏览器的可用空间后重试。'

function preview(ctx, id, alt = '') {
  const { el } = ctx
  const frame = el('span', 'lib-preview')
  const src = id && ctx.url(id)
  if (!id) {
    const record = el('span', 'lib-record')
    record.setAttribute('aria-hidden', 'true')
    frame.append(record)
  } else if (src) {
    const image = el('img')
    image.alt = alt
    image.loading = 'lazy'
    image.addEventListener('error', () => frame.replaceChildren('图片不可用'))
    image.src = src
    frame.append(image)
  } else {
    frame.append('图片不可用')
  }
  return frame
}

function inputFiles(ctx, accept, multiple, handle) {
  const input = ctx.el('input')
  input.type = 'file'
  input.hidden = true
  input.accept = accept
  input.multiple = multiple
  input.addEventListener('change', () => {
    const files = [...input.files]
    input.value = ''
    if (files.length) handle(files)
  })
  return input
}

function editItem(ctx, music, item, refresh) {
  const { state, el } = ctx
  const list = music ? state.tracks : state.media
  const modal = dialog(ctx, music ? '编辑歌曲' : '编辑图片')
  const form = el('form', 'lib-form')
  const status = el('div', 'lib-message')
  status.setAttribute('role', 'alert')

  function field(label, value, multiline = false) {
    const wrap = el('label', 'lib-field')
    const control = el(multiline ? 'textarea' : 'input')
    control.value = value || ''
    if (multiline) control.rows = 6
    wrap.append(el('span', '', label), control)
    form.append(wrap)
    return control
  }

  const artwork = el('div', 'lib-artwork')
  form.append(artwork)
  const metadata = el('span', 'lib-file')
  form.append(metadata)
  let cover = item.cover
  if (music) {
    metadata.textContent = [item.file.name, 'MP3', size(item.file)].filter(Boolean).join(' · ')
    const choose = button(ctx, '选择封面', () => pickAsset(ctx, 'media', id => updateCover(id)))
    const clear = button(ctx, '移除封面', () => updateCover(''), 'lib-quiet')
    function updateCover(id) {
      cover = id
      clear.hidden = !cover
      artwork.replaceChildren(preview(ctx, id), choose, clear)
    }
    updateCover(cover)
  } else {
    const frame = preview(ctx, item.id, item.alt)
    const format = item.file?.type.split('/').pop().toUpperCase()
    const summary = item.file ? [format, size(item.file)].filter(Boolean).join(' · ') : '内置图片'
    metadata.textContent = summary
    const image = frame.querySelector('img')
    image?.addEventListener('load', () => {
      metadata.textContent = summary + ' · ' + image.naturalWidth + ' × ' + image.naturalHeight + ' 像素'
    }, { once: true })
    artwork.append(frame)
  }

  const name = field(music ? '歌名' : '图片名称', music ? item.title : item.name)
  name.required = true
  name.autofocus = true
  const info = field(music ? '歌手' : '替代文本（alt）', music ? item.artist : item.alt)
  info.placeholder = music ? '可选' : '简短描述画面，方便读屏用户理解'
  let lyrics
  if (music) {
    lyrics = field('歌词（可选）', item.lyrics, true)
    lyrics.placeholder = '粘贴歌词，或从本机读取 LRC'
    const lrc = inputFiles(ctx, '.lrc', false, async ([file]) => {
      setBusy(modal, true)
      try {
        lyrics.value = await readLyrics(file)
        status.textContent = '已读取 ' + file.name + '，保存后生效'
      } catch (error) {
        status.textContent = error.message
      } finally {
        setBusy(modal, false)
      }
    })
    form.append(lrc, button(ctx, '读取 LRC 文件', () => lrc.click(), 'lib-lrc'))
  }

  const usage = el('div', 'lib-note')
  const actions = el('div', 'lib-actions')
  const remove = button(ctx, '删除', () => {
    const confirm = dialog(ctx, '确认删除')
    const message = el('p', '', '删除「' + (music ? item.title : item.name) + '」后无法恢复。')
    const buttons = el('div', 'lib-actions')
    const cancel = button(ctx, '取消', () => confirm.close())
    cancel.autofocus = true
    buttons.append(cancel, button(ctx, '确认删除', async () => {
      confirm.close()
      await write(null)
    }, 'primary'))
    confirm.append(message, buttons)
    confirm.showModal()
  }, 'lib-remove')
  function checkUsage() {
    const refs = references(state, music, item.id)
    remove.disabled = refs.length > 0
    usage.textContent = refs.length
      ? '删除前请先解除 ' + refs.length + ' 处引用：' + refs.slice(0, 3).join('、') + (refs.length > 3 ? '…' : '')
      : '暂无引用'
    return remove.disabled
  }
  checkUsage()
  const submit = el('button', 'primary', '保存修改')
  submit.type = 'submit'
  actions.append(remove, button(ctx, '取消', () => modal.close()), submit)
  form.append(usage, status, actions)
  modal.append(form)

  async function write(next) {
    const index = list.indexOf(item)
    if (index < 0) {
      status.textContent = '素材已变更，请关闭后重新打开。'
      return
    }
    if (!next && checkUsage()) return
    setBusy(modal, true)
    const ok = await persist(ctx, [list, index, 1, next ? [next] : []])
    setBusy(modal, false)
    if (!ok) {
      status.textContent = saveError
      return
    }
    modal.close()
    refresh(next?.id)
    ctx.notice(next ? '修改已保存到本机' : '已从本地库删除')
  }

  form.addEventListener('submit', event => {
    event.preventDefault()
    if (!name.value.trim()) {
      status.textContent = music ? '请填写歌名' : '请填写图片名称'
      name.focus()
      return
    }
    if (music && new Blob([lyrics.value]).size > lyricLimit) {
      status.textContent = '歌词不能超过 256 KB'
      return
    }
    const fields = music
      ? { title: name.value.trim(), artist: info.value.trim(), lyrics: lyrics.value, cover }
      : { name: name.value.trim(), alt: info.value.trim() }
    write({ ...item, ...fields })
  })
  modal.showModal()
}

function library(host, ctx, music, select) {
  const { el, state } = ctx
  const items = music ? state.tracks : state.media
  const unit = music ? ' 首' : ' 张'
  const area = el('section', 'lib-area')
  const drop = el('div', 'lib-drop')
  const mark = el('span', music ? 'lib-record' : 'lib-prints')
  mark.setAttribute('aria-hidden', 'true')
  const intro = el('div', 'lib-intro')
  intro.append(
    el('strong', '', music ? '拖入 MP3 和同名 LRC' : '拖入图片，支持多选'),
    el('p', '', music
      ? 'MP3 每首 ≤ 30 MB · 歌词可选，UTF-8 ≤ 256 KB'
      : 'JPG、PNG、WebP · 每张 ≤ 10 MB，最多 3200 万像素'),
  )
  if (music) intro.append(el('p', '', '内嵌封面自动存入图片库，支持 JPG、PNG、WebP，每张 ≤ 10 MB。'))
  const input = inputFiles(ctx, music ? '.mp3,.lrc' : '.jpg,.jpeg,.png,.webp', true, importFiles)
  const choose = button(ctx, music ? '选择本机音乐' : '选择本机图片', () => input.click(), 'primary')
  drop.append(mark, intro, input, choose)
  const privacy = el('p', 'lib-note', '文件只保存在当前浏览器中，不会上传。每批最多 50 个文件、100 MB。')
  const status = el('div', 'lib-message')
  status.setAttribute('role', 'status')
  const bar = el('div', 'lib-bar')
  const count = el('h3')
  const search = el('input', 'lib-search')
  search.type = 'search'
  search.placeholder = music ? '搜索歌名或歌手' : '搜索图片名称或替代文本'
  search.setAttribute('aria-label', search.placeholder)
  search.autofocus = Boolean(select)
  bar.append(count, search)
  const results = el('div', music ? 'lib-tracks' : 'lib-images')
  area.append(drop, privacy, status, bar, results)
  host.append(area)

  function render(focusId) {
    const query = search.value.trim().toLowerCase()
    const visible = items.filter(item => {
      const text = music ? [item.title, item.artist] : [item.name, item.alt]
      return text.join(' ').toLowerCase().includes(query)
    })
    count.textContent = (query ? '找到 ' : '全部 ') + visible.length + unit
    results.querySelectorAll('audio').forEach(audio => audio.pause())
    results.replaceChildren()
    let focus
    if (!visible.length) {
      const empty = el('div', 'lib-empty')
      empty.append(el('strong', '', query ? '没有匹配项' : music ? '音乐库还是空的' : '图片库还是空的'))
      if (query) {
        empty.append(button(ctx, '清空搜索', () => {
          search.value = ''
          render()
          search.focus()
        }, 'lib-quiet'))
      } else {
        empty.append(el('p', '', music ? '导入后可以试听、添加封面和编辑歌词。' : '导入后可以补充替代文本，用作封面或插图。'))
      }
      results.append(empty)
    }
    for (const item of visible) {
      const label = music ? item.title : item.name
      const action = () => select ? select(item.id) : editItem(ctx, music, item, id => render(id || ''))
      const row = el('div', music ? 'lib-track' : 'lib-image')
      const name = el('strong', 'lib-name', label)
      name.title = label
      const details = el('span', 'lib-details')
      const fileSize = item.file ? size(item.file) : '内置'
      const target = button(ctx, select ? '选择' : '编辑', action, music ? '' : 'lib-tile')
      target.setAttribute('aria-label', (select ? '选择' : '编辑') + '「' + label + '」')
      if (focusId === item.id) focus = target
      if (music) {
        details.append(name, el('span', '', item.artist || '未填写歌手'),
          el('small', '', fileSize + ' · ' + (item.lyrics ? '有歌词' : '无歌词')))
        const audio = el('audio')
        audio.controls = true
        audio.preload = 'none'
        audio.setAttribute('aria-label', '试听「' + label + '」')
        const src = ctx.url(item.id)
        const player = el('div', 'lib-player')
        const unavailable = () => player.replaceChildren('无法播放此文件')
        if (src) {
          audio.addEventListener('error', unavailable)
          audio.addEventListener('play', () => {
            for (const other of results.querySelectorAll('audio')) {
              if (other !== audio) other.pause()
            }
          })
          audio.src = src
          player.append(audio)
        } else unavailable()
        row.append(preview(ctx, item.cover), details, player, target)
      } else {
        const meta = el('span', 'lib-meta')
        meta.append(el('span', '', fileSize + ' · ' + (item.alt ? '有描述' : '未填描述')),
          el('b', '', select ? '选择' : '编辑'))
        details.append(name, meta)
        target.replaceChildren(preview(ctx, item.id, item.alt), details)
        row.append(target)
      }
      results.append(row)
    }
    if (focusId !== undefined) (focus || search).focus()
  }

  async function importFiles(files) {
    const scope = select ? host : area
    if (!files.length || scope.hasAttribute('aria-busy')) return
    if (files.length > 50 || files.reduce((n, f) => n + f.size, 0) > 100 * MiB) {
      status.textContent = '本批超出限制，请分批导入（每批 50 个文件、100 MB 以内）。'
      return
    }
    setBusy(scope, true)
    status.textContent = '正在本机读取文件…'
    try {
      const { items: added, covers, errors } = await readBatch(files, music)
      if (!scope.isConnected || (select && !host.open)) return
      if (added.length) {
        const changes = [[items, 0, 0, added]]
        if (covers.length) changes.push([state.media, 0, 0, covers])
        if (!await persist(ctx, ...changes)) {
          status.textContent = saveError
          return
        }
        search.value = ''
        render()
      }
      status.replaceChildren(el('strong', '', added.length ? '已导入 ' + added.length + unit : '未导入文件'))
      if (covers.length) status.append('，已保存 ' + covers.length + ' 张内嵌封面')
      for (const error of errors) status.append(el('div', '', error))
    } finally {
      setBusy(scope, false)
    }
  }

  search.addEventListener('input', () => render())
  area.addEventListener('dragover', event => {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    drop.classList.add('lib-over')
  })
  area.addEventListener('dragleave', event => {
    if (!area.contains(event.relatedTarget)) drop.classList.remove('lib-over')
  })
  area.addEventListener('drop', event => {
    event.preventDefault()
    drop.classList.remove('lib-over')
    importFiles([...event.dataTransfer.files])
  })
  render()
}

export function mountLibrary(root, ctx, parts) {
  const music = parts[0] === 'music'
  const section = ctx.el('div', 'lib-page')
  section.append(ctx.el('h1', '', music ? '音乐库' : '图片库'))
  root.replaceChildren(section)
  library(section, ctx, music)
}

export function pickAsset(ctx, kind, onSelect) {
  const music = kind === 'music'
  const modal = dialog(ctx, music ? '选择音乐' : '选择图片', true)
  library(modal, ctx, music, id => {
    modal.close()
    onSelect(id)
  })
  modal.showModal()
}
