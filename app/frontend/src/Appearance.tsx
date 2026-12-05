import { useEffect, useState } from 'react'

import { SaveSettings, Settings } from '../bindings/bossapp/updateapi'
import type { Settings as UpdateSettings } from '../bindings/bossapp/internal/appcfg/models'
import { applyTheme, normalizeTheme, type Theme } from './theme'
import { Card, Notice, SectionTitle, cn } from './ui'

const OPTIONS: { value: Theme; label: string; desc: string }[] = [
  { value: 'auto', label: '跟随系统', desc: '用 macOS 的浅色/深色设置' },
  { value: 'light', label: '浅色', desc: '始终浅色' },
  { value: 'dark', label: '深色', desc: '始终深色' },
]

export default function Appearance() {
  const [settings, setSettings] = useState<UpdateSettings | null>(null)
  const [status, setStatus] = useState('')

  useEffect(() => {
    void Settings().then((value) => {
      setSettings(value)
      applyTheme(normalizeTheme(value.theme))
    })
  }, [])

  const pick = async (theme: Theme) => {
    if (!settings) return
    const next = { ...settings, theme }
    setSettings(next)
    applyTheme(theme)
    try {
      await SaveSettings(next)
      setStatus('已保存，扩展会在下次打开时读取同一项设置')
    } catch (err) {
      setStatus(`保存失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  return (
    <div className="flex flex-col gap-3.5 px-6 pb-8 pt-5">
      <SectionTitle>主题</SectionTitle>
      <p className="text-[13px] text-muted">
        两端共用 `shared/theme.css` 里的令牌：这里切换后窗口立即生效，扩展面板用的是同一套变量。
      </p>

      <div className="grid grid-cols-3 gap-2">
        {OPTIONS.map((option) => (
          <button
            key={option.value}
            onClick={() => void pick(option.value)}
            className={cn(
              'flex flex-col gap-1 rounded-[10px] border px-3 py-3 text-left transition-colors',
              normalizeTheme(settings?.theme) === option.value
                ? 'border-accent bg-accent-soft'
                : 'border-line bg-surface hover:bg-surface2',
            )}
          >
            <span className="text-[13px] font-semibold">{option.label}</span>
            <span className="text-xs text-muted">{option.desc}</span>
          </button>
        ))}
      </div>

      <Card>
        <SectionTitle>预览</SectionTitle>
        <div className="flex items-center gap-3">
          <span className="rounded-md bg-accent px-3 py-1.5 text-[13px] text-white">主按钮</span>
          <span className="rounded-md border border-line px-3 py-1.5 text-[13px]">次按钮</span>
          <span className="text-[13px] text-muted">次要文字</span>
        </div>
      </Card>

      {status && <Notice kind="muted">{status}</Notice>}
    </div>
  )
}
