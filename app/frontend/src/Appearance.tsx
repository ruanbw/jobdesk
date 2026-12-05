import { useEffect, useState, type ReactNode } from 'react'
import { Events } from '@wailsio/runtime'

import { SaveSettings, Settings } from '../bindings/bossapp/updateapi'
import type { Settings as UpdateSettings } from '../bindings/bossapp/internal/appcfg/models'
import { applyTheme, normalizeTheme, readCachedTheme, type Theme } from './theme'
import { Notice, PageHeader, SettingGroup, SettingRow, cn } from './ui'
import { IconCheck, IconMonitor, IconMoon, IconSun } from './ui/icons'

interface ThemeOption {
  value: Theme
  label: string
  desc: string
  icon: ReactNode
}

const OPTIONS: ThemeOption[] = [
  { value: 'auto', label: '跟随系统', desc: '自动匹配 macOS 外观', icon: <IconMonitor size={15} /> },
  { value: 'light', label: '浅色', desc: '清爽明亮纸面', icon: <IconSun size={15} /> },
  { value: 'dark', label: '深色', desc: '低眩光石墨深色', icon: <IconMoon size={15} /> },
]

function ThemePreview({ mode }: { mode: Theme }) {
  if (mode === 'auto') {
    return (
      <div className="relative flex h-[74px] w-full overflow-hidden rounded-lg border border-line">
        {/* 左半浅色 */}
        <div className="flex w-1/2 bg-[#ffffff]">
          <div className="flex w-3.5 flex-col items-center gap-1 border-r border-[#e5e7ec] bg-[#f4f5f7] py-2">
            <span className="h-1.5 w-1.5 rounded-full bg-[#0d9488]" />
            <span className="h-1.5 w-1.5 rounded-full bg-[#d1d5df]" />
          </div>
          <div className="flex flex-1 flex-col gap-1.5 p-2">
            <span className="h-1.5 w-9 rounded bg-[#14171f]/80" />
            <span className="h-1.5 w-12 rounded bg-[#e5e7ec]" />
            <span className="mt-auto h-3 w-8 rounded bg-[#0d9488]" />
          </div>
        </div>
        {/* 右半深色 */}
        <div className="flex w-1/2 border-l border-line bg-[#13161b]">
          <div className="flex flex-1 flex-col gap-1.5 p-2">
            <span className="h-1.5 w-9 rounded bg-[#eceff4]/85" />
            <span className="h-1.5 w-12 rounded bg-[#272d38]" />
            <span className="mt-auto h-3 w-8 rounded bg-[#2dd4bf]" />
          </div>
        </div>
      </div>
    )
  }

  const dark = mode === 'dark'
  return (
    <div
      className={cn(
        'flex h-[74px] w-full overflow-hidden rounded-lg border',
        dark ? 'border-[#272d38] bg-[#13161b]' : 'border-[#e5e7ec] bg-[#ffffff]',
      )}
    >
      <div
        className={cn(
          'flex w-4 flex-col items-center gap-1.5 border-r py-2',
          dark ? 'border-[#272d38] bg-[#0e1015]' : 'border-[#e5e7ec] bg-[#f4f5f7]',
        )}
      >
        <span className={cn('h-1.5 w-1.5 rounded-full', dark ? 'bg-[#2dd4bf]' : 'bg-[#0d9488]')} />
        <span className={cn('h-1.5 w-1.5 rounded-full', dark ? 'bg-[#374050]' : 'bg-[#d1d5df]')} />
        <span className={cn('h-1.5 w-1.5 rounded-full', dark ? 'bg-[#374050]' : 'bg-[#d1d5df]')} />
      </div>
      <div
        className={cn(
          'flex w-9 flex-col gap-1 border-r p-1.5',
          dark ? 'border-[#272d38] bg-[#1a1e25]' : 'border-[#e5e7ec] bg-[#f8f9fb]',
        )}
      >
        <span className={cn('h-1.5 w-5 rounded', dark ? 'bg-[#374050]' : 'bg-[#d1d5df]')} />
        <span className={cn('h-1.5 w-6 rounded', dark ? 'bg-[#272d38]' : 'bg-[#e5e7ec]')} />
      </div>
      <div className="flex flex-1 flex-col gap-1.5 p-2">
        <span className={cn('h-1.5 w-12 rounded', dark ? 'bg-[#eceff4]/85' : 'bg-[#14171f]/80')} />
        <span className={cn('h-1.5 w-16 rounded', dark ? 'bg-[#272d38]' : 'bg-[#e5e7ec]')} />
        <div className="mt-auto flex items-center gap-1.5">
          <span className={cn('h-3 w-8 rounded', dark ? 'bg-[#2dd4bf]' : 'bg-[#0d9488]')} />
          <span className={cn('h-3 w-6 rounded border', dark ? 'border-[#374050]' : 'border-[#d1d5df]')} />
        </div>
      </div>
    </div>
  )
}

export default function Appearance() {
  const [settings, setSettings] = useState<UpdateSettings | null>(null)
  const [currentTheme, setCurrentTheme] = useState<Theme>(() => readCachedTheme())
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null)

  useEffect(() => {
    void Settings()
      .then((value) => {
        setSettings(value)
        const normalized = normalizeTheme(value.theme)
        setCurrentTheme(normalized)
        applyTheme(normalized)
      })
      .catch((err) => {
        setStatus({ text: `读取设置失败：${err instanceof Error ? err.message : String(err)}`, error: true })
      })
    const off = Events.On('boss:settings:theme', (payload: any) => {
      const next = typeof payload?.data === 'string' ? payload.data : typeof payload === 'string' ? payload : ''
      if (!next) return
      const normalized = normalizeTheme(next)
      setCurrentTheme(normalized)
      setSettings((prev) => (prev ? { ...prev, theme: normalized } : prev))
    })
    return () => {
      if (typeof off === 'function') off()
    }
  }, [])

  const pick = async (theme: Theme) => {
    setCurrentTheme(theme)
    applyTheme(theme)
    try {
      const base = settings ?? (await Settings())
      const next = { ...base, theme }
      setSettings(next)
      await SaveSettings(next)
      setStatus({ text: '主题已保存，浏览器扩展将在打开时自动同步。' })
    } catch (err) {
      setStatus({ text: `保存失败：${err instanceof Error ? err.message : String(err)}`, error: true })
    }
  }

  return (
    <>
      <PageHeader
        title="外观"
        description="统一控制桌面端与浏览器扩展的配色主题与视觉风格。"
      />

      <section className="flex flex-col gap-3">
        <div className="flex flex-col gap-0.5 px-1">
          <h3 className="text-[13px] font-semibold text-body2">主题模式</h3>
          <p className="text-[13px] text-muted">支持浅色、深色以及跟随操作系统外观自动切换。</p>
        </div>

        <div className="grid grid-cols-3 gap-3" role="radiogroup" aria-label="主题模式">
          {OPTIONS.map((option) => {
            const active = currentTheme === option.value
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => void pick(option.value)}
                className={cn(
                  'group flex flex-col gap-2.5 rounded-xl border p-3 text-left transition-all duration-150',
                  active
                    ? 'border-accent bg-accent-soft/60 ring-1 ring-accent/30'
                    : 'border-line bg-surface hover:border-line-strong hover:bg-surface2/60',
                )}
              >
                <ThemePreview mode={option.value} />
                <div className="flex items-start justify-between gap-2">
                  <div className="flex flex-col gap-0.5">
                    <span className="inline-flex items-center gap-1.5 text-[14px] font-medium text-body">
                      <span className={active ? 'text-accent' : 'text-muted'}>{option.icon}</span>
                      {option.label}
                    </span>
                    <span className="text-[12px] text-muted">{option.desc}</span>
                  </div>
                  <span
                    className={cn(
                      'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors',
                      active
                        ? 'border-accent bg-accent text-accent-fg'
                        : 'border-line-strong bg-canvas',
                    )}
                  >
                    {active && <IconCheck size={11} strokeWidth={2.5} />}
                  </span>
                </div>
              </button>
            )
          })}
        </div>
      </section>

      <SettingGroup title="排版与同步">
        <SettingRow
          title="默认字体大小"
          description="桌面端与扩展面板统一采用清晰的 14px 基准字号。"
          control={<span className="rounded-md bg-surface2 px-2.5 py-1 font-mono text-[13px] text-body2">14 px</span>}
        />
        <SettingRow
          title="双端主题同步"
          description="切换后自动写入 ~/.boss/settings.json，扩展通过本机接口读取同一主题。"
          control={<span className="rounded-full bg-success-soft px-2.5 py-0.5 text-[12px] font-medium text-success">已启用</span>}
        />
      </SettingGroup>

      {status && <Notice kind={status.error ? 'error' : 'ok'}>{status.text}</Notice>}
    </>
  )
}
