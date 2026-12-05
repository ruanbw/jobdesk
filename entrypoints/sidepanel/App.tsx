import { useCallback, useEffect, useRef, useState } from 'react';

import { isJobDetailUrl, type JobInfo } from '@/lib/boss/messages.ts';

import './App.css';

type Status = 'loading' | 'ready' | 'not-job-page' | 'no-data';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 向当前活动标签页的内容脚本要岗位信息 */
async function readJobFromActiveTab(): Promise<{ job: JobInfo | null; onJobPage: boolean }> {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !isJobDetailUrl(tab.url)) return { job: null, onJobPage: false };

  try {
    const job = (await browser.tabs.sendMessage(tab.id, { type: 'GET_JOB_INFO' })) as JobInfo | undefined;
    return { job: job ?? null, onJobPage: true };
  } catch {
    // 内容脚本尚未注入（页面刚打开/刚跳转），按“在岗位页但暂无数据”处理
    return { job: null, onJobPage: true };
  }
}

export default function App() {
  const [job, setJob] = useState<JobInfo | null>(null);
  const [status, setStatus] = useState<Status>('loading');
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const sync = useCallback(async (retry = true) => {
    for (let attempt = 0; attempt < (retry ? 3 : 1); attempt++) {
      const { job: next, onJobPage } = await readJobFromActiveTab();

      if (!onJobPage) {
        setJob(null);
        setStatus('not-job-page');
        return;
      }
      if (next?.description || next?.title) {
        setJob(next);
        setStatus('ready');
        return;
      }
      if (attempt === 0) setStatus('loading');
      await sleep(600);
    }
    setJob(null);
    setStatus('no-data');
  }, []);

  /** 合并短时间内的连续触发（切换标签 / 页面连续导航） */
  const scheduleSync = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void sync(), 200);
  }, [sync]);

  useEffect(() => {
    void sync();

    const onActivated = () => scheduleSync();
    const onUpdated = (_tabId: number, info: { status?: string; url?: string }) => {
      if (info.status === 'complete' || info.url) scheduleSync();
    };
    const onMessage = (message: unknown) => {
      if ((message as { type?: string } | undefined)?.type === 'JOB_INFO_UPDATED') void sync(false);
    };

    browser.tabs.onActivated.addListener(onActivated);
    browser.tabs.onUpdated.addListener(onUpdated);
    browser.runtime.onMessage.addListener(onMessage);

    return () => {
      browser.tabs.onActivated.removeListener(onActivated);
      browser.tabs.onUpdated.removeListener(onUpdated);
      browser.runtime.onMessage.removeListener(onMessage);
      clearTimeout(timer.current);
    };
  }, [sync, scheduleSync]);

  const copyAll = async () => {
    if (!job) return;
    const text = [job.title, job.salary, job.company, job.meta.join(' · '), '', job.description].filter((v) => v !== undefined).join('\n');
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  if (status !== 'ready' || !job) {
    return (
      <main className="panel panel--placeholder">
        <h1 className="brand">boss</h1>
        {status === 'loading' && <p>正在读取岗位信息…</p>}
        {status === 'not-job-page' && <p>当前标签页不是 BOSS 直聘岗位详情页。打开一个岗位页面后，这里会自动显示岗位需求。</p>}
        {status === 'no-data' && <p>已在岗位页，但没抓到职位描述。页面可能还没加载完，点下面的按钮重试。</p>}
        <button className="button" onClick={() => void sync()}>
          重新读取
        </button>
      </main>
    );
  }

  return (
    <main className="panel">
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

      <footer className="footer">
        <button className="button" onClick={() => void sync()}>
          刷新
        </button>
        <button className="button button--ghost" onClick={() => void copyAll()}>
          {copied ? '已复制' : '复制全文'}
        </button>
        <span className="timestamp">{new Date(job.extractedAt).toLocaleTimeString()}</span>
      </footer>
    </main>
  );
}
