import type { SyncState } from '@/lib/jobdesk/outbox.ts'
import { describeFetchError } from '@/lib/errors.ts'

import { Button } from '../ui'
import { IconAlert, IconRefresh } from '../ui/icons.tsx'

interface Props {
  state: SyncState | null
  retrying: boolean
  onRetry: () => void
  /** 重试动作本身失败（消息通道/存储异常）时的反馈，与同步状态本身分开显示 */
  retryError?: string
}

const hint = (error?: string) => describeFetchError(error)

export function SyncBanner({ state, retrying, onRetry, retryError }: Props) {
  if (retryError) {
    return (
      <div className="rounded-xl border border-danger/30 bg-danger-soft px-3.5 py-3 text-[12px] leading-snug text-danger">
        重试失败：{retryError}
      </div>
    )
  }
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
