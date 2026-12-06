import { useCallback, useEffect, useState } from 'react';

import { api, type Job } from '@/lib/api.ts';
import { pendingCount } from '@/lib/jobdesk/outbox.ts';

export function useJobs() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loading, setLoading] = useState(true);
  const [offline, setOffline] = useState(false);
  const [pending, setPending] = useState(0);

  const refresh = useCallback(async () => {
    try {
      setJobs(await api.listJobs());
      setOffline(false);
    } catch {
      setOffline(true);
    }
    setLoading(false);
    setPending(await pendingCount().catch(() => 0));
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
