import { useCallback, useEffect, useState } from 'react'

import { AgentInfo, ChatPrompt, OpenDir, RestartAgent, SaveChatPrompt, SaveMCP } from '../bindings/bossapp/chatapi'
import type { AgentInfo as AgentInfoModel } from '../bindings/bossapp/internal/chat/models'
import { Button, Card, Notice, SectionTitle, TextArea } from './ui'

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

      {status && <Notice kind={status.error ? 'error' : 'ok'}>{status.text}</Notice>}

      <Card className="gap-2.5">
        {[
          { label: '配置目录', value: info?.agentDir, open: true },
          { label: 'Skills 目录', value: info?.skillsDir, open: true },
          { label: '运行时', value: info?.runtimeDir, open: false },
        ].map((row) => (
          <div key={row.label} className="flex items-center gap-2">
            <span className="w-[84px] shrink-0 text-xs text-muted">{row.label}</span>
            <code className="min-w-0 flex-1 truncate text-xs">{row.value}</code>
            {row.open && (
              <Button size="sm" onClick={() => void OpenDir(row.value ?? '')}>
                打开
              </Button>
            )}
          </div>
        ))}
      </Card>

      <section>
        <SectionTitle>已装 skills（{info?.skills.length ?? 0}）</SectionTitle>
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
        <SectionTitle>聊天系统提示词</SectionTitle>
        <p className="text-[13px] text-muted">
          只作用于「聊天」页，和「打招呼语」的提示词是两套：打招呼语是固定的求职者口吻（120 字、不虚构），
          聊天这里是通用求职助手人设。
        </p>
        <TextArea
          className="min-h-[160px] font-mono text-xs leading-relaxed"
          value={prompt}
          spellCheck={false}
          onChange={(event) => setPrompt(event.target.value)}
        />
        <div className="mt-2 flex items-center gap-2.5">
          <Button variant="primary" onClick={() => void savePrompt()} disabled={busy}>
            保存并重启 agent
          </Button>
        </div>
      </section>

      <section>
        <SectionTitle>MCP 配置（mcp.json）</SectionTitle>
        <p className="text-[13px] text-muted">支持 Claude Desktop / Cursor 的 mcpServers 写法，服务名只允许字母、数字、_、-。</p>
        <TextArea
          className="min-h-[200px] font-mono text-xs leading-relaxed"
          value={mcp}
          spellCheck={false}
          onChange={(event) => setMcp(event.target.value)}
        />
        <div className="mt-2 flex items-center gap-2.5">
          <Button variant="primary" onClick={() => void save()} disabled={busy}>
            {busy ? '保存中…' : '保存并重启'}
          </Button>
          <Button onClick={() => void load()}>重新读取</Button>
        </div>
      </section>
    </div>
  )
}
