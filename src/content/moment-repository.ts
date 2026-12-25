import { validateTagRegistry } from '../contracts/tag'
import {
  type MomentContentPath,
  type MomentRecord,
  momentPathFor,
  normalizeMoment,
  parseMomentDocument,
  serializeMomentDocument,
} from '../contracts/moment'
import { BranchMovedError } from '../github/git-data-client'
import type {
  BlogContentPath,
  BlogRepositoryReader,
  BlogRepositoryWriter,
} from './blog-repository-client'
import type { ArticleWritePermission } from './article-repository'

export interface MomentSummary {
  kind: 'moment'
  path: MomentContentPath
  id: string
  title: string
  publishedAt: string
  tags: readonly string[]
  pinned: boolean
  excerpt: string
}

export interface LoadedMoment {
  record: MomentRecord
  path: MomentContentPath
  expectedParent: string
}

export interface MomentListWarning {
  path: MomentContentPath
  message: string
}

export interface MomentRepository {
  scan(ref?: string): Promise<{ moments: readonly MomentSummary[]; warnings: readonly MomentListWarning[] }>
  captureCreateBase(): Promise<string>
  load(path: MomentContentPath, ref?: string): Promise<LoadedMoment>
  create(record: MomentRecord, expectedParent: string): Promise<{ commit: string }>
  update(loaded: LoadedMoment, record: MomentRecord): Promise<{ commit: string }>
}

export type MomentPermissionCheck = () => Promise<ArticleWritePermission>

export class MomentRepositoryError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'MomentRepositoryError'
    this.code = code
  }
}

function parseTag(path: BlogContentPath, source: string): { id: string; label: string; aliases: string[]; description: string } {
  try {
    return JSON.parse(source) as { id: string; label: string; aliases: string[]; description: string }
  } catch {
    throw new MomentRepositoryError('MOMENT_TAG_REGISTRY_INVALID', `Tag file is not valid JSON: ${path}`)
  }
}

function excerptFromBody(body: string): string {
  return body.trim().replace(/\s+/g, ' ')
}

function sortMoments<T extends { pinned: boolean; publishedAt: string; id: string }>(moments: readonly T[]): T[] {
  return [...moments].sort((left, right) =>
    Number(right.pinned) - Number(left.pinned)
    || Date.parse(right.publishedAt) - Date.parse(left.publishedAt)
    || left.id.localeCompare(right.id))
}

export class OwnedMomentRepository implements MomentRepository {
  readonly reader: BlogRepositoryReader
  readonly writer: BlogRepositoryWriter
  readonly checkPermission: MomentPermissionCheck

  constructor(reader: BlogRepositoryReader, writer: BlogRepositoryWriter, checkPermission: MomentPermissionCheck) {
    this.reader = reader
    this.writer = writer
    this.checkPermission = checkPermission
  }

  private async requireWritePermission(): Promise<void> {
    const permission = await this.checkPermission()
    if (!permission.canWrite) {
      throw new MomentRepositoryError('MOMENT_WRITE_READONLY', `GitHub role ${permission.role} cannot write preview moments.`)
    }
  }

  private async validateTagsAt(ref: string, tags: readonly string[]): Promise<void> {
    const paths = await this.reader.listPaths('src/content/tags/', ref)
    const files = await Promise.all(paths.map(async (path) => ({
      path,
      tag: parseTag(path, await this.reader.readText(path, ref)),
    })))
    validateTagRegistry(files)
    const knownTags = new Set(files.map(({ tag }) => tag.id))
    for (const [index, tag] of tags.entries()) {
      if (!knownTags.has(tag)) {
        throw new MomentRepositoryError('MOMENT_TAG_UNKNOWN', `Moment tag ${tag} at tags[${index}] is not registered.`)
      }
    }
  }

  async scan(ref?: string): Promise<{ moments: readonly MomentSummary[]; warnings: readonly MomentListWarning[] }> {
    const tip = ref ?? await this.reader.getBranchHead()
    const paths = await this.reader.listPaths('src/content/moments/', tip)
    const warnings: MomentListWarning[] = []
    const parsed: Array<MomentSummary | null> = await Promise.all(paths.map(async (path) => {
      try {
        const record = parseMomentDocument(path as MomentContentPath, await this.reader.readText(path, tip))
        const excerpt = excerptFromBody(record.body)
        const summary: MomentSummary = {
          kind: 'moment' as const,
          path: path as MomentContentPath,
          id: record.id,
          title: record.title ?? excerpt,
          publishedAt: record.publishedAt,
          tags: [...record.tags],
          pinned: record.pinned,
          excerpt,
        }
        return summary
      } catch (error) {
        warnings.push({ path: path as MomentContentPath, message: error instanceof Error ? error.message : 'Unknown moment parse error.' })
        return null
      }
    }))
    return {
      moments: sortMoments(parsed.filter((item): item is MomentSummary => item !== null)),
      warnings: warnings.sort((left, right) => left.path.localeCompare(right.path)),
    }
  }

  async captureCreateBase(): Promise<string> {
    return this.reader.getBranchHead()
  }

  async load(path: MomentContentPath, ref?: string): Promise<LoadedMoment> {
    const expectedParent = ref ?? await this.reader.getBranchHead()
    return {
      expectedParent,
      path,
      record: parseMomentDocument(path, await this.reader.readText(path, expectedParent)),
    }
  }

  private async commit(expectedParent: string, record: MomentRecord): Promise<{ commit: string }> {
    try {
      return await this.writer.commitChanges({
        expectedParent,
        message: `content: save moment ${record.id} on preview`,
        changes: [{
          kind: 'write',
          path: momentPathFor(record.id),
          content: serializeMomentDocument(record),
        }],
      })
    } catch (error) {
      if (error instanceof BranchMovedError) {
        throw new MomentRepositoryError('MOMENT_WRITE_CONFLICT', 'editor-preview moved while committing the moment change.')
      }
      throw error
    }
  }

  async create(record: MomentRecord, expectedParent: string): Promise<{ commit: string }> {
    const normalized = normalizeMoment(record)
    await this.requireWritePermission()
    const currentHead = await this.reader.getBranchHead()
    if (currentHead !== expectedParent) {
      throw new MomentRepositoryError('MOMENT_WRITE_CONFLICT', 'editor-preview moved after this moment session was opened.')
    }
    await this.validateTagsAt(expectedParent, normalized.tags)
    const existingPaths = await this.reader.listPaths('src/content/moments/', expectedParent)
    if (existingPaths.includes(momentPathFor(normalized.id))) {
      throw new MomentRepositoryError('MOMENT_ID_CONFLICT', `Moment ${normalized.id} already exists on preview.`)
    }
    return this.commit(expectedParent, normalized)
  }

  async update(loaded: LoadedMoment, record: MomentRecord): Promise<{ commit: string }> {
    const normalized = normalizeMoment(record)
    if (normalized.id !== loaded.record.id || momentPathFor(normalized.id) !== loaded.path) {
      throw new MomentRepositoryError('MOMENT_ID_IMMUTABLE', 'Existing moment ids cannot be changed after creation.')
    }
    await this.requireWritePermission()
    const currentHead = await this.reader.getBranchHead()
    if (currentHead !== loaded.expectedParent) {
      throw new MomentRepositoryError('MOMENT_WRITE_CONFLICT', 'editor-preview moved after this moment was loaded.')
    }
    await this.validateTagsAt(loaded.expectedParent, normalized.tags)
    return this.commit(loaded.expectedParent, normalized)
  }
}
