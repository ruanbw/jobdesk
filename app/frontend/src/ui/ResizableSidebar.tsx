import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'

import { cn } from './index'

// v2：宽度规则改过一次（旧值是 750 一套），旧记忆当作废，避免首启被旧宽度顶到上限
const STORAGE_PREFIX = 'jobdesk.sidebar.width.v3.'

const KEYBOARD_STEP = 16

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

function readStoredWidth(key: string) {
  try {
    const raw: string | null = window.localStorage.getItem(STORAGE_PREFIX + key)
    const value = raw ? Number.parseFloat(raw) : Number.NaN
    return Number.isFinite(value) ? value : null
  } catch {
    return null
  }
}

export interface ResizableSidebarProps {
  /** 宽度记忆键：同一块面板下次打开沿用上次拖出的宽度 */
  storageKey: string
  /** 首次打开（没有记忆值）时的宽度 = 窗口宽度 × defaultRatio，再夹到 min/max */
  defaultRatio?: number
  minWidth?: number
  maxWidth?: number
  /** 卡片左侧的固定窄条（应用图标栏），不参与拖拽缩放 */
  rail?: ReactNode
  ariaLabel?: string
  className?: string
  children: ReactNode
}

/**
 * 可拖宽的左侧面板：图标栏 + 二级侧栏，白底 + 1px 细边的圆角卡片，四周 8px 留白。
 * 拖动右边缘的 8px 热区改宽度，双击复位，键盘聚焦后 ←/→ 微调；
 * 宽度按 storageKey 记在 localStorage。
 */
export function ResizableSidebar({
  storageKey,
  defaultRatio = 0.17,
  minWidth = 350,
  maxWidth = 780,
  rail,
  ariaLabel,
  className,
  children,
}: ResizableSidebarProps) {
  // 宽度一律用 CSS 像素、按窗口比例算，不同 DPI / 屏幕尺寸上表现一致：
  // 宽窗口最小就是 750，窄窗口退成窗口的一半（不低于 280），上限比下限多 240
  const limits = useCallback(() => {
    const min = Math.max(280, Math.min(minWidth, Math.round(window.innerWidth * 0.5)))
    const max = Math.max(min, Math.min(maxWidth, min + 240))
    return { min, max }
  }, [minWidth, maxWidth])

  const defaultWidth = useCallback(() => {
    const { min, max } = limits()
    return clamp(Math.round(window.innerWidth * defaultRatio), min, max)
  }, [defaultRatio, limits])

  const [width, setWidth] = useState(() => {
    const { min, max } = limits()
    return clamp(readStoredWidth(storageKey) ?? defaultWidth(), min, max)
  })
  const [dragging, setDragging] = useState(false)
  const widthRef = useRef(width)
  widthRef.current = width
  const dragRef = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null)
  const handleRef = useRef<HTMLDivElement>(null)

  const persist = useCallback(
    (value: number) => {
      try {
        window.localStorage.setItem(STORAGE_PREFIX + storageKey, String(value))
      } catch {
        // localStorage 不可用不影响使用
      }
    },
    [storageKey],
  )

  const stopDragging = useCallback((pointerId?: number) => {
    dragRef.current = null
    setDragging(false)
    document.body.style.userSelect = ''
    document.body.style.cursor = ''
    if (pointerId !== undefined) {
      const handle = handleRef.current
      if (handle?.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId)
    }
  }, [])

  // 拖拽中途被卸载（切 Tab）时恢复全局光标
  useEffect(() => () => stopDragging(), [stopDragging])

  // 窗口尺寸变化时重新夹一次：变窄就跟着收，变宽就回到下限
  useEffect(() => {
    const onResize = () => {
      const { min, max } = limits()
      const next = clamp(widthRef.current, min, max)
      if (next !== widthRef.current) {
        setWidth(next)
        persist(next)
      }
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [limits, persist])

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: widthRef.current }
    setDragging(true)
    document.body.style.userSelect = 'none'
    document.body.style.cursor = 'col-resize'
  }

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const { min, max } = limits()
    setWidth(clamp(Math.round(drag.startWidth + event.clientX - drag.startX), min, max))
  }

  const handlePointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return
    stopDragging(event.pointerId)
    persist(widthRef.current)
  }

  const resetWidth = () => {
    const next = defaultWidth()
    setWidth(next)
    persist(next)
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const { min, max } = limits()
    const delta = event.key === 'ArrowLeft' ? -KEYBOARD_STEP : KEYBOARD_STEP
    const next = clamp(widthRef.current + delta, min, max)
    setWidth(next)
    persist(next)
  }

  const separatorProps = useMemo(() => {
    const { min, max } = limits()
    return {
      role: 'separator' as const,
      'aria-orientation': 'vertical' as const,
      'aria-label': '调整侧栏宽度',
      'aria-valuenow': width,
      'aria-valuemin': min,
      'aria-valuemax': max,
    }
  }, [width, limits])

  return (
    <div
      className={cn(
        'relative z-30 my-1.5 ml-1.5 mr-1.5 flex min-h-0 shrink-0',
        !dragging && 'transition-[width] duration-150 ease-out motion-reduce:transition-none',
      )}
      style={{ width }}
    >
      {/* 不裁面板本身：图标栏的 hover 气泡要能溢出到工作区上方 */}
      <div className="ui-pane flex min-h-0 w-full min-w-0 rounded-[10px]">
        {rail}
        <aside
          aria-label={ariaLabel}
          className={cn('flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-r-[10px]', className)}
        >
          {children}
        </aside>
      </div>

      {/* 8px 宽热区落在面板与工作区之间的缝隙里，不遮挡内容也不被圆角裁掉 */}
      <div
        {...separatorProps}
        ref={handleRef}
        tabIndex={0}
        title="拖动调整宽度，双击复位"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onLostPointerCapture={handlePointerEnd}
        onDoubleClick={resetWidth}
        onKeyDown={handleKeyDown}
        className="group/resize absolute -right-1.5 top-0 z-20 flex h-full w-2 cursor-col-resize items-stretch justify-center outline-none [--wails-draggable:no-drag]"
      >
        <span
          aria-hidden="true"
          className={cn(
            'my-2 w-[2px] rounded-full transition-colors duration-150',
            dragging
              ? 'bg-accent/70'
              : 'bg-transparent group-hover/resize:bg-accent/35 group-focus-visible/resize:bg-accent/35',
          )}
        />
      </div>
    </div>
  )
}
