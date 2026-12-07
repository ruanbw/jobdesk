import { useEffect, useMemo, useState } from 'react'

import { Funnel as FetchFunnel, UpdateJobStage } from '../bindings/jobdesk/dataservice'
import type { Funnel, Job } from '../bindings/jobdesk/internal/store/models'
import { Badge, EmptyState, SourceBadge, cn } from './ui'
import { IconCheck, IconJobs, IconSparkles } from './ui/icons'
import { STAGE_OPTIONS, stageMeta, type StageValue } from './JobProgress'

/** 看板列：只展示进入投递流程的阶段，「仅浏览 / 不合适」放在筛选里。 */
const BOARD_COLUMNS: { stage: StageValue; label: string; hint: string }[] = [
  { stage: 'saved', label: '待投递', hint: '收藏下来准备投的岗位' },
  { stage: 'greeted', label: '已打招呼', hint: '已发出第一条消息' },
  { stage: 'applied', label: '已投简历', hint: '简历已送达' },
  { stage: 'interviewing', label: '面试中', hint: '已约面 / 进行中' },
  { stage: 'offer', label: 'Offer', hint: '已拿到 Offer' },
  { stage: 'rejected', label: '已挂', hint: '流程结束' },
]

function formatRate(rate: number) {
  if (!Number.isFinite(rate) || rate <= 0) return '—'
  return `${Math.round(rate * 100)}%`
}

function daysSince(ts?: number) {
  if (!ts) return ''
  const diff = Date.now() - ts
  const day = 86_400_000
  if (diff < day) return '今天'
  return `${Math.floor(diff / day)} 天`
}

export function FunnelBar({ funnel }: { funnel: Funnel | null }) {
  if (!funnel) return null
  const steps = [
    // 「浏览」用仅浏览计数，不能拿岗位库总数顶替（否则首段永远是全库数，看着像全谈过了）
    { label: '仅浏览', value: funnel.viewed, rate: '' },
    { label: '打招呼', value: funnel.greeted, rate: formatRate(funnel.greetRate) },
    { label: '投递', value: funnel.applied, rate: formatRate(funnel.applyRate) },
    { label: '面试', value: funnel.interviewing, rate: formatRate(funnel.interviewRate) },
    { label: 'Offer', value: funnel.offer, rate: formatRate(funnel.offerRate) },
  ]
  const max = Math.max(1, ...steps.map((step) => step.value))

  return (
    <>
    <div className="flex items-end gap-1.5 rounded-2xl bg-surface px-4 py-3">
      {steps.map((step, idx) => {
        const height = Math.max(6, Math.round((step.value / max) * 34))
        return (
          <div key={step.label} className="flex min-w-0 flex-1 flex-col items-center gap-1">
            <div className="flex h-[38px] w-full items-end justify-center">
              <div
                className={cn(
                  'w-full rounded-t-md transition-all duration-300',
                  idx === steps.length - 1 ? 'bg-accent' : 'bg-accent/45',
                )}
                style={{ height }}
                aria-hidden="true"
              />
            </div>
            <span className="text-[11.5px] font-medium text-body2 tabular-nums">{step.value}</span>
            <span className="text-[10.5px] text-muted">{step.label}</span>
            {step.rate && <span className="text-[10px] text-muted/80 tabular-nums">{step.rate}</span>}
          </div>
        )
      })}
    </div>
    <p className="px-1 text-[10.5px] leading-relaxed text-muted/80">
      各阶段累计统计；转化率不含「不合适」，共 {funnel.total} 个岗位
    </p>
    </>
  )
}

export default function JobBoard({
  jobs,
  onSelect,
  onJobUpdated,
}: {
  jobs: Job[]
  onSelect: (id: string) => void
  onJobUpdated: (id: string, patch: Partial<Job>) => void
}) {
  const [funnel, setFunnel] = useState<Funnel | null>(null)
  const [draggingId, setDraggingId] = useState('')
  const [dragOver, setDragOver] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    void FetchFunnel()
      .then((data) => setFunnel(data ?? null))
      .catch(() => setFunnel(null))
  }, [jobs])

  const grouped = useMemo(() => {
    const map = new Map<string, Job[]>()
    for (const column of BOARD_COLUMNS) map.set(column.stage, [])
    for (const job of jobs) {
      const stage = job.stage ?? ''
      if (!map.has(stage)) continue
      map.get(stage)?.push(job)
    }
    for (const list of map.values()) {
      list.sort((a, b) => (b.stageUpdatedAt || b.lastSeen || 0) - (a.stageUpdatedAt || a.lastSeen || 0))
    }
    return map
  }, [jobs])

  const untracked = jobs.filter((job) => !job.stage || job.stage === 'ignored')

  const moveJob = async (job: Job, next: StageValue) => {
    if ((job.stage ?? '') === next) return
    setError('')
    onJobUpdated(job.id, { stage: next, stageUpdatedAt: Date.now() })
    try {
      await UpdateJobStage(job.id, next)
    } catch (err) {
      onJobUpdated(job.id, { stage: job.stage ?? '', stageUpdatedAt: job.stageUpdatedAt ?? 0 })
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 px-3 pb-3">
      <FunnelBar funnel={funnel} />

      {error && <p className="text-[12px] text-danger">{error}</p>}

      <div className="flex min-h-0 flex-1 gap-2 overflow-x-auto pb-1">
        {BOARD_COLUMNS.map((column) => {
          const list = grouped.get(column.stage) ?? []
          const active = dragOver === column.stage
          return (
            <fieldset
              key={column.label}
              aria-label={column.label}
              onDragOver={(event) => {
                event.preventDefault()
                setDragOver(column.stage)
              }}
              onDragLeave={() => setDragOver((prev) => (prev === column.stage ? '' : prev))}
              onDrop={(event) => {
                event.preventDefault()
                setDragOver('')
                const job = jobs.find((item) => item.id === draggingId)
                setDraggingId('')
                if (job) void moveJob(job, column.stage)
              }}
              className={cn(
                'flex min-w-[220px] flex-1 flex-col gap-2 rounded-2xl p-2 transition-colors duration-150',
                active ? 'bg-accent-soft/70 ring-1 ring-accent/35' : 'bg-surface/70',
              )}
            >
              <div className="flex items-center justify-between px-1">
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-body2">
                  {column.label}
                  <Badge tone="neutral" className="px-1.5 text-[10.5px]">
                    {list.length}
                  </Badge>
                </span>
              </div>
              <span className="px-1 text-[10.5px] leading-relaxed text-muted/80">{column.hint}</span>

              <ul className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto">
                {list.length === 0 && (
                  <li className="rounded-xl border border-dashed border-line/70 px-2 py-4 text-center text-[11.5px] text-muted/70">
                    拖到这里
                  </li>
                )}
                {list.map((job) => {
                  const meta = stageMeta(job.stage)
                  return (
                    <li key={job.id}>
                      <button
                        type="button"
                        draggable
                        onDragStart={() => setDraggingId(job.id)}
                        onDragEnd={() => setDraggingId('')}
                        onClick={() => onSelect(job.id)}
                        className={cn(
                          'flex w-full cursor-grab flex-col gap-1 rounded-xl bg-canvas px-2.5 py-2 text-left shadow-[var(--shadow-xs)] transition-all duration-150 hover:shadow-[var(--shadow-sm)] active:cursor-grabbing',
                          draggingId === job.id && 'opacity-50',
                        )}
                      >
                        <div className="flex items-baseline justify-between gap-1.5">
                          <span className="truncate text-[12.5px] font-medium text-body">
                            {job.title || job.url}
                          </span>
                          {job.salary && (
                            <span className="shrink-0 text-[11.5px] font-semibold text-accent tabular-nums">
                              {job.salary}
                            </span>
                          )}
                        </div>
                        <span className="truncate text-[11.5px] text-muted">{job.company || '—'}</span>
                        <div className="flex flex-wrap items-center gap-1 pt-0.5">
                          <SourceBadge source={job.source} />
                          {job.matchLevel === 'high' && (
                            <Badge tone="success" className="px-1.5 py-0 text-[10px]">
                              高匹配
                            </Badge>
                          )}
                          {job.matchLevel === 'low' && (
                            <Badge tone="danger" className="px-1.5 py-0 text-[10px]">
                              跨栈
                            </Badge>
                          )}
                          {job.lastGreeting?.trim() && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] text-muted">
                              <IconSparkles size={9} className="text-accent" />
                              已写招呼
                            </span>
                          )}
                          {job.pinned && <span className="text-[10px] text-muted">📌</span>}
                          <span className="ml-auto text-[10px] text-muted/75 tabular-nums">
                            {meta.label === column.label ? daysSince(job.stageUpdatedAt) : ''}
                          </span>
                        </div>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </fieldset>
          )
        })}

        {/* 未进入流程的岗位：也接受拖放，否则一旦进了流程就再也拖不回来 */}
        <fieldset
          aria-label="未进入流程"
          onDragOver={(event) => {
            event.preventDefault()
            setDragOver('untracked')
          }}
          onDragLeave={() => setDragOver((prev) => (prev === 'untracked' ? '' : prev))}
          onDrop={(event) => {
            event.preventDefault()
            setDragOver('')
            const job = jobs.find((item) => item.id === draggingId)
            setDraggingId('')
            if (job) void moveJob(job, '')
          }}
          className={cn(
            'flex min-w-[220px] flex-1 flex-col gap-2 rounded-2xl p-2 transition-colors duration-150',
            dragOver === 'untracked' ? 'bg-accent-soft/70 ring-1 ring-accent/35' : 'bg-surface/50',
          )}
        >
          <div className="flex items-center justify-between px-1">
            <span className="text-[12.5px] font-semibold text-body2">未进入流程</span>
            <Badge tone="neutral" className="px-1.5 text-[10.5px]">
              {untracked.length}
            </Badge>
          </div>
          <span className="px-1 text-[10.5px] leading-relaxed text-muted/80">仅浏览 / 不合适 · 拖回这里可移出流程</span>
          <ul className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto">
            {untracked.length === 0 && (
              <li className="px-2 py-4 text-center text-[11.5px] text-muted/70">暂无</li>
            )}
            {untracked.map((job) => (
              <li key={job.id}>
                <button
                  type="button"
                  draggable
                  onDragStart={() => setDraggingId(job.id)}
                  onDragEnd={() => setDraggingId('')}
                  onClick={() => onSelect(job.id)}
                  className="flex w-full cursor-grab flex-col gap-0.5 rounded-xl bg-canvas/80 px-2.5 py-2 text-left transition-colors hover:bg-canvas active:cursor-grabbing"
                >
                  <span className="truncate text-[12px] text-body2">{job.title || job.url}</span>
                  <span className="truncate text-[11px] text-muted">
                    {job.company || '—'}
                    {job.stage === 'ignored' ? ' · 不合适' : ''}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </fieldset>
      </div>

      {jobs.length === 0 && (
        <EmptyState icon={<IconJobs size={20} />} title="还没有岗位记录">
          在浏览器里浏览 BOSS 岗位页会自动同步到这里，再把它们拖进对应的进度列。
        </EmptyState>
      )}
    </div>
  )
}

export { STAGE_OPTIONS }
export type { StageValue }
export const StageCheck = IconCheck
