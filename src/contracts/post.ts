import { ContractValidationError } from './error'
import { isDomain, isSubcategory } from './taxonomy'

export interface PostReferenceInput {
  domain: string
  subcategory: string
  tags: string[]
  translationKey: string
  id: string
  coverMedia?: string
}

const STABLE_KEY_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function validatePostReferences(
  post: PostReferenceInput,
  tagIds: ReadonlySet<string>,
  mediaIds: ReadonlySet<string>,
): void {
  if (!isDomain(post.domain)) {
    throw new ContractValidationError('POST_DOMAIN_INVALID', 'domain', 'Post domain is not supported.')
  }
  if (!isSubcategory(post.domain, post.subcategory)) {
    throw new ContractValidationError('POST_SUBCATEGORY_INVALID', 'subcategory', 'Post subcategory is not supported for this domain.')
  }
  if (!STABLE_KEY_PATTERN.test(post.id)) {
    throw new ContractValidationError('POST_ID_INVALID', 'id', 'Post id must be a lowercase stable slug.')
  }
  if (!STABLE_KEY_PATTERN.test(post.translationKey)) {
    throw new ContractValidationError('POST_TRANSLATION_KEY_INVALID', 'translationKey', 'Translation key must be a lowercase stable slug.')
  }
  for (const [index, tagId] of post.tags.entries()) {
    if (!tagIds.has(tagId)) {
      throw new ContractValidationError('POST_TAG_UNKNOWN', `tags[${index}]`, 'Post references an unknown tag.')
    }
  }
  if (post.coverMedia !== undefined && !mediaIds.has(post.coverMedia)) {
    throw new ContractValidationError('POST_MEDIA_UNKNOWN', 'coverMedia', 'Post references unknown cover media.')
  }
}
