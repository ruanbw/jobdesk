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
      <div className="placeholder">
        <p>app 没在运行，历史记录读不到。</p>
        {pending > 0 && <p>{pending} 条数据还在待同步队列里，app 启动后自动补传。</p>}
      </div>
    );
  }

  if (!jobs.length) {
    return <p className="placeholder">还没有岗位记录。打开任意 BOSS 岗位详情页，数据会由 app 存下来。</p>;
  }

  if (selected) {
    return (
      <>
        <button className="button button--ghost back" onClick={() => setSelectedId(null)}>
          ← 返回列表
        </button>

        <header className="header">
          <h1 className="title">{selected.title || '未命名岗位'}</h1>
          {selected.salary && <span className="salary">{selected.salary}</span>}
          {selected.company && <p className="company">{selected.company}</p>}
          {selected.meta.length > 0 && (
            <ul className="meta">
              {selected.meta.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          )}
          <p className="hint">
            {formatTime(selected.lastSeen)} · 共 {selected.visits} 次 · 最近 {formatFull(selected.lastSeen)}
          </p>
        </header>

        <section className="section">
          <h2 className="section__title">职位描述</h2>
          <div className="description">{selected.description || '这条记录没有存到描述。'}</div>
        </section>

        <div className="actions">
          <button className="button" onClick={() => onOpen(selected.url)}>
            打开原页面
          </button>
        </div>
      </>
    );
  }

  return (
    <>
      <ul className="history">
        {jobs.map((job) => (
          <li key={job.id}>
            <button className="history__item" onClick={() => setSelectedId(job.id)}>
              <span className="history__title">{job.title || job.url}</span>
              <span className="history__sub">{[job.salary, job.company].filter(Boolean).join(' · ') || '—'}</span>
              <span className="history__meta">
                {formatTime(job.lastSeen)}
                {job.visits > 1 && ` · ${job.visits} 次`}
              </span>
            </button>
          </li>
        ))}
      </ul>

      <div className="actions">
        <span className="timestamp">{jobs.length} 条 · 存在 app 的本地数据库</span>
      </div>
    </>
  );
}
