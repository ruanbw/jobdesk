import { Window } from '@wailsio/runtime'

import type { Session } from '../../bindings/jobdesk/internal/chat/models'
import { ConfirmButton, cn } from '../ui'
import { SidebarFrame } from '../SidebarFrame'
import { IconCompose, IconTrash } from '../ui/icons'

interface SessionListProps {
  sessions: Session[]
  activeId: string | null
  onSelect: (id: string) => void
  onCreate: () => void
  onRemove: (id: string) => void
  title?: string
  className?: string
}

function formatSessionTime(ts?: number) {
  if (!ts) return '刚刚'
  const diff = Date.now() - ts
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  return new Date(ts).toLocaleDateString()
}

/** 会话列表侧栏：整页聊天使用；嵌入面板用「新对话」按钮代替。 */
export default function SessionList({
  sessions,
  activeId,
  onSelect,
  onCreate,
  onRemove,
  title = '聊天',
  className,
}: SessionListProps) {
  return (
    <SidebarFrame ariaLabel="会话列表" className={className}>
      <div className="h-[44px] shrink-0 [--wails-draggable:drag]" />

      <div
        className="flex h-9 shrink-0 items-center justify-between px-3 [--wails-draggable:drag]"
        onDoubleClick={() => void Window.ToggleMaximise()}
      >
        <h1 className="text-[14px] font-semibold text-body">{title}</h1>
        <button
          type="button"
          onClick={onCreate}
          title="新建会话 (⌘N)"
          aria-label="新建会话"
          className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[12.5px] font-medium text-muted transition-colors hover:bg-chrome-subtle hover:text-body active:scale-[0.97] [--wails-draggable:no-drag]"
        >
          <IconCompose size={14} />
          <span>新建</span>
        </button>
      </div>

      <ul className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-3 pt-1">
        {sessions.length === 0 && (
          <li className="px-2.5 py-8 text-center text-[12.5px] leading-relaxed text-muted">
            还没有历史会话，直接在右侧提问即可开始。
          </li>
        )}
        {sessions.map((conversation) => {
          const active = conversation.id === activeId
          return (
            <li key={conversation.id} className="group relative">
              <button
                type="button"
                onClick={() => onSelect(conversation.id)}
                className={cn(
                  'flex w-full flex-col gap-0.5 rounded-xl px-3 py-2 pr-9 text-left transition-all duration-150',
                  active ? 'bg-accent-soft/80' : 'hover:bg-chrome-subtle',
                )}
              >
                <span className={cn('truncate text-[13.5px]', active ? 'font-medium text-body' : 'text-body2')}>
                  {conversation.title || '新会话'}
                </span>
                <span className="truncate text-[11.5px] text-muted/75 tabular-nums">
                  {formatSessionTime(conversation.updatedAt)}
                </span>
              </button>
              <div className="absolute right-1.5 top-1/2 -translate-y-1/2 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                <ConfirmButton
                  title="删除会话"
                  confirmLabel="确认"
                  onConfirm={() => onRemove(conversation.id)}
                  className="flex h-6 w-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-danger-soft hover:text-danger"
                >
                  <IconTrash size={13} />
                </ConfirmButton>
              </div>
            </li>
          )
        })}
      </ul>
    </SidebarFrame>
  )
}
