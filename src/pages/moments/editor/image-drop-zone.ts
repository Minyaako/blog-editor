import './image-drop-zone.css'

import { COPY } from '../../../app/copy'

export const MOMENT_IMAGE_DROP_HELP = COPY.momentEditor.imageDropHelp

export function mountMomentImageDropZone(
  target: HTMLElement,
  options: { readonly disabled: () => boolean; readonly onFile: (file: File) => void },
): () => void {
  const feedback = document.createElement('p')
  feedback.className = 'moment-image-drop__feedback'
  feedback.setAttribute('role', 'status')
  feedback.setAttribute('aria-live', 'polite')
  feedback.textContent = MOMENT_IMAGE_DROP_HELP
  target.dataset.momentImageDrop = ''
  target.append(feedback)
  let depth = 0
  const hasFiles = (event: DragEvent) => event.dataTransfer
    && (event.dataTransfer.files.length > 0 || Array.from(event.dataTransfer.types).includes('Files'))
  const onEnter = (event: DragEvent) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    if (options.disabled()) return
    depth += 1
    target.dataset.dragActive = 'true'
  }
  const onOver = (event: DragEvent) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = options.disabled() ? 'none' : 'copy'
  }
  const onLeave = (event: DragEvent) => {
    if (!hasFiles(event)) return
    depth = Math.max(0, depth - 1)
    if (depth === 0) target.dataset.dragActive = 'false'
  }
  const onDrop = (event: DragEvent) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    depth = 0
    target.dataset.dragActive = 'false'
    if (options.disabled()) return
    const files = Array.from(event.dataTransfer!.files)
    if (files.length !== 1) {
      feedback.textContent = COPY.momentEditor.imageDropOneFile
      return
    }
    const file = files[0]!
    if (!/^image\/(png|jpeg|webp|gif)$/i.test(file.type) && !/\.(png|jpe?g|webp|gif)$/i.test(file.name)) {
      feedback.textContent = MOMENT_IMAGE_DROP_HELP
      return
    }
    feedback.textContent = COPY.momentEditor.imageDropPending(file.name)
    options.onFile(file)
  }
  target.addEventListener('dragenter', onEnter)
  target.addEventListener('dragover', onOver)
  target.addEventListener('dragleave', onLeave)
  target.addEventListener('drop', onDrop)
  return () => {
    target.removeEventListener('dragenter', onEnter)
    target.removeEventListener('dragover', onOver)
    target.removeEventListener('dragleave', onLeave)
    target.removeEventListener('drop', onDrop)
    feedback.remove()
  }
}
