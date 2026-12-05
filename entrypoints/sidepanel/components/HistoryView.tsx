import { useMemo, useState } from 'react'

import type { Job } from '@/lib/api.ts'
import { Button, Description, Hint, SectionTitle } from '../ui'
import { IconArrowLeft, IconExternalLink, IconSearch } from '../ui/icons.tsx'

interface Props {
  jobs: Job[]
  offline: boolean
  pending: number
  onOpen: (url: string) => void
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

export function HistoryView({ jobs, offline, pending, onOpen }: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const selected = jobs.find((job) => job.id === selectedId) ?? null

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return jobs
    return jobs.filter((job) =>
      [job.title, job.company, job.salary].some((item) => item?.toLowerCase().includes(q)),
    )
  }, [jobs, query])

  if (offline) {
    return (
      <div className="flex flex-col items-start gap-2 rounded-xl border border-line bg-surface p-4 text-[14px] text-muted">
        <p className="font-medium text-body">桌面端未运行，暂无法读取历史记录</p>
        <p className="text-[13px] leading-relaxed">
          {pending > 0
            ? `有 ${pending} 条记录仍在待同步队列中，启动 boss 桌面端后会自动补传。`
            : '启动 boss 桌面端后，所有浏览过的岗位记录会显示在这里。'}
        </p>
      </div>
    )
  }

  if (!jobs.length) {
    return (
      <div className="rounded-xl border border-line bg-surface p-4 text-[14px] leading-relaxed text-muted">
        还没有岗位记录。打开任意 BOSS 直聘岗位详情页，职位信息会自动存入本地数据库。
      </div>
    )
  }

  if (selected) {
    return (
      <>
        <Button size="sm" variant="subtle" className="-ml-1 self-start" onClick={() => setSelectedId(null)}>
          <IconArrowLeft size={14} />
          返回列表
        </Button>

        <header className="flex flex-col gap-1.5 border-b border-line pb-3.5">
          <div className="flex items-baseline justify-between gap-2">
            <h1 className="text-[17px] font-semibold leading-snug text-body">{selected.title || '未命名岗位'}</h1>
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
        </header>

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

      <ul className="flex flex-col gap-1.5">
        {filtered.length === 0 && (
          <li className="py-6 text-center text-[13px] text-muted">没有匹配的历史岗位</li>
        )}
        {filtered.map((job) => (
          <li key={job.id}>
            <button
              type="button"
              className="flex w-full flex-col gap-1 rounded-xl border border-line bg-surface px-3 py-2.5 text-left transition-colors hover:border-line-strong hover:bg-surface2/60"
              onClick={() => setSelectedId(job.id)}
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="line-clamp-1 text-[14px] font-medium text-body">{job.title || job.url}</span>
                {job.salary && (
                  <span className="shrink-0 text-[13px] font-semibold text-accent tabular-nums">{job.salary}</span>
                )}
              </div>
              <span className="truncate text-[13px] text-muted">{job.company || '—'}</span>
              <span className="text-[12px] text-muted/80 tabular-nums">
                {formatTime(job.lastSeen)}
                {job.visits > 1 && ` · ${job.visits} 次`}
              </span>
            </button>
          </li>
        ))}
      </ul>

      <div className="mt-auto flex items-center gap-2 border-t border-line pt-3">
        <span className="ml-auto text-[12px] text-muted tabular-nums">{jobs.length} 条记录 · 保存在本机数据库</span>
      </div>
    </>
  )
}
