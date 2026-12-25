import { ContractValidationError } from './error'

export interface TagRecord {
  id: string
  label: string
  aliases: string[]
  description: string
}

export const TAG_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/**
 * Locale-independent case folding for lookup keys. JavaScript has no full
 * Unicode case-fold primitive, so this deterministic approximation applies
 * the compatibility form, invariant lowercase, and the key equivalences
 * needed by the registry (Greek final sigma and German sharp s).
 */
export function normalizeTagLookup(value: string): string {
  return value
    .trim()
    .normalize('NFKC')
    .toLowerCase()
    .replaceAll('ς', 'σ')
    .replaceAll('ß', 'ss')
}

export function validateTagRegistry(
  files: ReadonlyArray<{ path: string; tag: TagRecord }>,
): void {
  const seenIds = new Map<string, string>()
  const seenLookups = new Map<string, string>()

  for (const file of files) {
    const { path } = file
    const field = (name: string) => `${path}.${name}`
    const candidate = file.tag as unknown
    if (typeof candidate !== 'object' || candidate === null) {
      throw new ContractValidationError('TAG_RECORD_INVALID', path, 'Tag record must be an object.')
    }
    const tag = candidate as TagRecord

    if (typeof tag.id !== 'string' || !TAG_ID_PATTERN.test(tag.id)) {
      throw new ContractValidationError('TAG_ID_INVALID', field('id'), 'Tag id must be a lowercase stable slug.')
    }

    const expectedFilename = `${tag.id}.json`
    const filename = path.replaceAll('\\', '/').split('/').pop() ?? ''
    if (filename !== expectedFilename) {
      throw new ContractValidationError('TAG_FILENAME_MISMATCH', path, 'Tag filename must match its id.')
    }

    if (typeof tag.label !== 'string') {
      throw new ContractValidationError('TAG_LABEL_INVALID', field('label'), 'Tag label must be a string.')
    }
    if (tag.label.trim() === '') {
      throw new ContractValidationError('TAG_LABEL_EMPTY', field('label'), 'Tag label must not be empty.')
    }
    if (typeof tag.description !== 'string') {
      throw new ContractValidationError('TAG_DESCRIPTION_INVALID', field('description'), 'Tag description must be a string.')
    }
    if (tag.description.trim() === '') {
      throw new ContractValidationError('TAG_DESCRIPTION_EMPTY', field('description'), 'Tag description must not be empty.')
    }
    if (!Array.isArray(tag.aliases)) {
      throw new ContractValidationError('TAG_ALIASES_INVALID', field('aliases'), 'Tag aliases must be a list.')
    }

    if (seenIds.has(tag.id)) {
      throw new ContractValidationError('TAG_ID_DUPLICATE', field('id'), 'Tag id is already registered.')
    }
    seenIds.set(tag.id, path)

    const lookups: Array<{ value: string; path: string }> = [
      { value: tag.label, path: field('label') },
      ...tag.aliases.map((alias, index) => ({ value: alias, path: `${path}.aliases[${index}]` })),
    ]

    for (const lookup of lookups) {
      if (typeof lookup.value !== 'string') {
        const code = lookup.path.endsWith('.label') ? 'TAG_LABEL_INVALID' : 'TAG_ALIAS_INVALID'
        throw new ContractValidationError(code, lookup.path, 'Tag lookup value must be a string.')
      }
      if (lookup.value.trim() === '') {
        if (lookup.path.endsWith('.label')) {
          throw new ContractValidationError('TAG_LABEL_EMPTY', lookup.path, 'Tag label must not be empty.')
        }
        throw new ContractValidationError('TAG_ALIAS_EMPTY', lookup.path, 'Tag alias must not be empty.')
      }
      const normalized = normalizeTagLookup(lookup.value)
      const owner = seenLookups.get(normalized)
      if (owner && owner !== tag.id) {
        throw new ContractValidationError('TAG_LOOKUP_COLLISION', lookup.path, 'Tag label or alias collides with another tag.')
      }
      seenLookups.set(normalized, tag.id)
    }
  }
}
