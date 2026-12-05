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
        <div className="section__head">
          <h2 className="section__title">打招呼语</h2>
          <button
            className="button button--ghost"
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
              <div className={`match match--${assessment.level}`}>
                <span className="match__level">
                  {assessment.level === 'high' ? '匹配度高' : assessment.level === 'medium' ? '方向相关' : '技术栈差距较大'}
                </span>
                {assessment.gaps.length > 0 && <p className="match__line">简历缺：{assessment.gaps.join('、')}</p>}
                {assessment.transferable.length > 0 && (
                  <p className="match__line">可迁移：{assessment.transferable.join('、')}</p>
                )}
                {assessment.level === 'low' && (
                  <p className="match__line">已按「诚实自荐」生成，不会声称具备该技术栈。</p>
                )}
                {violations.length > 0 && (
                  <p className="match__line match__warn">
                    ⚠ 重写后仍提到 {violations.join('、')}，发之前先手动改掉。
                  </p>
                )}
              </div>
            )}
            <div className="description">{greeting}</div>
            <div className="actions actions--inline">
              <button className="button button--ghost" onClick={() => void navigator.clipboard.writeText(greeting)}>
                复制
              </button>
              <button className="button" onClick={() => void fillIntoChat()}>
                {filled ? '已填入' : '填入沟通窗口'}
              </button>
            </div>
          </>
        ) : (
          <p className="hint">
            {busy
              ? '正在用你配置的模型读简历和岗位要求…'
              : modelReady
                ? '基于「我的」里的简历 + 这个岗位的要求生成一句打招呼语。'
                : '还没有可用的模型：先到 app 的「模型」页添加平台并选择默认模型，这里才能生成。'}
          </p>
        )}

        {error && <p className="notice">{error}</p>}
      </section>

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
