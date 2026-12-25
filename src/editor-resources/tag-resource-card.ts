import { COPY, mappedErrorMessage } from '../app/copy'
import { TAG_ID_PATTERN, type TagRecord } from '../contracts/tag'
import type { TagRepository } from '../content/tag-repository'
import { searchOwnedTags, toggleTagSelection } from '../pages/articles/editor/editor-toolbar'
import type { ResourceCommit } from './contracts'
import type { EditorResourceCardHandle, EditorResourceModule } from './editor-resource-host'
import './resource-cards.css'

export interface TagResourceCardOptions {
  readonly repository: Pick<TagRepository, 'list' | 'create'>
  readonly expectedParent: string
  readonly selected: readonly string[]
  readonly readonly: boolean
  readonly signal: AbortSignal
  readonly onCommit: (receipt: ResourceCommit<TagRecord>) => void | Promise<void>
  readonly onConfirm: (tagIds: readonly string[]) => void | Promise<void>
  readonly onCancel: () => void
}

export type TagResourceCardHostProps = Omit<
  TagResourceCardOptions,
  'signal' | 'onCommit' | 'onConfirm' | 'onCancel'
>

let nextCardId = 0

function createElement<K extends keyof HTMLElementTagNameMap>(
  tagName: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tagName)
  element.className = className
  return element
}

function copyTag(tag: TagRecord): TagRecord {
  return { ...tag, aliases: [...tag.aliases] }
}

function sameSelection(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

function labeledField(
  text: string,
  control: HTMLInputElement | HTMLTextAreaElement,
): HTMLLabelElement {
  const label = createElement('label', 'editor-resource-card__field')
  const name = document.createElement('span')
  name.textContent = text
  label.append(name, control)
  return label
}

export function mountTagResourceCard(
  target: HTMLElement,
  options: TagResourceCardOptions,
): EditorResourceCardHandle {
  const cardId = `tag-resource-card-${++nextCardId}`
  const element = createElement('section', 'editor-resource-card editor-resource-card--tags')
  const toolbar = createElement('div', 'editor-resource-card__toolbar')
  const search = document.createElement('input')
  const status = createElement('p', 'editor-resource-card__status')
  const alert = createElement('p', 'editor-resource-card__alert')
  const selector = createElement('fieldset', 'editor-resource-card__selector')
  const selectorLegend = createElement('legend', 'editor-resource-card__legend')
  const list = createElement('div', 'editor-resource-card__list')
  const readonlyNotice = createElement('p', 'editor-resource-card__readonly')
  const form = createElement('form', 'editor-resource-card__create')
  const createFields = createElement('fieldset', 'editor-resource-card__create-fields')
  const createLegend = createElement('legend', 'editor-resource-card__legend')
  const idInput = document.createElement('input')
  const idHint = createElement('p', 'editor-resource-card__hint')
  const labelInput = document.createElement('input')
  const aliasesInput = document.createElement('input')
  const descriptionInput = document.createElement('textarea')
  const createActions = createElement('div', 'editor-resource-card__create-actions')
  const createButton = document.createElement('button')
  const actions = createElement('div', 'editor-resource-card__actions')
  const cancelButton = document.createElement('button')
  const confirmButton = document.createElement('button')
  const statusId = `${cardId}-status`
  const idHintId = `${cardId}-id-hint`

  element.setAttribute('aria-label', COPY.resourceCards.tag.label)
  element.setAttribute('aria-describedby', statusId)
  search.type = 'search'
  search.name = 'tag-search'
  search.autocomplete = 'off'
  search.placeholder = COPY.tags.searchPlaceholder
  toolbar.append(labeledField(COPY.tags.search, search))

  status.id = statusId
  status.setAttribute('role', 'status')
  status.setAttribute('aria-live', 'polite')
  status.setAttribute('aria-atomic', 'true')
  status.textContent = COPY.tags.loading
  alert.setAttribute('role', 'alert')
  alert.setAttribute('aria-atomic', 'true')

  selectorLegend.textContent = COPY.resourceCards.tag.list
  selector.append(selectorLegend, list)
  readonlyNotice.textContent = COPY.resourceCards.tag.readonly
  readonlyNotice.hidden = !options.readonly

  form.dataset.tagCreateForm = ''
  createLegend.textContent = COPY.resourceCards.tag.createHeading
  idInput.type = 'text'
  idInput.name = 'id'
  idInput.required = true
  idInput.pattern = TAG_ID_PATTERN.source
  idInput.autocomplete = 'off'
  idInput.setAttribute('aria-describedby', idHintId)
  idHint.id = idHintId
  idHint.textContent = COPY.tags.idHint
  labelInput.type = 'text'
  labelInput.name = 'label'
  labelInput.required = true
  aliasesInput.type = 'text'
  aliasesInput.name = 'aliases'
  aliasesInput.placeholder = COPY.tags.aliasesPlaceholder
  descriptionInput.name = 'description'
  descriptionInput.required = true
  createButton.type = 'submit'
  createButton.dataset.resourcePrimary = ''
  createButton.textContent = COPY.resourceCards.tag.create
  createActions.append(createButton)
  createFields.append(
    createLegend,
    labeledField(COPY.tags.id, idInput),
    idHint,
    labeledField(COPY.tags.label, labelInput),
    labeledField(COPY.tags.aliases, aliasesInput),
    labeledField(COPY.tags.descriptionLabel, descriptionInput),
    createActions,
  )
  form.append(createFields)

  cancelButton.type = 'button'
  cancelButton.dataset.resourceAction = 'cancel'
  cancelButton.textContent = COPY.common.cancel
  confirmButton.type = 'button'
  confirmButton.dataset.resourceAction = 'confirm'
  confirmButton.dataset.resourcePrimary = ''
  confirmButton.textContent = COPY.resourceCards.tag.confirm
  actions.append(cancelButton, confirmButton)
  element.append(toolbar, status, alert, selector, readonlyNotice, form, actions)
  target.append(element)

  const initialSelection = [...options.selected]
  const createControls = [idInput, labelInput, aliasesInput, descriptionInput, createButton]
  let tags: TagRecord[] = []
  let selectedIds = [...initialSelection]
  let currentParent = options.expectedParent
  let query = ''
  let loading = true
  let creating = false
  let confirming = false
  let destroyed = false

  const isActive = () => !destroyed && !options.signal.aborted
  const setError = (message: string) => {
    if (isActive()) alert.textContent = message
  }
  const clearError = () => {
    if (isActive()) alert.textContent = ''
  }
  const setControlValidity = (
    control: HTMLInputElement | HTMLTextAreaElement,
    message = '',
  ) => {
    control.setCustomValidity(message)
    if (message) control.setAttribute('aria-invalid', 'true')
    else control.removeAttribute('aria-invalid')
  }
  const updateAvailability = () => {
    const createDisabled = options.readonly || loading || creating || options.signal.aborted || destroyed
    for (const control of createControls) control.disabled = createDisabled
    confirmButton.disabled = creating || confirming || options.signal.aborted || destroyed
    search.disabled = options.signal.aborted || destroyed
    for (const checkbox of list.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) {
      checkbox.disabled = options.signal.aborted || destroyed
    }
  }
  const announceSelection = () => {
    if (!creating && !confirming && isActive()) {
      status.textContent = COPY.resourceCards.tag.selected(selectedIds.length)
    }
  }
  const renderTags = () => {
    if (!isActive()) return
    list.replaceChildren()
    const visibleTags = searchOwnedTags(tags, query)
    if (visibleTags.length === 0) {
      const empty = createElement('p', 'editor-resource-card__empty')
      empty.textContent = COPY.resourceCards.tag.empty
      list.append(empty)
      return
    }
    for (const tag of visibleTags) {
      const option = createElement('label', 'editor-resource-card__option')
      const checkbox = document.createElement('input')
      const optionCopy = createElement('span', 'editor-resource-card__option-copy')
      const heading = createElement('span', 'editor-resource-card__option-heading')
      const label = document.createElement('strong')
      const id = document.createElement('code')
      const metadata = createElement('span', 'editor-resource-card__meta')
      const description = createElement('span', 'editor-resource-card__description')
      const descriptionId = `${cardId}-${tag.id}-description`

      checkbox.type = 'checkbox'
      checkbox.value = tag.id
      checkbox.dataset.tagId = ''
      checkbox.checked = selectedIds.includes(tag.id)
      checkbox.setAttribute('aria-describedby', descriptionId)
      const syncSelection = () => {
        if (checkbox.checked !== selectedIds.includes(tag.id)) {
          selectedIds = toggleTagSelection(selectedIds, tag.id)
        }
        checkbox.checked = selectedIds.includes(tag.id)
        announceSelection()
      }
      checkbox.addEventListener('click', syncSelection)
      checkbox.addEventListener('change', syncSelection)
      label.textContent = tag.label
      id.textContent = tag.id
      heading.append(label, id)
      metadata.textContent = tag.aliases.length
        ? COPY.tags.aliasesText(tag.aliases.join('、'))
        : COPY.tags.noAliases
      description.id = descriptionId
      description.textContent = tag.description
      optionCopy.append(heading, metadata, description)
      option.append(checkbox, optionCopy)
      list.append(option)
    }
    updateAvailability()
  }
  const readCandidate = (): TagRecord | null => {
    for (const control of [idInput, labelInput, descriptionInput]) setControlValidity(control)
    const candidate: TagRecord = {
      id: idInput.value.trim(),
      label: labelInput.value.trim(),
      aliases: aliasesInput.value.split(/[,\n]/).map((alias) => alias.trim()).filter(Boolean),
      description: descriptionInput.value.trim(),
    }
    let invalidControl: HTMLInputElement | HTMLTextAreaElement | null = null
    if (!TAG_ID_PATTERN.test(candidate.id)) {
      setControlValidity(idInput, COPY.resourceCards.tag.invalidId)
      invalidControl = idInput
    } else if (!candidate.label) {
      setControlValidity(labelInput, COPY.resourceCards.tag.labelRequired)
      invalidControl = labelInput
    } else if (!candidate.description) {
      setControlValidity(descriptionInput, COPY.resourceCards.tag.descriptionRequired)
      invalidControl = descriptionInput
    } else if (tags.some((tag) => tag.id === candidate.id)) {
      setControlValidity(idInput, COPY.resourceCards.tag.duplicate(candidate.id))
      invalidControl = idInput
    }
    if (invalidControl || !form.reportValidity()) {
      setError(COPY.resourceCards.tag.invalid)
      invalidControl?.focus({ preventScroll: true })
      return null
    }
    return candidate
  }

  const onSearch = () => {
    query = search.value
    renderTags()
  }
  const onFormInput = (event: Event) => {
    const control = event.target
    if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement) {
      setControlValidity(control)
    }
  }
  const onSubmit = async (event: SubmitEvent) => {
    event.preventDefault()
    if (options.readonly || loading || creating || options.signal.aborted || destroyed) return
    clearError()
    const candidate = readCandidate()
    if (!candidate) return
    creating = true
    status.textContent = COPY.resourceCards.tag.creating
    updateAvailability()

    let receipt: ResourceCommit<TagRecord>
    try {
      receipt = await options.repository.create(candidate, currentParent)
    } catch (error) {
      creating = false
      setError(mappedErrorMessage(error, COPY.errors.tagCreate))
      if (isActive()) status.textContent = COPY.resourceCards.tag.selected(selectedIds.length)
      updateAvailability()
      return
    }

    if (isActive()) status.textContent = COPY.resourceCards.tag.accepting
    try {
      await options.onCommit(receipt)
    } catch (error) {
      creating = false
      setError(mappedErrorMessage(error, COPY.resourceCards.tag.commitRejected))
      if (isActive()) status.textContent = COPY.resourceCards.tag.selected(selectedIds.length)
      updateAvailability()
      return
    }

    currentParent = receipt.commit
    creating = false
    if (!isActive()) return
    const accepted = copyTag(receipt.value)
    tags = [...tags.filter((tag) => tag.id !== accepted.id), accepted]
      .sort((left, right) => left.id.localeCompare(right.id))
    if (!selectedIds.includes(accepted.id)) selectedIds = [...selectedIds, accepted.id]
    form.reset()
    for (const control of [idInput, labelInput, descriptionInput]) setControlValidity(control)
    clearError()
    renderTags()
    status.textContent = COPY.resourceCards.tag.created(accepted.id)
    updateAvailability()
  }
  const onConfirm = async () => {
    if (creating || confirming || options.signal.aborted || destroyed) return
    confirming = true
    clearError()
    status.textContent = COPY.resourceCards.tag.confirming
    updateAvailability()
    try {
      await options.onConfirm([...selectedIds])
      announceSelection()
    } catch (error) {
      setError(mappedErrorMessage(error, COPY.resourceCards.tag.confirmError))
    } finally {
      confirming = false
      if (isActive()) {
        announceSelection()
        updateAvailability()
      }
    }
  }
  const onCancel = () => {
    try {
      options.onCancel()
    } catch (error) {
      setError(mappedErrorMessage(error, COPY.resourceCards.tag.confirmError))
    }
  }
  const onAbort = () => {
    status.textContent = ''
    updateAvailability()
  }

  search.addEventListener('input', onSearch)
  form.addEventListener('input', onFormInput)
  form.addEventListener('submit', onSubmit)
  confirmButton.addEventListener('click', onConfirm)
  cancelButton.addEventListener('click', onCancel)
  options.signal.addEventListener('abort', onAbort, { once: true })
  updateAvailability()

  void (async () => {
    try {
      const loaded = await options.repository.list(currentParent)
      if (!isActive()) return
      tags = loaded.map(copyTag)
      renderTags()
      status.textContent = COPY.tags.loaded(tags.length, options.readonly)
    } catch (error) {
      setError(mappedErrorMessage(error, COPY.errors.tagsLoad))
      if (isActive()) status.textContent = ''
    } finally {
      loading = false
      if (isActive()) updateAvailability()
    }
  })()

  return {
    element,
    hasPendingChanges() {
      return creating
        || confirming
        || !sameSelection(initialSelection, selectedIds)
        || [idInput.value, labelInput.value, aliasesInput.value, descriptionInput.value]
          .some((value) => value.trim() !== '')
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      options.signal.removeEventListener('abort', onAbort)
      search.removeEventListener('input', onSearch)
      form.removeEventListener('input', onFormInput)
      form.removeEventListener('submit', onSubmit)
      confirmButton.removeEventListener('click', onConfirm)
      cancelButton.removeEventListener('click', onCancel)
      element.remove()
    },
  }
}

export const mountResourceCard: EditorResourceModule<TagResourceCardHostProps>['mountResourceCard'] = (
  target,
  props,
  session,
) => mountTagResourceCard(target, {
  ...props,
  signal: session.signal,
  onCommit: receipt => session.onResult({ kind: 'mutation', receipt }),
  onConfirm: async (value) => {
    await session.onResult({ kind: 'selection', value })
    await session.close('confirm')
  },
  onCancel: () => {
    void session.close('cancel').catch(() => undefined)
  },
})
