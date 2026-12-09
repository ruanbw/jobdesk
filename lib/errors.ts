/**
 * 把本机接口的原始错误翻译成用户能照做的提示。
 * 桌面端未运行、来源被拒、其余情况各自给出不同文案，
 * 避免把 "Failed to fetch" 直接糊到界面上，或者把离线说成"没配模型"。
 */

export type ErrorKind = 'offline' | 'forbidden' | 'unauthorized' | 'other'

export function classifyFetchError(error?: string): ErrorKind {
  if (!error) return 'other'
  // 状态码只认请求层拼的 `HTTP <status> …` 开头：正文里出现的 401/403 是数据不是状态，
  // 此前全串小查找会把 `HTTP 500 bad job 401 failed` 误判成「令牌不匹配」
  const status = /^HTTP (\d{3})\b/.exec(error.trim())?.[1]
  if (status === '401') return 'unauthorized'
  if (status === '403') return 'forbidden'
  // 超时/中止是桌面端卡死时最常见的失败形态，与连不上同等处置（先确认桌面端在运行）
  if (/Failed to fetch|NetworkError|Load failed|ERR_|fetch failed|timeout|timed out|aborted|AbortError/i.test(error)) return 'offline'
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
