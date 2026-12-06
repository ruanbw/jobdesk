import { browser } from 'wxt/browser'

import { api } from './api.ts'
import { migrateKey } from './storage.ts'

export type Theme = 'auto' | 'light' | 'dark'

const KEY = 'jobdesk:theme'
const LEGACY_KEY = 'boss:theme'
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
  await migrateKey(KEY, LEGACY_KEY)
  const stored = await browser.storage.local.get(KEY)
  return normalizeTheme(stored[KEY] as string | undefined)
}

export async function syncThemeFromApp(): Promise<Theme> {
  const local = await loadTheme()
  applyTheme(local)
  try {
    const remote = await api.getSettings()
    const next = normalizeTheme(remote.theme)
    if (next !== local) {
      await browser.storage.local.set({ [KEY]: next })
      applyTheme(next)
    }
    return next
  } catch {
    return local
  }
}

export async function saveTheme(theme: Theme): Promise<boolean> {
  await browser.storage.local.set({ [KEY]: theme })
  applyTheme(theme)
  try {
    await api.saveTheme(theme)
    return true
  } catch {
    return false
  }
}

export function watchThemeChanges(onChange?: (theme: Theme) => void): () => void {
  const listener = (changes: Record<string, { newValue?: unknown }>, area: string) => {
    if (area !== 'local' || !changes[KEY]) return
    const next = normalizeTheme(changes[KEY].newValue as string | undefined)
    applyTheme(next)
    onChange?.(next)
  }
  browser.storage.onChanged.addListener(listener)
  return () => browser.storage.onChanged.removeListener(listener)
}
