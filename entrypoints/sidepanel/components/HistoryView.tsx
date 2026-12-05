import { useState } from 'react';

import type { Job } from '@/lib/api.ts';

interface Props {
  jobs: Job[];
  offline: boolean;
  pending: number;
  onOpen: (url: string) => void;
}

function formatTime(timestamp: number): string {
  const diff = Date.now() - timestamp;
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;

  if (diff < minute) return '刚刚';
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  if (diff < 2 * day) return '昨天';
  if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`;
  return new Date(timestamp).toLocaleDateString();
}

function formatFull(timestamp: number): string {
  return new Date(timestamp).toLocaleString();
}

export function HistoryView({ jobs, offline, pending, onOpen }: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = jobs.find((job) => job.id === selectedId) ?? null;

  if (offline) {
    return (
      <div className="flex flex-col items-start gap-3 text-[13.5px] text-muted">
        <p>app 没在运行，历史记录读不到。</p>
        {pending > 0 && <p>{pending} 条数据还在待同步队列里，app 启动后自动补传。</p>}
      </div>
    );
  }

  if (!jobs.length) {
    return <p className="flex flex-col items-start gap-3 text-[13.5px] text-muted">还没有岗位记录。打开任意 BOSS 岗位详情页，数据会由 app 存下来。</p>;
  }

  if (selected) {
    return (
      <>
        <button className="self-start rounded-md border border-line px-3 py-1.5 text-[13px] text-body hover:bg-surface2" onClick={() => setSelectedId(null)}>
          ← 返回列表
        </button>

        <header className="flex flex-col gap-1.5 border-b border-line pb-3.5">
          <h1 className="text-lg font-semibold leading-snug">{selected.title || '未命名岗位'}</h1>
          {selected.salary && <span className="text-[15px] font-semibold text-accent">{selected.salary}</span>}
          {selected.company && <p className="text-[13px] text-muted">{selected.company}</p>}
          {selected.meta.length > 0 && (
            <ul className="mt-1 flex flex-wrap gap-1.5">
              {selected.meta.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          )}
          <p className="text-xs text-muted">
            {formatTime(selected.lastSeen)} · 共 {selected.visits} 次 · 最近 {formatFull(selected.lastSeen)}
          </p>
        </header>

        <section className="flex flex-col gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">职位描述</h2>
          <div className="whitespace-pre-wrap break-words rounded-lg border border-line bg-surface p-3 text-[13.5px] leading-relaxed">{selected.description || '这条记录没有存到描述。'}</div>
        </section>

        <div className="mt-auto flex items-center gap-2 border-t border-line pt-3">
          <button className="rounded-md bg-accent px-3 py-1.5 text-[13px] text-white hover:brightness-105" onClick={() => onOpen(selected.url)}>
            打开原页面
          </button>
        </div>
      </>
    );
  }

  return (
    <>
      <ul className="flex flex-col gap-1.5">
        {jobs.map((job) => (
          <li key={job.id}>
            <button className="flex w-full flex-col gap-0.5 rounded-lg border border-line bg-surface px-2.5 py-2 text-left text-body hover:border-accent" onClick={() => setSelectedId(job.id)}>
              <span className="line-clamp-2 text-[13.5px] font-semibold leading-snug">{job.title || job.url}</span>
              <span className="truncate text-xs text-muted">{[job.salary, job.company].filter(Boolean).join(' · ') || '—'}</span>
              <span className="text-[11.5px] text-muted/80">
                {formatTime(job.lastSeen)}
                {job.visits > 1 && ` · ${job.visits} 次`}
              </span>
            </button>
          </li>
        ))}
      </ul>

      <div className="mt-auto flex items-center gap-2 border-t border-line pt-3">
        <span className="ml-auto text-xs text-muted">{jobs.length} 条 · 存在 app 的本地数据库</span>
      </div>
    </>
  );
}
