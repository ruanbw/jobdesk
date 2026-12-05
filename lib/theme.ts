export type Theme = 'auto' | 'light' | 'dark'

const KEY = 'boss:theme'
const THEMES: Theme[] = ['auto', 'light', 'dark']

export function normalizeTheme(value?: string | null): Theme {
  return THEMES.includes(value as Theme) ? (value as Theme) : 'auto'
}

export function applyTheme(theme: Theme) {
  const root = document.documentElement
  if (theme === 'auto') {
    delete root.dataset.theme
  } else {
    root.dataset.theme = theme
  }
}

export async function loadTheme(): Promise<Theme> {
  const stored = await browser.storage.local.get(KEY)
  return normalizeTheme(stored[KEY] as string | undefined)
}

export async function saveTheme(theme: Theme): Promise<void> {
  await browser.storage.local.set({ [KEY]: theme })
  applyTheme(theme)
}
