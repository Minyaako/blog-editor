import { COPY } from '../app/copy'
import type { MusicCover } from '../contracts/music-library'
import { createEditorDrawerShell } from '../editor-resources/editor-drawer-shell'
import { mountMediaResourceCard } from '../editor-resources/media-resource-card'
import type { HostedUploadClient } from '../media/hosted-upload-client'
import type { MusicCoverClient } from './music-cover-client'

let nextDialogId = 0

export function chooseMusicCover(options: {
  trigger: HTMLElement
  upload: Pick<HostedUploadClient, 'listAllImages' | 'upload'>
  musicCover: Pick<MusicCoverClient, 'derive'>
}): Promise<MusicCover | null> {
  return new Promise((resolve, reject) => {
    const controller = new AbortController()
    let busy = false
    let selected: MusicCover | null = null
    const shell = createEditorDrawerShell({
      id: `music-cover-source-${++nextDialogId}`,
      title: COPY.music.singleCover,
      background: [],
      canClose: reason => reason === 'confirm' || !busy,
    })
    const card = mountMediaResourceCard(shell.content, {
      purpose: 'music-cover-source',
      readonly: false,
      selectedIds: [],
      signal: controller.signal,
      upload: options.upload,
      onBusyChange: value => { busy = value },
      onConfirm: async value => {
        selected = await options.musicCover.derive(value.sourceImageId)
        await shell.close('confirm')
      },
      onCancel: () => { void shell.close('cancel') },
    })
    const cleanup = () => {
      controller.abort()
      card.destroy()
      shell.destroy()
    }
    shell.dialog.addEventListener('close', () => {
      cleanup()
      resolve(selected)
    }, { once: true })
    try { shell.open(options.trigger) } catch (error) { cleanup(); reject(error) }
  })
}
