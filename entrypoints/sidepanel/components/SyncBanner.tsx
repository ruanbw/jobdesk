import type { SyncState } from '@/lib/boss/outbox.ts';

import { Button, Notice } from '../ui'

interface Props {
  state: SyncState | null
  retrying: boolean
  onRetry: () => void
}

const hint = (error?: string) => {
  if (!error) return ''
  if (/Failed to fetch|NetworkError|Load failed|ERR_/i.test(error)) return '连不上 app：确认 boss app 正在运行，且端口没被改。'
  if (/\b403\b/.test(error)) return '请求来源被拒：检查是否有别的页面在调用本机接口。'
  return ''
}

/** 同步失败时常驻在面板顶部，不再静默丢数据 */
export function SyncBanner({ state, retrying, onRetry }: Props) {
  if (!state || state.ok) return null

  return (
    <div className="flex flex-col gap-1 rounded-lg border border-danger bg-danger-soft px-3 py-2.5">
      <p className="text-[13px] font-semibold text-danger">同步失败 · {state.pending} 条待上传</p>
      {hint(state.error) && <Notice>{hint(state.error)}</Notice>}
      {state.error && <Notice kind="muted">{state.error}</Notice>}
      <Button className="mt-1 self-start" onClick={onRetry} disabled={retrying}>
        {retrying ? '重试中…' : '立即重试'}
      </Button>
    </div>
  )
}
