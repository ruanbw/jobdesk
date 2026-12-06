import { useCallback, useEffect, useRef, useState } from 'react'
import { Events } from '@wailsio/runtime'

import {
  ContextSummary as fetchContextSummary,
  DeleteSession,
  History,
  Models,
  NewJobSession,
  NewSession,
  Send,
  Sessions,
  SetModel,
  SetThinking,
  Stop,
  Thinking,
} from '../bindings/jobdesk/chatapi'
import { Providers } from '../bindings/jobdesk/dataservice'
import type { ContextSummary, ModelOption, Session } from '../bindings/jobdesk/internal/chat/models'
import type { Provider } from '../bindings/jobdesk/internal/store/models'
import ModelPicker from './ModelPicker'
import { Button, ConfirmButton, EmptyState, Notice, cn } from './ui'
import Markdown from './ui/Markdown'
import {
  BrandMark,
  IconCheck,
  IconCompose,
  IconCopy,
  IconSend,
  IconSparkles,
  IconStop,
  IconTrash,
} from './ui/icons'

export interface PendingJobChat {
  jobId: string
  jobTitle: string
  mode: 'analyze' | 'interview'
  nonce: number
}

interface ChatProps {
  onOpenModelSettings?: () => void
  onOpenResume?: () => void
  pendingJobChat?: PendingJobChat | null
  onPendingJobChatConsumed?: (nonce: number) => void
}

function buildJobChatPrompt(req: PendingJobChat): string {
  const title = req.jobTitle.trim() || '当前岗位'
  if (req.mode === 'interview') {
    return [
      `请先读取 context/current-job.md（目标岗位：${title}）和 context/resume.md（我的简历），接下来作为该岗位的面试官对我进行模拟面试。`,
      '',
      '规则：',
      '1. 结合该岗位 JD 与我简历里的真实经历，由浅入深出题，覆盖项目深挖、核心能力与业务场景题。',
      '2. 每次只提 1 道题，等我回答后先给出简明点评（亮点、不足与改进方向），再根据情况追问或进入下一题。',
      '3. 请先简短开场，然后直接提出第 1 道面试题。',
    ].join('\n')
  }
  return [
    `请读取 context/current-job.md（目标岗位：${title}）和 context/resume.md（我的简历），帮我做一次完整的岗位分析：`,
    '1. 拆解核心门槛与关键要求（硬性要求 vs 加分项）',
    '2. 对照我的简历，梳理最直接的匹配点与可迁移亮点',
    '3. 指出当前明显的缺口或潜在风险点',
    '4. 给出具体的投递建议、简历微调重点和沟通切入点',
  ].join('\n')
}

interface ChatMessage {
  role: 'user' | 'assistant'
  text: string
  streaming?: boolean
}

const STARTER_PROMPTS = [
  '帮我分析最近浏览的岗位核心要求与门槛',
  '结合我的简历，优化一段 1 分钟自我介绍',
  '针对目标岗位准备 5 道高频面试问题与答题思路',
]

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === 'object' && 'text' in part ? String((part as { text: unknown }).text) : ''))
      .join('')
  }
  return ''
}

function normalize(raw: unknown): ChatMessage[] {
  const data = raw as { messages?: Array<Record<string, unknown>> } | null
  const list = data?.messages ?? []
  const out: ChatMessage[] = []
  for (const message of list) {
    if (message.role !== 'assistant' && message.role !== 'user') continue
    const text = textOf(message.content)
    if (text.trim()) out.push({ role: message.role, text })
  }
  return out
}

function modelsFromProviders(providers: Provider[]): {
  options: ModelOption[]
  defaultKey: string
  providerLabel: string
} {
  const active = providers.find((item) => {
    if (!item.baseUrl?.trim()) return false
    if (item.defaultModel?.trim()) return true
    return (item.models ?? []).some((m) => m.trim())
  })
  if (!active) return { options: [], defaultKey: '', providerLabel: '' }

  const ids: string[] = []
  const seen = new Set<string>()
  const primary = active.defaultModel?.trim() || (active.models ?? []).find((m) => m.trim())?.trim() || ''
  if (primary) {
    seen.add(primary)
    ids.push(primary)
  }
  for (const raw of active.models ?? []) {
    const id = raw.trim()
    if (id && !seen.has(id)) {
      seen.add(id)
      ids.push(id)
    }
  }
  return {
    options: ids.map((id) => ({ provider: 'jobdesk', id, name: id })),
    defaultKey: primary ? `jobdesk/${primary}` : '',
    providerLabel: active.name?.trim() || active.kind || '默认平台',
  }
}

function formatSessionTime(ts?: number) {
  if (!ts) return '刚刚'
  const diff = Date.now() - ts
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  return new Date(ts).toLocaleDateString()
}

export default function Chat({
  onOpenModelSettings,
  onOpenResume,
  pendingJobChat,
  onPendingJobChatConsumed,
}: ChatProps) {
  const [conversations, setConversations] = useState<Session[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [draft, setDraft] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [error, setError] = useState('')
  const [models, setModels] = useState<ModelOption[]>([])
  const [modelKey, setModelKey] = useState('')
  const [providerLabel, setProviderLabel] = useState('')
  const [levels, setLevels] = useState<string[]>([])
  const [thinking, setThinking] = useState('')
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null)
  const [contextSummary, setContextSummary] = useState<ContextSummary | null>(null)

  const bottomRef = useRef<HTMLDivElement | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  // 用户上滑看历史时不再强行拽回底部
  const atBottomRef = useRef(true)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const activeIdRef = useRef<string | null>(null)
  const pendingModelRef = useRef<string>('')
  const skipNextHistoryRef = useRef<string | null>(null)
  const handledJobChatNonceRef = useRef<number | null>(null)
  const startingJobChatRef = useRef(false)
  // 发送已开始（含新建会话的 window）就用它封住重入，state 要等 await 之后才置位
  const sendingRef = useRef(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  activeIdRef.current = activeId

  const loadContextSummary = useCallback(async () => {
    try {
      const summary = await fetchContextSummary()
      setContextSummary(summary ?? null)
    } catch {
      // ignore context summary errors
    }
  }, [])

  const loadConversations = useCallback(async () => {
    const list = await Sessions()
    const next = list ?? []
    setConversations(next)
    if (!startingJobChatRef.current) {
      setActiveId((current) => current ?? next[0]?.id ?? null)
    }
  }, [])

  const loadHistory = useCallback(async (id: string) => {
    setError('')
    try {
      const raw = await History(id)
      if (activeIdRef.current !== id) return
      setMessages(normalize(raw))
    } catch (err) {
      if (activeIdRef.current !== id) return
      setMessages([])
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [])

  const loadConfiguredProviders = useCallback(async () => {
    try {
      const list = (await Providers()) ?? []
      const derived = modelsFromProviders(list)
      setProviderLabel(derived.providerLabel)
      if (derived.options.length > 0) {
        setModels((prev) => (prev.length > 0 ? prev : derived.options))
        setModelKey((prev) => prev || derived.defaultKey)
      }
    } catch {
      // ignore provider preload failure
    }
  }, [])

  useEffect(() => {
    void loadConfiguredProviders()
    void loadContextSummary()
    void loadConversations().catch(() => {})
    const off = Events.On('chat:sessions', () => {
      void loadConversations().catch(() => {})
    })
    const timer = setInterval(() => {
      if (!document.hidden) void loadContextSummary()
    }, 10_000)
    const onVisible = () => {
      if (!document.hidden) void loadContextSummary()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      if (typeof off === 'function') off()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      clearTimeout(copyTimerRef.current)
    }
  }, [loadConfiguredProviders, loadContextSummary, loadConversations])

  const loadModelState = useCallback(async (id: string) => {
    const [modelsRes, thinkingRes] = await Promise.allSettled([Models(id), Thinking(id)])
    if (activeIdRef.current !== id) return

    if (modelsRes.status === 'fulfilled') {
      const list = (modelsRes.value ?? []) as ModelOption[]
      if (list.length > 0) {
        setModels(list)
        setModelKey((prev) => prev || `${list[0].provider}/${list[0].id}`)
      }
    }
    if (thinkingRes.status === 'fulfilled') {
      // SAFETY: ChatAPI.Thinking 返回 map{levels,current,model}（见 app/main.go），
      // 各字段都是 string / []string；Go 侧改结构体时 TS 不会报错，所以在这里
      // 显式断言、并在下游用 ?? 兼容缺字段。
      const state = thinkingRes.value as unknown as { levels?: string[]; current?: string; model?: string }
      setLevels(state.levels ?? [])
      setThinking(state.current ?? '')
      if (state.model) setModelKey(state.model)
    }
  }, [])

  useEffect(() => {
    if (activeId && skipNextHistoryRef.current === activeId) {
      skipNextHistoryRef.current = null
      void loadModelState(activeId)
      return
    }
    setStreaming(false)
    if (activeId) {
      void loadHistory(activeId)
      void loadModelState(activeId)
    } else {
      setMessages([])
    }
  }, [activeId, loadHistory, loadModelState])

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(180, Math.max(44, el.scrollHeight))}px`
  }, [draft])

  const applyPendingModel = useCallback(async (sessionId: string) => {
    const pending = pendingModelRef.current
    if (!pending) return
    pendingModelRef.current = ''
    const [provider, ...rest] = pending.split('/')
    const modelId = rest.join('/')
    if (!modelId) return
    try {
      await SetModel(sessionId, provider ?? 'jobdesk', modelId)
    } catch {
      // ignore if session already uses it or fails
    }
  }, [])

  const changeModel = async (value: string) => {
    setModelKey(value)
    if (!activeId) {
      pendingModelRef.current = value
      return
    }
    const [provider, ...rest] = value.split('/')
    const modelId = rest.join('/')
    try {
      await SetModel(activeId, provider ?? '', modelId)
      await loadModelState(activeId)
    } catch (err) {
      setError(`切换模型失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const changeThinking = async (level: string) => {
    if (!activeId) return
    setThinking(level)
    try {
      await SetThinking(activeId, level)
    } catch (err) {
      setError(`设置推理强度失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  // 流结束的唯一入口：中断、进程退出、agent_settled 都走它，
  // 同时清掉最后一条消息的 streaming 标记（否则气泡没有复制按钮、迟到 delta 还会继续写）
  const finishStream = useCallback(() => {
    setStreaming(false)
    setMessages((current) => {
      const last = current[current.length - 1]
      if (!last?.streaming) return current
      return [...current.slice(0, -1), { role: last.role, text: last.text }]
    })
  }, [])

  // pi 的事件流：用 activeIdRef 实时匹配，避免新建/切换瞬间漏掉首个事件
  useEffect(() => {
    const off = Events.On('chat:event', (payload: any) => {
      const event = payload?.data ?? payload
      if (!event || event.conversationId !== activeIdRef.current) return

      if (event.type === 'agent_start' || event.type === 'turn_start') setStreaming(true)
      // agent_end 只关闭一次底层 run：自动重试、overflow recovery、steering、
      // follow-up 之后还会继续出 delta（pi 文档 json.md）。真正的收尾只认
      // agent_settled，否则一次自动重试会把一条回复拆成两个气泡
      if (event.type === 'agent_settled') finishStream()
      if (event.type === 'process_exit') {
        finishStream()
        setError(event.error ? `pi 进程退出：${event.error}` : 'pi 进程退出')
      }
      if (event.type === 'message_update') {
        const update = event.raw?.assistantMessageEvent
        if (update?.type === 'text_delta' && typeof update.delta === 'string' && update.delta) {
          setMessages((current) => {
            const last = current[current.length - 1]
            if (last?.role === 'assistant' && last.streaming) {
              return [...current.slice(0, -1), { ...last, text: last.text + update.delta }]
            }
            return [...current, { role: 'assistant', text: update.delta, streaming: true }]
          })
        }
      }
      if (event.type === 'message_end') {
        const message = event.raw?.message
        const role = message?.role
        if (role !== 'assistant' && role !== 'user') return
        const text = textOf(message?.content)
        if (!text.trim()) return

        setMessages((current) => {
          const last = current[current.length - 1]
          if (role === 'user' && last?.role === 'user' && last.text.trim() === text.trim()) {
            return current
          }
          if (role === 'assistant' && last?.role === 'assistant' && last.streaming) {
            return [...current.slice(0, -1), { role: 'assistant', text }]
          }
          return [...current, { role, text }]
        })
      }
    })
    return () => {
      if (typeof off === 'function') off()
    }
  }, [finishStream])

  useEffect(() => {
    if (!atBottomRef.current) return
    // 瞬时跳到底：流式期间 messages 每秒变十几次，smooth 会被反复重启、位置持续抖动
    const el = scrollRef.current
    if (el) {
      el.scrollTop = el.scrollHeight
      return
    }
    bottomRef.current?.scrollIntoView()
  }, [messages, streaming])

  const create = useCallback(async () => {
    setError('')
    try {
      const conversation = await NewSession()
      await applyPendingModel(conversation.id)
      await loadConversations()
      setActiveId(conversation.id)
      setMessages([])
      requestAnimationFrame(() => textareaRef.current?.focus())
    } catch (err) {
      setError(`新建会话失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }, [applyPendingModel, loadConversations])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'n') {
        event.preventDefault()
        void create()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [create])

  useEffect(() => {
    if (!pendingJobChat) return
    if (handledJobChatNonceRef.current === pendingJobChat.nonce) return
    handledJobChatNonceRef.current = pendingJobChat.nonce
    onPendingJobChatConsumed?.(pendingJobChat.nonce)

    const prompt = buildJobChatPrompt(pendingJobChat)
    const run = async () => {
      startingJobChatRef.current = true
      setError('')
      setDraft('')
      setMessages([{ role: 'user', text: prompt }])
      setStreaming(true)
      try {
        const conversation = await NewJobSession(pendingJobChat.jobId)
        activeIdRef.current = conversation.id
        skipNextHistoryRef.current = conversation.id
        setActiveId(conversation.id)
        setConversations((prev) => [conversation, ...prev.filter((item) => item.id !== conversation.id)])
        await applyPendingModel(conversation.id)
        await Send(conversation.id, prompt)
        await loadConversations()
        void loadContextSummary()
      } catch (err) {
        setStreaming(false)
        setError(`发起岗位对话失败：${err instanceof Error ? err.message : String(err)}`)
      } finally {
        startingJobChatRef.current = false
      }
    }
    void run()
  }, [applyPendingModel, loadContextSummary, loadConversations, onPendingJobChatConsumed, pendingJobChat])

  const remove = async (id: string) => {
    setError('')
    try {
      await DeleteSession(id)
      const list = (await Sessions()) ?? []
      setConversations(list)
      if (activeId === id) {
        setActiveId(list[0]?.id ?? null)
        setMessages([])
      }
    } catch (err) {
      setError(`删除会话失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const sendText = async (rawText: string) => {
    const text = rawText.trim()
    // streaming 是 state，NewSession() 之前还没置位；用 ref 立即封住重入，
    // 否则连点 Enter 会建两个会话、并在两边各发一次
    if (!text || streaming || sendingRef.current) return
    sendingRef.current = true
    setDraft('')
    setError('')

    let targetId = activeIdRef.current
    if (!targetId) {
      try {
        const conversation = await NewSession()
        targetId = conversation.id
        activeIdRef.current = targetId
        skipNextHistoryRef.current = targetId
        setActiveId(targetId)
        setConversations((prev) => [conversation, ...prev.filter((item) => item.id !== conversation.id)])
        await applyPendingModel(targetId)
      } catch (err) {
        sendingRef.current = false
        setError(`新建会话失败：${err instanceof Error ? err.message : String(err)}`)
        return
      }
    }

    setMessages((current) => [...current, { role: 'user', text }])
    setStreaming(true)
    try {
      await Send(targetId, text)
      await loadConversations()
    } catch (err) {
      setStreaming(false)
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      // 发送请求已返回；后续回复走事件流，因此这里就允许下一次发送
      sendingRef.current = false
    }
  }

  const stop = async () => {
    if (!activeId) return
    try {
      await Stop(activeId)
      finishStream()
    } catch (err) {
      // pi 子进程已退出时 Stop 会报错；这时同样要结束流式态，
      // 否则界面永久卡在「正在思考」，发送按钮不出现
      finishStream()
      setError(`中断失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const copyReply = async (idx: number, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedIdx(idx)
      clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => setCopiedIdx((prev) => (prev === idx ? null : prev)), 1500)
    } catch {
      // ignore clipboard errors
    }
  }

  const activeSession = conversations.find((item) => item.id === activeId)

  return (
    <div className="flex min-h-0 flex-1">
      {/* 左侧会话列表：与主图标栏无缝融合，顶部 52px 完全让位给 macOS 交通灯。
          宽度随窗口流体收缩：窄窗时把横向空间留给消息区，宽窗封顶 240px */}
      <aside className="flex w-[clamp(184px,20vw,240px)] shrink-0 flex-col pr-2">
        <div className="h-[52px] shrink-0 [--wails-draggable:drag]" />

        <div className="flex h-9 shrink-0 items-center justify-between px-3">
          <h1 className="text-[14px] font-semibold text-body">聊天</h1>
          <button
            type="button"
            onClick={() => void create()}
            title="新建会话 (⌘N)"
            aria-label="新建会话"
            className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[12.5px] font-medium text-muted transition-colors hover:bg-chrome-subtle hover:text-body active:scale-[0.97]"
          >
            <IconCompose size={14} />
            <span>新建</span>
          </button>
        </div>

        <ul className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-3 pt-1">
          {conversations.length === 0 && (
            <li className="px-2.5 py-8 text-center text-[12.5px] leading-relaxed text-muted">
              还没有历史会话，直接在右侧提问即可开始。
            </li>
          )}
          {conversations.map((conversation) => {
            const active = conversation.id === activeId
            return (
              <li key={conversation.id} className="group relative">
                <button
                  type="button"
                  onClick={() => setActiveId(conversation.id)}
                  className={cn(
                    'flex w-full flex-col gap-0.5 rounded-xl px-3 py-2 pr-9 text-left transition-all duration-150',
                    active
                      ? 'bg-canvas shadow-[var(--shadow-xs)]'
                      : 'hover:bg-chrome-subtle',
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
                    onConfirm={() => void remove(conversation.id)}
                    className="flex h-6 w-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-danger-soft hover:text-danger"
                  >
                    <IconTrash size={13} />
                  </ConfirmButton>
                </div>
              </li>
            )
          })}
        </ul>
      </aside>

      {/* 右侧对话悬浮工作区 */}
      <section className="ui-sheet my-2 mr-2 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[14px]">
        <header className="flex h-[44px] shrink-0 items-center justify-between gap-4 px-4 [--wails-draggable:drag]">
          <div className="[--wails-draggable:no-drag]">
            <ModelPicker
              models={models}
              modelKey={modelKey}
              levels={levels}
              thinking={thinking}
              providerLabel={providerLabel}
              disabled={streaming}
              onModel={(key) => void changeModel(key)}
              onThinking={(level) => void changeThinking(level)}
              onOpenSettings={onOpenModelSettings}
            />
          </div>
          {activeSession?.title && activeSession.title !== '新会话' && (
            <span className="truncate pr-2 text-[12.5px] text-muted">{activeSession.title}</span>
          )}
        </header>

        <div
          ref={scrollRef}
          onScroll={(event) => {
            const el = event.currentTarget
            atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
          }}
          className="min-h-0 flex-1 overflow-y-auto px-6 py-4"
        >
          <div className="mx-auto flex w-full max-w-[720px] flex-col gap-5">
            {messages.length === 0 && !streaming && (
              <div className="flex flex-col items-center justify-center pt-16 pb-8">
                <EmptyState
                  bareIcon
                  icon={<BrandMark size={44} className="drop-shadow-[0_4px_12px_rgba(13,148,136,0.18)]" />}
                  title="JobDesk 求职助手"
                  className="py-4"
                >
                  内置 pi agent 驱动，支持分析岗位、优化简历与模拟面试（只读工具安全模式）。
                </EmptyState>

                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  {STARTER_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => void sendText(prompt)}
                      className="rounded-xl bg-surface px-3.5 py-2 text-[13px] text-body2 transition-all duration-150 hover:bg-surface2 hover:text-body active:scale-[0.98]"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((message, index) => {
              const isUser = message.role === 'user'
              if (isUser) {
                return (
                  <div key={index} className="flex max-w-[78%] flex-col items-end gap-1 self-end">
                    <pre className="whitespace-pre-wrap break-words rounded-2xl rounded-tr-sm bg-surface2/85 px-4 py-2.5 font-sans text-[14px] leading-[1.65] text-body">
                      {message.text}
                    </pre>
                  </div>
                )
              }

              return (
                <div key={index} className="group/msg flex w-full min-w-0 items-start gap-3 self-start">
                  <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
                    <IconSparkles size={14} />
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <Markdown text={message.text} />
                    {!message.streaming && (
                      <div className="flex items-center gap-1 opacity-0 transition-opacity group-hover/msg:opacity-100 focus-within:opacity-100">
                        <button
                          type="button"
                          onClick={() => void copyReply(index, message.text)}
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

            {streaming && (
              <div className="flex items-center gap-2.5 self-start pl-10 text-[13px] text-muted">
                <span className="inline-flex gap-1" aria-hidden="true">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent [animation-delay:150ms]" />
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent [animation-delay:300ms]" />
                </span>
                <span>正在思考与整理回复…</span>
              </div>
            )}
            <div ref={bottomRef} />
          </div>
        </div>

        {error && (
          <div className="mx-auto w-full max-w-[720px] px-6 pb-2">
            <Notice>{error}</Notice>
          </div>
        )}

        {/* 输入区：始终可直接输入，首次发送自动新建会话 */}
        <div className="shrink-0 px-6 pb-5 pt-2">
          {contextSummary && (
            <div className="mx-auto mb-2 flex w-full max-w-[720px] items-center justify-between gap-2 px-1">
              <div
                title="Agent 可自动读取本地简历与最近浏览岗位（context/resume.md、context/jobs.md）"
                className="inline-flex min-w-0 items-center gap-1.5 rounded-full bg-surface px-2.5 py-1 text-[12px] text-muted"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'h-1.5 w-1.5 shrink-0 rounded-full',
                    contextSummary.hasResume ? 'bg-success' : 'bg-muted/60',
                  )}
                />
                {contextSummary.hasResume ? (
                  <span className="truncate">
                    已挂载：{contextSummary.resumeName ? `我的简历（${contextSummary.resumeName}）` : '我的简历'}
                    {' · '}
                    {contextSummary.jobCount > 0 ? `${contextSummary.jobCount} 个岗位` : '暂无岗位'}
                  </span>
                ) : (
                  <span className="flex min-w-0 items-center gap-1.5 truncate">
                    <span className="truncate">
                      未同步简历{contextSummary.jobCount > 0 ? ` · 已挂载 ${contextSummary.jobCount} 个岗位` : ''}
                    </span>
                    {onOpenResume && (
                      <button
                        type="button"
                        onClick={onOpenResume}
                        className="shrink-0 font-medium text-accent transition-colors hover:underline"
                      >
                        去同步
                      </button>
                    )}
                  </span>
                )}
              </div>
            </div>
          )}
          <div className="mx-auto flex w-full max-w-[720px] flex-col rounded-2xl bg-surface p-2.5 shadow-[var(--shadow-xs)] ring-1 ring-sheet-ring transition-all duration-150 focus-within:bg-canvas focus-within:ring-2 focus-within:ring-accent/35">
            <textarea
              ref={textareaRef}
              value={draft}
              rows={2}
              className="max-h-[180px] min-h-[44px] w-full resize-none border-0 bg-transparent px-2 py-1 text-[14px] leading-relaxed text-body placeholder:text-muted/70 focus:outline-none"
              placeholder="输入问题，例如帮我分析这个岗位的核心要求…"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  void sendText(draft)
                }
              }}
            />
            <div className="mt-1 flex items-center justify-between px-1.5 pt-1">
              <span className="text-[12px] text-muted/85">Enter 发送 · Shift+Enter 换行</span>
              {streaming ? (
                <Button size="sm" variant="danger" onClick={() => void stop()}>
                  <IconStop size={13} />
                  停止
                </Button>
              ) : (
                <button
                  type="button"
                  aria-label="发送消息"
                  onClick={() => void sendText(draft)}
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
      </section>
    </div>
  )
}
