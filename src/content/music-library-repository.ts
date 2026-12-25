import { createEmptyMusicLibrary, parseMusicLibrary, serializeMusicLibrary, type MusicLibrary } from '../contracts/music-library'
import type { ResourceCommit } from '../editor-resources/contracts'
import { GitHubApiError } from '../github/github-client'
import type { BlogRepositoryReader, BlogRepositoryWriter } from './blog-repository-client'

export const MUSIC_LIBRARY_PATH = 'src/content/music/library.json' as const

export interface LoadedMusicLibrary {
  expectedParent: string
  library: MusicLibrary
}

type MusicReader = Pick<BlogRepositoryReader, 'getBranchHead' | 'readText'>
type MusicWriter = Pick<BlogRepositoryWriter, 'commitChanges'>

export class MusicLibraryRepository {
  constructor(private readonly reader: MusicReader, private readonly writer: MusicWriter) {}

  async load(ref?: string): Promise<LoadedMusicLibrary> {
    const expectedParent = ref ?? await this.reader.getBranchHead()
    try {
      return { expectedParent, library: parseMusicLibrary(JSON.parse(await this.reader.readText(MUSIC_LIBRARY_PATH, expectedParent))) }
    } catch (error) {
      if (error instanceof GitHubApiError && error.status === 404 || (error as { status?: unknown }).status === 404) {
        return { expectedParent, library: createEmptyMusicLibrary() }
      }
      throw error
    }
  }

  async save(expectedParent: string, library: MusicLibrary): Promise<ResourceCommit<MusicLibrary>> {
    const content = serializeMusicLibrary(library)
    const value = parseMusicLibrary(JSON.parse(content))
    const result = await this.writer.commitChanges({
      expectedParent,
      message: 'content: save music library on preview',
      changes: [{ kind: 'write', path: MUSIC_LIBRARY_PATH, content }],
    })
    return { previousHead: expectedParent, commit: result.commit, value }
  }
}
