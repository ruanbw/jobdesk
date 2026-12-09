import { useCallback, useEffect, useMemo, useState } from 'react'
import { Events } from '@wailsio/runtime'

import { Check, Install, Restart, SaveSettings, Settings, State, Version } from '../bindings/jobdesk/updateapi'
import type { Settings as UpdateSettings } from '../bindings/jobdesk/internal/appcfg/models'
import { Badge, Button, Notice, PageHeader, SettingGroup, SettingRow, Switch } from './ui'
import SelectMenu, { type MenuOption } from './ui/SelectMenu'
import { BrandMark, IconRefresh } from './ui/icons'
import { EVENTS } from './events'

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
  const [status, setStatus] = useState<{ text: string; kind: 'error' | 'ok' | 'muted' } | null>(null)
  const [progress, setProgress] = useState<{ written: number; total: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [settings, setSettings] = useState<UpdateSettings | null>(null)

  const intervalOptions: MenuOption[] = useMemo(
    () => INTERVALS.map((item) => ({ value: String(item.hours), label: item.label })),
    [],
  )

  useEffect(() => {
    void Version()
      .then(setCurrent)
      .catch(() => {})
    void Settings()
      .then(setSettings)
      .catch(() => {})
  }, [])

  useEffect(() => {
    const offs = [
      Events.On('wails:updater:download-progress', (payload: any) => {
        const data = payload?.data ?? payload
        if (data && typeof data.written === 'number') setProgress({ written: data.written, total: data.total ?? 0 })
      }),
      Events.On('wails:updater:verifying', () => setStatus({ text: '正在校验签名…', kind: 'muted' })),
      Events.On('wails:updater:installing', () => setStatus({ text: '正在安装更新，应用即将重启…', kind: 'muted' })),
      Events.On('wails:updater:error', (payload: any) => {
        const data = payload?.data ?? payload
        setBusy(false)
        // Wails 的 ErrorInfo 字段是 stage/message（不是 error）；拿不到就把整个对象说给人看
        const msg = data?.message ?? (typeof data === 'string' ? data : JSON.stringify(data ?? {}))
        setStatus({ text: `更新失败：${msg || '未知错误'}`, kind: 'error' })
      }),
      Events.On(EVENTS.updateAvailable, (payload: any) => {
        const info = payload?.data ?? payload
        if (info?.latest) {
          setLatest(info.latest)
          setNotes(info.notes ?? '')
          setAvailable(true)
          setStatus({ text: `后台检查发现新版本 ${info.latest}`, kind: 'ok' })
        }
      }),
    ]
    return () => offs.forEach((off) => typeof off === 'function' && off())
  }, [])

  // 只传本页要改的字段：保存前重新拉取最新设置再合并，避免保活快照把其它子页刚改的字段回滚
  const saveSettings = useCallback(
    async (patch: Partial<UpdateSettings>) => {
      const previous = settings
      try {
        const base = await Settings()
        const next: UpdateSettings = { ...base, ...patch }
        setSettings(next)
        await SaveSettings(next)
      } catch (err) {
        setSettings(previous)
        setStatus({ text: `保存设置失败：${err instanceof Error ? err.message : String(err)}`, kind: 'error' })
      }
    },
    [settings],
  )

  const check = useCallback(async () => {
    setBusy(true)
    setStatus({ text: '正在检查更新…', kind: 'muted' })
    setProgress(null)
    try {
      const info = await Check()
      setLatest(info.latest ?? '')
      setNotes(info.notes ?? '')
      setAvailable(Boolean(info.available))
      setStatus(
        info.available
          ? info.blocked
            ? { text: `发现新版本 ${info.latest}，但这台机器装不上：${info.blocked}`, kind: 'error' }
            : { text: `发现新版本 ${info.latest}`, kind: 'ok' }
          : { text: '当前已是最新版本', kind: 'muted' },
      )
    } catch (err) {
      setStatus({ text: `检查失败：${err instanceof Error ? err.message : String(err)}`, kind: 'error' })
    } finally {
      setBusy(false)
    }
  }, [])

  const install = async () => {
    setBusy(true)
    setStatus({ text: '开始下载更新包…', kind: 'muted' })
    try {
      await Install()
      const state = await State()
      // 下载/校验完成后必须显式 Restart：Wails 只在 Restart 时拉起替换助手，
      // 不调它就只是把更新包放在临时目录里等一个永远不会到来的“下次启动”。
      setStatus({ text: `更新已就绪（${state}），正在重启…`, kind: 'muted' })
      await Restart()
      setStatus({ text: '重启中，窗口会自己回来', kind: 'ok' })
    } catch (err) {
      setStatus({ text: `安装失败：${err instanceof Error ? err.message : String(err)}`, kind: 'error' })
      setBusy(false)
    }
  }

  const percent = progress && progress.total > 0 ? Math.min(100, Math.round((progress.written / progress.total) * 100)) : null

  return (
    <>
      <PageHeader title="版本与更新" description="版本检查与自动更新。" />

      <div className="flex flex-col gap-4 rounded-2xl bg-surface p-5">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <BrandMark size={44} className="shrink-0" />
            <div className="flex flex-col gap-0.5">
              <div className="flex items-center gap-2">
                <span className="text-[16px] font-semibold text-body">JobDesk</span>
                <Badge tone="neutral" className="font-mono">
                  v{current || '…'}
                </Badge>
                {available && latest && <Badge tone="accent">新版本 v{latest}</Badge>}
              </div>
              <span className="text-[13px] text-muted">BOSS 求职岗位管理与 AI 助手</span>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <Button onClick={() => void check()} disabled={busy}>
              <IconRefresh size={14} className={busy ? 'animate-spin' : ''} />
              检查更新
            </Button>
            {available && (
              <Button variant="primary" onClick={() => void install()} disabled={busy}>
                下载并安装
              </Button>
            )}
          </div>
        </div>

        {notes && available && (
          <div className="rounded-xl bg-canvas px-3.5 py-2.5 text-[13px] leading-relaxed text-body2">
            {notes}
          </div>
        )}

        {progress && (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-[13px] text-muted tabular-nums">
              <span>下载进度</span>
              <span>
                {percent !== null ? `${percent}% · ` : ''}
                {(progress.written / 1024 / 1024).toFixed(1)} MB
                {progress.total ? ` / ${(progress.total / 1024 / 1024).toFixed(1)} MB` : ''}
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface2">
              <div
                className="h-full rounded-full bg-accent transition-[width] duration-150"
                style={{ width: `${percent ?? 35}%` }}
              />
            </div>
          </div>
        )}

        {status && <Notice kind={status.kind}>{status.text}</Notice>}
      </div>

      {settings && (
        <SettingGroup title="自动更新偏好">
          <SettingRow
            title="自动检测新版本"
            description="在后台定期检查是否有可用更新。"
            control={
              <Switch
                label="自动检测新版本"
                checked={settings.autoCheck}
                onChange={(value) => void saveSettings({ autoCheck: value })}
              />
            }
          />
          <SettingRow
            title="自动下载并安装"
            description="检测到新版本后自动下载并在安装完成后重启应用。"
            control={
              <Switch
                label="自动下载并安装"
                checked={settings.autoDownload}
                disabled={!settings.autoCheck}
                onChange={(value) => void saveSettings({ autoDownload: value })}
              />
            }
          />
          <SettingRow
            title="检测频率"
            description="检查更新的间隔。"
            control={
              <SelectMenu
                align="right"
                value={String(settings.intervalHours)}
                options={intervalOptions}
                disabled={!settings.autoCheck}
                minMenuWidth={140}
                maxMenuWidth={180}
                className="h-8 w-[124px] rounded-lg px-2.5 text-[13px]"
                onChange={(val) => void saveSettings({ intervalHours: Number(val) })}
              />
            }
          />
        </SettingGroup>
      )}
    </>
  )
}
