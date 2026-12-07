import type { ReactNode } from 'react'

import { NavRail } from './NavRail'
import { ResizableSidebar } from './ui/ResizableSidebar'

/**
 * 左侧面板：图标栏 + 当前页的二级侧栏，共用一张卡片；宽度可拖拽并跨页面共用。
 */
export function SidebarFrame({
  ariaLabel,
  className,
  children,
}: {
  ariaLabel?: string
  className?: string
  children: ReactNode
}) {
  return (
    <ResizableSidebar storageKey="panel" ariaLabel={ariaLabel} className={className} rail={<NavRail />}>
      {children}
    </ResizableSidebar>
  )
}
