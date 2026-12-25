import { COPY } from '../../app/copy'
import { loadArticleDraft, loadArticleDraftIndex } from '../articles/editor/editor-drafts'

const scope = 'example-owner/example-blog:editor-preview:'

export interface ResumableArticleDraft {
  readonly title: string
  readonly href: string
  readonly savedAt: string
}

// The index may outlive a cleared/corrupt payload. Only link to drafts the editor
// can actually restore, using the origin identity rather than an edited file ID.
export function loadResumableArticleDrafts(): readonly ResumableArticleDraft[] {
  const seen = new Set<string>()
  const drafts: ResumableArticleDraft[] = []
  for (const entry of loadArticleDraftIndex()) {
    if (seen.has(entry.originKey)) continue
    seen.add(entry.originKey)
    const isNew = entry.originKey === `${scope}new-article`
    if (!isNew && entry.originKey !== `${scope}${entry.documentPath}`) continue
    const draft = loadArticleDraft(entry.originKey)
    if (!draft || !Number.isFinite(Date.parse(draft.savedAt))) continue
    drafts.push({
      title: typeof draft.document.frontmatter.title === 'string' && draft.document.frontmatter.title.trim()
        ? draft.document.frontmatter.title : COPY.dashboard.untitledLocalDraft,
      href: isNew ? '/articles/editor/' : `/articles/editor/?path=${encodeURIComponent(entry.documentPath)}`,
      savedAt: draft.savedAt,
    })
  }
  return drafts.sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt))
}

export function renderLocalDrafts(container: HTMLElement): void {
  const drafts = loadResumableArticleDrafts()
  container.replaceChildren()
  if (!drafts.length) {
    const empty = document.createElement('p')
    empty.textContent = COPY.dashboard.noLocalDrafts
    container.append(empty)
    return
  }
  const list = document.createElement('ul')
  const more = document.createElement('button')
  more.type = 'button'
  more.textContent = COPY.dashboard.moreLocalDrafts
  let visible = 0
  const appendPage = () => {
    for (const draft of drafts.slice(visible, visible + 5)) {
      const item = document.createElement('li')
      const link = document.createElement('a')
      link.href = draft.href
      link.textContent = COPY.dashboard.resumeDraft(draft.title)
      const time = document.createElement('time')
      time.dateTime = draft.savedAt
      time.textContent = COPY.dashboard.localDraftTime(new Date(draft.savedAt).toLocaleString('zh-CN'))
      item.append(link, time)
      list.append(item)
    }
    visible += 5
    more.hidden = visible >= drafts.length
  }
  more.addEventListener('click', () => {
    const previousCount = list.children.length
    appendPage()
    list.children[previousCount]?.querySelector('a')?.focus()
  })
  appendPage()
  container.append(list, more)
}
