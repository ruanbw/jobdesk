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
import type { Attachment, ChatImage, ChatMessage, JobRef, PendingJobChat, PendingJobMention, RetryState, SlashCommand, ToolActivity } from './types'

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
  /** 非空表示模型请求失败、pi 正在自动重试 */
  retry: RetryState | null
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
  /** 返回是否成功送达：false 时调用方（Composer）保留附件不清空，草稿文本由这里恢复 */
  sendText: (text: string, attachments?: Attachment[]) => Promise<boolean>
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

/**
 * SendWithAttachments（见 app/internal/chat/service.go）会往用户消息末尾拼一段内部说明，
 * pi 把整条提示词原样存成用户消息，回放历史时这段说明不该出现在气泡里。
 */
const INJECTED_NOTE_MARKERS = ['\n\n[附件说明]\n', '\n\n[引用岗位]\n']

function stripInjectedNotes(text: string): string {
  let out = text
  for (const marker of INJECTED_NOTE_MARKERS) {
    const index = out.indexOf(marker)
    if (index >= 0) out = out.slice(0, index)
  }
  return out.trim()
}

function normalize(raw: unknown): ChatMessage[] {
  const data = raw as { messages?: Array<Record<string, unknown>> } | null
  const list = data?.messages ?? []
  const out: ChatMessage[] = []
  for (const message of list) {
    if (message.role !== 'assistant' && message.role !== 'user') continue
    // 失败的那次尝试（stopReason=error）通常会被自动重试后重新生成，正文只是半截废稿，
    // 历史里留着它会让会话多出一条比真实回答短的助手气泡
    if (message.role === 'assistant' && message.stopReason === 'error') continue
    const body = textOf(message.content)
    const text = message.role === 'user' ? stripInjectedNotes(body) : body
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
  const [retry, setRetry] = useState<RetryState | null>(null)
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
  const messagesRef = useRef<ChatMessage[]>([])
  messagesRef.current = messages
  // 每会话已落库回复的结算序号（message_end/agent_settled 到达时递增）：loadHistory 快照与事件竞态时据此判断要不要重拉
  const settledSeqRef = useRef<Map<string, number>>(new Map())
  const pendingModelRef = useRef<string>('')
  const skipNextHistoryRef = useRef<string | null>(null)
  const handledJobChatNonceRef = useRef<number | null>(null)
  const handledJobMentionNonceRef = useRef<number | null>(null)
  // 「@ 提问」新建的会话要保留刚放进去的引用，切换其它会话时清掉
  const keepMentionsRef = useRef<string | null>(null)
  const startingJobChatRef = useRef(false)
  // 每个会话「正在输出、但还没写进 pi 历史」的那条助手消息正文。
  // pi 只在 message_end 才把消息落库，切走再切回来时历史里没有这段，
  // 没有缓冲就只剩切换之后收到的增量。
  const streamTextRef = useRef<Map<string, string>>(new Map())
  // 已经 agent_start、还没 settled 的会话：切回这类会话要保持流式态（哪怕还没出首个 delta）
  const runningRef = useRef<Set<string>>(new Set())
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
      // 双实例（聊天页 + 设计页内嵌）常驻时，另一实例可能已删掉当前会话：
      // 保留前先确认还存在，否则按 stored/autoSelect 重新选定，避免悬空指向已删会话
      if (current && list.some((item) => item.id === current)) return current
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
      // 快照竞态：History 生成后、await 续行前，message_end 可能已到并清掉实时缓冲，
      // 快照却还不含那条已落库回复，整表覆盖会把刚完成的回复吞掉。结算序号推进过就重拉一次。
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const settledAtStart = settledSeqRef.current.get(id) ?? 0
        const raw = await History(id)
        if (activeIdRef.current !== id) return
        if (attempt === 0 && (settledSeqRef.current.get(id) ?? 0) !== settledAtStart) continue
        const list = normalize(raw)
        // 正在输出的那条消息还不在历史里：用实时缓冲把尾巴接回去
        const live = streamTextRef.current.get(id)
        if (live && live.trim()) list.push({ role: 'assistant', text: live, streaming: true })
        setMessages(list)
        return
      }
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
    } else {
      // 加载失败别留着上个会话的模型显示：选择器会谎称当前会话用的就是它
      setModelKey('')
    }
    if (thinkingRes.status === 'rejected') {
      setLevels([])
      setThinking('')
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
    setRetry(null)
    // 仍在输出的会话保持流式态；历史里的缺口由 loadHistory 用实时缓冲接上
    setStreaming(activeId ? runningRef.current.has(activeId) : false)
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
    const prevKey = modelKey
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
      if (activeIdRef.current === activeId) setModelKey(prevKey)
      setError(`切换模型失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const changeThinking = async (level: string) => {
    if (!activeId) return
    const prevLevel = thinking
    setThinking(level)
    try {
      await SetThinking(activeId, level)
    } catch (err) {
      if (activeIdRef.current === activeId) setThinking(prevLevel)
      setError(`设置推理强度失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  // 流结束的唯一入口：中断、进程退出、agent_settled 都走它，
  // 同时清掉最后一条消息的 streaming 标记（否则气泡没有复制按钮、迟到 delta 还会继续写）。
  // 必须按目标会话收尾：stop/发送失败的 await 回来时用户可能已切到别的会话，
  // 用当时的 activeId 会误伤新会话（删它缓冲、清它流式态、允许在它生成时并发发送）。
  const finishStreamFor = useCallback((conversationId: string) => {
    if (!conversationId) return
    streamTextRef.current.delete(conversationId)
    runningRef.current.delete(conversationId)
    if (conversationId !== activeIdRef.current) return
    setStreaming(false)
    setRetry(null)
    setMessages((current) => {
      const last = current[current.length - 1]
      if (!last?.streaming) return current
      // 只摘掉流式标记：气泡上的图片与 @引用 要留着（中断时最后一条就是用户自己的消息）
      return [...current.slice(0, -1), { ...last, streaming: false }]
    })
    // 没有真正执行的工具（参数校验失败等）不会发 tool_execution_end，这里兜底收尾
    setToolActivities((current) =>
      current.map((item) => (item.status === 'running' ? { ...item, status: 'done' as const } : item)),
    )
  }, [])
  const finishStream = useCallback(() => {
    finishStreamFor(activeIdRef.current ?? '')
  }, [finishStreamFor])

  // pi 的事件流。记账（实时正文缓冲）对所有会话都做，渲染只做当前会话：
  // 切走的会话仍在输出，切回来要能接上；否则只剩切换之后收到的增量。
  useEffect(() => {
    const off = Events.On('chat:event', (payload: any) => {
      const event = payload?.data ?? payload
      if (!event) return
      const conversationId = String(event.conversationId ?? '')
      if (!conversationId) return

      // —— 对所有会话都要记的账 ——
      if (event.type === 'agent_start' || event.type === 'turn_start') runningRef.current.add(conversationId)
      if (event.type === 'message_update') {
        const update = event.raw?.assistantMessageEvent
        if (update?.type === 'text_delta' && typeof update.delta === 'string' && update.delta) {
          streamTextRef.current.set(conversationId, (streamTextRef.current.get(conversationId) ?? '') + update.delta)
        }
      }
      if (
        event.type === 'agent_start' ||
        event.type === 'message_end' ||
        event.type === 'agent_settled' ||
        event.type === 'process_exit'
      ) {
        // 新的一轮开始、消息落库、或这一轮结束：缓冲里的正文都不再需要
        streamTextRef.current.delete(conversationId)
      }
      if (event.type === 'agent_settled' || event.type === 'process_exit') runningRef.current.delete(conversationId)
      if (event.type === 'message_end' || event.type === 'agent_settled' || event.type === 'process_exit') {
        settledSeqRef.current.set(conversationId, (settledSeqRef.current.get(conversationId) ?? 0) + 1)
      }

      if (conversationId !== activeIdRef.current) return

      // —— 以下只影响当前会话的渲染 ——
      if (event.type === 'agent_start' || event.type === 'turn_start') {
        setStreaming(true)
        if (event.type === 'agent_start') {
          setToolActivities([])
          setRetry(null)
        }
      }
      // agent_end 只关闭一次底层 run：自动重试、overflow recovery、steering、
      // follow-up 之后还会继续出 delta（pi 文档 json.md）。真正的收尾只认
      // agent_settled，否则一次自动重试会把一条回复拆成两个气泡
      if (event.type === 'agent_end' && event.raw?.willRetry === false) {
        // 重试耗尽：最后一次尝试是失败的，界面必须说一句话，否则屏幕上什么都不变
        const messages = Array.isArray(event.raw?.messages) ? event.raw.messages : []
        const last = messages[messages.length - 1]
        if (last?.role === 'assistant' && last.stopReason === 'error') {
          const detail = typeof last.errorMessage === 'string' ? last.errorMessage.trim() : ''
          setError(detail ? `模型请求失败：${detail}` : '模型请求失败，请稍后重试。')
        }
      }
      if (event.type === 'auto_retry_start') {
        // 事件层级：service.go 把 pi 原始事件包在 raw 里，外层只有 conversationId/type。
        // 工具/重试字段都在 raw 一级（旧代码读外层导致工具活动 chip 永不出现、重试恒为 1/1）。
        const rawEv = (event.raw ?? {}) as { attempt?: unknown; maxAttempts?: unknown }
        setRetry({
          attempt: Number(rawEv.attempt ?? 1),
          maxAttempts: Number(rawEv.maxAttempts ?? 1),
        })
      }
      if (event.type === 'auto_retry_end') setRetry(null)
      if (event.type === 'agent_settled') finishStream()
      if (event.type === 'process_exit') {
        finishStream()
        setError('连接中断，请重新发送。')
      }
      if (event.type === 'tool_execution_start') {
        const rawEv = (event.raw ?? {}) as { toolCallId?: unknown; toolName?: unknown; args?: unknown }
        const id = String(rawEv.toolCallId ?? '')
        const name = String(rawEv.toolName ?? '')
        if (!id || !name) return
        setToolActivities((current) =>
          current.some((item) => item.id === id)
            ? current
            : [...current, activityFromStart(id, name, rawEv.args)],
        )
      }
      if (event.type === 'tool_execution_end') {
        const rawEv = (event.raw ?? {}) as { toolCallId?: unknown; isError?: unknown }
        const id = String(rawEv.toolCallId ?? '')
        if (!id) return
        const failed = Boolean(rawEv.isError)
        setToolActivities((current) =>
          current.map((item) =>
            item.id === id ? { ...item, status: failed ? ('error' as const) : ('done' as const) } : item,
          ),
        )
      }
      if (event.type === 'message_update') {
        const update = event.raw?.assistantMessageEvent
        if (update?.type === 'text_delta' && typeof update.delta === 'string' && update.delta) {
          // 用记账后的全文，切回来时接着写同一条气泡（缓冲里是这条消息的完整正文）
          const text = streamTextRef.current.get(conversationId) ?? ''
          setMessages((current) => {
            const last = current[current.length - 1]
            if (last?.role === 'assistant' && last.streaming) {
              return [...current.slice(0, -1), { ...last, text }]
            }
            return [...current, { role: 'assistant', text, streaming: true }]
          })
        }
      }
      if (event.type === 'message_end') {
        const message = event.raw?.message
        const role = message?.role
        // 用户消息的回音一律不看：本地气泡在发送时就插进列表了，而 pi 记的是拼接了
        // [附件说明] / [引用岗位] 的原文（见 service.go SendWithAttachments），
        // 拿文本比对既比不平，也会把那段内部说明露出来
        if (role !== 'assistant') return

        const text = textOf(message?.content)
        const failed = message?.stopReason === 'error'
        setMessages((current) => {
          const last = current[current.length - 1]
          const streamingBubble = last?.role === 'assistant' && last.streaming
          if (failed) {
            // 失败尝试的正文是废稿：重试会从头再答一遍，留着就成了半截回答
            return streamingBubble ? current.slice(0, -1) : current
          }
          if (!text.trim()) {
            // 只有工具调用、没有文字的消息：把上一条气泡收尾，不新增空气泡
            return streamingBubble ? [...current.slice(0, -1), { ...last, streaming: false }] : current
          }
          if (streamingBubble) return [...current.slice(0, -1), { role: 'assistant', text }]
          return [...current, { role: 'assistant', text }]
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

  const creatingSessionRef = useRef(false)
  const createSession = useCallback(async () => {
    if (creatingSessionRef.current) return
    creatingSessionRef.current = true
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
    } finally {
      creatingSessionRef.current = false
    }
  }, [applyPendingModel, loadConversations])

  useEffect(() => {
    if (!enableShortcut) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return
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
      // 先快照当前会话视图：新建/发送失败时恢复它，而不是把界面洗成幻影提示或空白
      const snapshotMessages = messagesRef.current
      const snapshotActiveId = activeIdRef.current
      let createdId: string | null = null
      setError('')
      setDraft('')
      setMessages([{ role: 'user', text: prompt }])
      setStreaming(true)
      try {
        const conversation = await NewJobSession(pendingJobChat.jobId)
        createdId = conversation.id
        activeIdRef.current = conversation.id
        skipNextHistoryRef.current = conversation.id
        setActiveId(conversation.id)
        setSessions((prev) => [conversation, ...prev.filter((item) => item.id !== conversation.id)])
        await applyPendingModel(conversation.id)
        await beforeSendRef.current?.(conversation.id)
        await SendWithAttachments(conversation.id, prompt, [], [])
        await loadConversations()
      } catch (err) {
        // 仍停在本次新建的会话（或还未切走）才恢复快照；用户中途手动切了别的会话则不覆盖他的视图
        const expectedActive = createdId ?? snapshotActiveId
        if (activeIdRef.current === expectedActive) {
          activeIdRef.current = snapshotActiveId
          setActiveId(snapshotActiveId)
          setMessages(snapshotMessages)
          setStreaming(false)
        }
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
      const snapshotMessages = messagesRef.current
      const snapshotActiveId = activeIdRef.current
      let createdId: string | null = null
      setError('')
      setDraft('')
      setMessages([])
      setStreaming(false)
      try {
        const conversation = await NewJobSession(pendingJobMention.jobId)
        createdId = conversation.id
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
        const expectedActive = createdId ?? snapshotActiveId
        if (activeIdRef.current === expectedActive) {
          activeIdRef.current = snapshotActiveId
          setActiveId(snapshotActiveId)
          setMessages(snapshotMessages)
        }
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
    if ((!text && files.length === 0 && refs.length === 0) || streaming || sendingRef.current) return false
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
        setDraft((prev) => (prev.trim() === '' ? rawText : prev))
        setError(`新建会话失败：${err instanceof Error ? err.message : String(err)}`)
        return false
      }
    }

    const images: ChatImage[] = attachments
      .filter((item) => item.mimeType.startsWith('image/'))
      .map((item) => ({ mimeType: item.mimeType, data: item.data }))

    // 只有附件没有文字时，气泡里至少把文件名列出来（否则文档附件看起来像空消息）
    const displayText = text || (images.length === 0 ? attachments.map((item) => item.name).join('、') : '')

    setToolActivities([])
    const optimistic = {
      role: 'user' as const,
      text: displayText,
      ...(images.length > 0 ? { images } : {}),
      ...(refs.length > 0 ? { mentions } : {}),
    }
    setMessages((current) => [...current, optimistic])
    setStreaming(true)
    try {
      // 先同步工作区（设计草稿等），再发消息：Agent 第一轮工具调用就能看到最新状态
      await beforeSendRef.current?.(targetId)
      await SendWithAttachments(targetId, text, files, refs)
      setMentions([])
      await loadConversations()
      return true
    } catch (err) {
      // 发送失败的收尾只在仍停留在目标会话时改全局流式态；已切走则不误伤新会话的生成状态
      if (activeIdRef.current === targetId) {
        setStreaming(false)
        // 恢复草稿并移除刚插的乐观气泡，避免文字丢失、界面留幻影气泡（附件由 Composer 按返回值保留）
        setDraft((prev) => (prev.trim() === '' ? rawText : prev))
        setMessages((current) => current.filter((item) => item !== optimistic))
      }
      setError(err instanceof Error ? err.message : String(err))
      return false
    } finally {
      // 发送请求已返回；后续回复走事件流，因此这里就允许下一次发送
      sendingRef.current = false
    }
  }

  const stop = async () => {
    const targetId = activeIdRef.current
    if (!targetId) return
    try {
      await Stop(targetId)
      finishStreamFor(targetId)
    } catch (err) {
      // pi 子进程已退出时 Stop 会报错；这时同样要结束流式态，
      // 否则界面永久卡在「正在思考」，发送按钮不出现
      finishStreamFor(targetId)
      if (activeIdRef.current === targetId) {
        setError(`中断失败：${err instanceof Error ? err.message : String(err)}`)
      }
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
    retry,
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
