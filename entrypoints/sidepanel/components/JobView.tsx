import { useState } from 'react';

import type { Assessment, GreetingResult } from '@/lib/api.ts';
import type { JobInfo } from '@/lib/boss/messages.ts';

interface Props {
  job: JobInfo;
  onRefresh: () => void;
  /** app 里是否已有可用的模型（没有就禁用生成） */
  modelReady: boolean;
}

export function JobView({ job, onRefresh, modelReady }: Props) {
  const [copied, setCopied] = useState(false);
  const [greeting, setGreeting] = useState('');
  const [assessment, setAssessment] = useState<Assessment | null>(null);
  const [violations, setViolations] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [filled, setFilled] = useState(false);

  const copyAll = async () => {
    const text = [job.title, job.salary, job.company, job.meta.join(' · '), '', job.description].filter(Boolean).join('\n');
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const generate = async () => {
    setBusy(true);
    setError('');
    setFilled(false);
    try {
      const result = (await browser.runtime.sendMessage({ type: 'GENERATE_GREETING', job })) as
        | (Partial<GreetingResult> & { error?: string })
        | undefined;
      if (result?.error) {
        setError(result.error);
        return;
      }
      if (!result?.text) {
        setError('没有拿到内容，检查 app 里的模型配置');
        return;
      }
      setGreeting(result.text);
      setAssessment(result.assessment ?? null);
      setViolations(result.violations ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  /** 把生成结果填进页面上打开的沟通窗口 */
  const fillIntoChat = async () => {
    if (!greeting) return;
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) return;
      await browser.tabs.sendMessage(tab.id, { type: 'INSERT_TEXT', text: greeting });
      setFilled(true);
      setTimeout(() => setFilled(false), 1500);
    } catch {
      setError('这个页面没找到可编辑的输入框，先在页面上打开沟通窗口再试');
    }
  };

  return (
    <>
      <header className="flex flex-col gap-1.5 border-b border-line pb-3.5">
        <h1 className="text-lg font-semibold leading-snug">{job.title || '未命名岗位'}</h1>
        {job.salary && <span className="text-[15px] font-semibold text-accent">{job.salary}</span>}
        {job.company && <p className="text-[13px] text-muted">{job.company}</p>}
        {job.meta.length > 0 && (
          <ul className="mt-1 flex flex-wrap gap-1.5">
            {job.meta.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        )}
      </header>

      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">打招呼语</h2>
          <button
            className="rounded-md border border-line px-3 py-1.5 text-[13px] text-body hover:bg-surface2"
            onClick={() => void generate()}
            disabled={busy || !modelReady}
            title={modelReady ? '' : '先在 app 的「模型」页添加平台并选择默认模型'}
          >
            {busy ? '生成中…' : greeting ? '重新生成' : '生成'}
          </button>
        </div>

        {greeting ? (
          <>
            {assessment && (
              <div className={`flex flex-col gap-0.5 rounded-lg border px-2.5 py-2 ${assessment.level === 'low' ? 'border-danger bg-danger-soft' : 'border-line bg-surface'}`}>
                <span className="text-xs font-semibold">
                  {assessment.level === 'high' ? '匹配度高' : assessment.level === 'medium' ? '方向相关' : '技术栈差距较大'}
                </span>
                {assessment.gaps.length > 0 && <p className="text-xs text-muted">简历缺：{assessment.gaps.join('、')}</p>}
                {assessment.transferable.length > 0 && (
                  <p className="text-xs text-muted">可迁移：{assessment.transferable.join('、')}</p>
                )}
                {assessment.level === 'low' && (
                  <p className="text-xs text-muted">已按「诚实自荐」生成，不会声称具备该技术栈。</p>
                )}
                {violations.length > 0 && (
                  <p className="text-xs text-danger">
                    ⚠ 重写后仍提到 {violations.join('、')}，发之前先手动改掉。
                  </p>
                )}
              </div>
            )}
            <div className="whitespace-pre-wrap break-words rounded-lg border border-line bg-surface p-3 text-[13.5px] leading-relaxed">{greeting}</div>
            <div className="flex items-center gap-2">
              <button className="rounded-md border border-line px-3 py-1.5 text-[13px] text-body hover:bg-surface2" onClick={() => void navigator.clipboard.writeText(greeting)}>
                复制
              </button>
              <button className="rounded-md bg-accent px-3 py-1.5 text-[13px] text-white hover:brightness-105" onClick={() => void fillIntoChat()}>
                {filled ? '已填入' : '填入沟通窗口'}
              </button>
            </div>
          </>
        ) : (
          <p className="text-xs text-muted">
            {busy
              ? '正在用你配置的模型读简历和岗位要求…'
              : modelReady
                ? '基于「我的」里的简历 + 这个岗位的要求生成一句打招呼语。'
                : '还没有可用的模型：先到 app 的「模型」页添加平台并选择默认模型，这里才能生成。'}
          </p>
        )}

        {error && <p className="text-[12.5px] text-accent">{error}</p>}
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">职位描述</h2>
        {job.description ? (
          <div className="whitespace-pre-wrap break-words rounded-lg border border-line bg-surface p-3 text-[13.5px] leading-relaxed">{job.description}</div>
        ) : (
          <p className="whitespace-pre-wrap break-words rounded-lg border border-line bg-surface p-3 text-[13.5px] leading-relaxed text-muted">这一页没有解析到职位描述。</p>
        )}
      </section>

      {job.tags.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">福利 / 标签</h2>
          <ul className="flex flex-wrap gap-1.5">
            {job.tags.map((tag) => (
              <li key={tag}>{tag}</li>
            ))}
          </ul>
        </section>
      )}

      <div className="mt-auto flex items-center gap-2 border-t border-line pt-3">
        <button className="rounded-md bg-accent px-3 py-1.5 text-[13px] text-white hover:brightness-105" onClick={onRefresh}>
          刷新
        </button>
        <button className="rounded-md border border-line px-3 py-1.5 text-[13px] text-body hover:bg-surface2" onClick={() => void copyAll()}>
          {copied ? '已复制' : '复制全文'}
        </button>
        <span className="ml-auto text-xs text-muted">{new Date(job.extractedAt).toLocaleTimeString()}</span>
      </div>
    </>
  );
}
