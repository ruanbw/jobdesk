import ChatPanel from './chat/ChatPanel'
import SessionList from './chat/SessionList'
import type { PendingJobChat } from './chat/types'

export type { PendingJobChat }

interface ChatProps {
  onOpenModelSettings?: () => void
  onOpenResume?: () => void
  pendingJobChat?: PendingJobChat | null
  onPendingJobChatConsumed?: (nonce: number) => void
}

/**
 * 聊天页：会话列表 + 可复用聊天面板。
 * 面板本体在 ./chat/ChatPanel，模板设计页等位置也嵌同一个组件。
 */
export default function Chat({
  onOpenModelSettings,
  onOpenResume,
  pendingJobChat,
  onPendingJobChatConsumed,
}: ChatProps) {
  return (
    <div className="flex min-h-0 flex-1">
      <ChatPanel
        variant="page"
        onOpenModelSettings={onOpenModelSettings}
        onOpenResume={onOpenResume}
        pendingJobChat={pendingJobChat}
        onPendingJobChatConsumed={onPendingJobChatConsumed}
        sidebar={(chat) => (
          <SessionList
            sessions={chat.sessions}
            activeId={chat.activeId}
            onSelect={chat.setActiveId}
            onCreate={() => void chat.createSession()}
            onRemove={(id) => void chat.removeSession(id)}
          />
        )}
      />
    </div>
  )
}
