import type { ReactNode } from 'react'

import { NavRail } from './NavRail'
import { ResizableSidebar } from './ui/ResizableSidebar'

/**
 * 左侧面板：图标栏 + 当前页的二级侧栏，共用一张卡片；宽度可拖拽。
 * 存储键按 ariaLabel 分开：Chat 与 ResumePage 常驻挂载时共用同一键会互相打架，
 * 窗口 resize 时隐藏实例的 clamp 落盘顺序还会决定最终宽度。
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
    <ResizableSidebar storageKey={`panel:${ariaLabel ?? 'default'}`} ariaLabel={ariaLabel} className={className} rail={<NavRail />}>
      {children}
    </ResizableSidebar>
  )
}
