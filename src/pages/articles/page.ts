import { adminSessionReady } from '../../app/bootstrap'
import { mountAdminPage } from '../../app/bootstrap'
import { BlogRepositoryClient } from '../../content/blog-repository-client'
import {
  OwnedArticleRepository,
  type ArticleSummary,
} from '../../content/article-repository'
import { GitDataClient } from '../../github/git-data-client'
import { showArticleDeleteDialog } from './delete-dialog'
import './styles.css'
import { COPY, mappedErrorMessage } from '../../app/copy'

const previewUrl = 'https://github.com/example-owner/example-blog/tree/editor-preview'
const root = document.querySelector<HTMLElement>('#nc-root')
if (!root) throw new Error('Article management requires a #nc-root boundary')

const session = await adminSessionReady
if (session?.kind === 'writable' || session?.kind === 'readonly') {
  const client = new BlogRepositoryClient(session.session)
  const permissionClient = new GitDataClient(session.session)
  const repository = new OwnedArticleRepository(client, client, () => permissionClient.checkWritePermission())
  const readonly = session.kind === 'readonly'

  root.innerHTML = `<section class="article-management content-management" aria-labelledby="article-list-title">
    <div class="article-management__intro">
      <div><p class="eyebrow">editor-preview</p><h2 id="article-list-title">${COPY.articles.heading}</h2><p>${COPY.articles.description}</p></div>
      <a class="primary-link" href="/articles/editor/">${COPY.articles.newArticle}</a>
    </div>
    <div class="article-filters" aria-label="${COPY.articles.filters}">
      <label>${COPY.articles.search} <input id="article-search" type="search" placeholder="${COPY.articles.searchPlaceholder}"></label>
      <label>${COPY.articles.domain} <select id="article-domain"><option value="">${COPY.articles.allDomains}</option><option value="academic">${COPY.articles.academic}</option><option value="engineering">${COPY.articles.engineering}</option><option value="life">${COPY.articles.life}</option><option value="games">${COPY.articles.games}</option></select></label>
      <label>${COPY.articles.state} <select id="article-status"><option value="">${COPY.articles.allStates}</option><option value="draft">${COPY.articles.draft}</option><option value="published">${COPY.articles.published}</option></select></label>
    </div>
    <div id="article-warnings"></div>
    <p id="article-page-status" class="article-page-status" role="status" aria-live="polite">${COPY.articles.loading}</p>
    <div id="article-list" class="article-list"></div>
  </section>`
  mountAdminPage({ active: 'articles', title: COPY.articles.title, content: root })

  const list = root.querySelector<HTMLElement>('#article-list')!
  const warnings = root.querySelector<HTMLElement>('#article-warnings')!
  const status = root.querySelector<HTMLElement>('#article-page-status')!
  const search = root.querySelector<HTMLInputElement>('#article-search')!
  const domain = root.querySelector<HTMLSelectElement>('#article-domain')!
  const draftStatus = root.querySelector<HTMLSelectElement>('#article-status')!
  let articles: readonly ArticleSummary[] = []

  const entrySlug = (path: string) => path.slice(path.lastIndexOf('/') + 1, -'.mdx'.length)
  const searchable = (article: ArticleSummary) => [article.title, article.path, article.domain, article.subcategory, ...article.tags, ...article.mediaIds].join(' ').toLocaleLowerCase()
  const render = () => {
    const query = search.value.trim().toLocaleLowerCase()
    const visible = articles.filter((article) => (!query || searchable(article).includes(query))
      && (!domain.value || article.domain === domain.value)
      && (!draftStatus.value || (draftStatus.value === 'draft') === article.draft))
    list.replaceChildren()
    for (const article of visible) {
      const card = document.createElement('article')
      card.className = 'article-card'
      const heading = document.createElement('h3')
      heading.textContent = article.title
      const meta = document.createElement('p')
      meta.className = 'article-card__meta'
      meta.textContent = `${article.domain} · ${article.subcategory}`
      const state = document.createElement('span')
      state.className = article.draft ? 'badge badge--draft' : 'badge'
      state.textContent = article.draft ? COPY.articles.draft : COPY.articles.published
      const updated = document.createElement('time')
      updated.dateTime = article.updatedAt
      updated.textContent = COPY.articles.updatedAt(new Date(article.updatedAt).toLocaleString('zh-CN'))
      const tags = document.createElement('p')
      tags.className = 'article-card__tags'
      tags.textContent = article.tags.length ? article.tags.map((tag) => `#${tag}`).join(' ') : COPY.articles.noTags
      const actions = document.createElement('div')
      actions.className = 'article-card__actions'
      const edit = document.createElement('a')
      edit.href = `/articles/editor/?path=${encodeURIComponent(article.path)}`
      edit.textContent = COPY.common.edit
      edit.setAttribute('aria-label', COPY.articles.editLabel(article.title))
      const remove = document.createElement('button')
      remove.type = 'button'
      remove.textContent = COPY.common.remove
      remove.setAttribute('aria-label', COPY.articles.removeLabel(article.title))
      remove.dataset.adminWrite = ''
      remove.disabled = readonly
      remove.title = readonly ? COPY.session.readonlyControl : COPY.articles.removeTitle
      remove.addEventListener('click', async () => {
        status.textContent = COPY.articles.prepareDelete
        try {
          const plan = await repository.planDelete(article.path)
          status.textContent = COPY.articles.planReady(plan.expectedParent)
          showArticleDeleteDialog({
            plan,
            async onConfirm(text) {
              const result = await repository.delete(plan, text)
              status.replaceChildren(document.createTextNode(COPY.articles.deleted(result.commit)))
              const link = document.createElement('a')
              link.href = previewUrl
              link.target = '_blank'
              link.rel = 'noreferrer'
              link.textContent = COPY.articles.viewPreview
              status.append(link)
              articles = articles.filter(({ path }) => path !== article.path)
              render()
            },
          })
        } catch (error) {
          status.textContent = mappedErrorMessage(error, COPY.errors.deletePrepare)
        }
      })
      actions.append(edit, remove)
      card.append(heading, meta, state, updated, tags, actions)
      list.append(card)
    }
    if (visible.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'article-list__empty'
      empty.textContent = COPY.articles.empty
      list.append(empty)
    }
  }
  search.addEventListener('input', render)
  domain.addEventListener('change', render)
  draftStatus.addEventListener('change', render)

  try {
    articles = await repository.list()
    warnings.replaceChildren(...repository.warnings.map((warning) => {
      const item = document.createElement('p')
      item.className = 'article-warning'
      item.setAttribute('role', 'alert')
      item.textContent = COPY.articles.warning(warning.path)
      return item
    }))
    status.textContent = COPY.articles.loaded(articles.length, readonly)
    render()
  } catch (error) {
    status.textContent = mappedErrorMessage(error, COPY.errors.articlesLoad)
  }
}
