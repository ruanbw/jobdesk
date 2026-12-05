export type Theme = 'auto' | 'light' | 'dark'

const THEMES: Theme[] = ['auto', 'light', 'dark']

export function normalizeTheme(value?: string): Theme {
  return THEMES.includes(value as Theme) ? (value as Theme) : 'auto'
}

/** auto 时清掉 data-theme，交回系统的 prefers-color-scheme */
export function applyTheme(theme: Theme) {
  const root = document.documentElement
  if (theme === 'auto') {
    delete root.dataset.theme
  } else {
    root.dataset.theme = theme
  }
}
