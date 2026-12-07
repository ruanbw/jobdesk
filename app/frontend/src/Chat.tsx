import type { Job } from '../bindings/jobdesk/internal/store/models'
import ChatPanel from './chat/ChatPanel'
import SessionList from './chat/SessionList'
import type { PendingJobChat, PendingJobMention } from './chat/types'

export type { PendingJobChat, PendingJobMention }

interface ChatProps {
  onOpenModelSettings?: () => void
  /** 岗位库：输入框里 @ 引用岗位时用 */
  jobs?: Job[]
  pendingJobChat?: PendingJobChat | null
  onPendingJobChatConsumed?: (nonce: number) => void
  pendingJobMention?: PendingJobMention | null
  onPendingJobMentionConsumed?: (nonce: number) => void
}

/**
 * 聊天页：会话列表 + 可复用聊天面板。
 * 面板本体在 ./chat/ChatPanel，模板设计页等位置也嵌同一个组件。
 */
export default function Chat({
  onOpenModelSettings,
  jobs,
  pendingJobChat,
  onPendingJobChatConsumed,
  pendingJobMention,
  onPendingJobMentionConsumed,
}: ChatProps) {
  return (
    <div className="flex min-h-0 flex-1">
      <ChatPanel
        variant="page"
        onOpenModelSettings={onOpenModelSettings}
        jobs={jobs}
        pendingJobChat={pendingJobChat}
        onPendingJobChatConsumed={onPendingJobChatConsumed}
        pendingJobMention={pendingJobMention}
        onPendingJobMentionConsumed={onPendingJobMentionConsumed}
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
