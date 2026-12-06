import type { SyncState } from '@/lib/boss/outbox.ts'

import { Button } from '../ui'
import { IconAlert, IconRefresh } from '../ui/icons.tsx'

interface Props {
  state: SyncState | null
  retrying: boolean
  onRetry: () => void
}

const hint = (error?: string) => {
  if (!error) return ''
  if (/Failed to fetch|NetworkError|Load failed|ERR_/i.test(error)) {
    return '连接不到桌面端：请确认 JobDesk 桌面端正在运行且端口配置一致。'
  }
  if (/\b403\b/.test(error)) return '请求来源被拒绝：请检查是否有其他页面在访问本机接口。'
  return ''
}

/** 同步失败时常驻在面板顶部，不再静默丢数据 */
export function SyncBanner({ state, retrying, onRetry }: Props) {
  if (!state || state.ok) return null

  return (
    <div className="flex flex-col gap-1.5 rounded-xl border border-danger/30 bg-danger-soft px-3.5 py-3">
      <div className="flex items-center gap-1.5 text-[14px] font-semibold text-danger">
        <IconAlert size={15} className="shrink-0" />
        <span>同步失败 · {state.pending} 条待上传</span>
      </div>
      {hint(state.error) && <p className="text-[13px] leading-snug text-body2">{hint(state.error)}</p>}
      {state.error && <p className="break-all font-mono text-[12px] text-muted">{state.error}</p>}
      <Button size="sm" className="mt-1 self-start" onClick={onRetry} disabled={retrying}>
        <IconRefresh size={13} className={retrying ? 'animate-spin' : ''} />
        {retrying ? '重试中…' : '立即重试'}
      </Button>
    </div>
  )
}
