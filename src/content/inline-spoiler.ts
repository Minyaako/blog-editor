// Kept in sync with blog src/lib/remark-inline-spoiler.mjs.
export function splitInlineSpoilers(value: string): { type: 'text' | 'spoiler'; value: string }[] {
  const parts: { type: 'text' | 'spoiler'; value: string }[] = []
  const pattern = /(?<!\|)\|\|([^|\r\n]+)\|\|(?!\|)/gu
  let cursor = 0
  for (const match of value.matchAll(pattern)) {
    if (!match[1].trim()) continue
    if (match.index > cursor) parts.push({ type: 'text', value: value.slice(cursor, match.index) })
    parts.push({ type: 'spoiler', value: match[1] })
    cursor = match.index + match[0].length
  }
  if (cursor < value.length) parts.push({ type: 'text', value: value.slice(cursor) })
  return parts
}
