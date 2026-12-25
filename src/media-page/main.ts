import { mountAdminPage } from '../app/bootstrap'
import { COPY } from '../app/copy'
import { requireAdminSession, type AdminSessionState } from '../auth/admin-session'
import { GitDataClient } from '../github/git-data-client'
import { GitMediaBridge } from '../media/git-media-bridge'
import { MediaLibraryController, type MediaSelectionKind } from '../media/media-library-controller'
import { PrepareClient } from '../media/prepare-client'
import { SourcePrepareClient } from '../media/source-prepare-client'
import { renderMediaImportPage, type MediaLibrarySelectionMode } from './media-import-form'

const MIME_LABELS: Record<string, string> = {
  'image/gif': 'GIF',
  'image/jpeg': 'JPEG',
  'image/png': 'PNG',
  'image/webp': 'WebP',
}

const EXTENSION_MIME_TYPES: Record<string, string> = {
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
}

function acceptedFileTypes(input: HTMLInputElement): string[] {
  return input.accept
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean)
}

function fileMatchesAccept(input: HTMLInputElement, file: File): boolean {
  const type = file.type.trim().toLowerCase()
  const extension = file.name.slice(file.name.lastIndexOf('.')).toLowerCase()
  const extensionType = EXTENSION_MIME_TYPES[extension]
  return acceptedFileTypes(input).some((accepted) => {
    if (accepted === '*/*') return true
    if (accepted.endsWith('/*')) {
      const prefix = accepted.slice(0, -1)
      return type ? type.startsWith(prefix) : Boolean(extensionType?.startsWith(prefix))
    }
    if (accepted.startsWith('.')) return extension === accepted
    return type ? type === accepted : extensionType === accepted
  })
}

function acceptedTypeDescription(input: HTMLInputElement): string {
  const labels = acceptedFileTypes(input).map((accepted) => {
    if (accepted.endsWith('/*')) return accepted.slice(0, -1) === 'image/' ? COPY.media.fileDrop.imageType : accepted
    return MIME_LABELS[accepted] ?? accepted
  })
  return labels.length ? labels.join(COPY.media.fileDrop.typeSeparator) : COPY.media.fileDrop.allowedTypes
}

function fileDropError(input: HTMLInputElement, files: File[]): string {
  if (files.length !== 1) return COPY.media.fileDrop.oneFile
  if (!fileMatchesAccept(input, files[0]!)) return COPY.media.fileDrop.unsupportedType(acceptedTypeDescription(input))
  return ''
}

function hasFilePayload(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer) return false
  return dataTransfer.files.length > 0 || Array.from(dataTransfer.types).includes('Files')
}

function assignDroppedFile(input: HTMLInputElement, file: File): boolean {
  try {
    if (typeof DataTransfer === 'undefined') return false
    const dataTransfer = new DataTransfer()
    dataTransfer.items.add(file)
    input.files = dataTransfer.files
    return input.files?.length === 1
  } catch {
    return false
  }
}

/**
 * Adds a drag-and-drop affordance to the page's existing single-file inputs.
 * The input remains the source of truth: a valid drop is assigned to it and
 * emits the same change event as a keyboard/file-picker selection.
 */
export function installMediaDropZones(root: ParentNode): void {
  root.querySelectorAll<HTMLInputElement>('input[type="file"]').forEach((input) => {
    if (input.dataset.mediaDropBound === 'true') return
    const zone = input.closest<HTMLElement>('.field')
    if (!zone) return

    input.dataset.mediaDropBound = 'true'
    zone.classList.add('media-upload-dropzone')
    const feedback = document.createElement('p')
    feedback.className = 'media-upload-dropzone__feedback status'
    feedback.id = `${input.id || 'media-file'}-drop-feedback`
    feedback.hidden = true
    feedback.setAttribute('role', 'status')
    feedback.setAttribute('aria-live', 'polite')
    input.setAttribute('aria-describedby', [input.getAttribute('aria-describedby'), feedback.id].filter(Boolean).join(' '))
    zone.append(feedback)

    const setFeedback = (message: string, kind = '') => {
      feedback.textContent = message
      feedback.hidden = !message
      if (kind) feedback.dataset.kind = kind
      else delete feedback.dataset.kind
    }

    const validateFiles = (files: File[]): string => fileDropError(input, files)
    input.addEventListener('change', () => {
      const files = input.files ? Array.from(input.files) : []
      const error = validateFiles(files)
      if (error) {
        input.value = ''
        setFeedback(error, 'error')
      } else if (files[0]) {
        setFeedback(COPY.media.fileDrop.selected(files[0].name), 'success')
      } else {
        setFeedback('')
      }
    })

    let dragActive = false
    let dragDepth = 0
    const setDragActive = (active: boolean) => {
      dragActive = active
      zone.dataset.dragActive = String(active)
    }

    zone.addEventListener('dragenter', (event) => {
      if (!hasFilePayload(event.dataTransfer)) return
      event.preventDefault()
      if (input.disabled || input.matches(':disabled')) return
      dragDepth += 1
      event.dataTransfer!.dropEffect = 'copy'
      setDragActive(true)
    })
    zone.addEventListener('dragover', (event) => {
      if (!hasFilePayload(event.dataTransfer)) return
      event.preventDefault()
      if (input.disabled || input.matches(':disabled')) return
      event.dataTransfer!.dropEffect = 'copy'
      if (!dragActive) setDragActive(true)
    })
    zone.addEventListener('dragleave', (event) => {
      if (!hasFilePayload(event.dataTransfer)) return
      dragDepth = Math.max(0, dragDepth - 1)
      if (dragDepth === 0) setDragActive(false)
    })
    zone.addEventListener('drop', (event) => {
      if (!hasFilePayload(event.dataTransfer)) return
      event.preventDefault()
      dragDepth = 0
      setDragActive(false)
      if (input.disabled || input.matches(':disabled')) return
      const files = event.dataTransfer ? Array.from(event.dataTransfer.files) : []
      const error = validateFiles(files)
      if (error) {
        setFeedback(error, 'error')
        return
      }
      const file = files[0]
      if (!file || !assignDroppedFile(input, file)) {
        setFeedback(COPY.media.fileDrop.unavailable, 'error')
        return
      }
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
  })
}

function selectionMode(location: Location): MediaLibrarySelectionMode | undefined {
  const parameters = new URLSearchParams(location.search)
  const kind = parameters.get('select')
  const returnUrl = parameters.get('return')
  if ((kind !== 'cover' && kind !== 'media-figure') || !returnUrl) return undefined
  return { kind: kind as MediaSelectionKind, returnUrl }
}

type AuthenticatedSession = Extract<AdminSessionState, { kind: 'readonly' | 'writable' }>

export function renderMediaPageShell(root: HTMLElement, session: AuthenticatedSession): void {
  mountAdminPage({
    active: 'media',
    title: COPY.media.title,
    content: root,
    statusText: session.kind === 'readonly'
      ? COPY.session.readonlyCompact(session.role)
      : COPY.session.writableCompact(session.role),
  })
}

const root = document.querySelector<HTMLElement>('#media-app')
if (root) {
  void requireAdminSession().then(async (session) => {
    if (session.kind === 'anonymous' || session.kind === 'expired') {
      window.location.replace('/login/')
      return
    }
    renderMediaPageShell(root, session)
    const git = new GitDataClient(session.session)
    const prepare = new PrepareClient()
    const sourcePrepare = new SourcePrepareClient()
    const selection = selectionMode(window.location)
    const controller = new MediaLibraryController({
      registryReader: {
        getBranchHead: (branch) => git.getBranchHead(branch),
        readText: (path, ref) => git.readText(path, ref),
      },
      bridge: new GitMediaBridge({ git, prepare, prepareSource: sourcePrepare }),
      checkWritePermission: () => git.checkWritePermission(),
      checkPrepareHealth: () => prepare.checkHealth(),
      checkSourceCapability: () => sourcePrepare.checkCapability(),
      selection: {
        storage: window.localStorage,
        origin: window.location.origin,
        navigate: (returnUrl) => window.location.assign(returnUrl),
      },
    })
    await renderMediaImportPage({ root, controller, selection })
    installMediaDropZones(root)
  })
}
