import type { MusicLibrary, MusicTrack } from '../../../contracts/music-library'
import { COPY } from '../../../app/copy'
import type { MomentFormIssue } from './editor-state'

export interface MomentTrackSelection {
  query: string
  selectedTrackId?: string
}

export interface MomentTrackSummary {
  readonly id: string
  readonly title: string
  readonly artists: readonly string[]
  readonly coverUrl?: string
}

export function searchMomentTracks(library: MusicLibrary, query: string): MusicTrack[] {
  const normalized = query.trim().toLocaleLowerCase()
  if (normalized === '') return []
  return library.tracks.filter((track) => [track.title, ...track.artists, track.album ?? ''].join(' ').toLocaleLowerCase().includes(normalized))
}

export function selectMomentTrack(state: MomentTrackSelection, selectedTrackId: string, library: MusicLibrary): MomentTrackSelection {
  if (!library.tracks.some(({ id }) => id === selectedTrackId)) throw new Error(COPY.momentEditor.songMissing)
  return { ...state, selectedTrackId }
}

export function clearMomentTrack(state: MomentTrackSelection): MomentTrackSelection {
  return { query: state.query }
}

export function momentTrackSummary(trackId: string, library?: MusicLibrary): MomentTrackSummary {
  const track = library?.tracks.find(candidate => candidate.id === trackId)
  return {
    id: trackId,
    title: track?.title ?? COPY.momentEditor.attachments.unknownTrack,
    artists: track ? [...track.artists] : [],
    ...(track?.cover?.url ? { coverUrl: track.cover.url } : {}),
  }
}

export function momentTrackReferenceIssue(
  trackId: string | undefined,
  registeredTrackIds: ReadonlySet<string>,
): MomentFormIssue | undefined {
  if (trackId === undefined || trackId.trim() === '' || registeredTrackIds.has(trackId)) return undefined
  return {
    code: 'MOMENT_TRACK_UNKNOWN',
    path: 'track',
    message: COPY.momentEditor.validationMessages.trackUnknown,
  }
}
