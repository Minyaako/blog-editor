const ID3_HEADER_BYTES = 10
const MAX_ID3_TAG_BYTES = 16 * 1024 * 1024

export type EmbeddedArtworkContentType = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif'

export interface EmbeddedArtwork {
  readonly bytes: Uint8Array<ArrayBuffer>
  readonly contentType: EmbeddedArtworkContentType
  readonly extension: 'jpg' | 'png' | 'webp' | 'gif'
  readonly pictureType: number
  readonly source: 'id3-apic' | 'id3-pic'
}

interface ArtworkCandidate extends EmbeddedArtwork {
  readonly order: number
}

function synchsafe(bytes: Uint8Array, offset: number): number | null {
  if (offset < 0 || offset + 4 > bytes.length) return null
  const a = bytes[offset]!
  const b = bytes[offset + 1]!
  const c = bytes[offset + 2]!
  const d = bytes[offset + 3]!
  if ((a | b | c | d) > 0x7f) return null
  return a * 0x20_0000 + b * 0x4000 + c * 0x80 + d
}

function uint24(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! * 0x1_0000 + bytes[offset + 1]! * 0x100 + bytes[offset + 2]!
}

function uint32(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! * 0x1_000000 + bytes[offset + 1]! * 0x1_0000 + bytes[offset + 2]! * 0x100 + bytes[offset + 3]!
}

function latin(bytes: Uint8Array): string {
  return String.fromCharCode(...bytes)
}

function descriptionEnd(bytes: Uint8Array, offset: number, encoding: number): number | null {
  if (encoding === 0 || encoding === 3) {
    const end = bytes.indexOf(0, offset)
    return end < 0 ? null : end + 1
  }
  if (encoding === 1 || encoding === 2) {
    for (let index = offset; index + 1 < bytes.length; index += 2) {
      if (bytes[index] === 0 && bytes[index + 1] === 0) return index + 2
    }
  }
  return null
}

function deunsynchronise(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (!bytes.some((value, index) => value === 0xff && bytes[index + 1] === 0)) return Uint8Array.from(bytes)
  const output = new Uint8Array(bytes.length)
  let length = 0
  for (let index = 0; index < bytes.length; index += 1) {
    output[length++] = bytes[index]!
    if (bytes[index] === 0xff && bytes[index + 1] === 0) index += 1
  }
  return output.slice(0, length)
}

function imageKind(bytes: Uint8Array): Pick<EmbeddedArtwork, 'contentType' | 'extension'> | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { contentType: 'image/jpeg', extension: 'jpg' }
  }
  if (bytes.length >= 8 && bytes[0] === 0x89 && latin(bytes.slice(1, 4)) === 'PNG' && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return { contentType: 'image/png', extension: 'png' }
  }
  if (bytes.length >= 12 && latin(bytes.slice(0, 4)) === 'RIFF' && latin(bytes.slice(8, 12)) === 'WEBP') {
    return { contentType: 'image/webp', extension: 'webp' }
  }
  if (bytes.length >= 6 && (latin(bytes.slice(0, 6)) === 'GIF87a' || latin(bytes.slice(0, 6)) === 'GIF89a')) {
    return { contentType: 'image/gif', extension: 'gif' }
  }
  return null
}

function artwork(bytes: Uint8Array, pictureType: number, source: EmbeddedArtwork['source'], order: number): ArtworkCandidate | null {
  const kind = imageKind(bytes)
  if (!kind) return null
  return { bytes: Uint8Array.from(bytes), ...kind, pictureType, source, order }
}

function parseApic(payload: Uint8Array, order: number): ArtworkCandidate | null {
  if (payload.length < 5) return null
  const mimeEnd = payload.indexOf(0, 1)
  if (mimeEnd < 0 || mimeEnd + 2 >= payload.length) return null
  const pictureType = payload[mimeEnd + 1]!
  const imageOffset = descriptionEnd(payload, mimeEnd + 2, payload[0]!)
  if (imageOffset === null || imageOffset >= payload.length) return null
  return artwork(payload.slice(imageOffset), pictureType, 'id3-apic', order)
}

function parsePic(payload: Uint8Array, order: number): ArtworkCandidate | null {
  if (payload.length < 6) return null
  const pictureType = payload[4]!
  const imageOffset = descriptionEnd(payload, 5, payload[0]!)
  if (imageOffset === null || imageOffset >= payload.length) return null
  return artwork(payload.slice(imageOffset), pictureType, 'id3-pic', order)
}

function frameStart(tag: Uint8Array, version: number, flags: number): number | null {
  if ((flags & 0x40) === 0) return ID3_HEADER_BYTES
  if (version === 2) return null
  const size = version === 4 ? synchsafe(tag, ID3_HEADER_BYTES) : uint32(tag, ID3_HEADER_BYTES)
  if (size === null || size < 4) return null
  const start = version === 4 ? ID3_HEADER_BYTES + size : ID3_HEADER_BYTES + 4 + size
  return start <= tag.length ? start : null
}

/** Parses only bounded ID3v2 tag bytes and returns the preferred embedded cover. */
export function parseId3Artwork(tag: Uint8Array): EmbeddedArtwork | null {
  if (tag.length < ID3_HEADER_BYTES || latin(tag.slice(0, 3)) !== 'ID3') return null
  const version = tag[3]!
  const flags = tag[5]!
  if (![2, 3, 4].includes(version) || (version === 2 && (flags & 0x40) !== 0)) return null
  const bodySize = synchsafe(tag, 6)
  if (bodySize === null || bodySize > MAX_ID3_TAG_BYTES || ID3_HEADER_BYTES + bodySize > tag.length) return null
  const end = ID3_HEADER_BYTES + bodySize
  let offset = frameStart(tag, version, flags)
  if (offset === null) return null
  const candidates: ArtworkCandidate[] = []
  let order = 0

  while (offset < end) {
    const headerBytes = version === 2 ? 6 : 10
    if (offset + headerBytes > end) break
    const idBytes = tag.slice(offset, offset + (version === 2 ? 3 : 4))
    if (idBytes.every(value => value === 0)) break
    const id = latin(idBytes)
    if (!/^[A-Z0-9]{3,4}$/u.test(id)) break
    const size = version === 2
      ? uint24(tag, offset + 3)
      : version === 4
        ? synchsafe(tag, offset + 4)
        : uint32(tag, offset + 4)
    if (size === null || size <= 0 || offset + headerBytes + size > end) break
    let payload = tag.slice(offset + headerBytes, offset + headerBytes + size)
    const frameUnsynchronised = version === 4 && (tag[offset + 9]! & 0x02) !== 0
    if ((flags & 0x80) !== 0 || frameUnsynchronised) payload = deunsynchronise(payload)
    const candidate = id === 'APIC' ? parseApic(payload, order) : id === 'PIC' ? parsePic(payload, order) : null
    if (candidate) candidates.push(candidate)
    order += 1
    offset += headerBytes + size
  }

  const selected = candidates.find(candidate => candidate.pictureType === 3) ?? candidates[0]
  if (!selected) return null
  const { order: _, ...result } = selected
  return result
}

/** Reads no more than the declared, bounded ID3v2 tag from an audio file. */
export async function extractEmbeddedArtwork(audio: Blob): Promise<EmbeddedArtwork | null> {
  if (audio.size < ID3_HEADER_BYTES) return null
  const header = new Uint8Array(await audio.slice(0, ID3_HEADER_BYTES).arrayBuffer())
  if (latin(header.slice(0, 3)) !== 'ID3') return null
  const bodySize = synchsafe(header, 6)
  if (bodySize === null || bodySize > MAX_ID3_TAG_BYTES || ID3_HEADER_BYTES + bodySize > audio.size) return null
  const tag = new Uint8Array(await audio.slice(0, ID3_HEADER_BYTES + bodySize).arrayBuffer())
  return parseId3Artwork(tag)
}
