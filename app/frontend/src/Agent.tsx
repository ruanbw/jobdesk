import { useCallback, useEffect, useState } from 'react'

import { AgentInfo, OpenDir, RestartAgent, SaveMCP } from '../bindings/bossapp/chatapi'
import type { AgentInfo as AgentInfoModel } from '../bindings/bossapp/internal/chat/models'

export default function Agent() {
  const [info, setInfo] = useState<AgentInfoModel | null>(null)
  const [mcp, setMcp] = useState('')
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const data = await AgentInfo()
    setInfo(data)
    setMcp(data.mcpText ?? '')
  }, [])

  useEffect(() => {
    void load()
  }, [load])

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
    <div className="agent">
      <div className="agent__head">
        <div>
          <h2>Agent</h2>
          <p className="hint">
            聊天由随 app 打包的 pi 驱动，配置与用户自己的 pi 完全隔离，放在下面的目录里。
          </p>
        </div>
      </div>

      {status && <p className={status.error ? 'notice' : 'ok'}>{status.text}</p>}

      <section className="agent__paths">
        <div>
          <span className="agent__label">配置目录</span>
          <code>{info?.agentDir}</code>
          <button className="ghost small" onClick={() => void OpenDir(info?.agentDir ?? '')}>
            打开
          </button>
        </div>
        <div>
          <span className="agent__label">Skills 目录</span>
          <code>{info?.skillsDir}</code>
          <button className="ghost small" onClick={() => void OpenDir(info?.skillsDir ?? '')}>
            打开
          </button>
        </div>
        <div>
          <span className="agent__label">运行时</span>
          <code>{info?.runtimeDir}</code>
        </div>
      </section>

      <section>
        <h3>已装 skills（{info?.skills.length ?? 0}）</h3>
        {info?.skills.length ? (
          <ul className="chips">
            {info.skills.map((skill) => (
              <li key={skill}>{skill}</li>
            ))}
          </ul>
        ) : (
          <p className="hint">
            把 skill 目录（含 SKILL.md）放进上面的 Skills 目录，再点「保存并重启」即可加载。
          </p>
        )}
      </section>

      <section className="agent__mcp">
        <h3>MCP 配置（mcp.json）</h3>
        <p className="hint">支持 Claude Desktop / Cursor 的 mcpServers 写法，服务名只允许字母、数字、_、-。</p>
        <textarea value={mcp} spellCheck={false} onChange={(event) => setMcp(event.target.value)} />
        <div className="actions">
          <button className="primary" onClick={() => void save()} disabled={busy}>
            {busy ? '保存中…' : '保存并重启'}
          </button>
          <button className="ghost" onClick={() => void load()}>
            重新读取
          </button>
        </div>
      </section>
    </div>
  )
}
