import { useCallback, useEffect, useState } from 'react'

import { AgentInfo, ChatPrompt, OpenDir, RestartAgent, SaveChatPrompt, SaveMCP } from '../bindings/bossapp/chatapi'
import type { AgentInfo as AgentInfoModel } from '../bindings/bossapp/internal/chat/models'

export default function Agent() {
  const [info, setInfo] = useState<AgentInfoModel | null>(null)
  const [mcp, setMcp] = useState('')
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const [prompt, setPrompt] = useState('')

  const load = useCallback(async () => {
    const data = await AgentInfo()
    setInfo(data)
    setMcp(data.mcpText ?? '')
  }, [])

  useEffect(() => {
    void load()
    void ChatPrompt().then(setPrompt)
  }, [load])

  const savePrompt = async () => {
    setBusy(true)
    setStatus(null)
    try {
      await SaveChatPrompt(prompt)
      await RestartAgent()
      setStatus({ text: '已保存聊天提示词并重启 agent，下一条消息生效' })
    } catch (err) {
      setStatus({ text: err instanceof Error ? err.message : String(err), error: true })
    } finally {
      setBusy(false)
    }
  }

  const save = async () => {
    setBusy(true)
    setStatus(null)
    try {
      await SaveMCP(mcp)
      await RestartAgent()
      await load()
      setStatus({ text: '已保存并重启 agent 进程，下一条消息生效' })
    } catch (err) {
      setStatus({ text: err instanceof Error ? err.message : String(err), error: true })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-4 overflow-y-auto px-6 pb-8 pt-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="mb-1 text-lg font-semibold">Agent</h2>
          <p className="text-[13px] text-muted">
            聊天由随 app 打包的 pi 驱动，配置与用户自己的 pi 完全隔离，放在下面的目录里。
          </p>
        </div>
      </div>

      {status && <p className={status.error ? 'text-[12.5px] text-danger' : 'text-[12.5px] text-accent'}>{status.text}</p>}

      <section className="flex flex-col gap-2.5 rounded-[10px] border border-line bg-surface p-3.5">
        <div>
          <span className="w-[84px] text-xs text-muted">配置目录</span>
          <code>{info?.agentDir}</code>
          <button className="rounded-md border border-line px-2 py-0.5 text-xs text-body hover:bg-surface2" onClick={() => void OpenDir(info?.agentDir ?? '')}>
            打开
          </button>
        </div>
        <div>
          <span className="w-[84px] text-xs text-muted">Skills 目录</span>
          <code>{info?.skillsDir}</code>
          <button className="rounded-md border border-line px-2 py-0.5 text-xs text-body hover:bg-surface2" onClick={() => void OpenDir(info?.skillsDir ?? '')}>
            打开
          </button>
        </div>
        <div>
          <span className="w-[84px] text-xs text-muted">运行时</span>
          <code>{info?.runtimeDir}</code>
        </div>
      </section>

      <section>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">已装 skills（{info?.skills.length ?? 0}）</h3>
        {info?.skills.length ? (
          <ul className="flex flex-wrap gap-1.5 text-xs text-muted">
            {info.skills.map((skill) => (
              <li key={skill} className="rounded bg-surface2 px-1.5 py-0.5">{skill}</li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] text-muted">
            把 skill 目录（含 SKILL.md）放进上面的 Skills 目录，再点「保存并重启」即可加载。
          </p>
        )}
      </section>

      <section>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">聊天系统提示词</h3>
        <p className="text-[13px] text-muted">
          只作用于「聊天」页，和「打招呼语」的提示词是两套：打招呼语是固定的求职者口吻（120 字、不虚构），
          聊天这里是通用求职助手人设。
        </p>
        <textarea className="w-full min-h-[160px] resize-y font-mono text-xs leading-relaxed" value={prompt} spellCheck={false} onChange={(event) => setPrompt(event.target.value)} />
        <div className="mt-2 flex items-center gap-2.5">
          <button className="rounded-md bg-accent px-3.5 py-1.5 text-[13px] text-white hover:brightness-105" onClick={() => void savePrompt()} disabled={busy}>
            保存并重启 agent
          </button>
        </div>
      </section>

      <section>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">MCP 配置（mcp.json）</h3>
        <p className="text-[13px] text-muted">支持 Claude Desktop / Cursor 的 mcpServers 写法，服务名只允许字母、数字、_、-。</p>
        <textarea className="w-full min-h-[200px] resize-y font-mono text-xs leading-relaxed" value={mcp} spellCheck={false} onChange={(event) => setMcp(event.target.value)} />
        <div className="mt-2 flex items-center gap-2.5">
          <button className="rounded-md bg-accent px-3.5 py-1.5 text-[13px] text-white hover:brightness-105" onClick={() => void save()} disabled={busy}>
            {busy ? '保存中…' : '保存并重启'}
          </button>
          <button className="rounded-md border border-line px-3.5 py-1.5 text-[13px] text-body hover:bg-surface2" onClick={() => void load()}>
            重新读取
          </button>
        </div>
      </section>
    </div>
  )
}
