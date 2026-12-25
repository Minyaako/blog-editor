import type { MediaRegistry, MediaRegistryEntry } from './contracts'

export interface MediaSearchQuery {
  id?: string
  file?: string
  sourceRef?: string
  providerId?: string
}

const match = (candidate: unknown, query: string): boolean => typeof candidate === 'string'
  && candidate.toLocaleLowerCase('en-US').includes(query.toLocaleLowerCase('en-US'))

export function searchMedia(registry: MediaRegistry, query: string | MediaSearchQuery): MediaRegistryEntry[] {
  if (typeof query === 'string') {
    const term = query.trim()
    if (!term) return [...registry.entries]
    return registry.entries.filter((entry) => {
      const fields = entry as unknown as Record<string, unknown>
      return ['id', 'file', 'sourceRef', 'providerId'].some((field) => match(fields[field], term))
    })
  }
  return registry.entries.filter((entry) =>
    Object.entries(query).every(([field, value]) => {
      const fields = entry as unknown as Record<string, unknown>
      return typeof value === 'string' && match(fields[field], value)
    }),
  )
}
