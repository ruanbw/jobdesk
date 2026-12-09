import { useEffect, useState, type ReactNode } from 'react'
import { Events } from '@wailsio/runtime'

import { SaveSettings, Settings } from '../bindings/jobdesk/updateapi'
import type { Settings as UpdateSettings } from '../bindings/jobdesk/internal/appcfg/models'
import { applyTheme, normalizeTheme, readCachedTheme, type Theme } from './theme'
import { Notice, PageHeader, SettingGroup, SettingRow, cn } from './ui'
import { IconCheck, IconMonitor, IconMoon, IconSun } from './ui/icons'
import { EVENTS } from './events'

interface ThemeOption {
  value: Theme
  label: string
  desc: string
  icon: ReactNode
}

const OPTIONS: ThemeOption[] = [
  { value: 'auto', label: '跟随系统', desc: '自动匹配 macOS 外观', icon: <IconMonitor size={14} /> },
  { value: 'light', label: '浅色', desc: '清爽明亮纸面', icon: <IconSun size={14} /> },
  { value: 'dark', label: '深色', desc: '低眩光石墨深色', icon: <IconMoon size={14} /> },
]

function ThemePreview({ mode }: { mode: Theme }) {
  if (mode === 'auto') {
    return (
      <div className="relative flex h-[76px] w-full overflow-hidden rounded-xl bg-[#f3f4f6]">
        {/* 左半浅色 */}
        <div className="flex w-1/2 bg-[#f3f4f6] p-1.5 pr-0">
          <div className="flex w-3 flex-col items-center gap-1 py-2">
            <span className="h-1.5 w-1.5 rounded-full bg-[#0d9488]" />
            <span className="h-1.5 w-1.5 rounded-full bg-[#d1d5df]" />
          </div>
          <div className="flex flex-1 flex-col gap-1.5 rounded-l-lg bg-[#ffffff] p-2 shadow-[0_1px_2px_rgba(15,23,42,0.06)]">
            <span className="h-1.5 w-8 rounded-full bg-[#14171f]/80" />
            <span className="h-1.5 w-11 rounded-full bg-[#e6e8ee]" />
            <span className="mt-auto h-2.5 w-7 rounded-md bg-[#0d9488]" />
          </div>
        </div>
        {/* 右半深色 */}
        <div className="flex w-1/2 bg-[#0d0f14] p-1.5 pl-0">
          <div className="flex flex-1 flex-col gap-1.5 rounded-r-lg bg-[#14171d] p-2">
            <span className="h-1.5 w-8 rounded-full bg-[#eceff4]/85" />
            <span className="h-1.5 w-11 rounded-full bg-[#272d38]" />
            <span className="mt-auto h-2.5 w-7 rounded-md bg-[#2dd4bf]" />
          </div>
        </div>
      </div>
    )
  }

  const dark = mode === 'dark'
  return (
    <div
      className={cn(
        'flex h-[76px] w-full overflow-hidden rounded-xl p-1.5',
        dark ? 'bg-[#0d0f14]' : 'bg-[#f3f4f6]',
      )}
    >
      <div className="flex w-3.5 flex-col items-center gap-1.5 py-2">
        <span className={cn('h-1.5 w-1.5 rounded-full', dark ? 'bg-[#2dd4bf]' : 'bg-[#0d9488]')} />
        <span className={cn('h-1.5 w-1.5 rounded-full', dark ? 'bg-[#374050]' : 'bg-[#d1d5df]')} />
        <span className={cn('h-1.5 w-1.5 rounded-full', dark ? 'bg-[#374050]' : 'bg-[#d1d5df]')} />
      </div>
      <div className="flex w-8 flex-col gap-1.5 px-1 py-2">
        <span className={cn('h-1.5 w-5 rounded-full', dark ? 'bg-[#374050]' : 'bg-[#d1d5df]')} />
        <span className={cn('h-1.5 w-6 rounded-full', dark ? 'bg-[#242934]' : 'bg-[#e4e7ed]')} />
      </div>
      <div
        className={cn(
          'flex flex-1 flex-col gap-1.5 rounded-lg p-2',
          dark
            ? 'bg-[#14171d] ring-1 ring-white/[0.06]'
            : 'bg-[#ffffff] shadow-[0_1px_2px_rgba(15,23,42,0.06)]',
        )}
      >
        <span className={cn('h-1.5 w-12 rounded-full', dark ? 'bg-[#eceff4]/85' : 'bg-[#14171f]/80')} />
        <span className={cn('h-1.5 w-16 rounded-full', dark ? 'bg-[#272d38]' : 'bg-[#e6e8ee]')} />
        <div className="mt-auto flex items-center gap-1.5">
          <span className={cn('h-2.5 w-8 rounded-md', dark ? 'bg-[#2dd4bf]' : 'bg-[#0d9488]')} />
          <span className={cn('h-2.5 w-5 rounded-md', dark ? 'bg-[#242934]' : 'bg-[#eceef2]')} />
        </div>
      </div>
    </div>
  )
}

export default function Appearance() {
  const [settings, setSettings] = useState<UpdateSettings | null>(null)
  const [currentTheme, setCurrentTheme] = useState<Theme>(() => readCachedTheme())
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null)
  const [pickingTheme, setPickingTheme] = useState(false)

  useEffect(() => {
    void Settings()
      .then((value) => {
        setSettings(value)
        const normalized = normalizeTheme(value.theme)
        setCurrentTheme(normalized)
        applyTheme(normalized)
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err ?? '')
        setStatus({ text: `读取设置失败：${msg || '无法连接本地服务'}`, error: true })
      })
    const off = Events.On(EVENTS.settingsTheme, (payload: any) => {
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
    if (pickingTheme) return
    const prevTheme = currentTheme
    const prevSettings = settings
    setPickingTheme(true)
    setCurrentTheme(theme)
    applyTheme(theme)
    try {
      // 保活子页的 settings 快照可能已过期：保存前重新拉取，只覆盖 theme 字段
      const base = await Settings()
      const next = { ...base, theme }
      setSettings(next)
      await SaveSettings(next)
      setStatus({ text: '主题已保存，浏览器扩展将在打开时自动同步。' })
    } catch (err) {
      // 乐观更新失败必须回滚，否则界面停留在未落盘的假象主题下
      setCurrentTheme(prevTheme)
      applyTheme(prevTheme)
      if (prevSettings) setSettings(prevSettings)
      const msg = err instanceof Error ? err.message : String(err ?? '')
      setStatus({ text: `保存失败：${msg || '无法连接本地服务'}`, error: true })
    } finally {
      setPickingTheme(false)
    }
  }

  return (
    <>
      <PageHeader
        title="外观"
        description="统一控制桌面端与浏览器扩展的配色主题与视觉风格。"
      />

      <section className="@container flex flex-col gap-3">
        <div className="flex flex-col gap-0.5 px-1">
          <h3 className="text-[13px] font-semibold text-body2">主题模式</h3>
          <p className="text-[13px] text-muted">支持浅色、深色以及跟随操作系统外观自动切换。</p>
        </div>

        <div className="grid grid-cols-1 gap-3 @xl:grid-cols-3" role="radiogroup" aria-label="主题模式">
          {OPTIONS.map((option) => {
            const active = currentTheme === option.value
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={pickingTheme}
                onClick={() => void pick(option.value)}
                className={cn(
                  'group flex flex-col gap-2.5 rounded-2xl p-2.5 text-left transition-all duration-150 active:scale-[0.985]',
                  active
                    ? 'bg-accent-soft/55 ring-2 ring-accent'
                    : 'bg-surface hover:bg-surface2/80',
                )}
              >
                <ThemePreview mode={option.value} />
                <div className="flex items-start justify-between gap-2 px-1 pb-0.5">
                  <div className="flex flex-col gap-0.5">
                    <span className="inline-flex items-center gap-1.5 text-[13.5px] font-medium text-body">
                      <span className={active ? 'text-accent' : 'text-muted'}>{option.icon}</span>
                      {option.label}
                    </span>
                    <span className="text-[12px] text-muted">{option.desc}</span>
                  </div>
                  <span
                    className={cn(
                      'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full transition-colors',
                      active
                        ? 'bg-accent text-accent-fg'
                        : 'bg-surface2',
                    )}
                  >
                    {active && <IconCheck size={10.5} strokeWidth={2.75} />}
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
          control={<span className="rounded-lg bg-surface2 px-2.5 py-1 font-mono text-[12.5px] text-body2">14 px</span>}
        />
        <SettingRow
          title="双端主题同步"
          control={<span className="rounded-full bg-success-soft px-2.5 py-0.5 text-[12px] font-medium text-success">已启用</span>}
        />
      </SettingGroup>

      {status && <Notice kind={status.error ? 'error' : 'ok'}>{status.text}</Notice>}
    </>
  )
}
