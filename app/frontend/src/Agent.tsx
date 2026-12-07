import { useCallback, useEffect, useState } from 'react'

import { AgentInfo, ChatPrompt, OpenDir, RestartAgent, SaveChatPrompt, SaveMCP } from '../bindings/jobdesk/chatapi'
import type { AgentInfo as AgentInfoModel } from '../bindings/jobdesk/internal/chat/models'
import { Badge, Button, Notice, PageHeader, SettingGroup, SettingRow, TextArea } from './ui'
import { IconFolderOpen, IconRefresh } from './ui/icons'

export default function Agent() {
  const [info, setInfo] = useState<AgentInfoModel | null>(null)
  const [mcp, setMcp] = useState('')
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const [prompt, setPrompt] = useState('')

  const load = useCallback(async () => {
    try {
      const data = await AgentInfo()
      setInfo(data)
      setMcp(data.mcpText ?? '')
    } catch (err) {
      setStatus({ text: `读取 Agent 信息失败：${err instanceof Error ? err.message : String(err)}`, error: true })
    }
  }, [])

  const openDir = async (dir?: string) => {
    if (!dir) return
    try {
      await OpenDir(dir)
    } catch (err) {
      setStatus({ text: `打开目录失败：${err instanceof Error ? err.message : String(err)}`, error: true })
    }
  }

  useEffect(() => {
    void load().catch(() => {})
    void ChatPrompt()
      .then(setPrompt)
      .catch(() => {})
  }, [load])

  const savePrompt = async () => {
    setBusy(true)
    setStatus(null)
    try {
      await SaveChatPrompt(prompt)
      await RestartAgent()
      setStatus({ text: '已保存，下一条消息生效。' })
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
      setStatus({ text: '已保存，下一条消息生效。' })
    } catch (err) {
      setStatus({ text: err instanceof Error ? err.message : String(err), error: true })
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <PageHeader title="Agent" />

      {status && <Notice kind={status.error ? 'error' : 'ok'}>{status.text}</Notice>}

      <SettingGroup title="运行环境目录">
        {[
          { label: '配置目录', value: info?.agentDir, open: true },
          { label: 'Skills 目录', value: info?.skillsDir, open: true },
          { label: '运行时', value: info?.runtimeDir, open: false },
        ].map((row) => (
          <SettingRow
            key={row.label}
            title={row.label}
            description={<code className="break-all font-mono text-[12px] text-muted">{row.value || '—'}</code>}
            control={
              row.open ? (
                <Button size="sm" disabled={!row.value} onClick={() => void openDir(row.value)}>
                  <IconFolderOpen size={13} />
                  打开目录
                </Button>
              ) : null
            }
          />
        ))}
      </SettingGroup>

      <SettingGroup title={`已安装 Skills（${info?.skills?.length ?? 0}）`}>
        <div className="px-4 py-3.5">
          {info?.skills?.length ? (
            <ul className="flex flex-wrap gap-1.5">
              {(info.skills ?? []).map((skill) => (
                <li key={skill}>
                  <Badge tone="neutral" className="rounded-md px-2.5 py-1 font-mono text-[12px]">
                    {skill}
                  </Badge>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[13px] leading-relaxed text-muted">
              把技能文件夹放进上方的 Skills 目录，保存后即可使用。
            </p>
          )}
        </div>
      </SettingGroup>

      <SettingGroup
        title="聊天系统提示词"
        description="只影响桌面端的聊天，不影响扩展里的打招呼语。"
      >
        <div className="flex flex-col gap-3 p-4">
          <TextArea
            aria-label="聊天系统提示词"
            className="min-h-[160px] bg-canvas font-mono text-[13px] leading-relaxed shadow-[var(--shadow-xs)]"
            value={prompt}
            spellCheck={false}
            onChange={(event) => setPrompt(event.target.value)}
          />
          <div className="flex items-center justify-end">
            <Button variant="primary" onClick={() => void savePrompt()} disabled={busy}>
              保存并重启 Agent
            </Button>
          </div>
        </div>
      </SettingGroup>

      <SettingGroup
        title="MCP 服务配置（mcp.json）"
        description="服务名仅允许字母、数字、下划线和连字符。内置的 jobdesk 服务由应用自动维护（本二进制 --agent-mcp），提供简历模板设计工具；保存后会自动合并回来。"
      >
        <div className="flex flex-col gap-3 p-4">
          <TextArea
            aria-label="MCP 服务配置"
            className="min-h-[200px] bg-canvas font-mono text-[13px] leading-relaxed shadow-[var(--shadow-xs)]"
            value={mcp}
            spellCheck={false}
            onChange={(event) => setMcp(event.target.value)}
          />
          <div className="flex items-center justify-end gap-2">
            <Button onClick={() => void load()} disabled={busy}>
              <IconRefresh size={14} />
              重新读取
            </Button>
            <Button variant="primary" onClick={() => void save()} disabled={busy}>
              {busy ? '保存中…' : '保存并重启'}
            </Button>
          </div>
        </div>
      </SettingGroup>
    </>
  )
}
