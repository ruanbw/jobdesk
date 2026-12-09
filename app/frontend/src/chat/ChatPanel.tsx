import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Events } from '@wailsio/runtime'

import { BindDesign, CancelDesignSave, ConfirmDesignSave, UnbindDesign } from '../../bindings/jobdesk/chatapi'
import type { Job } from '../../bindings/jobdesk/internal/store/models'
import type { TemplateStyle as StoreTemplateStyle } from '../../bindings/jobdesk/internal/store/models'
import { EmptyState, Notice, cn } from '../ui'
import { BrandMark, IconPalette, IconPlus, IconX } from '../ui/icons'
import ChatTurns from './ChatTurns'
import Composer from './Composer'
import { useChat, type UseChatResult } from './useChat'
import type { DesignContext, PendingJobChat, PendingJobMention } from './types'

const STARTERS_CHAT = [
  '帮我分析最近浏览的岗位核心要求与门槛',
  '结合我的简历，优化一段 1 分钟自我介绍',
  '针对目标岗位准备 5 道高频面试问题与答题思路',
]

const STARTERS_DESIGN = [
  '把整体排版收紧一点，让内容尽量控制在一页',
  '换成青色的强调线，分区标题更有层次',
  '字号和行高稍微放大，读起来更舒展',
]

export interface ChatPanelProps {
  /** page = 整页聊天（含大空态），panel = 嵌在其它功能侧边栏的紧凑面板 */
  variant?: 'page' | 'panel'
  /** 嵌入场景的会话记忆键；同一个 key 下次打开沿用同一会话 */
  scopeKey?: string
  designContext?: DesignContext | null
  onDesignStyle?: (style: unknown) => void
  onDesignSaved?: () => void
  onDesignTemplates?: () => void
  onOpenModelSettings?: () => void
  /** 岗位库：输入框里 @ 引用岗位时用（嵌入面板不传则不显示选择器） */
  jobs?: Job[]
  pendingJobChat?: PendingJobChat | null
  onPendingJobChatConsumed?: (nonce: number) => void
  pendingJobMention?: PendingJobMention | null
  onPendingJobMentionConsumed?: (nonce: number) => void
  onClose?: () => void
  className?: string
  /** 整页模式左侧的会话列表（拿到同一个 controller，与消息区共享状态） */
  sidebar?: (chat: UseChatResult) => ReactNode
}

/**
 * 可复用聊天面板。
 *
 * - 整页：只负责会话区（标题/消息/输入），会话列表由页面用 SessionList 渲染。
 * - 嵌入：带自己的顶部工具条与会话记忆，可把当前工作区（如模板设计草稿）
 *   绑定给 Agent 工具，并接收 `chat:design` 事件做实时预览。
 */
export default function ChatPanel({
  variant = 'page',
  scopeKey,
  designContext,
  onDesignStyle,
  onDesignSaved,
  onDesignTemplates,
  onOpenModelSettings,
  jobs,
  pendingJobChat,
  onPendingJobChatConsumed,
  pendingJobMention,
  onPendingJobMentionConsumed,
  onClose,
  className,
  sidebar,
}: ChatPanelProps) {
  const compact = variant === 'panel'
  const designRef = useRef<DesignContext | null>(designContext ?? null)
  const onStyleRef = useRef(onDesignStyle)
  const onSavedRef = useRef(onDesignSaved)
  const onTemplatesRef = useRef(onDesignTemplates)
  designRef.current = designContext ?? null
  onStyleRef.current = onDesignStyle
  onSavedRef.current = onDesignSaved
  onTemplatesRef.current = onDesignTemplates

  const bindDesign = useCallback(async (sessionID: string) => {
    const context = designRef.current
    if (!context) return
    try {
      await BindDesign(
        sessionID,
        context.resumeId ?? 0,
        context.resumeName ?? '',
        context.templateId ?? '',
        context.templateTitle ?? '',
        (context.style ?? {}) as StoreTemplateStyle,
        context.dirty,
      )
    } catch {
      // 绑定失败不阻断聊天；工具会返回「未绑定」并提示用户打开设计页
    }
  }, [])

  const chat = useChat({
    scopeKey,
    autoSelect: variant === 'page',
    beforeSend: designContext ? bindDesign : undefined,
    pendingJobChat,
    onPendingJobChatConsumed,
    pendingJobMention,
    onPendingJobMentionConsumed,
    // 主聊天页常驻挂载；嵌入面板不要再抢 ⌘N，否则一次按键会建两个会话
    enableShortcut: variant === 'page',
  })

  // 绑定生命周期：切会话/换简历时重建，离开设计页时解绑
  useEffect(() => {
    if (!designContext || !chat.activeId) return
    const sessionID = chat.activeId
    void bindDesign(sessionID)
    return () => {
      void UnbindDesign(sessionID).catch(() => {})
    }
    // 样式变化单独同步（见下一个 effect），这里只在绑定对象本身变化时重建
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.activeId, designContext?.resumeId, designContext?.templateId, Boolean(designContext)])

  // 样式热同步：用户拖参数、Agent 改样式后都把最新草稿推给工具
  useEffect(() => {
    if (!designContext || !chat.activeId) return
    void bindDesign(chat.activeId)
  }, [bindDesign, chat.activeId, designContext])

  // Agent 请求落库（保存设计/存模板）→ 用户确认门：工具不再直接写库，必须真人点确认。
  // 令牌只经事件给前端，模型看不到，JD/附件里的注入无法绕过这一步。
  const [pendingConfirm, setPendingConfirm] = useState<{
    token: string
    kind: string
    resumeName?: string
    title?: string
  } | null>(null)
  const [confirmBusy, setConfirmBusy] = useState(false)
  useEffect(() => {
    const off = Events.On('chat:design-confirm', (payload: any) => {
      const data = payload?.data ?? payload
      if (!data?.token) return
      setPendingConfirm({
        token: data.token,
        kind: data.kind === 'template_save' ? 'template_save' : 'design_save',
        resumeName: data.resumeName,
        title: data.title,
      })
    })
    return () => {
      if (typeof off === 'function') off()
    }
  }, [])

  const resolveConfirm = useCallback(async (ok: boolean) => {
    const pending = pendingConfirm
    if (!pending || confirmBusy) return
    setConfirmBusy(true)
    try {
      // 确认本身不回结果给前端看，落库成功后走既有 notify('saved'/'templates') 事件更新界面
      if (ok) await ConfirmDesignSave(pending.token)
      else await CancelDesignSave(pending.token)
      setPendingConfirm(null)
    } catch {
      setPendingConfirm(null)
    } finally {
      setConfirmBusy(false)
    }
  }, [pendingConfirm, confirmBusy])

  // Agent 改动设计工作区 → 前端实时应用。
  // 设计工作区是应用级的（同一时间只有一个设计页），不再按会话过滤。
  useEffect(() => {
    const off = Events.On('chat:design', (payload: any) => {
      const data = payload?.data ?? payload
      if (!data) return
      if (data.action === 'style' && data.design?.style) {
        // 传整个 design（含 templateId/templateTitle）：Agent 套用模板后只取样式会把模板归属丢弃
        onStyleRef.current?.(data.design)
        return
      }
      if (data.action === 'saved') {
        onSavedRef.current?.()
        return
      }
      if (data.action === 'templates') {
        onTemplatesRef.current?.()
      }
    })
    return () => {
      if (typeof off === 'function') off()
    }
  }, [])

  const emptyState = compact ? (
    <div className="flex flex-col items-center justify-center px-2 pt-10 pb-6 text-center">
      <BrandMark size={34} className="drop-shadow-[0_4px_12px_rgba(13,148,136,0.18)]" />
      <p className="mt-3 text-[13.5px] font-semibold text-body">AI 设计助手</p>
      <p className="mt-1 max-w-[24ch] text-[12px] leading-relaxed text-muted">
        描述想要的风格，我会直接改到右侧预览里；满意后记得保存。
      </p>
      <div className="mt-4 flex w-full flex-col gap-1.5">
        {(designContext ? STARTERS_DESIGN : STARTERS_CHAT).map((prompt) => (
          <button
            key={prompt}
            type="button"
            onClick={() => void chat.sendText(prompt)}
            className="rounded-xl bg-surface px-3 py-2 text-left text-[12.5px] leading-snug text-body2 transition-all duration-150 hover:bg-surface2 hover:text-body active:scale-[0.99]"
          >
            {prompt}
          </button>
        ))}
      </div>
    </div>
  ) : (
    <div className="flex flex-col items-center justify-center pt-16 pb-8">
      <EmptyState
        bareIcon
        icon={<BrandMark size={44} className="drop-shadow-[0_4px_12px_rgba(13,148,136,0.18)]" />}
        title="JobDesk 求职助手"
        className="py-4"
      >
        把岗位链接贴进来，或从下面的例子开始。
      </EmptyState>

      <div className="mt-4 flex flex-wrap justify-center gap-2">
        {STARTERS_CHAT.map((prompt) => (
          <button
            key={prompt}
            type="button"
            onClick={() => void chat.sendText(prompt)}
            className="rounded-xl bg-surface px-3.5 py-2 text-[13px] text-body2 transition-all duration-150 hover:bg-surface2 hover:text-body active:scale-[0.98]"
          >
            {prompt}
          </button>
        ))}
      </div>
    </div>
  )

  const designChip =
    compact && designContext ? (
      <div className="mb-2 flex w-full items-center gap-1.5 px-1">
        <span className="inline-flex min-w-0 items-center gap-1.5 rounded-full bg-accent-soft/70 px-2.5 py-1 text-[11.5px] text-accent">
          <IconPalette size={12} />
          <span className="truncate">
            正在调整：{designContext.templateTitle || '当前模板'}
            {designContext.resumeName ? ` · ${designContext.resumeName}` : ' · 未选简历'}
            {designContext.dirty ? ' · 未保存' : ''}
          </span>
        </span>
      </div>
    ) : null

  return (
    <>
      {sidebar?.(chat)}
      <section
        className={cn(
          'flex min-h-0 min-w-0 flex-col overflow-hidden',
          compact ? 'ui-sheet h-full w-full rounded-[14px]' : 'ui-pane my-1.5 mr-1.5 flex-1 rounded-[10px]',
          className,
        )}
      >
      <header
        className={cn(
          'flex shrink-0 items-center justify-between gap-2 px-3.5',
          compact ? 'h-[40px]' : 'h-[44px] px-4 [--wails-draggable:drag]',
        )}
      >
        <div className={cn('flex min-w-0 items-center gap-1', !compact && '[--wails-draggable:no-drag]')}>
          {compact ? (
            <span className="truncate text-[12px] text-muted">设计助手</span>
          ) : (
            <span className="truncate text-[12.5px] text-muted">
              {chat.activeSession?.title && chat.activeSession.title !== '新会话' ? chat.activeSession.title : ''}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {compact && (
            <button
              type="button"
              onClick={() => void chat.createSession()}
              title="新对话"
              aria-label="新对话"
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface2 hover:text-body"
            >
              <IconPlus size={14} />
            </button>
          )}
          {compact && onClose && (
            <button
              type="button"
              onClick={onClose}
              title="收起面板"
              aria-label="收起聊天面板"
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface2 hover:text-body"
            >
              <IconX size={14} />
            </button>
          )}
        </div>
      </header>

      {pendingConfirm && designContext && (
        <div className="mx-3.5 mt-2 flex shrink-0 items-center gap-2 rounded-[10px] border border-accent/40 bg-accent-soft/60 px-3 py-2">
          <span className="min-w-0 flex-1 text-[12px] leading-snug text-body">
            {pendingConfirm.kind === 'template_save'
              ? `AI 想把当前样式存为模板「${pendingConfirm.title || '我的模板'}」，确认吗？`
              : `AI 想把当前样式保存到简历${pendingConfirm.resumeName ? `「${pendingConfirm.resumeName}」` : ''}，确认吗？`}
          </span>
          <button
            type="button"
            disabled={confirmBusy}
            onClick={() => void resolveConfirm(true)}
            className="shrink-0 rounded-lg bg-accent px-2.5 py-1 text-[12px] font-medium text-white transition-opacity disabled:opacity-50"
          >
            确认保存
          </button>
          <button
            type="button"
            disabled={confirmBusy}
            onClick={() => void resolveConfirm(false)}
            className="shrink-0 rounded-lg px-2.5 py-1 text-[12px] text-body2 transition-colors hover:bg-surface2 disabled:opacity-50"
          >
            取消
          </button>
        </div>
      )}

      <ChatTurns
        messages={chat.messages}
        toolActivities={chat.toolActivities}
        streaming={chat.streaming}
        retry={chat.retry}
        copiedIdx={chat.copiedIdx}
        onCopy={(index, text) => void chat.copyReply(index, text)}
        empty={emptyState}
        compact={compact}
        scrollRef={chat.scrollRef}
        atBottomRef={chat.atBottomRef}
        bottomRef={chat.bottomRef}
      />

      {chat.error && (
        <div className={cn('w-full pb-2', compact ? 'px-3.5' : 'px-6')}>
          <Notice>{chat.error}</Notice>
        </div>
      )}

      <Composer
        draft={chat.draft}
        onDraftChange={chat.setDraft}
        onSend={(attachments) => void chat.sendText(chat.draft, attachments)}
        onCommand={(command) => void chat.runCommand(command)}
        onStop={() => void chat.stop()}
        streaming={chat.streaming}
        textareaRef={chat.textareaRef}
        compact={compact}
        commands={chat.commands}
        jobs={jobs}
        mentions={chat.mentions}
        onAddMention={chat.addMention}
        onRemoveMention={chat.removeMention}
        model={{
          models: chat.models,
          modelKey: chat.modelKey,
          levels: chat.levels,
          thinking: chat.thinking,
          providerLabel: chat.providerLabel,
          disabled: chat.streaming,
          onModel: (key) => void chat.changeModel(key),
          onThinking: (level) => void chat.changeThinking(level),
          onOpenSettings: onOpenModelSettings,
        }}
        placeholder={
          compact
            ? '描述想要的风格，例如：强调色换成蓝色，标题用细线…'
            : '输入问题，@ 引用岗位，Enter 发送…'
        }
        context={designChip}
      />
    </section>
    </>
  )
}
