import { useEffect, useState, type ReactNode } from 'react'

import { APIToken } from '../bindings/jobdesk/dataservice'

import { Window } from '@wailsio/runtime'

import Agent from './Agent'
import Appearance from './Appearance'
import FilterSettings from './FilterSettings'
import GreetSettings from './GreetSettings'
import Models from './Models'
import UpdateCard from './UpdateCard'
import { cn } from './ui'
import { SidebarFrame } from './SidebarFrame'
import { IconBot, IconCpu, IconFilter, IconPlug, IconPalette, IconRefresh, IconSparkles } from './ui/icons'

export type SettingsSection = 'appearance' | 'greet' | 'filter' | 'providers' | 'agent' | 'connection' | 'update'

interface NavItem {
  key: SettingsSection
  label: string
  icon: ReactNode
}

const NAV_GROUPS: { title: string; items: NavItem[] }[] = [
  {
    title: '偏好',
    items: [
      { key: 'appearance', label: '外观', icon: <IconPalette size={15} /> },
      { key: 'greet', label: '打招呼语', icon: <IconSparkles size={15} /> },
      { key: 'filter', label: '列表排雷', icon: <IconFilter size={15} /> },
      { key: 'providers', label: '模型提供商', icon: <IconCpu size={15} /> },
      { key: 'agent', label: 'Agent', icon: <IconBot size={15} /> },
    ],
  },
  {
    title: '系统',
    items: [
      { key: 'connection', label: '连接与扩展', icon: <IconPlug size={15} /> },
      { key: 'update', label: '版本与更新', icon: <IconRefresh size={15} /> },
    ],
  },
]

function ConnectionSettings() {
  const [token, setToken] = useState('')
  const [copied, setCopied] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    APIToken()
      .then((value) => {
        if (!cancelled) setToken(value ?? '')
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(token)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      setFailed(true)
    }
  }

  return (
    <section className="flex flex-col gap-3">
      <div>
        <h2 className="text-[15px] font-semibold text-body">扩展连接令牌</h2>
        <p className="mt-1 text-[12.5px] leading-relaxed text-muted">
          浏览器扩展凭这枚令牌调用本机接口；没有它，任意本机进程也能读你的简历。打开扩展的「设置 →
          本机桌面端连接」，把令牌粘贴到「连接令牌」并保存。
        </p>
      </div>
      {failed && !token ? (
        <p className="text-[13px] text-danger">读取令牌失败，请重启桌面端后重试。</p>
      ) : (
        <div className="flex items-center gap-2">
          <input
            value={token}
            readOnly
            aria-label="扩展连接令牌"
            className="ui-field-input min-w-0 flex-1 font-mono text-[12px]"
            placeholder="正在读取…"
          />
          <button
            type="button"
            onClick={() => void copy()}
            disabled={!token}
            className="shrink-0 rounded-lg bg-surface2 px-3 py-1.5 text-[12.5px] text-body transition-colors hover:bg-chrome-hover disabled:opacity-50"
          >
            {copied ? '已复制' : '复制'}
          </button>
        </div>
      )}
      <p className="text-[12px] leading-relaxed text-muted">
        令牌保存在桌面端配置目录的 api-token 文件里（仅当前用户可读）。泄露后删除该文件并重启桌面端即可轮换。
      </p>
    </section>
  )
}

export default function Settings({
  section,
  onSectionChange,
}: {
  section: SettingsSection
  onSectionChange: (section: SettingsSection) => void
}) {
  // 子页 visited 后保活：切分类不卸载（未保存的 API Key/提示词/规则草稿不消失）
  const [visited, setVisited] = useState<ReadonlySet<SettingsSection>>(() => new Set([section]))
  useEffect(() => {
    setVisited((prev) => {
      if (prev.has(section)) return prev
      const next = new Set(prev)
      next.add(section)
      return next
    })
  }, [section])

  const renderSection = (key: SettingsSection) => {
    switch (key) {
      case 'appearance':
        return <Appearance />
      case 'greet':
        return <GreetSettings />
      case 'filter':
        return <FilterSettings />
      case 'providers':
        return <Models />
      case 'agent':
        return <Agent />
      case 'connection':
        return <ConnectionSettings />
      case 'update':
        return <UpdateCard />
    }
  }

  return (
    <div className="flex min-h-0 flex-1">
      {/* 二级设置导航：与图标栏同处一张卡片，顶部 44px 让位交通灯；宽度可拖拽 */}
      <SidebarFrame ariaLabel="设置分类">
        <div className="h-[44px] shrink-0 [--wails-draggable:drag]" />

        <div
          className="flex h-9 shrink-0 items-center px-3 [--wails-draggable:drag]"
          onDoubleClick={() => void Window.ToggleMaximise()}
        >
          <h1 className="text-[14px] font-semibold text-body">设置</h1>
        </div>

        <nav className="flex flex-1 flex-col gap-5 overflow-y-auto px-2 py-2" aria-label="设置分类">
          {NAV_GROUPS.map((group) => (
            <div key={group.title} className="flex flex-col gap-0.5">
              <span className="px-2.5 pb-1 text-[11.5px] font-medium text-muted">{group.title}</span>
              {group.items.map((item) => {
                const active = section === item.key
                return (
                  <button
                    key={item.key}
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    onClick={() => onSectionChange(item.key)}
                    className={cn(
                      'flex h-9 items-center gap-2.5 rounded-xl px-2.5 text-left text-[13.5px] transition-all duration-150',
                      active
                        ? 'bg-accent-soft/80 font-medium text-body'
                        : 'text-muted hover:bg-chrome-subtle hover:text-body',
                    )}
                  >
                    <span className={cn('shrink-0', active ? 'text-accent' : 'text-muted')}>{item.icon}</span>
                    <span className="truncate">{item.label}</span>
                  </button>
                )
              })}
            </div>
          ))}
        </nav>
      </SidebarFrame>

      {/* 右侧居中单栏悬浮内容区 */}
      <div className="ui-pane my-1.5 mr-1.5 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[10px]">
        <div className="h-[24px] shrink-0 [--wails-draggable:drag]" />
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="flex w-full flex-col gap-6 px-9 pb-14 pt-3">
            {[...visited].map((key) => (
              <div key={key} className={key === section ? '' : 'hidden'}>
                {renderSection(key)}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
