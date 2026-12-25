import { isMap, isScalar, parseDocument } from 'yaml'

export class FrontmatterParseError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'FrontmatterParseError'
    this.code = code
  }
}

export interface FrontmatterDocument {
  data: Record<string, unknown>
  body: string
}

const identityFields = new Set(['id', 'translationKey'])

export function parseFrontmatterDocument(source: string): FrontmatterDocument {
  const opening = /^(?:\uFEFF)?---[ \t]*(?:\r?\n)/.exec(source)
  if (!opening) throw new FrontmatterParseError('FRONTMATTER_DELIMITER_INVALID', 'Document must start with a YAML frontmatter delimiter.')

  const closingPattern = /^---[ \t]*(?:\r?\n|$)/gm
  closingPattern.lastIndex = opening[0].length
  const closing = closingPattern.exec(source)
  if (!closing) throw new FrontmatterParseError('FRONTMATTER_DELIMITER_INVALID', 'Document must include a closing YAML frontmatter delimiter.')

  const yamlSource = source.slice(opening[0].length, closing.index)
  const document = parseDocument(yamlSource, { uniqueKeys: false })
  if (document.errors.length > 0) {
    throw new FrontmatterParseError('FRONTMATTER_YAML_INVALID', 'Frontmatter is not valid YAML.')
  }
  if (!isMap(document.contents)) {
    throw new FrontmatterParseError('FRONTMATTER_OBJECT_REQUIRED', 'Frontmatter must be a YAML object.')
  }

  const seenKeys = new Set<string>()
  for (const item of document.contents.items) {
    const key = isScalar(item.key) && typeof item.key.value === 'string' ? item.key.value : null
    if (key === null) throw new FrontmatterParseError('FRONTMATTER_YAML_INVALID', 'Frontmatter keys must be plain strings.')
    if (seenKeys.has(key)) {
      if (identityFields.has(key)) throw new FrontmatterParseError('FRONTMATTER_DUPLICATE_IDENTITY', `Frontmatter identity field is duplicated: ${key}`)
      throw new FrontmatterParseError('FRONTMATTER_YAML_INVALID', `Frontmatter field is duplicated: ${key}`)
    }
    seenKeys.add(key)
  }

  const data = document.toJS()
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new FrontmatterParseError('FRONTMATTER_OBJECT_REQUIRED', 'Frontmatter must be a YAML object.')
  }
  return { data: data as Record<string, unknown>, body: source.slice(closing.index + closing[0].length) }
}
