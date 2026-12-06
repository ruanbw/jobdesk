/** 窗口主界面：无边框 macOS Chrome（左侧图标栏 + 上下文侧栏）+ 悬浮主工作区。 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Events } from '@wailsio/runtime'

import { Connection, Jobs, Resume } from '../bindings/bossapp/dataservice'
import type { Job, Resume as ResumeModel } from '../bindings/bossapp/internal/store/models'
import { Settings as fetchSettings } from '../bindings/bossapp/updateapi'
import Chat, { type PendingJobChat } from './Chat'
import Settings, { type SettingsSection } from './Settings'
import { applyTheme, normalizeTheme } from './theme'
import { Badge, Button, EmptyState, Notice, cn } from './ui'
import {
  BrandMark,
  IconBrain,
  IconChat,
  IconCheck,
  IconCopy,
  IconExternalLink,
  IconJobs,
  IconResume,
  IconSearch,
  IconSettings,
  IconSparkles,
  IconX,
} from './ui/icons'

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
  const [jobQuery, setJobQuery] = useState('')
  const [resume, setResume] = useState<ResumeModel | null>(null)
  const [activeResumeSection, setActiveResumeSection] = useState<string>('')
  const [connection, setConnection] = useState<Record<string, string | undefined>>({})
  const [selected, setSelected] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState('')
  const [error, setError] = useState('')
  const [pendingJobChat, setPendingJobChat] = useState<PendingJobChat | null>(null)
  const jobChatNonceRef = useRef(0)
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

  const openModelSettings = () => {
    setSettingsSection('providers')
    setTab('settings')
  }

  const startJobChat = (job: Job, mode: 'analyze' | 'interview') => {
    jobChatNonceRef.current += 1
    setPendingJobChat({
      jobId: job.id,
      jobTitle: job.title || job.company || '当前岗位',
      mode,
      nonce: jobChatNonceRef.current,
    })
    setTab('chat')
  }

  const handlePendingJobChatConsumed = useCallback((nonce: number) => {
    setPendingJobChat((prev) => (prev?.nonce === nonce ? null : prev))
  }, [])

  const jumpToResumeSection = (key: string) => {
    setActiveResumeSection(key)
    const el = document.getElementById(`resume-section-${key}`)
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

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

        {tab === 'chat' && (
          <Chat
            onOpenModelSettings={openModelSettings}
            onOpenResume={() => setTab('resume')}
            pendingJobChat={pendingJobChat}
            onPendingJobChatConsumed={handlePendingJobChatConsumed}
          />
        )}

        {tab === 'jobs' && (
          <div className="flex min-h-0 flex-1">
            {/* 岗位列表侧栏 */}
            <aside className="flex w-[284px] shrink-0 flex-col pr-2">
              <div className="h-[52px] shrink-0 [-webkit-app-region:drag]" />

              <div className="flex h-9 shrink-0 items-center justify-between px-3">
                <div className="flex items-center gap-2">
                  <h1 className="text-[14px] font-semibold text-body">岗位</h1>
                  {jobs.length > 0 && <Badge tone="neutral">{jobs.length}</Badge>}
                </div>
              </div>

              <div className="px-2 pb-2 pt-1">
                <div className="relative flex items-center">
                  <IconSearch size={14} className="pointer-events-none absolute left-2.5 text-muted" />
                  <input
                    value={jobQuery}
                    onChange={(event) => setJobQuery(event.target.value)}
                    placeholder="搜索岗位、公司或薪资…"
                    className="h-8 w-full rounded-xl border border-transparent bg-chrome-subtle pl-8 pr-7 text-[13px] text-body transition-all placeholder:text-muted/75 hover:bg-chrome-hover focus:border-accent/40 focus:bg-canvas focus:ring-2 focus:ring-accent/20 focus:outline-none"
                  />
                  {jobQuery && (
                    <button
                      type="button"
                      aria-label="清空搜索"
                      onClick={() => setJobQuery('')}
                      className="absolute right-1.5 flex h-5 w-5 items-center justify-center rounded-md text-muted hover:bg-surface-hover hover:text-body"
                    >
                      <IconX size={12} />
                    </button>
                  )}
                </div>
              </div>

              <ul className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-3">
                {filteredJobs.length === 0 && (
                  <li className="px-3 py-8 text-center text-[13px] leading-relaxed text-muted">
                    {jobs.length === 0
                      ? '还没有岗位记录，在浏览器里浏览 BOSS 岗位页会自动同步。'
                      : '没有匹配的岗位。'}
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
                          'flex w-full flex-col gap-1 rounded-xl px-3 py-2.5 text-left transition-all duration-150',
                          active
                            ? 'bg-canvas shadow-[var(--shadow-xs)]'
                            : 'hover:bg-chrome-subtle',
                        )}
                      >
                        <div className="flex items-baseline justify-between gap-2">
                          <span className={cn('truncate text-[13.5px]', active ? 'font-semibold text-body' : 'font-medium text-body')}>
                            {job.title || job.url}
                          </span>
                          {job.salary && (
                            <span className="shrink-0 text-[12.5px] font-semibold text-accent tabular-nums">
                              {job.salary}
                            </span>
                          )}
                        </div>
                        <span className="truncate text-[12.5px] text-muted">{job.company || '—'}</span>
                        <span className="text-[11.5px] text-muted/75 tabular-nums">
                          {formatRelative(job.lastSeen)}
                          {job.visits > 1 && ` · 浏览 ${job.visits} 次`}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </aside>

            {/* 岗位详情悬浮工作区 */}
            <section className="ui-sheet my-2 mr-2 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[14px]">
              <header className="flex h-[44px] shrink-0 items-center justify-between gap-3 px-6 [-webkit-app-region:drag]">
                <span className="min-w-0 truncate text-[12.5px] text-muted tabular-nums">
                  {current ? `最近查看于 ${formatTime(current.lastSeen)}` : '岗位详情'}
                </span>
                {current && (
                  <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
                    <Button size="sm" variant="ghost" onClick={() => startJobChat(current, 'analyze')}>
                      <IconSparkles size={13} className="text-accent" />
                      AI 分析岗位
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => startJobChat(current, 'interview')}>
                      <IconBrain size={13} />
                      模拟面试
                    </Button>
                    <Button
                      size="sm"
                      variant="subtle"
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
                        className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-accent px-2.5 text-[13px] font-medium text-accent-fg shadow-[var(--shadow-xs)] transition-colors hover:bg-accent-hover"
                      >
                        打开原页面
                        <IconExternalLink size={13} />
                      </a>
                    )}
                  </div>
                )}
              </header>

              <div className="min-h-0 flex-1 overflow-y-auto">
                {current ? (
                  <article className="mx-auto flex w-full max-w-[720px] flex-col gap-6 px-9 pb-14 pt-4">
                    <header className="flex flex-col gap-2">
                      <div className="flex flex-wrap items-baseline justify-between gap-3">
                        <h2 className="text-[21px] font-semibold leading-snug tracking-[-0.02em] text-body">
                          {current.title || '未命名岗位'}
                        </h2>
                        {current.salary && (
                          <span className="text-[18px] font-semibold text-accent tabular-nums">{current.salary}</span>
                        )}
                      </div>
                      {current.company && <p className="text-[14.5px] text-body2">{current.company}</p>}
                      {(current.meta ?? []).length > 0 && (
                        <ul className="mt-1 flex flex-wrap gap-1.5">
                          {(current.meta ?? []).map((item) => (
                            <li
                              key={item}
                              className="rounded-lg bg-surface2/80 px-2.5 py-1 text-[12px] text-body2"
                            >
                              {item}
                            </li>
                          ))}
                        </ul>
                      )}
                    </header>

                    <section className="flex flex-col gap-2.5">
                      <h3 className="text-[13px] font-semibold text-body2">职位描述</h3>
                      <pre className="whitespace-pre-wrap break-words rounded-2xl bg-surface p-5 font-sans text-[14px] leading-[1.75] text-body">
                        {current.description || '没有存到职位描述。'}
                      </pre>
                    </section>

                    {(current.tags ?? []).length > 0 && (
                      <section className="flex flex-col gap-2.5">
                        <h3 className="text-[13px] font-semibold text-body2">福利 / 标签</h3>
                        <ul className="flex flex-wrap gap-1.5">
                          {(current.tags ?? []).map((tag) => (
                            <li
                              key={tag}
                              className="rounded-lg bg-surface px-2.5 py-1 text-[12.5px] text-body2"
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
          <div className="flex min-h-0 flex-1">
            {/* 简历目录侧栏：与其他标签页保持完全一致的窗口几何与交通灯留白 */}
            <aside className="flex w-[224px] shrink-0 flex-col pr-2">
              <div className="h-[52px] shrink-0 [-webkit-app-region:drag]" />

              <div className="flex h-9 shrink-0 items-center justify-between px-3">
                <h1 className="text-[14px] font-semibold text-body">简历</h1>
              </div>

              <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-2 pb-4 pt-1">
                {resume ? (
                  <>
                    <div className="flex flex-col gap-1 rounded-xl bg-chrome-subtle px-3 py-2.5">
                      <span className="truncate text-[13.5px] font-semibold text-body">
                        {resume.name || '我的简历'}
                      </span>
                      {(resume.phone || resume.email) && (
                        <span className="truncate text-[12px] text-muted">
                          {[resume.phone, resume.email].filter(Boolean).join(' · ')}
                        </span>
                      )}
                      <span className="pt-0.5 text-[11.5px] text-muted/80 tabular-nums">
                        同步于 {formatRelative(resume.syncedAt)}
                      </span>
                    </div>

                    {(resume.sections ?? []).length > 0 && (
                      <nav aria-label="简历目录" className="flex flex-col gap-0.5">
                        <span className="px-2.5 pb-1 text-[11.5px] font-medium text-muted">章节目录</span>
                        {(resume.sections ?? []).map((section) => {
                          const active = activeResumeSection === section.key
                          return (
                            <button
                              key={section.key}
                              type="button"
                              onClick={() => jumpToResumeSection(section.key)}
                              className={cn(
                                'flex h-8 items-center rounded-lg px-2.5 text-left text-[13px] transition-colors',
                                active
                                  ? 'bg-canvas font-medium text-body shadow-[var(--shadow-xs)]'
                                  : 'text-muted hover:bg-chrome-subtle hover:text-body',
                              )}
                            >
                              <span className="truncate">{section.label}</span>
                            </button>
                          )
                        })}
                      </nav>
                    )}
                  </>
                ) : (
                  <p className="px-2.5 py-2 text-[12.5px] leading-relaxed text-muted">
                    暂未同步简历。在 BOSS 直聘「在线简历」页点击浏览器扩展中的「同步简历」即可导入。
                  </p>
                )}
              </div>
            </aside>

            {/* 简历详情悬浮工作区 */}
            <section className="ui-sheet my-2 mr-2 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[14px]">
              <header className="flex h-[44px] shrink-0 items-center justify-between px-6 [-webkit-app-region:drag]">
                <span className="text-[12.5px] text-muted tabular-nums">
                  {resume ? `快照同步于 ${formatTime(resume.syncedAt)}` : '在线简历快照'}
                </span>
                {resume && (
                  <div className="[-webkit-app-region:no-drag]">
                    <Button
                      size="sm"
                      variant="subtle"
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
              </header>

              <div className="min-h-0 flex-1 overflow-y-auto">
                {resume ? (
                  <div className="mx-auto flex w-full max-w-[720px] flex-col gap-6 px-9 pb-14 pt-4">
                    <header className="flex flex-col gap-1.5">
                      <h2 className="text-[21px] font-semibold leading-snug tracking-[-0.02em] text-body">
                        {resume.name || '我的简历'}
                      </h2>
                      <p className="text-[14px] text-muted">
                        {[resume.phone, resume.email].filter(Boolean).join(' · ') || '本地简历快照'}
                      </p>
                    </header>

                    {(resume.sections ?? []).length > 0 ? (
                      <div className="flex flex-col gap-5">
                        {(resume.sections ?? []).map((section) => (
                          <section
                            key={section.key}
                            id={`resume-section-${section.key}`}
                            className="flex scroll-mt-5 flex-col gap-2"
                          >
                            <h3 className="text-[13px] font-semibold text-body2">{section.label}</h3>
                            <pre className="whitespace-pre-wrap break-words rounded-2xl bg-surface p-5 font-sans text-[14px] leading-[1.75] text-body">
                              {section.text}
                            </pre>
                          </section>
                        ))}
                      </div>
                    ) : (
                      <pre className="whitespace-pre-wrap break-words rounded-2xl bg-surface p-5 font-sans text-[14px] leading-[1.75] text-body">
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
            </section>
          </div>
        )}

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
