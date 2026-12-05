import { useState } from 'react';

import type { Resume } from '@/lib/api.ts';

interface Props {
  resume: Resume | null;
  notice: string;
  syncing: boolean;
  offline: boolean;
  onSync: () => void;
}

export function ResumeView({ resume, notice, syncing, offline, onSync }: Props) {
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
      {offline && <p className="text-[12.5px] text-accent">app 没在运行，简历要在 app 里同步和查看。</p>}

      {resume ? (
        <>
          <header className="flex flex-col gap-1.5 border-b border-line pb-3.5">
            <h1 className="text-lg font-semibold leading-snug">{resume.name || '我的简历'}</h1>
            {(resume.phone || resume.email) && (
              <p className="text-[13px] text-muted">{[resume.phone, resume.email].filter(Boolean).join(' · ')}</p>
            )}
            <p className="text-xs text-muted">
              同步于 {new Date(resume.syncedAt).toLocaleString()} · {resume.sections.length} 个分区
            </p>
          </header>

          {resume.sections.length > 0 ? (
            <ul className="flex flex-col gap-1.5">
              {resume.sections.map((section) => {
                const open = expanded === section.key;
                return (
                  <li key={section.key} className="overflow-hidden rounded-lg border border-line bg-surface">
                    <button
                      className="flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left text-[13px] font-semibold text-body hover:text-accent"
                      onClick={() => setExpanded(open ? null : section.key)}
                      aria-expanded={open}
                    >
                      <span>{section.label}</span>
                      <span className="font-normal text-muted">{open ? '−' : '+'}</span>
                    </button>
                    {open && <div className="whitespace-pre-wrap break-words rounded-lg border border-line bg-surface p-3 text-[13.5px] leading-relaxed">{section.text}</div>}
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="whitespace-pre-wrap break-words rounded-lg border border-line bg-surface p-3 text-[13.5px] leading-relaxed">{resume.text.slice(0, 4000)}</div>
          )}
        </>
      ) : (
        <div className="flex flex-col items-start gap-3 text-[13.5px] text-muted">
          <p>app 里还没有简历。</p>
          <p>在 BOSS 里打开「在线简历」页面，回到这里点「同步简历」，数据会存进 app 的本地数据库。</p>
        </div>
      )}

      {notice && <p className="text-[12.5px] text-accent">{notice}</p>}

      <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-line pt-3">
        <button className="rounded-md bg-accent px-3 py-1.5 text-[13px] text-white hover:brightness-105" onClick={onSync} disabled={syncing}>
          {syncing ? '同步中…' : resume ? '重新同步' : '同步简历'}
        </button>
        {resume && (
          <button className="rounded-md border border-line px-3 py-1.5 text-[13px] text-body hover:bg-surface2" onClick={() => void copyAll()}>
            {copied ? '已复制' : '复制全文'}
          </button>
        )}
      </div>
    </>
  );
}
