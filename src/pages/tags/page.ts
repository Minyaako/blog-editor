import { adminSessionReady, mountAdminPage } from '../../app/bootstrap'
import { GitDataClient } from '../../github/git-data-client'
import { BlogRepositoryClient } from '../../content/blog-repository-client'
import { OwnedArticleRepository } from '../../content/article-repository'
import { OwnedMomentRepository } from '../../content/moment-repository'
import {
  OwnedTagRepository,
  TagRepositoryError,
} from '../../content/tag-repository'
import type { TagRecord } from '../../contracts/tag'
import './styles.css'
import { COPY, mappedErrorMessage } from '../../app/copy'

const root = document.querySelector<HTMLElement>('#nc-root')
if (!root) throw new Error('Tag library requires a #nc-root boundary')

const session = await adminSessionReady
if (session?.kind === 'writable' || session?.kind === 'readonly') {
  const client = new BlogRepositoryClient(session.session)
  const permissionClient = new GitDataClient(session.session)
  const permission = () => permissionClient.checkWritePermission()
  const articles = new OwnedArticleRepository(client, client, permission)
  const moments = new OwnedMomentRepository(client, client, permission)
  const repository = new OwnedTagRepository(client, client, articles, moments, permission)
  const readonly = session.kind === 'readonly'

  root.innerHTML = `<section class="tag-library" aria-labelledby="tag-library-title">
    <div class="tag-library__intro">
      <div><p class="eyebrow">editor-preview</p><h2 id="tag-library-title">${COPY.tags.heading}</h2><p>${COPY.tags.description}</p></div>
      <a class="tag-library__editor-link" href="/articles/editor/">${COPY.tags.back}</a>
    </div>
    <div class="tag-library__toolbar">
      <label>${COPY.tags.search} <input id="tag-search" type="search" placeholder="${COPY.tags.searchPlaceholder}"></label>
      <button id="tag-create" type="button" data-admin-write>${COPY.tags.create}</button>
    </div>
    <p id="tag-status" role="status" aria-live="polite">${COPY.tags.loading}</p>
    <div id="tag-list" class="tag-list"></div>
    <dialog id="tag-editor" class="tag-editor" aria-labelledby="tag-editor-title">
      <form method="dialog" id="tag-form">
        <div class="tag-editor__heading"><h3 id="tag-editor-title">${COPY.tags.create}</h3><button type="button" id="tag-editor-close" aria-label="${COPY.tags.close}">×</button></div>
        <label>${COPY.tags.id} <input id="tag-id" name="id" required pattern="[a-z0-9]+(?:-[a-z0-9]+)*" autocomplete="off"></label>
        <p class="tag-editor__hint">${COPY.tags.idHint}</p>
        <label>${COPY.tags.label} <input id="tag-label" name="label" required></label>
        <label>${COPY.tags.aliases} <input id="tag-aliases" name="aliases" placeholder="${COPY.tags.aliasesPlaceholder}"></label>
        <label>${COPY.tags.descriptionLabel} <textarea id="tag-description" name="description" required></textarea></label>
        <div class="tag-editor__actions"><button type="button" id="tag-editor-cancel">${COPY.common.cancel}</button><button type="submit" id="tag-editor-submit" data-admin-write>${COPY.tags.saveNew}</button></div>
      </form>
    </dialog>
  </section>`
  mountAdminPage({ active: 'tags', title: COPY.tags.title, content: root })

  const list = root.querySelector<HTMLElement>('#tag-list')!
  const status = root.querySelector<HTMLElement>('#tag-status')!
  const search = root.querySelector<HTMLInputElement>('#tag-search')!
  const create = root.querySelector<HTMLButtonElement>('#tag-create')!
  const dialog = root.querySelector<HTMLDialogElement>('#tag-editor')!
  const form = root.querySelector<HTMLFormElement>('#tag-form')!
  const title = root.querySelector<HTMLElement>('#tag-editor-title')!
  const idInput = root.querySelector<HTMLInputElement>('#tag-id')!
  const labelInput = root.querySelector<HTMLInputElement>('#tag-label')!
  const aliasesInput = root.querySelector<HTMLInputElement>('#tag-aliases')!
  const descriptionInput = root.querySelector<HTMLTextAreaElement>('#tag-description')!
  const submit = root.querySelector<HTMLButtonElement>('#tag-editor-submit')!
  let tags: readonly TagRecord[] = []
  let editingId: string | null = null

  const aliasesFromInput = () => aliasesInput.value.split(/[,\n]/).map((alias) => alias.trim()).filter(Boolean)
  const closeEditor = () => dialog.close()
  const openEditor = (tag?: TagRecord) => {
    editingId = tag?.id ?? null
    title.textContent = tag ? COPY.tags.editTitle(tag.id) : COPY.tags.create
    idInput.value = tag?.id ?? ''
    idInput.readOnly = Boolean(tag)
    labelInput.value = tag?.label ?? ''
    aliasesInput.value = tag?.aliases.join(', ') ?? ''
    descriptionInput.value = tag?.description ?? ''
    submit.textContent = tag ? COPY.tags.saveEdit : COPY.tags.saveNew
    submit.disabled = readonly
    dialog.showModal()
    ;(tag ? labelInput : idInput).focus()
  }

  const searchable = (tag: TagRecord) => [tag.id, tag.label, ...tag.aliases, tag.description].join(' ').toLocaleLowerCase()
  const render = () => {
    const query = search.value.trim().toLocaleLowerCase()
    const visible = tags.filter((tag) => !query || searchable(tag).includes(query))
    list.replaceChildren()
    for (const tag of visible) {
      const card = document.createElement('article')
      card.className = 'tag-card'
      const heading = document.createElement('div')
      heading.className = 'tag-card__heading'
      const label = document.createElement('h3')
      label.textContent = tag.label
      const id = document.createElement('code')
      id.textContent = tag.id
      heading.append(label, id)
      const aliases = document.createElement('p')
      aliases.className = 'tag-card__aliases'
      aliases.textContent = tag.aliases.length ? COPY.tags.aliasesText(tag.aliases.join('、')) : COPY.tags.noAliases
      const description = document.createElement('p')
      description.textContent = tag.description
      const references = document.createElement('div')
      references.className = 'tag-card__references'
      const actions = document.createElement('div')
      actions.className = 'tag-card__actions'
      const edit = document.createElement('button')
      edit.type = 'button'
      edit.textContent = COPY.common.edit
      edit.setAttribute('aria-label', COPY.tags.editLabel(tag.id))
      edit.dataset.adminWrite = ''
      edit.disabled = readonly
      edit.addEventListener('click', () => openEditor(tag))
      const inspect = document.createElement('button')
      inspect.type = 'button'
      inspect.textContent = COPY.tags.inspect
      inspect.setAttribute('aria-label', COPY.tags.inspectLabel(tag.id))
      inspect.addEventListener('click', async () => {
        references.textContent = COPY.tags.referencesLoading
        try {
          const content = await repository.references(tag.id)
          references.replaceChildren()
          if (content.length === 0) references.textContent = COPY.tags.noReferences
          for (const reference of content) {
            const item = document.createElement('p')
            item.textContent = `${reference.title} · ${reference.path}`
            references.append(item)
          }
        } catch (error) {
          references.textContent = mappedErrorMessage(error, COPY.errors.tagReferences)
        }
      })
      const remove = document.createElement('button')
      remove.type = 'button'
      remove.textContent = COPY.common.remove
      remove.setAttribute('aria-label', COPY.tags.removeLabel(tag.id))
      remove.dataset.adminWrite = ''
      remove.disabled = readonly
      remove.addEventListener('click', async () => {
        if (!window.confirm(COPY.tags.removeConfirm(tag.id))) return
        status.textContent = COPY.tags.checkingReferences(tag.id)
        try {
          const result = await repository.delete(tag.id)
          status.textContent = COPY.tags.deleted(tag.id, result.commit)
          tags = tags.filter(({ id: candidate }) => candidate !== tag.id)
          render()
        } catch (error) {
          if (error instanceof TagRepositoryError && error.code === 'TAG_DELETE_REFERENCED') {
            references.replaceChildren()
            for (const reference of error.references ?? []) {
              const item = document.createElement('p')
              item.textContent = `${reference.title} · ${reference.path}`
              references.append(item)
            }
            status.textContent = COPY.tags.referenced(tag.id, error.references?.length ?? 0)
            return
          }
          status.textContent = mappedErrorMessage(error, COPY.errors.tagDelete)
        }
      })
      actions.append(edit, inspect, remove)
      card.append(heading, aliases, description, references, actions)
      list.append(card)
    }
    if (visible.length === 0) {
      const empty = document.createElement('p')
      empty.textContent = COPY.tags.empty
      list.append(empty)
    }
  }

  search.addEventListener('input', render)
  create.disabled = readonly
  create.addEventListener('click', () => openEditor())
  root.querySelector<HTMLButtonElement>('#tag-editor-close')!.addEventListener('click', closeEditor)
  root.querySelector<HTMLButtonElement>('#tag-editor-cancel')!.addEventListener('click', closeEditor)
  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    if (!form.reportValidity()) return
    submit.disabled = true
    try {
      const fields = {
        label: labelInput.value.trim(),
        aliases: aliasesFromInput(),
        description: descriptionInput.value.trim(),
      }
      const result = editingId
        ? await repository.update(editingId, fields)
        : await repository.create({ id: idInput.value.trim(), ...fields })
      tags = await repository.list()
      closeEditor()
      render()
      status.textContent = COPY.tags.saved(result.commit)
    } catch (error) {
      status.textContent = mappedErrorMessage(error, COPY.errors.tagSave)
    } finally {
      submit.disabled = readonly
    }
  })

  try {
    tags = await repository.list()
    render()
    status.textContent = COPY.tags.loaded(tags.length, readonly)
  } catch (error) {
    status.textContent = mappedErrorMessage(error, COPY.errors.tagsLoad)
  }
}
