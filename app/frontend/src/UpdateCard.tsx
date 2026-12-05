import { useCallback, useEffect, useState } from 'react'
import { Events } from '@wailsio/runtime'

import { Check, Install, SaveSettings, Settings, State, Version } from '../bindings/bossapp/updateapi'
import type { Settings as UpdateSettings } from '../bindings/bossapp/internal/update/models'

const INTERVALS = [
  { hours: 1, label: '每小时' },
  { hours: 3, label: '每 3 小时' },
  { hours: 6, label: '每 6 小时' },
  { hours: 12, label: '每 12 小时' },
  { hours: 24, label: '每天' },
  { hours: 168, label: '每周' },
]

export default function UpdateCard() {
  const [current, setCurrent] = useState('')
  const [latest, setLatest] = useState('')
  const [notes, setNotes] = useState('')
  const [available, setAvailable] = useState(false)
  const [status, setStatus] = useState('')
  const [progress, setProgress] = useState<{ written: number; total: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [settings, setSettings] = useState<UpdateSettings | null>(null)

  useEffect(() => {
    void Version().then(setCurrent)
    void Settings().then(setSettings)
  }, [])

  useEffect(() => {
    const offs = [
      Events.On('wails:updater:download-progress', (payload: any) => {
        const data = payload?.data ?? payload
        if (data && typeof data.written === 'number') setProgress({ written: data.written, total: data.total ?? 0 })
      }),
      Events.On('wails:updater:verifying', () => setStatus('校验签名…')),
      Events.On('wails:updater:installing', () => setStatus('安装中，即将重启…')),
      Events.On('wails:updater:error', (payload: any) => {
        setBusy(false)
        setStatus(`失败：${payload?.data?.error ?? payload?.data ?? '未知错误'}`)
      }),
      // 后台定时检查发现新版本
      Events.On('boss:update:available', (payload: any) => {
        const info = payload?.data ?? payload
        if (info?.latest) {
          setLatest(info.latest)
          setNotes(info.notes ?? '')
          setAvailable(true)
          setStatus(`后台检查发现新版本 ${info.latest}`)
        }
      }),
    ]
    return () => offs.forEach((off) => typeof off === 'function' && off())
  }, [])

  const saveSettings = useCallback(async (next: UpdateSettings) => {
    setSettings(next)
    try {
      await SaveSettings(next)
    } catch (err) {
      setStatus(`保存设置失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }, [])

  const check = useCallback(async () => {
    setBusy(true)
    setStatus('检查中…')
    setProgress(null)
    try {
      const info = await Check()
      setLatest(info.latest ?? '')
      setNotes(info.notes ?? '')
      setAvailable(Boolean(info.available))
      setStatus(info.available ? `发现新版本 ${info.latest}` : '已是最新版本')
    } catch (err) {
      setStatus(`检查失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(false)
    }
  }, [])

  const install = async () => {
    setBusy(true)
    setStatus('开始下载…')
    try {
      await Install()
      const state = await State()
      setStatus(`下载完成（${state}），重启后生效`)
    } catch (err) {
      setStatus(`安装失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(false)
    }
  }

  const percent = progress && progress.total > 0 ? Math.round((progress.written / progress.total) * 100) : null

  return (
    <section className="flex flex-col gap-2.5 rounded-[10px] border border-line bg-surface p-3.5">
      <h2 className="text-[15px] font-semibold">版本与更新</h2>
      <p className="text-[13px] text-muted">
        当前版本 <code>{current || '…'}</code>
        {latest && available && (
          <>
            {' '}
            · 最新 <code>{latest}</code>
          </>
        )}
      </p>
      {notes && available && <p className="text-[13px] text-muted">{notes}</p>}

      {settings && (
        <div className="flex flex-col gap-2 pt-1">
          <label className="flex cursor-pointer items-center gap-2 text-[13px]">
            <input
              type="checkbox"
              checked={settings.autoCheck}
              onChange={(event) => void saveSettings({ ...settings, autoCheck: event.target.checked })}
            />
            <span>自动检测新版本</span>
          </label>

          <label className="flex cursor-pointer items-center gap-2 text-[13px]">
            <input
              type="checkbox"
              checked={settings.autoDownload}
              disabled={!settings.autoCheck}
              onChange={(event) => void saveSettings({ ...settings, autoDownload: event.target.checked })}
            />
            <span>检测到就自动下载并安装（会重启应用）</span>
          </label>

          <label className="flex items-center gap-2 text-[13px]">
            <span>检测频率</span>
            <select
              value={settings.intervalHours}
              disabled={!settings.autoCheck}
              onChange={(event) => void saveSettings({ ...settings, intervalHours: Number(event.target.value) })}
            >
              {INTERVALS.map((item) => (
                <option key={item.hours} value={item.hours}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {progress && (
        <p className="text-[13px] text-muted">
          下载 {percent !== null ? `${percent}%` : ''}（{(progress.written / 1024 / 1024).toFixed(1)} MB
          {progress.total ? ` / ${(progress.total / 1024 / 1024).toFixed(1)} MB` : ''}）
        </p>
      )}

      <div className="flex items-center gap-2.5">
        <button className="rounded-md border border-line px-3.5 py-1.5 text-[13px] text-body hover:bg-surface2" onClick={() => void check()} disabled={busy}>
          立即检查
        </button>
        {available && (
          <button className="rounded-md bg-accent px-3.5 py-1.5 text-[13px] text-white hover:brightness-105" onClick={() => void install()} disabled={busy}>
            下载并安装
          </button>
        )}
      </div>

      {status && <p className="text-[13px] text-muted">{status}</p>}
    </section>
  )
}
