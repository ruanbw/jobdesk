import { useCallback, useEffect, useRef, useState } from 'react'
import { Events } from '@wailsio/runtime'

import {
  Conversations,
  CreateConversation,
  DeleteConversation,
  History,
  Models,
  Send,
  SetModel,
  SetThinking,
  Stop,
  Thinking,
} from '../bindings/bossapp/chatapi'
import type { Conversation } from '../bindings/bossapp/internal/store/models'
import type { ModelOption } from '../bindings/bossapp/internal/chat/models'
import ModelPicker from './ModelPicker'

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

export default function Chat() {
  const [conversations, setConversations] = useState<Conversation[]>([])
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
    const list = await Conversations()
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
    void loadConversations()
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
    const conversation = await CreateConversation('新会话')
    await loadConversations()
    setActiveId(conversation.id)
    setMessages([])
  }

  const remove = async (id: string) => {
    if (!confirm('删除这个会话？')) return
    await DeleteConversation(id)
    const list = (await Conversations()) ?? []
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

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[260px_1fr]">
      <aside className="flex min-h-0 flex-col border-r border-line">
        <div className="flex items-center justify-between px-3 pb-2 pt-3 text-xs font-semibold uppercase tracking-wide text-muted">
          <span>会话</span>
          <button className="rounded-md border border-line px-2 py-0.5 text-xs text-body hover:bg-surface2" onClick={() => void create()}>
            + 新建
          </button>
        </div>
        <ul className="flex flex-col gap-0.5 overflow-y-auto px-2 pb-3">
          {conversations.length === 0 && <li className="px-2 py-1 text-xs text-muted">还没有会话</li>}
          {conversations.map((conversation) => (
            <li key={conversation.id} className="group relative">
              <button
                onClick={() => setActiveId(conversation.id)}
                className={`flex w-full flex-col gap-0.5 rounded-lg border px-2.5 py-2 pr-7 text-left transition-colors ${
                  conversation.id === activeId
                    ? 'border-line bg-surface2'
                    : 'border-transparent hover:bg-surface'
                }`}
              >
                <span className="truncate text-[13px] font-semibold text-body">{conversation.title || '新会话'}</span>
                <span className="truncate text-xs text-muted/75">{conversation.model || '未选模型'}</span>
              </button>
              <button
                title="删除会话"
                className="absolute right-1.5 top-1.5 h-5 w-5 rounded text-sm leading-none text-muted opacity-0 hover:bg-canvas group-hover:opacity-100"
                onClick={() => void remove(conversation.id)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <section className="flex min-h-0 flex-col">
        <div className="flex items-center gap-4 px-4 pt-2.5">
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

        <div className="flex flex-1 flex-col gap-3 overflow-y-auto px-5 py-4">
          {messages.length === 0 && !streaming && (
            <p className="text-[13px] text-muted">
              由 pi agent 驱动，随 app 打包，不需要另外安装。工具限定为只读（read / grep / find / ls / web）。
            </p>
          )}
          {messages.map((message, index) => (
            <div
              key={index}
              className={`flex max-w-[78%] flex-col gap-1 ${
                message.role === 'user' ? 'self-end items-end' : 'self-start'
              }`}
            >
              <span className="text-[11px] text-muted">{message.role === 'user' ? '我' : 'pi'}</span>
              <pre
                className={`m-0 whitespace-pre-wrap break-words rounded-[10px] border px-3 py-2.5 font-sans text-[13.5px] leading-relaxed ${
                  message.role === 'user'
                    ? 'border-accent/30 bg-accent-soft'
                    : 'border-line bg-surface'
                }`}
              >
                {message.text}
              </pre>
            </div>
          ))}
          {streaming && <p className="text-[13px] text-muted">pi 正在处理…</p>}
          <div ref={bottomRef} />
        </div>

        {error && <p className="px-4 text-[12.5px] text-danger">{error}</p>}

        <div className="flex gap-2 border-t border-line px-4 pb-4 pt-3">
          <textarea
            value={draft}
            className="min-h-[64px] max-h-[180px] flex-1 resize-y rounded-lg border border-line bg-surface px-2.5 py-2 text-[13px]"
            placeholder="问点什么，Enter 发送，Shift+Enter 换行"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                void send()
              }
            }}
          />
          <div className="flex items-end">
            {streaming ? (
              <button className="rounded-md border border-line px-3 py-1.5 text-[13px] text-body hover:bg-surface2" onClick={() => void stop()}>
                停止
              </button>
            ) : (
              <button
                className="rounded-md bg-accent px-3 py-1.5 text-[13px] text-white enabled:hover:brightness-105 disabled:opacity-60"
                onClick={() => void send()}
                disabled={!draft.trim() || !activeId}
              >
                发送
              </button>
            )}
          </div>
        </div>
      </section>
    </div>
  )
}
