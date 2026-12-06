import { useEffect, useRef, useState } from 'react'

import { Button, PageHeader, SettingGroup, SettingRow } from './ui'
import { IconCheck, IconCopy } from './ui/icons'

interface Props {
  connection: Record<string, string | undefined>
}

export default function Connect({ connection }: Props) {
  const [copiedKey, setCopiedKey] = useState('')
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => () => clearTimeout(timerRef.current), [])

  const copy = async (key: string, value?: string) => {
    if (!value) return
    try {
      await navigator.clipboard.writeText(value)
      setCopiedKey(key)
      clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => setCopiedKey((prev) => (prev === key ? '' : prev)), 1600)
    } catch {
      // ignore clipboard errors
    }
  }

  return (
    <>
      <PageHeader
        title="连接与数据"
        description="浏览器扩展默认连接本机 7382 端口同步岗位与简历，所有数据均保存在本地。"
      />

      <SettingGroup title="本机服务与数据库">
        <SettingRow
          title="接口地址"
          description={<code className="font-mono text-[13px] text-body2">{connection.baseUrl || 'http://127.0.0.1:7382'}</code>}
          control={
            <Button size="sm" onClick={() => void copy('baseUrl', connection.baseUrl || 'http://127.0.0.1:7382')}>
              {copiedKey === 'baseUrl' ? <IconCheck size={13} className="text-success" /> : <IconCopy size={13} />}
              {copiedKey === 'baseUrl' ? '已复制' : '复制'}
            </Button>
          }
        />
        <SettingRow
          title="SQLite 数据库"
          description={<code className="break-all font-mono text-[12px] text-muted">{connection.dbPath || '—'}</code>}
          control={
            connection.dbPath ? (
              <Button size="sm" onClick={() => void copy('dbPath', connection.dbPath)}>
                {copiedKey === 'dbPath' ? <IconCheck size={13} className="text-success" /> : <IconCopy size={13} />}
                {copiedKey === 'dbPath' ? '已复制' : '复制'}
              </Button>
            ) : null
          }
        />
      </SettingGroup>

      <SettingGroup title="本地配置目录">
        <SettingRow
          title="应用配置"
          description="提供商与偏好设置文件（providers.json / settings.json）"
          control={<code className="font-mono text-[12px] text-muted">~/.jobdesk</code>}
        />
        <SettingRow
          title="Agent 配置"
          description="pi 运行配置、MCP 服务与已装 Skills"
          control={<code className="font-mono text-[12px] text-muted">~/.jobdesk/.pi</code>}
        />
        <SettingRow
          title="会话记录"
          description="聊天会话与历史消息目录"
          control={<code className="font-mono text-[12px] text-muted">~/.jobdesk/conversations</code>}
        />
      </SettingGroup>
    </>
  )
}
