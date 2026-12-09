import { useCallback, useEffect, useRef, useState } from 'react';

import { api, type Job } from '@/lib/api.ts';
import { pendingCount } from '@/lib/jobdesk/outbox.ts';

export function useJobs() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loading, setLoading] = useState(true);
  const [offline, setOffline] = useState(false);
  const [pending, setPending] = useState(0);
  // 轮询与手动刷新可重叠：只认最新一次响应，慢响应后到不覆盖新结果
  const seqRef = useRef(0);

  const refresh = useCallback(async () => {
    const seq = ++seqRef.current;
    try {
      const list = await api.listJobs();
      if (seq !== seqRef.current) return;
      setJobs(list);
      setOffline(false);
    } catch {
      if (seq !== seqRef.current) return;
      setOffline(true);
    }
    if (seq !== seqRef.current) return;
    setLoading(false);
    const count = await pendingCount().catch(() => 0);
    if (seq === seqRef.current) setPending(count);
  }, []);

  useEffect(() => {
    void refresh();
    // app 在更新数据时面板不会收到推送，靠轮询跟上；页面隐藏时暂停轮询
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 15_000);
    const onVisible = () => {
      if (!document.hidden) void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);

  return { jobs, loading, offline, pending, refresh };
}
