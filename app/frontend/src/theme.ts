export type Theme = 'auto' | 'light' | 'dark'

const THEMES: Theme[] = ['auto', 'light', 'dark']
const STORAGE_KEY = 'jobdesk:theme'
const LEGACY_STORAGE_KEY = 'boss:theme'

export function normalizeTheme(value?: string | null): Theme {
  return THEMES.includes(value as Theme) ? (value as Theme) : 'auto'
}

export function readCachedTheme(): Theme {
  try {
    const value = localStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(LEGACY_STORAGE_KEY)
    return normalizeTheme(value)
  } catch {
    return 'auto'
  }
}

/** auto 时清掉 data-theme，交回系统的 prefers-color-scheme */
export function applyTheme(theme: Theme) {
  const root = document.documentElement
  if (theme === 'auto') {
    delete root.dataset.theme
  } else {
    root.dataset.theme = theme
  }
  try {
    localStorage.setItem(STORAGE_KEY, theme)
  } catch {
    // ignore storage quota errors
  }
}
