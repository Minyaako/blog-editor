export const DOMAIN_KEYS = ['academic', 'engineering', 'life', 'games'] as const

export type DomainKey = (typeof DOMAIN_KEYS)[number]

export const SUBCATEGORY_KEYS = {
  academic: ['paper-reading', 'research-notes'],
  engineering: ['tutorials', 'devlogs', 'tools'],
  life: ['journals', 'travel'],
  games: ['reviews', 'reflections', 'gallery'],
} as const satisfies Record<DomainKey, readonly string[]>

export function isDomain(value: string): value is DomainKey {
  return (DOMAIN_KEYS as readonly string[]).includes(value)
}

export function isSubcategory(domain: DomainKey, value: string): boolean {
  return (SUBCATEGORY_KEYS[domain] as readonly string[]).includes(value)
}
