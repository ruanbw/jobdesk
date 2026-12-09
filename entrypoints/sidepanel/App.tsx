import { useMemo, useState } from 'react'

import { jobId } from '@/lib/jobdesk/url.ts'
import { Diagnose } from './components/Diagnose.tsx'
import { HistoryView } from './components/HistoryView.tsx'
import { JobView } from './components/JobView.tsx'
import { ResumeView } from './components/ResumeView.tsx'
import { SyncBanner } from './components/SyncBanner.tsx'
import { useActiveJob } from './hooks/useActiveJob.ts'
import { useJobs } from './hooks/useJobs.ts'
import { useModelStatus } from './hooks/useModelStatus.ts'
import { useResume } from './hooks/useResume.ts'
import { useSyncState } from './hooks/useSyncState.ts'
import { Badge, Button, cn } from './ui'
import { BrandMark, IconRefresh, IconSettings } from './ui/icons.tsx'

type View = 'current' | 'history' | 'mine'

export default function App() {
  const { job, status, refresh } = useActiveJob()
  const { jobs, loading: jobsLoading, offline: jobsOffline, pending, refresh: refreshJobs } = useJobs()
  const { resume, notice, syncing, offline: resumeOffline, sync } = useResume()
  const { ready: modelReady, offline: modelOffline } = useModelStatus()
  const { state: syncState, retrying, retry, retryError } = useSyncState()
  const [view, setView] = useState<View>('current')

  const savedJob = useMemo(() => {
    if (!job?.url) return null
    const id = jobId(job.url)
    return jobs.find((item) => item.id === id) ?? null
  }, [job?.url, jobs])

  const currentView =
    status === 'ready' && job ? (
      <JobView
        key={job.url}
        job={job}
        savedJob={savedJob}
        onRefresh={() => void refresh()}
        onGenerated={() => void refreshJobs()}
        modelReady={modelReady}
        modelOffline={modelOffline}
      />
    ) : (
      <div className="flex flex-col items-start gap-3 rounded-xl border border-line bg-surface p-4 text-[14px] text-muted">
        {status === 'loading' && <p>正在读取当前页面岗位信息…</p>}
        {status === 'not-job-page' && (
          <p className="leading-relaxed">
            当前标签页不是 BOSS 直聘 / 猎聘 / 智联招聘的岗位详情页。打开任意岗位页后，这里会自动提取职位描述并同步到桌面端。
          </p>
        )}
        {status === 'no-data' && (
          <p className="leading-relaxed">
            已在岗位页，但暂未提取到职位描述。页面可能仍在加载，可点击下方按钮重新读取。
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <Button variant="primary" onClick={() => void refresh()}>
            <IconRefresh size={14} />
            重新读取
          </Button>
          {status !== 'loading' && <Diagnose />}
        </div>
      </div>
    )

  return (
    <div className="flex min-h-full flex-col bg-canvas text-[14px] text-body">
      {/* 顶部栏：品牌标识 + 分段导航 + 扩展设置入口 */}
      <header className="sticky top-0 z-20 flex items-center gap-2 border-b border-line bg-canvas/95 px-3.5 py-2.5 backdrop-blur-sm">
        <BrandMark size={24} className="shrink-0" />

        <nav className="flex flex-1 gap-1 rounded-lg border border-line bg-surface p-0.5" aria-label="侧边栏导航">
          {(
            [
              { key: 'current', label: '当前岗位' },
              { key: 'history', label: '历史', count: jobs.length },
              { key: 'mine', label: '我的' },
            ] as const
          ).map((item) => {
            const active = view === item.key
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => {
                  setView(item.key)
                  if (item.key === 'history') void refreshJobs()
                }}
                className={cn(
                  'flex h-7 flex-1 items-center justify-center gap-1.5 rounded-md px-2 text-[13px] transition-colors duration-150',
                  active
                    ? 'bg-canvas font-medium text-body shadow-[var(--shadow-sm)]'
                    : 'text-muted hover:text-body',
                )}
              >
                <span>{item.label}</span>
                {'count' in item && item.count > 0 && (
                  <Badge tone={active ? 'accent' : 'neutral'} className="px-1.5 text-[11px]">
                    {item.count > 99 ? '99+' : item.count}
                  </Badge>
                )}
              </button>
            )
          })}
        </nav>

        <Button
          size="icon"
          variant="subtle"
          title="扩展设置"
          aria-label="打开扩展设置"
          onClick={() => void browser.runtime.openOptionsPage().catch(() => {})}
        >
          <IconSettings size={16} />
        </Button>
      </header>

      <main className="flex flex-1 flex-col gap-4 px-4 pb-4 pt-3.5">
        <SyncBanner
          state={syncState}
          retrying={retrying}
          retryError={retryError}
          onRetry={() => {
            // 无论重试成功与否都刷新岗位列表：失败时状态横幅会给出原因，列表不该停在旧数据
            void retry().finally(() => void refreshJobs())
          }}
        />

        {view === 'current' && currentView}
        {view === 'history' && (
          <HistoryView
            jobs={jobs}
            loading={jobsLoading}
            offline={jobsOffline}
            pending={pending}
            onOpen={(url) => void browser.tabs.create({ url }).catch(() => {})}
          />
        )}
        {view === 'mine' && (
          <ResumeView
            resume={resume}
            notice={notice}
            syncing={syncing}
            offline={resumeOffline}
            onSync={() => void sync()}
          />
        )}
      </main>
    </div>
  )
}
