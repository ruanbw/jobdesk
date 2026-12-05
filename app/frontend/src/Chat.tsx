import { useCallback, useEffect, useRef, useState } from 'react'
import { Events } from '@wailsio/runtime'

import {
  DeleteSession,
  History,
  Models,
  NewSession,
  Send,
  Sessions,
  SetModel,
  SetThinking,
  Stop,
  Thinking,
} from '../bindings/bossapp/chatapi'
import type { ModelOption, Session } from '../bindings/bossapp/internal/chat/models'
import ModelPicker from './ModelPicker'
import { Button, EmptyState, Notice, cn } from './ui'
import { BrandMark, IconPlus, IconSend, IconSparkles, IconStop, IconTrash } from './ui/icons'

interface ChatMessage {
  role: 'user' | 'assistant'
  text: string
  streaming?: boolean
}

/** pi 的 content 可能是字符串，也可能是 [{type:'text',text}] 数组 */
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
    const role = message.role === 'assistant' ? 'assistant' : 'user'
    const text = textOf(message.content)
    if (text.trim()) out.push({ role, text })
  }
  return out
}

function formatSessionTime(ts?: number) {
  if (!ts) return '刚刚'
  const diff = Date.now() - ts
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  return new Date(ts).toLocaleDateString()
}

export default function Chat() {
  const [conversations, setConversations] = useState<Session[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [draft, setDraft] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [error, setError] = useState('')
  const [models, setModels] = useState<ModelOption[]>([])
  const [modelKey, setModelKey] = useState('')
  const [levels, setLevels] = useState<string[]>([])
  const [thinking, setThinking] = useState('')
  const bottomRef = useRef<HTMLDivElement | null>(null)

  const loadConversations = useCallback(async () => {
    const list = await Sessions()
    setConversations(list ?? [])
    setActiveId((current) => current ?? list?.[0]?.id ?? null)
  }, [])

  const loadHistory = useCallback(async (id: string) => {
    setError('')
    try {
      const raw = await History(id)
      setMessages(normalize(raw))
    } catch (err) {
      setMessages([])
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [])

  useEffect(() => {
    void loadConversations().catch(() => {})
  }, [loadConversations])

  const loadModelState = useCallback(async (id: string) => {
    try {
      const [list, info] = await Promise.all([Models(id), Thinking(id)])
      setModels((list ?? []) as ModelOption[])
      const state = info as unknown as { levels?: string[]; current?: string; model?: string }
      setLevels(state.levels ?? [])
      setThinking(state.current ?? '')
      setModelKey(state.model ?? '')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [])

  useEffect(() => {
    if (activeId) {
      void loadHistory(activeId)
      void loadModelState(activeId)
    }
  }, [activeId, loadHistory, loadModelState])

  const changeModel = async (value: string) => {
    if (!activeId) return
    const [provider, ...rest] = value.split('/')
    const modelId = rest.join('/')
    setModelKey(value)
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

  // pi 的事件流：只信 message_end，其余用来驱动状态
  useEffect(() => {
    const off = Events.On('chat:event', (payload: any) => {
      const event = payload?.data ?? payload
      if (!event || event.conversationId !== activeId) return

      if (event.type === 'agent_start' || event.type === 'turn_start') setStreaming(true)
      if (event.type === 'agent_settled' || event.type === 'agent_end') setStreaming(false)
      if (event.type === 'process_exit') {
        setStreaming(false)
        setError(event.error ? `pi 进程退出：${event.error}` : 'pi 进程退出')
      }
      if (event.type === 'message_end') {
        const message = event.raw?.message
        const text = textOf(message?.content)
        if (text.trim()) {
          setMessages((current) => [...current, { role: message.role === 'assistant' ? 'assistant' : 'user', text }])
        }
      }
    })
    return () => {
      if (typeof off === 'function') off()
    }
  }, [activeId])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, streaming])

  const create = async () => {
    const conversation = await NewSession()
    await loadConversations()
    setActiveId(conversation.id)
    setMessages([])
  }

  const remove = async (id: string) => {
    if (!confirm('删除这个会话？')) return
    await DeleteSession(id)
    const list = (await Sessions()) ?? []
    setConversations(list)
    setActiveId(list[0]?.id ?? null)
    setMessages([])
  }

  const send = async () => {
    const text = draft.trim()
    if (!text || !activeId || streaming) return
    setDraft('')
    setError('')
    setMessages((current) => [...current, { role: 'user', text }])
    setStreaming(true)
    try {
      await Send(activeId, text)
      await loadConversations()
    } catch (err) {
      setStreaming(false)
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const stop = async () => {
    if (!activeId) return
    await Stop(activeId)
    setStreaming(false)
  }

  const activeSession = conversations.find((item) => item.id === activeId)

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[252px_1fr] bg-canvas">
      {/* 左侧会话列表 */}
      <aside className="flex min-h-0 flex-col border-r border-line bg-surface/50">
        <div className="flex h-[44px] shrink-0 items-center justify-between border-b border-line px-3.5 [-webkit-app-region:drag]">
          <h1 className="text-[14px] font-semibold text-body">聊天</h1>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void create()}
            title="新建会话"
            className="[-webkit-app-region:no-drag]"
          >
            <IconPlus size={14} />
            新建
          </Button>
        </div>

        <ul className="flex flex-1 flex-col gap-1 overflow-y-auto p-2.5">
          {conversations.length === 0 && (
            <li className="px-2.5 py-6 text-center text-[13px] text-muted">
              还没有会话，点击上方「新建」开始对话。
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
                    'flex w-full flex-col gap-0.5 rounded-xl border px-3 py-2 pr-8 text-left transition-colors duration-150',
                    active
                      ? 'border-line-strong bg-canvas shadow-[var(--shadow-sm)]'
                      : 'border-transparent hover:bg-surface2/70',
                  )}
                >
                  <span className="truncate text-[14px] font-medium text-body">
                    {conversation.title || '新会话'}
                  </span>
                  <span className="truncate text-[12px] text-muted/80 tabular-nums">
                    {formatSessionTime(conversation.updatedAt)}
                  </span>
                </button>
                <button
                  type="button"
                  title="删除会话"
                  aria-label="删除会话"
                  onClick={() => void remove(conversation.id)}
                  className="absolute right-2 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-muted opacity-0 transition-opacity hover:bg-danger-soft hover:text-danger group-hover:opacity-100 focus-visible:opacity-100"
                >
                  <IconTrash size={13} />
                </button>
              </li>
            )
          })}
        </ul>
      </aside>

      {/* 右侧对话工作区 */}
      <section className="flex min-h-0 flex-col bg-canvas">
        <header className="flex h-[44px] shrink-0 items-center justify-between gap-4 border-b border-line px-5 [-webkit-app-region:drag]">
          <div className="[-webkit-app-region:no-drag]">
            <ModelPicker
              models={models}
              modelKey={modelKey}
              levels={levels}
              thinking={thinking}
              disabled={!activeId || streaming}
              onModel={(key) => void changeModel(key)}
              onThinking={(level) => void changeThinking(level)}
            />
          </div>
          {activeSession?.title && (
            <span className="truncate text-[13px] text-muted">{activeSession.title}</span>
          )}
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          <div className="mx-auto flex w-full max-w-[760px] flex-col gap-4">
            {messages.length === 0 && !streaming && (
              <EmptyState
                icon={<BrandMark size={26} />}
                title="boss 求职助手"
                className="py-20"
                action={
                  !activeId ? (
                    <Button variant="primary" onClick={() => void create()}>
                      <IconPlus size={15} />
                      新建会话
                    </Button>
                  ) : null
                }
              >
                由随应用内置的 pi agent 驱动，支持分析岗位、优化简历与准备面试（工具限定为只读）。
              </EmptyState>
            )}

            {messages.map((message, index) => {
              const isUser = message.role === 'user'
              return (
                <div
                  key={index}
                  className={cn('flex max-w-[82%] flex-col gap-1', isUser ? 'items-end self-end' : 'items-start self-start')}
                >
                  <span className="inline-flex items-center gap-1 px-1 text-[12px] text-muted">
                    {!isUser && <IconSparkles size={12} className="text-accent" />}
                    {isUser ? '我' : 'boss'}
                  </span>
                  <pre
                    className={cn(
                      'whitespace-pre-wrap break-words rounded-2xl border px-4 py-3 font-sans text-[14px] leading-[1.65] text-body',
                      isUser
                        ? 'rounded-tr-sm border-accent/25 bg-accent-soft'
                        : 'rounded-tl-sm border-line bg-surface',
                    )}
                  >
                    {message.text}
                  </pre>
                </div>
              )
            })}

            {streaming && (
              <div className="flex items-center gap-2 self-start rounded-xl border border-line bg-surface px-3.5 py-2 text-[13px] text-muted">
                <span className="inline-flex gap-1" aria-hidden="true">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent [animation-delay:150ms]" />
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent [animation-delay:300ms]" />
                </span>
                正在思考与整理回复…
              </div>
            )}
            <div ref={bottomRef} />
          </div>
        </div>

        {error && (
          <div className="mx-auto w-full max-w-[760px] px-6 pb-2">
            <Notice>{error}</Notice>
          </div>
        )}

        {/* 输入区 */}
        <div className="shrink-0 px-6 pb-5 pt-2">
          <div className="mx-auto flex w-full max-w-[760px] flex-col rounded-2xl border border-line-strong bg-surface p-2.5 transition-colors focus-within:border-accent">
            <textarea
              value={draft}
              rows={2}
              className="max-h-[180px] min-h-[52px] w-full resize-none border-0 bg-transparent px-2 py-1 text-[14px] leading-relaxed text-body placeholder:text-muted/75 focus:outline-none"
              placeholder={activeId ? '输入问题，例如帮我分析这个岗位的核心要求…' : '请先新建或选择一个会话'}
              disabled={!activeId}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  void send()
                }
              }}
            />
            <div className="mt-1 flex items-center justify-between px-2 pt-1">
              <span className="text-[12px] text-muted">Enter 发送 · Shift+Enter 换行</span>
              {streaming ? (
                <Button size="sm" variant="danger" onClick={() => void stop()}>
                  <IconStop size={13} />
                  停止
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => void send()}
                  disabled={!draft.trim() || !activeId}
                >
                  <IconSend size={14} />
                  发送
                </Button>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  )
}
