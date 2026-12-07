import type { ReactNode, RefObject } from 'react'

import { Button, cn } from '../ui'
import { IconSend, IconStop } from '../ui/icons'

interface ComposerProps {
  draft: string
  onDraftChange: (value: string) => void
  onSend: () => void
  onStop: () => void
  streaming: boolean
  textareaRef: RefObject<HTMLTextAreaElement>
  placeholder?: string
  compact?: boolean
  /** 输入框上方的上下文提示（已挂载简历 / 正在调整的模板等） */
  context?: ReactNode
}

/** 输入区：Enter 发送、Shift+Enter 换行，流式中显示停止按钮。 */
export default function Composer({
  draft,
  onDraftChange,
  onSend,
  onStop,
  streaming,
  textareaRef,
  placeholder = '输入问题，例如帮我分析这个岗位的核心要求…',
  compact = false,
  context,
}: ComposerProps) {
  return (
    <div className={cn('shrink-0', compact ? 'px-3.5 pb-3.5 pt-1' : 'px-6 pb-5 pt-2')}>
      {context}
      <div className="flex w-full flex-col rounded-2xl bg-surface p-2.5 shadow-[var(--shadow-xs)] ring-1 ring-sheet-ring transition-all duration-150 focus-within:bg-canvas focus-within:ring-2 focus-within:ring-accent/35">
        <textarea
          ref={textareaRef}
          value={draft}
          rows={2}
          className="max-h-[180px] min-h-[44px] w-full resize-none border-0 bg-transparent px-2 py-1 text-[14px] leading-relaxed text-body placeholder:text-muted/70 focus:outline-none"
          placeholder={placeholder}
          onChange={(event) => onDraftChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              onSend()
            }
          }}
        />
        <div className="mt-1 flex items-center justify-between px-1.5 pt-1">
          <span className="text-[12px] text-muted/85">
            {compact ? 'Enter 发送' : 'Enter 发送 · Shift+Enter 换行'}
          </span>
          {streaming ? (
            <Button size="sm" variant="danger" onClick={onStop}>
              <IconStop size={13} />
              停止
            </Button>
          ) : (
            <button
              type="button"
              aria-label="发送消息"
              onClick={onSend}
              disabled={!draft.trim()}
              className={cn(
                'inline-flex h-8 items-center gap-1.5 rounded-xl px-3 text-[13px] font-medium transition-all duration-150 active:scale-[0.97]',
                draft.trim()
                  ? 'bg-accent text-accent-fg shadow-[var(--shadow-xs)] hover:bg-accent-hover'
                  : 'bg-surface2 text-muted/60',
              )}
            >
              <IconSend size={14} />
              <span>发送</span>
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
