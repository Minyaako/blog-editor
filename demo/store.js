function example(id, title, body, domain, day, tags, cover = '') {
  return { id, title, body, domain, updated: new Date(Date.now() - day * 86400000).toISOString(),
    tags, cover, published: true, gallery: [], track: '' }
}

export function initialState() {
  return {
    siteTitle: '湖畔来信', author: '小满', showPlayer: true, theme: 'system',
    tags: ['旅行', '随笔', '前端', '读书', '独立游戏'],
    posts: [
      example('lake', '等一班开往湖边的车', '列车驶出隧道时，整个车厢都亮了起来。窗外是湖，湖边有一间红顶的小屋。\n\n## 傍晚的站台\n\n我在这里下车，只带了一本**空白笔记**和一支铅笔。\n\n<MediaFigure media="shore" alt="山间的湖与红顶小屋" layout="wide" />\n\n> 往回走的时候，记得看一眼水面。\n\n最后一班车在 ||晚上七点|| 开走。', 'life', 0, ['旅行', '随笔'], 'shore'),
      example('layout', '给长文章留一点呼吸的空间', '## 先从行长开始\n\n试着把阅读栏调到每行三十多个汉字。\n\n| 设备 | 排版 |\n| --- | --- |\n| 手机 | 单栏 |\n| 桌面 | 图文并排 |', 'engineering', 1, ['前端']),
      example('light', '读书笔记 · 光与距离', '如果光源与观察者之间的距离翻倍，照度将降到原来的四分之一。\n\n$$\nI = P / (4 \\pi r^2)\n$$', 'academic', 3, ['读书']),
      example('save', '把存档留在夏天', '有些游戏的结尾，我总会留一个存档。\n\n- 海边小站\n- 暮色里的便利店\n- 那封没寄出的信', 'games', 7, ['独立游戏']),
    ],
    moments: [{ ...example('dusk', '黄昏散步', '在对岸看到了今天最后一束阳光。', 'life', 0, ['随笔']), gallery: ['shore'] }],
    media: [{ id: 'shore', name: '落日与湖畔小屋', alt: '山间的湖与红顶小屋', file: null, src: './landscape.svg' }],
    tracks: [], drafts: {}, revision: 0,
  }
}

export async function openStore() {
  const database = await new Promise((resolve, reject) => {
    const request = indexedDB.open('minyako-local-demo-v1', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('workspace')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const state = await new Promise((resolve, reject) => {
    const request = database.transaction('workspace').objectStore('workspace').get('data')
    request.onsuccess = () => resolve(request.result ?? initialState())
    request.onerror = () => reject(request.error)
  })
  let queue = Promise.resolve()
  function save() {
    const snapshot = structuredClone(state)
    const write = () => new Promise((resolve, reject) => {
      const transaction = database.transaction('workspace', 'readwrite')
      const store = transaction.objectStore('workspace')
      const read = store.get('data')
      let conflict = false
      read.onsuccess = () => {
        if ((read.result?.revision ?? 0) !== state.revision) {
          conflict = true
          transaction.abort()
          return
        }
        snapshot.revision = state.revision + 1
        store.put(snapshot, 'data')
      }
      transaction.oncomplete = () => { state.revision = snapshot.revision; resolve(true) }
      transaction.onabort = () => reject(new Error(conflict
        ? '其他标签页已更新内容。请复制未保存的修改后刷新。'
        : '本机保存失败，请检查浏览器存储空间。'))
    })
    const result = queue.then(write)
    queue = result.catch(() => {})
    return result
  }
  return { state, save }
}
