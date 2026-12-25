import { COPY } from '../../../app/copy'

// Keep this state module discoverable by the shared-copy source guard. The
// state itself has no user-facing text yet.
void COPY

export interface EditorDocument {
  path: string
  collection: string
  frontmatter: Record<string, unknown>
  body: string
}

export type EditorDocumentPatch = Partial<Omit<EditorDocument, 'frontmatter'>> & {
  /**
   * Frontmatter updates recursively merge nested objects. An editor field
   * should never remove metadata it does not know about; arrays and scalar
   * values are replaced as a whole.
   */
  frontmatter?: Record<string, unknown>
}

export interface EditorState {
  update(patch: EditorDocumentPatch): void
  snapshot(): EditorDocument
}

function clone<T>(value: T): T {
  const structured = (globalThis as { structuredClone?: <U>(input: U) => U }).structuredClone
  if (typeof structured === 'function') {
    try {
      return structured(value)
    } catch {
      // Frontmatter normally consists of structured-cloneable YAML values.
      // Keep a small recursive fallback for test doubles and unusual values.
    }
  }

  if (Array.isArray(value)) return value.map((item) => clone(item)) as T
  if (value && typeof value === 'object') {
    const output: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) output[key] = clone(item)
    return output as T
  }
  return value
}

function cloneDocument(document: EditorDocument): EditorDocument {
  return {
    path: document.path,
    collection: document.collection,
    frontmatter: clone(document.frontmatter),
    body: document.body,
  }
}

function mergeValues(base: unknown, patch: unknown): unknown {
  if (!base || typeof base !== 'object' || Array.isArray(base)
    || !patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return clone(patch)
  }

  const output = clone(base) as Record<string, unknown>
  for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
    if (value === undefined) {
      delete output[key]
      continue
    }
    output[key] = key in output ? mergeValues(output[key], value) : clone(value)
  }
  return output
}

export function createEditorState(document: EditorDocument): EditorState {
  let current = cloneDocument(document)

  return {
    update(patch: EditorDocumentPatch): void {
      if (patch.path !== undefined) current.path = patch.path
      if (patch.collection !== undefined) current.collection = patch.collection
      if (patch.body !== undefined) current.body = patch.body
      if (patch.frontmatter !== undefined) {
        current.frontmatter = mergeValues(current.frontmatter, patch.frontmatter) as Record<string, unknown>
      }
    },

    snapshot(): EditorDocument {
      return cloneDocument(current)
    },
  }
}

export { cloneDocument }
