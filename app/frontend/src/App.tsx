import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Events } from '@wailsio/runtime'

import { Connection, Jobs, Resume } from '../bindings/jobdesk/dataservice'
import type { Job, Resume as ResumeModel } from '../bindings/jobdesk/internal/store/models'
import { Settings as fetchSettings } from '../bindings/jobdesk/updateapi'
import Chat, { type PendingJobChat } from './Chat'
import JobsView from './JobsView'
import ResumePage from './ResumePage'
import Settings, { type SettingsSection } from './Settings'
import { applyTheme, normalizeTheme } from './theme'
import { Notice, cn } from './ui'
import { BrandMark, IconChat, IconJobs, IconResume, IconSettings } from './ui/icons'
import { EVENTS } from './events'

type Tab = 'chat' | 'jobs' | 'resume' | 'settings'

interface RailItem {
  key: Tab
  label: string
  shortcut: string
  icon: ReactNode
}

const PRIMARY_TABS: RailItem[] = [
  { key: 'chat', label: '聊天', shortcut: '⌘1', icon: <IconChat size={19} /> },
  { key: 'jobs', label: '岗位', shortcut: '⌘2', icon: <IconJobs size={19} /> },
  { key: 'resume', label: '简历', shortcut: '⌘3', icon: <IconResume size={19} /> },
]

const SETTINGS_TAB: RailItem = {
  key: 'settings',
  label: '设置',
  shortcut: '⌘,',
  icon: <IconSettings size={19} />,
}

function RailButton({
  item,
  active,
  badge,
  onClick,
}: {
  item: RailItem
  active: boolean
  badge?: number
  onClick: () => void
}) {
  return (
    <div className="group/rail relative flex items-center justify-center [-webkit-app-region:no-drag]">
      <button
        type="button"
        aria-label={item.label}
        aria-current={active ? 'page' : undefined}
        onClick={onClick}
        className={cn(
          'relative flex h-9 w-9 items-center justify-center rounded-xl transition-all duration-150 active:scale-[0.95]',
          active
            ? 'bg-canvas text-accent shadow-[var(--shadow-xs)]'
            : 'text-muted hover:bg-chrome-subtle hover:text-body',
        )}
      >
        {item.icon}
        {typeof badge === 'number' && badge > 0 && (
          <span
            aria-hidden="true"
            className={cn(
              'absolute -right-1 -top-1 flex h-[16px] min-w-[16px] items-center justify-center rounded-full px-1 text-[10px] font-semibold leading-none tabular-nums ring-2 ring-rail',
              active ? 'bg-accent text-accent-fg' : 'bg-surface-hover text-body2',
            )}
          >
            {badge > 99 ? '99+' : badge}
          </span>
        )}
      </button>

      {/* Hover / Keyboard Focus 提示气泡（鼠标点击后不残留） */}
      <div
        role="tooltip"
        className="pointer-events-none absolute left-[calc(100%+10px)] top-1/2 z-50 flex -translate-y-1/2 translate-x-[-4px] items-center gap-2 whitespace-nowrap rounded-lg bg-tooltip-bg px-2.5 py-1.5 text-[12.5px] font-medium text-tooltip-fg opacity-0 shadow-[var(--shadow-md)] transition-all duration-150 group-hover/rail:translate-x-0 group-hover/rail:opacity-100 group-hover/rail:delay-150 group-has-[:focus-visible]/rail:translate-x-0 group-has-[:focus-visible]/rail:opacity-100"
      >
        <span
          aria-hidden="true"
          className="absolute -left-1 top-1/2 h-2 w-2 -translate-y-1/2 rotate-45 bg-tooltip-bg"
        />
        <span>{item.label}</span>
        <span className="font-mono text-[11px] opacity-65">{item.shortcut}</span>
      </div>
    </div>
  )
}

export default function App() {
  const [tab, setTab] = useState<Tab>('chat')
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('appearance')
  const [jobs, setJobs] = useState<Job[]>([])
  const [resume, setResume] = useState<ResumeModel | null>(null)
  const [connection, setConnection] = useState<Record<string, string | undefined>>({})
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [pendingJobChat, setPendingJobChat] = useState<PendingJobChat | null>(null)
  const jobChatNonceRef = useRef(0)

  const refreshData = useCallback(async () => {
    try {
      const [list, latest] = await Promise.all([Jobs(200), Resume()])
      setJobs(list ?? [])
      setResume(latest ?? null)
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [])

  const refreshJobs = useCallback(async () => {
    try {
      const list = await Jobs(200)
      setJobs(list ?? [])
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [])

  useEffect(() => {
    void fetchSettings()
      .then((settings) => applyTheme(normalizeTheme(settings.theme)))
      .catch(() => {})
    const off = Events.On(EVENTS.settingsTheme, (payload: any) => {
      const theme = typeof payload?.data === 'string' ? payload.data : typeof payload === 'string' ? payload : ''
      if (theme) applyTheme(normalizeTheme(theme))
    })
    return () => {
      if (typeof off === 'function') off()
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
      if (event.key === '1') {
        event.preventDefault()
        setTab('chat')
      } else if (event.key === '2') {
        event.preventDefault()
        setTab('jobs')
      } else if (event.key === '3') {
        event.preventDefault()
        setTab('resume')
      } else if (event.key === ',') {
        event.preventDefault()
        setTab('settings')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    void Connection()
      .then((info) => setConnection(info ?? {}))
      .catch(() => {})

    void refreshData()
    const timer = setInterval(() => {
      if (!document.hidden) void refreshData()
    }, 10_000)
    const onVisible = () => {
      if (!document.hidden) void refreshData()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [refreshData])

  const openModelSettings = useCallback(() => {
    setSettingsSection('providers')
    setTab('settings')
  }, [])

  const startJobChat = useCallback((job: Job, mode: 'analyze' | 'interview') => {
    jobChatNonceRef.current += 1
    setPendingJobChat({
      jobId: job.id,
      jobTitle: job.title || job.company || '当前岗位',
      mode,
      nonce: jobChatNonceRef.current,
    })
    setTab('chat')
  }, [])

  const handlePendingJobChatConsumed = useCallback((nonce: number) => {
    setPendingJobChat((prev) => (prev?.nonce === nonce ? null : prev))
  }, [])

  // patch 语义：调用方只说自己改了哪几个字段，避免各自用点击时的整份快照回写，
  // 让并发写入（备注 onBlur 与阶段 onClick、生成打招呼语期间改阶段）互相覆盖
  const handleJobUpdated = useCallback((id: string, patch: Partial<Job>) => {
    setJobs((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)))
  }, [])

  return (
    <div className="flex h-full w-full overflow-hidden bg-rail text-[14px] text-body">
      {/* 左侧主图标栏：无垂直边框，顶部留出完整的 macOS 交通灯安全区（52px） */}
      <aside
        aria-label="主导航"
        className="relative z-30 flex w-[58px] shrink-0 select-none flex-col items-center pb-3"
      >
        {/* macOS 交通灯安全区 + 窗口拖拽区 */}
        <div className="h-[52px] w-full shrink-0 [-webkit-app-region:drag]" />

        {/* 品牌图标：与侧栏标题行对齐，位于聊天按钮上方 */}
        <div className="mb-3 flex h-9 w-9 shrink-0 items-center justify-center [-webkit-app-region:drag]">
          <BrandMark size={28} className="drop-shadow-[0_2px_6px_rgba(13,148,136,0.16)]" />
        </div>

        <nav className="flex flex-col items-center gap-1.5">
          {PRIMARY_TABS.map((item) => (
            <RailButton
              key={item.key}
              item={item}
              active={tab === item.key}
              badge={item.key === 'jobs' ? jobs.length : undefined}
              onClick={() => setTab(item.key)}
            />
          ))}
        </nav>

        {/* 中间空白区域可拖拽窗口 */}
        <div className="w-full flex-1 [-webkit-app-region:drag]" />

        {/* 底部对齐：设置 */}
        <div className="flex flex-col items-center pt-2">
          <RailButton item={SETTINGS_TAB} active={tab === 'settings'} onClick={() => setTab('settings')} />
        </div>
      </aside>

      {/* 主内容区域：各视图统一采用「左侧无边框侧栏 + 右侧圆角悬浮工作区」 */}
      <main className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {error && (
          <div className="mr-2 mt-2 shrink-0">
            <Notice>读取本地数据失败：{error}</Notice>
          </div>
        )}

        {/* 聊天页常驻挂载：切走再跳回来要保留草稿与当前会话；
            卸载会注销 chat:event，流式期间的 delta 会直接丢掉 */}
        <div className={cn('min-h-0 flex-1', tab === 'chat' ? 'flex' : 'hidden')}>
          <Chat
            onOpenModelSettings={openModelSettings}
            onOpenResume={() => setTab('resume')}
            pendingJobChat={pendingJobChat}
            onPendingJobChatConsumed={handlePendingJobChatConsumed}
          />
        </div>

        {tab === 'jobs' && (
          <JobsView
            jobs={jobs}
            selectedId={selectedJobId}
            onSelect={setSelectedJobId}
            onStartJobChat={startJobChat}
            onOpenModelSettings={openModelSettings}
            onJobUpdated={handleJobUpdated}
            onRefreshJobs={refreshJobs}
          />
        )}

        {/* 简历页常驻挂载：编辑器草稿与「未保存」标记都在组件内部，
            切 Tab 卸载会直接丢掉未保存的编辑（页内已有拦截，Tab 切换没有） */}
        <div className={cn('min-h-0 flex-1', tab === 'resume' ? 'flex' : 'hidden')}>
          <ResumePage activeResume={resume} onActiveChange={setResume} />
        </div>

        {tab === 'settings' && (
          <Settings
            connection={connection}
            section={settingsSection}
            onSectionChange={setSettingsSection}
          />
        )}
      </main>
    </div>
  )
}
