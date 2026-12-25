import { Document, isScalar, Scalar } from 'yaml'
import { ContractValidationError } from './error'
import { TAG_ID_PATTERN } from './tag'
import { parseFrontmatterDocument } from '../content/frontmatter'
import { parseSafeMdxForPreview, type SafeMdxNode } from '../content/mdx-safety'

export type MomentContentPath = `src/content/moments/${string}.mdx`

export interface MomentGalleryImage {
  media: string
  alt: string
  caption?: string
}

export interface MomentRecord {
  id: string
  title?: string
  publishedAt: string
  tags: string[]
  pinned: boolean
  contentWarning?: string
  images?: MomentGalleryImage[]
  track?: string
  body: string
}

export const MOMENT_ID_PATTERN = /^\d{8}-\d{6}-[a-f0-9]{8}$/

const momentPathPattern = /^src\/content\/moments\/\d{8}-\d{6}-[a-f0-9]{8}\.mdx$/
const publishedAtPattern = /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})T(?<hour>\d{2}):(?<minute>\d{2}):(?<second>\d{2})(?:\.\d+)?(?<offset>Z|[+-]\d{2}:\d{2})$/
const allowedFrontmatterFields = new Set(['id', 'title', 'publishedAt', 'tags', 'pinned', 'contentWarning', 'images', 'track'])
const allowedGalleryImageFields = new Set(['media', 'alt', 'caption'])
const shanghaiFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

function requireString(value: unknown, path: string, code: string, message: string): string {
  if (typeof value !== 'string') throw new ContractValidationError(code, path, message)
  return value
}

function optionalTrimmedString(value: unknown, path: string, invalidCode: string, invalidMessage: string): string | undefined {
  if (value === undefined) return undefined
  const stringValue = requireString(value, path, invalidCode, invalidMessage).trim()
  return stringValue === '' ? undefined : stringValue
}

function normalizePublishedAt(value: unknown, path = 'publishedAt'): string {
  const publishedAt = requireString(value, path, 'MOMENT_PUBLISHED_AT_INVALID', 'Moment publishedAt must be a timezone-bearing RFC 3339 string.').trim()
  const match = publishedAtPattern.exec(publishedAt)
  if (!match?.groups) {
    throw new ContractValidationError('MOMENT_PUBLISHED_AT_INVALID', path, 'Moment publishedAt must be a timezone-bearing RFC 3339 string.')
  }
  const year = Number(match.groups.year)
  const month = Number(match.groups.month)
  const day = Number(match.groups.day)
  const hour = Number(match.groups.hour)
  const minute = Number(match.groups.minute)
  const second = Number(match.groups.second)
  if (!Number.isInteger(year) || month < 1 || month > 12) {
    throw new ContractValidationError('MOMENT_PUBLISHED_AT_INVALID', path, 'Moment publishedAt must be a timezone-bearing RFC 3339 string.')
  }
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate()
  if (day < 1 || day > daysInMonth || hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    throw new ContractValidationError('MOMENT_PUBLISHED_AT_INVALID', path, 'Moment publishedAt must be a timezone-bearing RFC 3339 string.')
  }
  const offset = match.groups.offset
  if (offset !== 'Z') {
    const offsetMatch = /^([+-]\d{2}):(\d{2})$/.exec(offset)
    const offsetHourText = offsetMatch?.[1]
    const offsetMinuteText = offsetMatch?.[2]
    const offsetHour = Number(offsetHourText)
    const absoluteOffsetHour = Math.abs(offsetHour)
    const offsetMinute = Number(offsetMinuteText)
    if (
      !Number.isInteger(offsetHour)
      || !Number.isInteger(offsetMinute)
      || absoluteOffsetHour > 14
      || offsetMinute > 59
      || (absoluteOffsetHour === 14 && offsetMinute !== 0)
    ) {
      throw new ContractValidationError('MOMENT_PUBLISHED_AT_INVALID', path, 'Moment publishedAt must be a timezone-bearing RFC 3339 string.')
    }
  }
  if (Number.isNaN(Date.parse(publishedAt))) {
    throw new ContractValidationError('MOMENT_PUBLISHED_AT_INVALID', path, 'Moment publishedAt must be a timezone-bearing RFC 3339 string.')
  }
  return publishedAt
}

function normalizeTags(value: unknown, path = 'tags'): string[] {
  if (!Array.isArray(value)) throw new ContractValidationError('MOMENT_TAGS_INVALID', path, 'Moment tags must be an array.')
  const tags: string[] = []
  const seen = new Set<string>()
  for (const [index, tag] of value.entries()) {
    if (typeof tag !== 'string' || !TAG_ID_PATTERN.test(tag.trim())) {
      throw new ContractValidationError('MOMENT_TAG_INVALID', `${path}[${index}]`, 'Moment tags must use registered lowercase tag ids.')
    }
    const normalized = tag.trim()
    if (!seen.has(normalized)) {
      seen.add(normalized)
      tags.push(normalized)
    }
  }
  return tags
}

function normalizeBody(value: unknown, path = 'body'): string {
  const body = requireString(value, path, 'MOMENT_BODY_EMPTY', 'Moment body must be a non-empty string after trimming.').trim()
  if (body === '') throw new ContractValidationError('MOMENT_BODY_EMPTY', path, 'Moment body must be a non-empty string after trimming.')
  return body
}

function requiredGalleryString(value: unknown, path: string, code: string, message: string): string {
  const normalized = requireString(value, path, code, message).trim()
  if (normalized === '') throw new ContractValidationError(code, path, message)
  return normalized
}

function normalizeGalleryImages(value: unknown, path = 'images'): MomentGalleryImage[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new ContractValidationError('MOMENT_IMAGES_INVALID', path, 'Moment images must be an array.')
  return value.map((item, index) => {
    const itemPath = `${path}[${index}]`
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ContractValidationError('MOMENT_IMAGE_INVALID', itemPath, 'Moment gallery images must be objects.')
    }
    const candidate = item as Record<string, unknown>
    for (const key of Object.keys(candidate)) {
      if (!allowedGalleryImageFields.has(key)) {
        throw new ContractValidationError('MOMENT_IMAGE_FIELD_UNKNOWN', `${itemPath}.${key}`, `Moment gallery image field is not allowed: ${key}`)
      }
    }
    const media = requiredGalleryString(
      candidate.media,
      `${itemPath}.media`,
      'MOMENT_IMAGE_MEDIA_EMPTY',
      'Moment gallery image media must be a non-empty string.',
    )
    const alt = requiredGalleryString(
      candidate.alt,
      `${itemPath}.alt`,
      'MOMENT_IMAGE_ALT_EMPTY',
      'Moment gallery image alt must be a non-empty string.',
    )
    const caption = candidate.caption === undefined
      ? undefined
      : requiredGalleryString(
        candidate.caption,
        `${itemPath}.caption`,
        'MOMENT_IMAGE_CAPTION_EMPTY',
        'Moment gallery image caption must be a non-empty string when provided.',
      )
    return { media, alt, ...(caption ? { caption } : {}) }
  })
}

function normalizeId(value: unknown, path = 'id'): string {
  const id = requireString(value, path, 'MOMENT_ID_INVALID', 'Moment id must match YYYYMMDD-HHmmss-xxxxxxxx.').trim()
  if (!MOMENT_ID_PATTERN.test(id)) throw new ContractValidationError('MOMENT_ID_INVALID', path, 'Moment id must match YYYYMMDD-HHmmss-xxxxxxxx.')
  return id
}

export function momentPathFor(id: string): MomentContentPath {
  return `src/content/moments/${normalizeId(id)}.mdx`
}

function assertMomentPath(path: string): asserts path is MomentContentPath {
  if (!momentPathPattern.test(path)) {
    throw new ContractValidationError('MOMENT_PATH_INVALID', path, 'Moment path must be src/content/moments/{id}.mdx.')
  }
}

function normalizedRecord(input: MomentRecord, pathPrefix = ''): MomentRecord {
  const prefix = pathPrefix ? `${pathPrefix}.` : ''
  const candidate = input as unknown as Record<string, unknown>
  const id = normalizeId(input.id, `${prefix}id`.replace(/\.$/, ''))
  const title = optionalTrimmedString(input.title, `${prefix}title`.replace(/\.$/, ''), 'MOMENT_TITLE_INVALID', 'Moment title must be a string when provided.')
  const publishedAt = normalizePublishedAt(input.publishedAt, `${prefix}publishedAt`.replace(/\.$/, ''))
  const tags = normalizeTags(input.tags, `${prefix}tags`.replace(/\.$/, ''))
  const pinnedValue = candidate.pinned
  if (typeof pinnedValue !== 'boolean') {
    throw new ContractValidationError('MOMENT_PINNED_INVALID', `${prefix}pinned`.replace(/\.$/, ''), 'Moment pinned must be a boolean.')
  }
  const contentWarning = optionalTrimmedString(candidate.contentWarning, `${prefix}contentWarning`.replace(/\.$/, ''), 'MOMENT_CONTENT_WARNING_INVALID', 'Moment contentWarning must be a string when provided.')
  const images = normalizeGalleryImages(candidate.images, `${prefix}images`.replace(/\.$/, ''))
  const track = candidate.track === undefined
    ? undefined
    : requiredGalleryString(candidate.track, `${prefix}track`.replace(/\.$/, ''), 'MOMENT_TRACK_INVALID', 'Moment track must be a non-empty string when provided.')
  const body = normalizeBody(input.body, `${prefix}body`.replace(/\.$/, ''))
  return { id, title, publishedAt, tags, pinned: pinnedValue, contentWarning, images, ...(track === undefined ? {} : { track }), body }
}

function hexFrom(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function generateMomentId(now: Date, randomBytes: Uint8Array): string {
  if (!(now instanceof Date) || Number.isNaN(now.valueOf())) {
    throw new ContractValidationError('MOMENT_ID_DATE_INVALID', 'now', 'Moment id generation requires a valid Date.')
  }
  if (!(randomBytes instanceof Uint8Array) || randomBytes.length !== 4) {
    throw new ContractValidationError('MOMENT_ID_RANDOM_BYTES_INVALID', 'randomBytes', 'Moment id generation requires exactly four random bytes.')
  }
  const parts = Object.fromEntries(shanghaiFormatter.formatToParts(now)
    .filter((part) => part.type !== 'literal')
    .map((part) => [part.type, part.value]))
  const year = parts.year
  const month = parts.month
  const day = parts.day
  const hour = parts.hour
  const minute = parts.minute
  const second = parts.second
  if (![year, month, day, hour, minute, second].every((value) => typeof value === 'string' && value.length === 2 || value?.length === 4)) {
    throw new ContractValidationError('MOMENT_ID_DATE_INVALID', 'now', 'Moment id generation could not format the Shanghai timestamp.')
  }
  return `${year}${month}${day}-${hour}${minute}${second}-${hexFrom(randomBytes)}`
}

export function normalizeMoment(input: MomentRecord): MomentRecord {
  return normalizedRecord(input)
}

export function momentBodyMediaIds(body: string): ReadonlySet<string> | null {
  const parsed = parseSafeMdxForPreview(body)
  if (parsed.mode === 'raw-only') return null
  const ids = new Set<string>()
  function visit(node: SafeMdxNode): void {
    if (node.name === 'MediaFigure') {
      const media = node.attributes?.find(attribute => attribute.name === 'media')?.value
      if (typeof media === 'string') ids.add(media)
    }
    node.children?.forEach(visit)
  }
  visit(parsed.root)
  return ids
}

export function parseMomentDocument(path: MomentContentPath, source: string): MomentRecord {
  assertMomentPath(path)
  const { data, body } = parseFrontmatterDocument(source)
  for (const key of Object.keys(data)) {
    if (!allowedFrontmatterFields.has(key)) {
      throw new ContractValidationError('MOMENT_FIELD_UNKNOWN', key, `Moment frontmatter field is not allowed: ${key}`)
    }
  }
  const record = normalizedRecord({
    id: data.id as string,
    title: data.title as string | undefined,
    publishedAt: data.publishedAt as string,
    tags: data.tags as string[],
    pinned: data.pinned as boolean,
    contentWarning: data.contentWarning as string | undefined,
    images: data.images as MomentGalleryImage[] | undefined,
    track: data.track as string | undefined,
    body,
  })
  if (momentPathFor(record.id) !== path) {
    throw new ContractValidationError('MOMENT_PATH_MISMATCH', path, 'Moment filename must match its id.')
  }
  return record
}

export function serializeMomentDocument(input: MomentRecord): string {
  const record = normalizeMoment(input)
  if (momentBodyMediaIds(record.body) === null) {
    throw new ContractValidationError('MDX_UNSAFE', 'body', 'Moment body contains unsupported MDX syntax.')
  }
  const frontmatter: Record<string, unknown> = {
    id: record.id,
    ...(record.title ? { title: record.title } : {}),
    publishedAt: record.publishedAt,
    tags: record.tags,
    ...(record.images && record.images.length > 0 ? { images: record.images } : {}),
    pinned: record.pinned,
    ...(record.contentWarning ? { contentWarning: record.contentWarning } : {}),
    ...(record.track ? { track: record.track } : {}),
  }
  const document = new Document(frontmatter)
  const publishedAt = document.get('publishedAt', true)
  if (isScalar(publishedAt)) publishedAt.type = Scalar.QUOTE_DOUBLE
  return `---\n${document.toString({ lineWidth: 0 })}---\n${record.body}\n`
}
