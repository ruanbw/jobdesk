import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Events } from '@wailsio/runtime'

import {
  Commands as ListCommands,
  Compact,
  DeleteSession,
  History,
  Models,
  NewJobSession,
  NewSession,
  SendWithAttachments,
  Sessions,
  SetModel,
  SetThinking,
  Stop,
  Thinking,
} from '../../bindings/jobdesk/chatapi'
import { Providers } from '../../bindings/jobdesk/dataservice'
import type { ModelOption, Session } from '../../bindings/jobdesk/internal/chat/models'
import type { Provider } from '../../bindings/jobdesk/internal/store/models'
import { activityFromStart } from './tools'
import type { Attachment, ChatImage, ChatMessage, JobRef, PendingJobChat, PendingJobMention, SlashCommand, ToolActivity } from './types'

export interface UseChatOptions {
  /** 嵌入场景的会话记忆键：同一个 scope 下次打开接着用同一个会话。 */
  scopeKey?: string
  /** 首次加载时是否自动选中最近一个会话（整页聊天用 true，嵌入面板用 false）。 */
  autoSelect?: boolean
  /** 每次发送前调用（嵌入设计页时用来把最新设计草稿同步给工具）。 */
  beforeSend?: (sessionID: string) => void | Promise<void>
  pendingJobChat?: PendingJobChat | null
  onPendingJobChatConsumed?: (nonce: number) => void
  /** 从岗位列表点「@ 提问」：新建岗位会话并把岗位放进输入框 */
  pendingJobMention?: PendingJobMention | null
  onPendingJobMentionConsumed?: (nonce: number) => void
  /** 是否注册全局 ⌘N；多个面板同时挂载时只让主聊天页注册。 */
  enableShortcut?: boolean
}

export interface UseChatResult {
  sessions: Session[]
  activeId: string | null
  activeSession: Session | undefined
  setActiveId: (id: string | null) => void
  messages: ChatMessage[]
  toolActivities: ToolActivity[]
  draft: string
  setDraft: (value: string) => void
  streaming: boolean
  error: string
  setError: (value: string) => void
  models: ModelOption[]
  modelKey: string
  providerLabel: string
  levels: string[]
  thinking: string
  copiedIdx: number | null
  textareaRef: React.RefObject<HTMLTextAreaElement>
  scrollRef: React.RefObject<HTMLDivElement>
  atBottomRef: React.MutableRefObject<boolean>
  bottomRef: React.RefObject<HTMLDivElement>
  createSession: () => Promise<void>
  removeSession: (id: string) => Promise<void>
  sendText: (text: string, attachments?: Attachment[]) => Promise<void>
  stop: () => Promise<void>
  compact: () => Promise<void>
  /** 执行内置斜杠命令（/new、/compact、/stop） */
  runCommand: (command: SlashCommand) => Promise<void>
  commands: SlashCommand[]
  /** 输入框里 @ 引用的岗位（发送后清空） */
  mentions: JobRef[]
  addMention: (job: JobRef) => void
  removeMention: (id: string) => void
  changeModel: (key: string) => Promise<void>
  changeThinking: (level: string) => Promise<void>
  copyReply: (index: number, text: string) => Promise<void>
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === 'object' && 'text' in part ? String((part as { text: unknown }).text) : ''))
      .join('')
  }
  return ''
}

function imagesOf(content: unknown): ChatImage[] {
  if (!Array.isArray(content)) return []
  const images: ChatImage[] = []
  for (const part of content) {
    if (!part || typeof part !== 'object') continue
    const block = part as { type?: string; data?: unknown; mimeType?: unknown }
    if (block.type !== 'image' || typeof block.data !== 'string' || !block.data) continue
    images.push({ mimeType: typeof block.mimeType === 'string' ? block.mimeType : 'image/png', data: block.data })
  }
  return images
}

function normalize(raw: unknown): ChatMessage[] {
  const data = raw as { messages?: Array<Record<string, unknown>> } | null
  const list = data?.messages ?? []
  const out: ChatMessage[] = []
  for (const message of list) {
    if (message.role !== 'assistant' && message.role !== 'user') continue
    const text = textOf(message.content)
    const images = message.role === 'user' ? imagesOf(message.content) : []
    if (!text.trim() && images.length === 0) continue
    const entry: ChatMessage = { role: message.role as ChatMessage['role'], text }
    if (images.length > 0) entry.images = images
    out.push(entry)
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

function scopeStorageKey(scope: string): string {
  return `jobdesk:chat:session:${scope}`
}

/** 应用内置的斜杠命令（pi 的 get_commands 不包含这些 TUI 命令）。 */
const BUILTIN_COMMANDS: SlashCommand[] = [
  { name: 'new', description: '新建一个会话', source: 'builtin', group: '应用' },
  { name: 'compact', description: '压缩当前上下文，腾出窗口', source: 'builtin', group: '应用' },
  { name: 'stop', description: '停止当前回复', source: 'builtin', group: '应用' },
  { name: 'model', description: '切换对话模型', source: 'builtin', group: '应用' },
]

const COMMAND_GROUP: Record<string, string> = {
  prompt: '提示词模板',
  skill: '技能',
  extension: '扩展命令',
}

function readStoredSession(scope?: string): string | null {
  if (!scope) return null
  try {
    return localStorage.getItem(scopeStorageKey(scope))
  } catch {
    return null
  }
}

function writeStoredSession(scope: string | undefined, id: string | null) {
  if (!scope) return
  try {
    if (id) localStorage.setItem(scopeStorageKey(scope), id)
    else localStorage.removeItem(scopeStorageKey(scope))
  } catch {
    // localStorage 不可用时不影响聊天
  }
}

/**
 * 聊天状态机：会话列表、历史、流式事件、模型/推理强度、工具活动。
 * 页面与嵌入面板共用这一份逻辑，UI 由 ChatPanel / ChatTurns / Composer 组合。
 */
export function useChat(options: UseChatOptions = {}): UseChatResult {
  const {
    scopeKey,
    autoSelect = true,
    beforeSend,
    pendingJobChat,
    onPendingJobChatConsumed,
    pendingJobMention,
    onPendingJobMentionConsumed,
    enableShortcut = true,
  } = options

  const [sessions, setSessions] = useState<Session[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [toolActivities, setToolActivities] = useState<ToolActivity[]>([])
  const [draft, setDraft] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [error, setError] = useState('')
  const [models, setModels] = useState<ModelOption[]>([])
  const [modelKey, setModelKey] = useState('')
  const [providerLabel, setProviderLabel] = useState('')
  const [levels, setLevels] = useState<string[]>([])
  const [thinking, setThinking] = useState('')
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null)
  const [resourceCommands, setResourceCommands] = useState<SlashCommand[]>([])
  const [mentions, setMentions] = useState<JobRef[]>([])

  const commands = useMemo<SlashCommand[]>(() => [...BUILTIN_COMMANDS, ...resourceCommands], [resourceCommands])

  const bottomRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  // 用户上滑看历史时不再强行拽回底部
  const atBottomRef = useRef(true)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const activeIdRef = useRef<string | null>(null)
  const pendingModelRef = useRef<string>('')
  const skipNextHistoryRef = useRef<string | null>(null)
  const handledJobChatNonceRef = useRef<number | null>(null)
  const handledJobMentionNonceRef = useRef<number | null>(null)
  // 「@ 提问」新建的会话要保留刚放进去的引用，切换其它会话时清掉
  const keepMentionsRef = useRef<string | null>(null)
  const startingJobChatRef = useRef(false)
  // 发送已开始（含新建会话的 window）就用它封住重入，state 要等 await 之后才置位
  const sendingRef = useRef(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const beforeSendRef = useRef(beforeSend)
  const scopedInitializedRef = useRef(false)
  activeIdRef.current = activeId
  beforeSendRef.current = beforeSend

  const loadConversations = useCallback(async () => {
    const list = (await Sessions()) ?? []
    setSessions(list)
    if (startingJobChatRef.current) return

    setActiveId((current) => {
      if (current) return current
      if (!scopedInitializedRef.current) {
        scopedInitializedRef.current = true
        const stored = readStoredSession(scopeKey)
        if (stored && list.some((item) => item.id === stored)) return stored
      }
      return autoSelect ? (list[0]?.id ?? null) : null
    })
  }, [autoSelect, scopeKey])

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
    void loadConversations().catch(() => {})
    const off = Events.On('chat:sessions', () => {
      void loadConversations().catch(() => {})
    })
    return () => {
      if (typeof off === 'function') off()
      clearTimeout(copyTimerRef.current)
    }
  }, [loadConfiguredProviders, loadConversations])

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
    if (activeId !== keepMentionsRef.current) {
      // 切到别的会话时丢掉未发送的 @ 引用（包括从列表新建的岗位会话）
      setMentions([])
    } else {
      keepMentionsRef.current = null
    }
    if (activeId && skipNextHistoryRef.current === activeId) {
      skipNextHistoryRef.current = null
      void loadModelState(activeId)
      return
    }
    setStreaming(false)
    setToolActivities([])
    if (activeId) {
      void loadHistory(activeId)
      void loadModelState(activeId)
      writeStoredSession(scopeKey, activeId)
    } else {
      setMessages([])
    }
  }, [activeId, loadHistory, loadModelState, scopeKey])

  // 斜杠命令里的 prompt 模板 / skills / 扩展命令来自当前 pi 会话。
  // 还没建会话时只有内置命令，避免为了列命令提前拉一个子进程。
  useEffect(() => {
    if (!activeId) {
      setResourceCommands([])
      return
    }
    let cancelled = false
    void ListCommands(activeId)
      .then((list) => {
        if (cancelled) return
        setResourceCommands(
          (list ?? []).map((command) => ({
            name: command.name,
            description: command.description,
            source: (command.source as SlashCommand['source']) ?? 'prompt',
            group: COMMAND_GROUP[command.source ?? ''] ?? '命令',
          })),
        )
      })
      .catch(() => {
        if (!cancelled) setResourceCommands([])
      })
    return () => {
      cancelled = true
    }
  }, [activeId])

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
    // 没有真正执行的工具（参数校验失败等）不会发 tool_execution_end，这里兜底收尾
    setToolActivities((current) =>
      current.map((item) => (item.status === 'running' ? { ...item, status: 'done' as const } : item)),
    )
  }, [])

  // pi 的事件流：用 activeIdRef 实时匹配，避免新建/切换瞬间漏掉首个事件
  useEffect(() => {
    const off = Events.On('chat:event', (payload: any) => {
      const event = payload?.data ?? payload
      if (!event || event.conversationId !== activeIdRef.current) return

      if (event.type === 'agent_start' || event.type === 'turn_start') {
        setStreaming(true)
        if (event.type === 'agent_start') setToolActivities([])
      }
      // agent_end 只关闭一次底层 run：自动重试、overflow recovery、steering、
      // follow-up 之后还会继续出 delta（pi 文档 json.md）。真正的收尾只认
      // agent_settled，否则一次自动重试会把一条回复拆成两个气泡
      if (event.type === 'agent_settled') finishStream()
      if (event.type === 'process_exit') {
        finishStream()
        setError('连接中断，请重新发送。')
      }
      if (event.type === 'tool_execution_start') {
        const id = String(event.toolCallId ?? '')
        const name = String(event.toolName ?? '')
        if (!id || !name) return
        setToolActivities((current) =>
          current.some((item) => item.id === id)
            ? current
            : [...current, activityFromStart(id, name, event.args)],
        )
      }
      if (event.type === 'tool_execution_end') {
        const id = String(event.toolCallId ?? '')
        if (!id) return
        const failed = Boolean(event.isError)
        setToolActivities((current) =>
          current.map((item) =>
            item.id === id ? { ...item, status: failed ? ('error' as const) : ('done' as const) } : item,
          ),
        )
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
  }, [messages, streaming, toolActivities])

  const createSession = useCallback(async () => {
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
    if (!enableShortcut) return
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'n') {
        event.preventDefault()
        void createSession()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [createSession, enableShortcut])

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
        setSessions((prev) => [conversation, ...prev.filter((item) => item.id !== conversation.id)])
        await applyPendingModel(conversation.id)
        await beforeSendRef.current?.(conversation.id)
        await SendWithAttachments(conversation.id, prompt, null, null)
        await loadConversations()
      } catch (err) {
        setStreaming(false)
        setError(`发起岗位对话失败：${err instanceof Error ? err.message : String(err)}`)
      } finally {
        startingJobChatRef.current = false
      }
    }
    void run()
  }, [applyPendingModel, loadConversations, onPendingJobChatConsumed, pendingJobChat])

  // 岗位列表的「@ 提问」：新建岗位会话（JD 会写进 context/current-job.md），
  // 把岗位作为引用放进输入框，但不自动发消息，等用户自己提问。
  useEffect(() => {
    if (!pendingJobMention) return
    if (handledJobMentionNonceRef.current === pendingJobMention.nonce) return
    handledJobMentionNonceRef.current = pendingJobMention.nonce
    onPendingJobMentionConsumed?.(pendingJobMention.nonce)

    const run = async () => {
      startingJobChatRef.current = true
      setError('')
      setDraft('')
      setMessages([])
      setStreaming(false)
      try {
        const conversation = await NewJobSession(pendingJobMention.jobId)
        keepMentionsRef.current = conversation.id
        activeIdRef.current = conversation.id
        skipNextHistoryRef.current = conversation.id
        setActiveId(conversation.id)
        setSessions((prev) => [conversation, ...prev.filter((item) => item.id !== conversation.id)])
        await applyPendingModel(conversation.id)
        setMentions([
          { id: pendingJobMention.jobId, title: pendingJobMention.jobTitle, company: pendingJobMention.company },
        ])
        requestAnimationFrame(() => textareaRef.current?.focus())
      } catch (err) {
        setError(`打开岗位对话失败：${err instanceof Error ? err.message : String(err)}`)
      } finally {
        startingJobChatRef.current = false
      }
    }
    void run()
  }, [applyPendingModel, onPendingJobMentionConsumed, pendingJobMention])

  const removeSession = async (id: string) => {
    setError('')
    try {
      await DeleteSession(id)
      const list = (await Sessions()) ?? []
      setSessions(list)
      if (activeId === id) {
        const next = list[0]?.id ?? null
        setActiveId(next)
        setMessages([])
      }
    } catch (err) {
      setError(`删除会话失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const sendText = async (rawText: string, attachments: Attachment[] = []) => {
    const text = rawText.trim()
    const files = attachments.map(({ name, mimeType, data }) => ({ name, mimeType, data }))
    const refs = mentions.map(({ id, title, company }) => ({ id, title, company: company ?? '' }))
    // streaming 是 state，NewSession() 之前还没置位；用 ref 立即封住重入，
    // 否则连点 Enter 会建两个会话、并在两边各发一次
    if ((!text && files.length === 0 && refs.length === 0) || streaming || sendingRef.current) return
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
        setSessions((prev) => [conversation, ...prev.filter((item) => item.id !== conversation.id)])
        await applyPendingModel(targetId)
      } catch (err) {
        sendingRef.current = false
        setError(`新建会话失败：${err instanceof Error ? err.message : String(err)}`)
        return
      }
    }

    const images: ChatImage[] = attachments
      .filter((item) => item.mimeType.startsWith('image/'))
      .map((item) => ({ mimeType: item.mimeType, data: item.data }))

    // 只有附件没有文字时，气泡里至少把文件名列出来（否则文档附件看起来像空消息）
    const displayText = text || (images.length === 0 ? attachments.map((item) => item.name).join('、') : '')

    setToolActivities([])
    setMessages((current) => [
      ...current,
      {
        role: 'user',
        text: displayText,
        ...(images.length > 0 ? { images } : {}),
        ...(refs.length > 0 ? { mentions } : {}),
      },
    ])
    setStreaming(true)
    try {
      // 先同步工作区（设计草稿等），再发消息：Agent 第一轮工具调用就能看到最新状态
      await beforeSendRef.current?.(targetId)
      await SendWithAttachments(targetId, text, files, refs)
      setMentions([])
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

  const compact = async () => {
    const id = activeIdRef.current
    if (!id) {
      setError('还没有会话，先发一条消息再压缩')
      return
    }
    setError('')
    try {
      await Compact(id)
      await loadHistory(id)
    } catch (err) {
      setError(`压缩上下文失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const addMention = (job: JobRef) => {
    if (!job.id) return
    setMentions((prev) => (prev.some((item) => item.id === job.id) ? prev : [...prev, job].slice(0, 8)))
  }

  const removeMention = (id: string) => {
    setMentions((prev) => prev.filter((item) => item.id !== id))
  }

  const runCommand = async (command: SlashCommand) => {
    switch (command.name) {
      case 'new':
        await createSession()
        return
      case 'compact':
        await compact()
        return
      case 'stop':
        await stop()
        return
      default:
        return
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

  return {
    sessions,
    activeId,
    activeSession: sessions.find((item) => item.id === activeId),
    setActiveId,
    messages,
    toolActivities,
    draft,
    setDraft,
    streaming,
    error,
    setError,
    models,
    modelKey,
    providerLabel,
    levels,
    thinking,
    copiedIdx,
    textareaRef,
    scrollRef,
    atBottomRef,
    bottomRef,
    createSession,
    removeSession,
    sendText,
    stop,
    compact,
    runCommand,
    commands,
    mentions,
    addMention,
    removeMention,
    changeModel,
    changeThinking,
    copyReply,
  }
}
