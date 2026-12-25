import { adminSessionReady, mountAdminPage } from '../../app/bootstrap'
import { OwnedArticleRepository, type ArticleSummary } from '../../content/article-repository'
import { BlogRepositoryClient } from '../../content/blog-repository-client'
import { GitDataClient } from '../../github/git-data-client'
import { GitHubClient } from '../../github/github-client'
import { PublishingStatusService, type PagesStatus, type PublishingStatus } from '../../publishing/status-service'
import { COPY } from '../../app/copy'
import { renderLocalDrafts } from './local-drafts'
import './styles.css'

const root = document.querySelector<HTMLElement>('#nc-root')
if (!root) throw new Error('Dashboard requires a #nc-root boundary')

const pagesLabels: Record<PagesStatus, string> = {
  queued: COPY.pages.queued,
  in_progress: COPY.pages.inProgress,
  success: COPY.pages.success,
  failure: COPY.pages.failure,
  unknown: COPY.pages.unknown,
}

function articleLink(article: ArticleSummary): string {
  return `/articles/editor/?path=${encodeURIComponent(article.path)}`
}

function renderRecentArticles(container: HTMLElement, articles: readonly ArticleSummary[]): void {
  container.replaceChildren()
  for (const article of articles.slice(0, 5)) {
    const item = document.createElement('li')
    const link = document.createElement('a')
    const metadata = document.createElement('p')
    const updated = document.createElement('time')
    link.href = articleLink(article)
    link.textContent = article.title
    metadata.textContent = COPY.dashboard.articleMeta(article.domain, article.subcategory, article.draft)
    updated.dateTime = article.updatedAt
    updated.textContent = new Date(article.updatedAt).toLocaleString('zh-CN')
    item.append(link, metadata, updated)
    container.append(item)
  }
  if (articles.length === 0) {
    const empty = document.createElement('li')
    empty.textContent = COPY.dashboard.empty
    container.append(empty)
  }
}

function renderStatus(container: HTMLElement, status: PublishingStatus): void {
  container.querySelector<HTMLElement>('[data-dashboard-pages]')!.textContent = pagesLabels[status.pages]
  container.querySelector<HTMLElement>('[data-dashboard-head]')!.textContent = status.previewHead === 'unknown' ? COPY.common.unavailable : status.previewHead
  container.querySelector<HTMLElement>('[data-dashboard-ahead]')!.textContent = status.previewHead === 'unknown' ? COPY.common.unavailable : String(status.aheadBy)
  container.querySelector<HTMLElement>('[data-dashboard-behind]')!.textContent = status.previewHead === 'unknown' ? COPY.common.unavailable : String(status.behindBy)
  const preview = container.querySelector<HTMLAnchorElement>('[data-dashboard-preview-link]')!
  preview.href = status.previewUrl
  preview.hidden = !__HAS_PREVIEW_DEPLOYMENT__ || status.pages !== 'success'
  container.querySelector<HTMLAnchorElement>('[data-dashboard-compare-link]')!.href = status.compareUrl
}

const session = await adminSessionReady
if (session?.kind === 'readonly' || session?.kind === 'writable') {
  const readonly = session.kind === 'readonly'
  root.innerHTML = `<section class="dashboard" aria-labelledby="dashboard-heading">
    <div class="dashboard__welcome">
      <div><p class="eyebrow">editor-preview</p><h2 id="dashboard-heading">${COPY.dashboard.heading}</h2><p>${COPY.dashboard.description}</p></div>
      ${readonly ? `<p class="dashboard__readonly" role="status">${COPY.dashboard.readonly}</p>` : ''}
    </div>
    <nav class="dashboard__quick-actions" data-dashboard-quick-actions aria-label="${COPY.dashboard.quickActions}">
      <a href="/articles/editor/">${COPY.dashboard.newArticle}</a>
      <a href="/media/">${COPY.dashboard.uploadMedia}</a>
      <a href="#publishing-status">${COPY.dashboard.checkPreview}</a>
    </nav>
    <section class="dashboard__local-drafts" aria-labelledby="dashboard-local-heading">
      <h3 id="dashboard-local-heading">${COPY.dashboard.localDrafts}</h3>
      <p>${COPY.dashboard.localDraftsHelp}</p>
      <div data-dashboard-local-drafts></div>
    </section>
    <section class="dashboard__summary" aria-label="${COPY.dashboard.summary}">
      <article><h3>${COPY.dashboard.drafts}</h3><p data-dashboard-drafts>${COPY.dashboard.reading}</p></article>
    </section>
    <section class="dashboard__publishing" id="publishing-status" aria-labelledby="dashboard-publishing-heading">
      <div class="dashboard__publishing-heading"><div><p class="eyebrow">editor-preview → main</p><h3 id="dashboard-publishing-heading">${COPY.dashboard.publishingStatus}</h3></div><p>${COPY.dashboard.description}</p></div>
      <div class="dashboard__publishing-grid">
        <article><h4>${COPY.dashboard.previewCommit}</h4><p data-dashboard-head>${COPY.common.verifying}</p></article>
        <article><h4>${COPY.dashboard.ahead}</h4><p data-dashboard-ahead>${COPY.common.verifying}</p></article>
        <article><h4>${COPY.dashboard.behind}</h4><p data-dashboard-behind>${COPY.common.verifying}</p></article>
        <article><h4>${COPY.dashboard.pagesStatus}</h4><p data-dashboard-pages>${COPY.common.verifying}</p></article>
      </div>
      <div class="dashboard__publishing-actions">
        <a hidden data-dashboard-preview-link href="https://preview.example.invalid" target="_blank" rel="noreferrer">${COPY.dashboard.openPreview}</a>
        <a data-dashboard-compare-link href="https://github.com/example-owner/example-blog/compare/main...editor-preview" target="_blank" rel="noreferrer">${COPY.dashboard.openCompare}</a>
      </div>
    </section>
    <section class="dashboard__recent" aria-labelledby="dashboard-recent-heading">
      <div><h3 id="dashboard-recent-heading">${COPY.dashboard.recent}</h3><a href="/articles/">${COPY.dashboard.viewAll}</a></div>
      <ul data-dashboard-recent><li>${COPY.dashboard.readingPreview}</li></ul>
    </section>
    <p class="dashboard__load-status" role="status" aria-live="polite" data-dashboard-load-status>${COPY.dashboard.loading}</p>
  </section>`
  mountAdminPage({ active: 'dashboard', title: COPY.dashboard.title, content: root })
  const localDrafts = root.querySelector<HTMLElement>('[data-dashboard-local-drafts]')!
  renderLocalDrafts(localDrafts)
  window.addEventListener('pageshow', () => renderLocalDrafts(localDrafts))
  window.addEventListener('storage', () => renderLocalDrafts(localDrafts))

  const repositoryClient = new BlogRepositoryClient(session.session)
  const permissionClient = new GitDataClient(session.session)
  const repository = new OwnedArticleRepository(repositoryClient, repositoryClient, () => permissionClient.checkWritePermission())
  const publishing = new PublishingStatusService(new GitHubClient(session.session))
  const [articlesResult, publishingResult] = await Promise.allSettled([repository.list(), publishing.load()])
  const loadStatus = root.querySelector<HTMLElement>('[data-dashboard-load-status]')!

  if (articlesResult.status === 'fulfilled') {
    renderRecentArticles(root.querySelector<HTMLElement>('[data-dashboard-recent]')!, articlesResult.value)
    root.querySelector<HTMLElement>('[data-dashboard-drafts]')!.textContent = String(articlesResult.value.filter(({ draft }) => draft).length)
  } else {
    renderRecentArticles(root.querySelector<HTMLElement>('[data-dashboard-recent]')!, [])
    root.querySelector<HTMLElement>('[data-dashboard-drafts]')!.textContent = COPY.common.unavailable
  }
  if (publishingResult.status === 'fulfilled') renderStatus(root, publishingResult.value)
  else {
    root.querySelector<HTMLElement>('[data-dashboard-pages]')!.textContent = pagesLabels.unknown
    root.querySelector<HTMLElement>('[data-dashboard-head]')!.textContent = COPY.common.unavailable
    root.querySelector<HTMLElement>('[data-dashboard-ahead]')!.textContent = COPY.common.unavailable
    root.querySelector<HTMLElement>('[data-dashboard-behind]')!.textContent = COPY.common.unavailable
  }
  loadStatus.textContent = articlesResult.status === 'fulfilled' && publishingResult.status === 'fulfilled'
    ? COPY.dashboard.updated
    : COPY.dashboard.partial
}
