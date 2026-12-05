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
    <div className="chat">
      <aside className="chat__list">
        <div className="chat__listhead">
          <span>会话</span>
          <button className="ghost small" onClick={() => void create()}>
            + 新建
          </button>
        </div>
        <ul>
          {conversations.length === 0 && <li className="hint">还没有会话</li>}
          {conversations.map((conversation) => (
            <li key={conversation.id}>
              <button
                className={conversation.id === activeId ? 'row active' : 'row'}
                onClick={() => setActiveId(conversation.id)}
              >
                <span className="row__title">{conversation.title || '新会话'}</span>
                <span className="row__meta">{conversation.model || '未选模型'}</span>
              </button>
              <button className="row__delete" title="删除会话" onClick={() => void remove(conversation.id)}>
                ×
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <section className="chat__main">
        <div className="chat__toolbar">
          <label>
            模型
            <select
              value={modelKey}
              onChange={(event) => void changeModel(event.target.value)}
              disabled={!activeId || streaming}
            >
              {!models.length && <option value="">（无可选模型）</option>}
              {models.map((model) => {
                const key = `${model.provider}/${model.id}`
                return (
                  <option key={key} value={key}>
                    {key}
                  </option>
                )
              })}
            </select>
          </label>
          <label>
            推理
            <select
              value={thinking}
              onChange={(event) => void changeThinking(event.target.value)}
              disabled={!activeId || streaming || levels.length <= 1}
            >
              {(levels.length ? levels : ['off']).map((level) => (
                <option key={level} value={level}>
                  {level}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="chat__messages">
          {messages.length === 0 && !streaming && (
            <p className="hint">
              由 pi agent 驱动，随 app 打包，不需要另外安装。工具限定为只读（read / grep / find / ls / web）。
            </p>
          )}
          {messages.map((message, index) => (
            <div key={index} className={`bubble bubble--${message.role}`}>
              <span className="bubble__role">{message.role === 'user' ? '我' : 'pi'}</span>
              <pre className="bubble__text">{message.text}</pre>
            </div>
          ))}
          {streaming && <p className="hint">pi 正在处理…</p>}
          <div ref={bottomRef} />
        </div>

        {error && <p className="notice">{error}</p>}

        <div className="chat__composer">
          <textarea
            value={draft}
            placeholder="问点什么，Enter 发送，Shift+Enter 换行"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                void send()
              }
            }}
          />
          <div className="chat__actions">
            {streaming ? (
              <button className="ghost" onClick={() => void stop()}>
                停止
              </button>
            ) : (
              <button className="primary" onClick={() => void send()} disabled={!draft.trim() || !activeId}>
                发送
              </button>
            )}
          </div>
        </div>
      </section>
    </div>
  )
}
