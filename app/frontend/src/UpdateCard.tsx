import { useCallback, useEffect, useState } from 'react'
import { Events } from '@wailsio/runtime'

import { Check, Install, State, Version } from '../bindings/bossapp/updateapi'

export default function UpdateCard() {
  const [current, setCurrent] = useState('')
  const [latest, setLatest] = useState('')
  const [notes, setNotes] = useState('')
  const [available, setAvailable] = useState(false)
  const [status, setStatus] = useState('')
  const [progress, setProgress] = useState<{ written: number; total: number } | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void Version().then(setCurrent)
  }, [])

  // updater 的进度/状态事件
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
    ]
    return () => offs.forEach((off) => typeof off === 'function' && off())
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
    <section className="update">
      <h2>版本与更新</h2>
      <p className="hint">
        当前版本 <code>{current || '…'}</code>
        {latest && available && (
          <>
            {' '}
            · 最新 <code>{latest}</code>
          </>
        )}
      </p>
      {notes && available && <p className="hint">{notes}</p>}

      {progress && (
        <p className="hint">
          下载 {percent !== null ? `${percent}%` : ''}（{(progress.written / 1024 / 1024).toFixed(1)} MB
          {progress.total ? ` / ${(progress.total / 1024 / 1024).toFixed(1)} MB` : ''}）
        </p>
      )}

      <div className="actions">
        <button className="ghost" onClick={() => void check()} disabled={busy}>
          检查更新
        </button>
        {available && (
          <button className="primary" onClick={() => void install()} disabled={busy}>
            下载并安装
          </button>
        )}
      </div>

      {status && <p className="hint">{status}</p>}
    </section>
  )
}
