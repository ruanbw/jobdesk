import { useEffect, useMemo, useRef, useState } from 'react'

import { JobEvents, SetJobPinned, UpdateJobNote, UpdateJobStage } from '../bindings/jobdesk/dataservice'
import type { Job, JobEvent } from '../bindings/jobdesk/internal/store/models'
import { Button, Notice, cn } from './ui'
import { IconCheck, IconSparkles } from './ui/icons'

export type StageValue =
  | ''
  | 'saved'
  | 'greeted'
  | 'applied'
  | 'interviewing'
  | 'offer'
  | 'rejected'
  | 'ignored'

export const STAGE_OPTIONS: { value: StageValue; label: string; tone: string }[] = [
  { value: '', label: '仅浏览', tone: 'neutral' },
  { value: 'saved', label: '待投递', tone: 'accent' },
  { value: 'greeted', label: '已打招呼', tone: 'accent' },
  { value: 'applied', label: '已投简历', tone: 'accent' },
  { value: 'interviewing', label: '面试中', tone: 'success' },
  { value: 'offer', label: 'Offer', tone: 'success' },
  { value: 'rejected', label: '已挂', tone: 'danger' },
  { value: 'ignored', label: '不合适', tone: 'neutral' },
]

export function stageMeta(stage?: string) {
  return STAGE_OPTIONS.find((item) => item.value === (stage ?? '')) ?? STAGE_OPTIONS[0]
}

function formatTime(ts?: number) {
  if (!ts) return ''
  return new Date(ts).toLocaleString()
}

export default function JobProgress({
  job,
  onJobUpdated,
}: {
  job: Job
  onJobUpdated: (id: string, patch: Partial<Job>) => void
}) {
  const [stage, setStage] = useState<StageValue>((job.stage ?? '') as StageValue)
  const [note, setNote] = useState(job.note ?? '')
  const [pinned, setPinned] = useState(Boolean(job.pinned))
  const [events, setEvents] = useState<JobEvent[]>([])
  const [busy, setBusy] = useState(false)
  const [savedAt, setSavedAt] = useState(0)
  const [error, setError] = useState('')

  // 只在切换岗位时重置表单。原先依赖 job.stage/note/pinned，父组件每次刷新
  // （阶段写入落地、10s 轮询、生成打招呼语）都会把正在输入的备注草稿覆盖成
  // 数据库旧值，同时把「已保存」提示立刻清掉。
  // 当前展示的岗位 id（异步回调回来时比对，防止切岗位后旧响应覆盖新岗位）
  const jobIdRef = useRef(job.id)
  jobIdRef.current = job.id

  useEffect(() => {
    setStage((job.stage ?? '') as StageValue)
    setNote(job.note ?? '')
    setPinned(Boolean(job.pinned))
    setSavedAt(0)
    setError('')
    // 切岗位必须清忙：旧岗位请求未回时其 finally 因守卫跳过 setBusy(false)，新岗位控件会永久禁用
    setBusy(false)
    let cancelled = false
    const targetId = job.id
    void JobEvents(targetId)
      .then((list) => {
        if (!cancelled) setEvents(list ?? [])
      })
      .catch(() => {
        if (!cancelled) setEvents([])
      })
    return () => {
      cancelled = true
    }
  }, [job.id])

  const noteDirty = useMemo(() => note !== (job.note ?? ''), [note, job.note])

  const changeStage = async (next: StageValue) => {
    if (next === stage) return
    const prev = stage
    const targetId = job.id
    setStage(next)
    setBusy(true)
    setError('')
    try {
      await UpdateJobStage(targetId, next)
      onJobUpdated(targetId, { stage: next, stageUpdatedAt: Date.now() })
    } catch (err) {
      // 已切到别的岗位时不要回滚当前岗位的选择
      if (jobIdRef.current === targetId) {
        setStage(prev)
        setError(err instanceof Error ? err.message : String(err))
        setBusy(false)
      }
      return
    }
    // 阶段已落库：时间线刷新失败只提示，不回滚阶段（否则详情页回到旧阶段、列表却是新阶段，自相矛盾）
    try {
      const list = await JobEvents(targetId)
      if (jobIdRef.current === targetId) setEvents(list ?? [])
    } catch {
      if (jobIdRef.current === targetId) setError('阶段已保存，但时间线刷新失败，切换岗位后可见')
    } finally {
      if (jobIdRef.current === targetId) setBusy(false)
    }
  }

  const saveNote = async () => {
    if (!noteDirty) return
    const targetId = job.id
    const targetNote = note
    setBusy(true)
    setError('')
    try {
      await UpdateJobNote(targetId, targetNote)
      onJobUpdated(targetId, { note: targetNote })
      if (jobIdRef.current === targetId) setSavedAt(Date.now())
    } catch (err) {
      if (jobIdRef.current === targetId) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (jobIdRef.current === targetId) setBusy(false)
    }
  }

  const togglePin = async () => {
    const next = !pinned
    const targetId = job.id
    setPinned(next)
    setBusy(true)
    setError('')
    try {
      await SetJobPinned(targetId, next)
      onJobUpdated(targetId, { pinned: next })
    } catch (err) {
      // 回滚只在仍是同一岗位时做；切岗后本地状态已归新岗位，旧结果不能污染它的置顶态
      if (jobIdRef.current === targetId) {
        setPinned(!next)
        setError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      if (jobIdRef.current === targetId) setBusy(false)
    }
  }

  return (
    <section className="flex flex-col gap-3 rounded-2xl bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-body2">
          <IconSparkles size={14} className="text-accent" />
          求职进度
        </h3>
        <button
          type="button"
          aria-pressed={pinned}
          disabled={busy}
          onClick={() => void togglePin()}
          className={cn(
            'inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-[11.5px] transition-all duration-150 disabled:opacity-50',
            pinned
              ? 'bg-accent-soft font-medium text-accent ring-1 ring-accent/35'
              : 'bg-canvas text-muted hover:text-body',
          )}
        >
          {pinned ? '📌 已保留' : '📌 保留'}
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1" role="radiogroup" aria-label="求职阶段">
        {STAGE_OPTIONS.map((item) => {
          const active = stage === item.value
          return (
            <button
              key={item.label}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={busy}
              onClick={() => void changeStage(item.value)}
              className={cn(
                'h-6 rounded-full px-2.5 text-[11.5px] transition-all duration-150 disabled:opacity-50',
                active
                  ? 'bg-accent font-medium text-accent-fg shadow-[var(--shadow-xs)]'
                  : 'bg-canvas text-muted hover:text-body',
              )}
            >
              {item.label}
            </button>
          )
        })}
      </div>

      <p className="text-[11.5px] leading-relaxed text-muted">
        {pinned
          ? '该岗位已被手动保留，不会因为浏览时间超过 30 天或超出 200 条上限而被自动清理。'
          : '进入投递流程（待投递及以后）的岗位会自动免于清理；仅浏览与「不合适」的岗位 30 天后会被清理。'}
      </p>

      <label className="flex flex-col gap-1.5">
        <span className="flex items-center justify-between text-[12px] font-medium text-body2">
          <span>我的备注</span>
          <span className="text-[11px] font-normal text-muted">
            {noteDirty ? '未保存' : savedAt ? '已保存' : ''}
          </span>
        </span>
        <textarea
          value={note}
          onChange={(event) => setNote(event.target.value)}
          onBlur={() => void saveNote()}
          placeholder="记录 HR 反馈、面试题、薪资范围、下次跟进时间…"
          rows={3}
          className="w-full resize-y rounded-xl bg-canvas px-3 py-2 text-[13px] leading-relaxed text-body shadow-[var(--shadow-xs)] placeholder:text-muted/70 focus:ring-2 focus:ring-accent/30 focus:outline-none"
        />
        <div className="flex items-center justify-end gap-2">
          {noteDirty && (
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void saveNote()}>
              {savedAt ? <IconCheck size={13} /> : null}
              保存备注
            </Button>
          )}
        </div>
      </label>

      {error && <Notice kind="error">{error}</Notice>}

      {events.length > 0 && (
        <div className="flex flex-col gap-1.5 border-t border-line pt-3">
          <span className="text-[12px] font-medium text-body2">阶段时间线</span>
          <ul className="flex flex-col gap-1">
            {events.slice(0, 8).map((event) => (
              <li key={event.id} className="flex items-baseline gap-2 text-[11.5px] text-muted">
                <span className="shrink-0 tabular-nums">{formatTime(event.at)}</span>
                <span className="truncate">
                  {stageMeta(event.fromStage).label} → {stageMeta(event.toStage).label}
                  {event.kind === 'auto' ? '（自动）' : ''}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
