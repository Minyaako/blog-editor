import type { MusicGroup } from '../contracts/music-library'

export interface MusicFilePair {
  groupId: string
  stem: string
  audio?: File
  lyrics?: File
}

export interface MusicFilePairing {
  groups: MusicGroup[]
  pairs: MusicFilePair[]
}

const namePattern = /^(?<group>\d+)-?(?<stem>.+)$/u
const normalizedKey = (value: string) => value.normalize('NFC').toLowerCase().replaceAll('ς', 'σ').replaceAll('ß', 'ss')

function compareNumericIds(left: string, right: string): number {
  const normalizedLeft = left.replace(/^0+(?=\d)/u, '')
  const normalizedRight = right.replace(/^0+(?=\d)/u, '')
  if (normalizedLeft.length !== normalizedRight.length) return normalizedLeft.length - normalizedRight.length
  return normalizedLeft.localeCompare(normalizedRight)
}

export function pairMusicFiles(files: Iterable<File>): MusicFilePairing {
  const items = new Map<string, MusicFilePair>()
  const groups = new Set<string>()
  const unprefixedLyrics = new Map<string, File[]>()
  for (const file of files) {
    const extension = file.name.split('.').at(-1)?.toLocaleLowerCase()
    if (extension !== 'mp3' && extension !== 'lrc') continue
    const stem = file.name.slice(0, -(extension.length + 1)).normalize('NFC')
    const match = namePattern.exec(stem)
    if (!match?.groups) {
      if (extension === 'lrc') {
        const key = normalizedKey(stem)
        unprefixedLyrics.set(key, [...(unprefixedLyrics.get(key) ?? []), file])
      }
      continue
    }
    const groupId = match.groups.group!
    const title = match.groups.stem!.normalize('NFC')
    const key = `${groupId}\u0000${normalizedKey(title)}`
    const pair = items.get(key) ?? { groupId, stem: title }
    if (extension === 'mp3') pair.audio = file
    else pair.lyrics = file
    items.set(key, pair)
    groups.add(groupId)
  }
  for (const [key, lyrics] of unprefixedLyrics) {
    if (lyrics.length !== 1) continue
    const matches = [...items.values()].filter((pair) => pair.audio !== undefined && normalizedKey(pair.stem) === key)
    if (matches.length === 1 && matches[0]!.lyrics === undefined) matches[0]!.lyrics = lyrics[0]
  }
  const orderedGroups = [...groups].sort(compareNumericIds).map((id, order) => ({
    id, order, label: id === '0' ? '隐藏' : `分组 ${id}`, listed: id !== '0',
  }))
  return {
    groups: orderedGroups,
    pairs: [...items.values()].sort((left, right) => compareNumericIds(left.groupId, right.groupId) || normalizedKey(left.stem).localeCompare(normalizedKey(right.stem))),
  }
}
