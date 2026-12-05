/** 窗口主界面：左侧图标栏（聊天 / 岗位 / 简历 + 底部设置），带 hover 提示与快捷键。 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Events } from '@wailsio/runtime'

import { Connection, Jobs, Resume } from '../bindings/bossapp/dataservice'
import type { Job, Resume as ResumeModel } from '../bindings/bossapp/internal/store/models'
import { Settings as fetchSettings } from '../bindings/bossapp/updateapi'
import Chat from './Chat'
import Settings from './Settings'
import { applyTheme, normalizeTheme } from './theme'
import { Badge, Button, EmptyState, Notice, cn } from './ui'
import {
  IconChat,
  IconCheck,
  IconCopy,
  IconExternalLink,
  IconJobs,
  IconResume,
  IconSearch,
  IconSettings,
} from './ui/icons'

type Tab = 'chat' | 'jobs' | 'resume' | 'settings'

interface RailItem {
  key: Tab
  label: string
  shortcut: string
  icon: ReactNode
}

const PRIMARY_TABS: RailItem[] = [
  { key: 'chat', label: '聊天', shortcut: '⌘1', icon: <IconChat size={20} /> },
  { key: 'jobs', label: '岗位', shortcut: '⌘2', icon: <IconJobs size={20} /> },
  { key: 'resume', label: '简历', shortcut: '⌘3', icon: <IconResume size={20} /> },
]

const SETTINGS_TAB: RailItem = {
  key: 'settings',
  label: '设置',
  shortcut: '⌘,',
  icon: <IconSettings size={20} />,
}

function formatRelative(ts: number) {
  if (!ts) return '—'
  const diff = Date.now() - ts
  const minute = 60_000
  const hour = 60 * minute
  const day = 24 * hour
  if (diff < minute) return '刚刚'
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`
  if (diff < 2 * day) return '昨天'
  if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`
  return new Date(ts).toLocaleDateString()
}

function formatTime(ts: number) {
  if (!ts) return '—'
  return new Date(ts).toLocaleString()
}

function isSafeHttpUrl(url?: string): boolean {
  if (!url) return false
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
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
          'relative flex h-10 w-10 items-center justify-center rounded-xl transition-colors duration-150',
          active
            ? 'bg-accent-soft text-accent'
            : 'text-muted hover:bg-surface2 hover:text-body',
        )}
      >
        {item.icon}
        {typeof badge === 'number' && badge > 0 && (
          <span
            aria-hidden="true"
            className={cn(
              'absolute -right-0.5 -top-0.5 flex h-[16px] min-w-[16px] items-center justify-center rounded-full px-1 text-[10px] font-semibold leading-none tabular-nums',
              active ? 'bg-accent text-accent-fg' : 'bg-surface2 text-body2 ring-1 ring-line-strong',
            )}
          >
            {badge > 99 ? '99+' : badge}
          </span>
        )}
      </button>

      {/* Hover / Focus 提示气泡 */}
      <div
        role="tooltip"
        className="pointer-events-none absolute left-[calc(100%+10px)] top-1/2 z-50 flex -translate-y-1/2 translate-x-[-4px] items-center gap-2 whitespace-nowrap rounded-lg bg-tooltip-bg px-2.5 py-1.5 text-[13px] font-medium text-tooltip-fg opacity-0 shadow-[var(--shadow-md)] transition-all duration-150 group-hover/rail:translate-x-0 group-hover/rail:opacity-100 group-focus-within/rail:translate-x-0 group-focus-within/rail:opacity-100"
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
  const [jobs, setJobs] = useState<Job[]>([])
  const [jobQuery, setJobQuery] = useState('')
  const [resume, setResume] = useState<ResumeModel | null>(null)
  const [connection, setConnection] = useState<Record<string, string | undefined>>({})
  const [selected, setSelected] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState('')
  const [error, setError] = useState('')
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    void fetchSettings()
      .then((settings) => applyTheme(normalizeTheme(settings.theme)))
      .catch(() => {})
    const off = Events.On('boss:settings:theme', (payload: any) => {
      const theme = typeof payload?.data === 'string' ? payload.data : typeof payload === 'string' ? payload : ''
      if (theme) applyTheme(normalizeTheme(theme))
    })
    return () => {
      if (typeof off === 'function') off()
      clearTimeout(copyTimerRef.current)
    }
  }, [])

  // 键盘快捷键：⌘1 聊天 / ⌘2 岗位 / ⌘3 简历 / ⌘, 设置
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

    const load = async () => {
      try {
        const [list, latest] = await Promise.all([Jobs(200), Resume()])
        setJobs(list ?? [])
        setResume(latest ?? null)
        setError('')
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      }
    }
    void load()
    const timer = setInterval(() => {
      if (!document.hidden) void load()
    }, 10_000)
    const onVisible = () => {
      if (!document.hidden) void load()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  const filteredJobs = useMemo(() => {
    const q = jobQuery.trim().toLowerCase()
    if (!q) return jobs
    return jobs.filter((job) =>
      [job.title, job.company, job.salary, ...(job.meta ?? [])].some((part) => part?.toLowerCase().includes(q)),
    )
  }, [jobs, jobQuery])

  const current = useMemo(
    () => filteredJobs.find((job) => job.id === selected) ?? filteredJobs[0] ?? null,
    [filteredJobs, selected],
  )

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(id)
      clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => setCopiedId((prev) => (prev === id ? '' : prev)), 1500)
    } catch (err) {
      setError(`复制失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  return (
    <div className="flex h-full w-full overflow-hidden bg-canvas text-[14px] text-body">
      {/* 左侧主图标栏：聊天 / 岗位 / 简历 + 底部对齐设置 */}
      <aside
        aria-label="主导航"
        className="relative z-30 flex w-[72px] shrink-0 select-none flex-col items-center border-r border-line bg-rail pb-3.5"
      >
        {/* macOS 交通灯留白与拖拽区 */}
        <div className="h-[44px] w-full shrink-0 [-webkit-app-region:drag]" />

        <nav className="flex flex-col items-center gap-2 pt-2">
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

        {/* 中间空白区域同样可拖拽窗口 */}
        <div className="w-full flex-1 [-webkit-app-region:drag]" />

        {/* 底部对齐：设置 */}
        <div className="flex flex-col items-center pt-2">
          <RailButton item={SETTINGS_TAB} active={tab === 'settings'} onClick={() => setTab('settings')} />
        </div>
      </aside>

      {/* 主内容区域 */}
      <main className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {error && (
          <div className="border-b border-line bg-canvas px-4 py-2">
            <Notice>读取本地数据失败：{error}</Notice>
          </div>
        )}

        {tab === 'chat' && <Chat />}

        {tab === 'jobs' && (
          <div className="grid min-h-0 flex-1 grid-cols-[320px_1fr]">
            {/* 岗位列表栏 */}
            <aside className="flex min-h-0 flex-col border-r border-line bg-surface/50">
              <div className="flex h-[44px] shrink-0 items-center justify-between border-b border-line px-4 [-webkit-app-region:drag]">
                <div className="flex items-center gap-2">
                  <h1 className="text-[14px] font-semibold text-body">岗位</h1>
                  {jobs.length > 0 && <Badge tone="neutral">{jobs.length}</Badge>}
                </div>
              </div>

              <div className="border-b border-line p-2.5">
                <div className="relative flex items-center">
                  <IconSearch size={15} className="pointer-events-none absolute left-2.5 text-muted" />
                  <input
                    value={jobQuery}
                    onChange={(event) => setJobQuery(event.target.value)}
                    placeholder="搜索岗位、公司或薪资…"
                    className="h-8 w-full rounded-lg border border-line bg-canvas pl-8 pr-2.5 text-[13px]"
                  />
                </div>
              </div>

              <ul className="flex flex-1 flex-col gap-1 overflow-y-auto p-2.5">
                {filteredJobs.length === 0 && (
                  <li className="px-2.5 py-6 text-center text-[13px] text-muted">
                    {jobs.length === 0 ? '还没有岗位记录，在浏览器里浏览几个 BOSS 岗位页会自动同步。' : '没有匹配的岗位。'}
                  </li>
                )}
                {filteredJobs.map((job) => {
                  const active = current?.id === job.id
                  return (
                    <li key={job.id}>
                      <button
                        type="button"
                        onClick={() => setSelected(job.id)}
                        className={cn(
                          'flex w-full flex-col gap-1 rounded-xl border px-3 py-2.5 text-left transition-colors duration-150',
                          active
                            ? 'border-line-strong bg-canvas shadow-[var(--shadow-sm)]'
                            : 'border-transparent hover:bg-surface2/70',
                        )}
                      >
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="truncate text-[14px] font-medium text-body">{job.title || job.url}</span>
                          {job.salary && (
                            <span className="shrink-0 text-[13px] font-semibold text-accent tabular-nums">
                              {job.salary}
                            </span>
                          )}
                        </div>
                        <span className="truncate text-[13px] text-muted">{job.company || '—'}</span>
                        <span className="text-[12px] text-muted/80 tabular-nums">
                          {formatRelative(job.lastSeen)}
                          {job.visits > 1 && ` · 浏览 ${job.visits} 次`}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </aside>

            {/* 岗位详情栏 */}
            <section className="flex min-h-0 flex-col bg-canvas">
              <div className="flex h-[44px] shrink-0 items-center justify-between border-b border-line px-6 [-webkit-app-region:drag]">
                <span className="truncate text-[13px] text-muted">
                  {current ? `最近查看于 ${formatTime(current.lastSeen)}` : '岗位详情'}
                </span>
                {current && (
                  <div className="flex items-center gap-2 [-webkit-app-region:no-drag]">
                    <Button
                      size="sm"
                      onClick={() =>
                        void copyText(
                          `job:${current.id}`,
                          [current.title, current.salary, current.company, current.meta?.join(' · '), '', current.description]
                            .filter(Boolean)
                            .join('\n'),
                        )
                      }
                    >
                      {copiedId === `job:${current.id}` ? (
                        <IconCheck size={13} className="text-success" />
                      ) : (
                        <IconCopy size={13} />
                      )}
                      {copiedId === `job:${current.id}` ? '已复制' : '复制全文'}
                    </Button>
                    {isSafeHttpUrl(current.url) && (
                      <a
                        href={current.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex h-7 items-center gap-1.5 rounded-md bg-accent px-2.5 text-[13px] font-medium text-accent-fg transition-colors hover:bg-accent-hover"
                      >
                        打开原页面
                        <IconExternalLink size={13} />
                      </a>
                    )}
                  </div>
                )}
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto">
                {current ? (
                  <article className="mx-auto flex w-full max-w-[760px] flex-col gap-5 px-8 pb-12 pt-6">
                    <header className="flex flex-col gap-2 border-b border-line pb-5">
                      <div className="flex flex-wrap items-baseline justify-between gap-3">
                        <h2 className="text-[20px] font-semibold leading-snug tracking-[-0.02em] text-body">
                          {current.title || '未命名岗位'}
                        </h2>
                        {current.salary && (
                          <span className="text-[17px] font-semibold text-accent tabular-nums">{current.salary}</span>
                        )}
                      </div>
                      {current.company && <p className="text-[14px] text-body2">{current.company}</p>}
                      {(current.meta ?? []).length > 0 && (
                        <ul className="mt-1 flex flex-wrap gap-1.5">
                          {(current.meta ?? []).map((item) => (
                            <li
                              key={item}
                              className="rounded-md border border-line bg-surface px-2.5 py-0.5 text-[12px] text-muted"
                            >
                              {item}
                            </li>
                          ))}
                        </ul>
                      )}
                    </header>

                    <section className="flex flex-col gap-2">
                      <h3 className="text-[13px] font-semibold text-body2">职位描述</h3>
                      <pre className="whitespace-pre-wrap break-words rounded-xl border border-line bg-surface p-4 font-sans text-[14px] leading-[1.7] text-body">
                        {current.description || '没有存到职位描述。'}
                      </pre>
                    </section>

                    {(current.tags ?? []).length > 0 && (
                      <section className="flex flex-col gap-2">
                        <h3 className="text-[13px] font-semibold text-body2">福利 / 标签</h3>
                        <ul className="flex flex-wrap gap-1.5">
                          {(current.tags ?? []).map((tag) => (
                            <li
                              key={tag}
                              className="rounded-md bg-surface2 px-2.5 py-1 text-[12px] text-body2"
                            >
                              {tag}
                            </li>
                          ))}
                        </ul>
                      </section>
                    )}
                  </article>
                ) : (
                  <EmptyState icon={<IconJobs size={20} />} title="选择左侧岗位查看详情" className="h-full">
                    浏览 BOSS 直聘岗位详情页时，扩展会自动将职位描述、薪资与公司信息同步到这里。
                  </EmptyState>
                )}
              </div>
            </section>
          </div>
        )}

        {tab === 'resume' && (
          <div className="flex min-h-0 flex-1 flex-col bg-canvas">
            <div className="flex h-[44px] shrink-0 items-center justify-between border-b border-line px-6 [-webkit-app-region:drag]">
              <div className="flex items-center gap-2">
                <h1 className="text-[14px] font-semibold text-body">简历</h1>
                {resume && (
                  <span className="text-[12px] text-muted tabular-nums">
                    同步于 {formatTime(resume.syncedAt)}
                  </span>
                )}
              </div>
              {resume && (
                <div className="[-webkit-app-region:no-drag]">
                  <Button
                    size="sm"
                    onClick={() =>
                      void copyText(
                        'resume',
                        [
                          resume.name,
                          [resume.phone, resume.email].filter(Boolean).join(' · '),
                          '',
                          ...(resume.sections?.length
                            ? resume.sections.map((s) => `## ${s.label}\n${s.text}`)
                            : [resume.text]),
                        ]
                          .filter(Boolean)
                          .join('\n'),
                      )
                    }
                  >
                    {copiedId === 'resume' ? <IconCheck size={13} className="text-success" /> : <IconCopy size={13} />}
                    {copiedId === 'resume' ? '已复制' : '复制全文'}
                  </Button>
                </div>
              )}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto">
              {resume ? (
                <div className="mx-auto flex w-full max-w-[760px] flex-col gap-5 px-8 pb-12 pt-6">
                  <header className="flex flex-col gap-1.5 border-b border-line pb-5">
                    <h2 className="text-[20px] font-semibold leading-snug tracking-[-0.02em] text-body">
                      {resume.name || '我的简历'}
                    </h2>
                    <p className="text-[14px] text-muted">
                      {[resume.phone, resume.email].filter(Boolean).join(' · ') || '本地简历快照'}
                    </p>
                  </header>

                  {(resume.sections ?? []).length > 0 ? (
                    <div className="flex flex-col gap-4">
                      {(resume.sections ?? []).map((section) => (
                        <section key={section.key} className="flex flex-col gap-2">
                          <h3 className="text-[13px] font-semibold text-body2">{section.label}</h3>
                          <pre className="whitespace-pre-wrap break-words rounded-xl border border-line bg-surface p-4 font-sans text-[14px] leading-[1.7] text-body">
                            {section.text}
                          </pre>
                        </section>
                      ))}
                    </div>
                  ) : (
                    <pre className="whitespace-pre-wrap break-words rounded-xl border border-line bg-surface p-4 font-sans text-[14px] leading-[1.7] text-body">
                      {resume.text}
                    </pre>
                  )}
                </div>
              ) : (
                <EmptyState icon={<IconResume size={20} />} title="还没有简历快照" className="h-full">
                  在浏览器打开 BOSS 直聘的「在线简历」页面，并在侧边栏点击「同步简历」，即可在此查看并用于生成打招呼语。
                </EmptyState>
              )}
            </div>
          </div>
        )}

        {tab === 'settings' && <Settings connection={connection} />}
      </main>
    </div>
  )
}
