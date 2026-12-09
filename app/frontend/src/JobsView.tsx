import { useEffect, useMemo, useRef, useState } from 'react'

import { Window } from '@wailsio/runtime'

import { GenerateGreetingWithOptions } from '../bindings/jobdesk/dataservice'
import type { Assessment, Options as GreetOptions } from '../bindings/jobdesk/internal/greet/models'
import type { Job } from '../bindings/jobdesk/internal/store/models'
import { Settings as fetchSettings } from '../bindings/jobdesk/updateapi'
import { Badge, Button, EmptyState, Notice, SourceBadge, cn } from './ui'
import { SidebarFrame } from './SidebarFrame'
import JobBoard from './JobBoard'
import JobProgress, { STAGE_OPTIONS, stageMeta } from './JobProgress'
import {
  IconAlert,
  IconBrain,
  IconChat,
  IconCheck,
  IconCopy,
  IconExternalLink,
  IconJobs,
  IconSearch,
  IconSparkles,
  IconX,
} from './ui/icons'

type MatchFilter = 'all' | 'high' | 'medium' | 'low' | 'unassessed'
type SortMode = 'recent' | 'match'
type ViewMode = 'list' | 'board'
type StageFilter = 'all' | 'active' | 'saved' | 'greeted' | 'applied' | 'interviewing' | 'offer' | 'rejected' | 'ignored'
type GreetTone = '' | 'professional' | 'enthusiastic' | 'concise' | 'story'

interface GeneratedEntry {
  variants: string[]
  activeVariant: number
  assessment: Assessment | null
  violations: string[]
  assessFailed: boolean
  updatedAt: number
}

const MATCH_FILTERS: { value: MatchFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'high', label: '高匹配' },
  { value: 'medium', label: '方向相关' },
  { value: 'low', label: '跨栈' },
  { value: 'unassessed', label: '未评估' },
]

const TONE_PILLS: { value: GreetTone; label: string }[] = [
  { value: '', label: '默认' },
  { value: 'professional', label: '专业' },
  { value: 'enthusiastic', label: '积极' },
  { value: 'concise', label: '精炼' },
  { value: 'story', label: '成果' },
]

function matchRank(level?: string): number {
  if (level === 'high') return 3
  if (level === 'medium') return 2
  if (level === 'low') return 1
  return 0
}

function matchBadgeMeta(level?: string): {
  shortLabel: string
  detailLabel: string
  tone: 'success' | 'accent' | 'danger'
} | null {
  if (level === 'high') return { shortLabel: '高匹配', detailLabel: '匹配度高', tone: 'success' }
  if (level === 'medium') return { shortLabel: '方向相关', detailLabel: '方向相关', tone: 'accent' }
  if (level === 'low') return { shortLabel: '跨栈', detailLabel: '技术栈差距较大', tone: 'danger' }
  return null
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

export default function JobsView({
  jobs,
  selectedId,
  onSelect,
  onStartJobChat,
  onMentionJobChat,
  onOpenModelSettings,
  onJobUpdated,
  onRefreshJobs,
}: {
  jobs: Job[]
  selectedId: string | null
  onSelect: (id: string) => void
  onStartJobChat: (job: Job, mode: 'analyze' | 'interview') => void
  onMentionJobChat: (job: Job) => void
  onOpenModelSettings: () => void
  onJobUpdated: (id: string, patch: Partial<Job>) => void
  onRefreshJobs: () => Promise<void>
}) {
  const [jobQuery, setJobQuery] = useState('')
  const [matchFilter, setMatchFilter] = useState<MatchFilter>('all')
  const [sortMode, setSortMode] = useState<SortMode>('recent')
  const [viewMode, setViewMode] = useState<ViewMode>('list')
  const [stageFilter, setStageFilter] = useState<StageFilter>('all')
  const [copiedId, setCopiedId] = useState('')
  const [copyError, setCopyError] = useState('')

  const [tone, setTone] = useState<GreetTone>('')
  const [multiVariant, setMultiVariant] = useState(false)
  const [variantTouched, setVariantTouched] = useState(false)
  const [generatedByJob, setGeneratedByJob] = useState<Record<string, GeneratedEntry>>({})
  const [busyJobs, setBusyJobs] = useState<Record<string, boolean>>({})
  const [errorByJob, setErrorByJob] = useState<Record<string, string>>({})

  const mountedRef = useRef(true)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    mountedRef.current = true
    void fetchSettings()
      .then((settings) => {
        if (!mountedRef.current || !settings?.greetPrefs) return
        setMultiVariant((settings.greetPrefs.defaultVariants ?? 1) > 1)
      })
      .catch(() => {})
    return () => {
      mountedRef.current = false
      clearTimeout(copyTimerRef.current)
    }
  }, [])

  const filteredJobs = useMemo(() => {
    const q = jobQuery.trim().toLowerCase()
    const matched = jobs.filter((job) => {
      const level = job.matchLevel || ''
      if (matchFilter === 'unassessed') {
        if (level !== '') return false
      } else if (matchFilter !== 'all') {
        if (level !== matchFilter) return false
      }
      const stage = job.stage || ''
      if (stageFilter === 'active') {
        // 「进行中」不含已拒绝/不合适（它们有各自的分类）
        if (!stage || stage === 'ignored' || stage === 'rejected') return false
      } else if (stageFilter !== 'all') {
        if (stage !== stageFilter) return false
      }
      if (!q) return true
      return [job.title, job.company, job.salary, ...(job.meta ?? [])].some((part) =>
        part?.toLowerCase().includes(q),
      )
    })

    if (sortMode === 'match') {
      return [...matched].sort((a, b) => {
        const diff = matchRank(b.matchLevel) - matchRank(a.matchLevel)
        if (diff !== 0) return diff
        return (b.lastSeen || 0) - (a.lastSeen || 0)
      })
    }
    return matched
  }, [jobs, jobQuery, matchFilter, sortMode, stageFilter])

  const current = useMemo(
    () => filteredJobs.find((job) => job.id === selectedId) ?? filteredJobs[0] ?? null,
    [filteredJobs, selectedId],
  )

  const copyText = async (id: string, text: string) => {
    if (!text) return
    setCopyError('')
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(id)
      clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => {
        if (mountedRef.current) {
          setCopiedId((prev) => (prev === id ? '' : prev))
        }
      }, 1500)
    } catch (err) {
      setCopyError(`复制失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const generateGreeting = async (target: Job) => {
    const targetId = target.id
    setBusyJobs((prev) => ({ ...prev, [targetId]: true }))
    setErrorByJob((prev) => {
      const next = { ...prev }
      delete next[targetId]
      return next
    })
    try {
      const opts: GreetOptions = {}
      if (tone) opts.tone = tone
      if (multiVariant) {
        opts.variants = 3
      } else if (variantTouched) {
        opts.variants = 1
      }

      const result = await GenerateGreetingWithOptions(target, opts)
      if (!mountedRef.current) return

      const nextVariants = (result.variants ?? []).filter((item) => Boolean(item?.trim()))
      const primary = result.text?.trim() || nextVariants[0] || ''
      if (!primary) {
        setErrorByJob((prev) => ({
          ...prev,
          [targetId]: '模型没有返回可用内容，请检查「设置 → 模型提供商」配置。',
        }))
        return
      }

      const now = Date.now()
      const assessment: Assessment | null = result.assessment?.level
        ? {
            level: result.assessment.level,
            gaps: result.assessment.gaps ?? [],
            transferable: result.assessment.transferable ?? [],
          }
        : null

      setGeneratedByJob((prev) => ({
        ...prev,
        [targetId]: {
          variants: nextVariants.length > 0 ? nextVariants : [primary],
          activeVariant: 0,
          assessment,
          violations: result.violations ?? [],
          assessFailed: Boolean(result.assessment?.failed),
          updatedAt: now,
        },
      }))

      onJobUpdated(target.id, {
        matchLevel: assessment?.level || target.matchLevel,
        matchGaps: assessment?.gaps ?? target.matchGaps,
        matchTransferable: assessment?.transferable ?? target.matchTransferable,
        lastGreeting: primary,
        greetingUpdatedAt: now,
      })
      void onRefreshJobs()
    } catch (err) {
      if (!mountedRef.current) return
      const msg = err instanceof Error ? err.message : String(err)
      setErrorByJob((prev) => ({ ...prev, [targetId]: msg || '生成失败，请稍后重试' }))
    } finally {
      if (mountedRef.current) {
        setBusyJobs((prev) => ({ ...prev, [targetId]: false }))
      }
    }
  }

  // 当前岗位展示的评估、招呼语与状态（优先采用本次会话的多版本缓存，否则自动回显数据库持久化记录）
  const cached = current ? generatedByJob[current.id] : undefined
  const activeVariants = useMemo(() => {
    if (!current) return []
    if (cached && cached.variants.length > 0) return cached.variants
    const saved = current.lastGreeting?.trim()
    return saved ? [saved] : []
  }, [current, cached])

  const activeVariantIdx = cached ? Math.min(cached.activeVariant, Math.max(activeVariants.length - 1, 0)) : 0
  const activeGreeting = activeVariants[activeVariantIdx] ?? ''

  const activeAssessment: Assessment | null = useMemo(() => {
    if (!current) return null
    if (cached?.assessment) return cached.assessment
    if (!current.matchLevel) return null
    return {
      level: current.matchLevel,
      gaps: current.matchGaps ?? [],
      transferable: current.matchTransferable ?? [],
    }
  }, [current, cached])

  const activeViolations = cached?.violations ?? []
  const activeGreetingUpdatedAt = cached?.updatedAt || current?.greetingUpdatedAt || 0
  const isBusy = current ? Boolean(busyJobs[current.id]) : false
  const currentError = current ? errorByJob[current.id] || '' : ''
  const assessmentMeta = matchBadgeMeta(activeAssessment?.level)

  const viewToggle = (
    <div
      role="radiogroup"
      aria-label="岗位视图"
      className="inline-flex items-center gap-0.5 rounded-lg bg-chrome-subtle p-0.5 [--wails-draggable:no-drag]"
    >
      {(
        [
          { value: 'list', label: '列表' },
          { value: 'board', label: '看板' },
        ] as const
      ).map((opt) => {
        const active = viewMode === opt.value
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => setViewMode(opt.value)}
            className={cn(
              'rounded-md px-2 py-0.5 text-[11px] transition-all duration-150',
              active
                ? 'bg-canvas font-medium text-body shadow-[var(--shadow-xs)]'
                : 'text-muted hover:text-body',
            )}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )

  // 搜索 + 匹配度 / 阶段筛选（列表与看板共用）
  const sidebarFilters = (
    <div className="flex flex-col gap-2 px-2 pb-2 pt-1">
      <div className="relative flex items-center">
        <IconSearch size={14} className="pointer-events-none absolute left-2.5 text-muted" />
        <input
          value={jobQuery}
          onChange={(event) => setJobQuery(event.target.value)}
          aria-label="搜索岗位、公司或薪资"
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

      {/* 匹配度筛选胶囊 */}
      <div className="flex flex-wrap items-center gap-1" role="radiogroup" aria-label="按匹配度筛选">
        {MATCH_FILTERS.map((item) => {
          const active = matchFilter === item.value
          return (
            <button
              key={item.value}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => setMatchFilter(item.value)}
              className={cn(
                'h-[22px] rounded-full px-2 text-[11.5px] transition-all duration-150',
                active
                  ? 'bg-accent font-medium text-accent-fg shadow-[var(--shadow-xs)]'
                  : 'bg-chrome-subtle text-muted hover:bg-chrome-hover hover:text-body',
              )}
            >
              {item.label}
            </button>
          )
        })}
      </div>

      {/* 求职阶段筛选 */}
      <div className="flex flex-wrap items-center gap-1" role="radiogroup" aria-label="按求职阶段筛选">
        {(
          [
            { value: 'all', label: '全部阶段' },
            { value: 'active', label: '进行中' },
            ...STAGE_OPTIONS.filter((item) => item.value !== '').map((item) => ({
              value: item.value,
              label: item.label,
            })),
          ] as { value: StageFilter; label: string }[]
        ).map((item) => {
          const active = stageFilter === item.value
          return (
            <button
              key={item.value}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => setStageFilter(item.value)}
              className={cn(
                'h-[22px] rounded-full px-2 text-[11px] transition-all duration-150',
                active
                  ? 'bg-accent font-medium text-accent-fg shadow-[var(--shadow-xs)]'
                  : 'bg-chrome-subtle text-muted hover:bg-chrome-hover hover:text-body',
              )}
            >
              {item.label}
            </button>
          )
        })}
      </div>

      <div className="flex items-center justify-end gap-1" role="radiogroup" aria-label="岗位排序">
        {(
          [
            { value: 'recent', label: '最近浏览' },
            { value: 'match', label: '匹配度优先' },
          ] as const
        ).map((opt) => {
          const active = sortMode === opt.value
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => setSortMode(opt.value)}
              className={cn(
                'h-[22px] rounded-full px-2 text-[11px] transition-all duration-150',
                active
                  ? 'bg-canvas font-medium text-body shadow-[var(--shadow-xs)]'
                  : 'text-muted hover:text-body',
              )}
            >
              {opt.label}
            </button>
          )
        })}
      </div>
    </div>
  )

  if (viewMode === 'board') {
    return (
      <div className="flex min-h-0 flex-1">
        {/* 看板也用同一个侧栏（375px），但只放筛选，不重复列岗位 */}
        <SidebarFrame ariaLabel="岗位筛选">
          <div className="h-[44px] shrink-0 [--wails-draggable:drag]" />

          <div
            className="flex h-9 shrink-0 items-center justify-between gap-2 px-3 [--wails-draggable:drag]"
            onDoubleClick={() => void Window.ToggleMaximise()}
          >
            <div className="flex items-center gap-2">
              <h1 className="text-[14px] font-semibold text-body">岗位</h1>
              {filteredJobs.length > 0 && <Badge tone="neutral">{filteredJobs.length}</Badge>}
            </div>
            {viewToggle}
          </div>

          {sidebarFilters}
        </SidebarFrame>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="h-[44px] shrink-0 [--wails-draggable:drag]" />
          <div className="flex h-9 shrink-0 items-center gap-2 px-4">
            <h1 className="text-[14px] font-semibold text-body">求职看板</h1>
            <span className="text-[11.5px] text-muted">拖卡片换阶段，受左侧筛选影响</span>
          </div>
          <JobBoard
            jobs={filteredJobs}
            onSelect={(id) => {
              setViewMode('list')
              onSelect(id)
            }}
            onJobUpdated={onJobUpdated}
          />
        </div>
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1">
      {/* 岗位列表侧栏：卡片背景 + 可拖宽（宽度记忆在 localStorage） */}
      <SidebarFrame ariaLabel="岗位列表">
        <div className="h-[44px] shrink-0 [--wails-draggable:drag]" />

        <div
          className="flex h-9 shrink-0 items-center justify-between gap-2 px-3 [--wails-draggable:drag]"
          onDoubleClick={() => void Window.ToggleMaximise()}
        >
          <div className="flex items-center gap-2">
            <h1 className="text-[14px] font-semibold text-body">岗位</h1>
            {jobs.length > 0 && <Badge tone="neutral">{jobs.length}</Badge>}
            {jobs.length >= 200 && (
              <span className="px-1 text-[11px] text-muted">仅显示最近 200 条，置顶/流程中岗位不受此限</span>
            )}
          </div>

          {viewToggle}
        </div>

        {sidebarFilters}
        <ul className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-3">
          {filteredJobs.length === 0 && (
            <li className="px-3 py-8 text-center text-[13px] leading-relaxed text-muted">
              {jobs.length === 0
                ? '还没有岗位记录，在浏览器里浏览 BOSS 直聘 / 猎聘 / 智联招聘的岗位页会自动同步。'
                : '没有匹配的岗位。'}
            </li>
          )}
          {filteredJobs.map((job) => {
            const active = current?.id === job.id
            const badge = matchBadgeMeta(job.matchLevel)
            const hasGreeting = Boolean(job.lastGreeting?.trim())
            return (
              <li key={job.id} className="group relative">
                <button
                  type="button"
                  onClick={() => onSelect(job.id)}
                  className={cn(
                    'flex w-full flex-col gap-1 rounded-xl px-3 py-2.5 pr-9 text-left transition-all duration-150',
                    active ? 'bg-accent-soft/80' : 'hover:bg-chrome-subtle',
                  )}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <SourceBadge source={job.source} />
                      <span
                        className={cn(
                          'truncate text-[13.5px]',
                          active ? 'font-semibold text-body' : 'font-medium text-body',
                        )}
                      >
                        {job.title || job.url}
                      </span>
                    </span>
                    {job.salary && (
                      <span className="shrink-0 text-[12.5px] font-semibold text-accent tabular-nums">
                        {job.salary}
                      </span>
                    )}
                  </div>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-[12.5px] text-muted">{job.company || '—'}</span>
                    <span className="shrink-0 whitespace-nowrap text-[11.5px] text-muted/75 tabular-nums">
                      {formatRelative(job.lastSeen)}
                      {job.visits > 1 && ` · ${job.visits} 次`}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    {badge && (
                      <Badge tone={badge.tone} className="px-1.5 py-0 text-[10.5px]">
                        {badge.shortLabel}
                      </Badge>
                    )}
                    {stageMeta(job.stage).value !== '' && (
                      <span className="inline-flex items-center rounded-full bg-surface2/90 px-1.5 py-0 text-[10.5px] leading-4 text-body2">
                        {stageMeta(job.stage).label}
                      </span>
                    )}
                    {job.pinned && <span className="text-[10.5px] text-muted">📌</span>}
                    {hasGreeting && (
                      <span
                        title="已生成打招呼语"
                        className="inline-flex items-center gap-0.5 rounded-full bg-surface2/90 px-1.5 py-0 text-[10.5px] leading-4 text-muted"
                      >
                        <IconSparkles size={10} className="text-accent" />
                        已写招呼
                      </span>
                    )}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => onMentionJobChat(job)}
                  title={`@ 提问：${job.title || job.company || '这个岗位'}`}
                  aria-label={`@ 提问 ${job.title || job.company || ''}`}
                  className="absolute right-1.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-muted opacity-0 transition-all duration-150 hover:bg-accent-soft hover:text-accent focus-visible:opacity-100 group-hover:opacity-100"
                >
                  <IconChat size={13} />
                </button>
              </li>
            )
          })}
        </ul>
      </SidebarFrame>

      {/* 岗位详情悬浮工作区 */}
      <section className="ui-pane my-1.5 mr-1.5 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[10px]">
        <header className="flex h-[44px] shrink-0 items-center justify-between gap-3 px-6 [--wails-draggable:drag]">
          <span className="min-w-0 truncate text-[12.5px] text-muted tabular-nums">
            {current ? `最近查看于 ${formatTime(current.lastSeen)}` : '岗位详情'}
          </span>
          {current && (
            <div className="flex shrink-0 items-center gap-1.5 [--wails-draggable:no-drag]">
              <Button size="sm" variant="ghost" onClick={() => onMentionJobChat(current)} title="引用这个岗位，到聊天里提问">
                <IconChat size={13} />
                @ 提问
              </Button>
              <Button size="sm" variant="ghost" onClick={() => onStartJobChat(current, 'analyze')}>
                <IconSparkles size={13} className="text-accent" />
                AI 分析岗位
              </Button>
              <Button size="sm" variant="ghost" onClick={() => onStartJobChat(current, 'interview')}>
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
            <article className="flex w-full flex-col gap-6 px-9 pb-14 pt-4">
              <header className="flex flex-col gap-2">
                <div className="flex flex-wrap items-baseline justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <SourceBadge source={current.source} className="px-2 py-0.5 text-[11.5px] leading-5" />
                    <h2 className="text-[21px] font-semibold leading-snug tracking-[-0.02em] text-body">
                      {current.title || '未命名岗位'}
                    </h2>
                  </div>
                  {current.salary && (
                    <span className="text-[18px] font-semibold text-accent tabular-nums">{current.salary}</span>
                  )}
                </div>
                {current.company && <p className="text-[14.5px] text-body2">{current.company}</p>}
                {(current.meta ?? []).length > 0 && (
                  <ul className="mt-1 flex flex-wrap gap-1.5">
                    {(current.meta ?? []).map((item) => (
                      <li key={item} className="rounded-lg bg-surface2/80 px-2.5 py-1 text-[12px] text-body2">
                        {item}
                      </li>
                    ))}
                  </ul>
                )}
              </header>

              <JobProgress job={current} onJobUpdated={onJobUpdated} />

              {/* 匹配度评估与打招呼语 */}
              <section className="flex flex-col gap-3 rounded-2xl bg-surface p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h3 className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-body2">
                      <IconSparkles size={14} className="text-accent" />
                      匹配度评估与打招呼语
                    </h3>
                    {activeGreetingUpdatedAt > 0 && (
                      <span className="text-[11.5px] text-muted tabular-nums">
                        更新于 {formatRelative(activeGreetingUpdatedAt)}
                      </span>
                    )}
                  </div>

                  <Button
                    size="sm"
                    variant={activeGreeting ? 'ghost' : 'primary'}
                    disabled={isBusy}
                    onClick={() => void generateGreeting(current)}
                  >
                    <IconSparkles size={13} className={activeGreeting ? 'text-accent' : undefined} />
                    {isBusy ? '生成中…' : activeGreeting ? '重新生成' : '生成打招呼语'}
                  </Button>
                </div>

                {/* 风格快捷选择 + 3 个版本开关 */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <div
                    role="radiogroup"
                    aria-label="打招呼语风格"
                    className="inline-flex flex-wrap items-center gap-1"
                  >
                    {TONE_PILLS.map((pill) => {
                      const active = tone === pill.value
                      return (
                        <button
                          key={pill.label}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          disabled={isBusy}
                          onClick={() => setTone(pill.value)}
                          className={cn(
                            'h-6 rounded-full px-2.5 text-[11.5px] transition-all duration-150 disabled:opacity-45',
                            active
                              ? 'bg-accent font-medium text-accent-fg shadow-[var(--shadow-xs)]'
                              : 'bg-canvas text-muted hover:text-body',
                          )}
                        >
                          {pill.label}
                        </button>
                      )
                    })}
                  </div>

                  <button
                    type="button"
                    aria-pressed={multiVariant}
                    disabled={isBusy}
                    onClick={() => {
                      setVariantTouched(true)
                      setMultiVariant((prev) => !prev)
                    }}
                    className={cn(
                      'ml-auto h-6 rounded-full px-2.5 text-[11.5px] transition-all duration-150 disabled:opacity-45',
                      multiVariant
                        ? 'bg-accent-soft font-medium text-accent ring-1 ring-accent/35'
                        : 'bg-canvas text-muted hover:text-body',
                    )}
                  >
                    3 个版本
                  </button>
                </div>

                {/* 匹配度评估卡片 */}
                {activeAssessment && assessmentMeta && (
                  <div
                    className={cn(
                      'flex flex-col gap-1.5 rounded-xl px-3.5 py-2.5',
                      activeAssessment.level === 'low' ? 'bg-danger-soft/80' : 'bg-canvas/85',
                    )}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={assessmentMeta.tone}>{assessmentMeta.detailLabel}</Badge>
                      {activeAssessment.level === 'low' && (
                        <span className="text-[12px] text-muted">
                          已按「诚实自荐」方式生成，不虚构未具备的经历。
                        </span>
                      )}
                    </div>
                    {(activeAssessment.gaps ?? []).length > 0 && (
                      <p className="text-[12.5px] leading-relaxed text-muted">
                        <span className="font-medium text-body2">简历缺口：</span>
                        {(activeAssessment.gaps ?? []).join('、')}
                      </p>
                    )}
                    {(activeAssessment.transferable ?? []).length > 0 && (
                      <p className="text-[12.5px] leading-relaxed text-muted">
                        <span className="font-medium text-body2">可迁移能力：</span>
                        {(activeAssessment.transferable ?? []).join('、')}
                      </p>
                    )}
                    {activeViolations.length > 0 && (
                      <p className="inline-flex items-start gap-1.5 pt-0.5 text-[12.5px] text-danger">
                        <IconAlert size={14} className="mt-0.5 shrink-0" />
                        <span>重写后仍提及 {activeViolations.join('、')}，发送前建议手动核对。</span>
                      </p>
                    )}
                  </div>
                )}

                {/* 评估失败：只说清楚发生了什么，不伪造一个匹配度 */}
                {cached?.assessFailed && (
                  <p className="inline-flex items-start gap-1.5 text-[12.5px] text-muted">
                    <IconAlert size={14} className="mt-0.5 shrink-0" />
                    <span>本次未能评估匹配度（模型没返回结果），已按通用方式生成，库里的匹配度未改动。</span>
                  </p>
                )}

                {/* 多版本切换 */}
                {activeVariants.length > 1 && (
                  <div
                    role="tablist"
                    aria-label="打招呼语版本对比"
                    className="inline-flex items-center gap-1 self-start rounded-xl bg-surface2/80 p-1"
                  >
                    {activeVariants.map((_, idx) => {
                      const active = idx === activeVariantIdx
                      return (
                        <button
                          key={idx}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() =>
                            setGeneratedByJob((prev) => {
                              const entry = prev[current.id]
                              if (!entry) return prev
                              return { ...prev, [current.id]: { ...entry, activeVariant: idx } }
                            })
                          }
                          className={cn(
                            'rounded-lg px-3 py-1 text-[12px] transition-all duration-150',
                            active
                              ? 'bg-canvas font-medium text-body shadow-[var(--shadow-xs)]'
                              : 'text-muted hover:text-body',
                          )}
                        >
                          版本 {idx + 1}
                        </button>
                      )
                    })}
                  </div>
                )}

                {/* 打招呼语正文与复制 */}
                {activeGreeting ? (
                  <div className="flex flex-col gap-2.5 rounded-xl bg-canvas p-3.5 shadow-[var(--shadow-xs)]">
                    <p className="whitespace-pre-wrap break-words text-[13.5px] leading-[1.7] text-body">
                      {activeGreeting}
                    </p>
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <span className="text-[11.5px] text-muted tabular-nums">
                        {Array.from(activeGreeting).length} 字
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void copyText(`greet:${current.id}:${activeVariantIdx}`, activeGreeting)}
                      >
                        {copiedId === `greet:${current.id}:${activeVariantIdx}` ? (
                          <IconCheck size={13} className="text-success" />
                        ) : (
                          <IconCopy size={13} />
                        )}
                        {copiedId === `greet:${current.id}:${activeVariantIdx}` ? '已复制' : '复制打招呼语'}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <p className="text-[12.5px] leading-relaxed text-muted">
                    {isBusy
                      ? '正在评估简历与岗位的匹配度并生成打招呼语…'
                      : '点击右上角「生成打招呼语」，评估简历与岗位的匹配度。'}
                  </p>
                )}

                {currentError && (
                  <Notice kind="error" className="flex flex-wrap items-center justify-between gap-2">
                    <span>{currentError}</span>
                    {currentError.includes('模型') && (
                      <Button size="sm" variant="ghost" onClick={onOpenModelSettings}>
                        去配置模型
                      </Button>
                    )}
                  </Notice>
                )}
                {copyError && <Notice kind="error">{copyError}</Notice>}
              </section>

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
                      <li key={tag} className="rounded-lg bg-surface px-2.5 py-1 text-[12.5px] text-body2">
                        {tag}
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </article>
          ) : (
            <EmptyState icon={<IconJobs size={20} />} title="选择左侧岗位查看详情" className="h-full">
              浏览 BOSS 直聘 / 猎聘 / 智联招聘的岗位详情页时，扩展会自动将职位描述、薪资与公司信息同步到这里。
            </EmptyState>
          )}
        </div>
      </section>
    </div>
  )
}
