import type { ArticleDeletePlan } from '../../content/article-repository'
import { COPY, mappedErrorMessage } from '../../app/copy'

export interface DeleteDialogOptions {
  plan: ArticleDeletePlan
  onConfirm(confirmationText: string): Promise<void>
}

function row(label: string, value: string): HTMLDivElement {
  const wrapper = document.createElement('div')
  wrapper.className = 'delete-dialog__row'
  const term = document.createElement('dt')
  const detail = document.createElement('dd')
  term.textContent = label
  detail.textContent = value || COPY.common.none
  wrapper.append(term, detail)
  return wrapper
}

export function showArticleDeleteDialog(options: DeleteDialogOptions): HTMLDialogElement {
  const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const dialog = document.createElement('dialog')
  dialog.className = 'delete-dialog'
  dialog.setAttribute('aria-labelledby', 'article-delete-title')
  const title = document.createElement('h2')
  title.id = 'article-delete-title'
  title.textContent = COPY.deleteDialog.title
  const warning = document.createElement('p')
  warning.className = 'delete-dialog__warning'
  warning.textContent = COPY.deleteDialog.warning
  const metadata = document.createElement('dl')
  metadata.append(
    row(COPY.deleteDialog.metadata.title, options.plan.title),
    row(COPY.deleteDialog.metadata.path, options.plan.path),
    row(COPY.deleteDialog.metadata.tags, options.plan.tags.join('、')),
    row(COPY.deleteDialog.metadata.media, options.plan.mediaIds.join('、')),
    row(COPY.deleteDialog.metadata.parent, options.plan.expectedParent),
  )
  const label = document.createElement('label')
  label.htmlFor = 'article-delete-confirmation'
  label.textContent = COPY.deleteDialog.confirmation(options.plan.confirmationText)
  const input = document.createElement('input')
  input.id = 'article-delete-confirmation'
  input.autocomplete = 'off'
  const actions = document.createElement('div')
  actions.className = 'delete-dialog__actions'
  const cancel = document.createElement('button')
  cancel.type = 'button'
  cancel.textContent = COPY.common.cancel
  const confirm = document.createElement('button')
  confirm.type = 'button'
  confirm.className = 'danger'
  confirm.textContent = COPY.deleteDialog.confirm
  confirm.disabled = true
  const alert = document.createElement('p')
  alert.id = 'article-delete-error'
  alert.className = 'delete-dialog__alert'
  alert.setAttribute('role', 'alert')
  const setInputError = (message = '') => {
    alert.textContent = message
    if (message) {
      input.setAttribute('aria-invalid', 'true')
      input.setAttribute('aria-errormessage', alert.id)
    } else {
      input.removeAttribute('aria-invalid')
      input.removeAttribute('aria-errormessage')
    }
  }
  input.addEventListener('input', () => {
    const matches = input.value === options.plan.confirmationText
    confirm.disabled = !matches
    setInputError(input.value && !matches ? COPY.deleteDialog.mismatch : '')
  })
  cancel.addEventListener('click', () => dialog.close())
  confirm.addEventListener('click', async () => {
    confirm.disabled = true
    setInputError()
    try {
      await options.onConfirm(input.value)
      dialog.close()
    } catch (error) {
      setInputError(mappedErrorMessage(error, COPY.errors.deleteFailed))
      confirm.disabled = input.value !== options.plan.confirmationText
    }
  })
  actions.append(cancel, confirm)
  dialog.append(title, warning, metadata, label, input, alert, actions)
  document.body.append(dialog)
  dialog.addEventListener('close', () => {
    dialog.remove()
    returnFocus?.focus()
  }, { once: true })
  dialog.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return
    const controls = [...dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])')]
    const first = controls[0]
    const last = controls.at(-1)
    if (!first || !last) return
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  })
  dialog.showModal()
  input.focus()
  return dialog
}
