import { useEffect, useState, type ReactNode } from 'react'

import { DEFAULT_BASE_URL, api, getSettings, saveSettings } from '@/lib/api.ts'
import { saveTheme, syncThemeFromApp, watchThemeChanges, type Theme } from '@/lib/theme.ts'
import { Button, Notice, cn } from '@/entrypoints/sidepanel/ui'
import { BrandMark, IconCheck, IconMonitor, IconMoon, IconSun } from '@/entrypoints/sidepanel/ui/icons.tsx'

const THEME_OPTIONS: { value: Theme; label: string; desc: string; icon: ReactNode }[] = [
  { value: 'auto', label: '跟随系统', desc: '自动匹配系统外观', icon: <IconMonitor size={15} /> },
  { value: 'light', label: '浅色', desc: '清爽明亮纸面', icon: <IconSun size={15} /> },
  { value: 'dark', label: '深色', desc: '低眩光石墨深色', icon: <IconMoon size={15} /> },
]

function ThemePreview({ mode }: { mode: Theme }) {
  if (mode === 'auto') {
    return (
      <div className="flex h-[68px] w-full overflow-hidden rounded-lg border border-line">
        <div className="flex w-1/2 bg-[#ffffff]">
          <div className="flex flex-1 flex-col gap-1.5 p-2">
            <span className="h-1.5 w-10 rounded bg-[#14171f]/80" />
            <span className="h-1.5 w-14 rounded bg-[#e5e7ec]" />
            <span className="mt-auto h-2.5 w-8 rounded bg-[#0d9488]" />
          </div>
        </div>
        <div className="flex w-1/2 border-l border-line bg-[#13161b]">
          <div className="flex flex-1 flex-col gap-1.5 p-2">
            <span className="h-1.5 w-10 rounded bg-[#eceff4]/85" />
            <span className="h-1.5 w-14 rounded bg-[#272d38]" />
            <span className="mt-auto h-2.5 w-8 rounded bg-[#2dd4bf]" />
          </div>
        </div>
      </div>
    )
  }

  const dark = mode === 'dark'
  return (
    <div
      className={cn(
        'flex h-[68px] w-full flex-col gap-1.5 overflow-hidden rounded-lg border p-2.5',
        dark ? 'border-[#272d38] bg-[#13161b]' : 'border-[#e5e7ec] bg-[#ffffff]',
      )}
    >
      <span className={cn('h-1.5 w-14 rounded', dark ? 'bg-[#eceff4]/85' : 'bg-[#14171f]/80')} />
      <span className={cn('h-1.5 w-20 rounded', dark ? 'bg-[#272d38]' : 'bg-[#e5e7ec]')} />
      <div className="mt-auto flex items-center gap-1.5">
        <span className={cn('h-2.5 w-9 rounded', dark ? 'bg-[#2dd4bf]' : 'bg-[#0d9488]')} />
        <span className={cn('h-2.5 w-7 rounded border', dark ? 'border-[#374050]' : 'border-[#d1d5df]')} />
      </div>
    </div>
  )
}

export default function App() {
  const [baseUrl, setBaseUrl] = useState(DEFAULT_BASE_URL)
  const [status, setStatus] = useState<{ text: string; kind: 'ok' | 'error' | 'muted' } | null>(null)
  const [themeNotice, setThemeNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [theme, setTheme] = useState<Theme>('auto')

  useEffect(() => {
    void getSettings().then((settings) => setBaseUrl(settings.baseUrl))
    void syncThemeFromApp().then(setTheme)
    return watchThemeChanges(setTheme)
  }, [])

  const normalizeBaseUrl = (raw: string): string | null => {
    const candidate = raw.trim() || DEFAULT_BASE_URL
    try {
      const parsed = new URL(candidate)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
      return candidate.replace(/\/+$/, '')
    } catch {
      return null
    }
  }

  const onSave = async () => {
    const normalized = normalizeBaseUrl(baseUrl)
    if (!normalized) {
      setStatus({ text: '接口地址格式不正确，请填写 http:// 或 https:// 开头的地址', kind: 'error' })
      return
    }
    setBaseUrl(normalized)
    await saveSettings({ baseUrl: normalized })
    setStatus({ text: '接口地址已保存', kind: 'ok' })
  }

  const onTest = async () => {
    const normalized = normalizeBaseUrl(baseUrl)
    if (!normalized) {
      setStatus({ text: '接口地址格式不正确，请填写 http:// 或 https:// 开头的地址', kind: 'error' })
      return
    }
    setBusy(true)
    setStatus({ text: '正在测试连接…', kind: 'muted' })
    try {
      await api.health(normalized)
      setStatus({ text: 'boss 桌面端在线，数据同步正常', kind: 'ok' })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setStatus({
        text: /Failed to fetch|NetworkError|Load failed/i.test(message)
          ? '连接失败：请确认 boss 桌面端正在运行'
          : `连接失败：${message}`,
        kind: 'error',
      })
    } finally {
      setBusy(false)
    }
  }

  const onPickTheme = async (next: Theme) => {
    setTheme(next)
    const synced = await saveTheme(next)
    setThemeNotice(synced ? '主题已更新并同步至 boss 桌面端' : '主题已保存在本扩展（桌面端未运行，下次启动可同步）')
  }

  return (
    <main className="mx-auto flex w-full max-w-[640px] flex-col gap-6 px-6 py-10 text-[14px]">
      <header className="flex items-center gap-3.5 border-b border-line pb-5">
        <BrandMark size={40} className="shrink-0" />
        <div className="flex flex-col gap-0.5">
          <h1 className="text-[18px] font-semibold tracking-[-0.02em] text-body">boss 扩展设置</h1>
          <p className="text-[14px] text-muted">外观主题与桌面端保持统一，默认字号 14px。</p>
        </div>
      </header>

      {/* 外观设置 */}
      <section className="flex flex-col gap-3">
        <div className="flex flex-col gap-0.5 px-0.5">
          <h2 className="text-[13px] font-semibold text-body2">主题模式</h2>
          <p className="text-[13px] text-muted">支持浅色、深色与跟随系统，切换后与桌面端共用同一设置。</p>
        </div>

        <div className="grid grid-cols-3 gap-3" role="radiogroup" aria-label="主题模式">
          {THEME_OPTIONS.map((option) => {
            const active = theme === option.value
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => void onPickTheme(option.value)}
                className={cn(
                  'flex flex-col gap-2.5 rounded-xl border p-3 text-left transition-all duration-150',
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

        {themeNotice && <Notice kind="ok">{themeNotice}</Notice>}
      </section>

      {/* 连接设置 */}
      <section className="flex flex-col gap-2.5">
        <div className="flex flex-col gap-0.5 px-0.5">
          <h2 className="text-[13px] font-semibold text-body2">本机桌面端连接</h2>
          <p className="text-[13px] text-muted">
            扩展不将岗位和简历留在浏览器里，统一通过本机接口写入 boss app 的 SQLite 数据库。
          </p>
        </div>

        <div className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-4">
          <label className="flex flex-col gap-1.5">
            <span className="text-[13px] font-medium text-body2">本机 API 地址</span>
            <input
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              placeholder={DEFAULT_BASE_URL}
            />
            <span className="text-[12px] text-muted">默认端口为 7382，通常无需修改。</span>
          </label>

          <div className="flex items-center gap-2.5">
            <Button variant="primary" onClick={() => void onSave()}>
              保存设置
            </Button>
            <Button onClick={() => void onTest()} disabled={busy}>
              测试连接
            </Button>
          </div>

          {status && <Notice kind={status.kind}>{status.text}</Notice>}
        </div>
      </section>
    </main>
  )
}
