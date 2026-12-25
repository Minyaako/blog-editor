import { adminSessionReady, mountAdminPage } from '../../app/bootstrap'
import { applyTheme, readTheme, type ThemePreference } from '../../app/theme'
import { COPY } from '../../app/copy'
import './styles.css'

const root = document.querySelector<HTMLElement>('#nc-root')
if (!root) throw new Error('Settings require a #nc-root boundary')

const themeStorageKey = 'minyako-admin-theme'
const densityStorageKey = 'minyako-admin-editor-density'
const densities = ['comfortable', 'compact'] as const
type Density = typeof densities[number]
const storedDensity = window.localStorage.getItem(densityStorageKey)
const density: Density = densities.includes(storedDensity as Density) ? storedDensity as Density : 'comfortable'
const session = await adminSessionReady

if (session?.kind === 'readonly' || session?.kind === 'writable') {
  root.innerHTML = `<section class="settings" aria-labelledby="settings-title">
  <div class="settings__intro"><h2 id="settings-title">${COPY.settings.heading}</h2><p>${COPY.settings.description}</p></div>
  <form class="settings__form">
    <fieldset><legend>${COPY.settings.themeLegend}</legend><label for="settings-theme">${COPY.settings.colorMode}</label><select id="settings-theme"><option value="light">${COPY.theme.light}</option><option value="dark">${COPY.theme.dark}</option><option value="system">${COPY.theme.system}</option></select></fieldset>
    <fieldset><legend>${COPY.settings.editorDisplay}</legend><label for="settings-density">${COPY.settings.density}</label><select id="settings-density"><option value="comfortable">${COPY.settings.comfortable}</option><option value="compact">${COPY.settings.compact}</option></select></fieldset>
  </form>
  <section class="settings__shortcuts" aria-labelledby="settings-shortcuts-title"><h3 id="settings-shortcuts-title">${COPY.settings.shortcuts}</h3><dl><div><dt><kbd>Tab</kbd></dt><dd>${COPY.settings.tabHelp}</dd></div><div><dt><kbd>Esc</kbd></dt><dd>${COPY.settings.escapeHelp}</dd></div></dl></section>
  <section class="settings__versions" aria-labelledby="settings-versions-title"><h3 id="settings-versions-title">${COPY.settings.versions}</h3><p>Blog Editor</p><form method="post" action="/session/logout"><button class="button">退出登录</button></form></section>
  <p class="settings__status" role="status" aria-live="polite">${COPY.settings.autosave}</p>
</section>`
  mountAdminPage({ active: 'settings', title: COPY.settings.title, content: root })

  const themeSelect = root.querySelector<HTMLSelectElement>('#settings-theme')!
  const densitySelect = root.querySelector<HTMLSelectElement>('#settings-density')!
  const status = root.querySelector<HTMLElement>('.settings__status')!
  themeSelect.value = readTheme(window.localStorage)
  densitySelect.value = density
  document.documentElement.dataset.editorDensity = density
  themeSelect.addEventListener('change', () => {
    const preference = themeSelect.value as ThemePreference
    window.localStorage.setItem(themeStorageKey, preference)
    applyTheme(document, preference)
    status.textContent = COPY.settings.themeSaved
  })
  densitySelect.addEventListener('change', () => {
    window.localStorage.setItem(densityStorageKey, densitySelect.value)
    document.documentElement.dataset.editorDensity = densitySelect.value
    status.textContent = COPY.settings.densitySaved
  })
}
