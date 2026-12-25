export type ThemePreference = 'light' | 'dark' | 'system'

const themeStorageKey = 'minyako-admin-theme'
const preferences: readonly ThemePreference[] = ['light', 'dark', 'system']

export interface ThemeStorage {
  getItem(key: string): string | null
}

export function readTheme(storage: ThemeStorage): ThemePreference {
  const preference = storage.getItem(themeStorageKey)
  return preferences.includes(preference as ThemePreference) ? preference as ThemePreference : 'system'
}

export function applyTheme(document: Pick<Document, 'documentElement'>, preference: ThemePreference): void {
  document.documentElement.dataset.theme = preference
}
