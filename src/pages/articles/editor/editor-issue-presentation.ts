import type { ValidationIssue } from './editor-validation'
import { COPY } from '../../../app/copy'

const wording = COPY.articleEditor.issuePresentation

const FIELDS: Record<string, { label: string; target: string }> = {
  title: { label: wording.labels.title, target: 'title' },
  description: { label: wording.labels.description, target: 'summary' },
  id: { label: wording.labels.id, target: 'stable-id' },
  translationKey: { label: wording.labels.translationKey, target: 'stable-id' },
  domain: { label: wording.labels.domain, target: 'domain' },
  subcategory: { label: wording.labels.subcategory, target: 'subcategory' },
  publishedAt: { label: wording.labels.publishedAt, target: 'published-at' },
  authors: { label: wording.labels.authors, target: 'authors' },
  collections: { label: wording.labels.collections, target: 'collections' },
  tags: { label: wording.labels.tags, target: 'tags-button' },
  cover: { label: wording.labels.cover, target: 'cover-button' },
  'cover.media': { label: wording.labels.cover, target: 'cover-button' },
  'cover.alt': { label: wording.labels.coverAlt, target: 'cover-alt' },
  'cover.credit': { label: wording.labels.coverCredit, target: 'cover-credit' },
  'cover.sourceUrl': { label: wording.labels.coverSourceUrl, target: 'cover-source-url' },
  contentWarning: { label: wording.labels.contentWarning, target: 'warning-type' },
  'contentWarning.type': { label: wording.labels.warningType, target: 'warning-type' },
  'contentWarning.scope': { label: wording.labels.warningScope, target: 'warning-scope' },
  'contentWarning.message': { label: wording.labels.warningMessage, target: 'warning-message' },
  featured: { label: wording.labels.featured, target: 'featured' },
}

/** UI wording only: validation and save eligibility remain owned by the validator. */
export function presentEditorIssue(issue: ValidationIssue): { message: string; target?: string } {
  const field = issue.path.replace(/^frontmatter\./, '').replace(/\[\d+\]$/, '')
  const descriptor = FIELDS[field]
  const label = descriptor?.label ?? wording.labels.fallback
  const target = issue.code === 'POST_DOMAIN_MISMATCH' ? 'domain'
    : issue.path === 'body' ? 'body'
    : issue.path === 'path' ? 'stable-id'
      : issue.path === 'collection' ? 'domain' : descriptor?.target
  let message: string
  switch (issue.code) {
    case 'ARTICLE_FIELD_REQUIRED': message = field === 'publishedAt' ? wording.publishedAtRequired : wording.required(label); break
    case 'POST_ID_INVALID':
    case 'POST_TRANSLATION_KEY_INVALID': message = wording.invalidId(label); break
    case 'POST_ID_PATH_MISMATCH': message = wording.idPathMismatch; break
    case 'POST_DOMAIN_MISMATCH': message = wording.domainMismatch; break
    case 'POST_DOMAIN_INVALID': message = wording.domainInvalid; break
    case 'POST_SUBCATEGORY_INVALID': message = wording.subcategoryInvalid; break
    case 'POST_TAG_INVALID':
    case 'POST_TAG_UNKNOWN': message = wording.tagUnknown; break
    case 'POST_MEDIA_INVALID':
    case 'POST_MEDIA_UNKNOWN': message = issue.path === 'body' ? wording.bodyMediaUnknown : wording.coverMediaUnknown; break
    case 'ARTICLE_SOURCE_URL_INVALID': message = wording.sourceUrlInvalid; break
    case 'MDX_UNSAFE': message = wording.mdxUnsafe; break
    case 'REGISTRY_NOT_READY': message = wording.registryNotReady; break
    case 'ARTICLE_PATH_INVALID': message = wording.pathInvalid; break
    case 'ARTICLE_COLLECTION_INVALID': message = wording.collectionInvalid; break
    case 'ARTICLE_FIELD_TYPE_INVALID': message = wording.fieldTypeInvalid(label); break
    case 'ARTICLE_CONTENT_WARNING_INVALID': message = wording.warningInvalid; break
    case 'ARTICLE_COVER_INVALID': message = wording.coverInvalid; break
    case 'ARTICLE_BODY_INVALID': message = wording.bodyInvalid; break
    default: message = wording.fallback(issue.code)
  }
  return { message, ...(target ? { target: `article-editor-${target}` } : {}) }
}
