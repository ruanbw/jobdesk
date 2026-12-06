/**
 * 跨端事件名。必须与 app/main.go 里的 eventSettingsTheme /
 * eventSettingsFilterRules / eventUpdateAvailable 逐字一致：
 * Wails 的 Event.Emit 不做任何前缀或命名空间处理，名字对不上就是静默失效。
 */
export const EVENTS = {
  settingsTheme: 'jobdesk:settings:theme',
  settingsFilterRules: 'jobdesk:settings:filterRules',
  updateAvailable: 'jobdesk:update:available',
} as const
