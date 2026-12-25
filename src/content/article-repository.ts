import {
  type BlogContentPath,
  type BlogRepositoryReader,
  type BlogRepositoryWriter,
} from './blog-repository-client'
import { parseFrontmatterDocument } from './frontmatter'
import { parseMediaFigure } from '../media/media-figure'
import { BranchMovedError } from '../github/git-data-client'

export type ArticleDomain = 'academic' | 'engineering' | 'life' | 'games'

export interface ArticleDeletePlan {
  path: BlogContentPath
  title: string
  tags: readonly string[]
  mediaIds: readonly string[]
  expectedParent: string
  confirmationText: string
}

export interface ArticleSummary {
  path: BlogContentPath
  title: string
  domain: ArticleDomain
  subcategory: string
  draft: boolean
  updatedAt: string
  tags: readonly string[]
  mediaIds: readonly string[]
}

export interface ArticleListWarning {
  path: BlogContentPath
  message: string
}

export interface ArticleScanResult {
  articles: readonly ArticleSummary[]
  warnings: readonly ArticleListWarning[]
}

export interface ArticleRepository {
  readonly warnings: readonly ArticleListWarning[]
  scan(ref?: string): Promise<ArticleScanResult>
  list(ref?: string): Promise<readonly ArticleSummary[]>
  planDelete(path: BlogContentPath): Promise<ArticleDeletePlan>
  delete(plan: ArticleDeletePlan, confirmationText: string): Promise<{ commit: string }>
}

export interface ArticleWritePermission {
  canWrite: boolean
  role: string
}

export type ArticlePermissionCheck = () => Promise<ArticleWritePermission>

export class ArticleRepositoryError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'ArticleRepositoryError'
    this.code = code
  }
}

const postPathPattern = /^src\/content\/posts\/(academic|engineering|life|games)\/[^/\\]+\.mdx$/
const canonicalMediaFigurePattern = /<MediaFigure\s+media="(?:&(?:amp|lt|gt|quot|apos);|[^&"<>])*"\s+alt="(?:&(?:amp|lt|gt|quot|apos);|[^&"<>])*"(?:\s+caption="(?:&(?:amp|lt|gt|quot|apos);|[^&"<>])*")?(?:\s+credit="(?:&(?:amp|lt|gt|quot|apos);|[^&"<>])*")?(?:\s+sourceUrl="(?:&(?:amp|lt|gt|quot|apos);|[^&"<>])*")?\s+layout="(?:normal|wide)"\s+\/>/g

function requiredString(data: Record<string, unknown>, field: string): string {
  const value = data[field]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ArticleRepositoryError('ARTICLE_METADATA_INVALID', `Article ${field} must be a non-empty string.`)
  }
  return value
}

function tagsFrom(data: Record<string, unknown>): readonly string[] {
  const value = data.tags ?? []
  if (!Array.isArray(value) || value.some((tag) => typeof tag !== 'string' || tag.trim() === '')) {
    throw new ArticleRepositoryError('ARTICLE_METADATA_INVALID', 'Article tags must be an array of non-empty strings.')
  }
  return value as string[]
}

function mediaIdsFrom(data: Record<string, unknown>, body: string): readonly string[] {
  const mediaIds: string[] = []
  const cover = data.cover
  if (cover !== undefined) {
    if (cover === null || typeof cover !== 'object' || Array.isArray(cover)) {
      throw new ArticleRepositoryError('ARTICLE_METADATA_INVALID', 'Article cover must be an object.')
    }
    const media = (cover as Record<string, unknown>).media
    if (typeof media !== 'string' || media.trim() === '') {
      throw new ArticleRepositoryError('ARTICLE_METADATA_INVALID', 'Article cover media must be a non-empty string.')
    }
    mediaIds.push(media)
  }
  for (const match of body.matchAll(canonicalMediaFigurePattern)) {
    const figure = parseMediaFigure(match[0])
    if (figure) mediaIds.push(figure.media)
  }
  return [...new Set(mediaIds)]
}

function parseArticle(path: BlogContentPath, source: string): ArticleSummary {
  const pathMatch = postPathPattern.exec(path)
  if (!pathMatch) throw new ArticleRepositoryError('ARTICLE_PATH_INVALID', 'Only owned article paths may be managed.')
  const pathDomain = pathMatch[1] as ArticleDomain
  const { data, body } = parseFrontmatterDocument(source)
  const domain = requiredString(data, 'domain')
  if (domain !== pathDomain) {
    throw new ArticleRepositoryError('ARTICLE_DOMAIN_MISMATCH', `Article domain ${domain} does not match its path.`)
  }
  const draft = data.draft ?? false
  if (typeof draft !== 'boolean') throw new ArticleRepositoryError('ARTICLE_METADATA_INVALID', 'Article draft must be a boolean.')
  const rawUpdatedAt = data.updatedAt
  const updatedAt = rawUpdatedAt === undefined || (typeof rawUpdatedAt === 'string' && rawUpdatedAt.trim() === '')
    ? data.publishedAt
    : rawUpdatedAt
  if (typeof updatedAt !== 'string' || updatedAt.trim() === '') {
    throw new ArticleRepositoryError('ARTICLE_METADATA_INVALID', 'Article updatedAt or publishedAt must be a non-empty string.')
  }
  return {
    path,
    title: requiredString(data, 'title'),
    domain: pathDomain,
    subcategory: requiredString(data, 'subcategory'),
    draft,
    updatedAt,
    tags: tagsFrom(data),
    mediaIds: mediaIdsFrom(data, body),
  }
}

export class OwnedArticleRepository implements ArticleRepository {
  readonly reader: BlogRepositoryReader
  readonly writer: BlogRepositoryWriter
  readonly checkPermission: ArticlePermissionCheck
  warnings: readonly ArticleListWarning[] = []
  private readonly issuedDeletePlans = new WeakMap<object, ArticleDeletePlan>()

  constructor(reader: BlogRepositoryReader, writer: BlogRepositoryWriter, checkPermission: ArticlePermissionCheck) {
    this.reader = reader
    this.writer = writer
    this.checkPermission = checkPermission
  }

  async scan(ref?: string): Promise<ArticleScanResult> {
    const tip = ref ?? await this.reader.getBranchHead()
    const paths = await this.reader.listPaths('src/content/posts/', tip)
    const warnings: ArticleListWarning[] = []
    const articles = await Promise.all(paths.map(async (path) => {
      try {
        return parseArticle(path, await this.reader.readText(path, tip))
      } catch (error) {
        warnings.push({ path, message: error instanceof Error ? error.message : 'Unknown article parse error.' })
        return null
      }
    }))
    const result = {
      warnings: warnings.sort((left, right) => left.path.localeCompare(right.path)),
      articles: articles.filter((article): article is ArticleSummary => article !== null)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.path.localeCompare(right.path))
    }
    this.warnings = result.warnings
    return result
  }

  async list(ref?: string): Promise<readonly ArticleSummary[]> {
    return (await this.scan(ref)).articles
  }

  async planDelete(path: BlogContentPath): Promise<ArticleDeletePlan> {
    if (!postPathPattern.test(path)) throw new ArticleRepositoryError('ARTICLE_PATH_INVALID', 'Only owned article paths may be deleted.')
    const expectedParent = await this.reader.getBranchHead()
    const article = parseArticle(path, await this.reader.readText(path, expectedParent))
    const plan: ArticleDeletePlan = Object.freeze({
      path,
      title: article.title,
      tags: Object.freeze([...article.tags]),
      mediaIds: Object.freeze([...article.mediaIds]),
      expectedParent,
      confirmationText: article.title,
    })
    this.issuedDeletePlans.set(plan, Object.freeze({
      ...plan,
      tags: Object.freeze([...plan.tags]),
      mediaIds: Object.freeze([...plan.mediaIds]),
    }))
    return plan
  }

  async delete(plan: ArticleDeletePlan, confirmationText: string): Promise<{ commit: string }> {
    const issued = plan !== null && typeof plan === 'object' ? this.issuedDeletePlans.get(plan) : undefined
    const sameList = (left: readonly string[], right: readonly string[]) => left.length === right.length && left.every((value, index) => value === right[index])
    if (!issued || issued.path !== plan.path || issued.title !== plan.title
      || issued.expectedParent !== plan.expectedParent || issued.confirmationText !== plan.confirmationText
      || !sameList(issued.tags, plan.tags) || !sameList(issued.mediaIds, plan.mediaIds)) {
      throw new ArticleRepositoryError('ARTICLE_DELETE_PLAN_INVALID', 'Deletion plan was not issued by this repository or has been changed.')
    }
    if (confirmationText !== issued.confirmationText) {
      throw new ArticleRepositoryError('ARTICLE_DELETE_CONFIRMATION_MISMATCH', 'Confirmation text must exactly match the article title.')
    }
    if (!postPathPattern.test(issued.path)) throw new ArticleRepositoryError('ARTICLE_PATH_INVALID', 'Only owned article paths may be deleted.')
    const permission = await this.checkPermission()
    if (!permission.canWrite) {
      throw new ArticleRepositoryError('ARTICLE_DELETE_READONLY', `GitHub role ${permission.role} cannot delete preview content.`)
    }
    const current = await this.reader.getBranchHead()
    if (current !== issued.expectedParent) {
      throw new ArticleRepositoryError('ARTICLE_DELETE_CONFLICT', 'editor-preview moved after deletion was planned.')
    }
    const article = parseArticle(issued.path, await this.reader.readText(issued.path, issued.expectedParent))
    if (issued.confirmationText !== article.title || issued.title !== article.title
      || !sameList(issued.tags, article.tags) || !sameList(issued.mediaIds, article.mediaIds)) {
      throw new ArticleRepositoryError('ARTICLE_DELETE_PLAN_INVALID', 'Deletion plan does not match the article at its expected parent.')
    }
    try {
      const result = await this.writer.commitChanges({
        expectedParent: issued.expectedParent,
        message: `content: delete ${issued.title} from preview`,
        changes: [{ kind: 'delete', path: issued.path }],
      })
      this.issuedDeletePlans.delete(plan)
      return result
    } catch (error) {
      if (error instanceof BranchMovedError) {
        throw new ArticleRepositoryError('ARTICLE_DELETE_CONFLICT', 'editor-preview moved while committing the deletion.')
      }
      throw error
    }
  }
}
