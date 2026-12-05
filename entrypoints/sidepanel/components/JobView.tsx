import { useState } from 'react';

import type { JobInfo } from '@/lib/boss/messages.ts';

interface Props {
  job: JobInfo;
  onRefresh: () => void;
}

export function JobView({ job, onRefresh }: Props) {
  const [copied, setCopied] = useState(false);

  const copyAll = async () => {
    const text = [job.title, job.salary, job.company, job.meta.join(' · '), '', job.description].filter(Boolean).join('\n');
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <>
      <header className="header">
        <h1 className="title">{job.title || '未命名岗位'}</h1>
        {job.salary && <span className="salary">{job.salary}</span>}
        {job.company && <p className="company">{job.company}</p>}
        {job.meta.length > 0 && (
          <ul className="meta">
            {job.meta.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        )}
      </header>

      <section className="section">
        <h2 className="section__title">职位描述</h2>
        {job.description ? (
          <div className="description">{job.description}</div>
        ) : (
          <p className="description description--empty">这一页没有解析到职位描述。</p>
        )}
      </section>

      {job.tags.length > 0 && (
        <section className="section">
          <h2 className="section__title">福利 / 标签</h2>
          <ul className="tags">
            {job.tags.map((tag) => (
              <li key={tag}>{tag}</li>
            ))}
          </ul>
        </section>
      )}

      <div className="actions">
        <button className="button" onClick={onRefresh}>
          刷新
        </button>
        <button className="button button--ghost" onClick={() => void copyAll()}>
          {copied ? '已复制' : '复制全文'}
        </button>
        <span className="timestamp">{new Date(job.extractedAt).toLocaleTimeString()}</span>
      </div>
    </>
  );
}
