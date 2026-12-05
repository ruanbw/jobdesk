import { useEffect, useState, type ReactNode } from 'react'

import { Version } from '../bindings/bossapp/updateapi'
import Agent from './Agent'
import Appearance from './Appearance'
import Connect from './Connect'
import Models from './Models'
import UpdateCard from './UpdateCard'
import { cn } from './ui'
import { BrandMark, IconBot, IconCpu, IconPalette, IconPlug, IconRefresh } from './ui/icons'

type Section = 'appearance' | 'providers' | 'agent' | 'connect' | 'update'

interface NavItem {
  key: Section
  label: string
  icon: ReactNode
}

const NAV_GROUPS: { title: string; items: NavItem[] }[] = [
  {
    title: '偏好',
    items: [
      { key: 'appearance', label: '外观', icon: <IconPalette size={16} /> },
      { key: 'providers', label: '模型提供商', icon: <IconCpu size={16} /> },
      { key: 'agent', label: 'Agent', icon: <IconBot size={16} /> },
    ],
  },
  {
    title: '系统',
    items: [
      { key: 'connect', label: '连接与数据', icon: <IconPlug size={16} /> },
      { key: 'update', label: '版本与更新', icon: <IconRefresh size={16} /> },
    ],
  },
]

export default function Settings({ connection }: { connection: Record<string, string | undefined> }) {
  const [section, setSection] = useState<Section>('appearance')
  const [version, setVersion] = useState('')

  useEffect(() => {
    void Version()
      .then(setVersion)
      .catch(() => {})
  }, [])

  return (
    <div className="flex min-h-0 flex-1 bg-canvas">
      {/* 二级设置导航栏 */}
      <aside className="flex w-[216px] shrink-0 flex-col border-r border-line bg-surface/50">
        <div className="flex h-[44px] shrink-0 items-center border-b border-line px-4 [-webkit-app-region:drag]">
          <h1 className="text-[14px] font-semibold text-body">设置</h1>
        </div>

        <nav className="flex flex-1 flex-col gap-5 overflow-y-auto px-2.5 py-3.5" aria-label="设置分类">
          {NAV_GROUPS.map((group) => (
            <div key={group.title} className="flex flex-col gap-1">
              <span className="px-2.5 pb-1 text-[12px] font-medium text-muted">{group.title}</span>
              {group.items.map((item) => {
                const active = section === item.key
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => setSection(item.key)}
                    className={cn(
                      'flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-left text-[14px] transition-colors duration-150',
                      active
                        ? 'bg-surface2 font-medium text-body'
                        : 'text-muted hover:bg-surface2/60 hover:text-body',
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

        <div className="flex items-center gap-2.5 border-t border-line px-4 py-3 text-[12px] text-muted">
          <BrandMark size={20} className="shrink-0" />
          <span className="font-medium text-body2">boss</span>
          {version && <span className="ml-auto font-mono tabular-nums">v{version}</span>}
        </div>
      </aside>

      {/* 右侧居中单栏设置内容区 */}
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="h-[44px] shrink-0 border-b border-line bg-canvas [-webkit-app-region:drag]" />
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-[680px] flex-col gap-6 px-8 pb-12 pt-6">
            {section === 'appearance' && <Appearance />}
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
