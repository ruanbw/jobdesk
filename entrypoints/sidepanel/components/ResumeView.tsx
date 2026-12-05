import { useState } from 'react';

import type { Resume } from '@/lib/boss/resume.ts';

interface Props {
  resume: Resume | null;
  notice: string;
  syncing: boolean;
  onSync: () => void;
  onClear: () => void;
}

export function ResumeView({ resume, notice, syncing, onSync, onClear }: Props) {
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);

  const copyAll = async () => {
    if (!resume) return;
    const text = [
      resume.name,
      resume.phone,
      resume.email,
      '',
      ...resume.sections.map((section) => `## ${section.label}\n${section.text}`),
    ]
      .filter(Boolean)
      .join('\n');
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <>
      {resume ? (
        <>
          <header className="header">
            <h1 className="title">{resume.name || '我的简历'}</h1>
            {(resume.phone || resume.email) && (
              <p className="company">{[resume.phone, resume.email].filter(Boolean).join(' · ')}</p>
            )}
            <p className="hint">
              同步于 {new Date(resume.syncedAt).toLocaleString()} · {resume.sections.length} 个分区
            </p>
          </header>

          {resume.sections.length > 0 ? (
            <ul className="resume">
              {resume.sections.map((section) => {
                const open = expanded === section.key;
                return (
                  <li key={section.key} className="resume__section">
                    <button
                      className="resume__head"
                      onClick={() => setExpanded(open ? null : section.key)}
                      aria-expanded={open}
                    >
                      <span>{section.label}</span>
                      <span className="resume__chevron">{open ? '−' : '+'}</span>
                    </button>
                    {open && <div className="description">{section.text}</div>}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="description description--empty">这次同步没解析出分区，下面保留整页原文。</p>
          )}

          {resume.sections.length === 0 && <div className="description">{resume.text.slice(0, 4000)}</div>}
        </>
      ) : (
        <div className="placeholder">
          <p>还没有保存简历快照。</p>
          <p>在 BOSS 里打开「在线简历」页面，回到这里点「同步简历」，之后即使不登录也能在这里查看。</p>
        </div>
      )}

      {notice && <p className="notice">{notice}</p>}

      <div className="actions actions--wrap">
        <button className="button" onClick={onSync} disabled={syncing}>
          {syncing ? '同步中…' : resume ? '重新同步' : '同步简历'}
        </button>
        {resume && (
          <button className="button button--ghost" onClick={() => void copyAll()}>
            {copied ? '已复制' : '复制全文'}
          </button>
        )}
        {resume && (
          <button
            className="button button--danger"
            onClick={() => {
              if (confirm('删除本机保存的简历快照？')) onClear();
            }}
          >
            删除快照
          </button>
        )}
      </div>
    </>
  );
}
