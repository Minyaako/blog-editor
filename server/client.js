const button = document.querySelector('#signin')
const message = document.querySelector('#message')
const link = document.querySelector('#demo')
try {
  localStorage.removeItem('sveltia-cms.user')
  const { auth, demo, signedIn } = await (await fetch('/login/config')).json()
  document.querySelector('form').hidden = !signedIn
  link.href = demo
  button.disabled = false
  button.onclick = () => {
    const url = new URL('/auth', auth)
    url.search = new URLSearchParams({ provider: 'github', site_id: location.host, scope: 'public_repo' })
    const popup = window.open(url.href, '_blank', 'popup,width=640,height=760')
    if (!popup) {
      message.textContent = '请允许弹窗后再登录。'
      return
    }
    button.disabled = true
    message.textContent = '正在等待 GitHub 授权…'
    const deadline = Date.now() + 300000
    const timer = setInterval(() => {
      if (popup.closed || Date.now() > deadline) finish('授权已结束，请重新登录。')
    }, 1000)
    function finish(text) {
      clearInterval(timer)
      window.removeEventListener('message', receive)
      button.disabled = false
      message.textContent = text
    }
    async function receive(event) {
      if (event.origin !== auth || event.source !== popup || typeof event.data !== 'string') return
      if (event.data === 'authorizing:github') return popup.postMessage(event.data, auth)
      if (!event.data.startsWith('authorization:github:')) return
      finish('正在确认账号…')
      button.disabled = true
      popup.close()
      try {
        const prefix = 'authorization:github:success:'
        if (!event.data.startsWith(prefix)) throw Error()
        const { token } = JSON.parse(event.data.slice(prefix.length))
        const response = await fetch('/session/login', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
        })
        if (!response.ok) throw Error()
        const result = await response.json()
        if (result.owner === true) location.replace('/')
        else if (result.guest === true) location.replace(demo)
        else throw Error()
      } catch { finish('登录未完成，请重试或直接体验。') }
    }
    window.addEventListener('message', receive)
  }
} catch { message.textContent = '无法加载登录配置，请允许本地存储并刷新。' }
