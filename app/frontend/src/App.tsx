import { useCallback, useEffect, useRef, useState } from 'react'
import { Events } from '@wailsio/runtime'

import { Connection, Jobs, Resume } from '../bindings/jobdesk/dataservice'
import type { Job, Resume as ResumeModel } from '../bindings/jobdesk/internal/store/models'
import { Settings as fetchSettings } from '../bindings/jobdesk/updateapi'
import Chat, { type PendingJobChat, type PendingJobMention } from './Chat'
import JobsView from './JobsView'
import ResumePage from './ResumePage'
import Settings, { type SettingsSection } from './Settings'
import { applyTheme, normalizeTheme } from './theme'
import { Notice, cn } from './ui'
import { NavRailContext, type Tab } from './NavRail'
import { TrafficLights } from './ui/TrafficLights'
import { EVENTS } from './events'

export default function App() {
  const [tab, setTab] = useState<Tab>('chat')
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('appearance')
  const [jobs, setJobs] = useState<Job[]>([])
  const [resume, setResume] = useState<ResumeModel | null>(null)
  const [connection, setConnection] = useState<Record<string, string | undefined>>({})
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [pendingJobChat, setPendingJobChat] = useState<PendingJobChat | null>(null)
  const [pendingJobMention, setPendingJobMention] = useState<PendingJobMention | null>(null)
  const jobChatNonceRef = useRef(0)
  const jobMentionNonceRef = useRef(0)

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

  // 岗位列表/详情页的「@ 提问」：新建岗位会话，把岗位放进输入框等用户提问
  const mentionJobChat = useCallback((job: Job) => {
    jobMentionNonceRef.current += 1
    setPendingJobMention({
      jobId: job.id,
      jobTitle: job.title || job.company || '目标岗位',
      company: job.company,
      nonce: jobMentionNonceRef.current,
    })
    setTab('chat')
  }, [])

  const handlePendingJobMentionConsumed = useCallback((nonce: number) => {
    setPendingJobMention((prev) => (prev?.nonce === nonce ? null : prev))
  }, [])

  // patch 语义：调用方只说自己改了哪几个字段，避免各自用点击时的整份快照回写，
  // 让并发写入（备注 onBlur 与阶段 onClick、生成打招呼语期间改阶段）互相覆盖
  const handleJobUpdated = useCallback((id: string, patch: Partial<Job>) => {
    setJobs((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)))
  }, [])

  return (
    <NavRailContext.Provider value={{ tab, onTab: setTab, jobCount: jobs.length }}>
      <div className="relative flex h-full w-full overflow-hidden bg-canvas text-[14px] text-body">
        <TrafficLights className="absolute left-5 top-[14px] z-40" />

        <main className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          {error && (
            <div className="mx-2 mt-2 shrink-0">
              <Notice>读取本地数据失败：{error}</Notice>
            </div>
          )}

          {/* 聊天页常驻挂载：切走再跳回来要保留草稿与当前会话；
              卸载会注销 chat:event，流式期间的 delta 会直接丢掉 */}
          <div className={cn('min-h-0 flex-1', tab === 'chat' ? 'flex' : 'hidden')}>
            <Chat
              onOpenModelSettings={openModelSettings}
              jobs={jobs}
              pendingJobChat={pendingJobChat}
              onPendingJobChatConsumed={handlePendingJobChatConsumed}
              pendingJobMention={pendingJobMention}
              onPendingJobMentionConsumed={handlePendingJobMentionConsumed}
            />
          </div>

          {tab === 'jobs' && (
            <JobsView
              jobs={jobs}
              selectedId={selectedJobId}
              onSelect={setSelectedJobId}
              onStartJobChat={startJobChat}
              onMentionJobChat={mentionJobChat}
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
    </NavRailContext.Provider>
  )
}
