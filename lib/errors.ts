/**
 * 把本机接口的原始错误翻译成用户能照做的提示。
 * 桌面端未运行、来源被拒、其余情况各自给出不同文案，
 * 避免把 "Failed to fetch" 直接糊到界面上，或者把离线说成"没配模型"。
 */

export type ErrorKind = 'offline' | 'forbidden' | 'unauthorized' | 'other'

export function classifyFetchError(error?: string): ErrorKind {
  if (!error) return 'other'
  if (/Failed to fetch|NetworkError|Load failed|ERR_|fetch failed/i.test(error)) return 'offline'
  if (/\b401\b/.test(error)) return 'unauthorized'
  if (/\b403\b/.test(error)) return 'forbidden'
  return 'other'
}

export function isOfflineError(error?: string): boolean {
  return classifyFetchError(error) === 'offline'
}

/** 给用户看的说明；无法归类时返回空串，调用方决定是否回退到原始错误。 */
export function describeFetchError(error?: string): string {
  switch (classifyFetchError(error)) {
    case 'offline':
      return '连接不到桌面端：请确认 JobDesk 桌面端正在运行。'
    case 'unauthorized':
      return '连接令牌不匹配：请在扩展设置里填写桌面端「设置」中的连接令牌，然后点「立即重试」。'
    case 'forbidden':
      return '请求来源被拒绝：请检查是否有其他页面在访问本机接口。'
    default:
      return ''
  }
}
