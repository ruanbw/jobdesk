import { useEffect, useMemo, useRef, useState } from 'react'

import type { Job, JobStage, MatchLevel } from '@/lib/api.ts'
import { Badge, Button, Description, Hint, Notice, SectionTitle, SourceBadge, cn } from '../ui'
import { IconArrowLeft, IconCheck, IconCopy, IconExternalLink, IconSearch, IconSparkles } from '../ui/icons.tsx'

interface Props {
  jobs: Job[]
  loading: boolean
  offline: boolean
  pending: number
  onOpen: (url: string) => void
}

type MatchFilter = 'all' | 'high' | 'medium' | 'low'
type StageFilter = 'all' | 'active' | Exclude<JobStage, ''>

const STAGE_FILTERS: { value: StageFilter; label: string }[] = [
  { value: 'all', label: '全部阶段' },
  { value: 'active', label: '进行中' },
  { value: 'saved', label: '待投递' },
  { value: 'greeted', label: '已打招呼' },
  { value: 'applied', label: '已投递' },
  { value: 'interviewing', label: '面试中' },
  { value: 'offer', label: 'Offer' },
  { value: 'rejected', label: '已挂' },
  { value: 'ignored', label: '不合适' },
]

const STAGE_LABELS: Record<string, string> = {
  '': '仅浏览',
  saved: '待投递',
  greeted: '已打招呼',
  applied: '已投递',
  interviewing: '面试中',
  offer: 'Offer',
  rejected: '已挂',
  ignored: '不合适',
}

const MATCH_FILTERS: { value: MatchFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'high', label: '高匹配' },
  { value: 'medium', label: '方向相关' },
  { value: 'low', label: '跨栈' },
]

function matchBadgeMeta(level?: MatchLevel): { label: string; detailLabel: string; tone: 'success' | 'accent' | 'danger' } | null {
  if (level === 'high') return { label: '高匹配', detailLabel: '匹配度高', tone: 'success' }
  if (level === 'medium') return { label: '方向相关', detailLabel: '方向相关', tone: 'accent' }
  if (level === 'low') return { label: '跨栈', detailLabel: '技术栈差距较大', tone: 'danger' }
  return null
}

function formatTime(timestamp: number): string {
  const diff = Date.now() - timestamp
  const minute = 60_000
  const hour = 60 * minute
  const day = 24 * hour

  if (diff < minute) return '刚刚'
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`
  if (diff < 2 * day) return '昨天'
  if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`
  return new Date(timestamp).toLocaleDateString()
}

function formatFull(timestamp: number): string {
  return new Date(timestamp).toLocaleString()
}

export function HistoryView({ jobs, loading, offline, pending, onOpen }: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [matchFilter, setMatchFilter] = useState<MatchFilter>('all')
  const [stageFilter, setStageFilter] = useState<StageFilter>('all')
  const [copiedGreeting, setCopiedGreeting] = useState(false)
  const [copyError, setCopyError] = useState('')
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => () => clearTimeout(copyTimerRef.current), [])

  const selected = jobs.find((job) => job.id === selectedId) ?? null

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return jobs.filter((job) => {
      if (matchFilter !== 'all' && (job.matchLevel || '') !== matchFilter) return false
      const stage = job.stage || ''
      if (stageFilter === 'active') {
        if (!stage || stage === 'ignored') return false
      } else if (stageFilter !== 'all' && stage !== stageFilter) return false
      if (!q) return true
      return [job.title, job.company, job.salary].some((item) => item?.toLowerCase().includes(q))
    })
  }, [jobs, query, matchFilter, stageFilter])

  const copyGreeting = async (text: string) => {
    if (!text) return
    setCopyError('')
    try {
      await navigator.clipboard.writeText(text)
      setCopiedGreeting(true)
      clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => setCopiedGreeting(false), 1500)
    } catch {
      setCopyError('复制失败，请检查浏览器剪贴板权限')
    }
  }

  // 只有「离线且没有任何已加载数据」才整页变离线卡片：一次轮询超时就把用户
  // 正在看的详情顶掉，15s 后又闪回来，是列表抖动的主要来源
  if (offline && jobs.length === 0) {
    return (
      <div className="flex flex-col items-start gap-2 rounded-xl border border-line bg-surface p-4 text-[14px] text-muted">
        <p className="font-medium text-body">桌面端未运行，暂无法读取历史记录</p>
        <p className="text-[13px] leading-relaxed">
          {pending > 0
            ? `有 ${pending} 条记录仍在待同步队列中，启动 JobDesk 桌面端后会自动补传。`
            : '启动 JobDesk 桌面端后，所有浏览过的岗位记录会显示在这里。'}
        </p>
      </div>
    )
  }

  if (!jobs.length) {
    return (
      <div className="rounded-xl border border-line bg-surface p-4 text-[14px] leading-relaxed text-muted">
        {loading ? '正在读取岗位记录…' : '还没有岗位记录。打开 BOSS 直聘 / 猎聘 / 智联招聘的岗位详情页，职位信息会自动存入本地数据库。'}
      </div>
    )
  }

  if (selected) {
    const badge = matchBadgeMeta(selected.matchLevel)
    const gaps = selected.matchGaps ?? []
    const transferable = selected.matchTransferable ?? []
    const lastGreeting = selected.lastGreeting?.trim() ?? ''

    return (
      <>
        <Button
          size="sm"
          variant="subtle"
          className="-ml-1 self-start"
          onClick={() => {
            setSelectedId(null)
            setCopiedGreeting(false)
            setCopyError('')
          }}
        >
          <IconArrowLeft size={14} />
          返回列表
        </Button>

        <header className="flex flex-col gap-1.5 border-b border-line pb-3.5">
          <div className="flex items-baseline justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <SourceBadge source={selected.source} />
              <h1 className="text-[17px] font-semibold leading-snug text-body">{selected.title || '未命名岗位'}</h1>
            </div>
            {selected.salary && (
              <span className="shrink-0 text-[15px] font-semibold text-accent tabular-nums">{selected.salary}</span>
            )}
          </div>
          {selected.company && <p className="text-[14px] text-body2">{selected.company}</p>}
          {selected.meta.length > 0 && (
            <ul className="mt-1 flex flex-wrap gap-1.5">
              {selected.meta.map((item) => (
                <li
                  key={item}
                  className="rounded-md border border-line bg-surface px-2 py-0.5 text-[12px] text-muted"
                >
                  {item}
                </li>
              ))}
            </ul>
          )}
          <Hint className="text-[12px] tabular-nums">
            {formatTime(selected.lastSeen)} · 共 {selected.visits} 次 · 最近 {formatFull(selected.lastSeen)}
          </Hint>
          {(selected.stage || '') !== '' || selected.pinned ? (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {(selected.stage || '') !== '' && (
                <Badge tone="accent">{STAGE_LABELS[selected.stage || '']}</Badge>
              )}
              {selected.pinned && <Badge tone="neutral">📌 已保留</Badge>}
            </div>
          ) : null}
          {selected.note?.trim() && (
            <div className="mt-1 rounded-xl border border-line bg-surface px-3 py-2 text-[12.5px] leading-relaxed text-body2">
              <span className="font-medium text-body">备注：</span>
              <span className="whitespace-pre-wrap">{selected.note}</span>
            </div>
          )}
        </header>

        {(badge || lastGreeting) && (
          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <SectionTitle className="inline-flex items-center gap-1.5">
                <IconSparkles size={14} className="text-accent" />
                匹配评估与打招呼语
              </SectionTitle>
              {lastGreeting && (
                <Button size="sm" onClick={() => void copyGreeting(lastGreeting)}>
                  {copiedGreeting ? <IconCheck size={13} className="text-success" /> : <IconCopy size={13} />}
                  {copiedGreeting ? '已复制' : '复制'}
                </Button>
              )}
            </div>

            {badge && (
              <div
                className={cn(
                  'flex flex-col gap-1 rounded-xl border px-3 py-2.5',
                  selected.matchLevel === 'low' ? 'border-danger/30 bg-danger-soft' : 'border-line bg-surface',
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <Badge tone={badge.tone}>{badge.detailLabel}</Badge>
                  {selected.greetingUpdatedAt ? (
                    <span className="text-[11.5px] text-muted tabular-nums">
                      {formatTime(selected.greetingUpdatedAt)}
                    </span>
                  ) : null}
                </div>
                {gaps.length > 0 && <Hint>简历缺口：{gaps.join('、')}</Hint>}
                {transferable.length > 0 && <Hint>可迁移能力：{transferable.join('、')}</Hint>}
              </div>
            )}

            {lastGreeting && <Description>{lastGreeting}</Description>}
            {copyError && <Notice kind="error">{copyError}</Notice>}
          </section>
        )}

        <section className="flex flex-col gap-2">
          <SectionTitle>职位描述</SectionTitle>
          <Description>{selected.description || '这条记录没有存到职位描述。'}</Description>
        </section>

        <div className="mt-auto flex items-center gap-2 border-t border-line pt-3">
          <Button variant="primary" size="sm" onClick={() => onOpen(selected.url)}>
            打开原页面
            <IconExternalLink size={13} />
          </Button>
        </div>
      </>
    )
  }

  return (
    <>
      {jobs.length > 5 && (
        <div className="relative flex items-center">
          <IconSearch size={14} className="pointer-events-none absolute left-2.5 text-muted" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索历史岗位或公司…"
            className="h-8 w-full rounded-lg border border-line bg-surface pl-8 pr-3 text-[13px]"
          />
        </div>
      )}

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
                'h-6 rounded-full px-2.5 text-[11.5px] transition-colors duration-150',
                active
                  ? 'bg-accent font-medium text-accent-fg'
                  : 'border border-line bg-surface text-muted hover:text-body',
              )}
            >
              {item.label}
            </button>
          )
        })}
      </div>

      <div className="flex flex-wrap items-center gap-1" role="radiogroup" aria-label="按求职阶段筛选">
        {STAGE_FILTERS.map((item) => {
          const active = stageFilter === item.value
          return (
            <button
              key={item.value}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => setStageFilter(item.value)}
              className={cn(
                'h-6 rounded-full px-2.5 text-[11px] transition-colors duration-150',
                active
                  ? 'bg-accent font-medium text-accent-fg'
                  : 'border border-line bg-surface text-muted hover:text-body',
              )}
            >
              {item.label}
            </button>
          )
        })}
      </div>

      <ul className="flex flex-col gap-1.5">
        {filtered.length === 0 && (
          <li className="py-6 text-center text-[13px] text-muted">没有匹配的历史岗位</li>
        )}
        {filtered.map((job) => {
          const badge = matchBadgeMeta(job.matchLevel)
          return (
            <li key={job.id}>
              <button
                type="button"
                className="flex w-full flex-col gap-1 rounded-xl border border-line bg-surface px-3 py-2.5 text-left transition-colors hover:border-line-strong hover:bg-surface2/60"
                onClick={() => {
                  setSelectedId(job.id)
                  setCopiedGreeting(false)
                  setCopyError('')
                }}
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <SourceBadge source={job.source} />
                    <span className="line-clamp-1 text-[14px] font-medium text-body">{job.title || job.url}</span>
                  </span>
                  {job.salary && (
                    <span className="shrink-0 text-[13px] font-semibold text-accent tabular-nums">{job.salary}</span>
                  )}
                </div>
                <span className="truncate text-[13px] text-muted">{job.company || '—'}</span>
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  {badge && (
                    <Badge tone={badge.tone} className="px-1.5 py-0 text-[11px]">
                      {badge.label}
                    </Badge>
                  )}
                  {(job.stage || '') !== '' && (
                    <span className="inline-flex items-center rounded-full bg-surface2 px-1.5 py-0 text-[11px] leading-4 text-body2">
                      {STAGE_LABELS[job.stage || '']}
                    </span>
                  )}
                  {job.pinned && <span className="text-[11px] text-muted">📌</span>}
                  {job.lastGreeting?.trim() && (
                    <span className="inline-flex items-center gap-0.5 rounded-full bg-surface2 px-1.5 py-0 text-[11px] leading-4 text-muted">
                      <IconSparkles size={10} className="text-accent" />
                      已写招呼
                    </span>
                  )}
                  <span className="ml-auto text-[12px] text-muted/80 tabular-nums">
                    {formatTime(job.lastSeen)}
                    {job.visits > 1 && ` · ${job.visits} 次`}
                  </span>
                </div>
              </button>
            </li>
          )
        })}
      </ul>

      <div className="mt-auto flex items-center gap-2 border-t border-line pt-3">
        <span className="ml-auto text-[12px] text-muted tabular-nums">{jobs.length} 条记录 · 保存在本机数据库</span>
      </div>
    </>
  )
}
