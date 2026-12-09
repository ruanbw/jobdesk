import { browser } from 'wxt/browser'

import { api } from './api.ts'

export type Theme = 'auto' | 'light' | 'dark'

const KEY = 'jobdesk:theme'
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
  const stored = await browser.storage.local.get(KEY)
  return normalizeTheme(stored[KEY] as string | undefined)
}

export async function syncThemeFromApp(): Promise<Theme> {
  const local = await loadTheme()
  applyTheme(local)

  // 本地有未推送的选择时不拉取：否则会把用户离线时选的主题回滚成桌面端旧值
  if (await hasPendingTheme()) {
    await pushPendingTheme()
    return loadTheme()
  }

  try {
    const remote = await api.getSettings()
    // 拉取期间本地刚改了主题（另一个上下文）时不覆盖
    if (await hasPendingTheme()) return loadTheme()
    // 旧版桌面端可能不返回 theme 字段：缺失时保留本地，不要被 normalize 成 auto 冲掉同步好的深/浅色
    if (typeof remote.theme !== 'string' || !THEMES.includes(remote.theme as Theme)) return local
    const next = normalizeTheme(remote.theme)
    const current = await loadTheme()
    if (current !== local) return current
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

/** 桌面端重新可达时把离线选的主题推上去；成功才清掉 dirty 标记。
 *  推送期间本地主题又被改了时（多上下文无共享锁），旧推送成功不能清掉新编辑：
 *  重读比对，不一致就用最新主题再推一轮。 */
export async function pushPendingTheme(): Promise<boolean> {
  if (!(await hasPendingTheme())) return false
  for (let round = 0; round < 3; round += 1) {
    try {
      const snapshot = await loadTheme()
      await api.saveTheme(snapshot)
      if ((await loadTheme()) !== snapshot) continue
      await browser.storage.local.set({ [DIRTY_KEY]: false })
      return true
    } catch {
      return false
    }
  }
  return false
}

export async function saveTheme(theme: Theme): Promise<boolean> {
  await browser.storage.local.set({ [KEY]: theme })
  applyTheme(theme)
  try {
    await api.saveTheme(theme)
    // 推送期间本地已被改成新主题：不清 dirty，新值由 pushPendingTheme 补推
    if ((await loadTheme()) !== theme) {
      await browser.storage.local.set({ [DIRTY_KEY]: true })
      return false
    }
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
