import { useState } from 'react';

import type { HistoryEntry } from '@/lib/boss/history.ts';

interface Props {
  entries: HistoryEntry[];
  onOpen: (url: string) => void;
  onDelete: (id: string) => void;
  onClear: () => void;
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

export function HistoryView({ entries, onOpen, onDelete, onClear }: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = entries.find((entry) => entry.id === selectedId) ?? null;

  if (!entries.length) {
    return <p className="placeholder">还没有浏览记录。打开任意 BOSS 直聘岗位详情页，这里会自动记下一条。</p>;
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
            {formatTime(selected.visitedAt)} · 共 {selected.visits} 次 · 快照于 {new Date(selected.visitedAt).toLocaleDateString()}
          </p>
        </header>

        <section className="section">
          <h2 className="section__title">职位描述（快照）</h2>
          <div className="description">{selected.description || '这条记录没有存到描述。'}</div>
        </section>

        <div className="actions">
          <button className="button" onClick={() => onOpen(selected.url)}>
            打开原页面
          </button>
          <button className="button button--danger" onClick={() => onDelete(selected.id)}>
            删除这条
          </button>
        </div>
      </>
    );
  }

  return (
    <>
      <ul className="history">
        {entries.map((entry) => (
          <li key={entry.id}>
            <button className="history__item" onClick={() => setSelectedId(entry.id)}>
              <span className="history__title">{entry.title || entry.url}</span>
              <span className="history__sub">
                {[entry.salary, entry.company].filter(Boolean).join(' · ') || '—'}
              </span>
              <span className="history__meta">
                {formatTime(entry.visitedAt)}
                {entry.visits > 1 && ` · ${entry.visits} 次`}
              </span>
            </button>
          </li>
        ))}
      </ul>

      <div className="actions">
        <button
          className="button button--danger"
          onClick={() => {
            if (confirm('清空全部浏览历史？此操作不可撤销。')) onClear();
          }}
        >
          清空历史
        </button>
        <span className="timestamp">{entries.length} 条</span>
      </div>
    </>
  );
}
