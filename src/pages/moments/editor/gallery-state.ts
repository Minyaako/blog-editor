import { COPY } from '../../../app/copy'
import type { MomentGalleryImage } from '../../../contracts/moment'
import type { MomentFormIssue } from './editor-state'

export type { MomentGalleryImage } from '../../../contracts/moment'

void COPY

export type MomentGalleryAction =
  | { type: 'add'; image: MomentGalleryImage }
  | { type: 'update'; index: number; patch: Partial<Pick<MomentGalleryImage, 'alt' | 'caption'>> }
  | { type: 'move'; from: number; to: number }
  | { type: 'remove'; index: number }

function cloneImage(image: MomentGalleryImage): MomentGalleryImage {
  return {
    media: image.media,
    alt: image.alt,
    ...(image.caption !== undefined ? { caption: image.caption } : {}),
  }
}

function validIndex(index: number, length: number): boolean {
  return Number.isInteger(index) && index >= 0 && index < length
}

export function updateMomentGallery(
  images: readonly MomentGalleryImage[],
  action: MomentGalleryAction,
): MomentGalleryImage[] {
  const next = images.map(cloneImage)

  if (action.type === 'add') return [...next, cloneImage(action.image)]
  if (action.type === 'update') {
    if (!validIndex(action.index, next.length)) return next
    const updated = {
      ...next[action.index],
      ...action.patch,
    }
    if (updated.caption === undefined) delete updated.caption
    next[action.index] = updated
    return next
  }
  if (action.type === 'move') {
    if (!validIndex(action.from, next.length) || !validIndex(action.to, next.length) || action.from === action.to) return next
    const [moved] = next.splice(action.from, 1)
    next.splice(action.to, 0, moved)
    return next
  }
  if (!validIndex(action.index, next.length)) return next
  next.splice(action.index, 1)
  return next
}

export function galleryReferenceIssues(
  images: readonly Pick<MomentGalleryImage, 'media'>[],
  registeredMediaIds: ReadonlySet<string>,
): MomentFormIssue[] {
  const issues: MomentFormIssue[] = []
  for (const [index, image] of images.entries()) {
    if (image.media.trim() !== '' && !registeredMediaIds.has(image.media)) {
      issues.push({
        code: 'MOMENT_IMAGE_MEDIA_UNKNOWN',
        path: `images[${index}].media`,
        message: COPY.momentEditor.validationMessages.mediaUnknown,
      })
    }
  }
  return issues
}
