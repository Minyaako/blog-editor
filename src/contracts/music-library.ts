export interface MusicAsset {
  url: string
  contentType: 'audio/mpeg' | 'text/plain'
  sha256: string
  bytes: number
}

export interface MusicGroup {
  id: string
  label: string
  listed: boolean
  order: number
}

export interface MusicTrack {
  id: string
  groupId: string
  title: string
  artists: string[]
  album?: string
  duration: number
  audio: MusicAsset
  lyrics: MusicAsset | null
  cover?: MusicCover
}

/** Immutable image produced by the upload service from a hosted image. */
export interface MusicCover {
  sourceImageId: string
  contentType: 'image/webp'
  sha256: string
  width: number
  height: number
  bytes: number
  url: string
}

export interface MusicLibrary {
  version: 1
  enabled: boolean
  groups: MusicGroup[]
  tracks: MusicTrack[]
}

export class MusicLibraryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MusicLibraryError'
  }
}

const hashPattern = /^[a-f0-9]{64}$/
const groupIdPattern = /^\d+$/
const object = (value: unknown, name: string): Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new MusicLibraryError(`${name} must be an object.`)
  return value as Record<string, unknown>
}

const keys = (value: Record<string, unknown>, expected: readonly string[], name: string): void => {
  if (Object.keys(value).length !== expected.length || Object.keys(value).some((key) => !expected.includes(key))) throw new MusicLibraryError(`${name} contains unknown or missing fields.`)
}

const text = (value: unknown, name: string): string => {
  if (typeof value !== 'string' || value.trim() === '') throw new MusicLibraryError(`${name} must be a non-empty string.`)
  return value
}

const positive = (value: unknown, name: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new MusicLibraryError(`${name} must be a positive number.`)
  return value
}

const positiveInteger = (value: unknown, name: string): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) throw new MusicLibraryError(`${name} must be a positive integer.`)
  return value
}

function parseAsset(input: unknown, expectedType: MusicAsset['contentType']): MusicAsset {
  const value = object(input, 'asset')
  keys(value, ['url', 'contentType', 'sha256', 'bytes'], 'asset')
  const sha256 = text(value.sha256, 'asset.sha256')
  if (!hashPattern.test(sha256)) throw new MusicLibraryError('asset.sha256 must be a lowercase SHA-256 digest.')
  if (value.contentType !== expectedType) throw new MusicLibraryError('asset.contentType is invalid.')
  const extension = expectedType === 'audio/mpeg' ? 'mp3' : 'lrc'
  const kind = expectedType === 'audio/mpeg' ? 'audio' : 'lyrics'
  if (value.url !== `https://media.example.invalid/blog/music/${kind}/${sha256.slice(0, 2)}/${sha256}.${extension}`) throw new MusicLibraryError('asset.url must be the immutable music CDN path.')
  return { url: value.url, contentType: expectedType, sha256, bytes: positiveInteger(value.bytes, 'asset.bytes') }
}

export function parseMusicCover(input: unknown): MusicCover {
  const value = object(input, 'cover')
  keys(value, ['sourceImageId', 'url', 'contentType', 'sha256', 'width', 'height', 'bytes'], 'cover')
  const sourceImageId = text(value.sourceImageId, 'cover.sourceImageId')
  const sha256 = text(value.sha256, 'cover.sha256')
  if (!hashPattern.test(sha256)) throw new MusicLibraryError('cover.sha256 must be a lowercase SHA-256 digest.')
  if (value.contentType !== 'image/webp') throw new MusicLibraryError('cover.contentType is invalid.')
  if (value.url !== `https://media.example.invalid/blog/music/covers/${sha256.slice(0, 2)}/${sha256}.webp`) throw new MusicLibraryError('cover.url must be the immutable music-cover CDN path.')
  if (value.width !== 800 || value.height !== 800) throw new MusicLibraryError('cover dimensions must be exactly 800 × 800.')
  return {
    sourceImageId,
    contentType: 'image/webp',
    sha256,
    width: 800,
    height: 800,
    bytes: positiveInteger(value.bytes, 'cover.bytes'),
    url: value.url,
  }
}

export function createEmptyMusicLibrary(): MusicLibrary {
  return { version: 1, enabled: false, groups: [], tracks: [] }
}

export function parseMusicLibrary(input: unknown): MusicLibrary {
  const value = object(input, 'music library')
  keys(value, ['version', 'enabled', 'groups', 'tracks'], 'music library')
  if (value.version !== 1 || typeof value.enabled !== 'boolean' || !Array.isArray(value.groups) || !Array.isArray(value.tracks)) throw new MusicLibraryError('music library header is invalid.')
  const groupIds = new Set<string>()
  const groups = value.groups.map((input, index) => {
    const group = object(input, `groups[${index}]`)
    keys(group, ['id', 'label', 'listed', 'order'], `groups[${index}]`)
    const id = text(group.id, `groups[${index}].id`)
    if (!groupIdPattern.test(id) || groupIds.has(id)) throw new MusicLibraryError('music group IDs must be unique numeric strings.')
    const orderValue = group.order
    if (typeof group.listed !== 'boolean' || typeof orderValue !== 'number' || !Number.isSafeInteger(orderValue) || orderValue < 0) throw new MusicLibraryError('music group visibility or order is invalid.')
    const order = orderValue
    if (id === '0' && group.listed) throw new MusicLibraryError('music group 0 must remain hidden.')
    groupIds.add(id)
    return { id, label: text(group.label, `groups[${index}].label`), listed: group.listed, order }
  })
  const trackIds = new Set<string>()
  const tracks = value.tracks.map((input, index) => {
    const track = object(input, `tracks[${index}]`)
    const expected = ['id', 'groupId', 'title', 'artists', ...(typeof track.album === 'undefined' ? [] : ['album']), 'duration', 'audio', 'lyrics', ...(typeof track.cover === 'undefined' ? [] : ['cover'])]
    keys(track, expected, `tracks[${index}]`)
    const id = text(track.id, `tracks[${index}].id`)
    const groupId = text(track.groupId, `tracks[${index}].groupId`)
    if (trackIds.has(id) || !groupIds.has(groupId)) throw new MusicLibraryError('music tracks must have unique IDs and existing groups.')
    if (!Array.isArray(track.artists) || track.artists.length === 0) throw new MusicLibraryError('track artists are required.')
    const artists = track.artists.map((artist, artistIndex) => text(artist, `tracks[${index}].artists[${artistIndex}]`))
    if (typeof track.album !== 'undefined' && (typeof track.album !== 'string' || track.album.trim() === '')) throw new MusicLibraryError('track album is invalid.')
    if (track.lyrics !== null && typeof track.lyrics === 'undefined') throw new MusicLibraryError('track lyrics are required.')
    trackIds.add(id)
    return {
      id, groupId, title: text(track.title, `tracks[${index}].title`), artists,
      ...(typeof track.album === 'undefined' ? {} : { album: track.album }), duration: positive(track.duration, `tracks[${index}].duration`),
      audio: parseAsset(track.audio, 'audio/mpeg'), lyrics: track.lyrics === null ? null : parseAsset(track.lyrics, 'text/plain'),
      ...(typeof track.cover === 'undefined' ? {} : { cover: parseMusicCover(track.cover) }),
    }
  })
  return { version: 1, enabled: value.enabled, groups, tracks }
}

export function serializeMusicLibrary(library: MusicLibrary): string {
  return `${JSON.stringify(parseMusicLibrary(library), null, 2)}\n`
}
