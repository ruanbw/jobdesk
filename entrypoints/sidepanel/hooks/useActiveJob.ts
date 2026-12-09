import { useCallback, useEffect, useRef, useState } from 'react';

import { type JobInfo } from '@/lib/jobdesk/messages.ts';
import { isJobDetailUrl, jobId } from '@/lib/jobdesk/sources.ts';

export type JobStatus = 'loading' | 'ready' | 'not-job-page' | 'no-data';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function readJobFromActiveTab(): Promise<{ job: JobInfo | null; onJobPage: boolean }> {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !isJobDetailUrl(tab.url)) return { job: null, onJobPage: false };

  try {
    const job = (await browser.tabs.sendMessage(tab.id, { type: 'GET_JOB_INFO' })) as JobInfo | undefined;
    if (job) {
      // SPA 切换瞬间可能读到旧 DOM 却已在新 URL 下：回读标签页 URL 复核岗位 ID 一致才接受，
      // 否则按无数据重试（确信以新页面为准），避免把 A 岗位文案拿去给 B 生成打招呼语
      const expected = jobId(tab.url ?? '');
      const [now] = await browser.tabs.query({ active: true, currentWindow: true });
      if (!expected || !now || jobId(now.url ?? '') !== expected) return { job: null, onJobPage: true };
    }
    return { job: job ?? null, onJobPage: true };
  } catch {
    // 内容脚本尚未注入（页面刚打开/刚跳转），按“在岗位页但暂无数据”处理
    return { job: null, onJobPage: true };
  }
}

export function useActiveJob() {
  const [job, setJob] = useState<JobInfo | null>(null);
  const [status, setStatus] = useState<JobStatus>('loading');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const reqIdRef = useRef(0);

  const refresh = useCallback(async (retry = true) => {
    const reqId = ++reqIdRef.current;

    for (let attempt = 0; attempt < (retry ? 3 : 1); attempt++) {
      const { job: next, onJobPage } = await readJobFromActiveTab();
      if (reqId !== reqIdRef.current) return;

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
      if (attempt + 1 < (retry ? 3 : 1)) {
        await sleep(600);
        if (reqId !== reqIdRef.current) return;
      }
    }
    if (reqId !== reqIdRef.current) return;
    setJob(null);
    setStatus('no-data');
  }, []);

  const scheduleRefresh = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void refresh(), 200);
  }, [refresh]);

  useEffect(() => {
    void refresh();

    const onActivated = () => scheduleRefresh();
    const onUpdated = (tabId: number, info: { status?: string; url?: string }) => {
      if (info.status !== 'complete' && !info.url) return;
      void browser.tabs.query({ active: true, currentWindow: true }).then(([active]) => {
        if (active?.id === tabId) scheduleRefresh();
      });
    };
    const onMessage = (message: unknown) => {
      if ((message as { type?: string } | undefined)?.type === 'JOB_INFO_UPDATED') void refresh(false);
    };

    browser.tabs.onActivated.addListener(onActivated);
    browser.tabs.onUpdated.addListener(onUpdated);
    browser.runtime.onMessage.addListener(onMessage);

    return () => {
      reqIdRef.current += 1;
      browser.tabs.onActivated.removeListener(onActivated);
      browser.tabs.onUpdated.removeListener(onUpdated);
      browser.runtime.onMessage.removeListener(onMessage);
      clearTimeout(timer.current);
    };
  }, [refresh, scheduleRefresh]);

  return { job, status, refresh };
}
