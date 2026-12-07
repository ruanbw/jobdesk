import { createContext, useContext, type ReactNode } from 'react'

import { cn } from './ui'
import { BrandMark, IconChat, IconJobs, IconResume, IconSettings } from './ui/icons'

export type Tab = 'chat' | 'jobs' | 'resume' | 'settings'

interface NavRailValue {
  tab: Tab
  onTab: (tab: Tab) => void
  jobCount: number
}

/** 由 App 提供：图标栏渲染在左侧面板卡片内部，不再单独占一列 */
export const NavRailContext = createContext<NavRailValue | null>(null)

interface RailItem {
  key: Tab
  label: string
  shortcut: string
  icon: ReactNode
}

const PRIMARY_TABS: RailItem[] = [
  { key: 'chat', label: '聊天', shortcut: '⌘1', icon: <IconChat size={19} /> },
  { key: 'jobs', label: '岗位', shortcut: '⌘2', icon: <IconJobs size={19} /> },
  { key: 'resume', label: '简历', shortcut: '⌘3', icon: <IconResume size={19} /> },
]

const SETTINGS_TAB: RailItem = {
  key: 'settings',
  label: '设置',
  shortcut: '⌘,',
  icon: <IconSettings size={19} />,
}

function RailButton({
  item,
  active,
  badge,
  onClick,
}: {
  item: RailItem
  active: boolean
  badge?: number
  onClick: () => void
}) {
  return (
    <div className="group/rail relative flex items-center justify-center [--wails-draggable:no-drag]">
      <button
        type="button"
        aria-label={item.label}
        aria-current={active ? 'page' : undefined}
        onClick={onClick}
        className={cn(
          'relative flex h-9 w-9 items-center justify-center rounded-xl transition-all duration-150 active:scale-[0.95]',
          active
            ? 'bg-accent-soft text-accent'
            : 'text-muted hover:bg-chrome-subtle hover:text-body',
        )}
      >
        {item.icon}
        {typeof badge === 'number' && badge > 0 && (
          <span
            aria-hidden="true"
            className={cn(
              'absolute -right-1 -top-1 flex h-[16px] min-w-[16px] items-center justify-center rounded-full px-1 text-[10px] font-semibold leading-none tabular-nums ring-2 ring-canvas',
              active ? 'bg-accent text-accent-fg' : 'bg-surface-hover text-body2',
            )}
          >
            {badge > 99 ? '99+' : badge}
          </span>
        )}
      </button>

      {/* Hover / Keyboard Focus 提示气泡（鼠标点击后不残留） */}
      <div
        role="tooltip"
        className="pointer-events-none absolute left-[calc(100%+10px)] top-1/2 z-50 flex -translate-y-1/2 translate-x-[-4px] items-center gap-2 whitespace-nowrap rounded-lg bg-tooltip-bg px-2.5 py-1.5 text-[12.5px] font-medium text-tooltip-fg opacity-0 shadow-[var(--shadow-md)] transition-all duration-150 group-hover/rail:translate-x-0 group-hover/rail:opacity-100 group-hover/rail:delay-150 group-has-[:focus-visible]/rail:translate-x-0 group-has-[:focus-visible]/rail:opacity-100"
      >
        <span
          aria-hidden="true"
          className="absolute -left-1 top-1/2 h-2 w-2 -translate-y-1/2 rotate-45 bg-tooltip-bg"
        />
        <span>{item.label}</span>
        <span className="font-mono text-[11px] opacity-65">{item.shortcut}</span>
      </div>
    </div>
  )
}

/**
 * 最左侧图标栏：品牌标 + 主导航 + 设置，渲染在左侧面板卡片的第一列。
 * 顶部 44px 让位 macOS 交通灯（卡片自身有 8px 外边距，合计 52px）。
 */
export function NavRail() {
  const nav = useContext(NavRailContext)
  if (!nav) return null

  const { tab, onTab, jobCount } = nav

  return (
    <div className="flex w-[58px] shrink-0 select-none flex-col items-center pb-3">
      {/* macOS 交通灯安全区 + 窗口拖拽区 */}
      <div className="h-[44px] w-full shrink-0 [--wails-draggable:drag]" />

      {/* 品牌图标：与侧栏标题行对齐，位于聊天按钮上方 */}
      <div className="mb-3 flex h-9 w-9 shrink-0 items-center justify-center [--wails-draggable:drag]">
        <BrandMark size={28} className="drop-shadow-[0_2px_6px_rgba(13,148,136,0.16)]" />
      </div>

      <nav className="flex flex-col items-center gap-1.5" aria-label="主导航">
        {PRIMARY_TABS.map((item) => (
          <RailButton
            key={item.key}
            item={item}
            active={tab === item.key}
            badge={item.key === 'jobs' ? jobCount : undefined}
            onClick={() => onTab(item.key)}
          />
        ))}
      </nav>

      {/* 中间空白区域可拖拽窗口 */}
      <div className="w-full flex-1 [--wails-draggable:drag]" />

      {/* 底部对齐：设置 */}
      <div className="flex flex-col items-center pt-2">
        <RailButton item={SETTINGS_TAB} active={tab === 'settings'} onClick={() => onTab('settings')} />
      </div>
    </div>
  )
}

/** 独立图标栏卡片：看板视图这类没有二级侧栏的页面用 */
export function NavRailCard() {
  return (
    <div className="ui-pane my-1.5 ml-1.5 flex shrink-0 flex-col overflow-hidden rounded-[10px]">
      <NavRail />
    </div>
  )
}
