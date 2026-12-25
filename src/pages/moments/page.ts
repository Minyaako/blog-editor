import { adminSessionReady, mountAdminPage } from '../../app/bootstrap'
import { COPY, mappedErrorMessage } from '../../app/copy'
import { BlogRepositoryClient } from '../../content/blog-repository-client'
import { OwnedArticleRepository } from '../../content/article-repository'
import { OwnedMomentRepository } from '../../content/moment-repository'
import { OwnedTagRepository } from '../../content/tag-repository'
import { GitDataClient } from '../../github/git-data-client'
import './styles.css'

const root = document.querySelector<HTMLElement>('#nc-root')
if (!root) throw new Error('Moment management requires a #nc-root boundary')

const session = await adminSessionReady
if (session?.kind === 'writable' || session?.kind === 'readonly') {
  const client = new BlogRepositoryClient(session.session)
  const permissionClient = new GitDataClient(session.session)
  const permission = () => permissionClient.checkWritePermission()
  const moments = new OwnedMomentRepository(client, client, permission)
  const articles = new OwnedArticleRepository(client, client, permission)
  const tags = new OwnedTagRepository(client, client, articles, moments, permission)
  const readonly = session.kind === 'readonly'
  const formatter = new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })

  root.innerHTML = `<section class="moment-management content-management" aria-labelledby="moment-list-title">
    <div class="moment-management__intro">
      <div><p class="eyebrow">editor-preview</p><h2 id="moment-list-title">${COPY.moments.heading}</h2><p>${COPY.moments.description}</p></div>
      <a class="primary-link" href="/moments/editor/">${COPY.moments.newMoment}</a>
    </div>
    <div id="moment-warnings" class="moment-management__warnings"></div>
    <p id="moment-status" class="moment-management__status" role="status" aria-live="polite">${COPY.moments.loading}</p>
    <div id="moment-list" class="moment-list"></div>
  </section>`
  mountAdminPage({ active: 'moments', title: COPY.moments.title, content: root })

  const list = root.querySelector<HTMLElement>('#moment-list')!
  const warnings = root.querySelector<HTMLElement>('#moment-warnings')!
  const status = root.querySelector<HTMLElement>('#moment-status')!

  try {
    const ref = await moments.captureCreateBase()
    const [{ moments: items, warnings: parseWarnings }, tagList] = await Promise.all([moments.scan(ref), tags.list(ref)])
    const tagLabels = new Map(tagList.map((tag) => [tag.id, tag.label] as const))

    warnings.replaceChildren(...parseWarnings.map((warning) => {
      const item = document.createElement('p')
      item.className = 'moment-warning'
      item.setAttribute('role', 'alert')
      item.textContent = COPY.moments.warning(warning.path)
      return item
    }))

    list.replaceChildren()
    for (const moment of items) {
      const card = document.createElement('article')
      card.className = 'moment-card'
      const title = document.createElement('h3')
      title.textContent = moment.title || moment.excerpt || COPY.moments.untitled
      const meta = document.createElement('p')
      meta.className = 'moment-card__meta'
      meta.textContent = `${COPY.moments.publishedAt} · ${formatter.format(new Date(moment.publishedAt))}`
      const tagsLine = document.createElement('p')
      tagsLine.className = 'moment-card__tags'
      tagsLine.textContent = `${COPY.moments.tags} · ${moment.tags.map((tag) => tagLabels.get(tag) ?? tag).join(' · ') || COPY.common.none}`
      const excerpt = document.createElement('p')
      excerpt.className = 'moment-card__excerpt'
      excerpt.textContent = moment.excerpt
      const actions = document.createElement('div')
      actions.className = 'moment-card__actions'
      const edit = document.createElement('a')
      edit.href = `/moments/editor/?${new URLSearchParams({ path: moment.path }).toString()}`
      edit.textContent = COPY.common.edit
      edit.setAttribute('aria-label', COPY.moments.editLabel(moment.title || moment.id))
      actions.append(edit)
      if (moment.pinned) {
        const badge = document.createElement('span')
        badge.className = 'badge'
        badge.textContent = COPY.moments.pinned
        actions.prepend(badge)
      }
      card.append(title, meta, tagsLine, excerpt, actions)
      list.append(card)
    }

    if (items.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'moment-list__empty'
      empty.textContent = COPY.moments.empty
      list.append(empty)
    }

    status.textContent = COPY.moments.loaded(items.length, readonly)
  } catch (error) {
    status.textContent = mappedErrorMessage(error, COPY.errors.momentsLoad)
  }
}
