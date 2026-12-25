import { createProcessor } from '@mdx-js/mdx'
import remarkMath from 'remark-math'
import remarkGfm from 'remark-gfm'

export type MdxEditMode =
  | { mode: 'richtext' }
  | { mode: 'raw-only'; reasons: Array<{ code: string; position?: unknown }> }

export interface MdxSafetyReason {
  readonly code: string
  readonly position?: unknown
}

export interface SafeMdxNode {
  readonly type: string
  readonly name?: string
  readonly value?: string
  readonly depth?: number
  readonly ordered?: boolean
  readonly start?: number | null
  readonly url?: string
  readonly title?: string | null
  readonly lang?: string | null
  readonly align?: readonly (string | null)[]
  readonly attributes?: readonly {
    readonly type?: string
    readonly name?: string
    readonly value?: unknown
    readonly position?: unknown
  }[]
  readonly children?: readonly SafeMdxNode[]
  readonly position?: unknown
}

export type SafeMdxRoot = SafeMdxNode & { readonly type: 'root' }

export type SafeMdxParseResult =
  | { readonly mode: 'safe'; readonly root: SafeMdxRoot }
  | { readonly mode: 'raw-only'; readonly reasons: readonly MdxSafetyReason[] }

export class UnsafeMdxError extends Error {
  readonly mode = 'raw-only' as const
  readonly reasons: Array<{ code: string; position?: unknown }>

  constructor(reasons: Array<{ code: string; position?: unknown }>) {
    super('This MDX contains syntax that the rich-text editor cannot safely preserve.')
    this.name = 'UnsafeMdxError'
    this.reasons = reasons
  }
}

const processor = createProcessor({ remarkPlugins: [remarkMath, remarkGfm] })

// Parse syntax without compiling or evaluating MDX. Consumers may inspect source positions.
export function parseMdxSyntax(source: string): SafeMdxRoot {
  return processor.parse(source) as unknown as SafeMdxRoot
}

const reason = (code: string, node: { readonly position?: unknown }): MdxSafetyReason => ({
  code,
  position: node.position,
})

const classifyNode = (node: SafeMdxNode, reasons: MdxSafetyReason[], source: string): void => {
  if (node.type === 'mdxjsEsm') {
    const code = /^\s*export\b/m.test(node.value ?? '') ? 'export' : 'import'
    reasons.push(reason(code, node))
    return
  }
  if (node.type === 'mdxFlowExpression' || node.type === 'mdxTextExpression') {
    reasons.push(reason('expression', node))
    return
  }
  if (node.type === 'mdxJsxFlowElement' || node.type === 'mdxJsxTextElement') {
    const name = node.name ?? ''
    const attributes = node.attributes ?? []
    let hasUnsafeAttribute = false
    for (const attribute of attributes) {
      if (attribute.type === 'mdxJsxExpressionAttribute') {
        reasons.push(reason('jsx-spread', attribute))
        hasUnsafeAttribute = true
      } else if (attribute.type !== 'mdxJsxAttribute' || typeof attribute.value !== 'string') {
        reasons.push(reason('jsx-attribute-expression', attribute))
        hasUnsafeAttribute = true
      }
    }
    if (name !== 'MediaFigure') {
      // Lower-case JSX names are ordinary HTML and are safe to leave untouched.
      if (!/^[a-z][a-z0-9:-]*$/.test(name)) reasons.push(reason('unknown-jsx', node))
    } else {
      const { start, end } = (node.position as { start?: { offset?: number }; end?: { offset?: number } }) ?? {}
      const block = typeof start?.offset === 'number' && typeof end?.offset === 'number'
        ? source.slice(start.offset, end.offset)
        : ''
      if (!node.children?.length && !hasUnsafeAttribute) {
        // parseMediaFigure is deliberately imported lazily to keep the classifier's AST boundary clear.
        // The import is static at module evaluation and has no execution side effects.
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const parsed = parseMediaFigureForClassification(block)
        if (!parsed) reasons.push(reason('malformed-media-figure', node))
      } else if (node.children?.length) {
        reasons.push(reason('malformed-media-figure', node))
      }
    }
  }
  node.children?.forEach((child) => classifyNode(child, reasons, source))
}

// Kept as a tiny helper so malformed component handling never executes MDX.
import { parseMediaFigure } from '../media/media-figure'
const parseMediaFigureForClassification = (source: string) => parseMediaFigure(source)

export function classifyMdxSync(source: string): MdxEditMode {
  const parsed = parseSafeMdxForPreview(source)
  return parsed.mode === 'raw-only'
    ? { mode: 'raw-only', reasons: [...parsed.reasons] }
    : { mode: 'richtext' }
}

export function parseSafeMdxForPreview(source: string): SafeMdxParseResult {
  if (typeof source !== 'string') throw new TypeError('MDX source must be a string')
  let root: SafeMdxRoot
  try {
    root = parseMdxSyntax(source)
  } catch {
    const code = /MediaFigure/.test(source) ? 'malformed-media-figure' : 'parse-error'
    return { mode: 'raw-only', reasons: [{ code }] }
  }
  const reasons: MdxSafetyReason[] = []
  classifyNode(root, reasons, source)
  return reasons.length > 0 ? { mode: 'raw-only', reasons } : { mode: 'safe', root }
}

export async function classifyMdx(source: string): Promise<MdxEditMode> {
  return classifyMdxSync(source)
}

export async function assertMdxEditable(source: string): Promise<void> {
  const result = await classifyMdx(source)
  if (result.mode === 'raw-only') throw new UnsafeMdxError(result.reasons)
}

type EntryLike = { getIn?: (path: string[]) => unknown }

export function createMdxPreSaveGuard() {
  return {
    name: 'preSave' as const,
    handler: async ({ entry }: { author: unknown; entry: EntryLike }) => {
      const body = entry?.getIn?.(['data', 'body'])
      if (typeof body === 'string') await assertMdxEditable(body)
    },
  }
}
