import { useCallback, useEffect, useState } from 'react'

import {
  AgentInfo,
  ChatPrompt,
  OpenDir,
  RestartAgent,
  SaveChatPrompt,
  SaveMCP,
  SetMCPEnabled,
  SetSkillEnabled,
} from '../bindings/jobdesk/chatapi'
import type { AgentInfo as AgentInfoModel, MCPServerInfo } from '../bindings/jobdesk/internal/chat/models'
import { Badge, Button, Notice, PageHeader, SettingGroup, SettingRow, Switch, TextArea } from './ui'
import { IconChevronDown, IconFolderOpen, IconRefresh } from './ui/icons'

const MCP_KIND_LABEL: Record<string, string> = {
  builtin: '内置',
  local: '本地',
  remote: '远程',
}

export default function Agent() {
  const [info, setInfo] = useState<AgentInfoModel | null>(null)
  const [mcp, setMcp] = useState('')
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState('')
  const [prompt, setPrompt] = useState('')
  const [advanced, setAdvanced] = useState(false)

  // includeText=false 时只刷新列表信息、不动 mcp.json 文本域草稿：
  // 拨技能/MCP 开关后调 load() 曾无条件用磁盘文本覆盖未保存的编辑
  const load = useCallback(async (includeText = true) => {
    try {
      const data = await AgentInfo()
      setInfo(data)
      if (includeText) setMcp(data.mcpText ?? '')
    } catch (err) {
      setStatus({ text: `读取 Agent 信息失败：${err instanceof Error ? err.message : String(err)}`, error: true })
    }
  }, [])

  useEffect(() => {
    void load().catch(() => {})
    void ChatPrompt()
      .then(setPrompt)
      .catch(() => {})
  }, [load])

  const openSkillsDir = async () => {
    if (!info?.skillsDir) return
    try {
      await OpenDir(info.skillsDir)
    } catch (err) {
      setStatus({ text: `打开技能目录失败：${err instanceof Error ? err.message : String(err)}`, error: true })
    }
  }

  const toggleSkill = async (name: string, enabled: boolean) => {
    setPending(name)
    setStatus(null)
    try {
      await SetSkillEnabled(name, enabled)
      await load(false)
      setStatus({ text: `已${enabled ? '启用' : '停用'}「${name}」，新开的对话生效。` })
    } catch (err) {
      setStatus({ text: err instanceof Error ? err.message : String(err), error: true })
    } finally {
      setPending('')
    }
  }

  const toggleServer = async (server: MCPServerInfo, enabled: boolean) => {
    setPending(server.name)
    setStatus(null)
    try {
      await SetMCPEnabled(server.name, enabled)
      await load(false)
      setStatus({ text: `已${enabled ? '启用' : '停用'}「${server.name}」，新开的对话生效。` })
    } catch (err) {
      setStatus({ text: err instanceof Error ? err.message : String(err), error: true })
    } finally {
      setPending('')
    }
  }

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

  const saveMCP = async () => {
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

  const skills = info?.skills ?? []
  const servers = info?.mcpServers ?? []

  return (
    <>
      <PageHeader title="Agent" description="Agent 的能力由技能与 MCP 服务提供，改动对新开的对话生效。" />

      {status && <Notice kind={status.error ? 'error' : 'ok'}>{status.text}</Notice>}

      <SettingGroup
        title={`技能（${skills.length}）`}
        description="技能是一份按需加载的专项指导，只在相关任务里读取，不占常驻上下文。"
      >
        {skills.length ? (
          skills.map((skill) => (
            <SettingRow
              key={skill.name}
              title={<span className="font-mono text-[13.5px]">{skill.name}</span>}
              description={skill.description || '这个技能没有写描述。'}
              control={
                <Switch
                  checked={skill.enabled}
                  disabled={pending === skill.name}
                  label={`${skill.enabled ? '停用' : '启用'} ${skill.name}`}
                  onChange={(next) => void toggleSkill(skill.name, next)}
                />
              }
            />
          ))
        ) : (
          <SettingRow
            title="还没有技能"
            description="把技能文件夹（含 SKILL.md）放进技能目录，回来刷新即可看到。"
            control={
              <Button size="sm" disabled={!info?.skillsDir} onClick={() => void openSkillsDir()}>
                <IconFolderOpen size={13} />
                打开技能目录
              </Button>
            }
          />
        )}
        {skills.length > 0 && (
          <SettingRow
            title="添加技能"
            description="把技能文件夹放进技能目录，回来刷新即可看到。"
            control={
              <Button size="sm" disabled={!info?.skillsDir} onClick={() => void openSkillsDir()}>
                <IconFolderOpen size={13} />
                打开技能目录
              </Button>
            }
          />
        )}
      </SettingGroup>

      <SettingGroup
        title={`MCP 服务（${servers.length}）`}
        description="MCP 服务把外部工具接给 Agent。列表只是配置的只读摘要，改动写入 mcp.json。"
      >
        {servers.length ? (
          servers.map((server) => (
            <SettingRow
              key={server.name}
              title={
                <span className="flex items-center gap-2">
                  <span className="font-mono text-[13.5px]">{server.name}</span>
                  <Badge tone="neutral" className="rounded-md px-1.5 py-0.5 text-[11px]">
                    {MCP_KIND_LABEL[server.kind] ?? server.kind}
                  </Badge>
                </span>
              }
              description={
                <span className="block max-w-[52ch] truncate font-mono text-[12px] text-muted" title={server.target}>
                  {server.target || '—'}
                </span>
              }
              control={
                <Switch
                  checked={server.enabled}
                  disabled={server.builtin || pending === server.name}
                  label={`${server.enabled ? '停用' : '启用'} ${server.name}`}
                  onChange={(next) => void toggleServer(server, next)}
                />
              }
            />
          ))
        ) : (
          <SettingRow title="还没有 MCP 服务" description="在下方的高级配置里添加，保存后回到这里查看。" control={null} />
        )}
      </SettingGroup>

      <SettingGroup title="聊天系统提示词" description="只影响桌面端的聊天，不影响扩展里的打招呼语。">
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

      <SettingGroup>
        <button
          type="button"
          onClick={() => setAdvanced((prev) => !prev)}
          aria-expanded={advanced}
          className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left"
        >
          <span className="flex flex-col gap-0.5">
            <span className="text-[14px] font-medium text-body">高级：mcp.json 原始配置</span>
            <span className="text-[13px] leading-snug text-muted">
              服务名仅允许字母、数字、下划线和连字符。内置 jobdesk 服务由应用自动维护，保存后会合并回来。
            </span>
          </span>
          <span className={advanced ? 'text-muted transition-transform' : 'rotate-180 text-muted transition-transform'}>
            <IconChevronDown size={14} />
          </span>
        </button>
        {advanced && (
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
              <Button variant="primary" onClick={() => void saveMCP()} disabled={busy}>
                {busy ? '保存中…' : '保存并重启'}
              </Button>
            </div>
          </div>
        )}
      </SettingGroup>
    </>
  )
}
