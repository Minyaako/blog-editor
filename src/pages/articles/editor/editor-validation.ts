import { COPY } from '../../../app/copy'
import { classifyMdxSync } from '../../../content/mdx-safety'
import { parseMediaFigure } from '../../../media/media-figure'
import { isSafePublicHttpsUrl } from '../../../media/contracts'
import { isDomain, isSubcategory } from '../../../contracts/taxonomy'
import type { EditorDocument } from './editor-state'

void COPY

export interface ValidationIssue {
  code: string
  path: string
  message: string
}

export interface EditorValidationOptions {
  /** Stable IDs currently loaded from src/content/tags. */
  tagIds?: Iterable<string | { readonly id: string }>
  /** Alias accepted by callers that pass the registry collection directly. */
  tags?: Iterable<string | { readonly id: string }>
  registeredTags?: Iterable<string | { readonly id: string }>
  /** Logical media IDs currently loaded from media/media.lock.json. */
  mediaIds?: Iterable<string | { readonly id: string }>
  /** Aliases accepted by callers that pass the registry collection directly. */
  media?: Iterable<string | { readonly id: string }>
  registeredMedia?: Iterable<string | { readonly id: string }>
}

export type EditorValidationResult =
  | { ok: true }
  | { ok: false; issues: ValidationIssue[] }

export interface EditorReferenceIds {
  readonly tagIds: ReadonlySet<string>
  readonly mediaIds: ReadonlySet<string>
}

export const STABLE_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

const ARTICLE_PATH_PATTERN = /^src\/content\/posts\/(academic|engineering|life|games)\/([^/\\]+)\.mdx$/
const MEDIA_FIGURE_PATTERN = /<MediaFigure\b[\s\S]*?\/>/g

function idSet(value: Iterable<string | { readonly id: string }> | undefined): Set<string> | undefined {
  if (value === undefined) return undefined
  return new Set([...value].flatMap((item) => {
    if (typeof item === 'string') return [item]
    return item && typeof item.id === 'string' ? [item.id] : []
  }))
}

function issue(code: string, path: string, message: string): ValidationIssue {
  return { code, path, message }
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function validDate(value: unknown): boolean {
  if (value instanceof Date) return !Number.isNaN(value.getTime())
  if (typeof value !== 'string' || value.trim() === '') return false
  return !Number.isNaN(new Date(value).getTime())
}

function addRequiredString(
  frontmatter: Record<string, unknown>,
  field: string,
  issues: ValidationIssue[],
): string | undefined {
  const value = frontmatter[field]
  if (!nonEmptyString(value)) {
    issues.push(issue('ARTICLE_FIELD_REQUIRED', `frontmatter.${field}`, `${field} must be a non-empty string.`))
    return undefined
  }
  return value
}

function validateList(
  frontmatter: Record<string, unknown>,
  field: string,
  issues: ValidationIssue[],
  options: { required?: boolean; nonEmpty?: boolean } = {},
): string[] | undefined {
  const value = frontmatter[field]
  if (value === undefined && !options.required) return []
  if (!Array.isArray(value)) {
    issues.push(issue('ARTICLE_FIELD_TYPE_INVALID', `frontmatter.${field}`, `${field} must be a list.`))
    return undefined
  }
  const result: string[] = []
  value.forEach((entry, index) => {
    if (!nonEmptyString(entry)) {
      issues.push(issue('ARTICLE_FIELD_TYPE_INVALID', `frontmatter.${field}[${index}]`, `${field} entries must be non-empty strings.`))
      return
    }
    result.push(entry)
  })
  if (options.required && result.length === 0) {
    issues.push(issue('ARTICLE_FIELD_REQUIRED', `frontmatter.${field}`, `${field} must contain at least one entry.`))
  }
  return result
}

function validateCover(
  value: unknown,
  issues: ValidationIssue[],
  registeredMedia: Set<string> | undefined,
): string | undefined {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    issues.push(issue('ARTICLE_COVER_INVALID', 'frontmatter.cover', 'cover must be an object.'))
    return undefined
  }
  const cover = value as Record<string, unknown>
  const media = cover.media
  if (!nonEmptyString(media) || !STABLE_ID_PATTERN.test(media)) {
    issues.push(issue('POST_MEDIA_INVALID', 'frontmatter.cover.media', 'Cover media must be a lowercase stable ID.'))
  } else if (registeredMedia && !registeredMedia.has(media)) {
    issues.push(issue('POST_MEDIA_UNKNOWN', 'frontmatter.cover.media', `Unknown cover media ID: ${media}.`))
  }
  for (const field of ['alt', 'credit'] as const) {
    if (!nonEmptyString(cover[field])) {
      issues.push(issue('ARTICLE_FIELD_REQUIRED', `frontmatter.cover.${field}`, `${field} must be a non-empty string.`))
    }
  }
  if (cover.sourceUrl !== undefined && (!nonEmptyString(cover.sourceUrl) || !isSafePublicHttpsUrl(cover.sourceUrl))) {
    issues.push(issue('ARTICLE_SOURCE_URL_INVALID', 'frontmatter.cover.sourceUrl', 'sourceUrl must be a safe public HTTPS URL.'))
  }
  return nonEmptyString(media) ? media : undefined
}

function validateWarning(value: unknown, issues: ValidationIssue[]): void {
  if (value === undefined) return
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    issues.push(issue('ARTICLE_CONTENT_WARNING_INVALID', 'frontmatter.contentWarning', 'contentWarning must be an object.'))
    return
  }
  const warning = value as Record<string, unknown>
  if (warning.type !== undefined && !['none', 'spoiler', 'sensitive'].includes(String(warning.type))) {
    issues.push(issue('ARTICLE_CONTENT_WARNING_INVALID', 'frontmatter.contentWarning.type', 'contentWarning.type is unsupported.'))
  }
  if (warning.scope !== undefined && !['none', 'page', 'blocks'].includes(String(warning.scope))) {
    issues.push(issue('ARTICLE_CONTENT_WARNING_INVALID', 'frontmatter.contentWarning.scope', 'contentWarning.scope is unsupported.'))
  }
  if (warning.message !== undefined && typeof warning.message !== 'string') {
    issues.push(issue('ARTICLE_CONTENT_WARNING_INVALID', 'frontmatter.contentWarning.message', 'contentWarning.message must be a string.'))
  }
}

function resolveOptions(
  options: EditorValidationOptions | Iterable<string | { readonly id: string }> | undefined,
  mediaIds: Iterable<string | { readonly id: string }> | undefined,
): EditorValidationOptions {
  if (options && typeof options === 'object' && !(Symbol.iterator in options)) {
    const candidate = options as EditorValidationOptions
    return {
      tagIds: candidate.tagIds ?? candidate.tags ?? candidate.registeredTags,
      mediaIds: candidate.mediaIds ?? candidate.media ?? candidate.registeredMedia ?? mediaIds,
    }
  }
  if (options && typeof options === 'object' && Symbol.iterator in options) {
    return { tagIds: options as Iterable<string>, mediaIds }
  }
  return { mediaIds }
}

export function collectEditorReferenceIds(document: EditorDocument): EditorReferenceIds {
  const tagIds = new Set(stableStringList(document.frontmatter?.tags))
  const mediaIds = new Set<string>()
  const cover = document.frontmatter?.cover
  if (cover && typeof cover === 'object' && !Array.isArray(cover)) {
    const media = (cover as Record<string, unknown>).media
    if (typeof media === 'string' && media.trim() !== '') mediaIds.add(media)
  }
  if (typeof document.body === 'string') {
    for (const match of document.body.matchAll(MEDIA_FIGURE_PATTERN)) {
      const figure = parseMediaFigure(match[0])
      if (figure) mediaIds.add(figure.media)
    }
  }
  return { tagIds, mediaIds }
}

function stableStringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    : []
}

/**
 * Validate one editor document before a Git write. Both registries must be
 * loaded before validation; omitted registries produce REGISTRY_NOT_READY
 * issues instead of silently skipping reference checks.
 */
export function validateEditorDocument(
  document: EditorDocument,
  options?: EditorValidationOptions | Iterable<string | { readonly id: string }>,
  mediaIds?: Iterable<string | { readonly id: string }>,
): EditorValidationResult {
  const issues: ValidationIssue[] = []
  const registry = resolveOptions(options, mediaIds)
  const registeredTags = idSet(registry.tagIds)
  const registeredMedia = idSet(registry.mediaIds)

  if (!document || typeof document !== 'object') {
    return { ok: false, issues: [issue('ARTICLE_DOCUMENT_INVALID', 'document', 'Editor document must be an object.')] }
  }
  if (!nonEmptyString(document.path)) issues.push(issue('ARTICLE_PATH_INVALID', 'path', 'Article path must be non-empty.'))
  if (!nonEmptyString(document.collection)) issues.push(issue('ARTICLE_COLLECTION_INVALID', 'collection', 'Article collection must be non-empty.'))
  if (typeof document.body !== 'string') {
    issues.push(issue('ARTICLE_BODY_INVALID', 'body', 'Article body must be a string.'))
  }
  if (!document.frontmatter || typeof document.frontmatter !== 'object' || Array.isArray(document.frontmatter)) {
    issues.push(issue('FRONTMATTER_OBJECT_REQUIRED', 'frontmatter', 'Frontmatter must be an object.'))
    return issues.length > 0 ? { ok: false, issues } : { ok: true }
  }

  if (!registeredTags) {
    issues.push(issue('REGISTRY_NOT_READY', 'registry.tags', 'Tag registry must be loaded before validating article references.'))
  }
  if (!registeredMedia) {
    issues.push(issue('REGISTRY_NOT_READY', 'registry.media', 'Media registry must be loaded before validating article references.'))
  }

  const frontmatter = document.frontmatter
  const id = addRequiredString(frontmatter, 'id', issues)
  const title = addRequiredString(frontmatter, 'title', issues)
  const description = addRequiredString(frontmatter, 'description', issues)
  const translationKey = addRequiredString(frontmatter, 'translationKey', issues)
  const publishedAt = frontmatter.publishedAt
  if (!validDate(publishedAt)) issues.push(issue('ARTICLE_FIELD_REQUIRED', 'frontmatter.publishedAt', 'publishedAt must be a valid date.'))
  if (frontmatter.updatedAt !== undefined && !validDate(frontmatter.updatedAt)) {
    issues.push(issue('ARTICLE_FIELD_TYPE_INVALID', 'frontmatter.updatedAt', 'updatedAt must be a valid date.'))
  }

  if (id !== undefined && !STABLE_ID_PATTERN.test(id)) {
    issues.push(issue('POST_ID_INVALID', 'frontmatter.id', 'id must be a lowercase stable ID.'))
  }
  if (translationKey !== undefined && !STABLE_ID_PATTERN.test(translationKey)) {
    issues.push(issue('POST_TRANSLATION_KEY_INVALID', 'frontmatter.translationKey', 'translationKey must be a lowercase stable ID.'))
  }
  if (title !== undefined && title.length > 0 && typeof title !== 'string') {
    issues.push(issue('ARTICLE_FIELD_TYPE_INVALID', 'frontmatter.title', 'title must be a string.'))
  }
  if (description !== undefined && description.length > 0 && typeof description !== 'string') {
    issues.push(issue('ARTICLE_FIELD_TYPE_INVALID', 'frontmatter.description', 'description must be a string.'))
  }

  const domain = frontmatter.domain
  if (!nonEmptyString(domain) || !isDomain(domain)) {
    issues.push(issue('POST_DOMAIN_INVALID', 'frontmatter.domain', 'domain is not a supported article domain.'))
  }
  const subcategory = frontmatter.subcategory
  if (!nonEmptyString(subcategory) || (nonEmptyString(domain) && isDomain(domain) && !isSubcategory(domain, subcategory))) {
    issues.push(issue('POST_SUBCATEGORY_INVALID', 'frontmatter.subcategory', 'subcategory is not supported for this domain.'))
  }

  if (nonEmptyString(domain) && isDomain(domain)) {
    if (document.collection !== `posts_${domain}`) {
      issues.push(issue('ARTICLE_COLLECTION_INVALID', 'collection', `collection must be posts_${domain}.`))
    }
    const pathMatch = ARTICLE_PATH_PATTERN.exec(document.path)
    if (!pathMatch) {
      issues.push(issue('ARTICLE_PATH_INVALID', 'path', 'Article path must be an owned .mdx post path.'))
    } else {
      if (pathMatch[1] !== domain) issues.push(issue('POST_DOMAIN_MISMATCH', 'path', 'Article path domain does not match frontmatter domain.'))
      if (!STABLE_ID_PATTERN.test(pathMatch[2])) issues.push(issue('ARTICLE_PATH_INVALID', 'path', 'Article filename must be a lowercase stable ID.'))
      if (id !== undefined && pathMatch[2] !== id) {
        issues.push(issue('POST_ID_PATH_MISMATCH', 'frontmatter.id', 'Article filename must match frontmatter.id.'))
      }
    }
  }

  const tags = validateList(frontmatter, 'tags', issues)
  tags?.forEach((tagId, index) => {
    if (!STABLE_ID_PATTERN.test(tagId)) issues.push(issue('POST_TAG_INVALID', `frontmatter.tags[${index}]`, 'Tag must be a lowercase stable ID.'))
    if (registeredTags && !registeredTags.has(tagId)) issues.push(issue('POST_TAG_UNKNOWN', `frontmatter.tags[${index}]`, `Unknown tag ID: ${tagId}.`))
  })
  validateList(frontmatter, 'collections', issues)
  validateList(frontmatter, 'authors', issues, { required: true })

  const coverMedia = validateCover(frontmatter.cover, issues, registeredMedia)
  validateWarning(frontmatter.contentWarning, issues)
  for (const [field, expected] of [['draft', 'boolean'], ['featured', 'boolean']] as const) {
    if (frontmatter[field] !== undefined && typeof frontmatter[field] !== expected) {
      issues.push(issue('ARTICLE_FIELD_TYPE_INVALID', `frontmatter.${field}`, `${field} must be a boolean.`))
    }
  }
  if (frontmatter.lang !== undefined && frontmatter.lang !== 'zh-CN') {
    issues.push(issue('ARTICLE_LANG_INVALID', 'frontmatter.lang', 'lang must be zh-CN.'))
  }
  if (frontmatter.license !== undefined && frontmatter.license !== 'CC-BY-4.0') {
    issues.push(issue('ARTICLE_LICENSE_INVALID', 'frontmatter.license', 'license must be CC-BY-4.0.'))
  }

  if (typeof document.body === 'string') {
    const mdx = classifyMdxSync(document.body)
    if (mdx.mode === 'raw-only') {
      issues.push(issue('MDX_UNSAFE', 'body', 'Body contains MDX syntax that cannot be safely edited.'))
    }
    if (registeredMedia) {
      for (const match of document.body.matchAll(MEDIA_FIGURE_PATTERN)) {
        const figure = parseMediaFigure(match[0])
        if (figure && !registeredMedia.has(figure.media)) {
          issues.push(issue('POST_MEDIA_UNKNOWN', 'body', `Unknown media ID: ${figure.media}.`))
        }
      }
    }
  }

  // Keep the editor's checks aligned with the existing post reference
  // contract.  The explicit checks above let us return all issues in one pass.
  void coverMedia
  return issues.length > 0 ? { ok: false, issues } : { ok: true }
}
