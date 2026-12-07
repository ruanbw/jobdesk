import type { ReactNode } from 'react'

import { Window } from '@wailsio/runtime'

import Agent from './Agent'
import Appearance from './Appearance'
import Connect from './Connect'
import FilterSettings from './FilterSettings'
import GreetSettings from './GreetSettings'
import Models from './Models'
import UpdateCard from './UpdateCard'
import { cn } from './ui'
import { SidebarFrame } from './SidebarFrame'
import { IconBot, IconCpu, IconFilter, IconPalette, IconPlug, IconRefresh, IconSparkles } from './ui/icons'

export type SettingsSection = 'appearance' | 'greet' | 'filter' | 'providers' | 'agent' | 'connect' | 'update'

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
      { key: 'connect', label: '连接与数据', icon: <IconPlug size={15} /> },
      { key: 'update', label: '版本与更新', icon: <IconRefresh size={15} /> },
    ],
  },
]

export default function Settings({
  connection,
  section,
  onSectionChange,
}: {
  connection: Record<string, string | undefined>
  section: SettingsSection
  onSectionChange: (section: SettingsSection) => void
}) {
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
            {section === 'appearance' && <Appearance />}
            {section === 'greet' && <GreetSettings />}
            {section === 'filter' && <FilterSettings />}
            {section === 'providers' && <Models />}
            {section === 'agent' && <Agent />}
            {section === 'connect' && <Connect connection={connection} />}
            {section === 'update' && <UpdateCard />}
          </div>
        </div>
      </div>
    </div>
  )
}
