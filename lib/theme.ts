import { browser } from 'wxt/browser'

import { api } from './api.ts'
import { migrateKey } from './storage.ts'

export type Theme = 'auto' | 'light' | 'dark'

const KEY = 'jobdesk:theme'
const LEGACY_KEY = 'boss:theme'
// 离线时选的主题还没推给桌面端
const DIRTY_KEY = 'jobdesk:themeDirty'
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

  // 本地有未推送的选择时不拉取：否则会把用户离线时选的主题回滚成桌面端旧值
  if (await hasPendingTheme()) {
    if (await pushPendingTheme()) return local
    return local
  }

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

export async function hasPendingTheme(): Promise<boolean> {
  const stored = await browser.storage.local.get(DIRTY_KEY)
  return Boolean(stored[DIRTY_KEY])
}

/** 桌面端重新可达时把离线选的主题推上去；成功才清掉 dirty 标记 */
export async function pushPendingTheme(): Promise<boolean> {
  if (!(await hasPendingTheme())) return false
  try {
    await api.saveTheme(await loadTheme())
    await browser.storage.local.set({ [DIRTY_KEY]: false })
    return true
  } catch {
    return false
  }
}

export async function saveTheme(theme: Theme): Promise<boolean> {
  await browser.storage.local.set({ [KEY]: theme })
  applyTheme(theme)
  try {
    await api.saveTheme(theme)
    await browser.storage.local.set({ [DIRTY_KEY]: false })
    return true
  } catch {
    // 记下来，桌面端起来后由 background 补推，不要等下次打开被远端旧值覆盖
    await browser.storage.local.set({ [DIRTY_KEY]: true })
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
