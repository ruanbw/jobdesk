import type { ReactNode, RefObject } from 'react'

import Markdown from '../ui/Markdown'
import { cn } from '../ui'
import { IconAlert, IconCheck, IconCopy, IconSparkles } from '../ui/icons'
import type { ChatMessage, RetryState, ToolActivity } from './types'

interface ChatTurnsProps {
  messages: ChatMessage[]
  toolActivities: ToolActivity[]
  streaming: boolean
  retry?: RetryState | null
  copiedIdx: number | null
  onCopy: (index: number, text: string) => void
  empty?: ReactNode
  compact?: boolean
  scrollRef: RefObject<HTMLDivElement>
  atBottomRef: { current: boolean }
  bottomRef: RefObject<HTMLDivElement>
}

function ToolActivityRow({ activities }: { activities: ToolActivity[] }) {
  if (activities.length === 0) return null
  return (
    <div className="flex flex-wrap items-center gap-1.5 pl-0.5">
      {activities.map((activity) => (
        <span
          key={activity.id}
          className={cn(
            'inline-flex h-6 max-w-full items-center gap-1.5 rounded-full px-2.5 text-[11.5px] transition-colors',
            activity.status === 'error'
              ? 'bg-danger-soft text-danger'
              : activity.status === 'running'
                ? 'bg-accent-soft text-accent'
                : 'bg-surface2/70 text-body2',
          )}
        >
          {activity.status === 'running' && (
            <span aria-hidden="true" className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />
          )}
          {activity.status === 'done' && <IconCheck size={11} className="text-success" />}
          {activity.status === 'error' && <IconAlert size={11} />}
          <span className="truncate">{activity.label}</span>
          {activity.detail && <span className="truncate opacity-70">· {activity.detail}</span>}
        </span>
      ))}
    </div>
  )
}

/** 消息流本体：用户气泡、助手 Markdown、工具活动与流式指示。 */
export default function ChatTurns({
  messages,
  toolActivities,
  streaming,
  retry,
  copiedIdx,
  onCopy,
  empty,
  compact = false,
  scrollRef,
  atBottomRef,
  bottomRef,
}: ChatTurnsProps) {
  return (
    <div
      ref={scrollRef}
      onScroll={(event) => {
        const el = event.currentTarget
        atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
      }}
      className={cn('min-h-0 flex-1 overflow-y-auto', compact ? 'px-3.5 py-3' : 'px-6 py-4')}
    >
      <div className={cn('flex w-full flex-col', compact ? 'gap-4' : 'gap-5')}>
        {messages.length === 0 && !streaming && empty}

        {messages.map((message, index) => {
          if (message.role === 'user') {
            return (
              <div
                key={index}
                className={cn(
                  'flex flex-col items-end gap-1 self-end',
                  compact ? 'max-w-[92%]' : 'max-w-[min(78%,72ch)]',
                )}
              >
                {message.mentions && message.mentions.length > 0 && (
                  <div className="flex flex-wrap justify-end gap-1">
                    {message.mentions.map((job) => (
                      <span
                        key={job.id}
                        className="inline-flex max-w-[240px] items-center gap-1 rounded-lg bg-accent-soft px-2 py-0.5 text-[11.5px] text-accent"
                      >
                        <span className="shrink-0 font-semibold">@</span>
                        <span className="truncate">{job.title}</span>
                      </span>
                    ))}
                  </div>
                )}
                {message.images && message.images.length > 0 && (
                  <div className="flex flex-wrap justify-end gap-1.5">
                    {message.images.map((image, imageIndex) => (
                      <img
                        key={imageIndex}
                        src={`data:${image.mimeType};base64,${image.data}`}
                        alt="附件图片"
                        className="max-h-40 max-w-[240px] rounded-xl object-contain ring-1 ring-sheet-ring"
                      />
                    ))}
                  </div>
                )}
                {message.text.trim() && (
                  <pre className="whitespace-pre-wrap break-words rounded-2xl rounded-tr-sm bg-surface2/85 px-4 py-2.5 font-sans text-[13.5px] leading-[1.65] text-body">
                    {message.text}
                  </pre>
                )}
              </div>
            )
          }

          return (
            <div key={index} className="group/msg flex w-full min-w-0 items-start gap-3 self-start">
              <div
                className={cn(
                  'mt-0.5 flex shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent',
                  compact ? 'h-6 w-6' : 'h-7 w-7',
                )}
              >
                <IconSparkles size={compact ? 12 : 14} />
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <Markdown text={message.text} />
                {!message.streaming && (
                  <div className="flex items-center gap-1 opacity-0 transition-opacity group-hover/msg:opacity-100 focus-within:opacity-100">
                    <button
                      type="button"
                      onClick={() => onCopy(index, message.text)}
                      className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[12px] text-muted transition-colors hover:bg-surface2 hover:text-body"
                    >
                      {copiedIdx === index ? (
                        <IconCheck size={12} className="text-success" />
                      ) : (
                        <IconCopy size={12} />
                      )}
                      <span>{copiedIdx === index ? '已复制' : '复制'}</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          )
        })}

        <ToolActivityRow activities={toolActivities} />

        {streaming && (
          <div className="flex items-center gap-2.5 self-start pl-1 text-[13px] text-muted">
            <span className="inline-flex gap-1" aria-hidden="true">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent [animation-delay:150ms]" />
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent [animation-delay:300ms]" />
            </span>
            <span>{retry ? `请求失败，正在重试（${retry.attempt}/${retry.maxAttempts}）…` : '正在思考与整理回复…'}</span>
          </div>
        )}
        <div ref={bottomRef} />
      </div>
    </div>
  )
}
