import { Window } from '@wailsio/runtime'

import { cn } from './index'

const GLYPH = 'pointer-events-none absolute inset-0 h-3 w-3 opacity-0 transition-opacity duration-100 group-hover/lights:opacity-100'

const LIGHTS = [
  {
    key: 'close',
    label: '关闭窗口',
    color: '#ff5f57',
    path: 'M4.2 4.2 7.8 7.8M7.8 4.2 4.2 7.8',
    run: () => Window.Close(),
  },
  {
    key: 'minimise',
    label: '最小化',
    color: '#febc2e',
    path: 'M3.4 6h5.2',
    run: () => Window.Minimise(),
  },
  {
    key: 'zoom',
    label: '放大',
    color: '#28c840',
    path: 'M4.6 7.4 7.4 4.6M7.4 4.6H5.5M7.4 4.6v1.9M4.6 7.4h1.9M4.6 7.4v-1.9',
    run: () => Window.ToggleMaximise(),
  },
] as const

/**
 * 窗口是 frameless（app/window.go 的 Mac.CornerRadius 自定圆角），系统交通灯不会出现，
 * 这里按 macOS 的尺寸/间距/配色自绘，行为接 Wails 的窗口 API。
 */
export function TrafficLights({ className }: { className?: string }) {
  return (
    <div className={cn('group/lights flex items-center gap-2 [--wails-draggable:no-drag]', className)}>
      {LIGHTS.map((light) => (
        <button
          key={light.key}
          type="button"
          aria-label={light.label}
          title={light.label}
          onClick={() => void light.run()}
          style={{ backgroundColor: light.color, boxShadow: 'inset 0 0 0 0.5px rgba(0, 0, 0, 0.14)' }}
          className="relative h-3 w-3 shrink-0 rounded-full transition-transform duration-100 active:scale-90 [--wails-draggable:no-drag]"
        >
          <svg viewBox="0 0 12 12" className={GLYPH} aria-hidden="true">
            <path
              d={light.path}
              fill="none"
              stroke="rgba(0, 0, 0, 0.55)"
              strokeWidth="1.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      ))}
    </div>
  )
}
