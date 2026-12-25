import { validateTagRegistry, type TagRecord } from '../contracts/tag'
import type { ResourceCommit } from '../editor-resources/contracts'
import { BranchMovedError } from '../github/git-data-client'
import type {
  ArticleListWarning,
  ArticleRepository,
  ArticleWritePermission,
} from './article-repository'
import type {
  MomentListWarning,
  MomentRepository,
} from './moment-repository'
import type {
  BlogContentPath,
  BlogRepositoryReader,
  BlogRepositoryWriter,
} from './blog-repository-client'

export interface TagContentReference {
  kind: 'article' | 'moment'
  path: BlogContentPath
  title: string
  tags: readonly string[]
}

export interface TagRepository {
  list(ref?: string): Promise<readonly TagRecord[]>
  create(tag: TagRecord, expectedParent?: string): Promise<ResourceCommit<TagRecord>>
  update(id: string, next: Omit<TagRecord, 'id'>): Promise<{ commit: string }>
  references(id: string): Promise<readonly TagContentReference[]>
  delete(id: string): Promise<{ commit: string }>
}

export type TagPermissionCheck = () => Promise<ArticleWritePermission>
type TagContentWarning = Readonly<{ path: BlogContentPath; message: string }>
type TagScanSnapshot = {
  references: readonly TagContentReference[]
  warnings: readonly TagContentWarning[]
}

export class TagRepositoryError extends Error {
  readonly code: string
  readonly references?: readonly TagContentReference[]
  readonly contentWarnings?: readonly TagContentWarning[]

  constructor(
    code: string,
    message: string,
    references?: readonly TagContentReference[],
    contentWarnings?: readonly TagContentWarning[],
  ) {
    super(message)
    this.name = 'TagRepositoryError'
    this.code = code
    this.references = references
    this.contentWarnings = contentWarnings
  }
}

const tagIdPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

function tagPath(id: string): BlogContentPath {
  if (!tagIdPattern.test(id)) {
    throw new TagRepositoryError('TAG_ID_INVALID', 'Tag id must be a lowercase kebab-case stable identifier.')
  }
  return `src/content/tags/${id}.json`
}

function parseTag(path: BlogContentPath, source: string): TagRecord {
  try {
    return JSON.parse(source) as TagRecord
  } catch {
    throw new TagRepositoryError('TAG_JSON_INVALID', `Tag file is not valid JSON: ${path}`)
  }
}

function serializeTag(tag: TagRecord): string {
  return `${JSON.stringify(tag, null, 2)}\n`
}

function copyTag(tag: TagRecord): TagRecord {
  return { ...tag, aliases: [...tag.aliases] }
}

export class OwnedTagRepository implements TagRepository {
  readonly reader: BlogRepositoryReader
  readonly writer: BlogRepositoryWriter
  readonly articles: ArticleRepository
  readonly moments: MomentRepository
  readonly checkPermission: TagPermissionCheck

  constructor(
    reader: BlogRepositoryReader,
    writer: BlogRepositoryWriter,
    articles: ArticleRepository,
    moments: MomentRepository,
    checkPermission: TagPermissionCheck,
  ) {
    this.reader = reader
    this.writer = writer
    this.articles = articles
    this.moments = moments
    this.checkPermission = checkPermission
  }

  private async listAt(ref: string): Promise<readonly TagRecord[]> {
    const paths = await this.reader.listPaths('src/content/tags/', ref)
    const files = await Promise.all(paths.map(async (path) => ({
      path,
      tag: parseTag(path, await this.reader.readText(path, ref)),
    })))
    validateTagRegistry(files)
    return files.map(({ tag }) => tag).sort((left, right) => left.id.localeCompare(right.id))
  }

  private async requireWritePermission(): Promise<void> {
    const permission = await this.checkPermission()
    if (!permission.canWrite) {
      throw new TagRepositoryError('TAG_WRITE_READONLY', `GitHub role ${permission.role} cannot write preview tags.`)
    }
  }

  private async commit(
    expectedParent: string,
    message: string,
    changes: Parameters<BlogRepositoryWriter['commitChanges']>[0]['changes'],
  ): Promise<{ commit: string }> {
    try {
      return await this.writer.commitChanges({ expectedParent, message, changes })
    } catch (error) {
      if (error instanceof BranchMovedError) {
        throw new TagRepositoryError('TAG_WRITE_CONFLICT', 'editor-preview moved while committing the tag change.')
      }
      throw error
    }
  }

  private freezeWarnings(warnings: ReadonlyArray<{ path: BlogContentPath; message: string }>): readonly TagContentWarning[] {
    return Object.freeze(warnings.map((warning) => Object.freeze({ ...warning })))
  }

  private async scanReferencesAt(id: string, ref: string): Promise<TagScanSnapshot> {
    try {
      const [{ articles, warnings: articleWarnings }, { moments, warnings: momentWarnings }] = await Promise.all([
        this.articles.scan(ref),
        this.moments.scan(ref),
      ])
      const warnings = this.freezeWarnings([...articleWarnings, ...momentWarnings]
        .sort((left, right) => left.path.localeCompare(right.path)))
      if (warnings.length > 0) {
        throw new TagRepositoryError(
          'TAG_REFERENCES_INCOMPLETE',
          `Cannot safely inspect references for tag ${id}: ${warnings.length} content item(s) could not be checked.`,
          undefined,
          warnings,
        )
      }
      const references = Object.freeze([
        ...articles.map((article) => Object.freeze({
          kind: 'article' as const,
          path: article.path,
          title: article.title,
          tags: article.tags,
        })),
        ...moments.map((moment) => Object.freeze({
          kind: 'moment' as const,
          path: moment.path,
          title: moment.title,
          tags: moment.tags,
        })),
      ]
        .filter((content) => content.tags.includes(id))
        .sort((left, right) => left.path.localeCompare(right.path)))
      return { references, warnings }
    } catch (error) {
      if (error instanceof TagRepositoryError) throw error
      throw new TagRepositoryError('TAG_REFERENCES_INCOMPLETE', `Cannot safely inspect references for tag ${id}.`)
    }
  }

  async list(ref?: string): Promise<readonly TagRecord[]> {
    return this.listAt(ref ?? await this.reader.getBranchHead())
  }

  async create(tag: TagRecord, expectedParent?: string): Promise<ResourceCommit<TagRecord>> {
    const value = copyTag(tag)
    await this.requireWritePermission()
    const previousHead = expectedParent ?? await this.reader.getBranchHead()
    const current = await this.listAt(previousHead)
    const path = tagPath(value.id)
    validateTagRegistry([
      ...current.map((item) => ({ path: tagPath(item.id), tag: item })),
      { path, tag: value },
    ])
    const result = await this.commit(previousHead, `content: create tag ${value.id} on preview`, [
      { kind: 'write', path, content: serializeTag(value) },
    ])
    return { previousHead, commit: result.commit, value }
  }

  async update(id: string, next: Omit<TagRecord, 'id'>): Promise<{ commit: string }> {
    const candidate = next as Omit<TagRecord, 'id'> & { id?: unknown }
    if (Object.prototype.hasOwnProperty.call(candidate, 'id')) {
      throw new TagRepositoryError('TAG_ID_IMMUTABLE', 'Tag ids cannot be changed after creation.')
    }
    await this.requireWritePermission()
    const path = tagPath(id)
    const expectedParent = await this.reader.getBranchHead()
    const current = await this.listAt(expectedParent)
    if (!current.some((tag) => tag.id === id)) throw new TagRepositoryError('TAG_NOT_FOUND', `Tag ${id} does not exist.`)
    const updated: TagRecord = { id, label: next.label, aliases: next.aliases, description: next.description }
    const registry = current.map((tag) => tag.id === id ? updated : tag)
    validateTagRegistry(registry.map((tag) => ({ path: tagPath(tag.id), tag })))
    return this.commit(expectedParent, `content: update tag ${id} on preview`, [
      { kind: 'write', path, content: serializeTag(updated) },
    ])
  }

  async references(id: string): Promise<readonly TagContentReference[]> {
    tagPath(id)
    const ref = await this.reader.getBranchHead()
    const current = await this.listAt(ref)
    if (!current.some((tag) => tag.id === id)) throw new TagRepositoryError('TAG_NOT_FOUND', `Tag ${id} does not exist.`)
    return (await this.scanReferencesAt(id, ref)).references
  }

  async delete(id: string): Promise<{ commit: string }> {
    await this.requireWritePermission()
    const path = tagPath(id)
    const expectedParent = await this.reader.getBranchHead()
    const current = await this.listAt(expectedParent)
    if (!current.some((tag) => tag.id === id)) throw new TagRepositoryError('TAG_NOT_FOUND', `Tag ${id} does not exist.`)
    let snapshot: TagScanSnapshot
    try {
      snapshot = await this.scanReferencesAt(id, expectedParent)
    } catch (error) {
      if (error instanceof TagRepositoryError && error.code === 'TAG_REFERENCES_INCOMPLETE') {
        throw new TagRepositoryError(
          'TAG_DELETE_REFERENCES_INCOMPLETE',
          `Cannot safely delete tag ${id}: ${error.contentWarnings?.length ?? 0} content item(s) could not be checked for references.`,
          undefined,
          error.contentWarnings,
        )
      }
      throw error
    }
    const references = snapshot.references
    if (references.length > 0) {
      throw new TagRepositoryError('TAG_DELETE_REFERENCED', `Tag ${id} is referenced by ${references.length} content item(s).`, references)
    }
    return this.commit(expectedParent, `content: delete tag ${id} from preview`, [{ kind: 'delete', path }])
  }
}
